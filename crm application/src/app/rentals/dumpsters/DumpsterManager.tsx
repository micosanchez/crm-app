'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { money, prettyDate } from '@/lib/rentals/format';
import { confirmDialog, toast } from '@/components/Feedback';

export type Trailer = { id: string; name: string; capacity_cy: number | null; max_load_lbs: number | null; status: 'active' | 'shop' | 'retired'; notes: string | null };
type Inv = { id: string; status: string; total: number; amount_paid: number | null; voided_at: string | null; deleted_at: string | null };
export type Dumpster = {
  id: string; rental_number: string; trailer_id: string; job_id: string; drop_date: string; pickup_date: string; status: 'booked' | 'out' | 'picked_up' | 'done' | 'cancelled';
  price: number; extra_day_fee: number | null; extra_charge: number; debris: string | null; notes: string | null; dumped_on: string | null;
  jobs: { id: string; address: string | null; scheduled_start: string | null; customer_id: string; customers: { name: string; phone: string | null } | null; invoices: Inv[] } | null;
};
type Customer = { id: string; name: string; address: string | null };
type Form = { id?: string; out?: boolean; customer_id: string; customer_name: string; customer_phone: string; address: string; trailer_id: string; drop_date: string; drop_time: string; pickup_date: string; price: string; extra_day_fee: string; debris: string; notes: string };
type Step = { r: Dumpster; step: 'pickup' | 'dump'; on: string; extra: string; cost: string; site: string; weight: string };

const MAX_TRAILERS = 5;   // also enforced in the database (0075)
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 864e5);
const LABEL = { booked: 'Booked', out: 'At customer', picked_up: 'Full, needs dumping', done: 'Done', cancelled: 'Cancelled' };
const TONE = { booked: 'bg-blue-100 text-blue-700', out: 'bg-emerald-100 text-emerald-700', picked_up: 'bg-amber-100 text-amber-700', done: 'bg-gray-100 text-gray-700', cancelled: 'bg-red-50 text-red-600' };

function Field({ label, children, wide }: { label: string; children: React.ReactNode; wide?: boolean }) {
  return <label className={`block text-xs font-medium text-gray-600 ${wide ? 'col-span-2 md:col-span-4' : ''}`}>{label}<div className="mt-1">{children}</div></label>;
}

export default function DumpsterManager({ trailers, rentals, past, customers, today }: { trailers: Trailer[]; rentals: Dumpster[]; past: Dumpster[]; customers: Customer[]; today: string }) {
  const router = useRouter();
  const [form, setForm] = useState<Form | null>(null);
  const [trailer, setTrailer] = useState<Partial<Trailer> | null>(null);
  const [step, setStep] = useState<Step | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const bookable = trailers.filter((t) => t.status === 'active');
  const nameOf = (id: string) => trailers.find((t) => t.id === id)?.name ?? 'Retired trailer';
  const inUse = (id: string) => rentals.find((r) => r.trailer_id === id && (r.status === 'out' || r.status === 'picked_up'));
  /** Rental holding this trailer on a day. A late or still-full trailer holds through today. */
  const holding = (id: string, day: string) => rentals.find((r) => r.trailer_id === id && r.drop_date <= day && (day < r.pickup_date || (r.status !== 'booked' && day <= today)));

  /** Runs one write; shows the database's own message on failure so a double-booking is explained. */
  async function run(write: () => PromiseLike<{ error: { message: string } | null }>, done: string): Promise<boolean> {
    if (busy) return false;
    setBusy(true); setErr(null);
    try {
      const { error } = await write();
      if (error) { setErr(error.message); return false; }
      toast(done, 'info'); setForm(null); setStep(null); setTrailer(null); router.refresh();
      return true;
    } catch (e) { setErr((e as Error).message); return false; } finally { setBusy(false); }
  }
  const doStep = (r: Dumpster, s: string, p: Record<string, string>, done: string) => run(() => createClient().rpc('dumpster_step', { p_id: r.id, p_step: s, p }), done);

  function openBooking(trailer_id = bookable[0]?.id ?? '', drop_date = today) {
    setErr(null); setTrailer(null); setStep(null);
    setForm({ customer_id: '', customer_name: '', customer_phone: '', address: '', trailer_id, drop_date, drop_time: '18:00', pickup_date: addDays(drop_date, 3), price: '', extra_day_fee: '', debris: '', notes: '' });
  }
  function saveBooking(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    const { id, out, ...f } = form;
    if (!id) { run(() => createClient().rpc('dumpster_book', { p: f }), 'Booked.'); return; }
    const p = { pickup_date: f.pickup_date, price: f.price, extra_day_fee: f.extra_day_fee, notes: f.notes, ...(out ? {} : { trailer_id: f.trailer_id, drop_date: f.drop_date }) };
    run(() => createClient().rpc('dumpster_step', { p_id: id, p_step: 'edit', p }), 'Saved.');
  }
  function saveTrailer(e: React.FormEvent) {
    e.preventDefault();
    if (!trailer) return;
    const row = { name: trailer.name?.trim(), capacity_cy: trailer.capacity_cy || null, max_load_lbs: trailer.max_load_lbs || null, notes: trailer.notes?.trim() || null };
    const t = createClient().from('dumpster_trailers');
    run(() => (trailer.id ? t.update(row).eq('id', trailer.id) : t.insert(row)), 'Trailer saved.');
  }
  const setStatus = (t: Trailer, status: Trailer['status']) => run(() => createClient().from('dumpster_trailers').update({ status }).eq('id', t.id), 'Trailer updated.');
  async function invoice(r: Dumpster) {
    if (busy) return;
    setBusy(true); setErr(null);
    try {
      const res = await fetch('/api/invoices', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ job_id: r.job_id }) });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error ?? 'Could not make the invoice.');
      router.push(`/invoices/${j.invoice.id}`);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }
  const liveInvoice = (r: Dumpster) => r.jobs?.invoices?.find((i) => !i.voided_at && !i.deleted_at);
  const InvoiceLink = ({ r }: { r: Dumpster }) => { const i = liveInvoice(r); return i
    ? <Link className="btn-ghost" href={`/invoices/${i.id}`}>Invoice: {i.status} {money(i.total)}</Link>
    : <button className="btn-ghost" disabled={busy} onClick={() => invoice(r)}>Make invoice</button>; };

  const strip = Array.from({ length: 14 }, (_, i) => addDays(today, i));
  const f = form;
  return (
    <div className="space-y-4">
      {err && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{err}</p>}
      <div className="flex flex-wrap gap-2">
        <button className="btn-primary" disabled={!bookable.length} onClick={() => openBooking()}>+ Book a dumpster</button>
        <button className="btn-ghost" disabled={trailers.length >= MAX_TRAILERS} onClick={() => { setErr(null); setForm(null); setTrailer({}); }}>+ Add trailer ({trailers.length} of {MAX_TRAILERS})</button>
      </div>

      {trailer && <form onSubmit={saveTrailer} className="card grid grid-cols-2 gap-3 md:grid-cols-4">
        <p className="panel-label col-span-2 md:col-span-4">{trailer.id ? 'Edit trailer' : 'New trailer'}</p>
        <Field label="Name"><input className="input" required placeholder="Trailer 2 (6.4x14)" value={trailer.name ?? ''} onChange={(e) => setTrailer({ ...trailer, name: e.target.value })} /></Field>
        <Field label="Holds (cubic yards)"><input className="input" type="number" min="0.1" step="0.1" value={trailer.capacity_cy ?? ''} onChange={(e) => setTrailer({ ...trailer, capacity_cy: e.target.value ? Number(e.target.value) : null })} /></Field>
        <Field label="Max load (lbs)"><input className="input" type="number" min="1" step="1" value={trailer.max_load_lbs ?? ''} onChange={(e) => setTrailer({ ...trailer, max_load_lbs: e.target.value ? Number(e.target.value) : null })} /></Field>
        <Field label="Notes"><input className="input" value={trailer.notes ?? ''} onChange={(e) => setTrailer({ ...trailer, notes: e.target.value })} /></Field>
        <div className="col-span-2 flex gap-2 md:col-span-4"><button className="btn-primary" disabled={busy}>Save trailer</button><button type="button" className="btn-ghost" onClick={() => setTrailer(null)}>Close</button></div>
      </form>}

      {f && <form onSubmit={saveBooking} className="card grid grid-cols-2 gap-3 md:grid-cols-4">
        <p className="panel-label col-span-2 md:col-span-4">{f.id ? 'Change rental' : 'Book a dumpster'}</p>
        {!f.id && <>
          <Field label="Customer" wide><select className="input" value={f.customer_id} onChange={(e) => { const c = customers.find((x) => x.id === e.target.value); setForm({ ...f, customer_id: e.target.value, address: f.address || c?.address || '' }); }}><option value="">New customer</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
          {!f.customer_id && <><Field label="New customer name"><input className="input" required value={f.customer_name} onChange={(e) => setForm({ ...f, customer_name: e.target.value })} /></Field><Field label="Phone"><input className="input" type="tel" value={f.customer_phone} onChange={(e) => setForm({ ...f, customer_phone: e.target.value })} /></Field></>}
          <Field label="Drop-off address" wide><input className="input" required value={f.address} onChange={(e) => setForm({ ...f, address: e.target.value })} /></Field>
        </>}
        {!f.out && <>
          <Field label="Trailer"><select className="input" required value={f.trailer_id} onChange={(e) => setForm({ ...f, trailer_id: e.target.value })}>{trailers.filter((t) => t.status === 'active' || t.id === f.trailer_id).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>
          <Field label="Drop off"><input className="input" type="date" required value={f.drop_date} onChange={(e) => { const d = e.target.value; setForm({ ...f, drop_date: d, pickup_date: d && f.drop_date ? addDays(d, Math.max(1, daysBetween(f.drop_date, f.pickup_date))) : f.pickup_date }); }} /></Field>
        </>}
        {!f.id && <Field label="Drop-off time"><input className="input" type="time" required value={f.drop_time} onChange={(e) => setForm({ ...f, drop_time: e.target.value })} /></Field>}
        <Field label="Pick up"><input className="input" type="date" required min={f.drop_date ? addDays(f.drop_date, 1) : undefined} value={f.pickup_date} onChange={(e) => setForm({ ...f, pickup_date: e.target.value })} /></Field>
        <Field label="Price ($)"><input className="input" type="number" required min="0.01" step="0.01" inputMode="decimal" value={f.price} onChange={(e) => setForm({ ...f, price: e.target.value })} /></Field>
        <Field label="Each extra day ($)"><input className="input" type="number" min="0" step="0.01" inputMode="decimal" placeholder="None" value={f.extra_day_fee} onChange={(e) => setForm({ ...f, extra_day_fee: e.target.value })} /></Field>
        {!f.id && <Field label="What's going in it"><input className="input" placeholder="Bathroom demo" value={f.debris} onChange={(e) => setForm({ ...f, debris: e.target.value })} /></Field>}
        <Field label="Private notes" wide><input className="input" placeholder="Gate code, where to park it" value={f.notes} onChange={(e) => setForm({ ...f, notes: e.target.value })} /></Field>
        <div className="col-span-2 flex gap-2 md:col-span-4"><button className="btn-primary" disabled={busy}>{busy ? 'Saving…' : f.id ? 'Save changes' : 'Book it'}</button><button type="button" className="btn-ghost" onClick={() => setForm(null)}>Close</button></div>
      </form>}

      <section className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {trailers.map((t) => { const now = inUse(t.id); const next = rentals.find((r) => r.trailer_id === t.id && r.status === 'booked'); return (
          <div key={t.id} className="card space-y-2">
            <div className="flex items-start justify-between gap-2"><p className="font-semibold">{t.name}</p><span className={`badge ${t.status === 'shop' ? 'bg-red-50 text-red-600' : now ? TONE[now.status] : 'bg-gray-100 text-gray-700'}`}>{t.status === 'shop' ? 'In the shop' : now ? LABEL[now.status] : 'Home'}</span></div>
            <p className="text-xs text-gray-500">{[t.capacity_cy && `${Number(t.capacity_cy)} yards`, t.max_load_lbs && `max ${t.max_load_lbs.toLocaleString('en-US')} lbs`].filter(Boolean).join(' · ') || 'No size set'}</p>
            {t.notes && <p className="text-xs text-gray-500">{t.notes}</p>}
            <p className="text-sm">{now ? `${now.jobs?.customers?.name ?? ''}, pickup ${prettyDate(now.pickup_date)}` : next ? `Next: ${next.jobs?.customers?.name ?? ''}, ${prettyDate(next.drop_date)}` : 'Nothing booked'}</p>
            <div className="grid grid-cols-7 gap-1" aria-label={`Next 14 days for ${t.name}`}>{strip.map((d) => { const h = holding(t.id, d); const day = <><span className="block text-[10px]">{prettyDate(d).slice(0, 3)}</span>{Number(d.slice(8))}</>; const cls = 'rounded py-1 text-center text-xs'; return h || t.status !== 'active'
              ? <span key={d} title={h ? `${h.jobs?.customers?.name ?? ''} (${LABEL[h.status]})` : 'In the shop'} className={`${cls} ${h ? TONE[h.status] : 'bg-gray-100 text-gray-400'}`}>{day}</span>
              : <button key={d} type="button" title={`Book ${prettyDate(d)}`} onClick={() => openBooking(t.id, d)} className={`${cls} border border-dashed border-gray-300 text-gray-500 hover:border-brand-500`}>{day}</button>; })}</div>
            <div className="flex flex-wrap gap-3 text-xs"><button className="py-1 underline" onClick={() => { setErr(null); setForm(null); setTrailer(t); }}>Edit</button>
              <button className="py-1 underline" disabled={busy} onClick={() => setStatus(t, t.status === 'shop' ? 'active' : 'shop')}>{t.status === 'shop' ? 'Back in service' : 'Send to shop'}</button>
              {!now && !next && <button className="py-1 underline" disabled={busy} onClick={async () => { if (await confirmDialog(`Retire ${t.name}? Its past rentals are kept.`, { confirmLabel: 'Retire' })) setStatus(t, 'retired'); }}>Retire</button>}</div>
          </div>); })}
      </section>

      <section className="space-y-2">
        <p className="panel-label">Current rentals ({rentals.length})</p>
        {!rentals.length && <p className="text-sm text-gray-500">No dumpsters booked. Tap an open day above to book one.</p>}
        {rentals.map((r) => { const lateDays = r.status === 'out' ? Math.max(0, daysBetween(r.pickup_date, today)) : 0; const s = step?.r.id === r.id ? step : null; return (
          <div key={r.id} className="card space-y-2">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <p className="font-semibold"><Link className="underline" href={`/jobs/${r.job_id}`}>{r.rental_number}</Link> · {r.jobs?.customers?.name}</p>
              <span className="flex gap-1">{lateDays > 0 && <span className="badge bg-red-100 text-red-700">{lateDays} {lateDays === 1 ? 'day' : 'days'} late</span>}<span className={`badge ${TONE[r.status]}`}>{LABEL[r.status]}</span></span>
            </div>
            <p className="text-sm">{nameOf(r.trailer_id)} · {prettyDate(r.drop_date)} to {prettyDate(r.pickup_date)} · {money(Number(r.price) + Number(r.extra_charge))}{r.extra_day_fee ? ` · ${money(r.extra_day_fee)} each extra day` : ''}</p>
            <p className="text-xs text-gray-500">{r.jobs?.address}{r.debris ? ` · ${r.debris}` : ''}{r.notes ? ` · ${r.notes}` : ''}</p>
            <div className="flex flex-wrap gap-2">
              {r.status === 'booked' && <button className="btn-primary" disabled={busy} onClick={() => doStep(r, 'drop', { on: today }, 'Dropped off.')}>Dropped off</button>}
              {r.status === 'out' && <button className="btn-primary" disabled={busy} onClick={() => setStep({ r, step: 'pickup', on: today, extra: liveInvoice(r) || !r.extra_day_fee || !lateDays ? '' : (lateDays * Number(r.extra_day_fee)).toFixed(2), cost: '', site: '', weight: '' })}>Picked up</button>}
              {r.status === 'picked_up' && <button className="btn-primary" disabled={busy} onClick={() => setStep({ r, step: 'dump', on: today, extra: '', cost: '', site: 'Taylor Hills', weight: '' })}>Dumped</button>}
              {r.jobs?.address && <a className="btn-ghost" href={`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(r.jobs.address)}`} target="_blank" rel="noreferrer">Navigate</a>}
              {r.jobs?.customers?.phone && <a className="btn-ghost" href={`tel:${r.jobs.customers.phone}`}>Call</a>}
              <InvoiceLink r={r} />
              {(r.status === 'booked' || r.status === 'out') && <button className="btn-ghost" onClick={() => { setErr(null); setTrailer(null); setForm({ id: r.id, out: r.status === 'out', customer_id: '', customer_name: '', customer_phone: '', address: '', trailer_id: r.trailer_id, drop_date: r.drop_date, drop_time: '', pickup_date: r.pickup_date, price: String(r.price), extra_day_fee: r.extra_day_fee == null ? '' : String(r.extra_day_fee), debris: '', notes: r.notes ?? '' }); window.scrollTo({ top: 0, behavior: 'smooth' }); }}>Change</button>}
              {r.status === 'booked' && <button className="btn-ghost" disabled={busy} onClick={async () => { if (await confirmDialog(`Cancel ${r.rental_number} for ${r.jobs?.customers?.name}?`, { confirmLabel: 'Cancel rental' })) doStep(r, 'cancel', {}, 'Rental cancelled.'); }}>Cancel</button>}
              {(r.status === 'out' || r.status === 'picked_up') && <button className="btn-ghost" disabled={busy} onClick={() => doStep(r, 'undo', {}, 'Moved back a step.')}>Undo</button>}
            </div>
            {s && <form className="grid grid-cols-2 gap-3 border-t pt-3 md:grid-cols-4" onSubmit={(e) => { e.preventDefault(); doStep(r, s.step, s.step === 'pickup' ? { on: s.on, extra_charge: s.extra } : { on: s.on, dump_cost: s.cost, dump_site: s.site, weight_lbs: s.weight }, s.step === 'pickup' ? 'Picked up.' : 'Dumped. The trailer is free.'); }}>
              <Field label={s.step === 'pickup' ? 'Picked up on' : 'Dumped on'}><input className="input" type="date" required max={today} value={s.on} onChange={(e) => setStep({ ...s, on: e.target.value })} /></Field>
              {s.step === 'pickup' ? <Field label="Extra days charge ($)"><input className="input" type="number" min="0" step="0.01" inputMode="decimal" placeholder="None" value={s.extra} onChange={(e) => setStep({ ...s, extra: e.target.value })} /></Field> : <>
                <Field label="Dump fee ($)"><input className="input" type="number" min="0" step="0.01" inputMode="decimal" placeholder="Add later" value={s.cost} onChange={(e) => setStep({ ...s, cost: e.target.value })} /></Field>
                <Field label="Dump site"><input className="input" value={s.site} onChange={(e) => setStep({ ...s, site: e.target.value })} /></Field>
                <Field label="Load weight (lbs)"><input className="input" type="number" min="1" step="1" placeholder="From the ticket" value={s.weight} onChange={(e) => setStep({ ...s, weight: e.target.value })} /></Field></>}
              <div className="col-span-2 flex gap-2 md:col-span-4"><button className="btn-primary" disabled={busy}>{s.step === 'pickup' ? 'Save pickup' : 'Save and free the trailer'}</button><button type="button" className="btn-ghost" onClick={() => setStep(null)}>Close</button></div>
            </form>}
          </div>); })}
      </section>

      {past.length > 0 && <section className="space-y-2"><p className="panel-label">Finished (last {past.length})</p>
        {past.map((r) => <div key={r.id} className="card flex flex-wrap items-center justify-between gap-2 text-sm"><p><Link className="underline" href={`/jobs/${r.job_id}`}>{r.rental_number}</Link> · {r.jobs?.customers?.name} · {nameOf(r.trailer_id)} · dumped {prettyDate(r.dumped_on)}</p><InvoiceLink r={r} /></div>)}
      </section>}
    </div>
  );
}
