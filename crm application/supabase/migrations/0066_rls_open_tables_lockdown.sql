-- 0066 Close the last "any login can do anything" tables (CRM audit 2026-11-30, fix #3).
--
-- 0001 gave notes, job_assignments, schedule_events and messages a FOR ALL using(true)
-- policy, and 0035 left customers readable by every login. A technician could read
-- every note (quote/invoice notes included), delete notes, add themselves to any job,
-- and read every customer's phone and address.
--
-- After this migration:
--   staff (admin, dispatcher): unchanged, full access.
--   technicians: notes only on jobs they're assigned to (read, add, edit/delete their own);
--                their own assignment rows only (read); customers only on their assigned jobs;
--                nothing on schedule_events / messages (both unused by the app).
-- The service role (connector, webhooks, cron) bypasses RLS and is unaffected.
-- Technician screens use the tech_job / tech_my_jobs RPCs (security definer), unaffected.

-- The live database has policies the repo doesn't (0014–0019 were never all committed), and
-- Postgres ORs permissive policies together, so one leftover `using (true)` would undo this.
-- Drop every existing policy on these five tables; the complete set is re-created below
-- (customers keeps staff insert/update/delete, so staff edits keep working).
do $$ declare r record; begin
  for r in select tablename, policyname from pg_policies
           where schemaname = 'public'
             and tablename in ('notes','job_assignments','schedule_events','messages','customers')
  loop
    execute format('drop policy %I on public.%I', r.policyname, r.tablename);
  end loop;
end $$;

-- Security definer so policies can check assignment without recursing through
-- job_assignments' own RLS.
create or replace function public.is_assigned_to_job(p_job_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.job_assignments a
                 where a.job_id = p_job_id and a.user_id = auth.uid())
$$;
revoke execute on function public.is_assigned_to_job(uuid) from public, anon;
grant execute on function public.is_assigned_to_job(uuid) to authenticated;

-- Same for customers: technicians can't read jobs directly (0035), so this must bypass jobs' RLS.
create or replace function public.is_assigned_to_customer(p_customer_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.jobs j
                 join public.job_assignments a on a.job_id = j.id
                 where j.customer_id = p_customer_id and j.deleted_at is null and a.user_id = auth.uid())
$$;
revoke execute on function public.is_assigned_to_customer(uuid) from public, anon;
grant execute on function public.is_assigned_to_customer(uuid) to authenticated;

-- ---------- notes ----------
drop policy if exists notes_all    on public.notes;
drop policy if exists notes_read   on public.notes;
drop policy if exists notes_insert on public.notes;
drop policy if exists notes_update on public.notes;
drop policy if exists notes_delete on public.notes;
create policy notes_read on public.notes for select to authenticated
  using (public.is_staff()
         or (entity_type = 'job' and public.is_assigned_to_job(entity_id)));
create policy notes_insert on public.notes for insert to authenticated
  with check (public.is_staff()
              or (entity_type = 'job' and author_id = auth.uid() and public.is_assigned_to_job(entity_id)));
create policy notes_update on public.notes for update to authenticated
  using (public.is_staff() or author_id = auth.uid())
  with check (public.is_staff()
              or (entity_type = 'job' and author_id = auth.uid() and public.is_assigned_to_job(entity_id)));
create policy notes_delete on public.notes for delete to authenticated
  using (public.is_staff() or author_id = auth.uid());

-- ---------- job_assignments: staff manage, technicians see their own ----------
drop policy if exists assignments_all   on public.job_assignments;
drop policy if exists assignments_read  on public.job_assignments;
drop policy if exists assignments_staff on public.job_assignments;
create policy assignments_read on public.job_assignments for select to authenticated
  using (public.is_staff() or user_id = auth.uid());
create policy assignments_staff on public.job_assignments for all to authenticated
  using (public.is_staff()) with check (public.is_staff());

-- ---------- customers: technicians only see customers on their assigned jobs ----------
drop policy if exists customers_read on public.customers;
create policy customers_read on public.customers for select to authenticated
  using (deleted_at is null and (public.is_staff() or public.is_assigned_to_customer(id)));
drop policy if exists customers_staff_insert on public.customers;
drop policy if exists customers_staff_update on public.customers;
drop policy if exists customers_staff_delete on public.customers;
create policy customers_staff_insert on public.customers for insert to authenticated
  with check (public.is_staff());
create policy customers_staff_update on public.customers for update to authenticated
  using (public.is_staff()) with check (public.is_staff());
create policy customers_staff_delete on public.customers for delete to authenticated
  using (public.is_staff());

-- ---------- unused tables: staff only ----------
drop policy if exists sched_all   on public.schedule_events;
drop policy if exists sched_staff on public.schedule_events;
create policy sched_staff on public.schedule_events for all to authenticated
  using (public.is_staff()) with check (public.is_staff());
drop policy if exists messages_all   on public.messages;
drop policy if exists messages_staff on public.messages;
create policy messages_staff on public.messages for all to authenticated
  using (public.is_staff()) with check (public.is_staff());

-- Check after running: every row below should show the new policy names, and no `true` quals.
-- select tablename, policyname, cmd, qual from pg_policies
--  where tablename in ('notes','job_assignments','customers','schedule_events','messages') order by 1, 2;
