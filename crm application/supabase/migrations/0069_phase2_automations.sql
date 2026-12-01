-- 0069 Phase 2: stage automations, day-before job reminders, customer slot booking.
-- Additive only. Every rule ships disabled; nothing texts anyone until a rule is switched on
-- and the matching server flag (FF_AUTOMATIONS / FF_JOB_REMINDERS) is set.

-- ---------- Day-before reminders ----------
alter table public.jobs add column if not exists reminder_sent_at timestamptz;

-- ---------- Booking hours (Detroit time; 0 = Sunday). Mico works days, so weekdays are evenings. ----------
insert into public.app_settings (key, value, note) values
  ('booking_slots',
   '{"days_ahead":14,"min_notice_hours":24,"max_jobs_per_slot":1,"week":{"1":[{"start":"17:45","end":"20:00"}],"2":[{"start":"17:45","end":"20:00"}],"3":[{"start":"17:45","end":"20:00"}],"4":[{"start":"17:45","end":"20:00"}],"5":[{"start":"17:45","end":"20:00"}],"6":[{"start":"08:00","end":"12:00"},{"start":"12:30","end":"16:30"}],"0":[]}}',
   'Times customers can book after accepting a quote. week: day number (0 = Sunday) -> list of {start,end}, Detroit time.')
on conflict (key) do nothing;

-- ---------- Rules ----------
create table if not exists public.automation_rules (
  id              uuid primary key default gen_random_uuid(),
  name            text not null,
  enabled         boolean not null default false,
  entity          text not null check (entity in ('lead','estimate','job')),
  to_status       text not null,
  delay_hours     integer not null default 0 check (delay_hours between 0 and 720),
  action          text not null check (action in ('text_customer','notify_owner')),
  template        text not null,
  stop_if_replied boolean not null default true,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create table if not exists public.automation_runs (
  id         uuid primary key default gen_random_uuid(),
  rule_id    uuid not null references public.automation_rules(id) on delete cascade,
  entity     text not null,
  entity_id  uuid not null,
  due_at     timestamptz not null,
  status     text not null default 'pending' check (status in ('pending','done','skipped','failed')),
  detail     text,
  created_at timestamptz not null default now(),
  done_at    timestamptz
);
create index if not exists automation_runs_due_idx on public.automation_runs (status, due_at);
-- One pending run per rule per record: moving a card back and forth doesn't stack texts.
create unique index if not exists automation_runs_pending_uq on public.automation_runs (rule_id, entity_id) where status = 'pending';

alter table public.automation_rules enable row level security;
alter table public.automation_runs  enable row level security;
drop policy if exists automation_rules_staff on public.automation_rules;
create policy automation_rules_staff on public.automation_rules for all to authenticated
  using (public.is_staff()) with check (public.is_staff());
drop policy if exists automation_runs_staff on public.automation_runs;
create policy automation_runs_staff on public.automation_runs for all to authenticated
  using (public.is_staff()) with check (public.is_staff());
revoke all on public.automation_rules, public.automation_runs from anon;

-- ---------- Queue a run when a lead, quote or job enters a stage ----------
create or replace function public.automation_enqueue() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_entity text := tg_argv[0];
begin
  if tg_op = 'UPDATE' and new.status is not distinct from old.status then return new; end if;
  if coalesce((to_jsonb(new)->>'is_test')::boolean, false) then return new; end if;
  begin
    insert into public.automation_runs (rule_id, entity, entity_id, due_at)
    select r.id, v_entity, new.id, now() + make_interval(hours => r.delay_hours)
    from public.automation_rules r
    where r.enabled and r.entity = v_entity and r.to_status = new.status::text
    on conflict do nothing;
  exception when others then
    null; -- an automation must never block saving a lead, quote or job
  end;
  return new;
end $$;

drop trigger if exists leads_automation_enqueue on public.leads;
create trigger leads_automation_enqueue after insert or update of status on public.leads
  for each row execute function public.automation_enqueue('lead');
drop trigger if exists estimates_automation_enqueue on public.estimates;
create trigger estimates_automation_enqueue after insert or update of status on public.estimates
  for each row execute function public.automation_enqueue('estimate');
drop trigger if exists jobs_automation_enqueue on public.jobs;
create trigger jobs_automation_enqueue after insert or update of status on public.jobs
  for each row execute function public.automation_enqueue('job');

-- ---------- Starter rules, all OFF. Customer texts never carry a price. ----------
insert into public.automation_rules (name, entity, to_status, delay_hours, action, template, stop_if_replied)
select * from (values
  ('Booking link when a quote is accepted', 'estimate', 'accepted', 0, 'text_customer',
   'Thanks for choosing {business}! Pick a day that works for you here: {booking_link}', false),
  ('Confirmation when a job is scheduled', 'job', 'scheduled', 0, 'text_customer',
   'Hi {first_name}, you''re booked with {business} for {when}. We''ll text a reminder the day before. Reply here with any questions.', false),
  ('Check in on a lead that went quiet (3 days)', 'lead', 'contacted', 72, 'text_customer',
   'Hi {first_name}, just checking in from {business}. Still need help getting rid of some junk? Reply here or send a few photos and we''ll get you an estimate.', true),
  ('Tell me when a quote is declined', 'estimate', 'declined', 0, 'notify_owner',
   'Quote #{quote_number} for {name} was declined. Worth a call?', false)
) v(name, entity, to_status, delay_hours, action, template, stop_if_replied)
where not exists (select 1 from public.automation_rules);
