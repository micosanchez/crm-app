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
  // Bundle-only reports (job_profitability, revenue_summary, dashboard_summary) compute in JS; wrap their
  // handlers so they carry scrap too. Registered last, so the originals exist.
  const reg = server._registeredTools ?? {};
  const wrap = (name, fn) => {
    const t = reg[name];
    if (!t) return;
    const key = typeof t.handler === "function" ? "handler" : "callback";
    const orig = t[key];
    if (typeof orig !== "function") return;
    t[key] = async (args, extra) => {
      const res = await orig(args, extra);
      try {
        const c = res?.content?.[0];
        if (!c || c.type !== "text") return res;
        const obj = JSON.parse(c.text);
        if (!obj?.ok || !obj.data) return res;
        await fn(obj.data, args ?? {});
        c.text = JSON.stringify(obj, null, 1);
        if (res.structuredContent) res.structuredContent = obj;
      } catch (e) { /* leave the original answer untouched */ }
      return res;
    };
  };
  const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;
  const scrapBetween = async (from, to) => {
    let q = dbc.from("scrap_sales").select("amount").is("deleted_at", null).eq("is_test", false);
    if (from) q = q.gte("sold_on", from);
    if (to) q = q.lte("sold_on", to);
    const { data } = await q;
    return r2((data ?? []).reduce((s, r) => s + Number(r.amount), 0));
  };
  wrap("job_profitability", async (d) => {
    const jobs = Array.isArray(d.jobs) ? d.jobs : [];
    const ids = jobs.map((j) => j.job_id).filter(Boolean);
    const { data } = ids.length ? await dbc.from("scrap_sales").select("job_id, amount").in("job_id", ids).is("deleted_at", null).eq("is_test", false) : { data: [] };
    const by = new Map();
    for (const r of data ?? []) by.set(r.job_id, (by.get(r.job_id) ?? 0) + Number(r.amount));
    let tot = 0;
    // Payroll expenses generated from logged hours (labor_entry_id set) are already in crew_from_logged_hours; drop the double count.
    const { data: lx } = ids.length ? await dbc.from("expenses").select("job_id, amount").in("job_id", ids).is("deleted_at", null).not("labor_entry_id", "is", null) : { data: [] };
    const dup = new Map();
    for (const r of lx ?? []) dup.set(r.job_id, (dup.get(r.job_id) ?? 0) + Number(r.amount));
    let dupTot = 0;
    for (const j of jobs) {
      const sc = r2(by.get(j.job_id) ?? 0);
      const dx = r2(dup.get(j.job_id) ?? 0);
      if (dx > 0 && j.costs && typeof j.costs.total === "number") { j.costs.crew_from_expenses = r2(Number(j.costs.crew_from_expenses ?? 0) - dx); j.costs.total = r2(j.costs.total - dx); if (typeof j.profit === "number") j.profit = r2(j.profit + dx); dupTot += dx; }
      j.scrap_income = sc; tot += sc;
      if (typeof j.profit === "number") { j.profit = r2(j.profit + sc); const base = Number(j.collected ?? 0) + sc; j.margin_pct = Number(j.collected ?? 0) > 0 ? Math.round(j.profit / base * 1000) / 10 : null; }
      if (typeof j.billed === "number" && j.costs && typeof j.costs.total === "number") j.profit_once_paid = r2(j.billed + sc - j.costs.total);
    }
    if (d.totals) {
      d.totals.scrap_income = r2(tot);
      if (dupTot > 0) { if (typeof d.totals.costs === "number") d.totals.costs = r2(d.totals.costs - dupTot); if (typeof d.totals.profit === "number") d.totals.profit = r2(d.totals.profit + dupTot); }
      if (typeof d.totals.profit === "number") { d.totals.profit = r2(d.totals.profit + tot); const base = Number(d.totals.collected ?? 0) + tot; d.totals.margin_pct = Number(d.totals.collected ?? 0) > 0 ? Math.round(d.totals.profit / base * 1000) / 10 : null; }
    }
    d.note = (d.note ? d.note + " " : "") + "Scrap income is residual income: it is added to profit and never appears on an invoice.";
  });
  wrap("revenue_summary", async (d) => {
    const sc = await scrapBetween(d.from, d.to);
    d.scrap_income = sc;
    d.total_income = r2(Number(d.collected ?? 0) + Number(d.rental_revenue ?? 0) + sc);
  });
  wrap("dashboard_summary", async (d) => {
    if (!d.month_to_date) return;
    const today = d.today ?? new Date().toLocaleDateString("en-CA", { timeZone: "America/Detroit" });
    const sc = await scrapBetween(today.slice(0, 8) + "01", today);
    d.month_to_date.scrap_income = sc;
    if (typeof d.month_to_date.net === "number") d.month_to_date.net = r2(d.month_to_date.net + sc);
  });
}
__name(registerScrapTools, "registerScrapTools");
