'use client';
import { docTotals, TotalsError, type DocTotals } from '@/lib/docTotals';
import type { DocItem, DocDiscountLine } from '@/components/EstimateDocument';

/* Lines + discounts editor for itemized quotes. Pure UI: the parent owns the state and
   saves through the save_estimate_lines RPC, where the database computes the totals. */

export interface EditLine { title: string; description: string; quantity: string; unit_price: string }
export interface EditDiscount { label: string; kind: 'fixed' | 'percent'; value: string; line: number | null }

export const emptyLine = (): EditLine => ({ title: '', description: '', quantity: '1', unit_price: '' });
export const emptyDiscount = (): EditDiscount => ({ label: '', kind: 'fixed', value: '', line: null });

const money = (n: number) => `$${(Number(n) || 0).toFixed(2)}`;

/** Totals for the preview (capped while typing) plus the strict verdict the save will get. */
export function previewTotals(lines: EditLine[], discounts: EditDiscount[]): { t: DocTotals; problem: string | null } {
  const items = lines.map((l, i) => ({ key: String(i + 1), quantity: l.quantity || '1', unit_price: l.unit_price || '0' }));
  const ds = discounts
    .filter((d) => Number(d.value) > 0)
    .map((d) => ({ kind: d.kind, value: d.value, item_key: d.line ? String(d.line) : null }));
  let t: DocTotals;
  try { t = docTotals(items, ds, false); } catch (e) {
    t = docTotals(items.map((x) => ({ ...x, quantity: Math.max(Number(x.quantity) || 0, 0), unit_price: Math.max(Number(x.unit_price) || 0, 0) })), [], false);
    return { t, problem: (e as Error).message };
  }
  let problem: string | null = null;
  try { docTotals(items, ds, true); } catch (e) { if (e instanceof TotalsError) problem = e.message; }
  return { t, problem };
}

/** Customer-facing preview rows (same shape estimate_by_token returns). */
export function previewDoc(lines: EditLine[], discounts: EditDiscount[]): { items: DocItem[]; discounts: DocDiscountLine[]; t: DocTotals } {
  const { t } = previewTotals(lines, discounts);
  const live = discounts.map((d, i) => ({ d, i })).filter(({ d }) => Number(d.value) > 0);
  const amountOf = (k: number) => t.discounts[k] ?? 0;
  const items: DocItem[] = lines.map((l, i) => ({
    description: l.title || `Line ${i + 1}`,
    details: l.description || null,
    quantity: Number(l.quantity) || 1,
    unit_price: Number(l.unit_price) || 0,
    amount: t.lines[i]?.amount ?? 0,
    discounts: live.map((x, k) => ({ x, k })).filter(({ x }) => x.d.line === i + 1)
      .map(({ x, k }) => ({ label: x.d.label || 'Discount', amount: amountOf(k) })),
  }));
  const whole = live.map((x, k) => ({ x, k })).filter(({ x }) => !x.d.line)
    .map(({ x, k }) => ({ label: x.d.label || 'Discount', amount: amountOf(k) }));
  return { items, discounts: whole, t };
}

function move<T>(arr: T[], i: number, dir: -1 | 1): T[] {
  const j = i + dir;
  if (j < 0 || j >= arr.length) return arr;
  const out = arr.slice();
  [out[i], out[j]] = [out[j]!, out[i]!];
  return out;
}

export default function LineItemsEditor({ lines, discounts, onChange }: {
  lines: EditLine[];
  discounts: EditDiscount[];
  onChange: (lines: EditLine[], discounts: EditDiscount[]) => void;
}) {
  const { t, problem } = previewTotals(lines, discounts);

  const setLine = (i: number, patch: Partial<EditLine>) => onChange(lines.map((l, k) => (k === i ? { ...l, ...patch } : l)), discounts);
  const setDisc = (i: number, patch: Partial<EditDiscount>) => onChange(lines, discounts.map((d, k) => (k === i ? { ...d, ...patch } : d)));

  function moveLine(i: number, dir: -1 | 1) {
    const j = i + dir;
    if (j < 0 || j >= lines.length) return;
    // discounts follow their line
    const remap = (n: number | null) => (n === i + 1 ? j + 1 : n === j + 1 ? i + 1 : n);
    onChange(move(lines, i, dir), discounts.map((d) => ({ ...d, line: remap(d.line) })));
  }
  function removeLine(i: number) {
    if (lines.length <= 1) return;
    const kept = discounts.filter((d) => d.line !== i + 1).map((d) => ({ ...d, line: d.line && d.line > i + 1 ? d.line - 1 : d.line }));
    onChange(lines.filter((_, k) => k !== i), kept);
  }

  return (
    <div className="space-y-4">
      <div className="space-y-3">
        <label className="block text-xs font-bold uppercase tracking-wide text-gray-400">Line items</label>
        {lines.map((l, i) => (
          <div key={i} className="space-y-2 rounded-lg border border-line-subtle p-3">
            <div className="flex items-center gap-2">
              <span className="w-6 shrink-0 text-xs font-bold text-gray-400">{i + 1}</span>
              <input className="input min-w-0 flex-1 font-semibold" placeholder="Line title, e.g. TV disposal fee (4 TVs)" value={l.title} onChange={(e) => setLine(i, { title: e.target.value })} />
              <div className="flex shrink-0 gap-1">
                <button type="button" className="btn-ghost px-2" aria-label="Move line up" disabled={i === 0} onClick={() => moveLine(i, -1)}>↑</button>
                <button type="button" className="btn-ghost px-2" aria-label="Move line down" disabled={i === lines.length - 1} onClick={() => moveLine(i, 1)}>↓</button>
                <button type="button" className="btn-ghost px-2" aria-label="Remove line" disabled={lines.length <= 1} onClick={() => removeLine(i)}>✕</button>
              </div>
            </div>
            <textarea className="input w-full" rows={2} placeholder="Description the customer reads (optional)" value={l.description} onChange={(e) => setLine(i, { description: e.target.value })} />
            <div className="flex items-end gap-2">
              <div className="w-20">
                <label className="block text-[11px] text-gray-500">Qty</label>
                <input className="input w-full" inputMode="decimal" value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value.replace(/[^0-9.]/g, '') })} />
              </div>
              <div className="flex-1">
                <label className="block text-[11px] text-gray-500">Unit price</label>
                <div className="relative">
                  <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-400">$</span>
                  <input className="input w-full pl-7" inputMode="decimal" placeholder="0.00" value={l.unit_price} onChange={(e) => setLine(i, { unit_price: e.target.value.replace(/[^0-9.]/g, '') })} />
                </div>
              </div>
              <div className="w-24 pb-2 text-right text-sm font-semibold tabular-nums">{money(t.lines[i]?.amount ?? 0)}</div>
            </div>
          </div>
        ))}
        <button type="button" className="btn-ghost w-full justify-center" onClick={() => onChange([...lines, emptyLine()], discounts)}>+ Add line</button>
      </div>

      <div className="space-y-3">
        <label className="block text-xs font-bold uppercase tracking-wide text-gray-400">Discounts</label>
        {discounts.map((d, i) => (
          <div key={i} className="space-y-2 rounded-lg border border-emerald-200 bg-emerald-50/40 p-3">
            <div className="flex items-center gap-2">
              <input className="input min-w-0 flex-1" placeholder="Label the customer sees, e.g. TV disposal fee waived" value={d.label} onChange={(e) => setDisc(i, { label: e.target.value })} />
              <div className="flex shrink-0 gap-1">
                <button type="button" className="btn-ghost px-2" aria-label="Move discount up" disabled={i === 0} onClick={() => onChange(lines, move(discounts, i, -1))}>↑</button>
                <button type="button" className="btn-ghost px-2" aria-label="Move discount down" disabled={i === discounts.length - 1} onClick={() => onChange(lines, move(discounts, i, 1))}>↓</button>
                <button type="button" className="btn-ghost px-2" aria-label="Remove discount" onClick={() => onChange(lines, discounts.filter((_, k) => k !== i))}>✕</button>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select className="input w-auto" value={d.kind} onChange={(e) => setDisc(i, { kind: e.target.value as EditDiscount['kind'] })}>
                <option value="fixed">$ off</option>
                <option value="percent">% off</option>
              </select>
              <input className="input w-24" inputMode="decimal" placeholder={d.kind === 'percent' ? '10' : '25.00'} value={d.value} onChange={(e) => setDisc(i, { value: e.target.value.replace(/[^0-9.]/g, '') })} />
              <select className="input w-auto min-w-0 flex-1" value={d.line ?? ''} onChange={(e) => setDisc(i, { line: e.target.value ? Number(e.target.value) : null })}>
                <option value="">Whole quote</option>
                {lines.map((l, k) => <option key={k} value={k + 1}>Line {k + 1}{l.title ? `: ${l.title.slice(0, 40)}` : ''}</option>)}
              </select>
              <span className="ml-auto text-sm font-semibold tabular-nums text-emerald-700">−{money(Number(d.value) > 0 ? (t.discounts[discounts.filter((x, k) => k < i && Number(x.value) > 0).length] ?? 0) : 0)}</span>
            </div>
          </div>
        ))}
        <button type="button" className="btn-ghost w-full justify-center" onClick={() => onChange(lines, [...discounts, emptyDiscount()])}>+ Add discount</button>
      </div>

      <div className="rounded-lg bg-gray-50 p-3 text-sm">
        <div className="flex justify-between"><span className="text-gray-500">Subtotal</span><span className="tabular-nums">{money(t.subtotal)}</span></div>
        {t.discount_total > 0 && <div className="flex justify-between text-emerald-700"><span>Discounts</span><span className="tabular-nums">−{money(t.discount_total)}</span></div>}
        <div className="mt-1 flex justify-between border-t pt-1 text-base font-bold"><span>Total</span><span className="tabular-nums">{money(t.total)}</span></div>
        {problem && <p className="mt-2 text-sm text-red-600">{problem}</p>}
        <p className="mt-1 text-xs text-gray-400">The CRM recalculates these totals when you save.</p>
      </div>
    </div>
  );
}
