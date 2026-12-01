// Self-check for Phase 2: src/lib/booking.ts and src/lib/automations.ts.
// Run: node --experimental-strip-types scripts/check-phase2.mjs
import assert from 'node:assert/strict';
import { detroitToUtc, availableSlots, tomorrowWindow, reminderWhen, slotLabel, readBooking } from '../src/lib/booking.ts';
import { renderRule, unknownVars, decide } from '../src/lib/automations.ts';

// ---- Detroit time, both sides of DST ----
assert.equal(detroitToUtc(2026, 12, 5, '08:00').toISOString(), '2026-12-05T13:00:00.000Z', 'EST is UTC-5');
assert.equal(detroitToUtc(2026, 7, 4, '08:00').toISOString(), '2026-07-04T12:00:00.000Z', 'EDT is UTC-4');
assert.equal(detroitToUtc(2026, 11, 1, '17:45').toISOString(), '2026-11-01T22:45:00.000Z', 'day DST ends');

// ---- slots: the 0069 defaults, asked on Tue Dec 1 at noon Detroit ----
const settings = readBooking({
  days_ahead: 14, min_notice_hours: 24, max_jobs_per_slot: 1,
  week: { 1: [{ start: '17:45', end: '20:00' }], 2: [{ start: '17:45', end: '20:00' }], 3: [{ start: '17:45', end: '20:00' }], 4: [{ start: '17:45', end: '20:00' }], 5: [{ start: '17:45', end: '20:00' }], 6: [{ start: '08:00', end: '12:00' }, { start: '12:30', end: '16:30' }], 0: [] },
});
const now = new Date('2026-12-01T17:00:00Z');
const slots = availableSlots(settings, now, []);
// Weekday evenings Dec 2-4, 7-11, 14-15 = 10; Saturdays Dec 5 and 12, two each = 4. Tonight is inside the 24h notice.
assert.equal(slots.length, 14);
assert.equal(slots[0].start, '2026-12-02T22:45:00.000Z');
assert.equal(slots[0].label, 'Wednesday, Dec 2, 5:45 PM to 8:00 PM');
assert.ok(!slots.some((s) => new Date(s.start).getUTCDay() === 0), 'no Sundays');
const satMorning = slots.find((s) => s.start === '2026-12-05T13:00:00.000Z');
assert.ok(satMorning, 'Saturday morning offered');
// A job already in Saturday morning takes it out; the afternoon stays.
const busy = availableSlots(settings, now, [{ start: '2026-12-05T14:00:00Z', end: '2026-12-05T16:00:00Z' }]);
assert.equal(busy.length, 13);
assert.ok(busy.some((s) => s.start === '2026-12-05T17:30:00.000Z'), 'Saturday afternoon still open');
// A job with no end time still blocks the slot it starts in.
assert.equal(availableSlots(settings, now, [{ start: '2026-12-05T13:00:00Z', end: null }]).length, 13);
// Capacity 2 lets a second job share the slot.
assert.equal(availableSlots({ ...settings, max_jobs_per_slot: 2 }, now, [{ start: '2026-12-05T14:00:00Z', end: '2026-12-05T16:00:00Z' }]).length, 14);
// Missing settings row falls back to Saturdays only.
assert.ok(availableSlots(readBooking(null), now, []).every((s) => new Date(s.start).getUTCDay() === 6));

// ---- reminders: "tomorrow" is a Detroit calendar day ----
const tw = tomorrowWindow(now);
assert.equal(tw.from.toISOString(), '2026-12-02T05:00:00.000Z');
assert.equal(tw.to.toISOString(), '2026-12-03T05:00:00.000Z');
// Late evening Detroit (after midnight UTC) still means the next Detroit day.
assert.equal(tomorrowWindow(new Date('2026-12-02T03:30:00Z')).from.toISOString(), '2026-12-02T05:00:00.000Z');
assert.equal(reminderWhen(new Date('2026-12-05T13:00:00Z'), new Date('2026-12-05T17:00:00Z')), 'Saturday between 8:00 AM and 12:00 PM');
assert.equal(reminderWhen(new Date('2026-12-05T13:00:00Z'), null), 'Saturday at 8:00 AM');
assert.equal(slotLabel(new Date('2026-12-05T13:00:00Z'), null), 'Saturday, Dec 5, 8:00 AM');

// ---- rule templates ----
assert.equal(renderRule('Hi {first_name}, you\'re booked for {when}.', { first_name: 'Pat', when: 'Saturday' }), 'Hi Pat, you\'re booked for Saturday.');
assert.equal(renderRule('Hi {first_name}, just checking in.', {}), 'Hi, just checking in.', 'blank name reads cleanly');
assert.deepEqual(unknownVars('Hi {first_name}, {price} {nope} {price}'), ['price', 'nope']);
assert.deepEqual(unknownVars('Pick a day: {booking_link}'), []);

// ---- when a queued run still fires ----
const rule = { enabled: true, to_status: 'contacted', stop_if_replied: true };
const base = { rule, currentStatus: 'contacted', dueAt: '2026-12-04T17:00:00Z', queuedAt: '2026-12-01T17:00:00Z', lastInboundAt: null, now: new Date('2026-12-04T17:30:00Z') };
assert.deepEqual(decide(base), { go: true });
assert.equal(decide({ ...base, rule: { ...rule, enabled: false } }).go, false);
assert.equal(decide({ ...base, currentStatus: 'quoted' }).reason, 'moved on to quoted');
assert.equal(decide({ ...base, currentStatus: null }).reason, 'record not found');
assert.equal(decide({ ...base, lastInboundAt: '2026-12-02T10:00:00Z' }).reason, 'customer replied');
assert.deepEqual(decide({ ...base, lastInboundAt: '2026-11-30T10:00:00Z' }), { go: true }, 'a text from before the rule queued does not count');
assert.deepEqual(decide({ ...base, rule: { ...rule, stop_if_replied: false }, lastInboundAt: '2026-12-02T10:00:00Z' }), { go: true });
assert.equal(decide({ ...base, now: new Date('2026-12-08T17:00:01Z') }).reason, 'too late to send');

console.log('phase 2 checks: ok');
