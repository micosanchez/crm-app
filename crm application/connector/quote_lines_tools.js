// Connector v3.4.0: itemized quotes (migration 0074). Quotes can carry several line items
// (title, description, quantity x unit price) and discounts (fixed $ or percent, on the whole
// quote or one line, with a customer-facing label). The database computes every total
// (save_estimate_lines / doc_totals); totals sent by a caller are never trusted.
// create_quote / update_quote / duplicate_quote keep their existing behaviour for one-line
// calls (total + job_title) and gain line_items[] + discounts[]. Internal cost data never
// goes on a quote line or discount label.
var QL_LINE_IN = external_exports.object({
  title: external_exports.string().min(1).describe("Line title the customer sees, e.g. 'TV disposal fee (4 TVs)'"),
  description: external_exports.string().optional().describe("Optional sentence or two under the line, sentence case"),
  quantity: external_exports.number().positive().default(1),
  unit_price: external_exports.number().min(0).describe("Price per unit in dollars. Line total = quantity x unit_price, rounded to cents")
});
var QL_DISCOUNT_IN = external_exports.object({
  label: external_exports.string().min(1).describe("Customer-facing label, e.g. 'TV disposal fee waived'"),
  kind: external_exports.enum(["fixed", "percent"]).default("fixed").describe("fixed = dollars off; percent = percent off"),
  value: external_exports.number().positive().describe("Dollars off (fixed) or percent off (percent, 100 max)"),
  line: external_exports.number().int().min(1).optional().describe("1-based line number this discount applies to; leave out for the whole quote")
});
var QL_RULE = "Internal cost data (dump fee, fuel, helper labor, margin, internal notes) NEVER goes in a line title, line description or discount label: those are all customer-facing.";
var QL_LINES_DESC = "line_items[]: one entry per line the customer sees (title, optional description, quantity, unit_price). discounts[]: label + kind (fixed|percent) + value, with line = 1-based line number for a line-level discount or no line for the whole quote. The CRM computes subtotal, discount total and final total on the server; a discount that would push a line or the total below $0 is rejected.";

function qlParse(res) {
  try { return JSON.parse(res?.content?.[0]?.text ?? "null"); } catch { return null; }
}
function qlMoney(n) {
  return "$" + Number(n || 0).toFixed(2);
}
/** Customer-facing breakdown for send_quote; "" for a one-line quote (message unchanged). */
async function sjhcQuoteBreakdown(dbc, estimateId, mode) {
  try {
    const { data, error } = await dbc.rpc("estimate_lines", { p_estimate_id: estimateId });
    if (error || !data || !data.itemized) return "";
    const rows = [];
    for (const l of data.line_items ?? []) {
      const q = Number(l.quantity);
      rows.push(`${l.title}${q !== 1 ? ` (${q} x ${qlMoney(l.unit_price)})` : ""}: ${qlMoney(l.line_total)}`);
      for (const d of (data.discounts ?? []).filter((x) => x.line === l.line && Number(x.amount) > 0)) rows.push(`  ${d.label}: -${qlMoney(d.amount)}`);
    }
    rows.push(`Subtotal: ${qlMoney(data.subtotal)}`);
    for (const d of (data.discounts ?? []).filter((x) => !x.line && Number(x.amount) > 0)) rows.push(`${d.label}: -${qlMoney(d.amount)}`);
    rows.push(`Total: ${qlMoney(data.total)}`);
    const NL = String.fromCharCode(10);
    return mode === "sms" ? NL + NL + rows.join(NL) + NL + NL : rows.join(NL) + NL + NL;
  } catch {
    return "";
  }
}

function registerQuoteLineTools(server, dbc, env) {
  const tools = server._registeredTools ?? {};
  const toItems = (lines) => lines.map((l) => ({ title: l.title, description: l.description ?? null, quantity: l.quantity ?? 1, unit_price: l.unit_price }));
  const toDiscounts = (ds) => (ds ?? []).map((d) => ({ label: d.label, kind: d.kind ?? "fixed", value: d.value, line: d.line ?? null }));
  /** Strict check of the math in the database before anything is written. */
  const checkMath = async (lines, discounts) => {
    const { data, error } = await dbc.rpc("doc_totals", {
      p_items: lines.map((l, i) => ({ key: String(i + 1), quantity: l.quantity ?? 1, unit_price: l.unit_price })),
      p_discounts: (discounts ?? []).map((d) => ({ kind: d.kind ?? "fixed", value: d.value, item_key: d.line ? String(d.line) : null })),
      p_strict: true
    });
    return error ? { error: error.message } : { totals: data };
  };
  const findQuote = async (a) => {
    if (!a.quote_id && a.quote_number === void 0) return null;
    let q = dbc.from("estimates").select("id,estimate_number,status,itemized,total,line_item,description,signed_at,public_token").is("deleted_at", null);
    q = a.quote_id ? q.eq("id", a.quote_id) : q.eq("estimate_number", a.quote_number);
    const { data } = await q.maybeSingle();
    return data;
  };
  const currentLines = async (q) => {
    if (!q.itemized) return { lines: [{ title: q.line_item ?? "Junk removal", description: q.description ?? void 0, quantity: 1, unit_price: Number(q.total) }], discounts: [] };
    const { data } = await dbc.rpc("estimate_lines", { p_estimate_id: q.id });
    return {
      lines: (data?.line_items ?? []).map((l) => ({ title: l.title, description: l.description ?? void 0, quantity: Number(l.quantity), unit_price: Number(l.unit_price) })),
      discounts: (data?.discounts ?? []).map((d) => ({ label: d.label, kind: d.kind, value: Number(d.value), line: d.line ?? void 0 }))
    };
  };
  const saveLines = async (id, lines, discounts) => {
    const { data, error } = await dbc.rpc("save_estimate_lines", { p_estimate_id: id, p_items: toItems(lines), p_discounts: toDiscounts(discounts) });
    return error ? { error: error.message } : { lines: data };
  };
  const linesOut = (l) => ({ itemized: true, line_items: l.line_items, discounts: l.discounts, subtotal: Number(l.subtotal), discount_total: Number(l.discount_total), total: Number(l.total) });
  const shapeOf = (t) => t.inputSchema?.shape ?? t.inputSchema?._def?.shape?.() ?? null;

  // ---- create_quote ----
  const cq = tools["create_quote"];
  const cqShape = cq && shapeOf(cq);
  if (cq && cqShape) {
    const orig = cq.handler;
    cq.update({
      description: "Write a customer-facing quote (an 'estimate' in the CRM) for Sanchez Junk & Haul Co. Give either customer_id (from find_customer) or new_customer to create one inline. One-line quote: job_title + job_description + total. Itemized quote: line_items[] (and optional discounts[]) instead of total. " + QL_LINES_DESC + " " + QL_RULE + " Returns the quote number, lines, totals, and the customer's signing link.",
      paramsSchema: {
        ...cqShape,
        total: external_exports.number().positive().optional().describe("Total in dollars for a one-line quote, e.g. 375. Leave out when you pass line_items: the CRM computes it"),
        line_items: external_exports.array(QL_LINE_IN).min(1).max(50).optional().describe("Itemized quote lines, in display order"),
        discounts: external_exports.array(QL_DISCOUNT_IN).max(20).optional().describe("Discounts shown to the customer as negative lines with their labels")
      },
      callback: async (a, extra) => {
        try {
          const itemized = (a.line_items?.length ?? 0) > 0 || (a.discounts?.length ?? 0) > 0;
          if (!itemized) {
            if (a.total === void 0) return fail("bad_input", "Pass total for a one-line quote, or line_items[] for an itemized one.");
            return await orig(a, extra);
          }
          let lines = a.line_items;
          if (!lines?.length) {
            if (a.total === void 0) return fail("bad_input", "Discounts need line_items[], or a total for a single line.");
            const split = a.description ? splitDesc(a.description) : { title: null, body: null };
            lines = [{ title: a.job_title ?? split.title ?? "Junk removal", description: a.job_description ?? split.body ?? void 0, quantity: 1, unit_price: a.total }];
          }
          const m = await checkMath(lines, a.discounts);
          if (m.error) return fail("bad_input", m.error);
          if (!(Number(m.totals.total) > 0)) return fail("bad_input", "The total after discounts must be more than $0.");
          const res = await orig({ ...a, line_items: void 0, discounts: void 0, description: void 0, job_title: lines[0].title, job_description: lines[0].description ?? a.job_description, total: Number(m.totals.total) }, extra);
          const j = qlParse(res);
          if (!j?.ok) return res;
          const s = await saveLines(j.data.quote_id, lines, a.discounts);
          if (s.error) return fail("lines_not_saved", `Quote #${j.data.quote_number} was created as one line at $${m.totals.total}, but its lines didn't save: ${s.error}. Fix it with update_quote line_items.`, { quote_id: j.data.quote_id });
          return ok({ ...j.data, job_title: lines[0].title, job_description: lines[0].description ?? null, ...linesOut(s.lines) });
        } catch (e) {
          return fail("internal_error", e?.message ?? String(e));
        }
      }
    });
  }

  // ---- update_quote ----
  const uq = tools["update_quote"];
  const uqShape = uq && shapeOf(uq);
  if (uq && uqShape) {
    const orig = uq.handler;
    uq.update({
      description: "Edit a quote's lines, discounts, title, description, price, validity, terms, internal notes, schedule, or customer. Works on drafts and sent quotes (an accepted quote is locked to its signed record: duplicate it instead). " + QL_LINES_DESC + " Passing line_items replaces all lines; passing discounts replaces all discounts (discounts: [] removes them; leaving discounts out keeps the current ones). total alone turns an itemized quote back into one line at that price. " + QL_RULE,
      paramsSchema: {
        ...uqShape,
        line_items: external_exports.array(QL_LINE_IN).min(1).max(50).optional().describe("Replace the quote's lines (display order)"),
        discounts: external_exports.array(QL_DISCOUNT_IN).max(20).optional().describe("Replace the quote's discounts; [] removes them")
      },
      callback: async (a, extra) => {
        try {
          const touchesLines = a.line_items !== void 0 || a.discounts !== void 0;
          const q = await findQuote(a);
          if (!touchesLines && !(q?.itemized)) return await orig(a, extra);
          if (!q) return fail("not_found", "No quote with that id/number.");
          const { quote_id, quote_number, line_items, discounts, total, job_title, job_description, ...rest } = a;
          if (!touchesLines && total !== void 0) {
            // itemized -> one line at the given price
            if (q.signed_at || !["draft", "sent"].includes(q.status)) return fail("locked", `Quote #${q.estimate_number} is ${q.status}; duplicate it to change the price.`);
            const { error } = await dbc.rpc("flatten_estimate", { p_estimate_id: q.id, p_total: total });
            if (error) return fail("db_error", error.message);
            return await orig({ quote_id: q.id, total, job_title, job_description, ...rest }, extra);
          }
          const cur = await currentLines(q);
          const lines = line_items ?? cur.lines;
          if (!line_items && (job_title !== void 0 || job_description !== void 0)) {
            lines[0] = { ...lines[0], title: job_title ?? lines[0].title, description: job_description ?? lines[0].description };
          }
          const ds = discounts ?? cur.discounts;
          const m = await checkMath(lines, ds);
          if (m.error) return fail("bad_input", m.error);
          const restKeys = Object.keys(rest).filter((k) => rest[k] !== void 0);
          if (restKeys.length) {
            const r = await orig({ quote_id: q.id, ...rest }, extra);
            if (!qlParse(r)?.ok) return r;
          }
          const s = await saveLines(q.id, lines, ds);
          if (s.error) return fail("bad_input", s.error);
          await audit(dbc, "update_quote", "estimates", q.id, { lines: lines.length, discounts: ds.length, total: s.lines.total });
          return ok({ quote_id: q.id, quote_number: q.estimate_number, status: q.status, job_title: lines[0].title, ...linesOut(s.lines), ignored_total: total !== void 0 ? "total is computed from the lines" : void 0, customer_link: `${APP_ORIGIN}/sign/estimate/${q.public_token}` });
        } catch (e) {
          return fail("internal_error", e?.message ?? String(e));
        }
      }
    });
  }

  // ---- duplicate_quote ----
  const dq = tools["duplicate_quote"];
  const dqShape = dq && shapeOf(dq);
  if (dq && dqShape) {
    const orig = dq.handler;
    dq.update({
      description: "Clone an existing quote into a fresh draft for a repeat or revised job: same customer, lines, discounts, title, description, and terms unless overridden. Pass line_items / discounts to change them on the copy; total alone makes the copy a one-line quote at that price. Returns the new quote and its signing link. Set send: true to mark it sent immediately. " + QL_RULE,
      paramsSchema: {
        ...dqShape,
        line_items: external_exports.array(QL_LINE_IN).min(1).max(50).optional().describe("Lines for the copy (replaces the source's)"),
        discounts: external_exports.array(QL_DISCOUNT_IN).max(20).optional().describe("Discounts for the copy (replaces the source's); [] for none")
      },
      callback: async (a, extra) => {
        try {
          const src = await findQuote(a);
          const wantsLines = a.line_items !== void 0 || a.discounts !== void 0;
          if (!wantsLines && !(src?.itemized && a.total === void 0)) return await orig(a, extra);
          let lines = null, ds = null;
          if (wantsLines) {
            const cur = src ? await currentLines(src) : { lines: [], discounts: [] };
            lines = a.line_items ?? cur.lines;
            ds = a.discounts ?? cur.discounts;
            if (!lines.length) return fail("bad_input", "Pass line_items for the copy.");
            const m = await checkMath(lines, ds);
            if (m.error) return fail("bad_input", m.error);
          }
          const res = await orig({ ...a, line_items: void 0, discounts: void 0 }, extra);
          const j = qlParse(res);
          if (!j?.ok) return res;
          let out;
          if (lines) {
            const s = await saveLines(j.data.quote_id, lines, ds);
            if (s.error) return fail("lines_not_saved", `Copy #${j.data.quote_number} was made, but its lines didn't save: ${s.error}`, { quote_id: j.data.quote_id });
            out = s.lines;
          } else {
            const { data, error } = await dbc.rpc("copy_estimate_lines", { p_from: src.id, p_to: j.data.quote_id });
            if (error) return fail("lines_not_saved", `Copy #${j.data.quote_number} was made as one line, but the lines didn't copy: ${error.message}`, { quote_id: j.data.quote_id });
            out = data;
            if (a.job_title !== void 0 || a.job_description !== void 0) {
              const cur = await currentLines({ id: j.data.quote_id, itemized: true });
              cur.lines[0] = { ...cur.lines[0], title: a.job_title ?? cur.lines[0].title, description: a.job_description ?? cur.lines[0].description };
              const s = await saveLines(j.data.quote_id, cur.lines, cur.discounts);
              if (!s.error) out = s.lines;
            }
          }
          return ok({ ...j.data, ...(out ? linesOut(out) : {}) });
        } catch (e) {
          return fail("internal_error", e?.message ?? String(e));
        }
      }
    });
  }

  // ---- send_quote: description only (the message body itself is patched in the bundle) ----
  const sq = tools["send_quote"];
  if (sq) sq.update({ description: "Deliver a quote's signing link to the customer by SMS or email, instead of copy-pasting the link by hand. Itemized quotes list each line, discount (as a negative with its label), subtotal and total in the message. Uses the customer's phone/email on file unless you pass an override. Marks a draft as sent. The message is logged in the notifications outbox." });

  server.registerTool("quote_lines", {
    title: "Quote lines and discounts",
    description: "Read a quote's line items, discounts (with dollar amounts), subtotal, discount total and final total, exactly as the customer sees them. One-line quotes come back as a single line.",
    inputSchema: { quote_id: external_exports.string().uuid().optional(), quote_number: external_exports.number().int().optional() },
    annotations: { readOnlyHint: true }
  }, guarded(async (a) => {
    const q = await findQuote(a);
    if (!q) return fail("not_found", "No quote with that id/number.");
    const { data, error } = await dbc.rpc("estimate_lines", { p_estimate_id: q.id });
    if (error) return fail("db_error", error.message);
    return ok({ ...data, status: q.status, customer_link: `${APP_ORIGIN}/sign/estimate/${q.public_token}` });
  }));

  server.registerTool("discount_report", {
    title: "Discounts given",
    description: "How much is given away in discounts: quotes with discounts (offered, and on won quotes), discounts on paid invoices in the period, and the biggest discount labels. Totals everywhere else (P&L, revenue, win rate, balances) are already after discounts.",
    inputSchema: { from: external_exports.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to: external_exports.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() },
    annotations: { readOnlyHint: true }
  }, guarded(async (a) => {
    const { data, error } = await dbc.rpc("discount_report", { p_from: a.from ?? null, p_to: a.to ?? null });
    if (error) return fail("db_error", error.message);
    return ok(data);
  }));
}
