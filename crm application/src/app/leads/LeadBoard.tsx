'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { mutate } from '@/lib/offline/sync';
import { LEAD_PIPELINE, LEAD_SOURCES, type Lead, type LeadStatus, type LeadSource, type ServiceType } from '@/lib/types';
import { toast, promptDialog } from '@/components/Feedback';

const LABELS: Record<LeadStatus, string> = {
  new: 'New', contacted: 'Contacted', estimate_sent: 'Estimate sent',
  accepted: 'Accepted', scheduled: 'Scheduled', won: 'Won', lost: 'Lost',
};

export default function LeadBoard({ leads: initial }: { leads: Lead[] }) {
  const router = useRouter();
  const [leads, setLeads] = useState(initial);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dragId, setDragId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState({ name: '', phone: '', address: '', source: 'google' as LeadSource, service: 'junk_removal' as ServiceType, est_value: '', notes: '', follow_up_on: '' });

  async function createEstimate(l: Lead) {
    // Multi-step (customer → estimate → link); opens the new estimate, so needs connectivity.
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      toast('Creating an estimate needs a connection. Reconnect and try again.');
      return;
    }
    setBusy(true);
    const supabase = createClient();
    let customerId = l.customer_id;
    if (!customerId) {
      const { data: customer, error: custErr } = await supabase
        .from('customers')
        .insert({ name: l.name, phone: l.phone, address: l.address, lead_source: l.source })
        .select()
        .single();
      if (custErr) { setBusy(false); toast(`Couldn't create customer: ${custErr.message}`); return; }
      customerId = customer?.id ?? null;
      if (customerId) await supabase.from('leads').update({ customer_id: customerId }).eq('id', l.id);
    }
    if (!customerId) { setBusy(false); toast('Could not create customer for this lead.'); return; }
    const { data: estimate, error: estErr } = await supabase
      .from('estimates')
      .insert({ customer_id: customerId, lead_id: l.id, notes: l.notes })
      .select()
      .single();
    if (estErr) { setBusy(false); toast(`Couldn't create estimate: ${estErr.message}`); return; }
    await supabase.from('leads').update({ status: 'estimate_sent' }).eq('id', l.id);
    setBusy(false);
    if (estimate) router.push(`/estimates/${estimate.id}`);
  }

  function startEdit(l: Lead) {
    setEditingId(l.id);
    setForm({
      name: l.name, phone: l.phone ?? '', address: l.address ?? '',
      source: l.source, service: l.service,
      est_value: l.est_value != null ? String(l.est_value) : '', notes: l.notes ?? '',
      follow_up_on: l.follow_up_on ?? '',
    });
    setOpen(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function moveLead(id: string, status: LeadStatus) {
    const prev = leads.find((l) => l.id === id)?.status;
    const revert = () => prev && setLeads((ls) => ls.map((l) => (l.id === id ? { ...l, status: prev } : l)));

    let reasonLost: string | null = null;
    if (status === 'lost') {
      reasonLost = await promptDialog('Why was this lead lost? (price / timing / competitor / no response / other)') || null;
    }
    setLeads((ls) => ls.map((l) => (l.id === id ? { ...l, status } : l)));

    if (status === 'won') {
      // Convert: create customer (if none) so the lead becomes real business — multi-step, needs connectivity.
      const lead = leads.find((l) => l.id === id);
      if (lead && !lead.customer_id) {
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          revert();
          toast('Marking a lead won creates a customer — you need to be online for this.');
          return;
        }
        const supabase = createClient();
        const { data: customer, error: custErr } = await supabase
          .from('customers')
          .insert({ name: lead.name, phone: lead.phone, address: lead.address, lead_source: lead.source })
          .select()
          .single();
        if (custErr) { revert(); toast(`Couldn't convert lead: ${custErr.message}`); return; }
        if (customer) {
          await supabase.from('leads').update({ status, customer_id: customer.id }).eq('id', id);
          router.refresh();
          return;
        }
      }
    }

    const payload = status === 'lost' ? { status, reason_lost: reasonLost } : { status };
    const res = await mutate({ table: 'leads', op: 'update', id, label: 'lead', payload });
    if (res.status === 'failed') { revert(); toast(`Couldn't update lead: ${res.error}`); return; }
    router.refresh();
  }

  async function addLead(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const payload = {
      name: form.name, phone: form.phone || null, address: form.address || null,
      source: form.source, service: form.service,
      est_value: form.est_value ? Number(form.est_value) : null,
      notes: form.notes || null,
      follow_up_on: form.follow_up_on || null,
    };
    const res = editingId
      ? await mutate({ table: 'leads', op: 'update', id: editingId, label: 'lead', payload })
      : await mutate({ table: 'leads', op: 'insert', label: 'lead', payload });
    setBusy(false);
    if (res.status === 'failed') { toast(`Couldn't save lead: ${res.error}`); return; }
    setOpen(false);
    setEditingId(null);
    setForm({ name: '', phone: '', address: '', source: 'google', service: 'junk_removal', est_value: '', notes: '', follow_up_on: '' });
    router.refresh();
  }

  return (
    <div className="space-y-4">
      {!open ? (
        <button className="btn-primary" onClick={() => setOpen(true)}>+ New lead</button>
      ) : (
        <form onSubmit={addLead} className="card grid gap-3 md:grid-cols-3">
          <input className="input" placeholder="Name *" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <input className="input" placeholder="Phone" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
          <input className="input" placeholder="Address" value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />
          <select className="input" value={form.source} onChange={(e) => setForm({ ...form, source: e.target.value as LeadSource })}>
            {LEAD_SOURCES.map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}
          </select>
          <select className="input" value={form.service} onChange={(e) => setForm({ ...form, service: e.target.value as ServiceType })}>
            <option value="junk_removal">Junk removal</option>
            <option value="landscaping">Landscaping</option>
            <option value="other">Other</option>
          </select>
          <input className="input" type="number" step="0.01" placeholder="Est. value $" value={form.est_value} onChange={(e) => setForm({ ...form, est_value: e.target.value })} />
          <div>
            <label className="panel-label mb-1 block">Follow up on</label>
            <input className="input" type="date" value={form.follow_up_on} onChange={(e) => setForm({ ...form, follow_up_on: e.target.value })} />
          </div>
          <input className="input md:col-span-2" placeholder="Notes" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
          <div className="flex gap-2">
            <button className="btn-primary" disabled={busy}>{busy ? 'Saving…' : editingId ? 'Save changes' : 'Add lead'}</button>
            <button type="button" className="btn-ghost" onClick={() => { setOpen(false); setEditingId(null); }}>Cancel</button>
          </div>
        </form>
      )}

      <div className="flex gap-3 overflow-x-auto pb-4">
        {LEAD_PIPELINE.map((status) => {
          const col = leads.filter((l) => l.status === status);
          return (
            <div key={status}
              className={`min-w-[210px] flex-1 rounded-xl p-2 ${status === 'won' ? 'bg-brand-50' : status === 'lost' ? 'bg-red-50' : 'bg-gray-100'}`}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => dragId && moveLead(dragId, status)}>
              <p className="mb-2 px-1 text-sm font-semibold text-gray-600">{LABELS[status]} <span className="text-gray-400">({col.length})</span></p>
              <div className="space-y-2">
                {col.map((l) => (
                  <div key={l.id} draggable
                    onDragStart={() => setDragId(l.id)}
                    onDragEnd={() => setDragId(null)}
                    className="cursor-grab rounded-lg border border-gray-200 bg-white p-3 shadow-sm">
                    <div className="flex items-start justify-between gap-1">
                      <p className="font-medium">{l.name}</p>
                      <button className="shrink-0 text-xs text-gray-400 hover:text-brand-700" onClick={() => startEdit(l)}>Edit</button>
                    </div>
                    <p className="text-xs text-gray-500">{l.source.replace('_', ' ')} · {l.service.replace('_', ' ')}</p>
                    {l.est_value != null && <p className="text-xs font-semibold text-brand-700">~${Number(l.est_value).toFixed(0)}</p>}
                    {l.follow_up_on && status !== 'won' && status !== 'lost' && (
                      <p className={`text-xs font-semibold ${l.follow_up_on <= new Date().toISOString().slice(0, 10) ? 'text-red-700' : 'text-gray-400'}`}>
                        Follow up {new Date(l.follow_up_on + 'T12:00:00').toLocaleDateString()}
                      </p>
                    )}
                    {status === 'lost' && l.reason_lost && <p className="text-xs text-gray-400">Lost: {l.reason_lost}</p>}
                    {l.phone && <a className="text-xs text-brand-700 hover:underline" href={`tel:${l.phone}`}>{l.phone}</a>}
                    {(status === 'new' || status === 'contacted') && (
                      <button className="mt-2 w-full rounded-md bg-brand-50 py-1 text-xs font-semibold text-brand-700 hover:bg-brand-100"
                        disabled={busy} onClick={() => createEstimate(l)}>
                        Create estimate
                      </button>
                    )}
                    {status !== 'won' && status !== 'lost' && (
                      <div className="mt-2 flex gap-1">
                        <button className="flex-1 rounded-md bg-gray-100 py-1 text-xs font-medium text-gray-600 hover:bg-brand-50"
                          onClick={() => moveLead(l.id, LEAD_PIPELINE[LEAD_PIPELINE.indexOf(status) + 1])}>
                          → {LABELS[LEAD_PIPELINE[LEAD_PIPELINE.indexOf(status) + 1]]}
                        </button>
                        <button className="rounded-md bg-gray-100 px-2 py-1 text-xs text-gray-500 hover:bg-red-50 hover:text-red-600"
                          onClick={() => moveLead(l.id, 'lost')}>✕</button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
