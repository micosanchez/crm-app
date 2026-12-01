/**
 * Customer slot booking — pure logic, no I/O (scripts/check-quo-webhook.mjs tests it directly).
 * Hours live in app_settings.booking_slots (migration 0069), in Detroit time.
 */
export const TZ = 'America/Detroit';

export interface BookingSettings {
  days_ahead: number;
  min_notice_hours: number;
  max_jobs_per_slot: number;
  /** "0" (Sunday) … "6" (Saturday) → windows in Detroit wall time, "HH:MM". */
  week: Record<string, { start: string; end: string }[]>;
}

export const DEFAULT_BOOKING: BookingSettings = {
  days_ahead: 14, min_notice_hours: 24, max_jobs_per_slot: 1,
  week: { '0': [], '6': [{ start: '08:00', end: '12:00' }, { start: '12:30', end: '16:30' }] },
};

export interface Slot { start: string; end: string; label: string }
export interface Busy { start: string; end: string | null }

/** Detroit wall-clock parts for an instant. */
export function detroitParts(d: Date) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short',
  }).formatToParts(d).map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour, min: +p.minute, weekday: p.weekday as string };
}

/** The UTC instant for a Detroit wall time (DST-safe: corrects the offset once after the first guess). */
export function detroitToUtc(y: number, m: number, d: number, hhmm: string): Date {
  const [h, min] = hhmm.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, h, min);
  const offset = (t: number) => {
    const p = detroitParts(new Date(t));
    return Date.UTC(p.y, p.m - 1, p.d, p.h, p.min) - t;
  };
  let t = guess - offset(guess);
  t = guess - offset(t);
  return new Date(t);
}

const fmt = (d: Date, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', { timeZone: TZ, ...o }).format(d);

/** "Saturday, Dec 6, 8:00 AM to 12:00 PM" */
export function slotLabel(start: Date, end: Date | null): string {
  const day = fmt(start, { weekday: 'long', month: 'short', day: 'numeric' });
  const t = (d: Date) => fmt(d, { hour: 'numeric', minute: '2-digit' });
  return end ? `${day}, ${t(start)} to ${t(end)}` : `${day}, ${t(start)}`;
}

/** "Saturday between 8:00 AM and 12:00 PM" for the reminder text (the date is "tomorrow"). */
export function reminderWhen(start: Date, end: Date | null): string {
  const day = fmt(start, { weekday: 'long' });
  const t = (d: Date) => fmt(d, { hour: 'numeric', minute: '2-digit' });
  return end ? `${day} between ${t(start)} and ${t(end)}` : `${day} at ${t(start)}`;
}

/** Open slots from now through days_ahead, minus slots already holding max_jobs_per_slot jobs. */
export function availableSlots(s: BookingSettings, now: Date, busy: Busy[]): Slot[] {
  const out: Slot[] = [];
  const earliest = now.getTime() + s.min_notice_hours * 3600e3;
  const today = detroitParts(now);
  for (let i = 0; i <= s.days_ahead; i++) {
    // Noon UTC on the Detroit calendar day keeps the weekday right across DST.
    const base = new Date(Date.UTC(today.y, today.m - 1, today.d + i, 12));
    const dow = String(base.getUTCDay());
    for (const w of s.week[dow] ?? []) {
      const start = detroitToUtc(base.getUTCFullYear(), base.getUTCMonth() + 1, base.getUTCDate(), w.start);
      const end = detroitToUtc(base.getUTCFullYear(), base.getUTCMonth() + 1, base.getUTCDate(), w.end);
      if (start.getTime() < earliest) continue;
      const taken = busy.filter((b) => {
        const bs = Date.parse(b.start);
        const be = b.end ? Date.parse(b.end) : bs + 1;
        return bs < end.getTime() && be > start.getTime();
      }).length;
      if (taken >= s.max_jobs_per_slot) continue;
      out.push({ start: start.toISOString(), end: end.toISOString(), label: slotLabel(start, end) });
    }
  }
  return out;
}

/** [start, end) of tomorrow in Detroit, as UTC instants. */
export function tomorrowWindow(now: Date): { from: Date; to: Date } {
  const p = detroitParts(now);
  const t1 = new Date(Date.UTC(p.y, p.m - 1, p.d + 1, 12));
  const t2 = new Date(Date.UTC(p.y, p.m - 1, p.d + 2, 12));
  return {
    from: detroitToUtc(t1.getUTCFullYear(), t1.getUTCMonth() + 1, t1.getUTCDate(), '00:00'),
    to: detroitToUtc(t2.getUTCFullYear(), t2.getUTCMonth() + 1, t2.getUTCDate(), '00:00'),
  };
}

/** Merge stored settings over the defaults so a half-filled row still works. */
export function readBooking(v: unknown): BookingSettings {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<BookingSettings>;
  return { ...DEFAULT_BOOKING, ...o, week: o.week ?? DEFAULT_BOOKING.week };
}
