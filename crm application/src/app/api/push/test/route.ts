import { NextResponse } from 'next/server';
import { getRole } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import { sendPush } from '@/lib/push';

export const dynamic = 'force-dynamic';

/** Send a test notification to the signed-in user's devices. */
export async function POST() {
  const role = await getRole();
  if (role !== 'admin' && role !== 'dispatcher') return NextResponse.json({ error: 'Staff only.' }, { status: 403 });
  const { data: { user } } = await createClient().auth.getUser();
  if (!user) return NextResponse.json({ error: 'Sign in first.' }, { status: 401 });
  const r = await sendPush({ title: 'Notifications are on', body: 'New leads, texts, missed calls and bookings will show up here.', url: '/inbox', tag: 'test' }, { userId: user.id });
  if (!r.sent) return NextResponse.json({ error: r.skipped === 'no devices' ? 'This device is not subscribed yet.' : `Nothing was sent (${r.skipped ?? `${r.failed} failed`}).` }, { status: 409 });
  return NextResponse.json({ ok: true, sent: r.sent });
}
