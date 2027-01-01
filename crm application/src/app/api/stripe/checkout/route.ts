import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { APP_URL } from '@/lib/notify';

/**
 * POST /api/stripe/checkout  { token }
 * Creates a Stripe Checkout session for the remaining balance of the invoice
 * behind a sign-link token. The token is the proof of legitimacy (same model
 * as the sign pages) — amount and invoice identity are read server-side from
 * the invoice row, never from the client. Deleted, voided and paid invoices
 * are refused. Card only, so a completed session always means paid.
 *
 * Uses Stripe's REST API directly (no SDK dependency).
 * Requires env: STRIPE_SECRET_KEY, SUPABASE_SERVICE_ROLE_KEY.
 * The Pay button itself shows when NEXT_PUBLIC_FF_STRIPE=1 (set in netlify.toml).
 */
export async function POST(req: NextRequest) {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) return NextResponse.json({ error: 'Online payment is not set up yet.' }, { status: 503 });

  let body: { token?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'bad body' }, { status: 400 }); }
  if (!body.token) return NextResponse.json({ error: 'missing token' }, { status: 400 });

  const admin = createAdminClient();
  if (!admin) return NextResponse.json({ error: 'Online payment is not set up yet.' }, { status: 503 });
  const { data: inv, error } = await admin.from('invoices')
    .select('id, invoice_number, status, total, amount_paid, deleted_at, voided_at')
    .eq('public_token', body.token).maybeSingle();
  if (error || !inv || inv.deleted_at) return NextResponse.json({ error: 'invalid link' }, { status: 404 });
  if (inv.voided_at) return NextResponse.json({ error: 'This invoice was canceled, so there is nothing to pay.' }, { status: 400 });

  const cents = Math.round((Number(inv.total) - Number(inv.amount_paid ?? 0)) * 100);
  if (inv.status === 'paid' || !(cents > 0)) return NextResponse.json({ error: 'This invoice is already paid — thank you!' }, { status: 400 });

  const params = new URLSearchParams({
    mode: 'payment',
    'payment_method_types[0]': 'card',
    // Stripe's minimum is 30 minutes; short so a link can't be paid long after the invoice changes.
    expires_at: String(Math.floor(Date.now() / 1000) + 31 * 60),
    'line_items[0][quantity]': '1',
    'line_items[0][price_data][currency]': 'usd',
    'line_items[0][price_data][unit_amount]': String(cents),
    'line_items[0][price_data][product_data][name]': `Invoice #INV${inv.invoice_number} — Sanchez Junk & Haul Co.`,
    'metadata[invoice_id]': inv.id,
    'payment_intent_data[metadata][invoice_id]': inv.id,
    success_url: `${APP_URL}/sign/invoice/${body.token}?paid=1`,
    cancel_url: `${APP_URL}/sign/invoice/${body.token}`,
  });

  const res = await fetch('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
  });
  const session = await res.json();
  if (!res.ok || !session.url) {
    return NextResponse.json({ error: 'Could not start checkout. Please try again or use the payment instructions.' }, { status: 502 });
  }
  return NextResponse.json({ url: session.url });
}
