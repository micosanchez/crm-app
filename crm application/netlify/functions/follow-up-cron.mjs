/**
 * Netlify Scheduled Function — hourly (schedule in netlify.toml).
 * Drives /api/cron/follow-ups: quote follow-up texts and Google review requests, each behind its own flag.
 */
export default async () => {
  const secret = process.env.CRON_SECRET;
  if (!secret) return new Response('CRON_SECRET not set', { status: 200 });
  const res = await fetch(`${process.env.URL ?? 'https://crmsjh.netlify.app'}/api/cron/follow-ups`, { method: 'POST', headers: { 'x-cron-secret': secret } });
  const body = await res.text();
  console.log('follow-up-cron:', res.status, body);
  return new Response(body, { status: 200 });
};
