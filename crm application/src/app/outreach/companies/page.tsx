import Link from 'next/link';
import { createClient } from '@/lib/supabase/server';
import { requireStaff } from '@/lib/auth';
import { fmtShort } from '@/lib/dates';
import { COMPANY_STAGE_LABEL, COMPANY_TYPES, type Company } from '@/lib/outreach';
import OutreachNav from '../OutreachNav';
import CompanyForm from './CompanyForm';

export const dynamic = 'force-dynamic';

type Row = Company & { prospects: { last_at: string | null; deleted_at: string | null }[] };

export default async function CompaniesPage() {
  await requireStaff();
  const { data, error } = await createClient().from('accounts_crm').select('*, prospects(last_at, deleted_at)').eq('is_test', false).order('name');
  if (error) return <div className="card text-sm">Companies aren&apos;t ready yet ({error.message}). They need database update 0076.</div>;
  const all = data as Row[];
  const kids = (id: string) => all.filter((c) => c.parent_account_id === id);
  const byId = new Set(all.map((c) => c.id));
  // Associations sit under their manager, not in the main list.
  const top = all.filter((c) => !c.parent_account_id || !byId.has(c.parent_account_id));
  return (
    <div className="space-y-4">
      <OutreachNav active="/outreach/companies" />
      <details className="card"><summary className="cursor-pointer text-sm font-semibold text-gray-900">+ Add company</summary><div className="mt-3"><CompanyForm companies={all} /></div></details>
      <ul className="grid grid-cols-1 gap-2 md:grid-cols-2">
        {top.map((c) => {
          const sub = kids(c.id);
          const people = [c, ...sub].flatMap((x) => x.prospects).filter((p) => !p.deleted_at);
          const last = people.map((p) => p.last_at).filter(Boolean).sort().pop();
          return (
            <li key={c.id}>
              <Link href={`/outreach/companies/${c.id}`} className="card block">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0"><p className="truncate font-semibold text-gray-900">{c.name}</p><p className="text-sm" style={{ color: 'var(--text-tertiary)' }}>{COMPANY_TYPES[c.type]}</p></div>
                  <span className="badge shrink-0 bg-brand-50 text-brand-700">{COMPANY_STAGE_LABEL[c.stage]}</span>
                </div>
                <p className="mt-1.5 text-sm">{[`${people.length} ${people.length === 1 ? 'person' : 'people'}`, sub.length && `${sub.length} association${sub.length === 1 ? '' : 's'}`, last ? `last contact ${fmtShort(last)}` : 'no contact yet'].filter(Boolean).join(' · ')}</p>
              </Link>
            </li>
          );
        })}
      </ul>
      {!top.length && <p className="text-sm" style={{ color: 'var(--text-tertiary)' }}>No companies yet. They&apos;re added when you save a person with one.</p>}
    </div>
  );
}
