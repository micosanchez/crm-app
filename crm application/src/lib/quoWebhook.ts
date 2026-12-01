/**
 * Quo (OpenPhone) webhooks — pure parsing and signature checks. The route does the I/O.
 * Kept free of app imports so scripts/check-quo-webhook.mjs can run it directly.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Quo signs each delivery with a header shaped `hmac;1;<timestamp>;<base64 digest>`,
 * where digest = HMAC-SHA256(base64decode(signingKey), `${timestamp}.${rawBody}`).
 */
export function verifySignature(rawBody: string, header: string | null, signingKey: string): boolean {
  if (!header || !signingKey) return false;
  const [scheme, version, timestamp, digest] = header.split(';');
  if (scheme !== 'hmac' || version !== '1' || !timestamp || !digest) return false;
  const expected = createHmac('sha256', Buffer.from(signingKey, 'base64')).update(`${timestamp}.${rawBody}`).digest();
  const given = Buffer.from(digest, 'base64');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export function e164(raw: unknown): string | null {
  const digits = String(raw ?? '').replace(/\D/g, '');
  const ten = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
  return /^[2-9]\d{2}[2-9]\d{6}$/.test(ten) ? `+1${ten}` : null;
}

export type QuoEvent =
  | { kind: 'message'; id: string; direction: 'inbound' | 'outbound'; phone: string; body: string; at: string }
  | { kind: 'missed_call'; id: string; phone: string; at: string }
  | { kind: 'ignore'; reason: string };

const MISSED = new Set(['missed', 'no-answer', 'abandoned', 'busy', 'canceled', 'cancelled']);

/** Turn a Quo webhook body into the one thing the CRM cares about. */
export function parseEvent(json: unknown, ownNumbers: string[]): QuoEvent {
  const ev = (json ?? {}) as { type?: string; data?: { object?: Record<string, unknown> } };
  const o = ev.data?.object ?? {};
  const type = ev.type ?? '';
  const id = String(o.id ?? '');
  if (!id) return { kind: 'ignore', reason: `no object id (${type || 'no type'})` };
  const own = new Set(ownNumbers.map(e164).filter(Boolean));
  const firstTo = Array.isArray(o.to) ? o.to[0] : o.to;
  const incoming = o.direction === 'incoming';
  const phone = e164(incoming ? o.from : firstTo);
  if (!phone) return { kind: 'ignore', reason: 'no usable customer number' };
  if (own.has(phone)) return { kind: 'ignore', reason: 'own number' };
  const at = String(o.createdAt ?? new Date().toISOString());

  if (type === 'message.received' || type === 'message.delivered') {
    const body = String(o.body ?? o.text ?? o.content ?? '').trim();
    return { kind: 'message', id, direction: incoming ? 'inbound' : 'outbound', phone, body: body || '(no text)', at };
  }
  if (type === 'call.completed') {
    if (!incoming) return { kind: 'ignore', reason: 'outgoing call' };
    const status = String(o.status ?? '').toLowerCase();
    // Voicemail counts as missed: the caller never reached a person.
    if (MISSED.has(status) || !o.answeredAt) return { kind: 'missed_call', id, phone, at };
    return { kind: 'ignore', reason: 'answered call' };
  }
  return { kind: 'ignore', reason: `unhandled type ${type || '(none)'}` };
}

/** Carrier keywords. Quo blocks further texts itself; we mirror it so automations skip the number too. */
export function optKeyword(body: string): 'stop' | 'start' | null {
  const w = body.trim().toUpperCase();
  if (['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT'].includes(w)) return 'stop';
  if (['START', 'UNSTOP'].includes(w)) return 'start';
  return null;
}
