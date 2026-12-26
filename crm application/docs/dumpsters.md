# Dumpster trailer rentals (migration 0075)

Screen: `/rentals/dumpsters`. Up to 5 trailers that aren't retired (limit is in `dumpster_trailers_cap`, and `MAX_TRAILERS` in `DumpsterManager.tsx`).

- Steps: Booked → At customer → Full, needs dumping → Done. A full trailer isn't free until it's marked dumped.
- Each rental creates a normal job (`service_type = dumpster_rental`). Price, invoice, payments, dump ticket and profit all live on that job. Marking it dumped completes the job, which drafts the invoice if there isn't one.
- The database blocks overlapping bookings per trailer. Same-day turnaround (picked up and back out on the same day) is allowed.
- Extra days are a suggestion on the pickup form, never charged automatically.
- Dumpster jobs are skipped by the automatic day-before reminder and review-request texts. The stage rules at `/settings/automations` still apply to them if turned on.
- Writes go through `dumpster_book(jsonb)` and `dumpster_step(id, step, jsonb)`.
- Checks: `supabase/tests/0075_dumpster_check.sql` (scratch database only).

Not built: connector tools, public online booking, customer texts, stops on the tote Calendar / Today's route pages (pickups show on `/schedule`).

Deploy: run 0075 in the Supabase SQL editor, then merge. Either order is safe; before the migration the page just says it isn't set up.
