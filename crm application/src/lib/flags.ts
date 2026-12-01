/**
 * Central feature flags. Everything new ships behind a flag that is OFF in
 * production until the matching env var is set. Client-visible flags must be
 * prefixed NEXT_PUBLIC_. Nothing here changes behavior until a flag is enabled.
 *
 * Batch-release model: code lands dark, migrations run, then flags flip on.
 */
const on = (v: string | undefined) => v === '1' || v === 'true';

/** Client + server readable (NEXT_PUBLIC_*). Safe to import anywhere. */
export const flags = {
  payments: on(process.env.NEXT_PUBLIC_FF_PAYMENTS),       // deposits + record-payment / balance due
  stripe: on(process.env.NEXT_PUBLIC_FF_STRIPE),           // online card pay — also needs STRIPE_SECRET_KEY
  priceBook: on(process.env.NEXT_PUBLIC_FF_PRICE_BOOK),    // saved service items for fast quoting
  recurring: on(process.env.NEXT_PUBLIC_FF_RECURRING),     // recurring jobs / maintenance plans
  sms: on(process.env.NEXT_PUBLIC_FF_SMS),                 // text quote/invoice links — also needs Twilio creds
  requests: on(process.env.NEXT_PUBLIC_FF_REQUESTS),       // public /request form + Requests queue (needs migration 0038)
  inbox: on(process.env.NEXT_PUBLIC_FF_INBOX),             // two-way text inbox (needs migrations 0067-0068 + FF_QUO_INBOX)
  booking: on(process.env.NEXT_PUBLIC_FF_BOOKING),         // customer picks a job slot after accepting a quote (needs 0069)
  automations: on(process.env.NEXT_PUBLIC_FF_AUTOMATIONS), // Settings > Automations screen (needs 0069)
  emailInbox: on(process.env.NEXT_PUBLIC_FF_EMAIL_INBOX),  // Settings > Email inbox (Gmail script setup); mail itself needs FF_EMAIL_INBOX + 0070
  metaInbox: on(process.env.NEXT_PUBLIC_FF_META_INBOX),    // Facebook/Instagram DMs in the inbox + Settings > Facebook & Instagram (needs 0071; webhook needs FF_META_INBOX)
  push: on(process.env.NEXT_PUBLIC_FF_PUSH),               // Settings > Notifications (phone push); sending needs FF_PUSH + 0072
} as const;

/** Server-only gates (never exposed to the client bundle). */
export const serverFlags = {
  stripe: !!process.env.STRIPE_SECRET_KEY,
  recurring: on(process.env.FF_RECURRING),
} as const;

export type FlagKey = keyof typeof flags;
