/**
 * Facebook Page and Instagram DMs for the inbox — pure helpers, no I/O (scripts/check-phase4.mjs tests them).
 * Meta posts Messenger-platform webhooks to /api/webhooks/meta; replies go out through the Send API.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

export type SocialChannel = 'facebook' | 'instagram';
export type SocialMessage = {
  channel: SocialChannel; mid: string; direction: 'inbound' | 'outbound';
  other: string; account: string; text: string; at: string;
};

/** X-Hub-Signature-256 is "sha256=" + HMAC-SHA256(raw body, app secret). */
export function verifyMetaSignature(raw: string, header: string | null, appSecret: string | undefined): boolean {
  if (!header || !appSecret || !header.startsWith('sha256=')) return false;
  const want = Buffer.from(createHmac('sha256', appSecret).update(raw).digest('hex'));
  const got = Buffer.from(header.slice(7));
  return got.length === want.length && timingSafeEqual(got, want);
}

const ATTACHMENT: Record<string, string> = { image: '(photo)', video: '(video)', audio: '(voice message)', file: '(file)', story_mention: '(mentioned you in a story)' };

/** Every text or attachment in a webhook body. Echoes (sent from the Page or the Instagram app) come back as outbound. Reads, deliveries and reactions are dropped. */
export function parseMetaWebhook(body: unknown): SocialMessage[] {
  const b = body as { object?: string; entry?: { id?: string; messaging?: unknown[] }[] };
  const channel: SocialChannel | null = b?.object === 'page' ? 'facebook' : b?.object === 'instagram' ? 'instagram' : null;
  if (!channel || !Array.isArray(b.entry)) return [];
  const out: SocialMessage[] = [];
  for (const entry of b.entry) {
    for (const raw of entry.messaging ?? []) {
      const e = raw as { sender?: { id?: string }; recipient?: { id?: string }; timestamp?: number;
        message?: { mid?: string; text?: string; is_echo?: boolean; is_deleted?: boolean; attachments?: { type?: string }[] } };
      const m = e.message;
      if (!m?.mid || m.is_deleted || !e.sender?.id || !e.recipient?.id) continue;
      const text = (m.text ?? '').trim()
        || (m.attachments ?? []).map((a) => ATTACHMENT[a.type ?? ''] ?? '(attachment)').join(' ');
      if (!text) continue;
      const outbound = !!m.is_echo;
      out.push({
        channel, mid: m.mid, direction: outbound ? 'outbound' : 'inbound',
        other: outbound ? e.recipient.id : e.sender.id,
        account: outbound ? e.sender.id : e.recipient.id,
        text: text.slice(0, 4000),
        at: new Date(typeof e.timestamp === 'number' ? e.timestamp : Date.now()).toISOString(),
      });
    }
  }
  return out;
}

/** Inbox thread key for a DM conversation, and back. */
export const socialKey = (channel: SocialChannel, id: string) => `${channel === 'facebook' ? 'fb' : 'ig'}:${id}`;
export function parseSocialKey(key: string): { channel: SocialChannel; id: string } | null {
  const m = key.match(/^(fb|ig):(\d{5,})$/);
  return m ? { channel: m[1] === 'fb' ? 'facebook' : 'instagram', id: m[2] } : null;
}
