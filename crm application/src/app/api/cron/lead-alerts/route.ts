import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { sendText } from '@/lib/quo';
import { APP_URL } from '@/lib/notify';
import { dueAlerts, inAlertHours, alertText, alertEvent, type OpenLead } from '@/lib/leadAlerts';

export const dynamic = 'force-dynamic';
export const maxDuration = 26;

/**
 * Every 5 minutes (netlify/functions/lead-alert-cron.mjs): text LEAD_ALERT_PHONE about any lead
 * from the last 24 hours that's still 'new' with no reply, at 5 and again at 15 minutes.
 * A lead counts as answered once first_response_at is stamped (mark_lead_responded) or its status moves on.
 * Manual: curl -X POST -H "x-cron-secret: $CRON_SECRET" $APP_URL/api/cron/lead-alerts
 */
export async function POST(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ skipped: 'CRON_SECRET not set' });
  if (req.headers.get('x-cron-secret') !== secret) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const to = process.env.LEAD_ALERT_PHONE;
  if (!to) return NextResponse.json({ skipped: 'LEAD_ALERT_PHONE not set' });
  if (!inAlertHours()) return NextResponse.json({ skipped: 'outside alert hours' });
  const admin = createAdminClient();
  if (!admin) return NextResponse.json({ skipped: 'SUPABASE_SERVICE_ROLE_KEY not set' });

  const now = new Date();
  const { data: leads, error } = await admin
    .from('leads')
    .select('id, name, phone, source, created_at')
    .eq('status', 'new')
    .is('first_response_at', null)
    .is('deleted_at', null)
    .eq('is_test', false)
    .gte('created_at', new Date(now.getTime() - 24 * 3600e3).toISOString())
    .lte('created_at', new Date(now.getTime() - 5 * 60e3).toISOString());
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!leads?.length) return NextResponse.json({ due: 0 });

  // The outbox is the record of which alerts already went out.
  const { data: sentRows, error: sentErr } = await admin
    .from('notifications')
    .select('event, entity_id')
    .in('event', [alertEvent(5), alertEvent(15)])
    .in('entity_id', leads.map((l) => l.id));
  if (sentErr) return NextResponse.json({ error: sentErr.message }, { status: 500 }); // never re-text blindly
  const sent = new Set((sentRows ?? []).map((r) => `${r.event}|${r.entity_id}`));

  const results = [];
  for (const a of dueAlerts(leads as OpenLead[], sent, now)) {
    const r = await sendText({ to, content: alertText(a, APP_URL), event: a.event, entityKind: 'lead', entityId: a.lead.id });
    results.push({ lead_id: a.lead.id, level: a.level, ok: r.ok, skipped: r.skipped, error: r.error });
  }
  return NextResponse.json({ due: results.length, results });
}
