// Self-check for phone push text helpers in src/lib/push.ts.
// Run: node --experimental-strip-types scripts/check-push.mjs
import assert from 'node:assert/strict';
import { pathFrom, cleanBody } from '../src/lib/pushText.ts';

assert.equal(pathFrom('Signed: Jane Doe https://crmsjh.netlify.app/jobs/42'), '/jobs/42');
assert.equal(pathFrom('Open https://crmsjh.netlify.app/inbox?p=%2B17345550100 now'), '/inbox?p=%2B17345550100');
assert.equal(pathFrom('No link here'), undefined);
assert.equal(pathFrom('https://evil.example/jobs/1'), undefined);
assert.equal(cleanBody('New request from Jane.\n\nhttps://crmsjh.netlify.app/requests/9'), 'New request from Jane.');
assert.equal(cleanBody('a   b\n c'), 'a b c');
const long = cleanBody('x'.repeat(500));
assert.equal(long.length, 180);
assert.ok(long.endsWith('…'));
console.log('check-push: ok');
