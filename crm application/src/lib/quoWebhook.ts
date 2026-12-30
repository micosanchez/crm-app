/**
 * Quo webhooks (API version 2026-03-30) — pure parsing and signature checks. The route does the I/O.
 * Kept free of app imports so scripts/check-quo-webhook.mjs can run it directly.
 * Docs: quo.com/docs/2026-03-30/webhooks-signature-validation and webhooks-event-payloads.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

export const QUO_API_VERSION = '2026-03-30';
export const QUO_EVENTS = ['message.received', 'message.delivered', 'call.completed'] as const;
const TOLERANCE_SEC = 5 * 60;

/**
 * Svix-style signing: headers webhook-id, webhook-timestamp (unix seconds), webhook-signature
 * ("v1,<base64>" entries, space separated). Signed string `${id}.${timestamp}.${rawBody}`,
 * HMAC-SHA256 with base64decode(key minus "whsec_"). True if any stored key matches.
 */
export function verifySignature(
  rawBody: string,
  h: { id: string | null; timestamp: string | null; signature: string | null },
  keys: string[],
  nowSec = Math.floor(Date.now() / 1000),
): boolean {
  if (!h.id || !h.timestamp || !h.signature || keys.length === 0) return false;
  const ts = Number(h.timestamp);
  if (!Number.isFinite(ts) || Math.abs(nowSec - ts) > TOLERANCE_SEC) return false;
  const given = h.signature.split(' ').map((s) => s.split(',')).filter(([v]) => v === 'v1').map(([, sig]) => Buffer.from(sig ?? '', 'base64'));
  for (const key of keys) {
    const secret = Buffer.from(key.replace(/^whsec_/, ''), 'base64');
    const expected = createHmac('sha256', secret).update(`${h.id}.${h.timestamp}.${rawBody}`).digest();
    if (given.some((g) => g.length === expected.length && timingSafeEqual(g, expected))) return true;
  }
  return false;
}

export function e164(raw: unknown): string | null {
  const digits = String(raw ?? '').replace(/\D/g, '');
  const ten = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
  return /^[2-9]\d{2}[2-9]\d{6}$/.test(ten) ? `+1${ten}` : null;
}

export type QuoEvent =
  | { kind: 'message'; id: string; direction: 'inbound' | 'outbound'; phone: string; body: string; at: string }
  | { kind: 'missed_call'; id: string; phone: string; at: string; voicemail: boolean }
  | { kind: 'outgoing_call'; id: string; phone: string; at: string; answered: boolean }
  | { kind: 'ignore'; reason: string };

type Envelope = {
  type?: string;
  createdAt?: string;
  data?: {
    resource?: Record<string, unknown>;
    context?: { senderIdentifier?: string; recipientIdentifiers?: string[]; participants?: { external?: string[] } };
  };
};

/** Turn a Quo webhook body into the one thing the CRM cares about. */
export function parseEvent(json: unknown, ownNumbers: string[]): QuoEvent {
  const ev = (json ?? {}) as Envelope;
  const r = ev.data?.resource ?? {};
  const ctx = ev.data?.context ?? {};
  const type = ev.type ?? '';
  const id = String(r.id ?? '');
  if (!id) return { kind: 'ignore', reason: `no resource id (${type || 'no type'})` };
  const own = new Set(ownNumbers.map(e164).filter(Boolean));
  const incoming = r.direction === 'incoming';
  const at = String(r.createdAt ?? ev.createdAt ?? new Date().toISOString());

  let phone: string | null = null;
  if (type === 'message.received' || type === 'message.delivered') {
    phone = e164(incoming ? ctx.senderIdentifier : ctx.recipientIdentifiers?.[0]);
  } else if (type === 'call.completed') {
    phone = e164(ctx.participants?.external?.[0]);
  } else {
    return { kind: 'ignore', reason: `unhandled type ${type || '(none)'}` };
  }
  if (!phone) return { kind: 'ignore', reason: 'no usable customer number' };
  if (own.has(phone)) return { kind: 'ignore', reason: 'own number' };

  if (type === 'call.completed') {
    if (!incoming) return { kind: 'outgoing_call', id, phone, at, answered: r.status !== 'unanswered' && r.status !== 'abandoned' };
    // answered / ai-handled (Sona) / forwarded all reached someone; only these count as missed.
    if (r.status === 'unanswered' || r.status === 'abandoned') {
      return { kind: 'missed_call', id, phone, at, voicemail: r.hasVoicemail === true };
    }
    return { kind: 'ignore', reason: `call ${String(r.status)}` };
  }
  const body = String(r.text ?? '').trim();
  return { kind: 'message', id, direction: incoming ? 'inbound' : 'outbound', phone, body: body || '(no text)', at };
}

/** Carrier keywords. Quo blocks further texts itself; we mirror it so automations skip the number too. */
export function optKeyword(body: string): 'stop' | 'start' | null {
  const w = body.trim().toUpperCase();
  if (['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT'].includes(w)) return 'stop';
  if (['START', 'UNSTOP'].includes(w)) return 'start';
  return null;
}
