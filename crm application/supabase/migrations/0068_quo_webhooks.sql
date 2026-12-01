-- 0068 — Signing keys for the Quo webhooks the CRM creates for itself (src/lib/quoSetup.ts).
-- Service role only: RLS on with no policies, so no browser session can read a key.
-- Additive. Rollback: drop table public.quo_webhooks.
create table if not exists public.quo_webhooks (
  id          text primary key,              -- Quo's webhook id
  url         text not null,
  events      text[] not null,
  key         text not null,                 -- whsec_… signing key, as Quo returned it
  api_version text not null,
  created_at  timestamptz not null default now()
);
alter table public.quo_webhooks enable row level security;
revoke all on public.quo_webhooks from anon, authenticated;
