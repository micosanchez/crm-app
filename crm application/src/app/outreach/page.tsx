import Link from 'next/link';
import { createClient } from '@/lib/supabase/server';
import { requireStaff } from '@/lib/auth';
import { Label } from '@/components/Hud';
import { ymd } from '@/lib/dates';
import type { OutreachReport, Prospect } from '@/lib/outreach';
import OutreachNav from './OutreachNav';
import PlanBar from './PlanBar';
import PersonRow from './PersonRow';

export const dynamic = 'force-dynamic';

/** Today: who is waiting on a reply, who is due, who to reach next. */
export default async function OutreachPage() {
  await requireStaff();
  const supabase = createClient();
  const today = ymd();
  const people = () => supabase.from('prospects').select('*, accounts_crm(id, name, phone)', { count: 'exact' }).is('deleted_at', null).neq('stage', 'dead').eq('do_not_contact', false);
  const [{ data: report, error }, waiting, due, next, loose, { data: unsaved }] = await Promise.all([
    supabase.rpc('outreach_report'),
    people().eq('last_direction', 'inbound').is('next_follow_up_on', null).order('last_at', { ascending: false }).limit(50),
    people().lte('next_follow_up_on', today).order('next_follow_up_on').limit(100),
    people().eq('stage', 'new').is('next_follow_up_on', null).order('created_at').limit(20),
    people().in('stage', ['contacted', 'talking', 'quoted']).eq('last_direction', 'outbound').is('next_follow_up_on', null).limit(1),
    supabase.rpc('outreach_unsaved'),
  ]);
  if (error) return <div className="card text-sm">Outreach isn&apos;t ready yet ({error.message}). It needs database update 0076.</div>;

  const section = (title: string, r: { data: unknown[] | null; count: number | null }) => !!r.data?.length && (
    <section>
      <Label right={r.count! > r.data.length ? `${r.data.length} of ${r.count}` : String(r.count)}>{title}</Label>
      <ul className="grid grid-cols-1 gap-2 md:grid-cols-2">{(r.data as Prospect[]).map((p) => <PersonRow key={p.id} p={p} today={today} quick />)}</ul>
    </section>
  );
  const link = 'card flex min-h-[44px] items-center justify-between gap-3 text-sm font-medium text-gray-900';
  const unsavedCount = (unsaved as unknown[] | null)?.length ?? 0;
  const empty = !waiting.count && !due.count && !next.count;

  return (
    <div className="space-y-5">
      <OutreachNav active="/outreach" />
      <PlanBar report={report as OutreachReport} />
      {unsavedCount > 0 && <Link href="/outreach/texts" className={link} style={{ borderColor: 'var(--brand-accent)' }}><span>{unsavedCount} {unsavedCount === 1 ? 'person' : 'people'} you texted {unsavedCount === 1 ? "isn't" : "aren't"} saved yet</span><span style={{ color: 'var(--brand-text)' }}>Save them →</span></Link>}
      {section('Your turn: they wrote back', waiting)}
      {section('Follow-ups due', due)}
      {section('Next to contact', next)}
      {empty && <p className="card text-sm" style={{ color: 'var(--text-tertiary)' }}>Nobody is waiting on you. Add people to contact, or pick from the People tab.</p>}
      {!!loose.count && <Link href="/outreach/people?view=loose" className={link}><span>{loose.count} contacted with no follow-up date</span><span style={{ color: 'var(--brand-text)' }}>Review →</span></Link>}
    </div>
  );
}
