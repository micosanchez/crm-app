'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { money2 } from '@/lib/money';
import { toast, confirmDialog } from '@/components/Feedback';

export interface ScrapSale {
  id: string; amount: number | string; sold_on: string; material: string | null;
  weight_lbs: number | string | null; sold_to: string | null; notes: string | null;
}

const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Detroit' });

/** Scrap sold from this job: extra income, staff only, never on the customer's quote or invoice. */
export default function ScrapSection({ jobId, sales }: { jobId: string; sales: ScrapSale[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState({ amount: '', sold_on: today(), material: '', weight_lbs: '', sold_to: '' });

  async function add(e: React.FormEvent) {
    e.preventDefault();
    const amount = Number(f.amount);
    if (!(amount > 0)) { toast('Enter what the scrap sold for.'); return; }
    setBusy(true);
    const { error } = await createClient().from('scrap_sales').insert({
      job_id: jobId, amount, sold_on: f.sold_on || today(),
      material: f.material.trim() || null, sold_to: f.sold_to.trim() || null,
      weight_lbs: f.weight_lbs ? Number(f.weight_lbs) : null,
    });
    setBusy(false);
    if (error) { toast(`Couldn't save scrap: ${error.message}`); return; }
    setF({ amount: '', sold_on: today(), material: '', weight_lbs: '', sold_to: '' });
    setOpen(false);
    toast('Scrap income added');
    router.refresh();
  }

  async function remove(s: ScrapSale) {
    if (!(await confirmDialog(`Remove ${money2(Number(s.amount))} scrap income?`, { danger: true, confirmLabel: 'Remove' }))) return;
    const { error } = await createClient().from('scrap_sales').update({ deleted_at: new Date().toISOString() }).eq('id', s.id);
    if (error) { toast(`Couldn't remove: ${error.message}`); return; }
    router.refresh();
  }

  return (
    <div style={{ borderTop: '1px solid var(--border-subtle)' }}>
      {sales.map((s) => (
        <div key={s.id} className="flex items-center justify-between gap-2 px-4 py-2 text-sm" style={{ borderTop: '1px solid var(--border-subtle)' }}>
          <div className="min-w-0">
            <p className="font-medium">Scrap{s.material && <span className="font-normal text-gray-500"> · {s.material}</span>}{s.sold_to && <span className="font-normal text-gray-500"> · {s.sold_to}</span>}</p>
            <p className="truncate text-xs text-gray-500">{s.sold_on}{s.weight_lbs != null && ` · ${Number(s.weight_lbs)} lbs`}{s.notes && ` · ${s.notes}`}</p>
          </div>
          <span className="flex shrink-0 items-center gap-2">
            <span className="font-semibold text-green-700">+{money2(Number(s.amount))}</span>
            <button type="button" onClick={() => remove(s)} className="text-xs text-gray-400 hover:text-red-600" aria-label="Remove scrap">✕</button>
          </span>
        </div>
      ))}
      {open ? (
        <form onSubmit={add} className="grid grid-cols-2 gap-2 px-4 py-3 sm:grid-cols-5" style={{ borderTop: '1px solid var(--border-subtle)' }}>
          <input className="input" inputMode="decimal" placeholder="Sold for $" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} required />
          <input className="input" type="date" value={f.sold_on} onChange={(e) => setF({ ...f, sold_on: e.target.value })} />
          <input className="input" placeholder="Material (steel, copper…)" value={f.material} onChange={(e) => setF({ ...f, material: e.target.value })} />
          <input className="input" inputMode="decimal" placeholder="Weight lbs" value={f.weight_lbs} onChange={(e) => setF({ ...f, weight_lbs: e.target.value })} />
          <input className="input" placeholder="Scrap yard" value={f.sold_to} onChange={(e) => setF({ ...f, sold_to: e.target.value })} />
          <div className="col-span-2 flex gap-2 sm:col-span-5">
            <button className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save scrap'}</button>
            <button type="button" className="btn-ghost" onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </form>
      ) : (
        <button type="button" onClick={() => setOpen(true)} className="block w-full px-4 py-2.5 text-center text-sm font-medium text-brand-600 hover:bg-gray-50" style={{ borderTop: '1px solid var(--border-subtle)' }}>
          + Add scrap income
        </button>
      )}
    </div>
  );
}
