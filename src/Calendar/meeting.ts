import { Context } from '../context';
import { Email } from '../Mail/email';
import { getRelativeDate } from '../helpers';
import { MeetingNote } from './meetingToNote';

/**
 * Rooms, equipment and secondary calendars are attendees in the API but are not
 * people. Workspace always gives them a `*.calendar.google.com` address, whose
 * root domain would otherwise resolve to the "Google" account.
 */
export function isResourceAttendee(
  attendee: GoogleAppsScript.Calendar.Schema.EventAttendee
): boolean {
  return (
    !!attendee.resource ||
    !!attendee.email?.toLowerCase().endsWith('.calendar.google.com')
  );
}

function formatTitle(title: string): string {
  return title
    .replace(/[/:|#<>[\]]/g, '')
    .replace('&', 'and')
    .trim();
}

export class Meeting {
  ctx: Context;
  event: GoogleAppsScript.Calendar.Schema.Event;
  title: string;
  private attendyList: Email[] = [];

  constructor(ctx: Context, event: GoogleAppsScript.Calendar.Schema.Event) {
    this.ctx = ctx;
    this.event = event;
    this.title = formatTitle(event.summary ?? '');
  }

  fileName(dateTime: string) {
    const eventDate = Utilities.formatDate(
      new Date(dateTime),
      'CET',
      'yyyy-MM-dd'
    );
    return eventDate + '_' + this.title.replace(/ /g, '_') + '.md';
  }

  blockers(
    cal: GoogleAppsScript.Calendar.Calendar
  ): GoogleAppsScript.Calendar.CalendarEvent[] | null {
    const b = this.event.extendedProperties?.private?.blocker;
    if (b) {
      return [cal.getEventById(b)];
    }
    const start = new Date(this.event.end?.dateTime || '');
    const end = getRelativeDate(start, 0, 0, 10);
    // The search also matches real events such as "Roadblock review"
    return cal
      .getEvents(start, end, { search: 'block' })
      .filter(e => e.getTitle() === 'block');
  }

  note(): GoogleAppsScript.Drive.File | null {
    // First try to get note by stored file ID
    // Occurrences inherit the series' properties, so an ID stored on one only
    // counts if it was stored for that occurrence
    const { note: noteId, noteEvent } =
      this.event.extendedProperties?.private ?? {};
    if (
      noteId &&
      (!this.event.recurringEventId || noteEvent === this.event.id)
    ) {
      try {
        return DriveApp.getFileById(noteId);
      } catch (e) {
        this.ctx.log.debug(
          `Note file with ID ${noteId} not found, falling back to filename search`
        );
      }
    }

    // Fallback to filename search
    const dir = DriveApp.getFolderById(this.ctx.NOTES_FOLDER_ID);
    const start = this.event.start?.dateTime || '';
    // A moved occurrence's note keeps its original date until it is updated
    const fileNames = new Set([
      this.fileName(this.event.originalStartTime?.dateTime || start),
      this.fileName(start),
    ]);
    for (const fileName of fileNames) {
      const files = dir.getFilesByName(fileName);
      if (files.hasNext()) {
        const file = files.next();
        // Store the file ID for future reference
        this.storeNoteId(file.getId());
        return file;
      }
    }
    return null;
  }

  storeNoteId(fileId: string) {
    // Store note file ID in event extended properties for reliable tracking
    const stored: { [k: string]: string } = { note: fileId };
    if (this.event.recurringEventId && this.event.id) {
      stored.noteEvent = this.event.id;
    }
    this.event.extendedProperties = {
      ...this.event.extendedProperties,
      private: { ...this.event.extendedProperties?.private, ...stored },
    };
    // Persist to Calendar API so the note ID survives future syncs.
    // Best-effort: rate limit errors are logged and skipped so the sync continues.
    if (!this.ctx.DEBUG && this.event.id && !this.event.recurrence) {
      try {
        const calendarId = CalendarApp.getDefaultCalendar().getId();
        Calendar?.Events?.patch(
          { extendedProperties: { private: stored } },
          calendarId,
          this.event.id
        );
      } catch (e) {
        this.ctx.log.warn(`Could not persist note ID for ${this.title}: ${e}`);
      }
    }
  }

  attendees(): Email[] {
    if (!this.attendyList.length) {
      const emails =
        this.event.attendees
          ?.filter(a => !isResourceAttendee(a))
          .map<string>(a => a.email || '') || [];
      emails?.push(this.event.creator?.email || '');
      emails?.push(this.event.organizer?.email || '');

      this.attendyList =
        emails
          .filter(e => e !== '')
          .reduce((unique: string[], item) => {
            return unique.includes(item) ? unique : [...unique, item];
          }, [])
          .map(e => new Email(this.ctx, e)) || [];
    }

    return this.attendyList;
  }

  isExternal(): boolean {
    const emails = this.attendees().filter(e => e.isExternal());

    return emails.length > 0;
  }

  is1to1(): boolean {
    return this.attendees().length === 2;
  }

  isOnsite(): boolean {
    if (this.event.location?.includes('Google Meet')) {
      return false;
    }
    if (this.event.location?.includes('Teams')) {
      return false;
    }
    if (this.event.location?.includes('Paris Office')) {
      return false;
    }
    return !!(
      this.event.location &&
      this.event.location !== '' &&
      this.event.location !== null
    );
  }

  createBlocker(cal: GoogleAppsScript.Calendar.Calendar) {
    const blockers = this.blockers(cal);
    if (!blockers || blockers.length === 0) {
      if (this.ctx.DEBUG) {
        this.ctx.log.info(`Create blocker for event ${this.title}`);
      } else {
        const start = new Date(this.event.end?.dateTime || '');
        const end = getRelativeDate(start, 0, 0, 10);
        const event = cal
          .createEvent('block', start, end)
          .setDescription(this.title || '');
        if (this.event.extendedProperties?.private) {
          this.event.extendedProperties.private['blocker'] = event.getId();
        }
      }
      return true;
    }
    this.ctx.log.info(`Blocker for ${this.title} already exists`);
    return false;
  }

  removeBlocker(cal: GoogleAppsScript.Calendar.Calendar) {
    const blockers = this.blockers(cal);
    if (blockers) {
      blockers.forEach(b => {
        if (this.title === '' && b.getDescription() !== '') {
          this.title = b.getDescription();
        }
        return b.deleteEvent();
      });
    }
  }

  createNote() {
    const note = new MeetingNote(this);
    note.create().save();
  }

  updateNote() {
    const note = new MeetingNote(this);
    note.create().update();
  }

  removeNote() {
    const note = new MeetingNote(this);
    note.delete();
  }

  colorize() {
    const evnt = CalendarApp.getDefaultCalendar().getEventById(
      this.event.id ?? ''
    );
    this.ctx.log.debug(`Colorize ${this.title} ${evnt?.getColor()}`);
    if (evnt.getColor() === '') {
      // don't change color if already modified
      if (this.isExternal()) {
        if (this.isOnsite()) {
          evnt.setColor(CalendarApp.EventColor.RED.toString());
        } else {
          evnt.setColor(CalendarApp.EventColor.PALE_RED.toString());
        }
      } else if (this.is1to1()) {
        evnt.setColor(CalendarApp.EventColor.PALE_GREEN.toString());
      }
    }
  }
}
