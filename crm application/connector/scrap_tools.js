// Connector v3.3.0: scrap income (migration 0073). Scrap metal sold from jobs is residual income:
// it counts in job profit and every report, and never appears on a quote or invoice.
var SCRAP_IN = external_exports.object({ amount: external_exports.number().positive().describe("What the scrap yard paid, in dollars"), material: external_exports.string().optional().describe("e.g. steel, copper, aluminum, mixed"), weight_lbs: external_exports.number().min(0).optional(), sold_to: external_exports.string().optional().describe("Scrap yard"), sold_on: external_exports.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Date sold, YYYY-MM-DD (Detroit); defaults to the job's completed date or today"), paid_with: external_exports.string().optional(), notes: external_exports.string().optional() });
function registerScrapTools(server, dbc, env) {
  const D = external_exports.string().regex(/^\d{4}-\d{2}-\d{2}$/);
  const SEL = "id, job_id, sold_on, amount, material, weight_lbs, sold_to, paid_with, notes, created_at, updated_at";
  const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Detroit" });
  const withJob = async (rows) => {
    const ids = [...new Set(rows.map((r) => r.job_id).filter(Boolean))];
    const { data: jobs } = ids.length ? await dbc.from("jobs").select("id, title, customers(name)").in("id", ids) : { data: [] };
    const m = new Map((jobs ?? []).map((j) => [j.id, { id: j.id, title: j.title, customer: j.customers?.name ?? null }]));
    return rows.map((r) => ({ scrap_id: r.id, ...r, id: void 0, job: r.job_id ? m.get(r.job_id) ?? { id: r.job_id } : null }));
  };
  server.registerTool("record_scrap", {
    title: "Record scrap income",
    description: "Record scrap metal sold: residual income on top of what the customer paid. Counts in job profit (job_profitability), pnl_report (scrap_revenue), unit_economics, service lines, weekly_scorecard, monthly_close, owner $/hr and full-time readiness. NEVER shown on a quote or invoice. Give job_id to tie it to the job the scrap came from; leave it out for scrap not from one job.",
    inputSchema: { job_id: external_exports.string().uuid().optional().describe("The job the scrap came from"), amount: external_exports.number().positive(), sold_on: D.optional().describe("YYYY-MM-DD (Detroit), default: the job's completed date, else today"), material: external_exports.string().optional(), weight_lbs: external_exports.number().min(0).optional(), sold_to: external_exports.string().optional().describe("Scrap yard"), paid_with: external_exports.string().optional(), notes: external_exports.string().optional() }
  }, guarded(async (a) => {
    let soldOn = a.sold_on;
    if (a.job_id) {
      const { data: j, error: je } = await dbc.from("jobs").select("id, completed_on").eq("id", a.job_id).is("deleted_at", null).maybeSingle();
      if (je) return fail("db_error", je.message);
      if (!j) return fail("not_found", `No job ${a.job_id}`);
      soldOn = soldOn ?? j.completed_on ?? today();
    }
    const { data, error } = await dbc.from("scrap_sales").insert({ job_id: a.job_id ?? null, amount: a.amount, sold_on: soldOn ?? today(), material: a.material ?? null, weight_lbs: a.weight_lbs ?? null, sold_to: a.sold_to ?? null, paid_with: a.paid_with ?? null, notes: a.notes ?? null, created_by: env.OWNER_USER_ID }).select(SEL).single();
    if (error) return fail("db_error", error.message);
    const out = (await withJob([data]))[0];
    if (a.job_id) { const { data: jp } = await dbc.from("job_profitability").select("revenue, scrap_income, costs, profit").eq("job_id", a.job_id).maybeSingle(); out.job_profit = jp ?? null; }
    return ok(out);
  }));
  server.registerTool("list_scrap", {
    title: "List scrap income",
    description: "Scrap metal sales (residual income), filterable by date range and job. Returns rows and the total.",
    inputSchema: { from: D.optional(), to: D.optional(), job_id: external_exports.string().uuid().optional(), limit: external_exports.number().int().min(1).max(200).default(50) },
    annotations: { readOnlyHint: true }
  }, guarded(async (a) => {
    let q = dbc.from("scrap_sales").select(SEL).is("deleted_at", null).eq("is_test", false).order("sold_on", { ascending: false }).limit(a.limit ?? 50);
    if (a.from) q = q.gte("sold_on", a.from);
    if (a.to) q = q.lte("sold_on", a.to);
    if (a.job_id) q = q.eq("job_id", a.job_id);
    const { data, error } = await q;
    if (error) return fail("db_error", error.message);
    const rows = await withJob(data ?? []);
    return ok({ count: rows.length, total: Math.round(rows.reduce((s, r) => s + Number(r.amount), 0) * 100) / 100, total_lbs: rows.reduce((s, r) => s + Number(r.weight_lbs ?? 0), 0), scrap: rows });
  }));
  server.registerTool("update_scrap", {
    title: "Edit scrap income",
    description: "Correct a scrap sale: amount, date, material, weight, yard, job link (job_id null unlinks), notes.",
    inputSchema: { scrap_id: external_exports.string().uuid(), job_id: external_exports.string().uuid().nullable().optional(), amount: external_exports.number().positive().optional(), sold_on: D.optional(), material: external_exports.string().nullable().optional(), weight_lbs: external_exports.number().min(0).nullable().optional(), sold_to: external_exports.string().nullable().optional(), paid_with: external_exports.string().nullable().optional(), notes: external_exports.string().nullable().optional() }
  }, guarded(async (a) => {
    const { scrap_id, ...rest } = a;
    const patch = {};
    for (const [k, v] of Object.entries(rest)) if (v !== void 0) patch[k] = v;
    if (!Object.keys(patch).length) return fail("invalid_input", "Nothing to change");
    const { data, error } = await dbc.from("scrap_sales").update(patch).eq("id", scrap_id).is("deleted_at", null).select(SEL).maybeSingle();
    if (error) return fail("db_error", error.message);
    if (!data) return fail("not_found", `No scrap sale ${scrap_id}`);
    return ok((await withJob([data]))[0]);
  }));
  server.registerTool("delete_scrap", {
    title: "Delete scrap income",
    description: "Remove a scrap sale (soft delete). Without confirm: true it only previews.",
    inputSchema: { scrap_id: external_exports.string().uuid(), confirm: external_exports.boolean().default(false) },
    annotations: { destructiveHint: true }
  }, guarded(async (a) => {
    const { data: row, error: e1 } = await dbc.from("scrap_sales").select(SEL).eq("id", a.scrap_id).is("deleted_at", null).maybeSingle();
    if (e1) return fail("db_error", e1.message);
    if (!row) return fail("not_found", `No scrap sale ${a.scrap_id}`);
    const preview = (await withJob([row]))[0];
    if (!a.confirm) return ok({ preview, note: "Call again with confirm: true to delete." });
    const { error } = await dbc.from("scrap_sales").update({ deleted_at: new Date().toISOString() }).eq("id", a.scrap_id);
    if (error) return fail("db_error", error.message);
    return ok({ deleted: preview });
  }));
}
__name(registerScrapTools, "registerScrapTools");
