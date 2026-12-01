// Connector v3.1.0 (Phase 4): Facebook and Instagram DMs from the CRM inbox. Needs migration 0071.
function registerPhase4Tools(server, dbc, env) {
  server.registerTool("list_dms", {
    title: "List Facebook and Instagram messages",
    description: "Facebook Page and Instagram direct-message conversations in the CRM inbox, newest first, one row per person: name (when Meta shared it), platform, the last message, its direction, and how many inbound messages are unread. thread is the inbox key (fb:<id> or ig:<id>). mark_read=true marks the listed conversations read. Replies are sent from the CRM inbox; Meta only allows a reply within 24 hours of the customer's last message.",
    inputSchema: { unread_only: external_exports.boolean().default(false), limit: external_exports.number().int().min(1).max(100).default(25), mark_read: external_exports.boolean().default(false) },
    annotations: { readOnlyHint: false }
  }, guarded(async (a) => {
    const { data, error } = await dbc.from("messages")
      .select("id, social_id, channel, direction, body, created_at, read_at, customer_id, lead_id, meta")
      .in("channel", ["facebook", "instagram"]).order("created_at", { ascending: false }).limit(500);
    if (error) return fail("db_error", error.message);
    const threads = new Map();
    for (const m of data ?? []) {
      let t = threads.get(m.social_id);
      if (!t) { t = { thread: `${m.channel === "facebook" ? "fb" : "ig"}:${m.social_id}`, platform: m.channel, name: m.meta?.name ?? null, customer_id: m.customer_id, lead_id: m.lead_id, last_at: m.created_at, last_direction: m.direction, last_message: m.body, unread: 0, unread_ids: [] }; threads.set(m.social_id, t); }
      if (!t.name && m.meta?.name) t.name = m.meta.name;
      if (m.direction === "inbound" && !m.read_at) { t.unread++; t.unread_ids.push(m.id); }
    }
    let rows = Array.from(threads.values());
    if (a.unread_only) rows = rows.filter((t) => t.unread > 0);
    rows = rows.slice(0, a.limit ?? 25);
    let marked = 0;
    if (a.mark_read) {
      const ids = rows.flatMap((t) => t.unread_ids);
      if (ids.length) { const { error: e2 } = await dbc.from("messages").update({ read_at: new Date().toISOString() }).in("id", ids); if (e2) return fail("db_error", e2.message); marked = ids.length; }
    }
    return ok({ conversations: rows.map(({ unread_ids, ...t }) => t), marked_read: marked, note: rows.length ? undefined : "No Facebook or Instagram messages yet. They arrive once the Meta app's webhook points at the CRM (Settings > Facebook & Instagram)." });
  }));
}
__name(registerPhase4Tools, "registerPhase4Tools");
