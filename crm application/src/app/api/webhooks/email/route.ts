import { NextRequest, NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createAdminClient } from '@/lib/supabase/admin';
import { e164 } from '@/lib/quoWebhook';
import { classify, isAutomatedSender, stripQuoted, tokenMatches, type GmailMessage } from '@/lib/emailInbox';

export const dynamic = 'force-dynamic';

const on = (v: string | undefined) => v === '1' || v === 'true';
const BUSINESS_EMAIL = 'sanchezhaulco@gmail.com';

/**
 * Gmail sync (scripts/gmail-to-crm.gs, run every 5 minutes inside the business Gmail) posts new mail here.
 * Each email lands in `messages` (channel email). When the sender is a customer or lead with a phone number,
 * the email joins that person's text thread in the inbox; otherwise it gets a thread of its own.
 * Machine senders (no-reply, receipts, newsletters) are dropped. Nothing creates leads or sends anything.
 */
export async function POST(req: NextRequest) {
  if (!on(process.env.FF_EMAIL_INBOX)) return NextResponse.json({ skipped: 'FF_EMAIL_INBOX is off' }, { status: 503 });
  const admin = createAdminClient();
  if (!admin) return NextResponse.json({ skipped: 'SUPABASE_SERVICE_ROLE_KEY not set' }, { status: 503 });

  const { data: setting } = await admin.from('app_settings').select('value').eq('key', 'email_ingest_token').maybeSingle();
  const expected = typeof setting?.value === 'string' ? setting.value : null;
  if (!tokenMatches(req.headers.get('x-crm-token'), expected)) return NextResponse.json({ error: 'bad token' }, { status: 401 });

  let body: { account?: string; messages?: GmailMessage[] };
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'bad json' }, { status: 400 }); }
  const list = Array.isArray(body.messages) ? body.messages.slice(0, 100) : [];
  const own = [BUSINESS_EMAIL, String(body.account ?? '')];

  const result = { stored: 0, duplicate: 0, skipped: 0 };
  for (const m of list) {
    if (!m?.id || !m.from || !m.date) { result.skipped++; continue; }
    const { direction, other, name } = classify(m, own);
    if (!other || (direction === 'inbound' && isAutomatedSender(other))) { result.skipped++; continue; }

    const providerId = `gmail:${m.id}`;
    const { data: seen } = await admin.from('messages').select('id').eq('provider_id', providerId).maybeSingle();
    if (seen) { result.duplicate++; continue; }

    const who = await matchEmail(admin, other);
    if (direction === 'outbound' && !who.customerId && !who.leadId) {
      // A reply sent from Gmail only belongs here if that person already has an email thread.
      const { data: prior } = await admin.from('messages').select('id').eq('email', other).limit(1).maybeSingle();
      if (!prior) { result.skipped++; continue; }
    }
    const at = new Date(m.date);
    const { error } = await admin.from('messages').insert({
      provider_id: providerId,
      channel: 'email',
      direction,
      body: stripQuoted(m.text) || '(no text)',
      subject: (m.subject ?? '').slice(0, 300) || null,
      email: other,
      phone: who.phone,
      customer_id: who.customerId,
      lead_id: who.leadId,
      status: direction === 'inbound' ? 'received' : 'sent',
      created_at: Number.isNaN(at.getTime()) ? new Date().toISOString() : at.toISOString(),
      meta: { gmail_thread_id: m.thread_id ?? null, name },
    });
    if (error) {
      if (error.code === '23505') { result.duplicate++; continue; }
      return NextResponse.json({ error: error.message, ...result }, { status: 500 }); // script keeps its place and retries
    }
    result.stored++;
  }
  return NextResponse.json({ ok: true, ...result });
}

/** Customer first, then the newest lead, matched on email; the phone (if any) puts the email in their text thread. */
async function matchEmail(admin: SupabaseClient, email: string) {
  const exact = email.replace(/[\\%_]/g, (c) => `\\${c}`); // ilike without wildcards = case-insensitive equals
  const [{ data: cust }, { data: lead }] = await Promise.all([
    admin.from('customers').select('id, phone, phone_e164').ilike('email', exact).is('deleted_at', null).limit(1).maybeSingle(),
    admin.from('leads').select('id, phone').ilike('email', exact).is('deleted_at', null).order('created_at', { ascending: false }).limit(1).maybeSingle(),
  ]);
  return {
    customerId: (cust?.id as string | undefined) ?? null,
    leadId: (lead?.id as string | undefined) ?? null,
    phone: e164(cust?.phone_e164 ?? cust?.phone) ?? e164(lead?.phone),
  };
}
