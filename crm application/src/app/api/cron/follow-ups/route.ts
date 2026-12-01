import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { sendText, renderTemplate } from '@/lib/quo';
import { toE164 } from '@/lib/requests';
import { APP_URL } from '@/lib/notify';
import { ensureQuoWebhooks } from '@/lib/quoSetup';
import { dueQuoteFollowUps, dueReviewRequests, firstName, FOLLOW_UP_WINDOW_DAYS, REVIEW_WINDOW_DAYS } from '@/lib/followUps';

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

  return NextResponse.json(out);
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
