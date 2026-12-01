import type { SupabaseClient } from '@supabase/supabase-js';
import { QUO_API_VERSION, QUO_EVENTS } from '@/lib/quoWebhook';

/**
 * Connects Quo to the CRM without anyone copying a signing key: the server creates the webhook
 * with QUO_API_KEY and stores the returned key in quo_webhooks (service role only).
 * Then, once the CRM webhook has delivered at least one real event, it deletes the old webhook(s)
 * whose URL contains QUO_RETIRE_URL_MATCH (default "auto-reply") — Quo's own advice is to keep the
 * old one until the new one is proven, and a deleted v1 webhook can't be restored.
 * Idempotent; called from the hourly follow-up cron when FF_QUO_INBOX is on.
 */
const API = 'https://api.quo.com';

type Hook = { id: string; url: string; events?: string[]; status?: string };

async function quo(path: string, init: RequestInit & { versioned?: boolean } = {}) {
  const headers: Record<string, string> = { Authorization: process.env.QUO_API_KEY ?? '', 'Content-Type': 'application/json' };
  if (init.versioned) headers['Quo-Api-Version'] = QUO_API_VERSION;
  const res = await fetch(`${API}${path}`, { ...init, headers });
  const text = await res.text();
  if (!res.ok) throw new Error(`Quo ${init.method ?? 'GET'} ${path} → ${res.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}

export async function ensureQuoWebhooks(admin: SupabaseClient, appUrl: string) {
  const url = `${appUrl}/api/webhooks/quo`;
  const log: Record<string, unknown> = { url };

  const current = ((await quo('/webhooks', { versioned: true }))?.data ?? []) as Hook[];
  const legacy = ((await quo('/v1/webhooks'))?.data ?? []) as Hook[];
  log.webhooks = [...current, ...legacy].map((h) => ({ id: h.id, url: h.url, events: h.events, status: h.status }));

  const { data: stored } = await admin.from('quo_webhooks').select('id');
  const storedIds = new Set((stored ?? []).map((s) => s.id as string));
  const ours = current.find((h) => h.url === url && storedIds.has(h.id));

  if (!ours) {
    // One of ours whose key we lost can't be verified — replace it.
    for (const h of current.filter((h) => h.url === url)) await quo(`/webhooks/${h.id}`, { method: 'DELETE', versioned: true });
    const created = (await quo('/webhooks', {
      method: 'POST', versioned: true,
      body: JSON.stringify({ url, events: QUO_EVENTS, label: 'SJHC CRM inbox' }),
    }))?.data as Hook & { key: string };
    const { error } = await admin.from('quo_webhooks').upsert({
      id: created.id, url, events: created.events ?? QUO_EVENTS, key: created.key, api_version: QUO_API_VERSION,
    });
    if (error) throw new Error(`could not store the webhook key: ${error.message}`);
    log.created = created.id;
    return log;
  }
  log.ours = ours.id;

  // Retire the old webhook only after ours has delivered something real.
  const { count } = await admin.from('messages').select('id', { count: 'exact', head: true }).not('provider_id', 'is', null);
  log.delivered = count ?? 0;
  if (!count) return log;
  const match = process.env.QUO_RETIRE_URL_MATCH ?? 'auto-reply';
  const retired: string[] = [];
  for (const h of current.filter((h) => h.url !== url && h.url.includes(match))) {
    await quo(`/webhooks/${h.id}`, { method: 'DELETE', versioned: true }); retired.push(h.url);
  }
  for (const h of legacy.filter((h) => h.url !== url && h.url.includes(match))) {
    await quo(`/v1/webhooks/${h.id}`, { method: 'DELETE' }); retired.push(h.url);
  }
  log.retired = retired;
  return log;
}
