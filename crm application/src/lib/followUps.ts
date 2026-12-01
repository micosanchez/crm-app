/**
 * Automatic quote follow-ups and review requests — pure selection logic.
 * The hourly cron route (/api/cron/follow-ups) does the I/O and the sending.
 */

const DAY = 24 * 3600e3;
export const FOLLOW_UP_AFTER_DAYS = [2, 3] as const; // 1st nudge 2 days after sending, 2nd 3 days after the 1st
export const FOLLOW_UP_WINDOW_DAYS = 14;               // never chase a quote older than this
export const REVIEW_AFTER_HOURS = 18;                  // the morning after the job, roughly
export const REVIEW_WINDOW_DAYS = 7;

export interface OpenQuote {
  id: string;
  sent_at: string | null;
  follow_up_count: number;
  last_follow_up_at: string | null;
  /** Newest text or missed call from this customer, if any. */
  last_inbound_at: string | null;
}

/** Quotes due a nudge now. A customer who has texted or called since the last touch is mid-conversation: skip. */
export function dueQuoteFollowUps<T extends OpenQuote>(quotes: T[], now: Date): T[] {
  const t = now.getTime();
  return quotes.filter((q) => {
    if (!q.sent_at) return false;
    const sent = Date.parse(q.sent_at);
    if (t - sent > FOLLOW_UP_WINDOW_DAYS * DAY) return false;
    const n = q.follow_up_count ?? 0;
    if (n >= FOLLOW_UP_AFTER_DAYS.length) return false;
    const lastTouch = n === 0 ? sent : Date.parse(q.last_follow_up_at ?? q.sent_at);
    if (t - lastTouch < FOLLOW_UP_AFTER_DAYS[n] * DAY) return false;
    if (q.last_inbound_at && Date.parse(q.last_inbound_at) > lastTouch) return false;
    return true;
  });
}

export interface DoneJob { id: string; completed_at: string | null }

/** Jobs finished long enough ago to ask, but not so long that the ask is stale. */
export function dueReviewRequests<T extends DoneJob>(jobs: T[], now: Date): T[] {
  const t = now.getTime();
  return jobs.filter((j) => {
    if (!j.completed_at) return false;
    const age = t - Date.parse(j.completed_at);
    return age >= REVIEW_AFTER_HOURS * 3600e3 && age <= REVIEW_WINDOW_DAYS * DAY;
  });
}

/** "Pat Doe" → "Pat"; company-looking names get no first name. */
export function firstName(name: string | null | undefined): string | undefined {
  const n = (name ?? '').trim();
  if (!n || /\b(llc|inc|co\.?|company|corp|management|properties|realty|group)\b/i.test(n)) return undefined;
  return n.split(/\s+/)[0];
}
