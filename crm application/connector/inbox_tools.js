// src/tools/inbox.ts — Quo inbox + automations (2026-12-01, connector v2.8.0).
// Reads only. The CRM's /api/webhooks/quo writes every text and missed call into `messages`;
// the hourly /api/cron/follow-ups sends quote follow-ups and review requests (logged in `notifications`)
// and keeps the Quo webhook connected (logged in `integration_runs`, source 'quo').
function inboxPhone(raw) {
  const d = String(raw ?? "").replace(/\D/g, "");
  const ten = d.length === 11 && d.startsWith("1") ? d.slice(1) : d;
  return /^\d{10}$/.test(ten) ? `+1${ten}` : null;
}
__name(inboxPhone, "inboxPhone");

function registerInboxTools(server, dbc, env) {
  server.registerTool("list_conversations", {
    title: "List inbox conversations",
    description: "Text and missed-call conversations on the business line (Quo), newest first, one row per phone: who it is (customer or lead), the last message, its direction, and how many inbound messages are unread. unread_only=true lists only conversations waiting on a reply. Empty until the CRM's Quo connection has delivered its first event.",
    inputSchema: { unread_only: external_exports.boolean().default(false), limit: external_exports.number().int().min(1).max(100).default(25) },
    annotations: { readOnlyHint: true }
  }, guarded(async (a) => {
    const { data, error } = await dbc.from("messages")
      .select("phone, channel, direction, body, created_at, read_at, customer_id, lead_id, customers(name), leads(name)")
      .not("phone", "is", null).order("created_at", { ascending: false }).limit(500);
    if (error) return fail("db_error", error.message);
    const threads = new Map();
    for (const m of data ?? []) {
      let t = threads.get(m.phone);
      if (!t) {
        t = { phone: m.phone, name: m.customers?.name ?? m.leads?.name ?? null, customer_id: m.customer_id, lead_id: m.lead_id,
          last_at: m.created_at, last_direction: m.direction, last_channel: m.channel, last_message: m.body, unread: 0 };
        threads.set(m.phone, t);
      }
      if (m.direction === "inbound" && !m.read_at) t.unread++;
    }
    let rows = Array.from(threads.values());
    if (a.unread_only) rows = rows.filter((t) => t.unread > 0);
    return ok({ conversations: rows.slice(0, a.limit ?? 25), total: rows.length, note: "Built from the newest 500 messages." });
  }));

  server.registerTool("get_conversation", {
    title: "Read one conversation",
    description: "Every text and missed call with one phone number on the business line, oldest first. mark_read=true marks the inbound messages read, the same as opening the thread in the CRM inbox. Reply with send_text.",
    inputSchema: { phone: external_exports.string().describe("Customer or lead phone, any format"), limit: external_exports.number().int().min(1).max(200).default(50), mark_read: external_exports.boolean().default(false) }
  }, guarded(async (a) => {
    const phone = inboxPhone(a.phone);
    if (!phone) return fail("bad_phone", `Not a US phone number: ${a.phone}`);
    const { data, error } = await dbc.from("messages")
      .select("id, channel, direction, body, status, created_at, read_at, customer_id, lead_id")
      .eq("phone", phone).order("created_at", { ascending: false }).limit(a.limit ?? 50);
    if (error) return fail("db_error", error.message);
    let marked = 0;
    if (a.mark_read) {
      const { data: upd, error: e2 } = await dbc.from("messages").update({ read_at: new Date().toISOString() })
        .eq("phone", phone).eq("direction", "inbound").is("read_at", null).select("id");
      if (e2) return fail("db_error", e2.message);
      marked = (upd ?? []).length;
    }
    return ok({ phone, messages: (data ?? []).reverse(), marked_read: marked });
  }));

  server.registerTool("automation_status", {
    title: "Text automations status",
    description: "What the CRM's text automations did over the last N days: quote follow-ups, review requests and missed-call text-backs that went out or failed (texts held back by quiet hours, opt-outs, the cooldown or the daily cap are retried next hour and not logged), and the Quo connection's latest hourly check (webhook created, auto-reply webhook retired, errors). Use it to answer 'did the follow-ups go out' or 'is the inbox connected'.",
    inputSchema: { days: external_exports.number().int().min(1).max(60).default(7) },
    annotations: { readOnlyHint: true }
  }, guarded(async (a) => {
    const since = new Date(Date.now() - (a.days ?? 7) * 864e5).toISOString();
    const [{ data: notes, error }, { data: runs }, { count: inbound }] = await Promise.all([
      dbc.from("notifications").select("event, status, recipient, error, entity_kind, entity_id, created_at")
        .in("event", ["sms:quote_followup", "sms:review_request", "sms:missed_call"]).gte("created_at", since)
        .order("created_at", { ascending: false }).limit(200),
      dbc.from("integration_runs").select("status, finished_at, notes, errors").eq("source", "quo")
        .order("finished_at", { ascending: false }).limit(3),
      dbc.from("messages").select("id", { count: "exact", head: true }).eq("direction", "inbound").gte("created_at", since)
    ]);
    if (error) return fail("db_error", error.message);
    const summary = {};
    for (const n of notes ?? []) {
      const k = n.event.replace("sms:", "");
      summary[k] ??= {};
      summary[k][n.status] = (summary[k][n.status] ?? 0) + 1;
    }
    const parse = (s) => { try { return JSON.parse(s); } catch { return s; } };
    return ok({
      since, summary, recent: (notes ?? []).slice(0, 25), inbound_messages: inbound ?? 0,
      quo_connection: (runs ?? []).map((r) => ({ status: r.status, at: r.finished_at, detail: r.notes ? parse(r.notes) : null, errors: r.errors }))
    });
  }));
}
__name(registerInboxTools, "registerInboxTools");
