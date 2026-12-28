import { Context } from '../../src/context';
import { Settings } from '../../src/settings';
import { CalendarSync } from '../../src/Calendar/calendar';
import { Meeting } from '../../src/Calendar/meeting';

// Mock Meeting class
jest.mock('../../src/Calendar/meeting', () => ({
  Meeting: jest.fn().mockImplementation((ctx, event) => ({
    ctx,
    event,
    title: event.summary || 'Test Meeting',
    note: jest.fn(() => null),
    blockers: jest.fn(() => null),
    isExternal: jest.fn(() => false),
    is1to1: jest.fn(() => false),
    createBlocker: jest.fn(() => true),
    removeBlocker: jest.fn(),
    createNote: jest.fn(),
    updateNote: jest.fn(),
    removeNote: jest.fn(),
    colorize: jest.fn(),
  })),
}));

// Mock Google Apps Script APIs
const mockCalendar = {
  getId: jest.fn(() => 'test-calendar-id'),
};

const mockProperties = {
  getProperty: jest.fn(),
  setProperty: jest.fn(),
  deleteProperty: jest.fn(),
};

const mockEvents = {
  items: [
    {
      id: 'event-1',
      summary: 'Test Meeting 1',
      status: 'confirmed',
      start: { dateTime: '2024-01-15T14:00:00Z' },
      end: { dateTime: '2024-01-15T15:00:00Z' },
    },
    {
      id: 'event-2',
      summary: 'Test Meeting 2',
      status: 'cancelled',
      start: { dateTime: '2024-01-15T16:00:00Z' },
      end: { dateTime: '2024-01-15T17:00:00Z' },
    },
  ],
  nextPageToken: null,
  nextSyncToken: 'next-sync-token',
};

// Mock Google Apps Script globals
(global as any).CalendarApp = {
  getDefaultCalendar: jest.fn(() => mockCalendar),
};

(global as any).PropertiesService = {
  getUserProperties: jest.fn(() => mockProperties),
};

(global as any).Calendar = {
  Events: {
    list: jest.fn(() => mockEvents),
  },
};

describe('CalendarSync', () => {
  let ctx: Context;
  let calendarSync: CalendarSync;

  beforeEach(() => {
    jest.clearAllMocks();

    ctx = new Context(new Settings());
    ctx.DEBUG = false;
    ctx.initialized = true;
    ctx.log = {
      info: jest.fn(),
      debug: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    } as any;

    calendarSync = new CalendarSync(ctx, {
      colorize: true,
      blocker: true,
      meetingToNote: true,
    });
  });

  describe('constructor', () => {
    it('should initialize with proper configuration', () => {
      expect(calendarSync.ctx).toBe(ctx);
      expect(calendarSync.cal).toBe(mockCalendar);
      expect(calendarSync.properties).toBe(mockProperties);
      expect(calendarSync.config.colorize).toBe(true);
      expect(calendarSync.config.blocker).toBe(true);
      expect(calendarSync.config.meetingToNote).toBe(true);
    });

    it('should get sync token from properties', () => {
      mockProperties.getProperty.mockReturnValue('test-sync-token');

      const newCalendarSync = new CalendarSync(ctx, {
        colorize: false,
        blocker: false,
        meetingToNote: false,
      });

      expect(newCalendarSync.syncToken).toBe('test-sync-token');
    });
  });

  describe('sync', () => {
    it('should process events and create notes for new meetings', () => {
      const mockMeeting = {
        title: 'Test Meeting 1',
        event: { status: 'confirmed' },
        note: jest.fn(() => null), // No existing note
        blockers: jest.fn(() => null), // No existing blocker
        isExternal: jest.fn(() => true),
        is1to1: jest.fn(() => false),
        createBlocker: jest.fn(() => true),
        createNote: jest.fn(),
        colorize: jest.fn(),
      };

      (Meeting as jest.Mock).mockReturnValue(mockMeeting);

      calendarSync.sync();

      expect(mockMeeting.createBlocker).toHaveBeenCalledWith(mockCalendar);
      expect(mockMeeting.createNote).toHaveBeenCalled();
      expect(mockMeeting.colorize).toHaveBeenCalled();
    });

    it('should update existing notes for updated meetings', () => {
      const mockMeeting = {
        title: 'Test Meeting 1',
        event: { status: 'confirmed' },
        note: jest.fn(() => ({ id: 'existing-note' })), // Existing note
        blockers: jest.fn(() => [{ id: 'existing-blocker' }]), // Existing blocker
        isExternal: jest.fn(() => true),
        is1to1: jest.fn(() => false),
        updateNote: jest.fn(),
        colorize: jest.fn(),
      };

      (Meeting as jest.Mock).mockReturnValue(mockMeeting);

      calendarSync.sync();

      expect(mockMeeting.updateNote).toHaveBeenCalled();
      expect(mockMeeting.colorize).toHaveBeenCalled();
      expect(ctx.log.debug).toHaveBeenCalledWith(
        'Updated note for Test Meeting 1'
      );
    });

    it('should mark notes as cancelled for cancelled meetings', () => {
      const mockMeeting = {
        title: 'Test Meeting 2',
        event: { status: 'cancelled' },
        note: jest.fn(() => ({ id: 'existing-note' })), // Existing note
        blockers: jest.fn(() => [{ id: 'existing-blocker' }]), // Existing blocker
        isExternal: jest.fn(() => true),
        is1to1: jest.fn(() => false),
        removeBlocker: jest.fn(),
        removeNote: jest.fn(),
      };

      (Meeting as jest.Mock).mockReturnValue(mockMeeting);

      calendarSync.sync();

      expect(mockMeeting.removeBlocker).toHaveBeenCalledWith(mockCalendar);
      expect(mockMeeting.removeNote).toHaveBeenCalled();
      expect(ctx.log.debug).toHaveBeenCalledWith(
        'Meeting Test Meeting 2 was cancelled'
      );
    });

    it('should handle 1-to-1 internal meetings', () => {
      const mockMeeting = {
        title: '1-to-1 Meeting',
        event: { status: 'confirmed' },
        note: jest.fn(() => null), // No existing note
        blockers: jest.fn(() => null),
        isExternal: jest.fn(() => false),
        is1to1: jest.fn(() => true),
        createNote: jest.fn(),
        colorize: jest.fn(),
      };

      (Meeting as jest.Mock).mockReturnValue(mockMeeting);

      calendarSync.sync();

      // expect(mockMeeting.createNote).toHaveBeenCalled();
      expect(mockMeeting.colorize).toHaveBeenCalled();
    });

    it('should skip block events', () => {
      const mockMeeting = {
        title: 'block',
        event: { status: 'confirmed' },
        note: jest.fn(),
        blockers: jest.fn(),
        isExternal: jest.fn(),
        is1to1: jest.fn(),
        createNote: jest.fn(),
        colorize: jest.fn(),
      };

      (Meeting as jest.Mock).mockReturnValue(mockMeeting);

      calendarSync.sync();

      expect(mockMeeting.createNote).not.toHaveBeenCalled();
      expect(mockMeeting.colorize).not.toHaveBeenCalled();
    });

    it('should skip all-day events', () => {
      const allDayEvent = {
        id: 'all-day-event',
        summary: 'All Day Event',
        status: 'confirmed',
        start: { date: '2024-01-15' }, // date instead of dateTime
        end: { date: '2024-01-15' },
      };

      const mockEventsWithAllDay = {
        ...mockEvents,
        items: [allDayEvent],
      };

      (global as any).Calendar.Events.list.mockReturnValue(
        mockEventsWithAllDay
      );

      const mockMeeting = {
        title: 'All Day Event',
        event: allDayEvent,
        note: jest.fn(),
        blockers: jest.fn(),
        isExternal: jest.fn(() => true),
        is1to1: jest.fn(),
        createNote: jest.fn(),
        colorize: jest.fn(),
      };

      (Meeting as jest.Mock).mockReturnValue(mockMeeting);

      calendarSync.sync();

      expect(mockMeeting.createNote).not.toHaveBeenCalled();
      expect(ctx.log.info).toHaveBeenCalledWith('All Day Event (1/15/2024)');
    });

    describe('notes of cancelled occurrences', () => {
      const inHours = (h: number) =>
        new Date(Date.now() + h * 3600 * 1000).toISOString();
      const occurrence = (id: string, note: string) => ({
        id,
        recurringEventId: 'series-id',
        status: 'confirmed',
        start: { dateTime: inHours(24) },
        end: { dateTime: inHours(25) },
        extendedProperties: { private: { note, noteEvent: id } },
      });
      const file = { setTrashed: jest.fn() };
      let stored: { [k: string]: string };
      let upcoming: any[];
      const get = jest.fn();

      beforeEach(() => {
        stored = {};
        upcoming = [];
        mockProperties.getProperty.mockImplementation(k => stored[k] ?? null);
        mockProperties.setProperty.mockImplementation((k, v) => {
          stored[k] = v;
        });
        (global as any).Calendar.Events.list.mockImplementation(
          (_id: string, opts: any) => ({
            items: opts.singleEvents ? upcoming : [],
          })
        );
        (global as any).Calendar.Events.get = get;
        (global as any).DriveApp = { getFileById: jest.fn(() => file) };
      });

      afterEach(() => {
        mockProperties.getProperty.mockReset();
        mockProperties.setProperty.mockReset();
      });

      const syncThenRemove = (left: any[] = []) => {
        upcoming = [occurrence('a', 'note-a'), ...left];
        calendarSync.sync();
        upcoming = left;
        calendarSync.sync();
      };

      it('trashes the note once Google says it is cancelled', () => {
        get.mockReturnValue({ id: 'a', status: 'cancelled' });

        syncThenRemove([occurrence('b', 'note-b')]);
        calendarSync.sync();

        expect(DriveApp.getFileById).toHaveBeenCalledWith('note-a');
        expect(file.setTrashed).toHaveBeenCalledTimes(1);
        expect(get).toHaveBeenCalledTimes(1);
      });

      it('keeps the note of an occurrence moved out of the window', () => {
        get.mockReturnValue({ id: 'a', status: 'confirmed' });

        syncThenRemove();

        expect(file.setTrashed).not.toHaveBeenCalled();
      });

      it('keeps the note and checks again when the lookup fails', () => {
        get.mockImplementationOnce(() => {
          throw new Error('Rate Limit Exceeded');
        });
        get.mockReturnValue({ id: 'a', status: 'cancelled' });

        syncThenRemove();
        expect(file.setTrashed).not.toHaveBeenCalled();

        calendarSync.sync();
        expect(file.setTrashed).toHaveBeenCalledTimes(1);
      });

      it('keeps notes of occurrences that already took place', () => {
        const ended = { a: ['note-a', inHours(-1)] };
        stored.occurrenceNotes = JSON.stringify(ended);

        calendarSync.sync();

        expect(get).not.toHaveBeenCalled();
        expect(file.setTrashed).not.toHaveBeenCalled();
        expect(stored.occurrenceNotes).toBe('{}');
      });

      it('keeps a note still used by another occurrence', () => {
        get.mockReturnValue({ id: 'a', status: 'cancelled' });

        syncThenRemove([occurrence('b', 'note-a')]);

        expect(file.setTrashed).not.toHaveBeenCalled();
      });

      it('retries when trashing the note fails', () => {
        get.mockReturnValue({ id: 'a', status: 'cancelled' });
        (DriveApp.getFileById as jest.Mock).mockImplementationOnce(() => {
          throw new Error('Service error: Drive');
        });

        syncThenRemove([occurrence('b', 'note-b')]);
        expect(file.setTrashed).not.toHaveBeenCalled();

        calendarSync.sync();
        expect(file.setTrashed).toHaveBeenCalledTimes(1);
        expect(Object.keys(JSON.parse(stored.occurrenceNotes))).toEqual(['b']);
      });

      it('keeps a note shared with an occurrence that took place', () => {
        get.mockReturnValue({ id: 'later', status: 'cancelled' });
        stored.occurrenceNotes = JSON.stringify({
          ended: ['shared-note', inHours(-1)],
          later: ['shared-note', inHours(5)],
        });
        upcoming = [occurrence('later', 'shared-note')];
        calendarSync.sync();
        upcoming = [];

        calendarSync.sync();
        calendarSync.sync();

        expect(file.setTrashed).not.toHaveBeenCalled();
        expect(stored.occurrenceNotes).toBe('{}');
      });

      it('trashes nothing in DEBUG mode', () => {
        const known = JSON.stringify({ a: ['note-a', inHours(5)] });
        stored.occurrenceNotes = known;
        ctx.DEBUG = true;
        get.mockReturnValue({ id: 'a', status: 'cancelled' });

        calendarSync.sync();

        expect(file.setTrashed).not.toHaveBeenCalled();
        expect(stored.occurrenceNotes).toBe(known);
      });

      it.each([
        ['past', -25],
        ['undated', NaN],
        ['upcoming', 24],
      ])(
        'leaves the note of a cancelled %s occurrence to the cleanup',
        (_name, hours) => {
          const event = {
            ...occurrence('a', 'note-a'),
            status: 'cancelled',
            end: hours ? { dateTime: inHours(hours + 1) } : undefined,
          };
          (global as any).Calendar.Events.list.mockImplementation(
            (_id: string, opts: any) => ({
              items: opts.singleEvents ? [] : [event],
            })
          );
          const mockMeeting = {
            title: 'Weekly',
            event,
            note: jest.fn(() => file),
            blockers: jest.fn(() => []),
            isExternal: jest.fn(() => true),
            removeNote: jest.fn(),
          };
          (Meeting as jest.Mock).mockImplementationOnce(() => mockMeeting);

          calendarSync.sync();

          expect(mockMeeting.removeNote).not.toHaveBeenCalled();
        }
      );
    });

    it('should handle sync token invalidation', () => {
      const error = new Error(
        'Sync token is no longer valid, a full sync is required.'
      );
      (global as any).Calendar.Events.list.mockImplementation(() => {
        throw error;
      });

      // Mock the sync method to prevent infinite recursion
      const originalSync = calendarSync.sync.bind(calendarSync);
      calendarSync.sync = jest.fn().mockImplementation(fullSync => {
        if (fullSync) {
          // For full sync, just return without calling original
          return;
        }
        // For regular sync, call original which will trigger the error
        return originalSync(fullSync);
      });

      calendarSync.sync();

      expect(mockProperties.deleteProperty).toHaveBeenCalledWith('syncToken');
      expect(calendarSync.sync).toHaveBeenCalledWith(true);
    });

    it('recovers when Apps Script prefixes the expired token error', () => {
      calendarSync.syncToken = 'expired';
      (global as any).Calendar.Events.list.mockImplementation(
        (_id: string, opts: any) => {
          if (opts.syncToken) {
            throw new Error(
              'API call to calendar.events.list failed with error: Sync token is no longer valid, a full sync is required.'
            );
          }
          return { items: [], nextSyncToken: 'fresh' };
        }
      );

      calendarSync.sync();

      expect(mockProperties.setProperty).toHaveBeenCalledWith(
        'syncToken',
        'fresh'
      );
    });

    it('reads every page and saves only the final sync token', () => {
      calendarSync.syncToken = 'current';
      const pages: any[] = [];
      (global as any).Calendar.Events.list.mockImplementation(
        (_id: string, opts: any) => {
          if (opts.singleEvents) return { items: [] };
          pages.push([opts.syncToken, opts.pageToken]);
          return pages.length < 7
            ? { items: [], nextPageToken: `p${pages.length + 1}` }
            : { items: [], nextSyncToken: 'final' };
        }
      );

      calendarSync.sync();

      expect(pages[0]).toEqual(['current', undefined]);
      expect(pages[6]).toEqual(['current', 'p7']);
      const saved = mockProperties.setProperty.mock.calls.filter(
        ([key]) => key === 'syncToken'
      );
      expect(saved).toEqual([['syncToken', 'final']]);
    });

    it('should handle full sync', () => {
      // Mock Calendar.Events.list to return empty result to prevent infinite loop
      (global as any).Calendar.Events.list.mockReturnValue({
        items: [],
        nextPageToken: null,
        nextSyncToken: 'next-sync-token',
      });

      calendarSync.sync(true);

      expect(mockProperties.deleteProperty).toHaveBeenCalledWith('syncToken');
      expect((global as any).Calendar.Events.list).toHaveBeenCalledWith(
        'test-calendar-id',
        expect.objectContaining({
          singleEvents: false,
          timeMin: expect.any(String),
          timeMax: expect.any(String),
          showDeleted: false,
        })
      );
    });

    it('should use sync token for incremental sync', () => {
      calendarSync.syncToken = 'test-sync-token';

      // Mock Calendar.Events.list to return empty result to prevent infinite loop
      (global as any).Calendar.Events.list.mockReturnValue({
        items: [],
        nextPageToken: null,
        nextSyncToken: 'next-sync-token',
      });

      calendarSync.sync();

      expect((global as any).Calendar.Events.list).toHaveBeenCalledWith(
        'test-calendar-id',
        expect.objectContaining({
          syncToken: 'test-sync-token',
        })
      );
    });

    it('should update sync token after successful sync', () => {
      // Mock Calendar.Events.list to return empty result to prevent infinite loop
      (global as any).Calendar.Events.list.mockReturnValue({
        items: [],
        nextPageToken: null,
        nextSyncToken: 'next-sync-token',
      });

      calendarSync.sync();

      expect(mockProperties.setProperty).toHaveBeenCalledWith(
        'syncToken',
        'next-sync-token'
      );
    });

    it('should not update sync token in DEBUG mode', () => {
      ctx.DEBUG = true;

      // Mock Calendar.Events.list to return empty result to prevent infinite loop
      (global as any).Calendar.Events.list.mockReturnValue({
        items: [],
        nextPageToken: null,
        nextSyncToken: 'next-sync-token',
      });

      calendarSync.sync();

      expect(mockProperties.setProperty).not.toHaveBeenCalled();
    });

    it('colorizes a series but creates no note or blocker for it', () => {
      const series = {
        ...mockEvents.items[0],
        recurrence: ['RRULE:FREQ=WEEKLY'],
      };
      (global as any).Calendar.Events.list.mockImplementation(
        (_id: string, opts: any) => ({
          items: opts.singleEvents ? [] : [series],
        })
      );
      const mockMeeting = {
        title: 'Weekly',
        event: series,
        note: jest.fn(() => null),
        blockers: jest.fn(() => null),
        isExternal: jest.fn(() => true),
        createBlocker: jest.fn(() => true),
        createNote: jest.fn(),
        colorize: jest.fn(),
      };
      (Meeting as jest.Mock).mockImplementationOnce(() => mockMeeting);

      calendarSync.sync();

      expect(mockMeeting.colorize).toHaveBeenCalled();
      expect(mockMeeting.createNote).not.toHaveBeenCalled();
      expect(mockMeeting.createBlocker).not.toHaveBeenCalled();
    });

    it.each([
      ['far-off occurrence', 40, 'series-id', null, 0, 0],
      ['past occurrence', -10, 'series-id', null, 0, 0],
      ['upcoming occurrence', 2, 'series-id', null, 1, 0],
      ['far-off occurrence with a note', 40, 'series-id', {}, 0, 1],
      ['far-off single meeting', 40, undefined, null, 1, 0],
    ])(
      'handles notes of a changed %s',
      (_name, days, recurringEventId, note, created, updated) => {
        const at = (hours: number) => ({
          dateTime: new Date(
            Date.now() + (days * 24 + hours) * 3600 * 1000
          ).toISOString(),
        });
        const event = {
          ...mockEvents.items[0],
          recurringEventId,
          start: at(0),
          end: at(1),
        };
        (global as any).Calendar.Events.list.mockImplementation(
          (_id: string, opts: any) => ({
            items: opts.singleEvents ? [] : [event],
          })
        );
        const mockMeeting = {
          title: 'Weekly',
          event,
          note: jest.fn(() => note),
          blockers: jest.fn(() => []),
          isExternal: jest.fn(() => true),
          createBlocker: jest.fn(() => true),
          createNote: jest.fn(),
          updateNote: jest.fn(),
          colorize: jest.fn(),
        };
        (Meeting as jest.Mock).mockImplementationOnce(() => mockMeeting);

        calendarSync.sync();

        expect(mockMeeting.createNote).toHaveBeenCalledTimes(created);
        expect(mockMeeting.updateNote).toHaveBeenCalledTimes(updated);
      }
    );

    it('reads every page of upcoming recurring instances', () => {
      const occurrence = (id: string) => ({
        ...mockEvents.items[0],
        id,
        recurringEventId: 'series-id',
      });
      (global as any).Calendar.Events.list.mockImplementation(
        (_id: string, opts: any) => {
          if (!opts.singleEvents) return { items: [] };
          return opts.pageToken === 'p2'
            ? { items: [occurrence('second')] }
            : { items: [occurrence('first')], nextPageToken: 'p2' };
        }
      );
      (Meeting as jest.Mock).mockClear();

      calendarSync.sync();

      const ids = (Meeting as jest.Mock).mock.calls.map(([, e]) => e.id);
      expect(ids).toEqual(['first', 'second']);
    });

    it('should process upcoming recurring instances outside the sync token', () => {
      const instance = {
        id: 'series-id_20240115T140000Z',
        recurringEventId: 'series-id',
        summary: 'Weekly',
        status: 'confirmed',
        start: { dateTime: '2024-01-15T14:00:00Z' },
        end: { dateTime: '2024-01-15T15:00:00Z' },
      };
      (global as any).Calendar.Events.list.mockImplementation(
        (_id: string, opts: any) =>
          opts.singleEvents
            ? { items: [instance, { ...mockEvents.items[0] }] }
            : { items: [], nextPageToken: null, nextSyncToken: 'tok' }
      );
      (Meeting as jest.Mock).mockClear();

      calendarSync.sync();

      expect((global as any).Calendar.Events.list).toHaveBeenCalledWith(
        'test-calendar-id',
        expect.objectContaining({ singleEvents: true })
      );
      expect(Meeting).toHaveBeenCalledTimes(1);
      expect(Meeting).toHaveBeenCalledWith(ctx, instance);
    });

    it('should log summary statistics', () => {
      const mockMeeting = {
        title: 'Test Meeting',
        event: { status: 'confirmed' },
        note: jest.fn(() => null),
        blockers: jest.fn(() => null),
        isExternal: jest.fn(() => true),
        is1to1: jest.fn(() => false),
        createBlocker: jest.fn(() => true),
        createNote: jest.fn(),
        colorize: jest.fn(),
      };

      (Meeting as jest.Mock).mockReturnValue(mockMeeting);

      // Mock Calendar.Events.list to return events to test statistics
      (global as any).Calendar.Events.list.mockReturnValue({
        items: [mockEvents.items[0]], // Return one event
        nextPageToken: null,
        nextSyncToken: 'next-sync-token',
      });

      calendarSync.sync();

      expect(ctx.log.info).toHaveBeenCalledWith('1 blockers created');
      expect(ctx.log.info).toHaveBeenCalledWith('1 notes created');
    });
  });
});
