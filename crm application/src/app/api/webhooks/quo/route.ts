import { NextRequest, NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createAdminClient } from '@/lib/supabase/admin';
import { sendText, renderTemplate, QUO_FROM, formatPhone } from '@/lib/quo';
import { verifySignature, parseEvent, optKeyword, e164 } from '@/lib/quoWebhook';

export const dynamic = 'force-dynamic';

const on = (v: string | undefined) => v === '1' || v === 'true';
const MISSED_CALL_REPEAT_HOURS = 2; // one text-back per caller per 2 hours, however many times they ring

/**
 * Quo webhook: message.received, message.delivered, call.completed.
 * - Every text in or out lands in `messages`, so the CRM inbox shows the whole conversation.
 * - A text or missed call from an unknown number becomes a new lead (the speed-to-lead alert then fires).
 * - STOP / START mirror into sms_opt_outs.
 * - Missed calls get a text-back when FF_MISSED_CALL_TEXT is on.
 * Needs QUO_WEBHOOK_SECRET (the webhook's signing key from Quo) and SUPABASE_SERVICE_ROLE_KEY.
 */
export async function POST(req: NextRequest) {
  const secret = process.env.QUO_WEBHOOK_SECRET;
  if (!secret) return NextResponse.json({ skipped: 'QUO_WEBHOOK_SECRET not set' }, { status: 503 });
  const raw = await req.text();
  const sig = req.headers.get('openphone-signature') ?? req.headers.get('quo-signature');
  if (!verifySignature(raw, sig, secret)) return NextResponse.json({ error: 'bad signature' }, { status: 401 });

  const admin = createAdminClient();
  if (!admin) return NextResponse.json({ skipped: 'SUPABASE_SERVICE_ROLE_KEY not set' }, { status: 503 });

  let json: unknown;
  try { json = JSON.parse(raw); } catch { return NextResponse.json({ error: 'bad json' }, { status: 400 }); }
  const ev = parseEvent(json, [QUO_FROM, process.env.OWNER_PHONE ?? '']);
  if (ev.kind === 'ignore') return NextResponse.json({ ignored: ev.reason });

  // Duplicate delivery: already recorded, do nothing (and never text twice).
  const { data: seen } = await admin.from('messages').select('id').eq('provider_id', ev.id).maybeSingle();
  if (seen) return NextResponse.json({ duplicate: true });

  const who = await matchContact(admin, ev.phone);
  const inbound = ev.kind === 'missed_call' || ev.direction === 'inbound';
  let leadId = who.leadId;
  if (inbound && !who.customerId) {
    leadId = await upsertLead(admin, ev.phone, who.leadId, ev.kind === 'missed_call' ? 'phone_call' : 'text');
  }

  const { error: insErr } = await admin.from('messages').insert({
    provider_id: ev.id,
    channel: ev.kind === 'missed_call' ? 'call' : 'sms',
    direction: inbound ? 'inbound' : 'outbound',
    body: ev.kind === 'missed_call' ? 'Missed call' : ev.body,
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

  // A reply from the business line (CRM or the Quo app) counts as answering the lead, so speed-to-lead alerts stop.
  if (!inbound && leadId) {
    await admin.from('leads').update({ first_response_at: ev.at }).eq('id', leadId).is('first_response_at', null);
  }

  if (ev.kind === 'message' && inbound) {
    const kw = optKeyword(ev.body);
    if (kw === 'stop') await admin.from('sms_opt_outs').upsert({ phone: ev.phone, reason: 'replied STOP' });
    if (kw === 'start') await admin.from('sms_opt_outs').delete().eq('phone', ev.phone);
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
  const [{ data: custs }, { data: leads }] = await Promise.all([
    admin.from('customers').select('id, phone').ilike('phone', last4).is('deleted_at', null).limit(50),
    admin.from('leads').select('id, phone, status').ilike('phone', last4).is('deleted_at', null)
      .order('created_at', { ascending: false }).limit(50),
  ]);
  const customer = (custs ?? []).find((c) => e164(c.phone) === phone);
  const lead = (leads ?? []).find((l) => e164(l.phone) === phone);
  return { customerId: (customer?.id as string | undefined) ?? null, leadId: (lead?.id as string | undefined) ?? null };
}

/** Touch an existing lead, or open a new one for a number we've never seen. */
async function upsertLead(admin: SupabaseClient, phone: string, leadId: string | null, channel: 'phone_call' | 'text') {
  const now = new Date().toISOString();
  if (leadId) {
    const { data } = await admin.from('leads').select('inbound_count').eq('id', leadId).maybeSingle();
    await admin.from('leads').update({ last_contact_at: now, inbound_count: (data?.inbound_count ?? 0) + 1 }).eq('id', leadId);
    return leadId;
  }
  const { data, error } = await admin.from('leads').insert({
    name: `${channel === 'phone_call' ? 'Missed call' : 'Text'} from ${formatPhone(phone)}`,
    phone,
    source: 'other',
    status: 'new',
    channel_in: channel,
    lead_source_detail: channel === 'phone_call' ? 'Quo missed call' : 'Quo text',
    last_contact_at: now,
  }).select('id').single();
  if (error) console.error('quo webhook: lead insert failed', error.message);
  return (data?.id as string | undefined) ?? null;
}
