import { NextRequest, NextResponse } from 'next/server';
import { getRole } from '@/lib/auth';
import { createAdminClient } from '@/lib/supabase/admin';
import { parseSocialKey } from '@/lib/metaInbox';

export const dynamic = 'force-dynamic';

const on = (v: string | undefined) => v === '1' || v === 'true';

/**
 * Staff-only: answer a Facebook or Instagram DM from the inbox through Meta's Send API.
 * Meta only allows replies within 24 hours of the customer's last message; its refusal is passed back as the error.
 */
export async function POST(req: NextRequest) {
  const role = await getRole();
  if (role !== 'admin' && role !== 'dispatcher') return NextResponse.json({ error: 'Staff only.' }, { status: 403 });
  if (!on(process.env.FF_META_INBOX)) return NextResponse.json({ error: 'Facebook and Instagram replies are off.' }, { status: 503 });
  const token = process.env.META_PAGE_TOKEN;
  const admin = createAdminClient();
  if (!token || !admin) return NextResponse.json({ error: 'Facebook and Instagram are not connected yet.' }, { status: 503 });

  let body: { thread?: string; content?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'Bad request.' }, { status: 400 }); }
  const who = parseSocialKey(body.thread ?? '');
  const content = (body.content ?? '').trim();
  if (!who) return NextResponse.json({ error: 'Not a Facebook or Instagram conversation.' }, { status: 400 });
  if (!content) return NextResponse.json({ error: 'Nothing to send.' }, { status: 400 });
  if (content.length > 1000) return NextResponse.json({ error: 'Keep it under 1,000 characters.' }, { status: 400 });

  const res = await fetch(`https://graph.facebook.com/v21.0/me/messages?access_token=${encodeURIComponent(token)}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
    body: JSON.stringify({ recipient: { id: who.id }, messaging_type: 'RESPONSE', message: { text: content } }),
  });
  const j = (await res.json().catch(() => ({}))) as { message_id?: string; error?: { message?: string; code?: number } };
  if (!res.ok || !j.message_id) {
    const late = j.error?.code === 10 || /24 hour|outside of allowed window/i.test(j.error?.message ?? '');
    return NextResponse.json({ error: late ? 'Meta only allows a reply within 24 hours of their last message.' : (j.error?.message ?? 'Meta did not accept the message.') }, { status: 502 });
  }

  // Record it now; Meta's echo of the same message id is then skipped as a duplicate.
  const { data: prior } = await admin.from('messages').select('customer_id, lead_id, meta')
    .eq('social_id', who.id).order('created_at', { ascending: false }).limit(1).maybeSingle();
  await admin.from('messages').insert({
    provider_id: `meta:${j.message_id}`, channel: who.channel, direction: 'outbound', body: content, status: 'sent',
    social_id: who.id, customer_id: prior?.customer_id ?? null, lead_id: prior?.lead_id ?? null,
    meta: { name: (prior?.meta as { name?: string } | null)?.name ?? null },
  });
  return NextResponse.json({ ok: true });
}
