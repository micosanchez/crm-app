// Totals math for itemized quotes/invoices (src/lib/docTotals.ts, the mirror of public.doc_totals).
// The same cases run against the database in supabase/tests/0074_itemized_totals_check.sql.
// Run: node --experimental-strip-types scripts/check-doc-totals.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { docTotals, r2 } from '../src/lib/docTotals.ts';

const cases = JSON.parse(readFileSync(new URL('./fixtures/doc-totals-cases.json', import.meta.url), 'utf8'));
const conv = (c) => ({
  items: c.items.map((it, i) => ({ key: String(i + 1), ...it })),
  discounts: c.discounts.map((d) => ({ kind: d.kind, value: d.value, item_key: d.line ? String(d.line) : null })),
});

let n = 0;
for (const c of cases) {
  const { items, discounts } = conv(c);
  if (c.rejects) {
    assert.throws(() => docTotals(items, discounts, true), new RegExp(c.rejects), `${c.name}: strict rejects`);
    if (c.capped) {
      const t = docTotals(items, discounts, false);
      for (const [k, v] of Object.entries(c.capped)) assert.deepEqual(t[k], v, `${c.name}: capped ${k}`);
      assert.equal(t.capped, true, `${c.name}: flagged as capped`);
      assert.ok(t.total >= 0, `${c.name}: never below $0`);
    }
  } else {
    const t = docTotals(items, discounts, true);
    for (const k of ['subtotal', 'discount_total', 'total', 'discounts']) if (k in c.expect) assert.deepEqual(t[k], c.expect[k], `${c.name}: ${k}`);
    if (c.expect.lines) assert.deepEqual(t.lines.map((l) => l.amount), c.expect.lines, `${c.name}: line totals`);
    if (c.expect.line_discounts) assert.deepEqual(t.lines.map((l) => l.discount), c.expect.line_discounts, `${c.name}: line discounts`);
    assert.equal(t.total, r2(t.subtotal - t.discount_total), `${c.name}: total = subtotal - discounts`);
  }
  n++;
}
assert.equal(r2(1.005), 1.01, 'no float drift');
assert.equal(r2(2.675), 2.68, 'no float drift');
assert.equal(r2(0.125), 0.13, 'half away from zero');
console.log(`doc totals: ${n} cases ok`);
