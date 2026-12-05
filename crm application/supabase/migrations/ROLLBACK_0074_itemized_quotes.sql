-- Reverse 0074. Run only if itemized quotes must be backed out.
-- Itemized quotes/invoices keep their lines in estimate_items / invoice_items and their
-- final totals; their discount rows are dropped. Before rolling back, flatten any
-- unsigned itemized quote you want to keep sending (select public.flatten_estimate(id, total)),
-- because after rollback the signing page shows itemized quotes' lines without discounts.
begin;

-- reports: take the discounts lines back out
do $$
declare d text; i int;
  patch constant text[][] := array[
    ['public.pnl_report(date,date,text)', 'sum(coalesce(i.tip,0)) as tips, count(*) as paid_invoices, sum(coalesce(i.discount_total,0)) as discounts_given', 'sum(coalesce(i.tip,0)) as tips, count(*) as paid_invoices'],
    ['public.pnl_report(date,date,text)', 'coalesce(r.paid_invoices,0) as paid_invoices, coalesce(r.discounts_given,0) as discounts_given,', 'coalesce(r.paid_invoices,0) as paid_invoices,'],
    ['public.pnl_report(date,date,text)', '''paid_invoices'', paid_invoices, ''discounts_given'', public.r2(discounts_given),', '''paid_invoices'', paid_invoices,'],
    ['public.pnl_report(date,date,text)', '''tips'', public.r2(sum(tips)), ''discounts_given'', public.r2(sum(discounts_given)),', '''tips'', public.r2(sum(tips)),'],
    ['public.quote_win_rate(date,date,text)', ', ''discounts_offered'', public.r2(coalesce(sum(discount_total), 0)), ''discounts_on_won'', public.r2(coalesce(sum(discount_total) filter (where status=''accepted''), 0))) from q)', ') from q)']];
begin
  for i in 1 .. array_length(patch, 1) loop
    d := pg_get_functiondef(patch[i][1]::regprocedure);
    if position(patch[i][2] in d) = 0 then continue; end if;
    execute replace(d, patch[i][2], patch[i][3]);
  end loop;
end $$;

drop function if exists public.discount_report(date, date);

-- 0042 auto-invoice (single line)
create or replace function public.job_completed_auto_invoice() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_inv uuid; v_price numeric; v_due int;
begin
  if new.status = 'completed' and old.status is distinct from new.status and new.job_kind = 'customer' and not new.is_test
     and not exists (select 1 from public.invoices where job_id = new.id and deleted_at is null and voided_at is null) then
    v_price := coalesce(new.final_price, new.estimated_value);
    select coalesce(default_invoice_due_days, 14) into v_due from public.business_settings where id;
    insert into public.invoices (job_id, customer_id, status, tax_rate, due_at, created_by, date_precision, is_test)
    values (new.id, new.customer_id, 'draft', 0, now() + make_interval(days => coalesce(v_due, 14)), new.created_by, new.date_precision, new.is_test)
    returning id into v_inv;
    if v_price is not null and v_price > 0 then
      insert into public.invoice_items (invoice_id, kind, description, quantity, unit_price)
      values (v_inv, 'labor', new.title, 1, v_price);
    end if;
  end if;
  return new;
end $$;

-- 0005 invoice totals
create or replace function public.recompute_invoice_total() returns trigger as $$
declare v_invoice uuid; v_sub numeric;
begin
  v_invoice := coalesce(new.invoice_id, old.invoice_id);
  select coalesce(sum(amount),0) into v_sub from public.invoice_items where invoice_id = v_invoice;
  update public.invoices
    set subtotal = v_sub, total = round(v_sub * (1 + tax_rate), 2) + tip
    where id = v_invoice;
  return coalesce(new, old);
end;
$$ language plpgsql security definer;

create or replace function public.sync_invoice_total() returns trigger as $$
begin
  new.total := round(new.subtotal * (1 + new.tax_rate), 2) + new.tip;
  return new;
end;
$$ language plpgsql;

-- 0002 estimate totals
create or replace function public.recompute_estimate_total() returns trigger as $$
declare v_estimate uuid; v_sub numeric;
begin
  v_estimate := coalesce(new.estimate_id, old.estimate_id);
  select coalesce(sum(amount),0) into v_sub from public.estimate_items where estimate_id = v_estimate;
  update public.estimates
    set subtotal = v_sub, total = round(v_sub * (1 + tax_rate), 2)
    where id = v_estimate;
  return coalesce(new, old);
end;
$$ language plpgsql security definer;

-- 0039 token + snapshot functions
create or replace function public.estimate_by_token(p_token uuid)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare result jsonb;
begin
  update public.estimates set viewed_at = coalesce(viewed_at, now()), view_count = view_count + 1
    where public_token = p_token;
  select jsonb_build_object(
    'kind','estimate','number', e.estimate_number,'status', e.status,
    'total', e.total,'created_at', e.created_at,'valid_until', e.valid_until,
    'signed_name', e.signed_name,'signed_at', e.signed_at,'signature_data', e.signature_data,
    'customer_name', c.name,
    'customer_address', public.full_customer_address(c.address, c.city, c.state, c.postal_code),
    'payment_instructions', coalesce(e.payment_terms, e.payment_instructions, bs.default_payment_terms),
    'comments', coalesce(e.additional_terms, e.comments, bs.default_additional_terms),
    'view_count', e.view_count,
    'biz', (select jsonb_build_object(
        'name', business_name,'tagline', tagline,'phone', phone,'email', email,
        'website', website,'area', service_area,'licensed_insured', licensed_insured,'ein', ein)
      from public.business_settings where id),
    'items', case
      when e.line_item is not null and not exists (select 1 from public.estimate_items i2 where i2.estimate_id = e.id and i2.sort_order > 0) then
        jsonb_build_array(jsonb_build_object(
          'description', e.line_item, 'details', e.description,
          'quantity', 1, 'unit_price', e.total, 'amount', e.total))
      else coalesce((select jsonb_agg(jsonb_build_object(
          'description', case when position(' || ' in i.description) > 0
                              then btrim(split_part(i.description, ' || ', 1)) else i.description end,
          'details', case when position(' || ' in i.description) > 0
                          then coalesce(i.details, btrim(substr(i.description, position(' || ' in i.description) + 4)))
                          else i.details end,
          'quantity', i.quantity,'unit_price', i.unit_price,'amount', i.amount) order by i.sort_order)
        from public.estimate_items i where i.estimate_id = e.id), '[]'::jsonb)
    end
  ) into result
  from public.estimates e
  left join public.customers c on c.id = e.customer_id
  left join public.business_settings bs on bs.id
  where e.public_token = p_token and e.deleted_at is null;
  return result;
end;
$fn$;

create or replace function public.snapshot_estimate(p_id uuid) returns void
language plpgsql security definer set search_path = public as $fn$
begin
  insert into public.document_snapshots
    (kind, source_id, doc_number, customer_name, customer_address, total, signed_name, signed_at, signature_data, payload)
  select 'estimate', e.id, e.estimate_number, c.name,
    public.full_customer_address(c.address, c.city, c.state, c.postal_code),
    e.total, e.signed_name, e.signed_at, e.signature_data,
    jsonb_build_object(
      'created_at', e.created_at, 'valid_until', e.valid_until,
      'payment_instructions', coalesce(e.payment_terms, e.payment_instructions),
      'comments', coalesce(e.additional_terms, e.comments),
      'items', case
        when e.line_item is not null then
          jsonb_build_array(jsonb_build_object(
            'description', e.line_item, 'details', e.description,
            'quantity', 1, 'unit_price', e.total, 'amount', e.total))
        else coalesce((select jsonb_agg(jsonb_build_object(
            'description', i.description, 'details', i.details, 'quantity', i.quantity,
            'unit_price', i.unit_price, 'amount', i.amount))
          from public.estimate_items i where i.estimate_id = e.id), '[]'::jsonb)
      end)
  from public.estimates e
  left join public.customers c on c.id = e.customer_id
  where e.id = p_id and e.signed_at is not null
    and not exists (select 1 from public.document_snapshots s where s.kind = 'estimate' and s.source_id = e.id);
end;
$fn$;

create or replace function public.invoice_by_token(p_token uuid)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare result jsonb;
begin
  update public.invoices set viewed_at = coalesce(viewed_at, now()), view_count = view_count + 1
    where public_token = p_token;
  select jsonb_build_object(
    'kind','invoice','number', v.invoice_number,'status', v.status,
    'total', v.total,'tip', v.tip,'amount_paid', v.amount_paid,
    'created_at', v.created_at,'due_at', v.due_at,
    'signed_name', v.signed_name,'signed_at', v.signed_at,'signature_data', v.signature_data,
    'customer_name', c.name,
    'customer_address', public.full_customer_address(c.address, c.city, c.state, c.postal_code),
    'payment_instructions', v.payment_instructions,'comments', v.comments,
    'view_count', v.view_count,
    'biz', (select jsonb_build_object(
        'name', business_name,'tagline', tagline,'phone', phone,'email', email,
        'website', website,'area', service_area,'licensed_insured', licensed_insured,'ein', ein)
      from public.business_settings where id),
    'items', coalesce((select jsonb_agg(jsonb_build_object(
        'description', i.description,'details', i.details,'quantity', i.quantity,
        'unit_price', i.unit_price,'amount', i.amount))
      from public.invoice_items i where i.invoice_id = v.id), '[]'::jsonb)
  ) into result
  from public.invoices v left join public.customers c on c.id = v.customer_id
  where v.public_token = p_token and v.deleted_at is null;
  return result;
end;
$fn$;

drop trigger if exists estimates_a_itemized_totals on public.estimates;
drop trigger if exists estimate_discounts_total on public.estimate_discounts;
drop trigger if exists invoice_discounts_total on public.invoice_discounts;
drop function if exists public.estimates_itemized_totals();
drop function if exists public.save_estimate_lines(uuid, jsonb, jsonb);
drop function if exists public.copy_estimate_lines(uuid, uuid);
drop function if exists public.flatten_estimate(uuid, numeric);
drop function if exists public.estimate_lines(uuid);
drop function if exists public.estimate_items_json(uuid);
drop function if exists public.seed_invoice_from_quote(uuid);
drop function if exists public._seed_invoice_from_quote(uuid);
drop function if exists public.recompute_estimate(uuid);
drop function if exists public.recompute_invoice(uuid);
drop function if exists public.store_discount_amounts(text, uuid, jsonb);
drop function if exists public.estimate_doc_totals(uuid);
drop function if exists public.invoice_doc_totals(uuid);
drop function if exists public.doc_totals(jsonb, jsonb, boolean);
drop table if exists public.estimate_discounts;
drop table if exists public.invoice_discounts;

alter table public.invoices drop column if exists source_estimate_id, drop column if exists discount_total, drop column if exists itemized;
alter table public.estimates drop column if exists discount_total, drop column if exists itemized;
-- sort_order stays on estimate_items / invoice_items (harmless default 0) so itemized
-- quotes keep their line order on the signing page after a rollback.

commit;
