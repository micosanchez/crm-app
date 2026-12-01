// Self-check for Phase 4: src/lib/metaInbox.ts (Facebook/Instagram DM webhooks).
// Run: node --experimental-strip-types scripts/check-phase4.mjs
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { verifyMetaSignature, parseMetaWebhook, socialKey, parseSocialKey } from '../src/lib/metaInbox.ts';

// ---- signature ----
const raw = '{"object":"page"}';
const sig = 'sha256=' + createHmac('sha256', 'shh').update(raw).digest('hex');
assert.ok(verifyMetaSignature(raw, sig, 'shh'));
assert.ok(!verifyMetaSignature(raw + ' ', sig, 'shh'));
assert.ok(!verifyMetaSignature(raw, sig, 'other'));
assert.ok(!verifyMetaSignature(raw, null, 'shh'));
assert.ok(!verifyMetaSignature(raw, sig, undefined));
assert.ok(!verifyMetaSignature(raw, 'sha1=abc', 'shh'));

// ---- Facebook Page: inbound text, photo, echo; reads and deliveries dropped ----
const fb = parseMetaWebhook({ object: 'page', entry: [{ id: 'PAGE1', messaging: [
  { sender: { id: '111' }, recipient: { id: 'PAGE1' }, timestamp: 1764600000000, message: { mid: 'm1', text: ' Need a couch gone ' } },
  { sender: { id: '111' }, recipient: { id: 'PAGE1' }, timestamp: 1764600001000, message: { mid: 'm2', attachments: [{ type: 'image' }, { type: 'image' }] } },
  { sender: { id: 'PAGE1' }, recipient: { id: '111' }, timestamp: 1764600002000, message: { mid: 'm3', text: 'Sure, what day?', is_echo: true } },
  { sender: { id: '111' }, recipient: { id: 'PAGE1' }, timestamp: 1764600003000, read: { watermark: 1 } },
  { sender: { id: '111' }, recipient: { id: 'PAGE1' }, delivery: { mids: ['m3'] } },
  { sender: { id: '111' }, recipient: { id: 'PAGE1' }, message: { mid: 'm4', is_deleted: true } },
] }] });
assert.equal(fb.length, 3);
assert.deepEqual(fb[0], { channel: 'facebook', mid: 'm1', direction: 'inbound', other: '111', account: 'PAGE1', text: 'Need a couch gone', at: new Date(1764600000000).toISOString() });
assert.equal(fb[1].text, '(photo) (photo)');
assert.equal(fb[2].direction, 'outbound');
assert.equal(fb[2].other, '111');

// ---- Instagram ----
const ig = parseMetaWebhook({ object: 'instagram', entry: [{ id: 'IG1', messaging: [
  { sender: { id: '222' }, recipient: { id: 'IG1' }, timestamp: 1764600000000, message: { mid: 'i1', text: 'price for a hot tub?' } },
] }] });
assert.equal(ig.length, 1);
assert.equal(ig[0].channel, 'instagram');

// ---- anything else is ignored ----
assert.deepEqual(parseMetaWebhook({ object: 'whatsapp_business_account', entry: [] }), []);
assert.deepEqual(parseMetaWebhook(null), []);
assert.deepEqual(parseMetaWebhook({ object: 'page' }), []);

// ---- thread keys ----
assert.equal(socialKey('facebook', '12345'), 'fb:12345');
assert.deepEqual(parseSocialKey('ig:987654'), { channel: 'instagram', id: '987654' });
assert.equal(parseSocialKey('+13135550100'), null);
assert.equal(parseSocialKey('fb:abc'), null);

console.log('phase4 checks passed');
