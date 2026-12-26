-- Checks for 0075. Scratch database only (rolled-back rows still use up numbers). Every step raises on failure; ends with 'dumpster checks passed'.
--   psql -v ON_ERROR_STOP=1 -d <scratch db> -f supabase/tests/0075_dumpster_check.sql
begin;
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000a1','a@t'),('00000000-0000-0000-0000-0000000000a2','t@t');
insert into public.users (id, email, full_name, role) values ('00000000-0000-0000-0000-0000000000a1','a@t','A','admin'),('00000000-0000-0000-0000-0000000000a2','t@t','T','technician')
  on conflict (id) do update set role = excluded.role;
create function pg_temp.fails(q text, want text) returns void language plpgsql as $$
begin
  begin execute q; exception when others then
    if sqlerrm !~* want then raise exception 'wrong error for %: %', q, sqlerrm; end if; return; end;
  raise exception 'should have failed: %', q;
end $$;
select set_config('request.uid','00000000-0000-0000-0000-0000000000a1',true);
set local role authenticated;
do $$
declare t1 uuid; t2 uuid; a dumpster_rentals; b dumpster_rentals; c dumpster_rentals; base jsonb; j jobs; n numeric;
begin
  select id into t1 from dumpster_trailers;
  base := jsonb_build_object('trailer_id', t1, 'customer_name', 'Jason Test', 'customer_phone', '7345550100', 'address', '1 Main, Monroe', 'price', 450, 'extra_day_fee', 25);
  a := dumpster_book(base || '{"drop_date":"2027-01-04","pickup_date":"2027-01-07"}');
  select * into j from jobs where id = a.job_id;
  assert j.status = 'scheduled' and j.estimated_value = 450 and j.service_type::text = 'dumpster_rental' and j.scheduled_start = '2027-01-04 18:00 America/Detroit'::timestamptz, 'job wrong';
  -- double booking blocked and leaves no orphan job; same-day turnaround allowed
  select count(*) into n from jobs;
  perform pg_temp.fails(format('select dumpster_book(%L)', base || '{"drop_date":"2027-01-06","pickup_date":"2027-01-09"}'), 'already booked');
  assert (select count(*) from jobs) = n, 'orphan job';
  b := dumpster_book(base || jsonb_build_object('customer_id', j.customer_id) || '{"drop_date":"2027-01-07","pickup_date":"2027-01-10"}');
  perform pg_temp.fails(format('select dumpster_book(%L)', base || '{"drop_date":"2027-02-02","pickup_date":"2027-02-02"}'), 'after drop-off');
  perform pg_temp.fails(format('select dumpster_book(%L)', base || '{"drop_date":"2027-02-02","pickup_date":"2027-02-03","price":0}'), 'price');
  -- out, late, still full: trailer can't go anywhere else
  perform dumpster_step(a.id, 'drop', '{"on":"2027-01-04"}');
  perform pg_temp.fails(format('select dumpster_step(%L,''drop'')', b.id), 'still out');
  perform pg_temp.fails(format('select dumpster_step(%L,''cancel'')', a.id), 'Can''t cancel');
  perform pg_temp.fails(format('select dumpster_step(%L,''edit'',''{"pickup_date":"2027-01-09"}'')', a.id), 'already booked');
  a := dumpster_step(a.id, 'pickup', '{"on":"2027-01-08","extra_charge":25}');
  assert (select estimated_value from jobs where id = a.job_id) = 475, 'extra not on job';
  a := dumpster_step(a.id, 'undo'); assert a.status = 'out' and (select estimated_value from jobs where id = a.job_id) = 450, 'undo';
  a := dumpster_step(a.id, 'pickup', '{"on":"2027-01-08","extra_charge":25}');
  perform pg_temp.fails(format('select dumpster_step(%L,''drop'')', b.id), 'still out');
  a := dumpster_step(a.id, 'dump', '{"on":"2027-01-09","dump_cost":140,"dump_site":"Taylor Hills","weight_lbs":3000}');
  assert (select status from jobs where id = a.job_id) = 'completed', 'job not completed';
  assert (select sum(total) from invoices where job_id = a.job_id) = 475, 'invoice should be drafted at 475';
  assert (select allocated_dump_cost from job_dump_cost where job_id = a.job_id) = 140, 'dump cost';
  -- next one: billed early, paid status must not go backwards; price locked
  b := dumpster_step(b.id, 'drop');
  update jobs set status = 'invoiced' where id = b.job_id;
  insert into invoices (job_id, customer_id) values (b.job_id, j.customer_id);
  perform pg_temp.fails(format('select dumpster_step(%L,''edit'',''{"price":500}'')', b.id), 'invoice');
  perform pg_temp.fails(format('select dumpster_step(%L,''pickup'',''{"extra_charge":25}'')', b.id), 'invoice');
  b := dumpster_step(b.id, 'pickup'); b := dumpster_step(b.id, 'dump');
  assert (select status from jobs where id = b.job_id) = 'invoiced', 'status went backwards';
  -- reschedule keeps the time of day; cancelling the job frees the trailer
  c := dumpster_book(base || '{"drop_date":"2027-03-01","pickup_date":"2027-03-04","drop_time":"08:30"}');
  c := dumpster_step(c.id, 'edit', '{"drop_date":"2027-03-20","pickup_date":"2027-03-23","price":"400"}');
  assert (select scheduled_start = '2027-03-20 08:30 America/Detroit'::timestamptz and estimated_value = 400 from jobs where id = c.job_id), 'reschedule across DST';
  update jobs set status = 'cancelled' where id = c.job_id;
  assert (select status from dumpster_rentals where id = c.id) = 'cancelled', 'job cancel should free the trailer';
  -- five trailers max; retiring one makes room
  insert into dumpster_trailers (name) values ('T2'),('T3'),('T4'),('T5');
  perform pg_temp.fails('insert into dumpster_trailers (name) values (''T6'')', '5 trailers');
  update dumpster_trailers set status = 'retired' where name = 'T5'; insert into dumpster_trailers (name) values ('T6');
  perform pg_temp.fails('update dumpster_trailers set status = ''active'' where name = ''T5''', '5 trailers');
  select id into t2 from dumpster_trailers where name = 'T2'; update dumpster_trailers set status = 'shop' where id = t2;
  perform pg_temp.fails(format('select dumpster_book(%L)', base || jsonb_build_object('trailer_id', t2) || '{"drop_date":"2027-05-01","pickup_date":"2027-05-03"}'), 'available');
end $$;
-- technicians see nothing and can't book
select set_config('request.uid','00000000-0000-0000-0000-0000000000a2',true);
do $$ begin
  assert (select count(*) from dumpster_rentals) = 0 and (select count(*) from dumpster_trailers) = 0, 'technician can read';
  perform pg_temp.fails('insert into dumpster_trailers (name) values (''X'')', 'row-level security');
end $$;
reset role; set local role anon;
select pg_temp.fails('select dumpster_book(''{}'')', 'permission denied');
select pg_temp.fails('select * from dumpster_rentals', 'permission denied');
reset role;
rollback;
select 'dumpster checks passed' as result;
