/**
 * Push notifications to the installed CRM app (iPhone home screen, Android, desktop).
 * Keys are generated once by the app and kept in push_keys (service role only).
 * Never throws and never blocks the caller: a failed push is logged on the subscription and dropped.
 */
import webpush from 'web-push';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createAdminClient } from '@/lib/supabase/admin';
import { APP_URL } from '@/lib/notify';
export { pathFrom, cleanBody } from './pushText';

export type PushMessage = { title: string; body: string; url?: string; tag?: string };

const on = (v: string | undefined) => v === '1' || v === 'true';

/** The CRM's VAPID public key, creating the key pair the first time. */
export async function vapidKeys(admin: SupabaseClient): Promise<{ publicKey: string; privateKey: string } | null> {
  const { data } = await admin.from('push_keys').select('public_key, private_key').eq('id', 1).maybeSingle();
  if (data) return { publicKey: data.public_key, privateKey: data.private_key };
  const k = webpush.generateVAPIDKeys();
  await admin.from('push_keys').insert({ id: 1, public_key: k.publicKey, private_key: k.privateKey });
  // Two first requests at once: whichever insert won is the key everyone uses.
  const { data: kept } = await admin.from('push_keys').select('public_key, private_key').eq('id', 1).maybeSingle();
  return kept ? { publicKey: kept.public_key, privateKey: kept.private_key } : null;
}

/** Send to every subscribed device. Dead subscriptions (404/410) are removed. */
export async function sendPush(msg: PushMessage, opts: { userId?: string } = {}): Promise<{ sent: number; failed: number; skipped?: string }> {
  if (!on(process.env.FF_PUSH)) return { sent: 0, failed: 0, skipped: 'FF_PUSH is off' };
  const admin = createAdminClient();
  if (!admin) return { sent: 0, failed: 0, skipped: 'no service role' };
  try {
    const keys = await vapidKeys(admin);
    if (!keys) return { sent: 0, failed: 0, skipped: 'no keys' };
    let q = admin.from('push_subscriptions').select('id, endpoint, p256dh, auth');
    if (opts.userId) q = q.eq('user_id', opts.userId);
    const { data: subs } = await q;
    if (!subs?.length) return { sent: 0, failed: 0, skipped: 'no devices' };

    const { count: unread } = await admin.from('messages').select('id', { count: 'exact', head: true })
      .eq('direction', 'inbound').is('read_at', null);
    const payload = JSON.stringify({
      title: msg.title.slice(0, 80), body: msg.body.slice(0, 240),
      url: msg.url ?? '/', tag: msg.tag, badge: unread ?? undefined,
    });
    const vapid = { subject: APP_URL, publicKey: keys.publicKey, privateKey: keys.privateKey };

    let sent = 0, failed = 0;
    await Promise.all(subs.map(async (s) => {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload,
          { vapidDetails: vapid, TTL: 24 * 3600, urgency: 'high' });
        sent++;
        await admin.from('push_subscriptions').update({ last_sent_at: new Date().toISOString(), last_error: null }).eq('id', s.id);
      } catch (e) {
        failed++;
        const code = (e as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410) await admin.from('push_subscriptions').delete().eq('id', s.id);
        else await admin.from('push_subscriptions').update({ last_error: `${code ?? ''} ${(e as Error).message}`.slice(0, 300) }).eq('id', s.id);
      }
    }));
    return { sent, failed };
  } catch {
    return { sent: 0, failed: 0, skipped: 'error' };
  }
}
