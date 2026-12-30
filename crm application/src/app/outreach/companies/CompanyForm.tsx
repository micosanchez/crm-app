'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { toast } from '@/components/Feedback';
import { COMPANY_STAGE_LABEL, COMPANY_TYPES, type Company } from '@/lib/outreach';

/** Add or edit a company. `parentId` preselects who manages it. */
export default function CompanyForm({ company, companies, parentId }: { company?: Company; companies: { id: string; name: string }[]; parentId?: string }) {
  const router = useRouter();
  const blank = { name: '', type: parentId ? 'association' : 'property_manager', stage: 'prospect', phone: '', email: '', website: '', address: '', notes: '', parent_account_id: parentId ?? '' };
  const [f, setF] = useState<Record<string, string>>(company ? Object.fromEntries(Object.keys(blank).map((k) => [k, (company[k as keyof Company] as string | null) ?? ''])) : blank);
  const [busy, setBusy] = useState(false);
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!company && companies.some((c) => c.name.toLowerCase() === f.name.trim().toLowerCase())) { toast(`${f.name.trim()} is already saved.`, 'error'); return; }
    setBusy(true);
    const row = Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v.trim() || null]));
    const t = createClient().from('accounts_crm');
    const { error } = company ? await t.update(row).eq('id', company.id) : await t.insert(row);
    setBusy(false);
    if (error) { toast(`Couldn't save: ${error.message}`, 'error'); return; }
    toast('Saved');
    if (!company) setF(blank);
    router.refresh();
  }
  const field = (k: string, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className="block"><span className="panel-label mb-1 block">{label}</span><input className="input min-h-[44px]" value={f[k]} onChange={set(k)} {...props} /></label>
  );
  const pick = (k: string, label: string, opts: [string, string][]) => (
    <label className="block"><span className="panel-label mb-1 block">{label}</span><select className="input min-h-[44px]" value={f[k]} onChange={set(k)}>{opts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
  );
  return (
    <form onSubmit={save} className="space-y-3">
      <div className="grid gap-3 md:grid-cols-2">
        {field('name', 'Company name', { required: true })}
        {pick('type', 'Type', Object.entries(COMPANY_TYPES))}
        {pick('stage', 'Stage', Object.entries(COMPANY_STAGE_LABEL))}
        {pick('parent_account_id', 'Managed by', [['', 'Nobody'], ...companies.filter((c) => c.id !== company?.id).map((c) => [c.id, c.name] as [string, string])])}
        {field('phone', 'Main phone', { type: 'tel' })}
        {field('email', 'Email', { type: 'email' })}
        {field('website', 'Website')}
        {field('address', 'Address')}
      </div>
      <label className="block"><span className="panel-label mb-1 block">Notes</span><textarea className="input" rows={3} value={f.notes} onChange={set('notes')} /></label>
      <button className="btn-primary min-h-[44px]" disabled={busy}>{busy ? 'Saving…' : 'Save company'}</button>
    </form>
  );
}
