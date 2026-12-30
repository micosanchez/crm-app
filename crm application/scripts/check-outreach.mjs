import assert from 'node:assert/strict';
import { followUpDate, parseOutreachText } from '../src/lib/outreach.ts';

assert.equal(followUpDate('2026-12-30', 0), '2026-12-30');
assert.equal(followUpDate('2026-12-30', 1), '2026-12-31');
assert.equal(followUpDate('2026-12-30', 3), '2027-01-04', 'Saturday rolls to Monday');
assert.equal(followUpDate('2026-12-30', 4), '2027-01-04', 'Sunday rolls to Monday');

const p = (s) => { const r = parseOutreachText(s); return [r.name, r.place]; };
assert.deepEqual(p('Hi Chad, Mico here with Sanchez Junk & Haul Co. Saw your rental at 100 Oak Rd in Taylor. If the last tenant'), ['Chad', '100 Oak Rd in Taylor']);
assert.deepEqual(p("Hi Aaron, saw 100 Elm Dr in Flat Rock is coming soon. If your sellers"), ['Aaron', '100 Elm Dr in Flat Rock']);
assert.deepEqual(p("Hi Abe, Mico with Sanchez. Saw your rental at 100 O'Connor Ave in Allen Park. If"), ['Abe', "100 O'Connor Ave in Allen Park"]);
assert.deepEqual(p('Hi Ann, saw your rental at 100 Oak Ave Unit 2 in Lincoln Park. If'), ['Ann', '100 Oak Ave Unit 2 in Lincoln Park']);
assert.deepEqual(p('Hi Bo, saw your rental at 100 3rd St in Wyandotte. If'), ['Bo', '100 3rd St in Wyandotte']);
assert.deepEqual(p('Hi Achamma, this is Mico. I saw your rental at 100 Goddard Rd Unit 4. If'), ['Achamma', '100 Goddard Rd Unit 4']);
assert.deepEqual(p('Hey!! Is this the deck company??'), [null, null]);
assert.deepEqual(p('Hello! Thank you for signing!'), [null, null]);
assert.deepEqual(p('Yoo, let me know when you are free'), [null, null]);
console.log('check-outreach: ok');
