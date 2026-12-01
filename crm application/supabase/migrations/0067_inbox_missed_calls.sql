-- 0067 — Two-way inbox + missed-call text-back (Quo webhook).
-- Additive only: widens messages.channel, adds nullable columns and indexes. Nothing existing changes meaning.
-- messages has been unused by the app until now (see 0066), so the unique index cannot collide.
-- Rollback: drop the three indexes and four columns below, and restore the original channel check.

alter table public.messages drop constraint if exists messages_channel_check;
alter table public.messages add constraint messages_channel_check
  check (channel in ('sms', 'email', 'internal', 'call'));

alter table public.messages add column if not exists phone   text;          -- the other party, E.164
alter table public.messages add column if not exists lead_id uuid references public.leads(id) on delete set null;
alter table public.messages add column if not exists read_at timestamptz;   -- inbound only; null = unread
alter table public.messages add column if not exists meta    jsonb;         -- raw provider fields we may want later

-- Webhooks can be delivered more than once: one row per provider message/call.
create unique index if not exists messages_provider_id_uq on public.messages(provider_id) where provider_id is not null;
create index if not exists messages_phone_created_idx on public.messages(phone, created_at desc);
create index if not exists messages_unread_idx on public.messages(created_at desc) where direction = 'inbound' and read_at is null;

comment on column public.messages.phone is 'Customer side of the conversation in E.164. Written by /api/webhooks/quo.';

-- Check after running:
-- select conname, pg_get_constraintdef(oid) from pg_constraint where conrelid = 'public.messages'::regclass;
-- select column_name from information_schema.columns where table_name = 'messages' order by ordinal_position;
