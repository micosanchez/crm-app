import Link from 'next/link';
import { createClient } from '@/lib/supabase/server';
import { requireStaff } from '@/lib/auth';
import { formatPhone } from '@/lib/requests';
import { flags } from '@/lib/flags';
import { fmtYmd, ymd } from '@/lib/dates';
import { money } from '@/lib/money';
import { Label } from '@/components/Hud';
import ReplyBox from '@/app/inbox/ReplyBox';
import type { Activity, Prospect } from '@/lib/outreach';
import PersonForm from '../PersonForm';
import Timeline from '../Timeline';
import LogForm from './LogForm';
import PersonActions from './PersonActions';

export const dynamic = 'force-dynamic';

type Est = { id: string; estimate_number: number; status: string; total: number; customers: { name: string } | null };

export default async function PersonPage({ params }: { params: { id: string } }) {
  await requireStaff();
  const supabase = createClient();
  const [{ data }, { data: activity }, { data: companies }, { data: estimates }] = await Promise.all([
    supabase.from('prospects').select('*, accounts_crm(id, name, phone)').eq('id', params.id).is('deleted_at', null).maybeSingle(),
    supabase.from('outreach_activity').select('*').eq('prospect_id', params.id).order('happened_at', { ascending: false }).limit(200),
    supabase.from('accounts_crm').select('id, name').eq('is_test', false).order('name'),
    supabase.from('estimates').select('id, estimate_number, status, total, customers!inner(name, prospect_id)').eq('customers.prospect_id', params.id).is('deleted_at', null).order('created_at', { ascending: false }),
  ]);
  if (!data) return <p className="card text-sm">That person isn&apos;t in outreach any more.</p>;
  const p = data as Prospect;
  const today = ymd();
  const phone = p.phone_e164 ?? p.accounts_crm?.phone ?? null;
  const items = (activity ?? []) as Activity[];
  const unread = flags.inbox && p.phone_e164 && !p.do_not_contact
    ? ((await supabase.from('messages').select('id').eq('phone', p.phone_e164).eq('direction', 'inbound').is('read_at', null)).data ?? []).map((m) => m.id as string) : [];
  const action = 'btn-primary min-h-[44px] flex-1';

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div>
        <h1 className="text-2xl font-bold">{p.name}</h1>
        <p className="text-sm" style={{ color: 'var(--text-tertiary)' }}>
          {p.title}{p.title && p.accounts_crm && ' · '}
          {p.accounts_crm && <Link href={`/outreach/companies/${p.accounts_crm.id}`} style={{ color: 'var(--brand-text)' }}>{p.accounts_crm.name}</Link>}
        </p>
        <p className="mt-1 text-sm">{[p.phone_e164 && formatPhone(p.phone_e164), !p.phone_e164 && phone && `${phone} (office)`, p.email].filter(Boolean).join(' · ') || 'No phone or email yet'}</p>
        {p.source_detail && <p className="text-sm" style={{ color: 'var(--text-tertiary)' }}>Found through {p.source_detail}</p>}
      </div>

      {p.do_not_contact ? (
        <p className="card text-sm font-medium" style={{ color: 'var(--status-danger)' }}>They asked you to stop, so don&apos;t text or call.</p>
      ) : (phone || p.email) && (
        <div className="flex gap-2">
          {phone && <a href={`tel:${phone}`} className={action}>Call</a>}
          {p.email && <a href={`mailto:${p.email}`} className={phone ? 'btn-ghost min-h-[44px] flex-1' : action}>Email</a>}
        </div>
      )}
      <PersonActions id={p.id} name={p.name} stage={p.stage} />
      {(p.next_follow_up_on || p.next_step) && p.stage !== 'dead' && (
        <p className="card text-sm"><span className="font-semibold text-gray-900">Next{p.next_follow_up_on ? `, ${fmtYmd(p.next_follow_up_on, { weekday: 'short', month: 'short', day: 'numeric' })}` : ''}:</span> {p.next_step ?? 'follow up'}</p>
      )}
      {p.notes && <p className="card whitespace-pre-wrap text-sm">{p.notes}</p>}

      <LogForm key={`${p.next_follow_up_on}|${p.next_step}`} id={p.id} today={today} nextStep={p.next_step} followUp={p.next_follow_up_on} />

      {flags.inbox && p.phone_e164 && !p.do_not_contact && (
        <div className="card"><p className="panel-label mb-2">Text from the business line</p><ReplyBox thread={p.phone_e164} unreadIds={unread} /></div>
      )}

      {!!estimates?.length && (
        <section>
          <Label>Estimates from them</Label>
          <ul className="card divide-y divide-gray-100 p-0">
            {(estimates as unknown as Est[]).map((e) => (
              <li key={e.id}><Link href={`/estimates/${e.id}`} className="flex min-h-[44px] items-center justify-between gap-2 px-4 py-2 text-sm"><span>#{e.estimate_number} · {e.customers?.name}</span><span className="flex items-center gap-2">{money(Number(e.total))}<span className="badge bg-gray-100 text-gray-700">{e.status}</span></span></Link></li>
            ))}
          </ul>
        </section>
      )}

      <section><Label right={items.length === 200 ? 'Newest 200' : undefined}>History</Label><Timeline items={items} /></section>

      <details className="card"><summary className="min-h-[24px] cursor-pointer text-sm font-semibold text-gray-900">Edit details</summary><div className="mt-3"><PersonForm person={p} companies={companies ?? []} /></div></details>
    </div>
  );
}
