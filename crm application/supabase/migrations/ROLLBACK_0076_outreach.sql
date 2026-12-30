-- Undo 0076. Deletes every prospect and logged contact; texts, customers, companies, quotes and jobs stay.
-- The added enum values ('outreach', 'hoa_management', ...) can't be dropped in Postgres; unused, they do nothing.
drop trigger if exists messages_to_prospect on public.messages;
drop trigger if exists estimates_to_prospect on public.estimates;
drop trigger if exists jobs_to_prospect on public.jobs;
drop function if exists public.outreach_report(date, date), public.outreach_count(date, date), public.outreach_unsaved(), public.prospect_start_estimate(uuid, text), public.add_prospects(jsonb), public.log_outreach(jsonb), public.messages_to_prospect(), public.prospect_from_sale();
drop view if exists public.outreach_activity;
drop table if exists public.outreach_touches;
alter table public.customers drop column if exists prospect_id;
drop table if exists public.prospects;
drop function if exists public.prospect_refresh(uuid), public.prospects_after_write(), public.prospects_partner_since(), public.outreach_touches_after(), public.is_conversation(text, text, text, text), public.is_opt_out_text(text);
alter table public.accounts_crm drop column if exists parent_account_id, drop column if exists phone, drop column if exists email, drop column if exists website;
delete from public.app_settings where key = 'outreach_plan';
