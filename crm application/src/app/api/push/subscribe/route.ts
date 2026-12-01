import { NextRequest, NextResponse } from 'next/server';
import { getRole } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { vapidKeys } from '@/lib/push';

export const dynamic = 'force-dynamic';

const staff = async () => { const r = await getRole(); return r === 'admin' || r === 'dispatcher'; };

/** The public key the browser needs to subscribe. */
export async function GET() {
  if (!(await staff())) return NextResponse.json({ error: 'Staff only.' }, { status: 403 });
  const admin = createAdminClient();
  if (!admin) return NextResponse.json({ error: 'Not configured.' }, { status: 503 });
  const keys = await vapidKeys(admin);
  if (!keys) return NextResponse.json({ error: 'Notifications need database update 0072.' }, { status: 503 });
  return NextResponse.json({ publicKey: keys.publicKey });
}

/** Save this device's subscription for the signed-in user. */
export async function POST(req: NextRequest) {
  if (!(await staff())) return NextResponse.json({ error: 'Staff only.' }, { status: 403 });
  const admin = createAdminClient();
  if (!admin) return NextResponse.json({ error: 'Not configured.' }, { status: 503 });
  const { data: { user } } = await createClient().auth.getUser();
  let body: { endpoint?: string; keys?: { p256dh?: string; auth?: string } };
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'Bad request.' }, { status: 400 }); }
  const { endpoint, keys } = body;
  if (!endpoint?.startsWith('https://') || !keys?.p256dh || !keys?.auth) return NextResponse.json({ error: 'Bad subscription.' }, { status: 400 });
  const { error } = await admin.from('push_subscriptions').upsert({
    endpoint, p256dh: keys.p256dh, auth: keys.auth, user_id: user?.id ?? null,
    device: (req.headers.get('user-agent') ?? '').slice(0, 200), last_error: null,
  }, { onConflict: 'endpoint' });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}

/** Forget this device. */
export async function DELETE(req: NextRequest) {
  if (!(await staff())) return NextResponse.json({ error: 'Staff only.' }, { status: 403 });
  const admin = createAdminClient();
  if (!admin) return NextResponse.json({ error: 'Not configured.' }, { status: 503 });
  const { endpoint } = (await req.json().catch(() => ({}))) as { endpoint?: string };
  if (endpoint) await admin.from('push_subscriptions').delete().eq('endpoint', endpoint);
  return NextResponse.json({ ok: true });
}
