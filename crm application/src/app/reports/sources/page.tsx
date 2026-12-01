import Link from 'next/link';
import { createClient } from '@/lib/supabase/server';
import { requireStaff } from '@/lib/auth';
import { Label, Cluster, Cell } from '@/components/Hud';
import { money } from '@/lib/money';

export const dynamic = 'force-dynamic';

type Line = { leads: number; quoted: number; won: number; win_pct: number | null; revenue: number; median_reply_min: number | null };
type Report = {
  from: string; to: string; leads_total: number;
  by_channel: (Line & { channel: string })[];
  by_source: (Line & { source: string })[];
  activity: Record<'texts_in' | 'texts_out' | 'missed_calls' | 'emails_in' | 'emails_out' | 'people' | 'new_people' | 'unknown_people', number>;
  reviews: {
    completed_jobs: number; requested: number; received: number; avg_rating: number | null; request_texts_sent: number;
    by_platform: Record<string, number>;
    by_source: { source: string; completed_jobs: number; requested: number; received: number; received_pct: number | null }[];
  };
};

const RANGES = [{ days: 30, label: '30 days' }, { days: 90, label: '90 days' }, { days: 365, label: '12 months' }];
const CHANNEL: Record<string, string> = {
  phone_call: 'Phone call', text: 'Text', web_form: 'Website form', email: 'Email', facebook_dm: 'Facebook message',
  instagram_dm: 'Instagram message', marketplace: 'Marketplace', in_person: 'In person', referral_intro: 'Referral intro', unknown: 'Not recorded',
};
const pretty = (s: string) => CHANNEL[s] ?? s.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
const reply = (m: number | null) => m == null ? '–' : m < 60 ? `${m} min` : m < 1440 ? `${Math.round(m / 60)} hr` : `${Math.round(m / 1440)} d`;

function Table({ rows, keyName }: { rows: (Line & Record<string, unknown>)[]; keyName: string }) {
  if (!rows.length) return <p className="card text-sm text-[var(--text-tertiary)]">No leads in this range.</p>;
  return (
    <div className="card overflow-x-auto p-0">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs text-[var(--text-tertiary)]">
            {['', 'Leads', 'Quoted', 'Won', 'Win rate', 'Revenue', 'First reply'].map((h) => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={String(r[keyName])} className="border-t" style={{ borderColor: 'var(--border-subtle)' }}>
              <td className="px-3 py-2">{pretty(String(r[keyName]))}</td>
              <td className="metric px-3 py-2">{r.leads}</td>
              <td className="metric px-3 py-2">{r.quoted}</td>
              <td className="metric px-3 py-2">{r.won}</td>
              <td className="metric px-3 py-2">{r.win_pct == null ? '–' : `${r.win_pct}%`}</td>
              <td className="metric px-3 py-2">{money(Number(r.revenue))}</td>
              <td className="metric px-3 py-2">{reply(r.median_reply_min)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Where leads come from and how they reach us, what each turned into, phone/text/email volume, and reviews by source. */
export default async function SourcesPage({ searchParams }: { searchParams: { days?: string } }) {
  await requireStaff();
  const days = RANGES.some((r) => String(r.days) === searchParams.days) ? Number(searchParams.days) : 90;
  const to = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Detroit' }));
  const from = new Date(to.getTime() - (days - 1) * 864e5);
  const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

  const { data, error } = await createClient().rpc('source_report', { p_from: iso(from), p_to: iso(to) });
  if (error) return <div className="card text-sm">This report isn&apos;t ready yet ({error.message}). It needs database update 0070.</div>;
  const r = data as Report;
  const a = r.activity;
  const rv = r.reviews;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="panel-label"><Link href="/reports">Reports</Link></p>
          <h1 className="text-2xl">Lead sources &amp; reviews</h1>
        </div>
        <div className="flex gap-1">
          {RANGES.map((x) => (
            <Link key={x.days} href={`/reports/sources?days=${x.days}`} className={x.days === days ? 'btn-primary' : 'btn-ghost'}>{x.label}</Link>
          ))}
        </div>
      </div>

      <div>
        <Label>Calls, texts and email</Label>
        <Cluster cols="grid-cols-2 sm:grid-cols-4">
          <Cell label="Texts in" value={String(a.texts_in)} sub={`${a.texts_out} sent`} />
          <Cell label="Missed calls" value={String(a.missed_calls)} />
          <Cell label="Emails in" value={String(a.emails_in)} sub={`${a.emails_out} replies from Gmail`} />
          <Cell label="People who reached out" value={String(a.people)} sub={`${a.new_people} became new leads`} />
        </Cluster>
        <p className="mt-1 text-xs text-[var(--text-muted)]">Answered calls aren&apos;t counted; the phone line only reports missed ones.</p>
      </div>

      <div>
        <Label right={`${r.leads_total} leads`}>How they reached us</Label>
        <Table rows={r.by_channel} keyName="channel" />
      </div>

      <div>
        <Label>Where they heard of us</Label>
        <Table rows={r.by_source} keyName="source" />
      </div>

      <div>
        <Label>Reviews</Label>
        <Cluster cols="grid-cols-2 sm:grid-cols-4">
          <Cell label="Jobs finished" value={String(rv.completed_jobs)} />
          <Cell label="Review asked" value={String(rv.requested)} sub={`${rv.request_texts_sent} by text`} />
          <Cell label="Reviews in" value={String(rv.received)}
            sub={Object.entries(rv.by_platform).map(([p, n]) => `${n} ${pretty(p)}`).join(', ') || undefined} />
          <Cell label="Average rating" value={rv.avg_rating == null ? '–' : `${rv.avg_rating} ★`} />
        </Cluster>
        {rv.by_source.length > 0 && (
          <div className="card mt-2 overflow-x-auto p-0">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-[var(--text-tertiary)]">
                  {['Job source', 'Jobs', 'Asked', 'Reviews', 'Rate'].map((h) => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}
                </tr>
              </thead>
              <tbody>
                {rv.by_source.map((s) => (
                  <tr key={s.source} className="border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                    <td className="px-3 py-2">{pretty(s.source)}</td>
                    <td className="metric px-3 py-2">{s.completed_jobs}</td>
                    <td className="metric px-3 py-2">{s.requested}</td>
                    <td className="metric px-3 py-2">{s.received}</td>
                    <td className="metric px-3 py-2">{s.received_pct == null ? '–' : `${s.received_pct}%`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
