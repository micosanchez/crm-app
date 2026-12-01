-- 0071 Phase 4: Facebook Page and Instagram direct messages in the inbox.
-- Additive only. Nothing writes these until FF_META_INBOX is set and a Meta app points its webhook at /api/webhooks/meta.
-- Rollback: drop the index and column, delete the app_settings row, restore the channel check from 0067.

alter table public.messages drop constraint if exists messages_channel_check;
alter table public.messages add constraint messages_channel_check
  check (channel in ('sms', 'email', 'internal', 'call', 'facebook', 'instagram'));

alter table public.messages add column if not exists social_id text; -- the other party's Facebook PSID or Instagram IGSID
create index if not exists messages_social_created_idx on public.messages(social_id, created_at desc) where social_id is not null;
comment on column public.messages.social_id is 'Customer side of a Facebook or Instagram DM conversation. Written by /api/webhooks/meta.';

-- Meta's webhook setup asks for a verify token; Settings > Facebook & Instagram shows this one to paste in.
insert into public.app_settings (key, value, note)
values ('meta_verify_token', to_jsonb(replace(gen_random_uuid()::text, '-', '')),
        'Verify token for the Meta (Facebook/Instagram) webhook at /api/webhooks/meta.')
on conflict (key) do nothing;

-- Verify:
-- select pg_get_constraintdef(oid) from pg_constraint where conname = 'messages_channel_check';
-- select count(*) from public.app_settings where key = 'meta_verify_token';
