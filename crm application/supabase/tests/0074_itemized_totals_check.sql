-- Checks for 0074 (itemized quotes + discounts). Run from "crm application/" after 0074:
--   psql -v ON_ERROR_STOP=1 -d <db> -f supabase/tests/0074_itemized_totals_check.sql
-- Part 1 is read-only (pure math on the shared cases also used by scripts/check-doc-totals.mjs).
-- Part 2 writes test rows inside a transaction and rolls back; run it on a scratch copy only,
-- because rolled-back inserts still use up quote/invoice numbers.
\set cases `cat scripts/fixtures/doc-totals-cases.json`

-- ---------- Part 1: totals math ----------
create temp table _cases as select :'cases'::jsonb as j;
do $$
declare c jsonb; items jsonb; disc jsonb; t jsonb; k text; ok_n int := 0; i int; got text;
begin
  for c in select * from jsonb_array_elements((select j from _cases)) loop
    select coalesce(jsonb_agg(x || jsonb_build_object('key', n::text) order by n), '[]') into items
      from jsonb_array_elements(c->'items') with ordinality as a(x, n);
    select coalesce(jsonb_agg(jsonb_build_object('kind', x->>'kind', 'value', x->'value', 'item_key', x->>'line') order by n), '[]') into disc
      from jsonb_array_elements(c->'discounts') with ordinality as a(x, n);
    if c ? 'rejects' then
      begin
        t := public.doc_totals(items, disc, true);
        raise exception 'FAIL %: expected a rejection', c->>'name';
      exception when check_violation then
        get stacked diagnostics got = message_text;
        if got !~ (c->>'rejects') then raise exception 'FAIL %: wrong message: %', c->>'name', got; end if;
      end;
      if c ? 'capped' then
        t := public.doc_totals(items, disc, false);
        for k in select jsonb_object_keys(c->'capped') loop
          if (t->k)::text::jsonb <> (c->'capped'->k) and not (jsonb_typeof(t->k) = 'number' and (t->>k)::numeric = (c->'capped'->>k)::numeric)
             and not (jsonb_typeof(t->k) = 'array' and (select array_agg(v::numeric) from jsonb_array_elements_text(t->k) v) = (select array_agg(v::numeric) from jsonb_array_elements_text(c->'capped'->k) v)) then
            raise exception 'FAIL % (capped) %: got % want %', c->>'name', k, t->k, c->'capped'->k;
          end if;
        end loop;
        if not (t->>'capped')::boolean or (t->>'total')::numeric < 0 then raise exception 'FAIL % capped flag/total', c->>'name'; end if;
      end if;
    else
      t := public.doc_totals(items, disc, true);
      foreach k in array array['subtotal','discount_total','total'] loop
        if c->'expect' ? k and (t->>k)::numeric <> (c->'expect'->>k)::numeric then
          raise exception 'FAIL % %: got % want %', c->>'name', k, t->>k, c->'expect'->>k;
        end if;
      end loop;
      if c->'expect' ? 'discounts' and (select array_agg(v::numeric) from jsonb_array_elements_text(t->'discounts') v)
           <> (select array_agg(v::numeric) from jsonb_array_elements_text(c->'expect'->'discounts') v) then
        raise exception 'FAIL % discounts: got %', c->>'name', t->'discounts';
      end if;
      if c->'expect' ? 'lines' and (select array_agg((x->>'amount')::numeric order by n) from jsonb_array_elements(t->'lines') with ordinality a(x, n))
           <> (select array_agg(v::numeric) from jsonb_array_elements_text(c->'expect'->'lines') v) then
        raise exception 'FAIL % lines: got %', c->>'name', t->'lines';
      end if;
      if c->'expect' ? 'line_discounts' and (select array_agg((x->>'discount')::numeric order by n) from jsonb_array_elements(t->'lines') with ordinality a(x, n))
           <> (select array_agg(v::numeric) from jsonb_array_elements_text(c->'expect'->'line_discounts') v) then
        raise exception 'FAIL % line discounts: got %', c->>'name', t->'lines';
      end if;
    end if;
    ok_n := ok_n + 1;
  end loop;
  raise notice 'doc_totals: % cases ok', ok_n;
end $$;

-- ---------- Part 2: quotes end to end (scratch DB only; rolled back) ----------
begin;
do $$
declare c uuid; e_legacy uuid; e_old uuid; e_new uuid; tok uuid; j jsonb; l jsonb; v_job uuid; v_inv uuid; inv record; got text;
begin
  insert into public.customers (name, address, city) values ('Test 0074', '1 Test St', 'Inkster') returning id into c;

  -- composer one-line quote: unchanged
  insert into public.estimates (customer_id, line_item, description, total, subtotal, status)
  values (c, 'Garage cleanout', 'All of it.', 300, 300, 'draft') returning id, public_token into e_legacy, tok;
  j := public.estimate_by_token(tok);
  if jsonb_array_length(j->'items') <> 1 or j->'items'->0->>'description' <> 'Garage cleanout' or (j->>'total')::numeric <> 300
     or j ? 'discounts' or j ? 'subtotal' or j->'items'->0 ? 'discounts' then raise exception 'FAIL legacy one-line quote changed: %', j; end if;

  -- legacy "Title || Paragraph" estimate_items quote: unchanged
  insert into public.estimates (customer_id, status) values (c, 'draft') returning id, public_token into e_old, tok;
  insert into public.estimate_items (estimate_id, description, quantity, unit_price) values (e_old, 'Couch removal || One couch from the basement.', 1, 125);
  j := public.estimate_by_token(tok);
  if j->'items'->0->>'description' <> 'Couch removal' or j->'items'->0->>'details' <> 'One couch from the basement.' or (j->>'total')::numeric <> 125
    then raise exception 'FAIL legacy || quote: %', j; end if;

  -- itemized quote #142 shape
  insert into public.estimates (customer_id, line_item, total, subtotal, status) values (c, 'tmp', 999, 999, 'draft') returning id, public_token into e_new, tok;
  l := public.save_estimate_lines(e_new,
    '[{"title":"Furniture & TV removal","description":"Loveseat, table, 4 TVs","quantity":1,"unit_price":250},
      {"title":"TV disposal fee (4 TVs)","quantity":4,"unit_price":43.75}]',
    '[{"label":"TV disposal fee waived","kind":"fixed","value":175,"line":2}]');
  if (l->>'total')::numeric <> 250 or (l->>'subtotal')::numeric <> 425 or (l->>'discount_total')::numeric <> 175 then raise exception 'FAIL save lines: %', l; end if;
  j := public.estimate_by_token(tok);
  if jsonb_array_length(j->'items') <> 2 or (j->>'total')::numeric <> 250 or (j->>'subtotal')::numeric <> 425
     or j->'items'->1->'discounts'->0->>'label' <> 'TV disposal fee waived' or (j->'items'->1->'discounts'->0->>'amount')::numeric <> 175
     or jsonb_array_length(j->'discounts') <> 0 then raise exception 'FAIL token json: %', j; end if;

  -- a client-sent total is ignored
  update public.estimates set total = 1, subtotal = 1, discount_total = 0 where id = e_new;
  if (select total from public.estimates where id = e_new) <> 250 then raise exception 'FAIL client total trusted'; end if;

  -- strict: a discount past $0 is rejected and nothing changes
  begin
    perform public.save_estimate_lines(e_new, '[{"title":"A","quantity":1,"unit_price":100}]', '[{"label":"Too much","kind":"fixed","value":150}]');
    raise exception 'FAIL expected rejection';
  exception when check_violation then null; end;
  if (select count(*) from public.estimate_items where estimate_id = e_new) <> 2 or (select total from public.estimates where id = e_new) <> 250
    then raise exception 'FAIL rejected save changed the quote'; end if;

  -- row-level edit (like the invoice editor): discount recomputes, capped at $0
  update public.estimate_items set unit_price = 10 where estimate_id = e_new and sort_order = 1;   -- TV line now $40
  if (select total from public.estimates where id = e_new) <> 250 or (select amount from public.estimate_discounts where estimate_id = e_new) <> 40
    then raise exception 'FAIL row edit recompute: %', (select row_to_json(x) from public.estimates x where id = e_new); end if;
  update public.estimate_items set unit_price = 43.75 where estimate_id = e_new and sort_order = 1;

  -- percent whole-quote discount on top
  l := public.save_estimate_lines(e_new, l->'line_items', '[{"label":"TV disposal fee waived","kind":"fixed","value":175,"line":2},{"label":"Neighbor discount","kind":"percent","value":10}]');
  if (l->>'total')::numeric <> 225 or (l->'discounts'->1->>'amount')::numeric <> 25 then raise exception 'FAIL percent: %', l; end if;
  l := public.save_estimate_lines(e_new, l->'line_items', '[{"label":"TV disposal fee waived","kind":"fixed","value":175,"line":2}]');

  -- duplicate copies lines + discounts
  declare e_dup uuid; begin
    insert into public.estimates (customer_id, line_item, total, subtotal, status) values (c, 'x', 1, 1, 'draft') returning id into e_dup;
    l := public.copy_estimate_lines(e_new, e_dup);
    if (l->>'total')::numeric <> 250 or jsonb_array_length(l->'discounts') <> 1 or (l->'discounts'->0->>'line')::int <> 2 then raise exception 'FAIL copy: %', l; end if;
    perform public.flatten_estimate(e_dup, 300);
    if (select itemized::text || total || discount_total from public.estimates where id = e_dup) <> 'false300.000.00' then raise exception 'FAIL flatten'; end if;
  end;

  -- sign -> job -> complete -> invoice carries lines and discounts
  update public.estimates set status = 'sent' where id = e_new;
  if not public.sign_estimate(tok, 'Test Signer', 'data:,') then raise exception 'FAIL sign'; end if;
  select job_id into v_job from public.estimates where id = e_new;
  if (select estimated_value from public.jobs where id = v_job) <> 250 then raise exception 'FAIL job value'; end if;
  if (select (payload->>'subtotal')::numeric from public.document_snapshots where source_id = e_new) <> 425 then raise exception 'FAIL snapshot'; end if;
  update public.jobs set status = 'completed' where id = v_job;
  select * into inv from public.invoices where job_id = v_job;
  if inv.total <> 250 or inv.subtotal <> 425 or inv.discount_total <> 175 or not inv.itemized or inv.source_estimate_id <> e_new
    then raise exception 'FAIL invoice carry: %', row_to_json(inv); end if;
  if (select count(*) from public.invoice_items where invoice_id = inv.id) <> 2 then raise exception 'FAIL invoice lines'; end if;
  update public.invoices set tip = 20 where id = inv.id;
  if (select total from public.invoices where id = inv.id) <> 270 then raise exception 'FAIL tip keeps discount'; end if;
  j := public.invoice_by_token((select public_token from public.invoices where id = inv.id));
  if (j->>'subtotal')::numeric <> 425 or j->'items'->1->'discounts'->0->>'label' <> 'TV disposal fee waived' then raise exception 'FAIL invoice token: %', j; end if;

  -- a job repriced on site falls back to one line at the new price
  update public.jobs set final_price = 300 where id = v_job;
  delete from public.invoices where id = inv.id;
  update public.jobs set status = 'in_progress' where id = v_job;
  update public.jobs set status = 'completed' where id = v_job;
  select * into inv from public.invoices where job_id = v_job;
  if inv.total <> 300 or inv.itemized then raise exception 'FAIL repriced invoice: %', row_to_json(inv); end if;

  raise notice 'itemized quotes end to end: ok';
end $$;
rollback;
