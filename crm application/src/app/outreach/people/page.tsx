import Link from 'next/link';
import { createClient } from '@/lib/supabase/server';
import { requireStaff } from '@/lib/auth';
import { ymd } from '@/lib/dates';
import { STAGES, STAGE_LABEL, type Prospect, type Stage } from '@/lib/outreach';
import OutreachNav from '../OutreachNav';
import PersonRow from '../PersonRow';

export const dynamic = 'force-dynamic';
const LIMIT = 200;

export default async function PeoplePage({ searchParams }: { searchParams: { q?: string; stage?: string; view?: string } }) {
  await requireStaff();
  const supabase = createClient();
  const stage = STAGES.includes(searchParams.stage as Stage) ? (searchParams.stage as Stage) : null;
  const loose = searchParams.view === 'loose';
  const q = (searchParams.q ?? '').replace(/[,()%*\\"]/g, ' ').trim();
  let query = supabase.from('prospects').select('*, accounts_crm(id, name, phone)', { count: 'exact' }).is('deleted_at', null)
    .order('last_at', { ascending: loose, nullsFirst: false }).limit(LIMIT);
  if (loose) query = query.in('stage', ['contacted', 'talking', 'quoted']).eq('last_direction', 'outbound').is('next_follow_up_on', null).eq('do_not_contact', false);
  else if (stage) query = query.eq('stage', stage);
  if (q) {
    const { data: cos } = await supabase.from('accounts_crm').select('id').ilike('name', `%${q}%`).limit(100);
    const digits = q.replace(/\D/g, '');
    query = query.or([`name.ilike.%${q}%`, `email.ilike.%${q}%`, `source_detail.ilike.%${q}%`, `notes.ilike.%${q}%`,
      digits.length >= 3 && `phone_e164.ilike.%${digits}%`, cos?.length && `account_id.in.(${cos.map((c) => c.id).join(',')})`].filter(Boolean).join(','));
  }
  const { data, count, error } = await query;
  const people = (data ?? []) as Prospect[];
  const chip = (href: string, label: string, on: boolean) => <Link key={href} href={href} className={`flex min-h-[40px] shrink-0 items-center rounded-md px-3 text-sm ${on ? 'bg-[var(--brand-primary)] text-white' : 'bg-gray-100 text-gray-600'}`}>{label}</Link>;

  return (
    <div className="space-y-4">
      <OutreachNav active="/outreach/people" />
      <form className="flex gap-2">
        <input className="input min-h-[44px]" name="q" aria-label="Search people" placeholder="Name, company, phone or address" defaultValue={searchParams.q ?? ''} />
        <button className="btn-ghost">Search</button>
      </form>
      <div className="flex gap-1.5 overflow-x-auto pb-1">
        {chip('/outreach/people', 'All', !stage && !loose)}
        {chip('/outreach/people?view=loose', 'No follow-up date', loose)}
        {STAGES.map((s) => chip(`/outreach/people?stage=${s}`, STAGE_LABEL[s], stage === s))}
      </div>
      {error && <p className="card text-sm">Couldn&apos;t load people: {error.message}</p>}
      <p className="text-xs" style={{ color: 'var(--text-tertiary)' }}>{(count ?? 0) > LIMIT ? `Showing ${LIMIT} of ${count}. Search to narrow it down.` : `${count ?? 0} ${count === 1 ? 'person' : 'people'}`}{loose ? ', longest quiet first' : ''}</p>
      <ul className="grid grid-cols-1 gap-2 md:grid-cols-2">{people.map((p) => <PersonRow key={p.id} p={p} today={ymd()} quick={loose} />)}</ul>
    </div>
  );
}
