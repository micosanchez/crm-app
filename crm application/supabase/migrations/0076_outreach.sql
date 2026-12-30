-- 0076 Outreach: who we're talking to, what was said, who's next, and the daily numbers.
-- 0075 is dumpster rentals (separate branch); the two don't touch each other and can run in either order.
--
-- Companies reuse accounts_crm (0045), which had no screen. New here:
--   prospects         a person we're reaching out to, optionally at a company
--   outreach_touches  calls, emails, visits and notes logged by hand, by the phone line, or by an agent
--   outreach_activity those touches PLUS the texts already in messages, matched by phone, so nothing is typed twice
-- Additive only. Undo with ROLLBACK_0076_outreach.sql.

-- New enum values may not be used in the transaction that adds them; below they only appear inside function bodies.
alter type public.account_kind add value if not exists 'hoa_management';
alter type public.account_kind add value if not exists 'association';
alter type public.account_kind add value if not exists 'estate_sale';
alter type public.account_kind add value if not exists 'storage';
alter type public.lead_source  add value if not exists 'outreach';

create or replace function public.is_lead_source(p text) returns boolean language sql immutable as $$
  select p is null or p in ('google','google_ads','facebook','instagram','referral','yard_sign','website','repeat_customer','other',
    'google_business_profile','google_search_organic','website_direct','facebook_organic_page','facebook_group_post','meta_ads',
    'facebook_marketplace','nextdoor','commercial_account','truck_trailer_signage','yard_sign_flyer','unknown','outreach')
$$;

-- ============ companies ============
alter table public.accounts_crm add column if not exists phone text;    -- main line; a person's own number goes on the person
alter table public.accounts_crm add column if not exists email text;
alter table public.accounts_crm add column if not exists website text;
alter table public.accounts_crm add column if not exists parent_account_id uuid references public.accounts_crm(id) on delete set null
  constraint accounts_crm_not_own_parent check (parent_account_id <> id);
comment on column public.accounts_crm.parent_account_id is 'The management company that runs this one, e.g. an association under its HOA manager.';
create index if not exists accounts_crm_parent_idx on public.accounts_crm(parent_account_id) where parent_account_id is not null;

-- ============ people ============
create table if not exists public.prospects (
  id uuid primary key default gen_random_uuid(),
  name text not null check (btrim(name) <> ''),
  title text,
  account_id uuid references public.accounts_crm(id) on delete set null,
  phone text,
  phone_e164 text generated always as (public.to_e164(phone)) stored,
  email text check (email = lower(btrim(email)) and email <> ''),
  stage text not null default 'new' check (stage in ('new','contacted','talking','quoted','booked','partner','dead')),
  next_follow_up_on date,
  next_step text,
  notes text,
  source text not null default 'manual',      -- manual, text, scout, ...
  source_detail text,                         -- the listing or sale that led to them
  do_not_contact boolean not null default false,
  partner_since date,                         -- set when the stage first becomes partner
  -- newest call, text, email or visit; kept by prospect_refresh()
  last_at timestamptz, last_channel text, last_direction text, last_body text,
  is_test boolean not null default false,
  deleted_at timestamptz,
  created_by uuid references public.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists prospects_phone_uq on public.prospects(phone_e164) where deleted_at is null and phone_e164 is not null;
create unique index if not exists prospects_email_uq on public.prospects(email) where deleted_at is null and email is not null;
create index if not exists prospects_follow_up_idx on public.prospects(next_follow_up_on) where deleted_at is null and next_follow_up_on is not null;
create index if not exists prospects_account_idx on public.prospects(account_id);

-- A customer who came out of outreach: the prospect themself, or a homeowner they sent us.
alter table public.customers add column if not exists prospect_id uuid references public.prospects(id) on delete set null;
create index if not exists customers_prospect_idx on public.customers(prospect_id) where prospect_id is not null;

create table if not exists public.outreach_touches (
  id uuid primary key default gen_random_uuid(),
  prospect_id uuid not null references public.prospects(id) on delete cascade,
  channel text not null check (channel in ('call','text','email','in_person','dm','note')),
  direction text not null default 'outbound' check (direction in ('outbound','inbound')),
  outcome text check (outcome in ('no_answer','left_message','spoke','meeting_set','estimate_requested','not_interested')),
  body text,
  happened_at timestamptz not null default now(),
  external_id text unique,                    -- phone-line call id or an agent's own key, so a repeat is ignored
  created_by uuid references public.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists outreach_touches_prospect_idx on public.outreach_touches(prospect_id, happened_at desc);
create index if not exists outreach_touches_when_idx on public.outreach_touches(happened_at);

do $$ declare t text; begin
  foreach t in array array['prospects','outreach_touches'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I_staff on public.%I', t, t);
    execute format('create policy %I_staff on public.%I for all to authenticated using (public.is_staff()) with check (public.is_staff())', t, t);
    execute format('revoke all on public.%I from anon', t);
  end loop;
end $$;
drop trigger if exists prospects_touch on public.prospects;
create trigger prospects_touch before update on public.prospects for each row execute function public.touch_updated_at();

-- ============ one timeline ============
create or replace function public.is_opt_out_text(p text) returns boolean language sql immutable as $$
  select coalesce(p, '') ~* '^\s*(stop|stopall|unsubscribe|cancel|end|quit)\s*$'   -- same words as optKeyword() in quoWebhook.ts
$$;

create or replace view public.outreach_activity with (security_invoker = true) as
  select t.id, t.prospect_id, t.channel, t.direction, t.outcome, t.body, t.happened_at, true as logged
    from public.outreach_touches t
  union all
  select m.id, p.id, case m.channel when 'sms' then 'text' else m.channel end, m.direction::text,
         case when m.channel = 'call' then 'missed_call' end, m.body, m.created_at, false
    from public.messages m join public.prospects p on p.phone_e164 = m.phone and p.deleted_at is null
   where m.channel in ('sms','call')
  union all
  select m.id, p.id, 'email', m.direction::text, null, coalesce(nullif(m.subject,'') || ': ', '') || m.body, m.created_at, false
    from public.messages m join public.prospects p on p.email = m.email and p.deleted_at is null
   where m.channel = 'email';
revoke all on public.outreach_activity from anon;

-- A real two-way exchange: they wrote back (anything but STOP) or we spoke. A missed call isn't one yet.
create or replace function public.is_conversation(p_direction text, p_outcome text, p_channel text, p_body text) returns boolean language sql immutable as $$
  select coalesce(p_outcome in ('spoke','meeting_set','estimate_requested','not_interested'), false)
      or (p_direction = 'inbound' and p_channel <> 'note' and p_outcome is distinct from 'missed_call' and not public.is_opt_out_text(p_body))
$$;

-- Recompute "last contact" and move the early stages forward from what actually happened. Never moves a stage backward.
create or replace function public.prospect_refresh(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare l record; v_out boolean; v_talk boolean; v_stop boolean;
begin
  select happened_at, channel, direction, body into l from public.outreach_activity
    where prospect_id = p_id and channel <> 'note' order by happened_at desc limit 1;
  select coalesce(bool_or(direction = 'outbound' and channel <> 'note'), false), coalesce(bool_or(public.is_conversation(direction, outcome, channel, body)), false)
    into v_out, v_talk from public.outreach_activity where prospect_id = p_id;
  select exists (select 1 from public.sms_opt_outs o join public.prospects p on p.phone_e164 = o.phone where p.id = p_id) into v_stop;
  update public.prospects set
    last_at = l.happened_at, last_channel = l.channel, last_direction = l.direction, last_body = left(l.body, 300),
    do_not_contact = do_not_contact or v_stop,
    stage = case when v_stop and stage in ('new','contacted','talking') then 'dead'
                 when stage in ('new','contacted') and v_talk then 'talking'
                 when stage = 'new' and v_out then 'contacted' else stage end
  where id = p_id;
  if v_out then update public.accounts_crm a set stage = 'contacted' from public.prospects p where p.id = p_id and a.id = p.account_id and a.stage = 'prospect'; end if;
end $$;
revoke execute on function public.prospect_refresh(uuid) from public, anon, authenticated;

create or replace function public.prospects_after_write() returns trigger language plpgsql security definer set search_path = public as $$
begin perform public.prospect_refresh(new.id); return null; end $$;
drop trigger if exists prospects_history on public.prospects;
create trigger prospects_history after insert or update of phone, email on public.prospects for each row execute function public.prospects_after_write();

create or replace function public.prospects_partner_since() returns trigger language plpgsql as $$
begin
  if new.stage = 'partner' and new.partner_since is null then new.partner_since := public.detroit_today(); end if;
  return new;
end $$;
drop trigger if exists prospects_partner_since on public.prospects;
create trigger prospects_partner_since before insert or update of stage on public.prospects for each row execute function public.prospects_partner_since();

create or replace function public.outreach_touches_after() returns trigger language plpgsql security definer set search_path = public as $$
begin perform public.prospect_refresh(coalesce(new.prospect_id, old.prospect_id)); return null; end $$;
drop trigger if exists outreach_touches_after on public.outreach_touches;
create trigger outreach_touches_after after insert or update or delete on public.outreach_touches for each row execute function public.outreach_touches_after();

-- A text or email lands in the inbox: update the person it belongs to. Someone marked dead who writes again is back in play.
create or replace function public.messages_to_prospect() returns trigger language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if new.channel not in ('sms','call','email') then return null; end if;
  select id into v_id from public.prospects where deleted_at is null
    and ((new.channel <> 'email' and phone_e164 = new.phone) or (new.channel = 'email' and email = new.email)) limit 1;
  if v_id is null then return null; end if;
  if new.direction = 'inbound' and public.is_opt_out_text(new.body) then
    update public.prospects set do_not_contact = true, next_follow_up_on = null, stage = case when stage in ('new','contacted','talking') then 'dead' else stage end where id = v_id;
  elsif new.direction = 'inbound' and public.is_conversation('inbound', case when new.channel = 'call' then 'missed_call' end, new.channel, new.body) then
    update public.prospects set stage = 'talking' where id = v_id and stage = 'dead';
  elsif new.direction = 'outbound' then   -- reaching out again is the follow-up that was due
    update public.prospects set next_follow_up_on = null, next_step = null where id = v_id and next_follow_up_on <= (new.created_at at time zone 'America/Detroit')::date;
  end if;
  perform public.prospect_refresh(v_id);
  return null;
exception when others then
  raise warning 'messages_to_prospect: %', sqlerrm;   -- never lose an incoming text over this
  return null;
end $$;
drop trigger if exists messages_to_prospect on public.messages;
create trigger messages_to_prospect after insert on public.messages for each row execute function public.messages_to_prospect();

-- A quote sent or a job booked for someone who came from outreach moves their prospect along.
create or replace function public.prospect_from_sale() returns trigger language plpgsql security definer set search_path = public as $$
declare v_to text;
begin
  v_to := case when tg_table_name = 'jobs' then case when new.status::text not in ('lead','cancelled') then 'booked' end
               when new.status::text = 'accepted' then 'booked' when new.status::text = 'sent' then 'quoted' end;
  if v_to is null then return null; end if;
  update public.prospects p set stage = v_to from public.customers c
    where c.id = new.customer_id and p.id = c.prospect_id and p.stage <> 'partner'
      and (v_to = 'booked' or p.stage in ('new','contacted','talking','dead'));
  return null;
end $$;
drop trigger if exists estimates_to_prospect on public.estimates;
create trigger estimates_to_prospect after insert or update of status on public.estimates for each row execute function public.prospect_from_sale();
drop trigger if exists jobs_to_prospect on public.jobs;
create trigger jobs_to_prospect after insert or update of status on public.jobs for each row execute function public.prospect_from_sale();

-- ============ writes used by the app and the connector ============
-- One contact and what happens next, in one step. Leave next_follow_up_on out to keep a future date; a due one is cleared, since this was it.
create or replace function public.log_outreach(p jsonb) returns public.prospects
language plpgsql security invoker set search_path = public as $$
declare r public.prospects; v_out text := nullif(p->>'outcome', '');
begin
  select * into r from public.prospects where id = (p->>'prospect_id')::uuid and deleted_at is null;
  if r.id is null then raise exception 'That person isn''t in outreach.'; end if;
  insert into public.outreach_touches (prospect_id, channel, direction, outcome, body, happened_at, external_id, created_by)
  values (r.id, p->>'channel', coalesce(nullif(p->>'direction',''), 'outbound'), v_out, nullif(btrim(p->>'body'), ''),
          coalesce((p->>'happened_at')::timestamptz, now()), nullif(p->>'external_id', ''), auth.uid())
  on conflict (external_id) do nothing;
  if found then
    update public.prospects set
      next_follow_up_on = case when v_out = 'not_interested' then null when p ? 'next_follow_up_on' then nullif(p->>'next_follow_up_on','')::date
                               when p->>'channel' <> 'note' and next_follow_up_on <= public.detroit_today() then null else next_follow_up_on end,
      next_step = case when p ? 'next_step' then nullif(btrim(p->>'next_step'),'') when v_out = 'not_interested' then null else next_step end,
      stage = case when nullif(p->>'stage','') is not null then p->>'stage' when v_out = 'not_interested' then 'dead' else stage end
    where id = r.id;
  end if;
  select * into r from public.prospects where id = r.id;
  return r;
end $$;

-- Add people in bulk. Someone already saved (same phone, else same email) only gets their blanks filled in, never overwritten.
create or replace function public.add_prospects(p_rows jsonb) returns jsonb
language plpgsql security invoker set search_path = public as $$
declare x jsonb; v_id uuid; v_acct uuid; v_phone text; v_email text; v_co text; v_added int := 0; v_merged int := 0; v_bad jsonb := '[]'; v_ids jsonb := '[]';
begin
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 500 then raise exception 'Send a list of up to 500 people.'; end if;
  for x in select * from jsonb_array_elements(p_rows) loop
    begin
      v_phone := public.to_e164(x->>'phone'); v_email := lower(nullif(btrim(x->>'email'), '')); v_co := nullif(btrim(x->>'company'), ''); v_acct := null;
      if nullif(btrim(x->>'name'), '') is null then raise exception 'no name'; end if;
      if nullif(btrim(x->>'phone'), '') is not null and v_phone is null then raise exception 'phone isn''t a 10-digit US number'; end if;
      if v_co is not null then
        select id into v_acct from public.accounts_crm where lower(btrim(name)) = lower(v_co) and not is_test order by created_at limit 1;
        if v_acct is null then
          insert into public.accounts_crm (name, type) values (v_co, coalesce(nullif(x->>'company_type',''), 'other')::public.account_kind) returning id into v_acct;
        end if;
      end if;
      select id into v_id from public.prospects where deleted_at is null and phone_e164 = v_phone;
      if v_id is null then select id into v_id from public.prospects where deleted_at is null and email = v_email; end if;
      if v_id is null then
        insert into public.prospects (name, title, account_id, phone, email, stage, next_follow_up_on, next_step, notes, source, source_detail, created_by)
        values (btrim(x->>'name'), nullif(btrim(x->>'title'),''), v_acct, nullif(btrim(x->>'phone'),''), v_email, coalesce(nullif(x->>'stage',''), 'new'),
                nullif(x->>'next_follow_up_on','')::date, nullif(btrim(x->>'next_step'),''), nullif(btrim(x->>'notes'),''),
                coalesce(nullif(x->>'source',''), 'manual'), nullif(btrim(x->>'source_detail'),''), auth.uid())
        returning id into v_id;
        v_added := v_added + 1;
      else
        update public.prospects p set title = coalesce(p.title, nullif(btrim(x->>'title'),'')), account_id = coalesce(p.account_id, v_acct),
          phone = coalesce(p.phone, nullif(btrim(x->>'phone'),'')),
          email = coalesce(p.email, case when not exists (select 1 from public.prospects o where o.deleted_at is null and o.email = v_email) then v_email end),
          notes = coalesce(p.notes, nullif(btrim(x->>'notes'),'')), source_detail = coalesce(p.source_detail, nullif(btrim(x->>'source_detail'),''))
        where p.id = v_id;
        v_merged := v_merged + 1;
      end if;
      insert into public.outreach_touches (prospect_id, channel, direction, outcome, body, happened_at, external_id, created_by)
        select v_id, t->>'channel', coalesce(nullif(t->>'direction',''), 'outbound'), nullif(t->>'outcome',''), nullif(t->>'body',''),
               (t->>'happened_at')::timestamptz, nullif(t->>'external_id',''), auth.uid()
        from jsonb_array_elements(coalesce(x->'touches', '[]')) t
        on conflict (external_id) do nothing;
      v_ids := v_ids || to_jsonb(v_id);
    exception when raise_exception or data_exception or integrity_constraint_violation then
      v_bad := v_bad || jsonb_build_object('name', x->>'name', 'phone', x->>'phone', 'email', x->>'email', 'reason', sqlerrm);
    end;
  end loop;
  return jsonb_build_object('added', v_added, 'already_saved', v_merged, 'rejected', v_bad, 'ids', v_ids);
end $$;

-- Start an estimate for the prospect, or for a homeowner they sent us (p_name). Reuses a customer already on file.
create or replace function public.prospect_start_estimate(p_prospect uuid, p_name text default null) returns uuid
language plpgsql security invoker set search_path = public as $$
declare p public.prospects; v_cust uuid; v_est uuid; v_name text; v_self boolean;
begin
  select * into p from public.prospects where id = p_prospect and deleted_at is null;
  if p.id is null then raise exception 'That person isn''t in outreach.'; end if;
  v_name := coalesce(nullif(btrim(p_name), ''), p.name); v_self := lower(v_name) = lower(p.name);
  select id into v_cust from public.customers where deleted_at is null and not is_test
    and ((v_self and (phone_e164 = p.phone_e164 or email = p.email)) or (prospect_id = p.id and lower(btrim(name)) = lower(v_name)))
    order by created_at limit 1;
  if v_cust is null then
    insert into public.customers (name, phone, email, lead_source, account_id, prospect_id, created_by)
    values (v_name, case when v_self then p.phone end, case when v_self then p.email end, 'outreach', p.account_id, p.id, auth.uid()) returning id into v_cust;
  else
    update public.customers set prospect_id = coalesce(prospect_id, p.id), account_id = coalesce(account_id, p.account_id) where id = v_cust;
  end if;
  insert into public.estimates (customer_id, account_id, created_by) values (v_cust, p.account_id, auth.uid()) returning id into v_est;
  return v_est;
end $$;

-- People we texted first who aren't saved anywhere: the "who is this?" list.
create or replace function public.outreach_unsaved()
returns table (phone text, first_body text, last_body text, last_at timestamptz, replied boolean)
language sql stable security invoker set search_path = public as $$
  select m.phone, (array_agg(m.body order by m.created_at))[1], (array_agg(m.body order by m.created_at desc))[1], max(m.created_at), bool_or(m.direction = 'inbound')
  from public.messages m
  where m.phone is not null and m.channel = 'sms'
    and not exists (select 1 from public.prospects p where p.phone_e164 = m.phone and p.deleted_at is null)
    and not exists (select 1 from public.customers c where c.phone_e164 = m.phone and c.deleted_at is null)
  group by m.phone
  having (array_agg(m.direction::text order by m.created_at))[1] = 'outbound'
  order by max(m.created_at) desc
$$;

-- ============ numbers ============
insert into public.app_settings (key, value, note)
values ('outreach_plan', '{"start_on": null, "days": 100, "daily_goal": 100}', 'Outreach push: start date, how many business days (Mon-Fri), and outreaches per day')
on conflict (key) do nothing;

-- One outreach = one person reached one way in one day, so a back-and-forth text thread counts once.
create or replace function public.outreach_report(p_from date default null, p_to date default null) returns jsonb
language plpgsql stable security invoker set search_path = public as $$
declare v_today date := public.detroit_today(); v_from date := coalesce(p_from, v_today); v_to date := coalesce(p_to, v_today);
  pl jsonb := (select value from public.app_settings where key = 'outreach_plan');
  v_start date := nullif(pl->>'start_on','')::date; v_days int := coalesce((pl->>'days')::int, 100); v_goal int := coalesce((pl->>'daily_goal')::int, 100);
  v_day int; v_total int; v_done int; v_week int; t jsonb; v_cash numeric := (select (value#>>'{}')::numeric from public.app_settings where key = 'cash_reserve');
  v_need numeric := (select (value#>>'{}')::numeric from public.app_settings where key = 'required_owner_income'); v_out jsonb;
begin
  -- business day number; a weekend shows the Friday before it
  if v_start is not null and v_start <= v_today then
    select count(*) into v_day from generate_series(v_start, v_today, interval '1 day') d where extract(isodow from d) < 6;
  end if;
  v_done := public.outreach_count(v_today, v_today);
  v_week := public.outreach_count(date_trunc('week', v_today)::date, v_today);
  v_total := case when v_start <= v_today then public.outreach_count(v_start, v_today) else 0 end;
  t := public.pnl_report(v_from, v_to, 'all')->'totals';
  with a as (
    select a.prospect_id, a.channel, a.direction, a.outcome, a.body, (a.happened_at at time zone 'America/Detroit')::date as d
    from public.outreach_activity a join public.prospects p on p.id = a.prospect_id where p.deleted_at is null and not p.is_test and a.channel <> 'note'),
  o as (select distinct prospect_id, channel, d from a where direction = 'outbound' and d between v_from and v_to),
  talk as (select prospect_id, min(d) as d from a where public.is_conversation(direction, outcome, channel, body) group by 1),
  -- sales that came out of outreach, counted from when the person was added
  oc as (select c.id, p.created_at from public.customers c join public.prospects p on p.id = c.prospect_id where not p.is_test and c.deleted_at is null),
  est as (select e.*, oc.id is not null as mine from public.estimates e left join oc on oc.id = e.customer_id and e.created_at >= oc.created_at where e.deleted_at is null and not e.is_test),
  jb as (select j.id, oc.id is not null as mine, coalesce(j.quoted_price, j.final_price, j.estimated_value, (select e.total from public.estimates e where e.job_id = j.id and e.status = 'accepted' and e.deleted_at is null order by e.created_at desc limit 1), 0) as value
         from public.real_jobs j left join oc on oc.id = j.customer_id and j.created_at >= oc.created_at
         where j.status::text not in ('lead','cancelled') and (j.created_at at time zone 'America/Detroit')::date between v_from and v_to)
  select jsonb_build_object('from', v_from, 'to', v_to,
    'plan', jsonb_build_object('start_on', v_start, 'days', v_days, 'daily_goal', v_goal, 'today', v_done, 'this_week', v_week, 'total', v_total,
      'day', v_day, 'days_left', case when v_day is not null then greatest(v_days - v_day, 0) end, 'starts_in', case when v_start > v_today then v_start - v_today end),
    'outreach', jsonb_build_object(
      'outreaches', (select count(*) from o), 'people', (select count(distinct prospect_id) from o),
      'by_channel', (select coalesce(jsonb_object_agg(channel, n), '{}') from (select channel, count(*) n from o group by 1) x),
      'by_day', (select jsonb_agg(jsonb_build_object('day', g::date, 'n', coalesce(x.n, 0)) order by g) from generate_series(greatest(v_from, v_to - 366), v_to, interval '1 day') g left join (select d, count(*) n from o group by d) x on x.d = g::date),
      'conversations', (select count(*) from talk where d between v_from and v_to),
      'estimates_requested', (select count(distinct prospect_id) from a where outcome = 'estimate_requested' and d between v_from and v_to),
      'estimates_sent', (select count(*) from est where mine and (sent_at at time zone 'America/Detroit')::date between v_from and v_to),
      'jobs_booked', (select count(*) from jb where mine), 'revenue_booked', (select public.r2(coalesce(sum(value), 0)::numeric) from jb where mine),
      'partners', (select count(*) from public.prospects where deleted_at is null and not is_test and partner_since between v_from and v_to)),
    'business', jsonb_build_object(
      'estimates_requested', (select count(*) from public.leads where deleted_at is null and not is_test and status::text <> 'spam' and (created_at at time zone 'America/Detroit')::date between v_from and v_to),
      'estimates_sent', (select count(*) from est where (sent_at at time zone 'America/Detroit')::date between v_from and v_to),
      'jobs_booked', (select count(*) from jb), 'revenue_booked', (select public.r2(coalesce(sum(value), 0)::numeric) from jb),
      'cash_collected', (select coalesce(sum(p.amount), 0) from public.payments p join public.invoices i on i.id = p.invoice_id where not p.is_test and i.voided_at is null and i.deleted_at is null and (p.paid_at at time zone 'America/Detroit')::date between v_from and v_to)
        + coalesce((t->>'rental_revenue')::numeric, 0) + coalesce((t->>'scrap_revenue')::numeric, 0),
      'gross_profit', (t->>'gross_profit')::numeric,
      'cash_on_hand', v_cash, 'monthly_need', v_need, 'runway_days', case when v_cash > 0 and v_need > 0 then floor(v_cash / (v_need * 12 / 365)) end)
  ) into v_out;
  return v_out;
end $$;

create or replace function public.outreach_count(p_from date, p_to date) returns int language sql stable security invoker set search_path = public as $$
  select count(*)::int from (select distinct a.prospect_id, a.channel, (a.happened_at at time zone 'America/Detroit')::date
    from public.outreach_activity a join public.prospects p on p.id = a.prospect_id
    where a.direction = 'outbound' and a.channel <> 'note' and p.deleted_at is null and not p.is_test
      and a.happened_at >= p_from::timestamp at time zone 'America/Detroit' and a.happened_at < (p_to + 1)::timestamp at time zone 'America/Detroit') x
$$;

revoke all on function public.log_outreach(jsonb), public.add_prospects(jsonb), public.prospect_start_estimate(uuid, text), public.outreach_unsaved(), public.outreach_report(date, date), public.outreach_count(date, date) from public, anon;
grant execute on function public.log_outreach(jsonb), public.add_prospects(jsonb), public.prospect_start_estimate(uuid, text), public.outreach_unsaved(), public.outreach_report(date, date), public.outreach_count(date, date) to authenticated, service_role;

-- check
select 'prospects ' || (to_regclass('public.prospects') is not null) || ' | report ' || (public.outreach_report() ? 'plan') as result;
