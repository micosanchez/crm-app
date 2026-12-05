/**
 * Quote / invoice totals with line items and discounts.
 *
 * This is a MIRROR of public.doc_totals() (migration 0074) so the editor can show a live
 * preview. The database computes and stores the real numbers; nothing the browser or the
 * connector sends as a total is ever trusted.
 *
 *   line amount   = round(quantity × unit price, 2)
 *   line discount = fixed: value | percent: round(line amount × value / 100, 2)
 *   whole-doc     = fixed: value | percent: round((subtotal − line discounts) × value / 100, 2)
 *   total         = subtotal − all discounts, never below $0
 *     strict  → a discount that goes past $0 (on its line, or on the total) throws
 *     !strict → it is capped at what's left (used for live preview while typing)
 * Rounding is half away from zero, to the cent, like Postgres numeric round().
 */

export type DiscountKind = 'fixed' | 'percent';

export interface TotalsItem { key?: string; quantity: number | string; unit_price: number | string }
export interface TotalsDiscount { kind: DiscountKind; value: number | string; item_key?: string | null }

export interface DocTotals {
  subtotal: number;
  line_discount_total: number;
  discount_total: number;
  total: number;
  capped: boolean;
  lines: { key: string; amount: number; discount: number }[];
  /** dollar amount of each discount, same order as the input */
  discounts: number[];
}

export class TotalsError extends Error {}

/** Round to cents, half away from zero, without float drift (1.005 → 1.01). */
export function r2(x: number): number {
  if (!Number.isFinite(x)) return 0;
  const sign = x < 0 ? -1 : 1;
  const s = Math.abs(x).toFixed(8);
  return sign * Number(Math.round(Number(`${s}e2`)) + 'e-2');
}

const num = (v: number | string | null | undefined, d = 0) => {
  if (v === null || v === undefined || v === '') return d;
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
};

export function docTotals(items: TotalsItem[], discounts: TotalsDiscount[] = [], strict = true): DocTotals {
  const lines: { key: string; amount: number; left: number }[] = [];
  const byKey = new Map<string, { amount: number; left: number }>();
  let sub = 0;
  items.forEach((it, i) => {
    const q = num(it.quantity, 1);
    const u = num(it.unit_price, 0);
    if (strict && !(q > 0)) throw new TotalsError(`Line ${i + 1}: quantity must be more than 0`);
    if (strict && !(u >= 0)) throw new TotalsError(`Line ${i + 1}: unit price can't be negative. Use a discount instead.`);
    const amount = r2((Number.isFinite(q) ? q : 0) * (Number.isFinite(u) ? u : 0));
    const key = it.key ?? String(i + 1);
    const row = { key, amount, left: amount };
    lines.push(row);
    byKey.set(key, row);
    sub = r2(sub + amount);
  });

  const out: (number | null)[] = [];
  let lineDisc = 0;
  let capped = false;
  discounts.forEach((d, i) => {
    const n = i + 1;
    if (d.kind !== 'fixed' && d.kind !== 'percent') throw new TotalsError(`Discount ${n}: kind must be fixed or percent`);
    const v = num(d.value, NaN);
    if (!(v > 0)) throw new TotalsError(`Discount ${n}: value must be more than 0`);
    if (d.kind === 'percent' && v > 100) throw new TotalsError(`Discount ${n}: percent can't be more than 100`);
    const key = d.item_key ?? null;
    if (key === null || key === '') { out.push(null); return; }
    const line = byKey.get(key);
    if (!line) throw new TotalsError(`Discount ${n}: the line it applies to doesn't exist`);
    let amt = d.kind === 'fixed' ? r2(v) : r2((line.amount * v) / 100);
    if (amt > line.left) {
      if (strict) throw new TotalsError(`Discount ${n} ($${amt.toFixed(2)}) is more than what is left on its line ($${line.left.toFixed(2)})`);
      amt = line.left; capped = true;
    }
    line.left = r2(line.left - amt);
    lineDisc = r2(lineDisc + amt);
    out.push(amt);
  });

  const base = r2(sub - lineDisc);
  let remaining = base;
  let wholeDisc = 0;
  discounts.forEach((d, i) => {
    if (out[i] !== null) return;
    const v = num(d.value, 0);
    let amt = d.kind === 'fixed' ? r2(v) : r2((base * v) / 100);
    if (amt > remaining) {
      if (strict) throw new TotalsError(`Discount ${i + 1} ($${amt.toFixed(2)}) would take the total below $0 (only $${remaining.toFixed(2)} left)`);
      amt = Math.max(remaining, 0); capped = true;
    }
    remaining = r2(remaining - amt);
    wholeDisc = r2(wholeDisc + amt);
    out[i] = amt;
  });

  return {
    subtotal: sub,
    line_discount_total: lineDisc,
    discount_total: r2(lineDisc + wholeDisc),
    total: Math.max(r2(sub - lineDisc - wholeDisc), 0),
    capped,
    lines: lines.map((l) => ({ key: l.key, amount: l.amount, discount: r2(l.amount - l.left) })),
    discounts: out.map((x) => x ?? 0),
  };
}
