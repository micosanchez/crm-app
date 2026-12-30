import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { sendText, renderTemplate } from '@/lib/quo';
import { toE164 } from '@/lib/requests';
import { APP_URL } from '@/lib/notify';
import { ensureQuoWebhooks } from '@/lib/quoSetup';
import { dueQuoteFollowUps, dueReviewRequests, firstName, FOLLOW_UP_WINDOW_DAYS, REVIEW_WINDOW_DAYS } from '@/lib/followUps';
import { tomorrowWindow, reminderWhen, slotLabel } from '@/lib/booking';
import { decide, renderRule, type Rule, type Vars } from '@/lib/automations';
import { detroitParts, ymd } from '@/lib/dates';
import { sendPush } from '@/lib/push';

export const dynamic = 'force-dynamic';
export const maxDuration = 26;

const on = (v: string | undefined) => v === '1' || v === 'true';
const PER_RUN = 10; // gentle: a backlog drains over a few hours instead of one burst

type Cust = { name: string | null; phone: string | null } | null;
const one = <T,>(x: T | T[] | null): T | null => (Array.isArray(x) ? x[0] ?? null : x);

/**
 * Hourly (netlify/functions/follow-up-cron.mjs). Each part runs only when its flag is on:
 *  - FF_QUO_INBOX: connect the Quo webhook for the inbox (src/lib/quoSetup.ts).
 *  - FF_QUOTE_FOLLOWUPS: text sent-but-undecided quotes at 2 and 5 days (quote_followup template, no price).
 *  - FF_REVIEW_REQUESTS + GOOGLE_REVIEW_URL: text a Google review link the day after a job is completed.
 *  - FF_JOB_REMINDERS: text the customer the day before a scheduled job (once per job).
 *  - FF_AUTOMATIONS: run due stage automations (rules in Settings > Automations, queued by the 0069 triggers).
 *  - FF_PUSH: at 8am and 4pm on weekdays, a push with who is due in Outreach (0076). Goes to the owner's devices only.
 * Every send goes through sendText's automated guardrails (8am–8pm, opt-outs, 48h cooldown, daily cap).
 * Manual: curl -X POST -H "x-cron-secret: $CRON_SECRET" $APP_URL/api/cron/follow-ups
 */
export async function POST(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ skipped: 'CRON_SECRET not set' });
  if (req.headers.get('x-cron-secret') !== secret) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const admin = createAdminClient();
  if (!admin) return NextResponse.json({ skipped: 'SUPABASE_SERVICE_ROLE_KEY not set' });
  const now = new Date();
  const out: Record<string, unknown> = {};

  /* ---------- Quo inbox connection (creates our webhook, later retires the old auto-reply one) ---------- */
  if (on(process.env.FF_QUO_INBOX) && process.env.QUO_API_KEY) {
    try {
      const r = await ensureQuoWebhooks(admin, APP_URL);
      out.quo = r;
      await admin.from('integration_runs').insert({ source: 'quo', status: 'ok', finished_at: new Date().toISOString(), notes: JSON.stringify(r).slice(0, 4000) });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      out.quo = { error: msg };
      await admin.from('integration_runs').insert({ source: 'quo', status: 'error', finished_at: new Date().toISOString(), errors: [msg] });
    }
  } else out.quo = 'off (FF_QUO_INBOX)';

  /* ---------- Quote follow-ups ---------- */
  if (on(process.env.FF_QUOTE_FOLLOWUPS)) {
    const { data, error } = await admin
      .from('estimates')
      .select('id, estimate_number, public_token, sent_at, follow_up_count, last_follow_up_at, customers(name, phone)')
      .eq('status', 'sent').is('deleted_at', null).eq('is_test', false)
      .gte('sent_at', new Date(now.getTime() - FOLLOW_UP_WINDOW_DAYS * 864e5).toISOString())
      .limit(200);
    if (error) out.quotes = { error: error.message };
    else {
      const rows = (data ?? []).map((q) => {
        const c = one(q.customers as Cust | Cust[]);
        return { ...q, name: c?.name ?? null, phone: c?.phone ? toE164(c.phone) : null, last_inbound_at: null as string | null };
      }).filter((q) => q.phone && q.public_token);
      await attachLastInbound(admin, rows);
      const results = [];
      for (const q of dueQuoteFollowUps(rows, now).slice(0, PER_RUN)) {
        const r = await sendText({
          to: q.phone!, event: 'sms:quote_followup', automated: true, entityKind: 'estimate', entityId: q.id,
          content: renderTemplate('quote_followup', { first_name: firstName(q.name), quote_number: q.estimate_number, link: `${APP_URL}/sign/estimate/${q.public_token}` }),
        });
        if (r.ok) {
          await admin.from('estimates').update({ follow_up_count: (q.follow_up_count ?? 0) + 1, last_follow_up_at: now.toISOString() }).eq('id', q.id);
        }
        results.push({ estimate_id: q.id, ok: r.ok, skipped: r.skipped, error: r.error });
      }
      out.quotes = results;
    }
  } else out.quotes = 'off (FF_QUOTE_FOLLOWUPS)';

  /* ---------- Review requests ---------- */
  const reviewUrl = process.env.GOOGLE_REVIEW_URL;
  if (on(process.env.FF_REVIEW_REQUESTS) && reviewUrl) {
    const { data, error } = await admin
      .from('jobs')
      .select('id, customers(name, phone), job_status_history(to_status, changed_at)')
      .in('status', ['completed', 'invoiced', 'paid'])
      .is('review_requested_at', null).eq('review_received', false)
      .is('deleted_at', null).eq('is_test', false)
      .gte('updated_at', new Date(now.getTime() - (REVIEW_WINDOW_DAYS + 1) * 864e5).toISOString())
      .limit(200);
    if (error) out.reviews = { error: error.message };
    else {
      const rows = (data ?? []).map((j) => {
        const c = one(j.customers as Cust | Cust[]);
        const done = ((j.job_status_history ?? []) as { to_status: string; changed_at: string }[])
          .filter((h) => h.to_status === 'completed').map((h) => h.changed_at).sort().pop() ?? null;
        return { id: j.id as string, completed_at: done, name: c?.name ?? null, phone: c?.phone ? toE164(c.phone) : null };
      }).filter((j) => j.phone);
      const results = [];
      for (const j of dueReviewRequests(rows, now).slice(0, PER_RUN)) {
        const r = await sendText({
          to: j.phone!, event: 'sms:review_request', automated: true, entityKind: 'job', entityId: j.id,
          content: renderTemplate('review_request', { first_name: firstName(j.name), link: reviewUrl }),
        });
        if (r.ok) await admin.from('jobs').update({ review_requested_at: now.toISOString() }).eq('id', j.id);
        results.push({ job_id: j.id, ok: r.ok, skipped: r.skipped, error: r.error });
      }
      out.reviews = results;
    }
  } else out.reviews = reviewUrl ? 'off (FF_REVIEW_REQUESTS)' : 'off (GOOGLE_REVIEW_URL not set)';

  /* ---------- Day-before job reminders ---------- */
  if (on(process.env.FF_JOB_REMINDERS)) {
    const { from, to } = tomorrowWindow(now);
    const { data, error } = await admin
      .from('jobs')
      .select('id, scheduled_start, scheduled_end, customers(name, phone)')
      .eq('status', 'scheduled').eq('date_precision', 'exact')
      .is('reminder_sent_at', null).is('deleted_at', null).eq('is_test', false)
      .gte('scheduled_start', from.toISOString()).lt('scheduled_start', to.toISOString())
      .limit(50);
    if (error) out.reminders = { error: error.message };
    else {
      const results = [];
      for (const j of data ?? []) {
        const c = one(j.customers as Cust | Cust[]);
        const phone = c?.phone ? toE164(c.phone) : null;
        if (!phone) { results.push({ job_id: j.id, skipped: 'no phone' }); continue; }
        const r = await sendText({
          to: phone, event: 'sms:job_reminder', automated: true, transactional: true, entityKind: 'job', entityId: j.id,
          content: renderTemplate('job_reminder', {
            first_name: firstName(c?.name),
            when: reminderWhen(new Date(j.scheduled_start as string), j.scheduled_end ? new Date(j.scheduled_end as string) : null),
          }),
        });
        if (r.ok) await admin.from('jobs').update({ reminder_sent_at: now.toISOString() }).eq('id', j.id);
        results.push({ job_id: j.id, ok: r.ok, skipped: r.skipped, error: r.error });
      }
      out.reminders = results;
    }
  } else out.reminders = 'off (FF_JOB_REMINDERS)';

  /* ---------- Stage automations ---------- */
  out.automations = on(process.env.FF_AUTOMATIONS) ? await runAutomations(admin, now) : 'off (FF_AUTOMATIONS)';

  /* ---------- Outreach reminder: a push at 8am and 4pm on weekdays when someone is due or waiting on a reply ---------- */
  const { h } = detroitParts(now);
  const today = ymd(now);
  if ((h === 8 || h === 16) && ![0, 6].includes(new Date(`${today}T12:00:00Z`).getUTCDay())) {
    const open = () => admin.from('prospects').select('id', { count: 'exact', head: true }).is('deleted_at', null).neq('stage', 'dead');
    const [due, waiting] = await Promise.all([
      open().lte('next_follow_up_on', today),
      open().eq('last_direction', 'inbound').is('next_follow_up_on', null),
    ]);
    const parts = [due.count ? `${due.count} to follow up with` : '', waiting.count ? `${waiting.count} waiting on your reply` : ''].filter(Boolean);
    out.outreach = parts.length ? await sendPush({ title: 'Outreach', body: `${parts.join(', ')}.`, url: '/outreach', tag: 'outreach' }) : 'nobody due';
  }

  return NextResponse.json(out);
}

type Admin = NonNullable<ReturnType<typeof createAdminClient>>;
type Contact = { status: string; name: string | null; phone: string | null; vars: Vars };

/** Current stage, contact and template variables for the record a run points at. */
async function loadRecord(admin: Admin, entity: string, id: string): Promise<Contact | null> {
  if (entity === 'lead') {
    const { data } = await admin.from('leads').select('status, name, phone').eq('id', id).maybeSingle();
    return data ? { status: String(data.status), name: data.name, phone: data.phone, vars: {} } : null;
  }
  if (entity === 'estimate') {
    const { data } = await admin.from('estimates').select('status, estimate_number, public_token, customers(name, phone)').eq('id', id).maybeSingle();
    if (!data) return null;
    const c = one(data.customers as Cust | Cust[]);
    return {
      status: String(data.status), name: c?.name ?? null, phone: c?.phone ?? null,
      vars: { quote_number: String(data.estimate_number ?? ''), booking_link: data.public_token ? `${APP_URL}/book/${data.public_token}` : '' },
    };
  }
  const [{ data }, { data: est }] = await Promise.all([
    admin.from('jobs').select('status, title, scheduled_start, scheduled_end, customers(name, phone)').eq('id', id).maybeSingle(),
    admin.from('estimates').select('public_token').eq('job_id', id).is('deleted_at', null).limit(1).maybeSingle(),
  ]);
  if (!data) return null;
  const c = one(data.customers as Cust | Cust[]);
  return {
    status: String(data.status), name: c?.name ?? null, phone: c?.phone ?? null,
    vars: {
      title: data.title ?? '',
      when: data.scheduled_start ? slotLabel(new Date(data.scheduled_start), data.scheduled_end ? new Date(data.scheduled_end) : null) : '',
      booking_link: est?.public_token ? `${APP_URL}/book/${est.public_token}` : '',
    },
  };
}

// Held back for a reason that passes (quiet hours, daily cap): leave it queued for the next run.
const RETRY: (string | undefined)[] = ['quiet_hours', 'daily_cap'];

async function runAutomations(admin: Admin, now: Date) {
  const { data: runs, error } = await admin
    .from('automation_runs')
    .select('id, entity, entity_id, due_at, created_at, automation_rules(id, name, enabled, entity, to_status, delay_hours, action, template, stop_if_replied)')
    .eq('status', 'pending').lte('due_at', now.toISOString())
    .order('due_at').limit(PER_RUN * 2);
  if (error) return { error: error.message };
  const results = [];
  for (const run of runs ?? []) {
    const rule = one(run.automation_rules as unknown as Rule | Rule[]);
    const finish = async (status: string, detail: string) => {
      await admin.from('automation_runs').update({ status, detail, done_at: new Date().toISOString() }).eq('id', run.id);
      results.push({ run_id: run.id, rule: rule?.name, status, detail });
    };
    if (!rule) { await finish('skipped', 'rule deleted'); continue; }
    const rec = await loadRecord(admin, run.entity, run.entity_id);
    const phone = rec?.phone ? toE164(rec.phone) : null;
    let lastInboundAt: string | null = null;
    if (phone && rule.stop_if_replied) {
      const { data: m } = await admin.from('messages').select('created_at').eq('phone', phone).eq('direction', 'inbound')
        .order('created_at', { ascending: false }).limit(1).maybeSingle();
      lastInboundAt = m?.created_at ?? null;
    }
    const v = decide({ rule, currentStatus: rec?.status ?? null, dueAt: run.due_at, queuedAt: run.created_at, lastInboundAt, now });
    if (!v.go) { await finish(v.status, v.reason); continue; }

    const content = renderRule(rule.template, { ...rec!.vars, first_name: firstName(rec!.name) ?? '', name: rec!.name ?? '', business: 'Sanchez Junk & Haul Co.' });
    if (rule.action === 'notify_owner') {
      const to = process.env.LEAD_ALERT_PHONE ?? process.env.OWNER_PHONE;
      if (!to) { await finish('failed', 'LEAD_ALERT_PHONE not set'); continue; }
      const r = await sendText({ to, content, event: 'sms:automation_owner', entityKind: run.entity, entityId: run.entity_id });
      await finish(r.ok ? 'done' : 'failed', r.ok ? 'texted you' : r.error ?? r.skipped ?? 'failed');
      continue;
    }
    if (!phone) { await finish('skipped', 'no phone number'); continue; }
    const r = await sendText({
      to: phone, content, event: 'sms:automation', automated: true, transactional: rule.delay_hours === 0,
      entityKind: run.entity, entityId: run.entity_id,
    });
    if (r.ok) await finish('done', 'texted the customer');
    else if (RETRY.includes(r.skipped)) results.push({ run_id: run.id, rule: rule.name, status: 'pending', detail: r.skipped });
    else await finish(r.skipped ? 'skipped' : 'failed', r.skipped ?? r.error ?? 'failed');
  }
  return results;
}

/** Newest inbound text/call per phone, from the Quo inbox. Empty until the webhook is live — harmless. */
async function attachLastInbound(admin: NonNullable<ReturnType<typeof createAdminClient>>, rows: { phone: string | null; last_inbound_at: string | null }[]) {
  const phones = Array.from(new Set(rows.map((r) => r.phone).filter(Boolean))) as string[];
  if (!phones.length) return;
  const { data } = await admin.from('messages').select('phone, created_at').eq('direction', 'inbound').in('phone', phones)
    .order('created_at', { ascending: false }).limit(1000);
  const latest = new Map<string, string>();
  for (const m of data ?? []) if (!latest.has(m.phone)) latest.set(m.phone, m.created_at);
  for (const r of rows) r.last_inbound_at = r.phone ? latest.get(r.phone) ?? null : null;
}
