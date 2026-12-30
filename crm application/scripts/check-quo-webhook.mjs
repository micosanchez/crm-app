// Self-check for src/lib/quoWebhook.ts and src/lib/followUps.ts.
// Run: node --experimental-strip-types scripts/check-quo-webhook.mjs
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { verifySignature, parseEvent, optKeyword } from '../src/lib/quoWebhook.ts';
import { dueQuoteFollowUps, dueReviewRequests, firstName } from '../src/lib/followUps.ts';

// ---- signature (Svix-style, Quo 2026-03-30) ----
const key = 'whsec_' + Buffer.from('test-signing-key').toString('base64');
const other = 'whsec_' + Buffer.from('other').toString('base64');
const body = JSON.stringify({ type: 'message.received' });
const ts = '1764600000';
const nowSec = 1764600060;
const sign = (k, t = ts, b = body) => 'v1,' + createHmac('sha256', Buffer.from(k.replace(/^whsec_/, ''), 'base64')).update(`msg_1.${t}.${b}`).digest('base64');
const hdr = (sig, t = ts) => ({ id: 'msg_1', timestamp: t, signature: sig });
assert.equal(verifySignature(body, hdr(sign(key)), [key], nowSec), true);
assert.equal(verifySignature(body, hdr(`v1,AAAA ${sign(key)}`), [key], nowSec), true, 'any listed v1 signature may match');
assert.equal(verifySignature(body, hdr(sign(key)), [other, key], nowSec), true, 'any stored key may match');
assert.equal(verifySignature(body + ' ', hdr(sign(key)), [key], nowSec), false, 'tampered body');
assert.equal(verifySignature(body, hdr(sign(other)), [key], nowSec), false, 'wrong key');
assert.equal(verifySignature(body, hdr(sign(key, '1764590000'), '1764590000'), [key], nowSec), false, 'stale timestamp');
assert.equal(verifySignature(body, hdr(sign(key)), [], nowSec), false, 'no keys');
assert.equal(verifySignature(body, { id: null, timestamp: ts, signature: sign(key) }, [key], nowSec), false);

// ---- events ----
const OWN = ['+17345378061'];
const msg = (type, direction, ctx, text = ' Hi ') => ({ type, data: { resource: { id: 'AC1', direction, text, createdAt: '2026-12-01T15:00:00Z' }, context: ctx } });
const call = (direction, status, external = ['+1 (734) 555-1234'], extra = {}) => ({ type: 'call.completed', data: { resource: { id: 'CA1', direction, status, createdAt: '2026-12-01T15:00:00Z', ...extra }, context: { participants: { workspace: ['+17345378061'], external, resolution: 'available' } } } });
assert.deepEqual(parseEvent(msg('message.received', 'incoming', { senderIdentifier: '+1 (734) 555-1234', recipientIdentifiers: ['+17345378061'] }), OWN),
  { kind: 'message', id: 'AC1', direction: 'inbound', phone: '+17345551234', body: 'Hi', at: '2026-12-01T15:00:00Z' });
const out = parseEvent(msg('message.delivered', 'outgoing', { senderIdentifier: '+17345378061', recipientIdentifiers: ['+17345551234'] }, 'On our way'), OWN);
assert.equal(out.direction, 'outbound'); assert.equal(out.phone, '+17345551234');
assert.deepEqual(parseEvent(call('incoming', 'unanswered', undefined, { hasVoicemail: true }), OWN), { kind: 'missed_call', id: 'CA1', phone: '+17345551234', at: '2026-12-01T15:00:00Z', voicemail: true });
assert.equal(parseEvent(call('incoming', 'abandoned'), OWN).kind, 'missed_call');
assert.equal(parseEvent(call('incoming', 'ai-handled'), OWN).kind, 'ignore', 'Sona answered: not missed');
assert.equal(parseEvent(call('incoming', 'answered'), OWN).kind, 'ignore');
assert.deepEqual(parseEvent(call('outgoing', 'unanswered'), OWN), { kind: 'outgoing_call', id: 'CA1', phone: '+17345551234', at: '2026-12-01T15:00:00Z', answered: false }, 'our own unanswered call is outreach, not a missed call');
assert.equal(parseEvent(call('outgoing', 'answered'), OWN).answered, true);
assert.equal(parseEvent(call('incoming', 'unanswered', []), OWN).kind, 'ignore', 'unknown caller');
assert.equal(parseEvent(msg('message.received', 'incoming', { senderIdentifier: '+17345378061' }), OWN).kind, 'ignore', 'own number');
assert.equal(parseEvent(msg('message.received', 'incoming', { senderIdentifier: 'internal-user' }), OWN).kind, 'ignore');
assert.equal(parseEvent({ type: 'contact.updated', data: { resource: { id: 'x' } } }, OWN).kind, 'ignore');
assert.equal(optKeyword(' stop '), 'stop');
assert.equal(optKeyword('Stop by tomorrow?'), null);
assert.equal(optKeyword('START'), 'start');
assert.equal(optKeyword('yes'), null);

// ---- quote follow-ups ----
const at = new Date('2026-12-10T15:00:00Z');
const d = (days) => new Date(at.getTime() - days * 864e5).toISOString();
const q = (id, sentDays, extra = {}) => ({ id, sent_at: d(sentDays), follow_up_count: 0, last_follow_up_at: null, last_inbound_at: null, ...extra });
assert.deepEqual(dueQuoteFollowUps([q('a', 1), q('b', 2.1), q('c', 15)], at).map((x) => x.id), ['b'], 'first nudge at 2 days, never past 14');
assert.deepEqual(dueQuoteFollowUps([q('d', 6, { follow_up_count: 1, last_follow_up_at: d(2) }), q('e', 6, { follow_up_count: 1, last_follow_up_at: d(3.1) })], at).map((x) => x.id), ['e'], 'second nudge 3 days after the first');
assert.equal(dueQuoteFollowUps([q('f', 9, { follow_up_count: 2, last_follow_up_at: d(4) })], at).length, 0, 'max two');
assert.equal(dueQuoteFollowUps([q('g', 3, { last_inbound_at: d(1) })], at).length, 0, 'they texted back: skip');
assert.equal(dueQuoteFollowUps([q('h', 3, { last_inbound_at: d(4) })], at).length, 1, 'old text before the quote: still nudge');
assert.equal(dueQuoteFollowUps([{ ...q('i', 3), sent_at: null }], at).length, 0);

// ---- review requests ----
const h = (hours) => new Date(at.getTime() - hours * 3600e3).toISOString();
assert.deepEqual(dueReviewRequests([{ id: 'r1', completed_at: h(5) }, { id: 'r2', completed_at: h(20) }, { id: 'r3', completed_at: h(24 * 8) }, { id: 'r4', completed_at: null }], at).map((j) => j.id), ['r2']);

// ---- names ----
assert.equal(firstName('Pat Doe'), 'Pat');
assert.equal(firstName('Epic Property Management'), undefined);
assert.equal(firstName(''), undefined);

console.log('check-quo-webhook: ok');
