import { NextRequest, NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createAdminClient } from '@/lib/supabase/admin';
import { sendText, renderTemplate, QUO_FROM } from '@/lib/quo';
import { verifySignature, parseEvent, optKeyword, e164 } from '@/lib/quoWebhook';

export const dynamic = 'force-dynamic';

const on = (v: string | undefined) => v === '1' || v === 'true';
const MISSED_CALL_REPEAT_HOURS = 2; // one text-back per caller per 2 hours, however many times they ring

/**
 * Quo webhook: message.received, message.delivered, call.completed.
 * - Every text in or out lands in `messages`, so the CRM inbox shows the whole conversation.
 * - A missed call from an unknown number becomes a lead (texts already do, via the sjhc-auto-reply Worker).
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
  // Texts: the existing sjhc-auto-reply Worker already upserts the lead and stamps first response.
  // Missed calls: same DB function, keyed by the call id, so a repeat delivery (or the Worker) can't double it.
  if (ev.kind === 'missed_call' && !who.customerId) {
    const { data } = await admin.rpc('upsert_lead_from_message', {
      p_phone: ev.phone, p_body: 'Missed call', p_external_source: 'quo_call', p_external_id: ev.id, p_channel: 'phone_call',
    });
    leadId = (data as { lead_id?: string } | null)?.lead_id ?? leadId;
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
