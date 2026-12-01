-- 0070 Phase 3: incoming email in the inbox, and one source report for calls, texts, email, forms and reviews.
-- Additive only. Nothing reads the new columns until FF_EMAIL_INBOX is set and the Gmail script is installed.

-- ---------- Email in the inbox ----------
alter table public.messages add column if not exists email   text;  -- the other party's address, lower-case
alter table public.messages add column if not exists subject text;
create index if not exists messages_email_created_idx on public.messages(email, created_at desc) where email is not null;
comment on column public.messages.email is 'Customer side of an email conversation, lower-case. Written by /api/webhooks/email.';

-- The Gmail script authenticates with this token. Only staff can read it (Settings > Email inbox shows it).
insert into public.app_settings (key, value, note)
values ('email_ingest_token', to_jsonb(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')),
        'Token the Gmail sync script sends to /api/webhooks/email. Change it to cut the script off.')
on conflict (key) do nothing;

-- ---------- Source report ----------
-- How people reached us (channel_in) and where they heard of us (source), with what each turned into,
-- plus phone / text / email activity and reviews by job source, for one date range (Detroit days).
create or replace function public.source_report(p_from date default null, p_to date default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_from date := coalesce(p_from, public.detroit_today() - 89); v_to date := coalesce(p_to, public.detroit_today()); v_out jsonb;
begin
  with l as (
    select l.id, coalesce(l.channel_in::text, 'unknown') as channel, coalesce(l.source::text, 'unknown') as source,
      l.status::text as status, extract(epoch from (l.first_response_at - l.created_at)) / 60 as reply_min,
      (l.quote_id is not null or exists (select 1 from public.estimates e where e.lead_id = l.id and e.status <> 'draft' and e.deleted_at is null)) as quoted,
      j.id as job_id, coalesce(p.revenue, 0) as revenue
    from public.leads l
    left join public.real_jobs j on j.id = l.job_id and j.status::text <> 'cancelled'
    left join public.job_profitability p on p.job_id = j.id
    where l.deleted_at is null and not l.is_test and l.status::text not in ('spam')
      and (l.created_at at time zone 'America/Detroit')::date between v_from and v_to),
  by_channel as (
    select channel as k, count(*) as leads, count(*) filter (where quoted or job_id is not null) as quoted, count(job_id) as won, sum(revenue) as revenue,
      percentile_cont(0.5) within group (order by reply_min) filter (where reply_min >= 0) as median_reply_min
    from l group by channel),
  by_source as (
    select source as k, count(*) as leads, count(*) filter (where quoted or job_id is not null) as quoted, count(job_id) as won, sum(revenue) as revenue,
      percentile_cont(0.5) within group (order by reply_min) filter (where reply_min >= 0) as median_reply_min
    from l group by source),
  m as (
    select channel, direction, customer_id, lead_id, coalesce(phone, email) as who from public.messages
    where (created_at at time zone 'America/Detroit')::date between v_from and v_to),
  rj as (
    select coalesce(j.lead_source, 'unknown') as source, j.review_requested_at, j.review_received, j.review_rating, j.review_platform::text as platform
    from public.real_jobs j
    where j.status::text in ('completed', 'invoiced', 'paid')
      and coalesce(j.completed_on, (j.scheduled_start at time zone 'America/Detroit')::date) between v_from and v_to)
  select jsonb_build_object(
    'from', v_from, 'to', v_to,
    'leads_total', (select count(*) from l),
    'by_channel', (select coalesce(jsonb_agg(jsonb_build_object('channel', k, 'leads', leads, 'quoted', quoted, 'won', won,
        'win_pct', public.pct(won, leads), 'revenue', public.r2(revenue), 'median_reply_min', round(median_reply_min::numeric))
        order by leads desc), '[]') from by_channel),
    'by_source', (select coalesce(jsonb_agg(jsonb_build_object('source', k, 'leads', leads, 'quoted', quoted, 'won', won,
        'win_pct', public.pct(won, leads), 'revenue', public.r2(revenue), 'median_reply_min', round(median_reply_min::numeric))
        order by leads desc), '[]') from by_source),
    'activity', jsonb_build_object(
        'texts_in', (select count(*) from m where channel = 'sms' and direction = 'inbound'),
        'texts_out', (select count(*) from m where channel = 'sms' and direction = 'outbound'),
        'missed_calls', (select count(*) from m where channel = 'call'),
        'emails_in', (select count(*) from m where channel = 'email' and direction = 'inbound'),
        'emails_out', (select count(*) from m where channel = 'email' and direction = 'outbound'),
        'people', (select count(distinct who) from m where direction = 'inbound'),
        'new_people', (select count(distinct who) from m where direction = 'inbound' and customer_id is null and lead_id is not null),
        'unknown_people', (select count(distinct who) from m where direction = 'inbound' and customer_id is null and lead_id is null)),
    'reviews', jsonb_build_object(
        'completed_jobs', (select count(*) from rj),
        'requested', (select count(*) from rj where review_requested_at is not null),
        'received', (select count(*) from rj where review_received),
        'avg_rating', (select round(avg(review_rating)::numeric, 1) from rj where review_rating is not null),
        'by_platform', (select coalesce(jsonb_object_agg(platform, n), '{}') from (select platform, count(*) as n from rj where review_received and platform is not null group by platform) x),
        'by_source', (select coalesce(jsonb_agg(jsonb_build_object('source', source, 'completed_jobs', n, 'requested', req, 'received', rec,
            'received_pct', public.pct(rec, n)) order by n desc), '[]')
          from (select source, count(*) as n, count(review_requested_at) as req, count(*) filter (where review_received) as rec from rj group by source) x),
        'request_texts_sent', (select count(*) from public.notifications where event = 'sms:review_request' and status = 'sent'
          and (created_at at time zone 'America/Detroit')::date between v_from and v_to))
  ) into v_out;
  return v_out;
end $$;

revoke all on function public.source_report(date, date) from public, anon;
grant execute on function public.source_report(date, date) to authenticated, service_role;

-- Verify:
-- select column_name from information_schema.columns where table_name = 'messages' and column_name in ('email','subject');
-- select count(*) from public.app_settings where key = 'email_ingest_token';
-- select public.source_report() ->> 'leads_total';
