// Self-check for card payment on invoice links: runs the real checkout and webhook routes
// against a fake database and a fake Stripe. No network, no keys.
// Run: node --experimental-strip-types scripts/check-invoice-pay.mjs
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { registerHooks } from 'node:module';

const stubs = {
  'next/server': 'export const NextResponse = Response; export const NextRequest = Request;',
  '@/lib/supabase/admin': 'export const createAdminClient = () => globalThis.fakeDb;',
  '@/lib/notify': "export const APP_URL = 'https://crm.test';",
  '@/lib/rentals/ops': "export const handleRentalWebhook = async () => 'rental';",
};
registerHooks({
  resolve: (s, ctx, next) => (stubs[s] ? { url: `data:text/javascript,${encodeURIComponent(stubs[s])}`, shortCircuit: true } : next(s, ctx)),
});

const db = { invoices: [], payments: [] };
globalThis.fakeDb = {
  from: (table) => ({
    select: () => ({
      eq: (col, val) => {
        const rows = db[table].filter((r) => r[col] === val);
        return { maybeSingle: async () => ({ data: rows[0] ?? null }), limit: async () => ({ data: rows }) };
      },
    }),
    insert: async (row) => { db[table].push(row); return { error: null }; },
  }),
};
const inv = (o) => { const r = { id: `id-${o.public_token}`, invoice_number: 1, status: 'sent', total: '790.00', amount_paid: '0', deleted_at: null, voided_at: null, ...o }; db.invoices.push(r); };
inv({ public_token: 'open' });
inv({ public_token: 'part', amount_paid: '100.10' });
inv({ public_token: 'paid', status: 'paid', amount_paid: '790.00' });
inv({ public_token: 'void', voided_at: '2027-01-01' });
inv({ public_token: 'gone', deleted_at: '2027-01-01' });

process.env.STRIPE_SECRET_KEY = 'fake';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_fake';
let sent = null;
globalThis.fetch = async (url, init) => {
  if (String(url).endsWith('/checkout/sessions')) { sent = new URLSearchParams(init.body); return Response.json({ url: 'https://checkout.test/s' }); }
  return Response.json({ latest_charge: { balance_transaction: { fee: 2321 } } });
};
const { POST: checkout } = await import('../src/app/api/stripe/checkout/route.ts');
const { POST: webhook } = await import('../src/app/api/stripe/webhook/route.ts');

const start = async (body) => { sent = null; return (await checkout(new Request('https://crm.test', { method: 'POST', body: JSON.stringify(body) }))).status; };
assert.equal(await start({ token: 'open', amount: 1 }), 200);
assert.equal(sent.get('line_items[0][price_data][unit_amount]'), '79000', 'amount comes from the invoice, not the browser');
assert.equal(sent.get('metadata[invoice_id]'), 'id-open');
assert.equal(sent.get('payment_method_types[0]'), 'card');
assert.ok(Number(sent.get('expires_at')) > Date.now() / 1000 + 30 * 60);
assert.equal(await start({ token: 'part' }), 200);
assert.equal(sent.get('line_items[0][price_data][unit_amount]'), '68990', 'only the remaining balance');
for (const [token, status] of [['paid', 400], ['void', 400], ['gone', 404], ['nope', 404], [undefined, 400]]) {
  assert.equal(await start({ token }), status, String(token));
  assert.equal(sent, null, `${token} never reaches Stripe`);
}

const event = async (obj, secret = 'whsec_fake') => {
  const body = JSON.stringify({ type: 'checkout.session.completed', data: { object: { id: 'cs_1', payment_intent: 'pi_1', amount_total: 79000, payment_status: 'paid', metadata: { invoice_id: 'id-open' }, ...obj } } });
  const t = Math.floor(Date.now() / 1000);
  const sig = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
  return (await webhook(new Request('https://crm.test', { method: 'POST', body, headers: { 'stripe-signature': `t=${t},v1=${sig}` } }))).status;
};
assert.equal(await event({}, 'wrong'), 400);
assert.equal(await event({ payment_status: 'unpaid' }), 200);
assert.equal(db.payments.length, 0, 'bad signature or unpaid session records nothing');
assert.equal(await event({}), 200);
assert.equal(await event({}), 200);
assert.equal(db.payments.length, 1, 'same event twice records once');
assert.deepEqual([db.payments[0].invoice_id, db.payments[0].amount, db.payments[0].method, db.payments[0].processing_fee], ['id-open', 790, 'stripe_card', 23.21]);
console.log('check-invoice-pay: ok');
