// Self-check for Phase 3: src/lib/emailInbox.ts and the Gmail script template.
// Run: node --experimental-strip-types scripts/check-phase3.mjs
import assert from 'node:assert/strict';
import { parseAddress, firstAddress, isAutomatedSender, stripQuoted, tokenMatches, classify } from '../src/lib/emailInbox.ts';
import { gmailScript } from '../src/lib/gmailScript.ts';

// ---- addresses ----
assert.deepEqual(parseAddress('Jane Doe <Jane.Doe@Example.com>'), { name: 'Jane Doe', email: 'jane.doe@example.com' });
assert.deepEqual(parseAddress('"Doe, Jane" <jd@x.org>'), { name: 'Doe, Jane', email: 'jd@x.org' });
assert.deepEqual(parseAddress('bob@shop.net'), { name: null, email: 'bob@shop.net' });
assert.deepEqual(parseAddress(''), { name: null, email: null });
assert.equal(firstAddress('"Doe, Jane" <jd@x.org>, other@y.com').email, 'jd@x.org');

// ---- machine senders are dropped, people are kept ----
for (const e of ['noreply@x.com', 'no-reply@acme.io', 'notifications@foo.com', 'mailer-daemon@googlemail.com', 'receipts@stripe.com', 'hello@quo.com'])
  assert.ok(isAutomatedSender(e), e);
for (const e of ['jane@gmail.com', 'pm@epicpm.com', 'nora.reply@yahoo.com'])
  assert.ok(!isAutomatedSender(e), e);

// ---- only the new part of a reply ----
const reply = 'Tuesday works!\n\nThanks,\nJane\n\nOn Mon, Dec 1, 2026 at 5:00 PM Sanchez Junk & Haul Co. <sanchezhaulco@gmail.com> wrote:\n> Does Tuesday work?\n> ';
assert.equal(stripQuoted(reply), 'Tuesday works!\n\nThanks,\nJane');
assert.equal(stripQuoted('Hi\n> quoted\nstill mine'), 'Hi\nstill mine');
assert.equal(stripQuoted('a'.repeat(50), 10), `${'a'.repeat(9)}…`);
assert.equal(stripQuoted(undefined), '');

// ---- token ----
assert.ok(tokenMatches('abc123', 'abc123'));
assert.ok(!tokenMatches('abc124', 'abc123'));
assert.ok(!tokenMatches(null, 'abc123'));
assert.ok(!tokenMatches('abc123', null));

// ---- direction ----
const own = ['sanchezhaulco@gmail.com'];
assert.deepEqual(classify({ id: '1', from: 'Jane <jane@gmail.com>', date: 'x' }, own), { direction: 'inbound', other: 'jane@gmail.com', name: 'Jane' });
assert.deepEqual(classify({ id: '2', from: 'Sanchez Junk & Haul Co. <SanchezHaulCo@gmail.com>', to: 'Jane <jane@gmail.com>', date: 'x' }, own),
  { direction: 'outbound', other: 'jane@gmail.com', name: 'Jane' });

// ---- script template carries the URL and token and only reads mail ----
const gs = gmailScript('https://crmsjh.netlify.app', 'tok123');
assert.ok(gs.includes("const CRM_URL = 'https://crmsjh.netlify.app/api/webhooks/email';"));
assert.ok(gs.includes("const TOKEN = 'tok123';"));
assert.ok(!/\.(addLabel|moveTo|markRead|forward|reply|trash|createDraft|sendEmail)/i.test(gs), 'script never changes the mailbox');

console.log('phase3 checks passed');
