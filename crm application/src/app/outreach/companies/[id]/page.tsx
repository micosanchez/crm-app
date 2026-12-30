import Link from 'next/link';
import { createClient } from '@/lib/supabase/server';
import { requireStaff } from '@/lib/auth';
import { ymd } from '@/lib/dates';
import { Label } from '@/components/Hud';
import { COMPANY_STAGE_LABEL, COMPANY_TYPES, type Activity, type Company, type Prospect } from '@/lib/outreach';
import PersonRow from '../../PersonRow';
import Timeline from '../../Timeline';
import CompanyForm from '../CompanyForm';

export const dynamic = 'force-dynamic';

/** One company: its people, the associations it manages, and everything said to any of them. */
export default async function CompanyPage({ params }: { params: { id: string } }) {
  await requireStaff();
  const supabase = createClient();
  const { data } = await supabase.from('accounts_crm').select('*').eq('is_test', false).order('name');
  const all = (data ?? []) as Company[];
  const c = all.find((x) => x.id === params.id);
  if (!c) return <p className="card text-sm">That company isn&apos;t saved any more.</p>;
  const parent = all.find((x) => x.id === c.parent_account_id);
  const sub = all.filter((x) => x.parent_account_id === c.id);
  const { data: rows } = await supabase.from('prospects').select('*, accounts_crm(id, name, phone)').in('account_id', [c.id, ...sub.map((s) => s.id)]).is('deleted_at', null).order('last_at', { ascending: false, nullsFirst: false });
  const people = (rows ?? []) as Prospect[];
  const { data: activity } = people.length
    ? await supabase.from('outreach_activity').select('*').in('prospect_id', people.map((p) => p.id)).order('happened_at', { ascending: false }).limit(50) : { data: [] };

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div>
        <h1 className="text-2xl font-bold">{c.name}</h1>
        <p className="text-sm" style={{ color: 'var(--text-tertiary)' }}>{COMPANY_TYPES[c.type]} · {COMPANY_STAGE_LABEL[c.stage]}{parent && <> · managed by <Link href={`/outreach/companies/${parent.id}`} style={{ color: 'var(--brand-text)' }}>{parent.name}</Link></>}</p>
        <p className="mt-1 text-sm">{[c.phone, c.email, c.website, c.address].filter(Boolean).join(' · ')}</p>
      </div>
      <div className="flex gap-2">
        {c.phone && <a href={`tel:${c.phone}`} className="btn-primary min-h-[44px] flex-1">Call</a>}
        <Link href={`/outreach/new?company=${encodeURIComponent(c.name)}`} className="btn-ghost min-h-[44px] flex-1">+ Add person</Link>
      </div>
      {c.notes && <p className="card whitespace-pre-wrap text-sm">{c.notes}</p>}
      <section>
        <Label right={String(people.length)}>People</Label>
        <ul className="grid grid-cols-1 gap-2">{people.map((p) => <PersonRow key={p.id} p={p} today={ymd()} />)}</ul>
        {!people.length && <p className="card text-sm" style={{ color: 'var(--text-tertiary)' }}>Nobody saved here yet.</p>}
      </section>
      <section>
        <Label right={String(sub.length)}>Associations they manage</Label>
        <ul className="card divide-y divide-gray-100 p-0">
          {sub.map((s) => <li key={s.id}><Link href={`/outreach/companies/${s.id}`} className="flex min-h-[44px] items-center justify-between gap-2 px-4 py-2 text-sm"><span className="font-medium text-gray-900">{s.name}</span><span style={{ color: 'var(--text-tertiary)' }}>{COMPANY_STAGE_LABEL[s.stage]}</span></Link></li>)}
          <li className="px-4 py-3"><details><summary className="cursor-pointer text-sm font-semibold" style={{ color: 'var(--brand-text)' }}>+ Add one</summary><div className="mt-3"><CompanyForm companies={all} parentId={c.id} /></div></details></li>
        </ul>
      </section>
      <section><Label>Latest contact</Label><Timeline items={(activity ?? []) as Activity[]} names={new Map(people.map((p) => [p.id, p.name]))} /></section>
      <details className="card"><summary className="cursor-pointer text-sm font-semibold text-gray-900">Edit company</summary><div className="mt-3"><CompanyForm company={c} companies={all} /></div></details>
    </div>
  );
}
