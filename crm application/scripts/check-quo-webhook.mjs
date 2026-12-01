// Self-check for src/lib/quoWebhook.ts and src/lib/followUps.ts.
// Run: node --experimental-strip-types scripts/check-quo-webhook.mjs
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { verifySignature, parseEvent, optKeyword } from '../src/lib/quoWebhook.ts';
import { dueQuoteFollowUps, dueReviewRequests, firstName } from '../src/lib/followUps.ts';

// ---- signature ----
const key = Buffer.from('test-signing-key').toString('base64');
const body = JSON.stringify({ type: 'message.received' });
const ts = '1764600000000';
const digest = createHmac('sha256', Buffer.from(key, 'base64')).update(`${ts}.${body}`).digest('base64');
assert.equal(verifySignature(body, `hmac;1;${ts};${digest}`, key), true);
assert.equal(verifySignature(body + ' ', `hmac;1;${ts};${digest}`, key), false, 'tampered body');
assert.equal(verifySignature(body, `hmac;1;${ts};${digest}`, Buffer.from('other').toString('base64')), false, 'wrong key');
assert.equal(verifySignature(body, null, key), false);
assert.equal(verifySignature(body, 'garbage', key), false);

// ---- events ----
const OWN = ['+17345378061'];
const ev = (type, o) => ({ type, data: { object: { id: 'X1', createdAt: '2026-12-01T15:00:00Z', ...o } } });
assert.deepEqual(parseEvent(ev('message.received', { direction: 'incoming', from: '+1 (734) 555-1234', to: ['+17345378061'], body: ' Hi ' }), OWN),
  { kind: 'message', id: 'X1', direction: 'inbound', phone: '+17345551234', body: 'Hi', at: '2026-12-01T15:00:00Z' });
assert.equal(parseEvent(ev('message.delivered', { direction: 'outgoing', from: '+17345378061', to: ['+17345551234'], text: 'On our way' }), OWN).direction, 'outbound');
assert.equal(parseEvent(ev('call.completed', { direction: 'incoming', from: '+17345551234', to: '+17345378061', status: 'missed' }), OWN).kind, 'missed_call');
assert.equal(parseEvent(ev('call.completed', { direction: 'incoming', from: '+17345551234', status: 'completed', answeredAt: null }), OWN).kind, 'missed_call', 'voicemail = missed');
assert.equal(parseEvent(ev('call.completed', { direction: 'incoming', from: '+17345551234', status: 'completed', answeredAt: '2026-12-01T15:00:05Z' }), OWN).kind, 'ignore');
assert.equal(parseEvent(ev('call.completed', { direction: 'outgoing', to: '+17345551234', status: 'no-answer' }), OWN).kind, 'ignore', 'our own unanswered call is not a missed call');
assert.equal(parseEvent(ev('message.received', { direction: 'incoming', from: '+17345378061', body: 'x' }), OWN).kind, 'ignore', 'own number');
assert.equal(parseEvent(ev('message.received', { direction: 'incoming', from: 'shortcode 12345', body: 'x' }), OWN).kind, 'ignore');
assert.equal(parseEvent({ type: 'contact.updated', data: { object: {} } }, OWN).kind, 'ignore');
assert.equal(optKeyword(' stop '), 'stop');
assert.equal(optKeyword('Stop by tomorrow?'), null);
assert.equal(optKeyword('START'), 'start');
assert.equal(optKeyword('yes'), null);

// ---- quote follow-ups ----
const now = new Date('2026-12-10T15:00:00Z');
const d = (days) => new Date(now.getTime() - days * 864e5).toISOString();
const q = (id, sentDays, extra = {}) => ({ id, sent_at: d(sentDays), follow_up_count: 0, last_follow_up_at: null, last_inbound_at: null, ...extra });
assert.deepEqual(dueQuoteFollowUps([q('a', 1), q('b', 2.1), q('c', 15)], now).map((x) => x.id), ['b'], 'first nudge at 2 days, never past 14');
assert.deepEqual(dueQuoteFollowUps([q('d', 6, { follow_up_count: 1, last_follow_up_at: d(2) }), q('e', 6, { follow_up_count: 1, last_follow_up_at: d(3.1) })], now).map((x) => x.id), ['e'], 'second nudge 3 days after the first');
assert.equal(dueQuoteFollowUps([q('f', 9, { follow_up_count: 2, last_follow_up_at: d(4) })], now).length, 0, 'max two');
assert.equal(dueQuoteFollowUps([q('g', 3, { last_inbound_at: d(1) })], now).length, 0, 'they texted back: skip');
assert.equal(dueQuoteFollowUps([q('h', 3, { last_inbound_at: d(4) })], now).length, 1, 'old text before the quote: still nudge');
assert.equal(dueQuoteFollowUps([{ ...q('i', 3), sent_at: null }], now).length, 0);

// ---- review requests ----
const h = (hours) => new Date(now.getTime() - hours * 3600e3).toISOString();
assert.deepEqual(dueReviewRequests([{ id: 'r1', completed_at: h(5) }, { id: 'r2', completed_at: h(20) }, { id: 'r3', completed_at: h(24 * 8) }, { id: 'r4', completed_at: null }], now).map((j) => j.id), ['r2']);

// ---- names ----
assert.equal(firstName('Pat Doe'), 'Pat');
assert.equal(firstName('Epic Property Management'), undefined);
assert.equal(firstName(''), undefined);

console.log('check-quo-webhook: ok');
