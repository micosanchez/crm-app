// Self-check for src/lib/leadAlerts.ts.
// Run: node --experimental-strip-types scripts/check-lead-alerts.mjs
import assert from 'node:assert/strict';
import { dueAlerts, alertText, inAlertHours } from '../src/lib/leadAlerts.ts';

const now = new Date('2026-12-01T15:00:00Z'); // 10:00 AM Detroit
const ago = (min) => new Date(now.getTime() - min * 60000).toISOString();
const lead = (id, min, extra = {}) => ({ id, name: 'Pat Doe', phone: '+17345551234', source: 'facebook_marketplace', created_at: ago(min), ...extra });

// 3 minutes old: nothing yet. 6 minutes: 5-minute alert. 20 minutes: straight to the 15-minute alert.
let due = dueAlerts([lead('a', 3), lead('b', 6), lead('c', 20)], new Set(), now);
assert.deepEqual(due.map((d) => [d.lead.id, d.level]), [['b', 5], ['c', 15]]);

// Already sent the 5-minute alert, still 6 minutes old: nothing. At 16 minutes: the 15-minute alert.
const sent5 = new Set(['sms:lead_alert_5|b']);
assert.equal(dueAlerts([lead('b', 6)], sent5, now).length, 0);
assert.deepEqual(dueAlerts([lead('b', 16)], sent5, now).map((d) => d.level), [15]);

// After the 15-minute alert, never again.
assert.equal(dueAlerts([lead('c', 300)], new Set(['sms:lead_alert_15|c']), now).length, 0);

// Text: internal, readable source, no underscores, hours past 2 hours, link to the leads board.
const t = alertText(dueAlerts([lead('b', 6)], new Set(), now)[0], 'https://crm.example');
assert.equal(t, 'New lead waiting 6 min: Pat Doe (facebook marketplace), +17345551234. https://crm.example/leads');
assert.match(alertText(dueAlerts([lead('d', 185, { name: null, source: 'unknown', phone: null })], new Set(), now)[0], 'u'), /^Still waiting 3 hr: Unknown\. u\/leads$/);

// Alert hours 7am–10pm Detroit (EST in December = UTC-5).
assert.equal(inAlertHours(new Date('2026-12-01T11:59:00Z')), false); // 6:59 AM
assert.equal(inAlertHours(new Date('2026-12-01T12:00:00Z')), true);  // 7:00 AM
assert.equal(inAlertHours(new Date('2026-12-02T02:59:00Z')), true);  // 9:59 PM
assert.equal(inAlertHours(new Date('2026-12-02T03:00:00Z')), false); // 10:00 PM

console.log('lead alerts: all checks passed');
