// src/tools/phase2.ts — stage automations + customer booking (2026-12-01, connector v2.9.0).
// Rules live in automation_rules (migration 0069); the CRM's hourly /api/cron/follow-ups runs them.
// Booking hours are app_settings.booking_slots (read/write with get_settings / update_setting).
var P2_APP = "https://crmsjh.netlify.app";
var P2_VARS = ["first_name", "name", "business", "quote_number", "booking_link", "when", "title"];

function registerPhase2Tools(server, dbc, env) {
  server.registerTool("list_automations", {
    title: "List stage automations",
    description: "Every automation rule (what stage triggers it, the wait, the message, on or off) with its pending, sent and skipped counts, plus the 20 most recent runs and why each was skipped. Rules text customers or Mico when a lead, quote or job moves to a stage. Customer messages never include a price.",
    inputSchema: {},
    annotations: { readOnlyHint: true }
  }, guarded(async () => {
    const [{ data: rules, error }, { data: runs }] = await Promise.all([
      dbc.from("automation_rules").select("id, name, enabled, entity, to_status, delay_hours, action, template, stop_if_replied, updated_at").order("created_at"),
      dbc.from("automation_runs").select("rule_id, entity, entity_id, status, detail, due_at, done_at").order("created_at", { ascending: false }).limit(200)
    ]);
    if (error) return fail("db_error", error.message);
    const counts = {};
    for (const r of runs ?? []) { counts[r.rule_id] ??= {}; counts[r.rule_id][r.status] = (counts[r.rule_id][r.status] ?? 0) + 1; }
    return ok({ rules: (rules ?? []).map((r) => ({ ...r, runs: counts[r.id] ?? {} })), recent_runs: (runs ?? []).slice(0, 20), variables: P2_VARS });
  }));

  server.registerTool("update_automation", {
    title: "Change a stage automation",
    description: "Turn a rule on or off, or change its message, wait (hours, 0-720) or 'skip if they texted back'. Find the rule by id or by part of its name. Turning on a rule that texts customers starts real texts the next hour, so confirm with Mico first. Message variables: {first_name} {name} {business} {quote_number} {booking_link} {when} {title}. Never put a price in a customer message.",
    inputSchema: {
      rule: external_exports.string().describe("Rule id or part of its name"),
      enabled: external_exports.boolean().optional(),
      template: external_exports.string().min(5).max(600).optional(),
      delay_hours: external_exports.number().int().min(0).max(720).optional(),
      stop_if_replied: external_exports.boolean().optional()
    }
  }, guarded(async (a) => {
    const q = dbc.from("automation_rules").select("id, name");
    const { data: found, error } = /^[0-9a-f-]{36}$/i.test(a.rule) ? await q.eq("id", a.rule) : await q.ilike("name", `%${a.rule}%`);
    if (error) return fail("db_error", error.message);
    if (!found?.length) return fail("not_found", `No rule matching ${a.rule}`);
    if (found.length > 1) return fail("ambiguous", `More than one rule matches: ${found.map((r) => r.name).join("; ")}. Ask which one.`);
    if (a.template) {
      const bad = Array.from(a.template.matchAll(/\{(\w+)\}/g), (m) => m[1]).filter((k) => !P2_VARS.includes(k));
      if (bad.length) return fail("bad_template", `Unknown variables: ${bad.join(", ")}. Use: ${P2_VARS.join(", ")}`);
      if (/\$\s?\d/.test(a.template)) return fail("bad_template", "Customer messages never include a price.");
    }
    const patch = { updated_at: new Date().toISOString() };
    for (const k of ["enabled", "template", "delay_hours", "stop_if_replied"]) if (a[k] !== void 0) patch[k] = a[k];
    const { data, error: e2 } = await dbc.from("automation_rules").update(patch).eq("id", found[0].id).select("id, name, enabled, entity, to_status, delay_hours, action, template, stop_if_replied").single();
    if (e2) return fail("db_error", e2.message);
    return ok({ rule: data, note: data.enabled ? "On: applies to records that enter this stage from now on." : "Off: pending runs for it are skipped." });
  }));

  server.registerTool("booking_link", {
    title: "Booking link for an accepted quote",
    description: "The page where a customer picks a day for an accepted quote's job, with the times still open. Send it with send_text if Mico asks. Returns booked when the job is already scheduled. Open times follow app_settings.booking_slots (change with update_setting).",
    inputSchema: { quote: external_exports.string().describe("Quote id or number") },
    annotations: { readOnlyHint: true }
  }, guarded(async (a) => {
    const q = dbc.from("estimates").select("id, estimate_number, status, public_token, job_id, customers(name, phone)").is("deleted_at", null);
    const { data: est, error } = /^[0-9a-f-]{36}$/i.test(a.quote) ? await q.eq("id", a.quote).maybeSingle() : await q.eq("estimate_number", a.quote.replace(/\D/g, "")).maybeSingle();
    if (error) return fail("db_error", error.message);
    if (!est) return fail("not_found", `No quote ${a.quote}`);
    if (est.status !== "accepted" || !est.job_id) return fail("not_accepted", `Quote #${est.estimate_number} is ${est.status}; booking opens once it is accepted.`);
    const link = `${P2_APP}/book/${est.public_token}`;
    const res = await fetch(`${P2_APP}/api/public/booking?token=${est.public_token}`);
    const j = await res.json().catch(() => ({}));
    if (!res.ok) return ok({ quote_number: est.estimate_number, customer: est.customers, link, note: j.error ?? `Booking page returned ${res.status}` });
    return ok({ quote_number: est.estimate_number, customer: est.customers, link, booked: j.booked, open_times: (j.slots ?? []).map((s) => s.label) });
  }));
}
__name(registerPhase2Tools, "registerPhase2Tools");
