import Link from 'next/link';
import { fmtShort, fmtYmd } from '@/lib/dates';
import { STAGE_LABEL, CHANNELS, type Prospect } from '@/lib/outreach';
import QuickLog from './QuickLog';

/** One person in a list: who, where they stand, what's next, and one-tap logging when `quick` is on. */
export default function PersonRow({ p, today, quick = false }: { p: Prospect; today: string; quick?: boolean }) {
  const due = p.next_follow_up_on && p.stage !== 'dead' ? p.next_follow_up_on : null;
  return (
    <li className="card">
      <Link href={`/outreach/${p.id}`} className="block">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="truncate font-semibold text-gray-900">{p.name}</p>
            <p className="truncate text-sm" style={{ color: 'var(--text-tertiary)' }}>{[p.title, p.accounts_crm?.name, !p.accounts_crm && p.source_detail].filter(Boolean).join(' · ') || 'No company'}</p>
          </div>
          <span className={`badge shrink-0 ${p.stage === 'dead' ? 'bg-gray-100 text-gray-500' : 'bg-brand-50 text-brand-700'}`}>{p.do_not_contact ? 'Said stop' : STAGE_LABEL[p.stage]}</span>
        </div>
        {p.last_at && (
          <p className="mt-1.5 line-clamp-2 text-sm" style={{ color: 'var(--text-secondary)' }}>
            <span className="font-medium">{p.last_direction === 'inbound' ? 'They wrote' : 'You'} {fmtShort(p.last_at)}:</span> {p.last_body || CHANNELS[p.last_channel!]}
          </p>
        )}
        {(due || p.next_step) && (
          <p className="mt-1 text-sm font-medium" style={{ color: due && due <= today ? 'var(--status-danger)' : 'var(--text-tertiary)' }}>
            {due ? `${due < today ? 'Was due' : due === today ? 'Due today' : 'Next:'} ${due === today ? '' : fmtYmd(due, { month: 'short', day: 'numeric' })}` : 'Next:'}{p.next_step ? `${due ? ' · ' : ' '}${p.next_step}` : ''}
          </p>
        )}
      </Link>
      {quick && !p.do_not_contact && <QuickLog id={p.id} phone={p.phone_e164 ?? p.accounts_crm?.phone ?? null} email={p.email} today={today} />}
    </li>
  );
}
