/**
 * Incoming email for the inbox — pure helpers, no I/O (scripts/check-phase3.mjs tests them).
 * Mail arrives from the Gmail sync script (scripts/gmail-to-crm.gs) at /api/webhooks/email.
 */
import { createHash, timingSafeEqual } from 'node:crypto';

export type GmailMessage = {
  id: string; thread_id?: string; from: string; to?: string; subject?: string; text?: string; date: string;
};

/** "Jane Doe <Jane@Example.com>" -> { name: 'Jane Doe', email: 'jane@example.com' }. */
export function parseAddress(raw: string | undefined | null): { name: string | null; email: string | null } {
  const s = (raw ?? '').trim();
  const angle = s.match(/^(.*)<([^<>@\s]+@[^<>\s]+)>\s*$/);
  if (angle) {
    const name = angle[1].trim().replace(/^"|"$/g, '').trim();
    return { name: name || null, email: angle[2].toLowerCase() };
  }
  const bare = s.match(/[^\s<>,;"]+@[^\s<>,;"]+\.[a-z]{2,}/i);
  return { name: null, email: bare ? bare[0].toLowerCase() : null };
}

/** First address of a To/Cc list. */
export function firstAddress(list: string | undefined | null) {
  return parseAddress((list ?? '').split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)[0]);
}

/** Senders that are machines: receipts, newsletters, bounces. They never belong in a customer conversation. */
export function isAutomatedSender(email: string): boolean {
  const local = email.split('@')[0];
  return /^(no-?reply|do-?not-?reply|mailer-daemon|postmaster|notifications?|bounce[s]?|alerts?|news(letter)?|marketing|updates?|info-noreply)\b/.test(local)
    || /(^|\.)(facebookmail|linkedin|mailchimp|sendgrid|amazonses|intuit|stripe|quo|openphone|netlify|github|google)\.com$/.test(email.split('@')[1] ?? '');
}

/** The new part of a reply: drop quoted history ("On … wrote:", "> …", forwarded headers) and trailing blank lines. */
export function stripQuoted(text: string | undefined | null, max = 4000): string {
  const lines = (text ?? '').replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  for (const line of lines) {
    if (/^On .+wrote:\s*$/.test(line.trim()) || /^-{2,}\s*(Original|Forwarded) Message/i.test(line.trim())
      || /^From: .+$/.test(line) && out.length > 0 && /^\s*$/.test(out[out.length - 1] ?? '')) break;
    if (/^\s*>/.test(line)) continue;
    out.push(line);
  }
  const body = out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return body.length > max ? `${body.slice(0, max - 1)}…` : body;
}

/** Constant-time check of the token the script sends against the one in app_settings. */
export function tokenMatches(given: string | null, expected: string | null): boolean {
  if (!given || !expected) return false;
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

/** Inbound when someone else wrote it; outbound when the synced Gmail account did (a reply from Gmail). */
export function classify(m: GmailMessage, ownAddresses: string[]) {
  const own = new Set(ownAddresses.map((a) => a.toLowerCase()).filter(Boolean));
  const from = parseAddress(m.from);
  if (from.email && own.has(from.email)) {
    const to = firstAddress(m.to);
    return { direction: 'outbound' as const, other: to.email, name: to.name };
  }
  return { direction: 'inbound' as const, other: from.email, name: from.name };
}
