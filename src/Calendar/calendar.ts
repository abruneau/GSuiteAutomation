import { Context } from '../context';
import { getRelativeDate } from '../helpers';
import { Meeting } from './meeting';

export class CalendarSyncConfig {
  colorize!: boolean;
  blocker!: boolean;
  meetingToNote!: boolean;
}

/** Note file ID and end time, by occurrence ID */
type OccurrenceNotes = { [eventId: string]: [string, string] };

export class CalendarSync {
  ctx: Context;
  cal: GoogleAppsScript.Calendar.Calendar;
  properties: GoogleAppsScript.Properties.Properties;
  syncToken: string | null;
  config: CalendarSyncConfig;

  constructor(ctx: Context, config: CalendarSyncConfig) {
    this.ctx = ctx;
    this.cal = CalendarApp.getDefaultCalendar();
    this.properties = PropertiesService.getUserProperties();
    this.syncToken = this.properties.getProperty('syncToken');
    this.config = config;
  }

  sync(fullSync = false) {
    const options: { [k: string]: any } = {
      maxResults: 10,
      eventTypes: 'default',
    };

    if (this.syncToken && !fullSync) {
      options.syncToken = this.syncToken;
    } else {
      if (fullSync) {
        this.properties.deleteProperty('syncToken');
      }
      // Sync events from today
      this.ctx.log.debug('Performing full sync');
      options.singleEvents = false;
      options.timeMin = new Date().toISOString();
      options.timeMax = getRelativeDate(new Date(), 5, 0, 0).toISOString();
      options.showDeleted = false;
    }

    // Retrieve events one page at a time.
    let events: GoogleAppsScript.Calendar.Schema.Events | undefined;
    let blockers = 0;
    let notes = 0;
    do {
      try {
        events = Calendar?.Events?.list(this.cal.getId(), options);
      } catch (e) {
        // Check to see if the sync token was invalidated by the server;
        // if so, perform a full sync instead.
        if (
          e instanceof Error &&
          e.message.includes('Sync token is no longer valid')
        ) {
          this.ctx.log.debug(e.message);
          this.properties.deleteProperty('syncToken');
          this.sync(true);
          return;
        } else {
          if (e instanceof Error) {
            throw new Error(e.message);
          } else {
            throw new Error(String(e));
          }
        }
      }

      const [b, n] = this.process(events?.items ?? []);
      blockers += b;
      notes += n;

      options.pageToken = events?.nextPageToken;
    } while (options.pageToken);

    // Only the last page has a sync token
    if (!this.ctx.DEBUG) {
      this.properties.setProperty('syncToken', events?.nextSyncToken || '');
      this.ctx.log.debug('Sync token updated: ' + events?.nextSyncToken);
    }

    const [b, n] = this.processRecurringInstances();
    blockers += b;
    notes += n;

    this.ctx.log.info(blockers + ' blockers created');
    this.ctx.log.info(notes + ' notes created');
  }

  /**
   * The sync-token pass only sees series masters and changed instances, so an
   * unchanged occurrence entering the window would never get a note.
   */
  private processRecurringInstances(): [number, number] {
    const items: GoogleAppsScript.Calendar.Schema.Event[] = [];
    const options: { [k: string]: any } = {
      singleEvents: true,
      eventTypes: 'default',
      timeMin: new Date().toISOString(),
      timeMax: getRelativeDate(new Date(), 5, 0, 0).toISOString(),
    };
    do {
      const events = Calendar?.Events?.list(this.cal.getId(), options);
      items.push(...(events?.items ?? []));
      options.pageToken = events?.nextPageToken;
    } while (options.pageToken);
    const occurrences = items.filter(e => e.recurringEventId);
    const created = this.process(occurrences);
    if (this.config.meetingToNote) {
      try {
        this.removeCancelledNotes(occurrences);
      } catch (e) {
        this.ctx.log.warn(`Could not clean up cancelled notes: ${e}`);
      }
    }
    return created;
  }

  /**
   * A cancelled occurrence can come back from the API with only its ID, so its
   * note cannot be found from the event. Remember the notes of upcoming
   * occurrences, and look up the ones that are no longer listed.
   */
  private removeCancelledNotes(
    occurrences: GoogleAppsScript.Calendar.Schema.Event[]
  ) {
    const known: OccurrenceNotes = JSON.parse(
      this.properties.getProperty('occurrenceNotes') || '{}'
    );
    const current: OccurrenceNotes = {};
    for (const { id, end, extendedProperties } of occurrences) {
      const { note, noteEvent } = extendedProperties?.private ?? {};
      if (id && note && noteEvent === id && end?.dateTime) {
        current[id] = [note, end.dateTime];
      }
    }

    const listed = new Set(occurrences.map(e => e.id));
    const ended: OccurrenceNotes = {};
    const cancelled: OccurrenceNotes = {};
    for (const [id, entry] of Object.entries(known)) {
      if (listed.has(id)) continue;
      if (new Date(entry[1]) <= new Date()) ended[id] = entry;
      else if (this.isCancelled(id)) cancelled[id] = entry;
      else current[id] = entry;
    }

    const notesOf = (entries: OccurrenceNotes) =>
      Object.values(entries).map(([note]) => note);
    // Two occurrences on the same day can share a note: remember the one that
    // took place for as long as the other could still be cancelled
    const unfinished = new Set([...notesOf(current), ...notesOf(cancelled)]);
    for (const [id, entry] of Object.entries(ended)) {
      if (unfinished.has(entry[0])) current[id] = entry;
    }

    const used = new Set(notesOf(current));
    for (const [id, entry] of Object.entries(cancelled)) {
      const [note] = entry;
      if (used.has(note)) continue;
      this.ctx.log.info(`Trash note ${note}: its occurrence was cancelled`);
      if (this.ctx.DEBUG) continue;
      try {
        DriveApp.getFileById(note).setTrashed(true);
      } catch (e) {
        this.ctx.log.warn(`Could not trash note ${note}: ${e}`);
        current[id] = entry;
      }
    }
    if (!this.ctx.DEBUG) {
      this.properties.setProperty('occurrenceNotes', JSON.stringify(current));
    }
  }

  private isCancelled(eventId: string): boolean {
    try {
      const event = Calendar?.Events?.get(this.cal.getId(), eventId);
      return event?.status === 'cancelled';
    } catch (e) {
      this.ctx.log.warn(`Could not check event ${eventId}: ${e}`);
      return false;
    }
  }

  /**
   * Changing one occurrence can make the API report others of its series, past
   * or months away. Those should not get a note yet.
   */
  private isInWindow(event: GoogleAppsScript.Calendar.Schema.Event): boolean {
    const now = new Date();
    return (
      new Date(event.end?.dateTime || '') > now &&
      new Date(event.start?.dateTime || '') < getRelativeDate(now, 5, 0, 0)
    );
  }

  private process(
    items: GoogleAppsScript.Calendar.Schema.Event[]
  ): [number, number] {
    let blockers = 0;
    let notes = 0;
    // deduplicate events by id before processing
    const meetings = items
      .filter(
        (obj1, i, arr) => arr.findIndex(obj2 => obj2.id === obj1.id) === i
      )
      .map(i => new Meeting(this.ctx, i));

    if (meetings.length) {
      this.ctx.log.info(`${meetings.length} events to process`);
      if (!this.ctx.initialized) {
        this.ctx.init();
      }
    } else {
      this.ctx.log.info('No events found.');
    }

    meetings.forEach(meeting => {
      if (meeting.title === 'block') {
        return;
      }
      this.ctx.log.debug(
        `Processing meeting ${meeting.title}: ${meeting.event.status}`
      );

      const isCancelled = meeting.event.status === 'cancelled';
      if (this.config.colorize && !isCancelled) {
        meeting.colorize();
      }

      // A series starts at its first occurrence, often long past. Its upcoming
      // occurrences get their own notes and blockers.
      if (meeting.event.recurrence) {
        return;
      }

      // Determine event status: new, updated, or cancelled
      const hasExistingNote = meeting.note() !== null;
      const hasExistingBlocker =
        meeting.blockers(this.cal) && meeting.blockers(this.cal)!.length > 0;

      if (meeting.isExternal()) {
        if (isCancelled) {
          // Handle cancelled external events
          if (this.config.blocker && hasExistingBlocker) {
            meeting.removeBlocker(this.cal);
          }
          // removeCancelledNotes handles occurrences: cancelling a series can
          // also report the ones that took place
          if (
            this.config.meetingToNote &&
            hasExistingNote &&
            !meeting.event.recurringEventId
          ) {
            meeting.removeNote();
          }
          this.ctx.log.debug(`Meeting ${meeting.title} was cancelled`);
        } else if (meeting.event.start?.date) {
          // All-day event - skip processing
          const start = new Date(meeting.event.start.date);
          this.ctx.log.info(`${meeting.title} (${start.toLocaleDateString()})`);
        } else {
          // Handle non-cancelled external events
          if (this.config.blocker) {
            if (hasExistingBlocker) {
              // Blocker already exists, no action needed
              this.ctx.log.debug(`Blocker for ${meeting.title} already exists`);
            } else {
              if (meeting.createBlocker(this.cal)) {
                blockers++;
              }
            }
          }

          if (this.config.meetingToNote) {
            if (hasExistingNote) {
              // Note exists, update it
              meeting.updateNote();
              this.ctx.log.debug(`Updated note for ${meeting.title}`);
            } else if (
              !meeting.event.recurringEventId ||
              this.isInWindow(meeting.event)
            ) {
              // Create new note
              meeting.createNote();
              notes++;
            }
          }
        }
        // } else if (!meeting.isExternal() && meeting.is1to1()) {
        //   // Handle 1-to-1 internal meetings
        //   if (this.config.meetingToNote) {
        //     if (hasExistingNote) {
        //       // Note exists, update it
        //       meeting.updateNote();
        //       this.ctx.log.debug(`Updated note for ${meeting.title}`);
        //     } else {
        //       // Create new note
        //       meeting.createNote();
        //       notes++;
        //     }
        //   }
      }
    });

    return [blockers, notes];
  }
}
