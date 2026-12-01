import { createClient } from '@/lib/supabase/server';
import { requireAdmin } from '@/lib/auth';
import RuleCard from './RuleCard';
import type { Rule } from '@/lib/automations';

export const dynamic = 'force-dynamic';

const when = (iso: string) => new Date(iso).toLocaleString('en-US', { timeZone: 'America/Detroit', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** Stage automations: what happens when a lead, quote or job enters a stage. All rules start off. */
export default async function AutomationsPage() {
  await requireAdmin();
  const supabase = createClient();
  const [{ data: rules, error }, { data: runs }] = await Promise.all([
    supabase.from('automation_rules').select('*').order('created_at'),
    supabase.from('automation_runs').select('id, entity, status, detail, due_at, done_at, automation_rules(name)').order('created_at', { ascending: false }).limit(25),
  ]);
  if (error) return <div className="card text-sm">Automations aren&apos;t ready yet ({error.message}). They need database update 0069.</div>;

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div>
        <h1 className="text-xl font-semibold">Automations</h1>
        <p className="text-sm text-[var(--text-tertiary)]">
          Each rule runs when a lead, quote or job moves into a stage. Customer texts follow the usual limits:
          8 AM to 8 PM only, never to someone who replied STOP, and never with a price.
        </p>
      </div>
      {(rules as Rule[] ?? []).map((r) => <RuleCard key={r.id} rule={r} />)}
      <div className="card">
        <h2 className="mb-2 font-semibold">Recent runs</h2>
        {(runs ?? []).length === 0 ? <p className="text-sm text-[var(--text-tertiary)]">Nothing has run yet.</p> : (
          <ul className="space-y-1 text-sm">
            {(runs ?? []).map((r) => {
              const rule = (Array.isArray(r.automation_rules) ? r.automation_rules[0] : r.automation_rules) as { name: string } | null;
              return (
                <li key={r.id} className="flex justify-between gap-3">
                  <span>{rule?.name ?? 'Deleted rule'}: <b>{r.status}</b>{r.detail ? `, ${r.detail}` : ''}</span>
                  <span className="shrink-0 text-[var(--text-muted)]">{when(r.done_at ?? r.due_at)}</span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
