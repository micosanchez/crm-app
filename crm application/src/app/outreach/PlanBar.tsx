import Link from 'next/link';
import { fmtYmd } from '@/lib/dates';
import { CHANNELS, type Channel, type OutreachReport } from '@/lib/outreach';

/** Today's outreach against the goal, and where we are in the 100 days. */
export default function PlanBar({ report, linked = false }: { report: OutreachReport; linked?: boolean }) {
  const { plan, outreach } = report;
  const pct = Math.min(100, Math.round((plan.today / Math.max(1, plan.daily_goal)) * 100));
  const count = plan.day != null
    ? (plan.days_left! > 0 || plan.day === plan.days ? `Day ${Math.min(plan.day, plan.days)} of ${plan.days}` : `${plan.days} days done`)
    : plan.starts_in != null ? `Starts ${fmtYmd(plan.start_on!, { month: 'short', day: 'numeric' })}, in ${plan.starts_in} day${plan.starts_in === 1 ? '' : 's'}` : null;
  const channels = Object.entries(outreach.by_channel).sort((a, b) => b[1] - a[1]);
  return (
    <div className="card">
      <div className="flex items-end justify-between gap-3">
        <div>
          <p className="panel-label">{linked ? 'Outreach today' : 'Today'}</p>
          <p className="metric whitespace-nowrap text-[34px] font-bold leading-none text-gray-900">{plan.today}<span className="text-base font-medium" style={{ color: 'var(--text-tertiary)' }}> of {plan.daily_goal}</span></p>
        </div>
        <div className="text-right text-sm">
          {count ? <p className="font-semibold text-gray-900">{count}</p> : !linked && <Link href="/outreach/numbers" className="font-semibold" style={{ color: 'var(--brand-text)' }}>Set your start date</Link>}
          <p style={{ color: 'var(--text-tertiary)' }}>{plan.day != null ? `${plan.total.toLocaleString()} since you started` : `${plan.this_week} this week`}</p>
        </div>
      </div>
      <div className="mt-3 h-2.5 overflow-hidden rounded-full" style={{ background: 'var(--bg-tertiary)' }} role="progressbar" aria-label="Outreaches today" aria-valuenow={plan.today} aria-valuemin={0} aria-valuemax={plan.daily_goal}>
        <div className="h-full rounded-full" style={{ width: `${pct}%`, background: pct >= 100 ? 'var(--status-success)' : 'var(--brand-accent)' }} />
      </div>
      {channels.length > 0 && <p className="mt-2 text-xs" style={{ color: 'var(--text-tertiary)' }}>{channels.map(([c, n]) => `${CHANNELS[c as Channel] ?? c} ${n}`).join(' · ')}</p>}
    </div>
  );
}
