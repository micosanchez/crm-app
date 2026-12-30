'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { toast, confirmDialog } from '@/components/Feedback';
import { COMPANY_TYPES, type Prospect } from '@/lib/outreach';

type Co = { id: string; name: string };

/** Add or edit a person. Typing a company that isn't on file creates it. */
export default function PersonForm({ person, companies, initial = {} }: { person?: Prospect; companies: Co[]; initial?: Record<string, string> }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState({
    name: person?.name ?? initial.name ?? '', title: person?.title ?? '', company: person?.accounts_crm?.name ?? initial.company ?? '', company_type: 'property_manager',
    phone: person?.phone ?? initial.phone ?? '', email: person?.email ?? '', source_detail: person?.source_detail ?? initial.source_detail ?? '', notes: person?.notes ?? '',
  });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  const match = companies.find((c) => c.name.toLowerCase() === f.company.trim().toLowerCase());
  const newCompany = !!f.company.trim() && !match;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const db = createClient();
    if (!person) {
      const { data, error } = await db.rpc('add_prospects', { p_rows: [{ ...f, source: initial.phone ? 'text' : 'manual' }] });
      const r = data as { already_saved: number; rejected: { reason: string }[]; ids: string[] } | null;
      if (error || r?.rejected.length) { setBusy(false); toast(`Couldn't save: ${error?.message ?? r!.rejected[0].reason}`, 'error'); return; }
      if (r!.already_saved) toast('They were already saved. Here they are.');
      router.replace(`/outreach/${r!.ids[0]}`);
      return;
    }
    let account_id = match?.id ?? null;
    if (newCompany) {
      const { data, error } = await db.from('accounts_crm').insert({ name: f.company.trim(), type: f.company_type }).select('id').single();
      if (error) { setBusy(false); toast(`Couldn't add the company: ${error.message}`, 'error'); return; }
      account_id = data.id;
    }
    const t = (s: string) => s.trim() || null;
    const { error } = await db.from('prospects').update({
      name: f.name.trim(), title: t(f.title), account_id, phone: t(f.phone), email: t(f.email.toLowerCase()), source_detail: t(f.source_detail), notes: t(f.notes),
    }).eq('id', person.id);
    setBusy(false);
    if (error) { toast(error.code === '23505' ? 'Someone else is already saved with that phone or email.' : `Couldn't save: ${error.message}`, 'error'); return; }
    toast('Saved');
    router.refresh();
  }

  async function remove() {
    if (!(await confirmDialog(`Remove ${person!.name} from outreach? Their texts stay in the inbox.`, { confirmLabel: 'Remove' }))) return;
    const { error } = await createClient().from('prospects').update({ deleted_at: new Date().toISOString() }).eq('id', person!.id);
    if (error) { toast(`Couldn't remove them: ${error.message}`, 'error'); return; }
    router.replace('/outreach/people');
  }

  const field = (k: keyof typeof f, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className="block"><span className="panel-label mb-1 block">{label}</span><input className="input min-h-[44px]" value={f[k]} onChange={set(k)} {...props} /></label>
  );
  return (
    <form onSubmit={save} className="space-y-3">
      <div className="grid gap-3 md:grid-cols-2">
        {field('name', 'Name', { required: true, autoComplete: 'off' })}
        {field('title', 'Job title', { placeholder: 'Community manager' })}
        {field('company', 'Company', { list: 'companies', autoComplete: 'off' })}
        {newCompany && (
          <label className="block"><span className="panel-label mb-1 block">New company type</span>
            <select className="input min-h-[44px]" value={f.company_type} onChange={set('company_type')}>{Object.entries(COMPANY_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
          </label>
        )}
        {field('phone', 'Phone', { type: 'tel' })}
        {field('email', 'Email', { type: 'email' })}
        {field('source_detail', 'How you found them', { placeholder: 'Listing, sale, referral' })}
      </div>
      <datalist id="companies">{companies.map((c) => <option key={c.id} value={c.name} />)}</datalist>
      <label className="block"><span className="panel-label mb-1 block">Notes</span><textarea className="input" rows={3} value={f.notes} onChange={set('notes')} /></label>
      <div className="flex gap-2">
        <button className="btn-primary min-h-[44px]" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        {person && <button type="button" className="btn-ghost min-h-[44px]" onClick={remove}>Remove</button>}
      </div>
    </form>
  );
}
