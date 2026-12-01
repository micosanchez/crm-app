// src/tools/phase3.ts — email in the inbox + source report (2026-12-01, connector v3.0.0).
// Email arrives from the Gmail sync script via the CRM's /api/webhooks/email (migration 0070); source_report is the 0070 SQL function.
function registerPhase3Tools(server, dbc, env) {
  server.registerTool("list_emails", {
    title: "List inbox emails",
    description: "Recent business emails in the CRM inbox, newest first: who sent it (customer or lead when matched), subject, the new part of the message, and whether it is unread. Machine mail (receipts, newsletters, no-reply) is never stored. Emails from someone with a phone on file also show in get_conversation for that phone. Reply from Gmail; the CRM does not send email replies.",
    inputSchema: { unread_only: external_exports.boolean().default(false), limit: external_exports.number().int().min(1).max(100).default(25), mark_read: external_exports.boolean().default(false).describe("Mark the listed inbound emails read") },
    annotations: { readOnlyHint: false }
  }, guarded(async (a) => {
    let q = dbc.from("messages").select("id, direction, email, phone, subject, body, created_at, read_at, customer_id, lead_id, customers(name), leads(name), meta")
      .eq("channel", "email").order("created_at", { ascending: false }).limit(a.limit ?? 25);
    if (a.unread_only) q = q.eq("direction", "inbound").is("read_at", null);
    const { data, error } = await q;
    if (error) return fail("db_error", error.message);
    const rows = (data ?? []).map((m) => ({ id: m.id, direction: m.direction, email: m.email, phone: m.phone, name: m.customers?.name ?? m.leads?.name ?? m.meta?.name ?? null,
      customer_id: m.customer_id, lead_id: m.lead_id, subject: m.subject, text: m.body, at: m.created_at, unread: m.direction === "inbound" && !m.read_at }));
    let marked = 0;
    if (a.mark_read) {
      const ids = rows.filter((r) => r.unread).map((r) => r.id);
      if (ids.length) { const { error: e2 } = await dbc.from("messages").update({ read_at: new Date().toISOString() }).in("id", ids); if (e2) return fail("db_error", e2.message); marked = ids.length; }
    }
    return ok({ emails: rows, marked_read: marked, note: rows.length ? undefined : "No email yet. Email shows up once the Gmail sync script is installed (CRM Settings > Email inbox) and FF_EMAIL_INBOX is on." });
  }));

  server.registerTool("source_report", {
    title: "Lead sources, channels and reviews",
    description: "For a date range (default the last 90 days): leads by how they reached us (phone call, text, website form, email...) and by where they heard of us, each with quoted, won, win rate, revenue and median first-reply time; texts, missed calls and emails in and out; and reviews asked for and received by job source, with average rating. Answered calls are not counted (the phone line only reports missed ones). For ad spend and ROI use channel_roi.",
    inputSchema: { from: DATE3.optional().describe("Start date, YYYY-MM-DD (Detroit)"), to: DATE3.optional().describe("End date, YYYY-MM-DD (Detroit)") },
    annotations: { readOnlyHint: true }
  }, guarded((a) => rpc(dbc, "source_report", { p_from: a.from ?? null, p_to: a.to ?? null })));
}
__name(registerPhase3Tools, "registerPhase3Tools");
