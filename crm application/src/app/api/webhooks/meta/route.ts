import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { parseMetaWebhook, verifyMetaSignature, type SocialChannel } from '@/lib/metaInbox';

export const dynamic = 'force-dynamic';

const on = (v: string | undefined) => v === '1' || v === 'true';
const GRAPH = 'https://graph.facebook.com/v21.0';

/** Meta's one-time webhook check: echo hub.challenge when the verify token matches Settings > Facebook & Instagram. */
export async function GET(req: NextRequest) {
  if (!on(process.env.FF_META_INBOX)) return new NextResponse('off', { status: 503 });
  const admin = createAdminClient();
  if (!admin) return new NextResponse('not configured', { status: 503 });
  const q = req.nextUrl.searchParams;
  const { data } = await admin.from('app_settings').select('value').eq('key', 'meta_verify_token').maybeSingle();
  const token = typeof data?.value === 'string' ? data.value : null;
  if (q.get('hub.mode') !== 'subscribe' || !token || q.get('hub.verify_token') !== token) return new NextResponse('forbidden', { status: 403 });
  return new NextResponse(q.get('hub.challenge') ?? '', { status: 200, headers: { 'Content-Type': 'text/plain' } });
}

/**
 * Facebook Page and Instagram DMs (Messenger platform webhooks, field "messages").
 * Each DM in or out lands in `messages` (channel facebook / instagram, social_id = the other person),
 * so the inbox shows the conversation. Nothing is sent and no lead is created here.
 */
export async function POST(req: NextRequest) {
  if (!on(process.env.FF_META_INBOX)) return NextResponse.json({ skipped: 'FF_META_INBOX is off' }, { status: 503 });
  const admin = createAdminClient();
  if (!admin) return NextResponse.json({ skipped: 'SUPABASE_SERVICE_ROLE_KEY not set' }, { status: 503 });

  const raw = await req.text();
  if (!verifyMetaSignature(raw, req.headers.get('x-hub-signature-256'), process.env.META_APP_SECRET)) {
    return NextResponse.json({ error: 'bad signature' }, { status: 401 });
  }
  let json: unknown;
  try { json = JSON.parse(raw); } catch { return NextResponse.json({ error: 'bad json' }, { status: 400 }); }

  const result = { stored: 0, duplicate: 0 };
  for (const m of parseMetaWebhook(json)) {
    const providerId = `meta:${m.mid}`;
    const { data: seen } = await admin.from('messages').select('id').eq('provider_id', providerId).maybeSingle();
    if (seen) { result.duplicate++; continue; }

    // Same person as before: carry their customer/lead link and name forward.
    const { data: prior } = await admin.from('messages').select('customer_id, lead_id, meta')
      .eq('social_id', m.other).order('created_at', { ascending: false }).limit(1).maybeSingle();
    const name = (prior?.meta as { name?: string } | null)?.name ?? (m.direction === 'inbound' ? await profileName(m.channel, m.other) : null);

    const { error } = await admin.from('messages').insert({
      provider_id: providerId, channel: m.channel, direction: m.direction, body: m.text,
      status: m.direction === 'inbound' ? 'received' : 'sent', social_id: m.other,
      customer_id: prior?.customer_id ?? null, lead_id: prior?.lead_id ?? null,
      created_at: m.at, meta: { name, account_id: m.account },
    });
    if (error) {
      if (error.code === '23505') { result.duplicate++; continue; }
      return NextResponse.json({ error: error.message, ...result }, { status: 500 }); // Meta retries
    }
    result.stored++;
  }
  return NextResponse.json({ ok: true, ...result });
}

/** Sender's display name from the Graph API; null when there's no page token or Meta refuses. */
async function profileName(channel: SocialChannel, id: string): Promise<string | null> {
  const token = process.env.META_PAGE_TOKEN;
  if (!token) return null;
  try {
    const fields = channel === 'instagram' ? 'name,username' : 'name';
    const res = await fetch(`${GRAPH}/${id}?fields=${fields}&access_token=${encodeURIComponent(token)}`, { signal: AbortSignal.timeout(3000), cache: 'no-store' });
    if (!res.ok) return null;
    const j = (await res.json()) as { name?: string; username?: string };
    return j.name || (j.username ? `@${j.username}` : null);
  } catch { return null; }
}

