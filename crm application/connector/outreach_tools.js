// Connector v3.6.0: outreach (migration 0076). Same writes as the app: add_prospects, log_outreach and outreach_report.
function registerOutreachTools(server, dbc, env) {
  const Z = external_exports;
  const D = Z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
  const STAGE = Z.enum(["new", "contacted", "talking", "quoted", "booked", "partner", "dead"]);
  const CHANNEL = Z.enum(["call", "text", "email", "in_person", "dm", "note"]);
  const OUTCOME = Z.enum(["no_answer", "left_message", "spoke", "meeting_set", "estimate_requested", "not_interested"]);
  const KIND = Z.enum(["hoa_management", "association", "property_manager", "apartment_complex", "realtor", "landlord", "estate_sale", "storage", "contractor", "nonprofit_league", "business", "other"]);
  const SEL = "id, name, title, phone, email, stage, next_follow_up_on, next_step, notes, source, source_detail, do_not_contact, last_at, last_channel, last_direction, last_body, accounts_crm(id, name)";
  const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Detroit" });
  const shape = ({ id, accounts_crm, ...r }) => ({ prospect_id: id, ...r, company: accounts_crm?.name ?? null, company_id: accounts_crm?.id ?? null });
  const clean = (s) => s.replace(/[,()%*\\"]/g, " ").trim();
  // Person by id, phone, email or name. More than one match is returned for Mico to pick, never guessed.
  const find = async (ref) => {
    const t = ref.trim(), ten = t.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
    let q = dbc.from("prospects").select(SEL).is("deleted_at", null).limit(10);
    if (/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(t)) q = q.eq("id", t);
    else if (t.includes("@")) q = q.eq("email", t.toLowerCase());
    else if (ten.length === 10) q = q.eq("phone_e164", "+1" + ten);
    else q = q.ilike("name", `%${clean(t)}%`);
    const { data, error } = await q;
    if (error) return { err: fail("db_error", error.message) };
    if (data.length === 1) return { row: data[0] };
    return { err: fail("not_found", data.length ? `"${ref}" matches ${data.map((p) => `${p.name}${p.accounts_crm ? ` at ${p.accounts_crm.name}` : ""} (${p.id})`).join("; ")}. Which one?` : `Nobody in outreach matches "${ref}"`) };
  };
  const PERSON = Z.string().describe("Name, phone, email or prospect_id");

  server.registerTool("list_outreach", {
    title: "Outreach people",
    description: "People Mico is reaching out to. view: waiting = they wrote back and need an answer; due = follow-up date is today or past; new = saved, not contacted yet; loose = contacted but no follow-up date; all. Filter by stage or search (name, company, phone, listing). Check here before contacting anyone: do_not_contact means they said STOP.",
    inputSchema: { view: Z.enum(["waiting", "due", "new", "loose", "all"]).default("all"), stage: STAGE.optional(), search: Z.string().optional(), limit: Z.number().int().min(1).max(200).default(50) },
    annotations: { readOnlyHint: true }
  }, guarded(async (a) => {
    let q = dbc.from("prospects").select(SEL, { count: "exact" }).is("deleted_at", null).order("last_at", { ascending: false, nullsFirst: false }).limit(a.limit ?? 50);
    if (a.view && a.view !== "all") q = q.neq("stage", "dead").eq("do_not_contact", false);
    if (a.view === "waiting") q = q.eq("last_direction", "inbound").is("next_follow_up_on", null);
    if (a.view === "due") q = q.lte("next_follow_up_on", today());
    if (a.view === "new") q = q.eq("stage", "new");
    if (a.view === "loose") q = q.in("stage", ["contacted", "talking", "quoted"]).eq("last_direction", "outbound").is("next_follow_up_on", null);
    if (a.stage) q = q.eq("stage", a.stage);
    const s = clean(a.search ?? "");
    if (s) {
      const { data: cos } = await dbc.from("accounts_crm").select("id").ilike("name", `%${s}%`).limit(100);
      const d = s.replace(/\D/g, "");
      q = q.or([`name.ilike.%${s}%`, `email.ilike.%${s}%`, `source_detail.ilike.%${s}%`, d.length >= 3 && `phone_e164.ilike.%${d}%`, cos?.length && `account_id.in.(${cos.map((c) => c.id).join(",")})`].filter(Boolean).join(","));
    }
    const { data, count, error } = await q;
    return error ? fail("db_error", error.message) : ok({ total: count, shown: data.length, people: data.map(shape) });
  }));

  server.registerTool("get_prospect", {
    title: "One outreach person",
    description: "A person in outreach with their full history: every text on the business line plus logged calls, emails, visits and notes, newest first.",
    inputSchema: { person: PERSON }, annotations: { readOnlyHint: true }
  }, guarded(async (a) => {
    const f = await find(a.person); if (f.err) return f.err;
    const { data, error } = await dbc.from("outreach_activity").select("channel, direction, outcome, body, happened_at").eq("prospect_id", f.row.id).order("happened_at", { ascending: false }).limit(100);
    return error ? fail("db_error", error.message) : ok({ ...shape(f.row), history: data });
  }));

  server.registerTool("add_prospects", {
    title: "Add people to outreach",
    description: "Save one or many people to outreach. The same phone or email is never added twice: blanks get filled in, nothing is overwritten. A company that isn't on file is created. touches records contact that already happened (give each an external_id so a repeat is ignored); texts from the business line attach themselves. Sends nothing.",
    inputSchema: { people: Z.array(Z.object({ name: Z.string().min(1), title: Z.string().optional(), company: Z.string().optional(), company_type: KIND.optional(), phone: Z.string().optional(), email: Z.string().email().optional(), source: Z.string().optional().describe("e.g. scout"), source_detail: Z.string().optional().describe("The listing or sale that led to them"), notes: Z.string().optional(), next_follow_up_on: D.optional(), next_step: Z.string().optional(), touches: Z.array(Z.object({ channel: CHANNEL, direction: Z.enum(["outbound", "inbound"]).optional(), outcome: OUTCOME.optional(), body: Z.string().optional(), happened_at: Z.string().describe("ISO timestamp"), external_id: Z.string().optional() })).optional() })).min(1).max(500) }
  }, guarded(async (a) => {
    const { data, error } = await dbc.rpc("add_prospects", { p_rows: a.people });
    return error ? fail("db_error", error.message) : ok(data);
  }));

  server.registerTool("log_outreach", {
    title: "Log an outreach contact",
    description: "Record a call, email, visit, DM or note with someone in outreach, and when to follow up. Don't log texts sent from the business line, they're recorded automatically. not_interested marks the person dead. Leaving next_follow_up_on out clears a follow-up that was due.",
    inputSchema: { person: PERSON, channel: CHANNEL, direction: Z.enum(["outbound", "inbound"]).default("outbound"), outcome: OUTCOME.optional(), body: Z.string().optional().describe("What was said"), happened_at: Z.string().optional().describe("ISO timestamp, default now"), next_follow_up_on: D.optional(), next_step: Z.string().optional(), external_id: Z.string().optional() }
  }, guarded(async (a) => {
    const { person, ...p } = a;
    const f = await find(person); if (f.err) return f.err;
    const { error } = await dbc.rpc("log_outreach", { p: { prospect_id: f.row.id, ...p } });
    if (error) return fail("db_error", error.message);
    return ok(shape((await find(f.row.id)).row));
  }));

  server.registerTool("update_prospect", {
    title: "Edit an outreach person",
    description: "Change someone's stage, follow-up date, next step, title, phone, email or notes. null clears a field. partner = sends repeat work.",
    inputSchema: { person: PERSON, name: Z.string().min(1).optional(), stage: STAGE.optional(), next_follow_up_on: D.nullable().optional(), next_step: Z.string().nullable().optional(), title: Z.string().nullable().optional(), phone: Z.string().nullable().optional(), email: Z.string().email().nullable().optional(), notes: Z.string().nullable().optional(), do_not_contact: Z.boolean().optional() }
  }, guarded(async (a) => {
    const { person, ...p } = a;
    if (!Object.keys(p).length) return fail("invalid_input", "Nothing to change");
    if (p.email) p.email = p.email.toLowerCase();
    const f = await find(person); if (f.err) return f.err;
    const { data, error } = await dbc.from("prospects").update(p).eq("id", f.row.id).select(SEL).single();
    return error ? fail("db_error", error.code === "23505" ? "Someone else is already saved with that phone or email." : error.message) : ok(shape(data));
  }));

  server.registerTool("outreach_numbers", {
    title: "Outreach numbers",
    description: "Outreach against the daily goal and the 100-day plan, then for the dates given: outreaches by channel and day, conversations, estimates, jobs and revenue that came from outreach, and the whole business's estimates, jobs, cash, gross profit and cash runway. One outreach is one person reached one way in one day. Default is today.",
    inputSchema: { from: D.optional(), to: D.optional() }, annotations: { readOnlyHint: true }
  }, guarded(async (a) => {
    const { data, error } = await dbc.rpc("outreach_report", { p_from: a.from ?? null, p_to: a.to ?? null });
    return error ? fail("db_error", error.message) : ok(data);
  }));
}
__name(registerOutreachTools, "registerOutreachTools");
