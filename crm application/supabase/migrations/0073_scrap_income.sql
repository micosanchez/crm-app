-- 0073: scrap income (owner 2026-12-05: "build scrap as residual income in all reporting and job costing").
-- Scrap metal sold from jobs is extra income: it never touches quotes or invoices (the customer never sees it).
-- 1. scrap_sales table (per job, or not tied to a job), staff only.
-- 2. job_profitability gets scrap_income; profit = customer revenue + scrap - costs.
-- 3. Reports patched in place from the live definitions (repo and prod have drifted before, see 0063):
--    pnl_report (scrap_revenue line, in profit), unit_economics, service_line_profitability, weekly_scorecard, monthly_close.
--    owner_hourly, full_time_readiness and channel_roi pick scrap up through pnl_report / job_profitability.
-- 4. job_close_out: takes p.scrap {amount, material, weight_lbs, sold_to, sold_on, paid_with, notes}; fixes
--    "malformed array literal" (text[] || 'literal' resolved the literal as an array).

create table if not exists public.scrap_sales (
  id          uuid primary key default gen_random_uuid(),
  job_id      uuid references public.jobs(id) on delete set null,
  sold_on     date not null default public.detroit_today(),
  amount      numeric(10,2) not null check (amount >= 0),
  material    text,
  weight_lbs  numeric(10,2) check (weight_lbs is null or weight_lbs >= 0),
  sold_to     text,
  paid_with   text,
  notes       text,
  is_test     boolean not null default false,
  created_by  uuid default auth.uid(),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  deleted_at  timestamptz
);
create index if not exists idx_scrap_sales_job on public.scrap_sales (job_id) where deleted_at is null;
create index if not exists idx_scrap_sales_sold_on on public.scrap_sales (sold_on) where deleted_at is null;

create or replace function public.scrap_sales_touch() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;
drop trigger if exists scrap_sales_touch on public.scrap_sales;
create trigger scrap_sales_touch before update on public.scrap_sales for each row execute function public.scrap_sales_touch();

alter table public.scrap_sales enable row level security;
drop policy if exists scrap_sales_staff on public.scrap_sales;
create policy scrap_sales_staff on public.scrap_sales for all to authenticated using (public.is_staff()) with check (public.is_staff());
grant select, insert, update, delete on public.scrap_sales to authenticated;

-- Scrap income in a window (cash basis, Detroit dates)
create or replace function public.scrap_income(p_from date, p_to date) returns numeric language sql stable security definer set search_path = public as $$
  select coalesce(sum(amount), 0) from public.scrap_sales where deleted_at is null and not is_test and sold_on between p_from and p_to
$$;
grant execute on function public.scrap_income(date, date) to authenticated;

create or replace view public.job_scrap with (security_invoker = true) as
  select job_id, sum(amount) as scrap_income, sum(weight_lbs) as scrap_lbs, count(*) as scrap_sales, max(sold_on) as last_sold_on
  from public.scrap_sales where deleted_at is null and not is_test and job_id is not null group by job_id;

-- ============ job_profitability: + scrap_income (appended column; profit includes it) ============
create or replace view public.job_profitability with (security_invoker = true) as
select
  j.id as job_id, j.title, j.service, j.service_type, j.customer_id, j.status, j.job_kind, j.is_test, j.completed_on,
  coalesce(rev.revenue, 0)            as revenue,
  coalesce(rev.tips, 0)               as tips,
  coalesce(exp.direct, 0)             as direct_expenses,
  coalesce(lab.helper_cost, 0)        as helper_labor,
  coalesce(lab.helper_hours, 0)       as helper_hours,
  coalesce(lab.owner_hours, 0)        as owner_hours,
  coalesce(dc.allocated_dump_cost, 0) as allocated_dump_cost,
  coalesce(mi.miles, 0)               as miles,
  coalesce(mi.amount, 0)              as vehicle_cost,
  coalesce(exp.direct, 0) + coalesce(lab.helper_cost, 0) + coalesce(dc.allocated_dump_cost, 0) as costs,
  coalesce(rev.revenue, 0) + coalesce(sc.scrap_income, 0) - coalesce(exp.direct, 0) - coalesce(lab.helper_cost, 0) - coalesce(dc.allocated_dump_cost, 0) as profit,
  coalesce(rev.revenue, 0) + coalesce(sc.scrap_income, 0) - coalesce(exp.direct, 0) - coalesce(lab.helper_cost, 0) - coalesce(dc.allocated_dump_cost, 0) - coalesce(mi.amount, 0) as profit_after_vehicle,
  coalesce(sc.scrap_income, 0)        as scrap_income
from public.jobs j
left join lateral (
  select sum(total - coalesce(tip, 0)) as revenue, sum(coalesce(tip, 0)) as tips from public.invoices
  where job_id = j.id and status = 'paid' and voided_at is null and deleted_at is null and not is_test
) rev on true
left join lateral (
  select sum(amount) as direct from public.expenses
  where job_id = j.id and deleted_at is null and labor_entry_id is null
    and coalesce(expense_class, 'direct_job_cost') = 'direct_job_cost'
) exp on true
left join lateral (
  select sum(case when w.is_owner then 0 else coalesce(l.amount, l.hours * l.rate) end) as helper_cost,
         sum(case when w.is_owner then 0 else l.hours end) as helper_hours,
         sum(case when w.is_owner then l.hours else 0 end) as owner_hours
  from public.labor_entries l join public.workers w on w.id = l.worker_id
  where l.job_id = j.id and l.deleted_at is null
) lab on true
left join public.job_dump_cost dc on dc.job_id = j.id
left join lateral (select sum(miles) as miles, sum(amount) as amount from public.mileage_log where job_id = j.id) mi on true
left join public.job_scrap sc on sc.job_id = j.id
where j.deleted_at is null;

-- ============ reports: patched in place ============
do $$
declare d text; n int; i int;
  patch constant text[][] := array[
    -- function, find, replace
    -- pnl_report: scrap_revenue line, counted in every profit/margin figure
    ['public.pnl_report(date,date,text)', 'job_revenue + rental_revenue', 'job_revenue + rental_revenue + scrap_revenue'],
    ['public.pnl_report(date,date,text)', 'public.rental_revenue(p.pstart, p.pend) as rental_revenue', 'public.rental_revenue(p.pstart, p.pend) as rental_revenue, public.scrap_income(p.pstart, p.pend) as scrap_revenue'],
    ['public.pnl_report(date,date,text)', '''rental_revenue'', public.r2(rental_revenue),', '''rental_revenue'', public.r2(rental_revenue), ''scrap_revenue'', public.r2(scrap_revenue),'],
    ['public.pnl_report(date,date,text)', '''rental_revenue'', public.r2(sum(rental_revenue)),', '''rental_revenue'', public.r2(sum(rental_revenue)), ''scrap_revenue'', public.r2(sum(scrap_revenue)),'],
    -- unit_economics: scrap per job; gross profit already includes it via job_profitability
    ['public.unit_economics(date,date)', 'sum(profit) as gross_profit,', 'sum(profit) as gross_profit, sum(scrap_income) as scrap,'],
    ['public.unit_economics(date,date)', '''gross_profit'', public.r2(gross_profit / nullif(n,0)),', '''scrap_income'', public.r2(scrap / nullif(n,0)), ''gross_profit'', public.r2(gross_profit / nullif(n,0)),'],
    ['public.unit_economics(date,date)', '''gross_margin_pct'', public.pct(gross_profit, revenue),', '''scrap_income'', public.r2(scrap), ''gross_margin_pct'', public.pct(gross_profit, revenue + scrap),'],
    -- service lines: scrap column, margin over customer revenue + scrap
    ['public.service_line_profitability(date,date)', '''revenue'', public.r2(sum(p.revenue)),', '''revenue'', public.r2(sum(p.revenue)), ''scrap_income'', public.r2(sum(p.scrap_income)),'],
    ['public.service_line_profitability(date,date)', 'public.pct(sum(p.profit), sum(p.revenue))', 'public.pct(sum(p.profit), sum(p.revenue + p.scrap_income))'],
    -- weekly scorecard + monthly close
    ['public.weekly_scorecard(date)', '''ad_spend'',', '''scrap_income'', public.r2(public.scrap_income(v_start, v_end)), ''ad_spend'','],
    ['public.monthly_close(date,boolean)', '->''net_total'');', '->''net_total'', ''scrap_income'', public.scrap_income(v_start, v_end));'],
    -- job_close_out: array fix + scrap
    ['public.job_close_out(uuid,jsonb)', 'missing := missing || ''', 'missing := missing || text '''],
    ['public.job_close_out(uuid,jsonb)', '  select * into j from public.jobs where id = p_job_id;',
       '  if p ? ''scrap'' and coalesce((p->''scrap''->>''amount'')::numeric, 0) > 0 and not exists (select 1 from public.scrap_sales s where s.job_id = p_job_id and s.deleted_at is null' || chr(10) ||
       '      and s.amount = (p->''scrap''->>''amount'')::numeric and s.sold_on = coalesce((p->''scrap''->>''sold_on'')::date, j.completed_on, public.detroit_today())) then   -- 0073 scrap' || chr(10) ||
       '    insert into public.scrap_sales (job_id, sold_on, amount, material, weight_lbs, sold_to, paid_with, notes)' || chr(10) ||
       '    values (p_job_id, coalesce((p->''scrap''->>''sold_on'')::date, j.completed_on, public.detroit_today()), (p->''scrap''->>''amount'')::numeric, p->''scrap''->>''material'',' || chr(10) ||
       '      (p->''scrap''->>''weight_lbs'')::numeric, p->''scrap''->>''sold_to'', p->''scrap''->>''paid_with'', p->''scrap''->>''notes'');' || chr(10) ||
       '  end if;' || chr(10) ||
       '  select * into j from public.jobs where id = p_job_id;'],
    ['public.job_close_out(uuid,jsonb)', '''dump'', v_alloc,', '''dump'', v_alloc, ''scrap_income'', (select coalesce(sum(amount), 0) from public.scrap_sales where job_id = p_job_id and deleted_at is null),']];
begin
  for i in 1 .. array_length(patch, 1) loop
    d := pg_get_functiondef(patch[i][1]::regprocedure);
    if position(patch[i][3] in d) > 0 then continue; end if;   -- already patched (re-run)
    n := (length(d) - length(replace(d, patch[i][2], ''))) / length(patch[i][2]);
    if n = 0 then raise exception '0073: patch point not found in %: %', patch[i][1], patch[i][2]; end if;
    execute replace(d, patch[i][2], patch[i][3]);   -- create or replace keeps the existing grants
    raise notice '0073: % (% place(s))', patch[i][1], n;
  end loop;
end $$;

-- check: table, view column, reports still run and carry scrap
select 'table ' || (to_regclass('public.scrap_sales') is not null)
  || ' || view ' || exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'job_profitability' and column_name = 'scrap_income')
  || ' || pnl ' || (public.pnl_report(null, null, 'all')->'totals' ? 'scrap_revenue')
  || ' || unit ' || (public.unit_economics(null, null) ? 'scrap_income')
  || ' || service ' || (public.service_line_profitability('2026-01-01', null) is not null)
  || ' || scorecard ' || (public.weekly_scorecard(null) ? 'scrap_income')
  || ' || owner ' || (public.owner_hourly(null, null) is not null)
  || ' || ft ' || (public.full_time_readiness() is not null) as result;
