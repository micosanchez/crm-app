import Link from 'next/link';
import { createClient } from '@/lib/supabase/server';
import { requireStaff } from '@/lib/auth';
import { Label, Cluster, Cell } from '@/components/Hud';
import { money } from '@/lib/money';
import { fmtYmd, ymd } from '@/lib/dates';
import { followUpDate, type OutreachReport } from '@/lib/outreach';
import OutreachNav from '../OutreachNav';
import PlanBar from '../PlanBar';
import PlanForm from './PlanForm';

export const dynamic = 'force-dynamic';

export default async function NumbersPage({ searchParams }: { searchParams: { range?: string } }) {
  await requireStaff();
  const supabase = createClient();
  const today = ymd();
  const { data: plan } = await supabase.from('app_settings').select('value').eq('key', 'outreach_plan').maybeSingle();
  const start = (plan?.value as { start_on?: string | null } | undefined)?.start_on ?? null;
  const range = searchParams.range === '30' || (searchParams.range === 'start' && start && start <= today) ? searchParams.range : '7';
  const from = range === 'start' ? start! : followUpDate(today, range === '30' ? -29 : -6);
  const { data, error } = await supabase.rpc('outreach_report', { p_from: from, p_to: today });
  if (error) return <div className="card text-sm">These numbers aren&apos;t ready yet ({error.message}). They need database update 0076.</div>;
  const { data: todayReport } = await supabase.rpc('outreach_report');
  const r = data as OutreachReport;
  const o = r.outreach, b = r.business;
  const days = o.by_day.slice(-14);
  const top = Math.max(r.plan.daily_goal, ...days.map((d) => d.n), 1);
  const steps: [string, number][] = [['People reached', o.people], ['Conversations started', o.conversations], ['Asked for an estimate', o.estimates_requested], ['Estimates sent', o.estimates_sent], ['Jobs booked', o.jobs_booked]];
  const tab = (k: string, label: string) => <Link key={k} href={`/outreach/numbers?range=${k}`} className={`${range === k ? 'btn-primary' : 'btn-ghost'} min-h-[44px] flex-1`}>{label}</Link>;

  return (
    <div className="space-y-5">
      <OutreachNav active="/outreach/numbers" />
      <PlanBar report={(todayReport as OutreachReport) ?? r} />
      <div className="flex gap-2">{tab('7', '7 days')}{tab('30', '30 days')}{start && start <= today && tab('start', 'Since start')}</div>

      <section>
        <Label right={`Goal ${r.plan.daily_goal} a day`}>Outreaches by day</Label>
        <div className="card">
          <ol className="flex h-36 items-end gap-1" aria-label="Outreaches by day">
            {days.map((d) => (
              <li key={d.day} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1" title={`${fmtYmd(d.day)}: ${d.n}`}>
                <span className="metric text-[11px] text-gray-900">{d.n || ''}</span>
                <span className="w-full max-w-[18px] rounded-t" style={{ height: `${(d.n / top) * 70}%`, minHeight: 2, background: d.n ? 'var(--brand-accent)' : 'var(--border-standard)' }} />
                <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>{fmtYmd(d.day, days.length > 7 ? { day: 'numeric' } : { weekday: 'short' })}</span>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section>
        <Label right={`${o.outreaches} outreaches`}>What outreach turned into</Label>
        <ol className="card space-y-2.5">
          {steps.map(([label, n], i) => (
            <li key={label}>
              <div className="flex justify-between text-sm"><span>{label}</span><span className="metric font-semibold text-gray-900">{n}{i > 0 && o.people > 0 && <span className="ml-1.5 font-normal" style={{ color: 'var(--text-tertiary)' }}>{Math.round((n / o.people) * 100)}%</span>}</span></div>
              <div className="mt-1 h-1.5 rounded-full" style={{ background: 'var(--bg-tertiary)' }}><div className="h-full rounded-full" style={{ width: `${o.people ? Math.min(100, (n / o.people) * 100) : 0}%`, background: 'var(--brand-accent)' }} /></div>
            </li>
          ))}
          <li className="flex justify-between border-t border-gray-100 pt-2.5 text-sm"><span>Revenue booked from outreach</span><span className="metric font-semibold text-gray-900">{money(Number(o.revenue_booked))}</span></li>
          <li className="flex justify-between text-sm"><span>New repeat partners</span><span className="metric font-semibold text-gray-900">{o.partners}</span></li>
        </ol>
      </section>

      <section>
        <Label>Whole business, same dates</Label>
        <Cluster cols="grid-cols-2 sm:grid-cols-4">
          <Cell label="New leads" value={String(b.estimates_requested)} sub="Estimate requests, calls, texts" />
          <Cell label="Estimates sent" value={String(b.estimates_sent)} />
          <Cell label="Jobs booked" value={String(b.jobs_booked)} />
          <Cell label="Revenue booked" value={money(Number(b.revenue_booked))} />
          <Cell label="Cash collected" value={money(Number(b.cash_collected))} />
          <Cell label="Gross profit" value={money(Number(b.gross_profit))} />
          <Cell label="Cash runway" value={b.runway_days == null ? '–' : `${b.runway_days} days`} sub={b.runway_days == null ? 'Add your cash below' : `${money(Number(b.cash_on_hand))} at ${money(Number(b.monthly_need))} a month`} />
        </Cluster>
      </section>

      <section><Label>Your plan</Label><PlanForm start={r.plan.start_on} days={r.plan.days} goal={r.plan.daily_goal} cash={Number(b.cash_on_hand ?? 0)} need={Number(b.monthly_need ?? 0)} /></section>
    </div>
  );
}
