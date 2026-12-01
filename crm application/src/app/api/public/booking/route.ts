import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { sendText } from '@/lib/quo';
import { APP_URL } from '@/lib/notify';
import { availableSlots, readBooking, slotLabel } from '@/lib/booking';
import { flags } from '@/lib/flags';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f-]{36}$/i;
type Db = NonNullable<ReturnType<typeof createAdminClient>>;
type Booking = { estimateId: string; jobId: string; title: string; customer: string | null; status: string; start: string | null; end: string | null };

/** The accepted quote behind a booking link, and its job. Null when the link can't book. */
async function load(db: Db, token: string): Promise<Booking | null> {
  if (!UUID.test(token)) return null;
  const { data: est } = await db.from('estimates').select('id, status, job_id, customers(name)')
    .eq('public_token', token).is('deleted_at', null).maybeSingle();
  if (!est || est.status !== 'accepted' || !est.job_id) return null;
  const { data: job } = await db.from('jobs').select('id, title, status, scheduled_start, scheduled_end, date_precision')
    .eq('id', est.job_id).is('deleted_at', null).maybeSingle();
  if (!job) return null;
  const c = (Array.isArray(est.customers) ? est.customers[0] : est.customers) as { name: string | null } | null;
  const exact = job.date_precision === 'exact';
  return {
    estimateId: est.id, jobId: job.id, title: job.title, customer: c?.name ?? null, status: String(job.status),
    start: exact ? job.scheduled_start : null, end: exact ? job.scheduled_end : null,
  };
}

async function openSlots(db: Db, now: Date) {
  const { data: s } = await db.from('app_settings').select('value').eq('key', 'booking_slots').maybeSingle();
  const settings = readBooking(s?.value);
  const until = new Date(now.getTime() + (settings.days_ahead + 1) * 864e5).toISOString();
  const { data: busy } = await db.from('jobs').select('scheduled_start, scheduled_end')
    .gte('scheduled_start', now.toISOString()).lte('scheduled_start', until)
    .neq('status', 'cancelled').is('deleted_at', null).eq('date_precision', 'exact');
  return availableSlots(settings, now, (busy ?? []).map((b) => ({ start: b.scheduled_start as string, end: b.scheduled_end as string | null })));
}

const already = (b: Booking) => !!b.start || !['lead', 'scheduled'].includes(b.status);

/** GET ?token= → the job, whether it's already booked, and the open slots. */
export async function GET(req: NextRequest) {
  const db = createAdminClient();
  if (!flags.booking || !db) return NextResponse.json({ error: 'Online booking is not available yet.' }, { status: 503 });
  const b = await load(db, req.nextUrl.searchParams.get('token') ?? '');
  if (!b) return NextResponse.json({ error: 'This booking link is invalid, or the quote has not been accepted yet.' }, { status: 404 });
  const booked = already(b) ? (b.start ? slotLabel(new Date(b.start), b.end ? new Date(b.end) : null) : 'already scheduled') : null;
  return NextResponse.json({ title: b.title, booked, slots: booked ? [] : await openSlots(db, new Date()) });
}

/** POST {token, start} → book that slot if it is still open. One booking per job; changes go through a text. */
export async function POST(req: NextRequest) {
  const db = createAdminClient();
  if (!flags.booking || !db) return NextResponse.json({ error: 'Online booking is not available yet.' }, { status: 503 });
  let body: { token?: string; start?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'bad body' }, { status: 400 }); }
  const b = await load(db, body.token ?? '');
  if (!b) return NextResponse.json({ error: 'This booking link is invalid.' }, { status: 404 });
  if (already(b)) return NextResponse.json({ error: 'This job is already scheduled. Text us to change the time.' }, { status: 409 });

  const slot = (await openSlots(db, new Date())).find((s) => s.start === body.start);
  if (!slot) return NextResponse.json({ error: 'That time was just taken. Please pick another.' }, { status: 409 });

  // Only a still-unscheduled job is updated, so two tabs can't double-book the same job.
  const { data: upd, error } = await db.from('jobs')
    .update({ scheduled_start: slot.start, scheduled_end: slot.end, status: 'scheduled', date_precision: 'exact' })
    .eq('id', b.jobId).or('scheduled_start.is.null,date_precision.eq.month').in('status', ['lead', 'scheduled']).select('id');
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!upd?.length) return NextResponse.json({ error: 'This job is already scheduled. Text us to change the time.' }, { status: 409 });

  const owner = process.env.LEAD_ALERT_PHONE ?? process.env.OWNER_PHONE;
  if (owner) {
    await sendText({
      to: owner, event: 'sms:booking_owner', entityKind: 'job', entityId: b.jobId,
      content: `Booked: ${b.customer ?? 'A customer'} picked ${slot.label} for "${b.title}". ${APP_URL}/jobs/${b.jobId}`,
    }).catch(() => {});
  }
  return NextResponse.json({ ok: true, booked: slot.label });
}
