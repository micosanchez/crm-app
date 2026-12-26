-- 0075: dumpster trailer rentals (owner 2026-12-25). Up to 5 active trailers, starting with the 6.4x12.
-- A dumpster rental rides on a normal job: the job carries the price, invoice, payments and dump ticket, so every
-- report, the customer page and the pay link already work. These tables only track which trailer is where and until when.
-- Separate from the tote tables (rentals / rental_assets) on purpose: those are built around packages and online checkout.
-- Staff only (RLS). Nothing here texts a customer. Safe to re-run.

alter type public.job_service_type add value if not exists 'dumpster_rental';   -- its own line in service_line_profitability
create extension if not exists btree_gist with schema extensions;               -- uuid equality inside the exclusion constraint

create table if not exists public.dumpster_trailers (
  id           uuid primary key default gen_random_uuid(),
  name         text not null check (btrim(name) <> ''),
  capacity_cy  numeric(5,1) check (capacity_cy > 0),
  max_load_lbs int check (max_load_lbs > 0),
  status       text not null default 'active' check (status in ('active','shop','retired')),   -- shop = in repair, not bookable
  notes        text,
  created_at   timestamptz not null default now()
);
create unique index if not exists dumpster_trailers_name_uq on public.dumpster_trailers (lower(name)) where status <> 'retired';

create or replace function public.dumpster_trailers_cap() returns trigger language plpgsql as $$
begin
  if new.status = 'retired' then return new; end if;
  perform pg_advisory_xact_lock(hashtext('dumpster_trailers_cap'));
  if (select count(*) from public.dumpster_trailers where status <> 'retired' and id <> new.id) >= 5 then
    raise exception 'You already have 5 trailers. Retire one before adding another.' using errcode = 'check_violation';
  end if;
  return new;
end $$;
drop trigger if exists dumpster_trailers_cap on public.dumpster_trailers;
create trigger dumpster_trailers_cap before insert or update of status on public.dumpster_trailers
  for each row execute function public.dumpster_trailers_cap();

create sequence if not exists public.dumpster_rental_number_seq start 1001;
create table if not exists public.dumpster_rentals (
  id            uuid primary key default gen_random_uuid(),
  rental_number text not null unique default ('D-' || nextval('public.dumpster_rental_number_seq')),
  trailer_id    uuid not null references public.dumpster_trailers(id) on delete restrict,
  job_id        uuid not null unique references public.jobs(id) on delete cascade,
  drop_date     date not null,
  pickup_date   date not null,
  status        text not null default 'booked' check (status in ('booked','out','picked_up','done','cancelled')),   -- picked_up = full, waiting to be dumped
  price         numeric(10,2) not null check (price >= 0),
  extra_day_fee numeric(10,2) check (extra_day_fee >= 0),
  extra_charge  numeric(10,2) not null default 0 check (extra_charge >= 0),
  debris        text,
  notes         text,
  dropped_on    date,
  picked_up_on  date,
  dumped_on     date,
  created_at    timestamptz not null default now(),
  check (pickup_date > drop_date),
  -- One trailer, one customer at a time. '[)' lets a trailer picked up Thursday go back out Thursday.
  constraint dumpster_rentals_no_overlap exclude using gist (trailer_id with =, daterange(drop_date, pickup_date, '[)') with &&)
    where (status in ('booked','out','picked_up'))
);
-- A trailer that came back late, or is still full, can't be dropped anywhere else.
create unique index if not exists dumpster_rentals_one_in_use on public.dumpster_rentals (trailer_id) where status in ('out','picked_up');

do $$ declare t text; begin
  foreach t in array array['dumpster_trailers','dumpster_rentals'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I_staff on public.%I', t, t);
    execute format('create policy %I_staff on public.%I for all to authenticated using (public.is_staff()) with check (public.is_staff())', t, t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated, service_role', t);
  end loop;
end $$;
revoke all on sequence public.dumpster_rental_number_seq from anon;
grant usage on sequence public.dumpster_rental_number_seq to authenticated, service_role;

-- Book: customer (existing or new) + job + rental in one transaction. Runs as the caller, so RLS keeps it staff only.
create or replace function public.dumpster_book(p jsonb) returns public.dumpster_rentals
language plpgsql set search_path = public, extensions as $$
declare r public.dumpster_rentals; v_cust uuid := nullif(p->>'customer_id', '')::uuid; v_job uuid; v_num text; v_price numeric := (p->>'price')::numeric;
begin
  if coalesce(btrim(p->>'address'), '') = '' then raise exception 'Add the drop-off address.' using errcode = 'check_violation'; end if;
  if coalesce(v_price, 0) <= 0 then raise exception 'Add a price.' using errcode = 'check_violation'; end if;
  if (p->>'pickup_date')::date <= (p->>'drop_date')::date then raise exception 'Pickup has to be after drop-off.' using errcode = 'check_violation'; end if;
  if not exists (select 1 from dumpster_trailers where id = (p->>'trailer_id')::uuid and status = 'active') then
    raise exception 'That trailer isn''t available to rent.' using errcode = 'check_violation';
  end if;
  if v_cust is null then
    if coalesce(btrim(p->>'customer_name'), '') = '' then raise exception 'Pick a customer or type a new name.' using errcode = 'check_violation'; end if;
    -- phone numbers are unique per customer: a number already on file is that customer
    select id into v_cust from customers where phone_e164 = to_e164(nullif(btrim(p->>'customer_phone'), '')) and not is_test and deleted_at is null limit 1;
    if v_cust is null then
      insert into customers (name, phone) values (btrim(p->>'customer_name'), nullif(btrim(p->>'customer_phone'), '')) returning id into v_cust;
    end if;
  end if;
  v_num := 'D-' || nextval('dumpster_rental_number_seq');
  insert into jobs (customer_id, title, description, service, service_type, status, address, estimated_value, scheduled_start)
  values (v_cust, 'Dumpster rental ' || v_num, nullif(btrim(p->>'debris'), ''), 'junk_removal', 'dumpster_rental', 'scheduled', btrim(p->>'address'), v_price,
          ((p->>'drop_date')::date + coalesce(nullif(p->>'drop_time', '')::time, '18:00'::time)) at time zone 'America/Detroit')
  returning id into v_job;
  insert into dumpster_rentals (rental_number, trailer_id, job_id, drop_date, pickup_date, price, extra_day_fee, debris, notes)
  values (v_num, (p->>'trailer_id')::uuid, v_job, (p->>'drop_date')::date, (p->>'pickup_date')::date, v_price,
          nullif(p->>'extra_day_fee', '')::numeric, nullif(btrim(p->>'debris'), ''), nullif(btrim(p->>'notes'), ''))
  returning * into r;
  return r;
exception when exclusion_violation then
  raise exception 'That trailer is already booked for those dates.' using errcode = 'exclusion_violation';
end $$;

-- Every step after booking. Keeps the job (status, price, dates) in line with the rental.
create or replace function public.dumpster_step(p_id uuid, p_step text, p jsonb default '{}') returns public.dumpster_rentals
language plpgsql set search_path = public, extensions as $$
declare r public.dumpster_rentals; v_on date := coalesce(nullif(p->>'on', '')::date, public.detroit_today()); v_billed boolean; v_extra numeric; v_price numeric; v_cost numeric;
begin
  select * into r from dumpster_rentals where id = p_id for update;
  if r.id is null then raise exception 'Rental not found.'; end if;
  v_billed := exists (select 1 from invoices where job_id = r.job_id and voided_at is null and deleted_at is null);

  if p_step = 'drop' and r.status = 'booked' then
    if exists (select 1 from dumpster_rentals where trailer_id = r.trailer_id and id <> r.id and status in ('out','picked_up')) then
      raise exception 'That trailer is still out or still full from another rental. Finish that one first.' using errcode = 'check_violation';
    end if;
    update dumpster_rentals set status = 'out', dropped_on = v_on where id = r.id;
    update jobs set status = 'in_progress' where id = r.job_id and status in ('lead','scheduled');

  elsif p_step = 'pickup' and r.status = 'out' then
    v_extra := coalesce(nullif(p->>'extra_charge', '')::numeric, 0);
    if v_extra > 0 and v_billed then
      raise exception 'The invoice is already made. Add the extra days on the invoice, then mark this picked up with no extra charge.' using errcode = 'check_violation';
    end if;
    update dumpster_rentals set status = 'picked_up', picked_up_on = v_on, extra_charge = v_extra where id = r.id;
    update jobs set picked_up_at = now(), estimated_value = case when v_extra > 0 then r.price + v_extra else estimated_value end where id = r.job_id;

  elsif p_step = 'dump' and r.status = 'picked_up' then
    v_cost := nullif(p->>'dump_cost', '')::numeric;
    if v_cost is not null then
      perform log_dump_ticket(v_cost, coalesce(nullif(btrim(p->>'dump_site'), ''), 'Other'), array[r.job_id], v_on, nullif(p->>'weight_lbs', '')::numeric / 2000);
    end if;
    update dumpster_rentals set status = 'done', dumped_on = v_on where id = r.id;
    update jobs set completed_on = coalesce(completed_on, r.picked_up_on) where id = r.job_id;
    update jobs set status = 'completed' where id = r.job_id and status in ('lead','scheduled','in_progress');   -- drafts the invoice (0042) when there isn't one

  elsif p_step = 'undo' and r.status in ('out','picked_up') then
    if r.extra_charge > 0 and v_billed then raise exception 'The invoice already includes the extra days. Fix or void it first.' using errcode = 'check_violation'; end if;
    if r.status = 'out' then
      update dumpster_rentals set status = 'booked', dropped_on = null where id = r.id;
      update jobs set status = 'scheduled' where id = r.job_id and status = 'in_progress';
    else
      update dumpster_rentals set status = 'out', picked_up_on = null, extra_charge = 0 where id = r.id;
      update jobs set picked_up_at = null, estimated_value = case when r.extra_charge > 0 then r.price else estimated_value end where id = r.job_id;
    end if;

  elsif p_step = 'cancel' and r.status = 'booked' then
    if v_billed then raise exception 'This rental has an invoice. Void the invoice first.' using errcode = 'check_violation'; end if;
    update dumpster_rentals set status = 'cancelled' where id = r.id;
    update jobs set status = 'cancelled' where id = r.job_id;

  elsif p_step = 'edit' and r.status in ('booked','out') then
    if r.status = 'out' and (coalesce((p->>'drop_date')::date, r.drop_date) <> r.drop_date or coalesce((p->>'trailer_id')::uuid, r.trailer_id) <> r.trailer_id) then
      raise exception 'It''s already dropped off, so only the pickup date, price and notes can change.' using errcode = 'check_violation';
    end if;
    v_price := coalesce(nullif(p->>'price', '')::numeric, r.price);
    if v_price <= 0 then raise exception 'Add a price.' using errcode = 'check_violation'; end if;
    if v_price <> r.price and v_billed then raise exception 'The invoice is already made. Change the price on the invoice.' using errcode = 'check_violation'; end if;
    if coalesce((p->>'pickup_date')::date, r.pickup_date) <= coalesce((p->>'drop_date')::date, r.drop_date) then raise exception 'Pickup has to be after drop-off.' using errcode = 'check_violation'; end if;
    if coalesce((p->>'trailer_id')::uuid, r.trailer_id) <> r.trailer_id
       and not exists (select 1 from dumpster_trailers where id = (p->>'trailer_id')::uuid and status = 'active') then
      raise exception 'That trailer isn''t available to rent.' using errcode = 'check_violation';
    end if;
    update dumpster_rentals set
      trailer_id = coalesce((p->>'trailer_id')::uuid, trailer_id), drop_date = coalesce((p->>'drop_date')::date, drop_date),
      pickup_date = coalesce((p->>'pickup_date')::date, pickup_date), price = v_price,
      extra_day_fee = case when p ? 'extra_day_fee' then nullif(p->>'extra_day_fee', '')::numeric else extra_day_fee end,
      notes = case when p ? 'notes' then nullif(btrim(p->>'notes'), '') else notes end
    where id = r.id;
    update jobs set estimated_value = case when v_price <> r.price then v_price else estimated_value end,
      scheduled_start = case when (p->>'drop_date')::date <> r.drop_date
        then ((p->>'drop_date')::date + (scheduled_start at time zone 'America/Detroit')::time) at time zone 'America/Detroit' else scheduled_start end
    where id = r.job_id;
  else
    raise exception 'Can''t % a rental that is %. Refresh the page.', p_step, replace(r.status, '_', ' ') using errcode = 'check_violation';
  end if;

  select * into r from dumpster_rentals where id = p_id;
  return r;
exception when exclusion_violation then
  raise exception 'That trailer is already booked for those dates.' using errcode = 'exclusion_violation';
end $$;
revoke execute on function public.dumpster_book(jsonb) from public, anon;
revoke execute on function public.dumpster_step(uuid, text, jsonb) from public, anon;
grant execute on function public.dumpster_book(jsonb) to authenticated, service_role;
grant execute on function public.dumpster_step(uuid, text, jsonb) to authenticated, service_role;

-- Job cancelled or deleted from the Jobs page: free the trailer if it never went out.
create or replace function public.dumpster_job_gone() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'cancelled' or new.deleted_at is not null then
    update dumpster_rentals set status = 'cancelled' where job_id = new.id and status = 'booked';
  end if;
  return new;
end $$;
drop trigger if exists jobs_dumpster_gone on public.jobs;
create trigger jobs_dumpster_gone after update of status, deleted_at on public.jobs for each row execute function public.dumpster_job_gone();

-- The one trailer owned today. The load limit is a dealer's figure for the same model; confirm it on the VIN sticker.
insert into public.dumpster_trailers (name, capacity_cy, max_load_lbs, notes)
select 'Trailer 1 (6.4x12)', 10.6, 2130, 'Load limit is from a dealer listing for this model. Confirm it on the VIN sticker.'
where not exists (select 1 from public.dumpster_trailers);

select name, capacity_cy, max_load_lbs, status from public.dumpster_trailers;   -- expect one row
