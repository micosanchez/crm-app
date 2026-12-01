/**
 * Netlify Scheduled Function — every 5 minutes (schedule in netlify.toml).
 * Drives /api/cron/lead-alerts: texts Mico when a new lead has gone unanswered for 5 and 15 minutes.
 */
export default async () => {
  const secret = process.env.CRON_SECRET;
  if (!secret) return new Response('CRON_SECRET not set', { status: 200 });
  const res = await fetch(`${process.env.URL ?? 'https://crmsjh.netlify.app'}/api/cron/lead-alerts`, { method: 'POST', headers: { 'x-cron-secret': secret } });
  const body = await res.text();
  console.log('lead-alert-cron:', res.status, body);
  return new Response(body, { status: 200 });
};
