import Link from 'next/link';
import { createClient } from '@/lib/supabase/server';
import { requireStaff } from '@/lib/auth';
import { formatPhone } from '@/lib/requests';
import { flags } from '@/lib/flags';
import { parseOutreachText } from '@/lib/outreach';
import { socialKey, parseSocialKey, type SocialChannel } from '@/lib/metaInbox';
import ReplyBox from './ReplyBox';

export const dynamic = 'force-dynamic';

type Msg = {
  id: string; phone: string | null; email: string | null; social_id?: string | null; subject: string | null; meta: { name?: string | null } | null;
  channel: string; direction: 'inbound' | 'outbound'; body: string;
  created_at: string; read_at: string | null; customer_id: string | null; lead_id: string | null;
  customers: { name: string | null } | null; leads: { name: string | null } | null;
};

const when = (iso: string) => new Date(iso).toLocaleString('en-US', {
  timeZone: 'America/Detroit', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
});

/** Inbox: texts and missed calls on the Quo line, business email and Facebook/Instagram DMs, grouped by person (phone, else email, else DM sender). */
export default async function InboxPage({ searchParams }: { searchParams: { p?: string } }) {
  await requireStaff();
  const supabase = createClient();
  const { data, error } = await supabase
    .from('messages')
    .select(`id, phone, email, subject, meta, channel, direction, body, created_at, read_at, customer_id, lead_id, customers(name), leads(name)${flags.metaInbox ? ', social_id' : ''}`)
    .or(flags.metaInbox ? 'phone.not.is.null,email.not.is.null,social_id.not.is.null' : 'phone.not.is.null,email.not.is.null')
    .order('created_at', { ascending: false })
    .limit(500);

  if (error) {
    return <div className="card text-sm">The inbox isn&apos;t ready yet ({error.message}). It needs database updates 0067, 0070 and (for Facebook and Instagram) 0071.</div>;
  }

  // Names for numbers that are in Outreach but aren't a customer or a named lead. Before 0076 this just comes back empty.
  const phones = Array.from(new Set(((data ?? []) as unknown as Msg[]).map((m) => m.phone).filter(Boolean)));
  const { data: known } = phones.length
    ? await supabase.from('prospects').select('id, name, phone_e164, accounts_crm(name)').in('phone_e164', phones).is('deleted_at', null) : { data: [] };
  const prospects = new Map(((known ?? []) as unknown as { id: string; name: string; phone_e164: string; accounts_crm: { name: string } | null }[]).map((p) => [p.phone_e164, p]));

  // shortcut: newest 500 messages only; page by date once the line gets busy.
  const threads = new Map<string, Msg[]>();
  for (const m of (data ?? []) as unknown as Msg[]) {
    const key = m.phone ?? (m.email ? `email:${m.email}` : socialKey(m.channel as SocialChannel, m.social_id!));
    if (!threads.has(key)) threads.set(key, []);
    threads.get(key)!.push(m);
  }
  const list = Array.from(threads.entries());
  const active = searchParams.p && threads.has(searchParams.p) ? searchParams.p : list[0]?.[0];
  const convo = active ? [...threads.get(active)!].reverse() : [];
  const nameOf = (ms: Msg[]) => ms.find((m) => m.customers?.name)?.customers?.name ?? prospects.get(ms[0].phone ?? '')?.name ?? ms.find((m) => m.leads?.name)?.leads?.name
    ?? ms.find((m) => m.meta?.name)?.meta?.name ?? null;
  const label = (key: string) => key.startsWith('email:') ? key.slice(6)
    : parseSocialKey(key) ? `${parseSocialKey(key)!.channel === 'facebook' ? 'Facebook' : 'Instagram'} message` : formatPhone(key);
  const head = convo[convo.length - 1];
  const prospect = prospects.get(active ?? '');
  const firstOut = convo[0]?.direction === 'outbound' ? parseOutreachText(convo[0].body) : null;
  const lastEmail = [...convo].reverse().find((m) => m.channel === 'email' && m.email);
  const mailto = lastEmail ? `mailto:${lastEmail.email}?subject=${encodeURIComponent(/^re:/i.test(lastEmail.subject ?? '') ? lastEmail.subject! : `Re: ${lastEmail.subject ?? ''}`)}` : null;

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">Inbox</h1>
      {list.length === 0 ? (
        <div className="card text-sm" style={{ color: 'var(--text-tertiary)' }}>
          No texts, missed calls or emails yet. They show up here as soon as they come in.
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-[300px_1fr]">
          <ul className={`card divide-y p-0 ${searchParams.p ? 'hidden md:block' : ''}`} style={{ borderColor: 'var(--border-subtle)' }}>
            {list.map(([phone, ms]) => {
              const last = ms[0];
              const unread = ms.filter((m) => m.direction === 'inbound' && !m.read_at).length;
              return (
                <li key={phone}>
                  <Link href={`/inbox?p=${encodeURIComponent(phone)}`}
                    className="block px-4 py-3 transition-colors duration-150 hover:bg-[var(--surface-secondary)]"
                    style={phone === active ? { background: 'var(--surface-secondary)' } : undefined}>
                    <div className="flex items-center justify-between gap-2">
                      <span className={`truncate text-sm ${unread ? 'font-semibold' : 'font-medium'}`}>{nameOf(ms) ?? label(phone)}</span>
                      <span className="shrink-0 text-xs" style={{ color: 'var(--text-muted)' }}>{when(last.created_at)}</span>
                    </div>
                    <div className="mt-0.5 flex items-center gap-2">
                      <span className="truncate text-xs" style={{ color: 'var(--text-tertiary)' }}>
                        {last.direction === 'outbound' ? 'You: ' : ''}{last.channel === 'email' ? `✉ ${last.subject ?? last.body}` : last.body}
                      </span>
                      {unread > 0 && <span className="ml-auto shrink-0 rounded-full px-1.5 text-[11px] font-semibold text-white" style={{ background: 'var(--brand-accent)' }}>{unread}</span>}
                    </div>
                  </Link>
                </li>
              );
            })}
          </ul>

          {active && (
            <section className={`card flex min-h-[60vh] flex-col gap-3 ${searchParams.p ? '' : 'hidden md:flex'}`}>
              <header className="flex flex-wrap items-center justify-between gap-2 border-b pb-3" style={{ borderColor: 'var(--border-subtle)' }}>
                <div>
                  <Link href="/inbox" className="mr-2 text-sm md:hidden" style={{ color: 'var(--brand-text)' }}>&larr;</Link>
                  <span className="font-semibold">{nameOf(convo) ?? label(active)}</span>
                  <span className="ml-2 text-xs" style={{ color: 'var(--text-muted)' }}>{label(active)}{prospect?.accounts_crm && ` · ${prospect.accounts_crm.name}`}</span>
                </div>
                <div className="flex gap-2">
                  {prospect ? <Link className="btn-ghost" href={`/outreach/${prospect.id}`}>Outreach</Link>
                    : !head?.customer_id && active.startsWith('+') && <Link className="btn-ghost" href={`/outreach/new?${new URLSearchParams({ phone: active, name: firstOut?.name ?? '', from: firstOut?.place ?? '' })}`}>Save to outreach</Link>}
                  {mailto && <a className="btn-ghost" href={mailto}>Email back</a>}
                  {head?.customer_id ? <Link className="btn-ghost" href={`/customers/${head.customer_id}`}>Customer</Link>
                    : head?.lead_id ? <Link className="btn-ghost" href="/leads">Lead</Link> : null}
                </div>
              </header>
              <div className="flex flex-1 flex-col gap-2 overflow-y-auto">
                {convo.map((m) => m.channel === 'call' ? (
                  <div key={m.id} className="self-center text-xs" style={{ color: 'var(--status-danger)' }}>Missed call · {when(m.created_at)}</div>
                ) : (
                  <div key={m.id} className={`max-w-[80%] rounded-2xl px-3 py-2 text-sm ${m.direction === 'outbound' ? 'self-end text-white' : 'self-start'}`}
                    style={m.direction === 'outbound' ? { background: 'var(--brand-secondary)' } : { background: 'var(--bg-tertiary)', color: 'var(--text-primary)' }}>
                    {m.channel === 'email' && <p className="mb-1 text-xs font-semibold opacity-80">✉ {m.subject || 'Email'}</p>}
                    {(m.channel === 'facebook' || m.channel === 'instagram') && <p className="mb-1 text-xs font-semibold opacity-80">{m.channel === 'facebook' ? 'Facebook' : 'Instagram'}</p>}
                    <p className="whitespace-pre-wrap">{m.body}</p>
                    <p className="mt-1 text-[10px] opacity-70">{when(m.created_at)}</p>
                  </div>
                ))}
              </div>
              <ReplyBox thread={active} unreadIds={convo.filter((m) => m.direction === 'inbound' && !m.read_at).map((m) => m.id)} />
            </section>
          )}
        </div>
      )}
    </div>
  );
}
