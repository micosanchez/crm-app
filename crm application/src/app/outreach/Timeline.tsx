import Link from 'next/link';
import { fmtDateTime } from '@/lib/dates';
import { CHANNELS, OUTCOMES, type Activity, type Outcome } from '@/lib/outreach';

/** Every call, text, email, visit and note, newest first. `names` adds who it was with (company page). */
export default function Timeline({ items, names }: { items: Activity[]; names?: Map<string, string> }) {
  if (!items.length) return <p className="card text-sm" style={{ color: 'var(--text-tertiary)' }}>No contact yet.</p>;
  return (
    <ol className="card divide-y divide-gray-100 p-0">
      {items.map((a) => (
        <li key={a.id} className="px-4 py-3 text-sm">
          <div className="flex items-baseline justify-between gap-2">
            <p className="font-medium text-gray-900">
              {a.outcome === 'missed_call' ? 'They called, missed' : a.channel === 'note' ? 'Note' : a.direction === 'inbound' ? `${CHANNELS[a.channel]} from them` : CHANNELS[a.channel]}
              {a.outcome && a.outcome !== 'missed_call' && <span style={{ color: 'var(--text-tertiary)' }}> · {OUTCOMES[a.outcome as Outcome]}</span>}
              {names && <Link href={`/outreach/${a.prospect_id}`} style={{ color: 'var(--brand-text)' }}> · {names.get(a.prospect_id)}</Link>}
            </p>
            <span className="shrink-0 text-xs" style={{ color: 'var(--text-muted)' }}>{fmtDateTime(a.happened_at)}</span>
          </div>
          {a.body && a.outcome !== 'missed_call' && <p className="mt-0.5 whitespace-pre-wrap break-words" style={{ color: 'var(--text-secondary)' }}>{a.body}</p>}
        </li>
      ))}
    </ol>
  );
}
