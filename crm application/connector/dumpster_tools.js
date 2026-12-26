// Connector v3.5.0: dumpster trailer rentals (migration 0075). Writes go through dumpster_book / dumpster_step, which block
// double-bookings and keep the linked job in step. Price, invoice, payments and dump cost live on that job.
function registerDumpsterTools(server, dbc, env) {
  const D = external_exports.string().regex(/^\d{4}-\d{2}-\d{2}$/);
  const SEL = "*, dumpster_trailers(id, name, capacity_cy, max_load_lbs), jobs(id, status, address, scheduled_start, customer_id, customers(id, name, phone), invoices(id, invoice_number, status, total, amount_paid, voided_at, deleted_at))";
  const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Detroit" });
  const shape = (r) => {
    const { dumpster_trailers: t, jobs: j, id, ...rest } = r;
    const inv = (j?.invoices ?? []).find((i) => !i.voided_at && !i.deleted_at);
    return { rental_id: id, ...rest, late: r.status === "out" && r.pickup_date < today(), trailer: t, customer: j?.customers ?? null, address: j?.address ?? null, job_status: j?.status ?? null, invoice: inv ? { id: inv.id, number: inv.invoice_number, status: inv.status, total: inv.total, amount_paid: inv.amount_paid } : null };
  };
  const one = async (id) => {
    const { data, error } = await dbc.from("dumpster_rentals").select(SEL).eq("id", id).single();
    return error ? fail("db_error", error.message) : ok(shape(data));
  };
  const find = async (ref) => {
    const q = dbc.from("dumpster_rentals").select("id");
    const { data, error } = /^[0-9a-f-]{36}$/i.test(ref) ? await q.eq("id", ref).maybeSingle() : await q.eq("rental_number", "D-" + ref.replace(/^d-?/i, "")).maybeSingle();
    if (error) return { err: fail("db_error", error.message) };
    return data ? { id: data.id } : { err: fail("not_found", `No dumpster rental ${ref}`) };
  };
  // Trailer by id or name; a name that matches more than one is refused, never guessed.
  const findTrailer = async (ref) => {
    const { data, error } = await dbc.from("dumpster_trailers").select("*").order("created_at");
    if (error) return { err: fail("db_error", error.message) };
    const t = ref.trim().toLowerCase();
    const exact = data.filter((x) => x.id === ref || x.name.toLowerCase() === t);
    const hit = exact.length ? exact : data.filter((x) => x.status !== "retired" && x.name.toLowerCase().includes(t));
    return hit.length === 1 ? { row: hit[0] } : { err: fail("not_found", hit.length ? `"${ref}" matches ${hit.map((x) => x.name).join(", ")}. Say which one.` : `No trailer "${ref}"`) };
  };
  const step = async (ref, p_step, p) => {
    const f = await find(ref); if (f.err) return f.err;
    const { error } = await dbc.rpc("dumpster_step", { p_id: f.id, p_step, p });
    return error ? fail("dumpster_error", error.message) : one(f.id);
  };
  const REF = external_exports.string().describe("Rental number or id, e.g. D-1001");
  const TRAILER = external_exports.string().describe("Trailer name or id, e.g. Trailer 1");
  const money = external_exports.number().min(0);

  server.registerTool("list_dumpsters", {
    title: "Dumpster trailers and rentals",
    description: "Every dumpster trailer (up to 5) with where it is now, plus the rentals: booked, out (at a customer), picked_up (full, waiting to be dumped), done, cancelled. Default: rentals that aren't finished. With from and to, also returns which trailers are free for that whole span (drop-off to pickup).",
    inputSchema: { status: external_exports.enum(["booked", "out", "picked_up", "done", "cancelled", "all"]).optional(), rental: REF.optional(), from: D.optional().describe("Drop-off date to check"), to: D.optional().describe("Pickup date to check"), limit: external_exports.number().int().min(1).max(200).default(50) },
    annotations: { readOnlyHint: true }
  }, guarded(async (a) => {
    if (a.rental) { const f = await find(a.rental); return f.err ?? one(f.id); }
    if (!a.from !== !a.to || (a.from && a.to <= a.from)) return fail("invalid_input", "Give both from and to, with to after from.");
    let q = dbc.from("dumpster_rentals").select(SEL).order("drop_date", { ascending: false }).limit(a.limit ?? 50);
    if (!a.status) q = q.in("status", ["booked", "out", "picked_up"]); else if (a.status !== "all") q = q.eq("status", a.status);
    const [{ data: trailers, error: e1 }, { data: held, error: e2 }, { data: rows, error: e3 }] = await Promise.all([
      dbc.from("dumpster_trailers").select("*").neq("status", "retired").order("created_at"),
      dbc.from("dumpster_rentals").select("trailer_id, rental_number, status, drop_date, pickup_date").in("status", ["booked", "out", "picked_up"]), q]);
    const e = e1 ?? e2 ?? e3; if (e) return fail("db_error", e.message);
    const t0 = today();
    const free = (t) => t.status === "active" && !held.some((h) => h.trailer_id === t.id && ((h.drop_date < a.to && a.from < h.pickup_date) || (h.status !== "booked" && a.from <= t0)));
    return ok({ trailers: trailers.map((t) => { const h = held.find((x) => x.trailer_id === t.id && x.status !== "booked"); return { ...t, now: t.status === "shop" ? "in the shop" : h ? `${h.status} on ${h.rental_number}` : "home" }; }), ...(a.from ? { free_for_dates: trailers.filter(free).map((t) => t.name) } : {}), count: rows.length, rentals: rows.map(shape) });
  }));

  server.registerTool("book_dumpster", {
    title: "Book a dumpster trailer",
    description: "Books a trailer and creates the linked job at the price given. Refuses dates that overlap another booking of the same trailer. Give customer_id (from find_customer), or customer_name and phone for someone new. Confirm customer, address, trailer, dates and price with Mico first. Sends nothing to the customer.",
    inputSchema: { customer_id: external_exports.string().uuid().optional(), customer_name: external_exports.string().optional(), customer_phone: external_exports.string().optional(), address: external_exports.string().min(5), trailer: TRAILER, drop_date: D, drop_time: external_exports.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional().describe("24-hour HH:MM Detroit, default 18:00"), pickup_date: D, price: external_exports.number().positive(), extra_day_fee: money.optional().describe("Per day past the pickup date"), debris: external_exports.string().optional(), notes: external_exports.string().optional().describe("Internal only") }
  }, guarded(async (a) => {
    const t = await findTrailer(a.trailer); if (t.err) return t.err;
    const { trailer, ...p } = a;
    const { data, error } = await dbc.rpc("dumpster_book", { p: { ...p, trailer_id: t.row.id } });
    return error ? fail("dumpster_error", error.message) : one(data.id);
  }));

  server.registerTool("update_dumpster_rental", {
    title: "Change a dumpster rental",
    description: "Move dates, switch trailer, or change price, extra-day fee or notes. Once it's dropped off, only the pickup date, price, fee and notes can change. The price is locked once an invoice exists.",
    inputSchema: { rental: REF, trailer: TRAILER.optional(), drop_date: D.optional(), pickup_date: D.optional(), price: external_exports.number().positive().optional(), extra_day_fee: money.optional(), notes: external_exports.string().optional() }
  }, guarded(async (a) => {
    const { rental, trailer, ...p } = a;
    if (trailer) { const t = await findTrailer(trailer); if (t.err) return t.err; p.trailer_id = t.row.id; }
    return step(rental, "edit", p);
  }));

  server.registerTool("dumpster_step", {
    title: "Move a dumpster rental along",
    description: "Record what happened: drop (left at the customer), pickup (brought back full; extra_charge for late days), dump (emptied, trailer free again; completes the job, drafts its invoice, and logs the dump ticket when dump_cost is given), undo (back one step from out or picked_up), cancel (booked rentals only). When a pickup is late and has an extra-day fee, ask Mico whether to charge it.",
    inputSchema: { rental: REF, step: external_exports.enum(["drop", "pickup", "dump", "undo", "cancel"]), on: D.optional().describe("Default today"), extra_charge: money.optional(), dump_cost: money.optional(), dump_site: external_exports.string().optional(), weight_lbs: external_exports.number().positive().optional() }
  }, guarded(async (a) => {
    const { rental, step: s, ...p } = a;
    return step(rental, s, p);
  }));

  server.registerTool("save_dumpster_trailer", {
    title: "Add or edit a dumpster trailer",
    description: "Without trailer: adds one (5 at most, retired ones don't count). With trailer: changes its name, size, load limit, notes or status (active, shop, retired).",
    inputSchema: { trailer: TRAILER.optional(), name: external_exports.string().min(1).optional(), capacity_cy: external_exports.number().positive().optional(), max_load_lbs: external_exports.number().int().positive().optional(), status: external_exports.enum(["active", "shop", "retired"]).optional(), notes: external_exports.string().optional() }
  }, guarded(async (a) => {
    const { trailer, ...row } = a;
    if (!trailer && !row.name) return fail("invalid_input", "Give the new trailer a name.");
    const t = trailer ? await findTrailer(trailer) : null; if (t?.err) return t.err;
    if (t && row.status === "retired") {
      const { count, error } = await dbc.from("dumpster_rentals").select("id", { count: "exact", head: true }).eq("trailer_id", t.row.id).in("status", ["booked", "out", "picked_up"]);
      if (error) return fail("db_error", error.message);
      if (count) return fail("in_use", `${t.row.name} has ${count} unfinished rental(s). Finish or move them first.`);
    }
    const tb = dbc.from("dumpster_trailers");
    const { data, error } = await (t ? tb.update(row).eq("id", t.row.id) : tb.insert(row)).select("*").single();
    return error ? fail("db_error", error.message) : ok(data);
  }));
}
__name(registerDumpsterTools, "registerDumpsterTools");
