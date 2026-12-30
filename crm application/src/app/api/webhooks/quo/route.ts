import { NextRequest, NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createAdminClient } from '@/lib/supabase/admin';
import { sendText, renderTemplate, QUO_FROM } from '@/lib/quo';
import { verifySignature, parseEvent, optKeyword, e164 } from '@/lib/quoWebhook';
import { sendPush } from '@/lib/push';
import { formatPhone } from '@/lib/requests';

export const dynamic = 'force-dynamic';

const on = (v: string | undefined) => v === '1' || v === 'true';
const MISSED_CALL_REPEAT_HOURS = 2; // one text-back per caller per 2 hours, however many times they ring

/**
 * Quo webhook (created by src/lib/quoSetup.ts): message.received, message.delivered, call.completed.
 * Replaces the old sjhc-auto-reply Worker's lead work, without its auto-reply:
 * - Every text in or out lands in `messages`, so the CRM inbox shows the whole conversation.
 * - A text or missed call from a number that isn't a customer opens or extends a lead (upsert_lead_from_message).
 * - A reply from the business line stamps the lead as answered (mark_lead_responded), so speed-to-lead alerts stop.
 * - A call we place to someone in Outreach is logged on that person (outreach_touches); other outgoing calls are ignored.
 * - STOP / START mirror into sms_opt_outs. Missed calls get a text-back only when FF_MISSED_CALL_TEXT is on.
 */
export async function POST(req: NextRequest) {
  const admin = createAdminClient();
  if (!admin) return NextResponse.json({ skipped: 'SUPABASE_SERVICE_ROLE_KEY not set' }, { status: 503 });
  const { data: hooks } = await admin.from('quo_webhooks').select('key');
  const keys = (hooks ?? []).map((h) => h.key as string);
  if (!keys.length) return NextResponse.json({ skipped: 'no Quo webhook connected yet' }, { status: 503 });

  const raw = await req.text();
  const ok = verifySignature(raw, {
    id: req.headers.get('webhook-id'), timestamp: req.headers.get('webhook-timestamp'), signature: req.headers.get('webhook-signature'),
  }, keys);
  if (!ok) return NextResponse.json({ error: 'bad signature' }, { status: 401 });

  let json: unknown;
  try { json = JSON.parse(raw); } catch { return NextResponse.json({ error: 'bad json' }, { status: 400 }); }
  const ev = parseEvent(json, [QUO_FROM, process.env.OWNER_PHONE ?? '']);
  if (ev.kind === 'ignore') return NextResponse.json({ ignored: ev.reason });

  if (ev.kind === 'outgoing_call') {
    const { data: p } = await admin.from('prospects').select('id').eq('phone_e164', ev.phone).is('deleted_at', null).maybeSingle();
    if (!p) return NextResponse.json({ ignored: 'outgoing call, not in outreach' });
    const { error } = await admin.rpc('log_outreach', { p: {
      prospect_id: p.id, channel: 'call', outcome: ev.answered ? null : 'no_answer', happened_at: ev.at, external_id: ev.id,
    } });
    return error ? NextResponse.json({ error: error.message }, { status: 500 }) : NextResponse.json({ ok: true, kind: ev.kind, prospect_id: p.id });
  }

  // Duplicate delivery: already recorded, do nothing (and never text twice).
  const { data: seen } = await admin.from('messages').select('id').eq('provider_id', ev.id).maybeSingle();
  if (seen) return NextResponse.json({ duplicate: true });

  const who = await matchContact(admin, ev.phone);
  const inbound = ev.kind === 'missed_call' || ev.direction === 'inbound';
  let leadId = who.leadId;
  const newLead = inbound && !who.customerId && !who.leadId;
  if (inbound && !who.customerId) {
    const { data } = await admin.rpc('upsert_lead_from_message', {
      p_phone: ev.phone,
      p_body: ev.kind === 'missed_call' ? (ev.voicemail ? 'Missed call (left a voicemail)' : 'Missed call') : ev.body,
      p_external_source: 'quo', p_external_id: ev.id, p_channel: ev.kind === 'missed_call' ? 'phone_call' : 'text',
      p_name: who.name, // someone from Outreach writing back gets a lead under their own name
    });
    leadId = (data as { lead_id?: string } | null)?.lead_id ?? leadId;
  }

  const { error: insErr } = await admin.from('messages').insert({
    provider_id: ev.id,
    channel: ev.kind === 'missed_call' ? 'call' : 'sms',
    direction: inbound ? 'inbound' : 'outbound',
    body: ev.kind === 'missed_call' ? (ev.voicemail ? 'Missed call · left a voicemail' : 'Missed call') : ev.body,
    status: inbound ? 'received' : 'delivered',
    phone: ev.phone,
    customer_id: who.customerId,
    lead_id: leadId,
    created_at: ev.at,
  });
  // 23505 = a parallel delivery of the same event won the race; treat as duplicate.
  if (insErr) {
    if (insErr.code === '23505') return NextResponse.json({ duplicate: true });
    return NextResponse.json({ error: insErr.message }, { status: 500 }); // Quo retries
  }

  if (!inbound) await admin.rpc('mark_lead_responded', { p_phone: ev.phone, p_at: ev.at });

  if (ev.kind === 'message' && inbound) {
    const kw = optKeyword(ev.body);
    if (kw === 'stop') await admin.from('sms_opt_outs').upsert({ phone: ev.phone, reason: 'replied STOP' });
    if (kw === 'start') await admin.from('sms_opt_outs').delete().eq('phone', ev.phone);
  }

  if (inbound) {
    const from = who.name || formatPhone(ev.phone);
    const missed = ev.kind === 'missed_call';
    await sendPush({
      title: missed ? `Missed call from ${from}` : newLead ? `New lead: ${from}` : `Text from ${from}`,
      body: missed ? (ev.voicemail ? 'They left a voicemail.' : 'No voicemail.') : (ev.body || '(photo)').slice(0, 180),
      url: `/inbox?p=${encodeURIComponent(ev.phone)}`, tag: `msg-${ev.phone}`,
    });
  }

  let textBack: unknown = null;
  if (ev.kind === 'missed_call' && on(process.env.FF_MISSED_CALL_TEXT)) {
    const since = new Date(Date.now() - MISSED_CALL_REPEAT_HOURS * 3600e3).toISOString();
    const { count } = await admin.from('notifications').select('id', { count: 'exact', head: true })
      .eq('event', 'sms:missed_call').eq('recipient', ev.phone).eq('status', 'sent').gte('created_at', since);
    if ((count ?? 0) === 0) {
      const r = await sendText({
        to: ev.phone, content: renderTemplate('missed_call', {}), event: 'sms:missed_call',
        automated: true, reply: true, entityKind: leadId ? 'lead' : 'customer', entityId: leadId ?? who.customerId ?? undefined,
      });
      textBack = { ok: r.ok, skipped: r.skipped, error: r.error };
    } else textBack = { skipped: 'already texted recently' };
  }

  return NextResponse.json({ ok: true, kind: ev.kind, customer_id: who.customerId, lead_id: leadId, textBack });
}

/** Phones are stored in whatever format they were typed, so narrow by last 4 digits and compare normalized. */
async function matchContact(admin: SupabaseClient, phone: string) {
  const last4 = `%${phone.slice(-4)}`;
  const [{ data: custs }, { data: leads }, { data: prospect }] = await Promise.all([
    admin.from('customers').select('id, name, phone').ilike('phone', last4).is('deleted_at', null).limit(50),
    admin.from('leads').select('id, name, phone, status').ilike('phone', last4).is('deleted_at', null)
      .order('created_at', { ascending: false }).limit(50),
    admin.from('prospects').select('name').eq('phone_e164', phone).is('deleted_at', null).maybeSingle(),
  ]);
  const customer = (custs ?? []).find((c) => e164(c.phone) === phone);
  const lead = (leads ?? []).find((l) => e164(l.phone) === phone);
  return {
    customerId: (customer?.id as string | undefined) ?? null, leadId: (lead?.id as string | undefined) ?? null,
    name: ((customer?.name ?? prospect?.name ?? lead?.name) as string | undefined)?.trim() || null,
  };
}
