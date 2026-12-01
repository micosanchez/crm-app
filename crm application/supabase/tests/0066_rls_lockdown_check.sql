-- Local check for 0066 on an EMPTY Postgres 16 (not Supabase): stub schema, leftover open policies, the migration, then asserts.
-- Run: psql -v ON_ERROR_STOP=1 -d <scratch db> -f supabase/tests/0066_rls_lockdown_check.sql  (expect the two 'violates row-level security' errors; every check must print t)
-- Minimal stand-in for the live schema pieces 0066 touches (0001 + 0035 shapes).
create role anon nologin; create role authenticated nologin;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth to authenticated, anon;
create type user_role as enum ('admin','dispatcher','technician');
create table public.users (id uuid primary key, role user_role not null);
create function public.app_role() returns user_role language sql stable security definer as $$ select role from public.users where id = auth.uid() $$;
create function public.is_staff() returns boolean language sql stable security definer set search_path = public as $$ select public.app_role() in ('admin','dispatcher') $$;
create table public.customers (id uuid primary key, name text, deleted_at timestamptz);
create table public.jobs (id uuid primary key, customer_id uuid references customers, deleted_at timestamptz);
create table public.job_assignments (job_id uuid references jobs, user_id uuid references users, primary key (job_id, user_id));
create table public.notes (id serial primary key, entity_type text, entity_id uuid, body text, author_id uuid);
create table public.schedule_events (id serial primary key, title text);
create table public.messages (id serial primary key, body text);
alter table customers enable row level security; alter table jobs enable row level security;
alter table job_assignments enable row level security; alter table notes enable row level security;
alter table schedule_events enable row level security; alter table messages enable row level security;
create policy customers_read on customers for select to authenticated using (deleted_at is null);
create policy jobs_read on jobs for select to authenticated using (public.is_staff() and deleted_at is null);
create policy assignments_all on job_assignments for all to authenticated using (true) with check (true);
create policy notes_all on notes for all to authenticated using (true) with check (true);
create policy sched_all on schedule_events for all to authenticated using (true) with check (true);
create policy messages_all on messages for all to authenticated using (true) with check (true);
grant all on all tables in schema public to authenticated; grant usage on all sequences in schema public to authenticated;

insert into users values ('00000000-0000-0000-0000-00000000000a','admin'),('00000000-0000-0000-0000-00000000000b','technician');
insert into customers values ('00000000-0000-0000-0000-0000000000c1','Assigned Cust',null),('00000000-0000-0000-0000-0000000000c2','Other Cust',null);
insert into jobs values ('00000000-0000-0000-0000-0000000000d1','00000000-0000-0000-0000-0000000000c1',null),
                        ('00000000-0000-0000-0000-0000000000d2','00000000-0000-0000-0000-0000000000c2',null);
insert into job_assignments values ('00000000-0000-0000-0000-0000000000d1','00000000-0000-0000-0000-00000000000b');
insert into notes (entity_type, entity_id, body, author_id) values
  ('job','00000000-0000-0000-0000-0000000000d1','assigned job note','00000000-0000-0000-0000-00000000000a'),
  ('job','00000000-0000-0000-0000-0000000000d2','other job note: dump $80 margin','00000000-0000-0000-0000-00000000000a'),
  ('invoice','00000000-0000-0000-0000-0000000000d2','invoice note','00000000-0000-0000-0000-00000000000a');
insert into schedule_events (title) values ('x'); insert into messages (body) values ('y');
create policy legacy_open on notes for select to authenticated using (true);
create policy customers_write on customers for update to authenticated using (true) with check (true);
\ir ../migrations/0066_rls_open_tables_lockdown.sql
\set ON_ERROR_STOP 0
-- technician
begin; set local role authenticated; set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000b';
select 'tech notes visible' as t, count(*) = 1 as ok from notes;
select 'tech customers visible' as t, count(*) = 1 and min(name) = 'Assigned Cust' as ok from customers;
select 'tech assignments visible' as t, count(*) = 1 as ok from job_assignments;
select 'tech schedule/messages' as t, (select count(*) from schedule_events) + (select count(*) from messages) = 0 as ok;
insert into notes (entity_type, entity_id, body, author_id) values ('job','00000000-0000-0000-0000-0000000000d1','tech field note','00000000-0000-0000-0000-00000000000b');
select 'tech added note on own job' as t, count(*) = 2 as ok from notes;
savepoint a; insert into notes (entity_type, entity_id, body, author_id) values ('job','00000000-0000-0000-0000-0000000000d2','x','00000000-0000-0000-0000-00000000000b'); rollback to a;
savepoint b; insert into job_assignments values ('00000000-0000-0000-0000-0000000000d2','00000000-0000-0000-0000-00000000000b'); rollback to b;
with d as (delete from notes where body = 'assigned job note' returning 1) select 'tech cannot delete admin note' as t, count(*) = 0 as ok from d;
with d as (delete from notes where body = 'tech field note' returning 1) select 'tech can delete own note' as t, count(*) = 1 as ok from d;
rollback;
-- admin
begin; set local role authenticated; set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select 'admin sees all' as t, (select count(*) from notes) = 3 and (select count(*) from customers) = 2 and (select count(*) from job_assignments) = 1 and (select count(*) from messages) = 1 as ok;
insert into job_assignments values ('00000000-0000-0000-0000-0000000000d2','00000000-0000-0000-0000-00000000000b');
select 'admin can assign' as t, count(*) = 2 as ok from job_assignments;
rollback;
-- anon
begin; set local role anon;
select 'anon blocked' as t, count(*) = 0 as ok from notes;
rollback;
