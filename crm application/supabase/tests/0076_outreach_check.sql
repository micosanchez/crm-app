-- 0076 check. Scratch database only: it writes test rows, then rolls everything back.
-- psql -v ON_ERROR_STOP=1 -f supabase/tests/0076_outreach_check.sql
begin;
do $$
declare r jsonb; p public.prospects; v uuid; v2 uuid; e uuid; c uuid; n int; today date := public.detroit_today(); noon timestamptz := (today + time '12:00') at time zone 'America/Detroit';
begin
  -- texts that went out before anyone was saved
  insert into public.messages (channel, direction, body, status, phone, created_at) values
    ('sms','outbound','Hi Dana, saw your rental','delivered','+17345550101', noon - interval '3 days'),
    ('sms','outbound','Hi Lee, saw your rental','delivered','+17345550102', noon - interval '3 days'),
    ('sms','inbound','STOP','received','+17345550102', noon - interval '3 days'),
    ('sms','inbound','Do you take couches?','received','+17345550103', noon - interval '2 days');
  insert into public.sms_opt_outs (phone, reason) values ('+17345550102','replied STOP');
  select count(*) into n from public.outreach_unsaved(); assert n = 2, 'unsaved: only people we texted first, got ' || n;

  -- bulk add: company found or made once, history attached, duplicates merged, bad rows reported
  r := public.add_prospects('[
    {"name":"Dana Fox","phone":"(734) 555-0101","company":"Big Triad","company_type":"hoa_management","title":"Manager","source":"text"},
    {"name":"Lee Poe","phone":"734-555-0102","company":"big triad "},
    {"name":"Sam Roe","email":"Sam@X.com","touches":[{"channel":"email","happened_at":"2026-12-01T15:00:00Z","external_id":"t1"}]},
    {"name":"Someone Else","phone":"7345550101","email":"dana@x.com"},
    {"name":"","phone":"7345550109"},{"name":"Bad Phone","phone":"12"}]');
  assert (r->>'added')::int = 3 and (r->>'already_saved')::int = 1 and jsonb_array_length(r->'rejected') = 2, r::text;
  assert (select count(*) from public.accounts_crm where lower(name) = 'big triad' and stage = 'contacted') = 1, 'one company, moved to contacted with its people';
  select * into p from public.prospects where phone_e164 = '+17345550101';
  assert p.name = 'Dana Fox' and p.email = 'dana@x.com' and p.stage = 'contacted' and p.last_direction = 'outbound' and p.last_channel = 'text', to_jsonb(p)::text;
  assert (select stage = 'dead' and do_not_contact from public.prospects where phone_e164 = '+17345550102'), 'STOP before saving';
  assert (select stage = 'contacted' and email = 'sam@x.com' from public.prospects where name = 'Sam Roe'), 'logged email moves the stage';
  select count(*) into n from public.outreach_unsaved(); assert n = 0;
  r := public.add_prospects('[{"name":"Sam Roe","email":"sam@x.com","touches":[{"channel":"email","happened_at":"2026-12-01T15:00:00Z","external_id":"t1"}]}]');
  assert (select count(*) from public.outreach_touches where external_id = 't1') = 1, 'running an import twice adds nothing';

  -- logging: follow-up set, then cleared by the next contact unless a new one is given
  v := p.id;
  p := public.log_outreach(jsonb_build_object('prospect_id', v, 'channel', 'call', 'outcome', 'no_answer', 'next_follow_up_on', today));
  assert p.next_follow_up_on = today and p.stage = 'contacted';
  p := public.log_outreach(jsonb_build_object('prospect_id', v, 'channel', 'note', 'body', 'has a gate code'));
  assert p.next_follow_up_on = today and p.last_channel = 'call', 'a note is not contact';
  p := public.log_outreach(jsonb_build_object('prospect_id', v, 'channel', 'call', 'outcome', 'spoke', 'next_follow_up_on', today + 7, 'next_step', 'Send W-9'));
  assert p.stage = 'talking' and p.next_follow_up_on = today + 7 and p.next_step = 'Send W-9';
  p := public.log_outreach(jsonb_build_object('prospect_id', v, 'channel', 'text', 'body', 'one more'));
  assert p.next_follow_up_on = today + 7, 'a future follow-up survives';
  update public.prospects set next_follow_up_on = today where id = v;
  insert into public.messages (channel, direction, body, status, phone) values ('sms','outbound','Following up','delivered','+17345550101');
  assert (select next_follow_up_on is null from public.prospects where id = v), 'texting from the inbox counts as the follow-up';

  -- not interested ends it; a new text from them brings it back; STOP ends it for good
  p := public.log_outreach(jsonb_build_object('prospect_id', v, 'channel', 'call', 'outcome', 'not_interested'));
  assert p.stage = 'dead' and p.next_follow_up_on is null;
  p := public.log_outreach(jsonb_build_object('prospect_id', v, 'channel', 'note', 'body', 'x')); assert p.stage = 'dead';
  insert into public.messages (channel, direction, body, status, phone, created_at) values ('sms','inbound','Actually, are you free Friday?','received','+17345550101', now() + interval '1 second');
  assert (select stage = 'talking' and last_direction = 'inbound' from public.prospects where id = v);
  insert into public.messages (channel, direction, body, status, phone, created_at) values ('sms','inbound',' stop ','received','+17345550101', now() + interval '2 seconds');
  assert (select stage = 'dead' and do_not_contact from public.prospects where id = v);

  -- sale: estimate for them, then for a homeowner they sent
  select id into v from public.prospects where name = 'Sam Roe';
  e := public.prospect_start_estimate(v); v2 := public.prospect_start_estimate(v);
  assert (select count(distinct customer_id) from public.estimates where id in (e, v2)) = 1, 'same customer both times';
  v2 := public.prospect_start_estimate(v, 'Pat Homeowner'); c := (select customer_id from public.estimates where id = v2);
  assert (select prospect_id = v and name = 'Pat Homeowner' and email is null and lead_source = 'outreach' from public.customers where id = c);
  update public.estimates set line_item = 'Cleanout', description = 'Garage', total = 500, status = 'sent' where id = e;
  assert (select stage from public.prospects where id = v) = 'quoted';
  update public.prospects set stage = 'partner' where id = v;
  update public.estimates set status = 'accepted' where id = e;
  assert (select stage = 'partner' and partner_since = today from public.prospects where id = v), 'a partner stays a partner';

  -- numbers: one person, one way, one day = 1
  r := public.outreach_report(today, today);
  -- Dana today: call + text (many of each) = 2
  assert (r->'outreach'->>'outreaches')::int = 2, r->>'outreach';
  assert (r->'outreach'->>'conversations')::int = 1 and (r->'outreach'->>'estimates_sent')::int = 1 and (r->'outreach'->>'partners')::int = 1, r->>'outreach';
  assert (r->'plan'->>'today')::int = 2 and r->'plan'->>'day' is null;
  update public.app_settings set value = jsonb_build_object('start_on', today - 7, 'days', 100, 'daily_goal', 100) where key = 'outreach_plan';
  r := public.outreach_report(today, today);
  assert (r->'plan'->>'day')::int = (select count(*) from generate_series(today - 7, today, interval '1 day') d where extract(isodow from d) < 6), r->>'plan';
  update public.app_settings set value = to_jsonb(5000) where key = 'cash_reserve';
  assert (public.outreach_report()->'business'->>'runway_days')::int = 30;
  raise notice '0076 ok';
end $$;
-- a technician sees nothing
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
do $$ begin assert (select count(*) from public.prospects) = 0 and (select count(*) from public.outreach_activity) = 0; end $$;
rollback;
