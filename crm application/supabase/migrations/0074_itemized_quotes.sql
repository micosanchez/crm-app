-- 0074 Itemized quotes and invoices: multiple line items + discounts (fixed or percent,
-- whole-document or one line), totals computed on the server only.
--
-- Additive and backward compatible:
--   * Every existing quote keeps itemized = false and renders exactly as before
--     (composer quotes: line_item/description/total as one line; legacy quotes:
--     estimate_items, including the "Title || Paragraph" format).
--   * Existing invoices have no discounts, so their totals formula is unchanged.
--   * Signing links keep working: estimate_by_token / invoice_by_token only ADD keys.
-- Reverse with ROLLBACK_0074_itemized_quotes.sql.
begin;

-- =====================================================================
-- 1. Columns and tables
-- =====================================================================
alter table public.estimates
  add column if not exists itemized boolean not null default false,
  add column if not exists discount_total numeric(10,2) not null default 0;

alter table public.invoices
  add column if not exists itemized boolean not null default false,
  add column if not exists discount_total numeric(10,2) not null default 0,
  add column if not exists source_estimate_id uuid references public.estimates(id) on delete set null;

alter table public.estimate_items add column if not exists sort_order integer not null default 0;
alter table public.invoice_items  add column if not exists sort_order integer not null default 0;

create table if not exists public.estimate_discounts (
  id uuid primary key default gen_random_uuid(),
  estimate_id uuid not null references public.estimates(id) on delete cascade,
  item_id uuid references public.estimate_items(id) on delete cascade,   -- null = whole quote
  label text not null check (length(btrim(label)) > 0),                  -- customer-facing
  kind text not null check (kind in ('fixed','percent')),
  value numeric(12,4) not null check (value > 0 and (kind <> 'percent' or value <= 100)),
  amount numeric(10,2) not null default 0,                               -- dollars, server-computed
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists estimate_discounts_est_idx on public.estimate_discounts(estimate_id);

create table if not exists public.invoice_discounts (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references public.invoices(id) on delete cascade,
  item_id uuid references public.invoice_items(id) on delete cascade,
  label text not null check (length(btrim(label)) > 0),
  kind text not null check (kind in ('fixed','percent')),
  value numeric(12,4) not null check (value > 0 and (kind <> 'percent' or value <= 100)),
  amount numeric(10,2) not null default 0,
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists invoice_discounts_inv_idx on public.invoice_discounts(invoice_id);

alter table public.estimate_discounts enable row level security;
alter table public.invoice_discounts enable row level security;
drop policy if exists estimate_discounts_staff on public.estimate_discounts;
create policy estimate_discounts_staff on public.estimate_discounts for all to authenticated
  using (public.is_staff()) with check (public.is_staff());
drop policy if exists invoice_discounts_staff on public.invoice_discounts;
create policy invoice_discounts_staff on public.invoice_discounts for all to authenticated
  using (public.is_staff()) with check (public.is_staff());

-- =====================================================================
-- 2. The totals math (pure). Mirrored in src/lib/docTotals.ts for the live preview;
--    the database result is the one that is stored.
--   lines:      amount = round(quantity * unit_price, 2)
--   line disc:  fixed = value; percent = round(line amount * value / 100, 2)
--   whole disc: fixed = value; percent = round((subtotal - line discounts) * value / 100, 2)
--   total = subtotal - discount_total. Never below $0:
--     p_strict = true  -> a discount that would push a line or the total below $0 is rejected
--     p_strict = false -> it is capped (used by row-by-row edit triggers mid-edit)
-- items:     [{key, quantity, unit_price}]
-- discounts: [{kind, value, item_key|null}]  (applied in array order)
-- =====================================================================
create or replace function public.doc_totals(p_items jsonb, p_discounts jsonb, p_strict boolean default true)
returns jsonb language plpgsql immutable set search_path = public as $fn$
declare
  it jsonb; d jsonb;
  v_lines jsonb := '{}'::jsonb;     -- key -> {amount, left}
  v_out_lines jsonb := '[]'::jsonb;
  v_out_disc jsonb := '[]'::jsonb;
  v_sub numeric := 0; v_line_disc numeric := 0; v_whole_disc numeric := 0;
  v_amt numeric; v_q numeric; v_u numeric; v_val numeric; v_key text; v_left numeric;
  v_base numeric; v_remaining numeric; v_capped boolean := false; n int := 0;
begin
  for it in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) loop
    n := n + 1;
    v_q := coalesce((it->>'quantity')::numeric, 1);
    v_u := coalesce((it->>'unit_price')::numeric, 0);
    if p_strict and v_q <= 0 then raise exception 'Line %: quantity must be more than 0', n using errcode = 'check_violation'; end if;
    if p_strict and v_u < 0 then raise exception 'Line %: unit price can''t be negative. Use a discount instead.', n using errcode = 'check_violation'; end if;
    v_amt := round(v_q * v_u, 2);
    v_key := coalesce(it->>'key', n::text);
    v_lines := v_lines || jsonb_build_object(v_key, jsonb_build_object('amount', v_amt, 'left', v_amt));
    v_out_lines := v_out_lines || jsonb_build_object('key', v_key, 'amount', v_amt, 'discount', 0);
    v_sub := v_sub + v_amt;
  end loop;

  -- pass 1: line-level discounts
  n := 0;
  for d in select * from jsonb_array_elements(coalesce(p_discounts, '[]'::jsonb)) loop
    n := n + 1;
    if d->>'kind' not in ('fixed','percent') then raise exception 'Discount %: kind must be fixed or percent', n using errcode = 'check_violation'; end if;
    v_val := (d->>'value')::numeric;
    if v_val is null or v_val <= 0 then raise exception 'Discount %: value must be more than 0', n using errcode = 'check_violation'; end if;
    if d->>'kind' = 'percent' and v_val > 100 then raise exception 'Discount %: percent can''t be more than 100', n using errcode = 'check_violation'; end if;
    v_key := nullif(d->>'item_key', '');
    if v_key is null then
      v_out_disc := v_out_disc || jsonb_build_object('n', n, 'amount', null);
      continue;
    end if;
    if not v_lines ? v_key then raise exception 'Discount %: the line it applies to doesn''t exist', n using errcode = 'check_violation'; end if;
    v_left := (v_lines->v_key->>'left')::numeric;
    v_amt := case when d->>'kind' = 'fixed' then round(v_val, 2)
                  else round((v_lines->v_key->>'amount')::numeric * v_val / 100, 2) end;
    if v_amt > v_left then
      if p_strict then raise exception 'Discount % ($%) is more than what is left on its line ($%)', n, v_amt, v_left using errcode = 'check_violation'; end if;
      v_amt := v_left; v_capped := true;
    end if;
    v_lines := jsonb_set(v_lines, array[v_key, 'left'], to_jsonb(v_left - v_amt));
    v_line_disc := v_line_disc + v_amt;
    v_out_disc := v_out_disc || jsonb_build_object('n', n, 'amount', v_amt);
  end loop;

  -- pass 2: whole-document discounts, on what's left after line discounts
  v_base := v_sub - v_line_disc;
  v_remaining := v_base;
  for n in 1 .. jsonb_array_length(v_out_disc) loop
    if v_out_disc->(n-1)->>'amount' is not null then continue; end if;
    d := p_discounts->(n-1);
    v_val := (d->>'value')::numeric;
    v_amt := case when d->>'kind' = 'fixed' then round(v_val, 2) else round(v_base * v_val / 100, 2) end;
    if v_amt > v_remaining then
      if p_strict then raise exception 'Discount % ($%) would take the total below $0 (only $% left)', n, v_amt, v_remaining using errcode = 'check_violation'; end if;
      v_amt := greatest(v_remaining, 0); v_capped := true;
    end if;
    v_remaining := v_remaining - v_amt;
    v_whole_disc := v_whole_disc + v_amt;
    v_out_disc := jsonb_set(v_out_disc, array[(n-1)::text, 'amount'], to_jsonb(v_amt));
  end loop;

  -- per-line discount totals for display
  for n in 1 .. jsonb_array_length(v_out_lines) loop
    v_key := v_out_lines->(n-1)->>'key';
    v_out_lines := jsonb_set(v_out_lines, array[(n-1)::text, 'discount'],
      to_jsonb((v_lines->v_key->>'amount')::numeric - (v_lines->v_key->>'left')::numeric));
  end loop;

  return jsonb_build_object(
    'subtotal', v_sub,
    'line_discount_total', v_line_disc,
    'discount_total', v_line_disc + v_whole_disc,
    'total', greatest(v_sub - v_line_disc - v_whole_disc, 0),
    'capped', v_capped,
    'lines', v_out_lines,
    'discounts', (select coalesce(jsonb_agg((x->>'amount')::numeric order by (x->>'n')::int), '[]'::jsonb) from jsonb_array_elements(v_out_disc) x));
end;
$fn$;

-- Totals for one stored estimate / invoice (reads its rows; non-strict).
create or replace function public.estimate_doc_totals(p_id uuid)
returns jsonb language sql stable security definer set search_path = public as $fn$
  select public.doc_totals(
    coalesce((select jsonb_agg(jsonb_build_object('key', i.id, 'quantity', i.quantity, 'unit_price', i.unit_price) order by i.sort_order, i.id)
              from public.estimate_items i where i.estimate_id = p_id), '[]'::jsonb),
    coalesce((select jsonb_agg(jsonb_build_object('kind', d.kind, 'value', d.value, 'item_key', d.item_id) order by d.sort_order, d.created_at, d.id)
              from public.estimate_discounts d where d.estimate_id = p_id), '[]'::jsonb),
    false);
$fn$;

create or replace function public.invoice_doc_totals(p_id uuid)
returns jsonb language sql stable security definer set search_path = public as $fn$
  select public.doc_totals(
    coalesce((select jsonb_agg(jsonb_build_object('key', i.id, 'quantity', i.quantity, 'unit_price', i.unit_price) order by i.sort_order, i.ctid)
              from public.invoice_items i where i.invoice_id = p_id), '[]'::jsonb),
    coalesce((select jsonb_agg(jsonb_build_object('kind', d.kind, 'value', d.value, 'item_key', d.item_id) order by d.sort_order, d.created_at, d.id)
              from public.invoice_discounts d where d.invoice_id = p_id), '[]'::jsonb),
    false);
$fn$;

-- Write each discount's dollar amount back onto its row.
create or replace function public.store_discount_amounts(p_kind text, p_id uuid, p_totals jsonb)
returns void language plpgsql security definer set search_path = public as $fn$
begin
  if p_kind = 'estimate' then
    update public.estimate_discounts d set amount = (p_totals->'discounts'->>(x.rn - 1)::int)::numeric
    from (select id, row_number() over (order by sort_order, created_at, id) rn from public.estimate_discounts where estimate_id = p_id) x
    where d.id = x.id and d.amount is distinct from (p_totals->'discounts'->>(x.rn - 1)::int)::numeric;
  else
    update public.invoice_discounts d set amount = (p_totals->'discounts'->>(x.rn - 1)::int)::numeric
    from (select id, row_number() over (order by sort_order, created_at, id) rn from public.invoice_discounts where invoice_id = p_id) x
    where d.id = x.id and d.amount is distinct from (p_totals->'discounts'->>(x.rn - 1)::int)::numeric;
  end if;
end;
$fn$;

-- =====================================================================
-- 3. Estimates: totals are always the server's for itemized quotes
-- =====================================================================
-- Fires first among the BEFORE triggers ("a_" sorts ahead of estimates_block_zero),
-- so the zero-total guard sees the real total, never one the client sent.
create or replace function public.estimates_itemized_totals() returns trigger
language plpgsql security definer set search_path = public as $fn$
declare t jsonb;
begin
  if new.itemized then
    t := public.estimate_doc_totals(new.id);
    new.subtotal := (t->>'subtotal')::numeric;
    new.discount_total := (t->>'discount_total')::numeric;
    new.total := round(((t->>'total')::numeric) * (1 + coalesce(new.tax_rate, 0)), 2);
  elsif tg_op = 'UPDATE' and old.itemized and not new.itemized then
    new.discount_total := 0;   -- turned back into a one-line quote
  end if;
  return new;
end;
$fn$;
drop trigger if exists estimates_a_itemized_totals on public.estimates;
create trigger estimates_a_itemized_totals before insert or update on public.estimates
  for each row execute function public.estimates_itemized_totals();

create or replace function public.recompute_estimate(p_id uuid) returns void
language plpgsql security definer set search_path = public as $fn$
declare v_itemized boolean; v_tax numeric; v_sub numeric; t jsonb;
begin
  select itemized, tax_rate into v_itemized, v_tax from public.estimates where id = p_id;
  if not found then return; end if;
  if v_itemized then
    t := public.estimate_doc_totals(p_id);
    perform public.store_discount_amounts('estimate', p_id, t);
    update public.estimates set subtotal = (t->>'subtotal')::numeric   -- the BEFORE trigger sets all three
      where id = p_id;
  else
    -- legacy behaviour (0002), unchanged
    select coalesce(sum(amount), 0) into v_sub from public.estimate_items where estimate_id = p_id;
    update public.estimates set subtotal = v_sub, total = round(v_sub * (1 + tax_rate), 2) where id = p_id;
  end if;
end;
$fn$;

create or replace function public.recompute_estimate_total() returns trigger as $fn$
begin
  if current_setting('sjhc.lines_saving', true) = '1' then return coalesce(new, old); end if;
  perform public.recompute_estimate(coalesce(new.estimate_id, old.estimate_id));
  return coalesce(new, old);
end;
$fn$ language plpgsql security definer set search_path = public;

drop trigger if exists estimate_discounts_total on public.estimate_discounts;
create trigger estimate_discounts_total after insert or delete or update of kind, value, item_id, sort_order on public.estimate_discounts
  for each row execute function public.recompute_estimate_total();

-- =====================================================================
-- 4. save_estimate_lines: the one write path for an itemized quote.
--   p_items:     [{title, description?, quantity, unit_price}]   (array order = display order)
--   p_discounts: [{label, kind: fixed|percent, value, line?: 1-based line number | null}]
-- Strict: bad input or a discount past $0 is rejected and nothing changes.
-- =====================================================================
create or replace function public.save_estimate_lines(p_estimate_id uuid, p_items jsonb, p_discounts jsonb default '[]'::jsonb)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare
  e public.estimates%rowtype; it jsonb; d jsonb; i int; v_ids uuid[] := '{}'; v_id uuid; v_line int;
  v_items jsonb := '[]'::jsonb; v_disc jsonb := '[]'::jsonb; t jsonb;
begin
  if auth.uid() is not null and not public.is_staff() then
    raise exception 'Only the owner or a dispatcher can edit quote lines' using errcode = 'insufficient_privilege';
  end if;
  select * into e from public.estimates where id = p_estimate_id and deleted_at is null for update;
  if not found then raise exception 'Quote not found' using errcode = 'no_data_found'; end if;
  if e.signed_at is not null or e.status not in ('draft','sent') then
    raise exception 'Quote #% is % — its signed record is locked. Duplicate it to change the lines.', e.estimate_number, e.status
      using errcode = 'check_violation';
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'A quote needs at least one line' using errcode = 'check_violation';
  end if;
  if jsonb_array_length(p_items) > 50 then raise exception 'Too many lines (50 max)' using errcode = 'check_violation'; end if;
  p_discounts := coalesce(p_discounts, '[]'::jsonb);
  if jsonb_typeof(p_discounts) <> 'array' then raise exception 'discounts must be a list' using errcode = 'check_violation'; end if;

  -- validate + check the math strictly before touching anything
  for i in 0 .. jsonb_array_length(p_items) - 1 loop
    it := p_items->i;
    if coalesce(btrim(it->>'title'), '') = '' then raise exception 'Line %: needs a title', i + 1 using errcode = 'check_violation'; end if;
    v_items := v_items || jsonb_build_object('key', (i + 1)::text,
      'quantity', coalesce((it->>'quantity')::numeric, 1), 'unit_price', (it->>'unit_price')::numeric);
    if it->>'unit_price' is null then raise exception 'Line %: needs a unit price', i + 1 using errcode = 'check_violation'; end if;
  end loop;
  for i in 0 .. jsonb_array_length(p_discounts) - 1 loop
    d := p_discounts->i;
    if coalesce(btrim(d->>'label'), '') = '' then raise exception 'Discount %: needs a label the customer will see', i + 1 using errcode = 'check_violation'; end if;
    v_line := nullif(d->>'line', '')::int;
    if v_line is not null and (v_line < 1 or v_line > jsonb_array_length(p_items)) then
      raise exception 'Discount %: line % doesn''t exist', i + 1, v_line using errcode = 'check_violation';
    end if;
    v_disc := v_disc || jsonb_build_object('kind', d->>'kind', 'value', d->'value', 'item_key', v_line::text);
  end loop;
  t := public.doc_totals(v_items, v_disc, true);
  if (t->>'total')::numeric <= 0 and e.status = 'sent' then
    raise exception 'This quote is already sent, so its total must stay above $0' using errcode = 'check_violation';
  end if;

  perform set_config('sjhc.lines_saving', '1', true);
  delete from public.estimate_discounts where estimate_id = e.id;
  delete from public.estimate_items where estimate_id = e.id;
  for i in 0 .. jsonb_array_length(p_items) - 1 loop
    it := p_items->i;
    insert into public.estimate_items (estimate_id, description, details, quantity, unit_price, sort_order)
    values (e.id, btrim(it->>'title'), nullif(btrim(coalesce(it->>'description', '')), ''),
            coalesce((it->>'quantity')::numeric, 1), (it->>'unit_price')::numeric, i)
    returning id into v_id;
    v_ids := v_ids || v_id;
  end loop;
  for i in 0 .. jsonb_array_length(p_discounts) - 1 loop
    d := p_discounts->i;
    v_line := nullif(d->>'line', '')::int;
    insert into public.estimate_discounts (estimate_id, item_id, label, kind, value, sort_order)
    values (e.id, case when v_line is null then null else v_ids[v_line] end, btrim(d->>'label'), d->>'kind', (d->>'value')::numeric, i);
  end loop;
  perform set_config('sjhc.lines_saving', '', true);

  -- line_item/description mirror line 1 so lists, job titles and old screens read naturally
  update public.estimates set itemized = true,
    line_item = btrim(p_items->0->>'title'),
    description = nullif(btrim(coalesce(p_items->0->>'description', '')), '')
  where id = e.id;
  perform public.recompute_estimate(e.id);
  return public.estimate_lines(e.id);
end;
$fn$;

-- Read an estimate's lines/discounts/totals in one shape (app + connector).
create or replace function public.estimate_lines(p_estimate_id uuid)
returns jsonb language sql stable security definer set search_path = public as $fn$
  select jsonb_build_object(
    'quote_id', e.id, 'quote_number', e.estimate_number, 'itemized', e.itemized,
    'subtotal', e.subtotal, 'discount_total', e.discount_total, 'total', e.total,
    'line_items', case when e.itemized then coalesce((select jsonb_agg(jsonb_build_object(
        'line', x.rn, 'title', x.description, 'description', x.details, 'quantity', x.quantity,
        'unit_price', x.unit_price, 'line_total', x.amount) order by x.rn)
      from (select i.*, row_number() over (order by i.sort_order, i.id) rn from public.estimate_items i where i.estimate_id = e.id) x), '[]'::jsonb)
      else jsonb_build_array(jsonb_build_object('line', 1, 'title', e.line_item, 'description', e.description,
        'quantity', 1, 'unit_price', e.total, 'line_total', e.total)) end,
    'discounts', coalesce((select jsonb_agg(jsonb_build_object(
        'label', d.label, 'kind', d.kind, 'value', d.value, 'amount', d.amount,
        'line', (select x.rn from (select i.id, row_number() over (order by i.sort_order, i.id) rn from public.estimate_items i where i.estimate_id = e.id) x where x.id = d.item_id))
      order by d.sort_order, d.created_at, d.id) from public.estimate_discounts d where d.estimate_id = e.id), '[]'::jsonb))
  from public.estimates e where e.id = p_estimate_id;
$fn$;

-- Turn an itemized quote back into a plain one-line quote (used when a caller sends a
-- single total with no lines). Keeps the first line's wording.
create or replace function public.flatten_estimate(p_estimate_id uuid, p_total numeric)
returns void language plpgsql security definer set search_path = public as $fn$
begin
  if auth.uid() is not null and not public.is_staff() then raise exception 'not allowed' using errcode = 'insufficient_privilege'; end if;
  if p_total is null or p_total <= 0 then raise exception 'total must be more than 0' using errcode = 'check_violation'; end if;
  perform set_config('sjhc.lines_saving', '1', true);
  delete from public.estimate_discounts where estimate_id = p_estimate_id;
  delete from public.estimate_items where estimate_id = p_estimate_id;
  perform set_config('sjhc.lines_saving', '', true);
  update public.estimates set itemized = false, discount_total = 0, subtotal = p_total, total = p_total where id = p_estimate_id;
end;
$fn$;

-- Copy one quote's lines and discounts onto another (duplicate_quote).
create or replace function public.copy_estimate_lines(p_from uuid, p_to uuid)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare l jsonb;
begin
  l := public.estimate_lines(p_from);
  if not coalesce((l->>'itemized')::boolean, false) then return null; end if;
  return public.save_estimate_lines(p_to,
    (select jsonb_agg(jsonb_build_object('title', x->>'title', 'description', x->>'description',
       'quantity', (x->>'quantity')::numeric, 'unit_price', (x->>'unit_price')::numeric) order by (x->>'line')::int)
     from jsonb_array_elements(l->'line_items') x),
    coalesce((select jsonb_agg(jsonb_build_object('label', x->>'label', 'kind', x->>'kind', 'value', (x->>'value')::numeric,
       'line', x->'line')) from jsonb_array_elements(l->'discounts') x), '[]'::jsonb));
end;
$fn$;

-- =====================================================================
-- 5. Customer-facing JSON (signing page). Only ADDS keys; legacy quotes unchanged.
--    Line-level discounts ride on their line; whole-quote discounts are listed after.
-- =====================================================================
create or replace function public.estimate_items_json(p_estimate_id uuid)
returns jsonb language sql stable security definer set search_path = public as $fn$
  select coalesce(jsonb_agg(jsonb_build_object(
      'description', i.description, 'details', i.details, 'quantity', i.quantity,
      'unit_price', i.unit_price, 'amount', i.amount,
      'discounts', coalesce((select jsonb_agg(jsonb_build_object('label', d.label, 'amount', d.amount) order by d.sort_order, d.created_at, d.id)
                             from public.estimate_discounts d where d.item_id = i.id), '[]'::jsonb))
    order by i.sort_order, i.id), '[]'::jsonb)
  from public.estimate_items i where i.estimate_id = p_estimate_id;
$fn$;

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
      when e.itemized then public.estimate_items_json(e.id)
      when e.line_item is not null then
        jsonb_build_array(jsonb_build_object(
          'description', e.line_item, 'details', e.description,
          'quantity', 1, 'unit_price', e.total, 'amount', e.total))
      else coalesce((select jsonb_agg(jsonb_build_object(
          'description', case when position(' || ' in i.description) > 0
                              then btrim(split_part(i.description, ' || ', 1)) else i.description end,
          'details', case when position(' || ' in i.description) > 0
                          then coalesce(i.details, btrim(substr(i.description, position(' || ' in i.description) + 4)))
                          else i.details end,
          'quantity', i.quantity,'unit_price', i.unit_price,'amount', i.amount))
        from public.estimate_items i where i.estimate_id = e.id), '[]'::jsonb)
    end
  ) || case when e.itemized then jsonb_build_object(
      'itemized', true, 'subtotal', e.subtotal, 'discount_total', e.discount_total,
      'discounts', coalesce((select jsonb_agg(jsonb_build_object('label', d.label, 'amount', d.amount) order by d.sort_order, d.created_at, d.id)
                             from public.estimate_discounts d where d.estimate_id = e.id and d.item_id is null), '[]'::jsonb))
    else '{}'::jsonb end
  into result
  from public.estimates e
  left join public.customers c on c.id = e.customer_id
  left join public.business_settings bs on bs.id
  where e.public_token = p_token and e.deleted_at is null;
  return result;
end;
$fn$;

-- Signed-record archive: itemized quotes keep their lines + discounts in the snapshot.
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
        when e.itemized then public.estimate_items_json(e.id)
        when e.line_item is not null then
          jsonb_build_array(jsonb_build_object(
            'description', e.line_item, 'details', e.description,
            'quantity', 1, 'unit_price', e.total, 'amount', e.total))
        else coalesce((select jsonb_agg(jsonb_build_object(
            'description', i.description, 'details', i.details, 'quantity', i.quantity,
            'unit_price', i.unit_price, 'amount', i.amount))
          from public.estimate_items i where i.estimate_id = e.id), '[]'::jsonb)
      end) || case when e.itemized then jsonb_build_object(
        'itemized', true, 'subtotal', e.subtotal, 'discount_total', e.discount_total,
        'discounts', coalesce((select jsonb_agg(jsonb_build_object('label', d.label, 'amount', d.amount) order by d.sort_order, d.created_at, d.id)
                               from public.estimate_discounts d where d.estimate_id = e.id and d.item_id is null), '[]'::jsonb))
      else '{}'::jsonb end
  from public.estimates e
  left join public.customers c on c.id = e.customer_id
  where e.id = p_id and e.signed_at is not null
    and not exists (select 1 from public.document_snapshots s where s.kind = 'estimate' and s.source_id = e.id);
end;
$fn$;

-- =====================================================================
-- 6. Invoices: discounts in the totals; carry the accepted quote's lines in
-- =====================================================================
create or replace function public.recompute_invoice(p_id uuid) returns void
language plpgsql security definer set search_path = public as $fn$
declare v_sub numeric; v_disc numeric := 0; t jsonb;
begin
  select coalesce(sum(amount), 0) into v_sub from public.invoice_items where invoice_id = p_id;
  if exists (select 1 from public.invoice_discounts where invoice_id = p_id) then
    t := public.invoice_doc_totals(p_id);
    perform public.store_discount_amounts('invoice', p_id, t);
    v_disc := (t->>'discount_total')::numeric;
  end if;
  update public.invoices
    set subtotal = v_sub, discount_total = v_disc,
        total = round((v_sub - v_disc) * (1 + tax_rate), 2) + tip
    where id = p_id;
end;
$fn$;

-- replaces 0005's version (same result when an invoice has no discounts)
create or replace function public.recompute_invoice_total() returns trigger as $fn$
begin
  if current_setting('sjhc.lines_saving', true) = '1' then return coalesce(new, old); end if;
  perform public.recompute_invoice(coalesce(new.invoice_id, old.invoice_id));
  return coalesce(new, old);
end;
$fn$ language plpgsql security definer set search_path = public;

-- replaces 0005's version: tip/tax edits keep the discount
create or replace function public.sync_invoice_total() returns trigger as $fn$
begin
  new.total := round((new.subtotal - coalesce(new.discount_total, 0)) * (1 + new.tax_rate), 2) + new.tip;
  return new;
end;
$fn$ language plpgsql;

drop trigger if exists invoice_discounts_total on public.invoice_discounts;
create trigger invoice_discounts_total after insert or delete or update of kind, value, item_id, sort_order on public.invoice_discounts
  for each row execute function public.recompute_invoice_total();

-- Seed an invoice from its job's accepted itemized quote (same lines + discounts),
-- when the job's price still equals the quote's total. Returns false when it didn't
-- (the caller then adds the usual single line).
create or replace function public._seed_invoice_from_quote(p_invoice_id uuid)
returns boolean language plpgsql security definer set search_path = public as $fn$
declare v public.invoices%rowtype; j public.jobs%rowtype; e public.estimates%rowtype; v_price numeric;
  r record; v_map jsonb := '{}'::jsonb; v_new uuid;
begin
  select * into v from public.invoices where id = p_invoice_id;
  if not found or v.job_id is null then return false; end if;
  if exists (select 1 from public.invoice_items where invoice_id = v.id) then return false; end if;
  select * into j from public.jobs where id = v.job_id;
  select * into e from public.estimates
    where job_id = v.job_id and itemized and status = 'accepted' and deleted_at is null
    order by accepted_at desc nulls last, created_at desc limit 1;
  if not found then return false; end if;
  v_price := coalesce(j.final_price, j.estimated_value);
  if v_price is not null and abs(v_price - e.total) >= 0.005 then return false; end if;  -- price changed on site

  perform set_config('sjhc.lines_saving', '1', true);
  for r in select * from public.estimate_items where estimate_id = e.id order by sort_order, id loop
    insert into public.invoice_items (invoice_id, kind, description, details, quantity, unit_price, sort_order)
    values (v.id, 'labor', r.description, r.details, r.quantity, r.unit_price, r.sort_order)
    returning id into v_new;
    v_map := v_map || jsonb_build_object(r.id::text, v_new);
  end loop;
  for r in select * from public.estimate_discounts where estimate_id = e.id order by sort_order, created_at, id loop
    insert into public.invoice_discounts (invoice_id, item_id, label, kind, value, sort_order)
    values (v.id, case when r.item_id is null then null else (v_map->>r.item_id::text)::uuid end, r.label, r.kind, r.value, r.sort_order);
  end loop;
  perform set_config('sjhc.lines_saving', '', true);
  update public.invoices set itemized = true, source_estimate_id = e.id where id = v.id;
  perform public.recompute_invoice(v.id);
  return true;
end;
$fn$;

create or replace function public.seed_invoice_from_quote(p_invoice_id uuid)
returns boolean language plpgsql security definer set search_path = public as $fn$
begin
  if auth.uid() is not null and not public.is_staff() then raise exception 'not allowed' using errcode = 'insufficient_privilege'; end if;
  return public._seed_invoice_from_quote(p_invoice_id);
end;
$fn$;

-- 0042's auto-invoice on completion, now seeding from an itemized quote first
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
    if not public._seed_invoice_from_quote(v_inv) and v_price is not null and v_price > 0 then
      insert into public.invoice_items (invoice_id, kind, description, quantity, unit_price)
      values (v_inv, 'labor', new.title, 1, v_price);
    end if;
  end if;
  return new;
end $$;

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
        'unit_price', i.unit_price,'amount', i.amount,
        'discounts', coalesce((select jsonb_agg(jsonb_build_object('label', d.label, 'amount', d.amount) order by d.sort_order, d.created_at, d.id)
                               from public.invoice_discounts d where d.item_id = i.id), '[]'::jsonb))
        order by i.sort_order, i.ctid)
      from public.invoice_items i where i.invoice_id = v.id), '[]'::jsonb)
  ) || case when v.discount_total > 0 or exists (select 1 from public.invoice_discounts d where d.invoice_id = v.id) then jsonb_build_object(
      'itemized', true, 'subtotal', v.subtotal, 'discount_total', v.discount_total,
      'discounts', coalesce((select jsonb_agg(jsonb_build_object('label', d.label, 'amount', d.amount) order by d.sort_order, d.created_at, d.id)
                             from public.invoice_discounts d where d.invoice_id = v.id and d.item_id is null), '[]'::jsonb))
    else '{}'::jsonb end
  into result
  from public.invoices v left join public.customers c on c.id = v.customer_id
  where v.public_token = p_token and v.deleted_at is null;
  return result;
end;
$fn$;

-- =====================================================================
-- 7. Reports: how much is given away in discounts
-- =====================================================================
create or replace function public.discount_report(p_from date default null, p_to date default null)
returns jsonb language plpgsql stable security definer set search_path = public as $fn$
declare v_from date := coalesce(p_from, '2026-01-01'); v_to date := coalesce(p_to, public.detroit_today());
begin
  if auth.uid() is not null and not public.is_staff() then raise exception 'not allowed' using errcode = 'insufficient_privilege'; end if;
  return jsonb_build_object('from', v_from, 'to', v_to,
    'quotes', (select jsonb_build_object(
        'with_discount', count(*) filter (where e.discount_total > 0),
        'offered', public.r2(coalesce(sum(e.discount_total), 0)),
        'won_with_discount', count(*) filter (where e.discount_total > 0 and e.status = 'accepted'),
        'given_on_won', public.r2(coalesce(sum(e.discount_total) filter (where e.status = 'accepted'), 0)),
        'won_value_after_discounts', public.r2(coalesce(sum(e.total) filter (where e.status = 'accepted' and e.discount_total > 0), 0)))
      from public.estimates e
      where e.deleted_at is null and not e.is_test and e.status not in ('draft','cancelled')
        and (coalesce(e.sent_at, e.created_at) at time zone 'America/Detroit')::date between v_from and v_to),
    'invoices_paid', (select jsonb_build_object(
        'with_discount', count(*) filter (where i.discount_total > 0),
        'discounts_given', public.r2(coalesce(sum(i.discount_total), 0)),
        'revenue_after_discounts', public.r2(coalesce(sum(i.total - coalesce(i.tip, 0)), 0)))
      from public.invoices i
      where i.status = 'paid' and i.voided_at is null and i.deleted_at is null and not i.is_test
        and (i.paid_at at time zone 'America/Detroit')::date between v_from and v_to),
    'by_label', (select coalesce(jsonb_agg(jsonb_build_object('label', label, 'times', n, 'amount', public.r2(amt)) order by amt desc), '[]'::jsonb)
      from (select lower(btrim(d.label)) as label, count(*) as n, sum(d.amount) as amt
            from public.estimate_discounts d join public.estimates e on e.id = d.estimate_id
            where e.status = 'accepted' and e.deleted_at is null and not e.is_test
              and (coalesce(e.decided_at, e.accepted_at, e.created_at) at time zone 'America/Detroit')::date between v_from and v_to
            group by 1) x));
end;
$fn$;

-- P&L and quote win rate gain a discounts line (patched in place, like 0073).
do $$
declare d text; n int; i int;
  patch constant text[][] := array[
    ['public.pnl_report(date,date,text)', 'sum(coalesce(i.tip,0)) as tips, count(*) as paid_invoices',
       'sum(coalesce(i.tip,0)) as tips, count(*) as paid_invoices, sum(coalesce(i.discount_total,0)) as discounts_given'],
    ['public.pnl_report(date,date,text)', 'coalesce(r.paid_invoices,0) as paid_invoices,',
       'coalesce(r.paid_invoices,0) as paid_invoices, coalesce(r.discounts_given,0) as discounts_given,'],
    ['public.pnl_report(date,date,text)', '''paid_invoices'', paid_invoices,',
       '''paid_invoices'', paid_invoices, ''discounts_given'', public.r2(discounts_given),'],
    ['public.pnl_report(date,date,text)', '''tips'', public.r2(sum(tips)),',
       '''tips'', public.r2(sum(tips)), ''discounts_given'', public.r2(sum(discounts_given)),'],
    ['public.quote_win_rate(date,date,text)', '''open_value'', public.r2(sum(total) filter (where status=''sent''))) from q)',
       '''open_value'', public.r2(sum(total) filter (where status=''sent'')), ''discounts_offered'', public.r2(coalesce(sum(discount_total), 0)), ''discounts_on_won'', public.r2(coalesce(sum(discount_total) filter (where status=''accepted''), 0))) from q)']];
begin
  for i in 1 .. array_length(patch, 1) loop
    d := pg_get_functiondef(patch[i][1]::regprocedure);
    if position(patch[i][3] in d) > 0 then continue; end if;
    n := (length(d) - length(replace(d, patch[i][2], ''))) / length(patch[i][2]);
    if n = 0 then raise exception '0074: patch point not found in %: %', patch[i][1], patch[i][2]; end if;
    execute replace(d, patch[i][2], patch[i][3]);
    raise notice '0074: % (% place(s))', patch[i][1], n;
  end loop;
end $$;

-- =====================================================================
-- 8. Grants: RPCs for signed-in staff and the connector (service role), never anon.
-- =====================================================================
revoke all on function public.save_estimate_lines(uuid, jsonb, jsonb) from public, anon;
revoke all on function public.flatten_estimate(uuid, numeric) from public, anon;
revoke all on function public.copy_estimate_lines(uuid, uuid) from public, anon;
revoke all on function public.seed_invoice_from_quote(uuid) from public, anon;
revoke all on function public._seed_invoice_from_quote(uuid) from public, anon, authenticated;
revoke all on function public.discount_report(date, date) from public, anon;
revoke all on function public.estimate_lines(uuid) from public, anon;
revoke all on function public.recompute_estimate(uuid) from public, anon;
revoke all on function public.recompute_invoice(uuid) from public, anon;
revoke all on function public.store_discount_amounts(text, uuid, jsonb) from public, anon;
revoke all on function public.estimate_doc_totals(uuid) from public, anon;
revoke all on function public.invoice_doc_totals(uuid) from public, anon;
revoke all on function public.estimate_items_json(uuid) from public, anon;
grant execute on function public.save_estimate_lines(uuid, jsonb, jsonb), public.flatten_estimate(uuid, numeric),
  public.copy_estimate_lines(uuid, uuid), public.seed_invoice_from_quote(uuid), public.discount_report(date, date),
  public.estimate_lines(uuid), public.recompute_invoice(uuid) to authenticated, service_role;
grant execute on function public.doc_totals(jsonb, jsonb, boolean) to authenticated, service_role;
grant all on public.estimate_discounts, public.invoice_discounts to authenticated, service_role;

commit;

-- check (read-only)
select 'cols ' || exists (select 1 from information_schema.columns where table_name = 'estimates' and column_name = 'itemized')
  || ' || math ' || (public.doc_totals('[{"key":"a","quantity":1,"unit_price":250},{"key":"b","quantity":4,"unit_price":43.75}]',
                                       '[{"kind":"fixed","value":175,"item_key":"b"}]')->>'total')
  || ' || pnl ' || (public.pnl_report(null, null, 'all')->'totals' ? 'discounts_given')
  || ' || win ' || (public.quote_win_rate(null, null, 'size_bucket')->'overall' ? 'discounts_on_won') as result;
