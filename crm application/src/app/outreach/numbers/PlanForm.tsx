'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { toast } from '@/components/Feedback';

/** Start date, length and daily goal, plus the two numbers behind the runway. */
export default function PlanForm({ start, days, goal, cash, need }: { start: string | null; days: number; goal: number; cash: number; need: number }) {
  const router = useRouter();
  const [f, setF] = useState({ start: start ?? '', days: String(days), goal: String(goal), cash: cash ? String(cash) : '', need: need ? String(need) : '' });
  const [busy, setBusy] = useState(false);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const { error } = await createClient().from('app_settings').upsert([
      { key: 'outreach_plan', value: { start_on: f.start || null, days: Number(f.days), daily_goal: Number(f.goal) } },
      { key: 'cash_reserve', value: Number(f.cash || 0) },
      { key: 'required_owner_income', value: Number(f.need || 0) },
    ], { onConflict: 'key' });
    setBusy(false);
    if (error) { toast(`Couldn't save: ${error.message}`, 'error'); return; }
    toast('Saved');
    router.refresh();
  }
  const field = (k: keyof typeof f, label: string, props: React.InputHTMLAttributes<HTMLInputElement>) => (
    <label className="block"><span className="panel-label mb-1 block">{label}</span><input className="input min-h-[44px]" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} {...props} /></label>
  );
  return (
    <form onSubmit={save} className="card grid grid-cols-2 gap-3">
      {field('start', 'Start date', { type: 'date' })}
      {field('days', 'Business days', { type: 'number', min: 1, max: 1000, required: true, inputMode: 'numeric' })}
      {field('goal', 'Outreaches a day', { type: 'number', min: 1, max: 1000, required: true, inputMode: 'numeric' })}
      {field('cash', 'Cash on hand $', { type: 'number', min: 0, step: '0.01', inputMode: 'decimal' })}
      {field('need', 'You need a month $', { type: 'number', min: 0, step: '0.01', inputMode: 'decimal' })}
      <div className="flex items-end"><button className="btn-primary min-h-[44px] w-full" disabled={busy}>{busy ? 'Saving…' : 'Save plan'}</button></div>
    </form>
  );
}
