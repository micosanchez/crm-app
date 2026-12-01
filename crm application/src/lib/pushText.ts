// Pure text helpers for push alerts (no imports, so scripts/check-push.mjs can run them).

/** First CRM link in a message, as a path the app can open ("/jobs/123"). */
export function pathFrom(text: string): string | undefined {
  const m = text.match(/https:\/\/crmsjh\.netlify\.app(\/[^\s)]*)/);
  return m ? m[1] : undefined;
}

/** Strip the CRM link off the end of an alert so the notification reads cleanly. */
export function cleanBody(text: string, max = 180): string {
  const s = text.replace(/\s*https:\/\/crmsjh\.netlify\.app\/\S*/g, '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}
