// Connector v3.2.0: phone push alerts. Needs migration 0072.
function registerPushTools(server, dbc, env) {
  server.registerTool("push_devices", {
    title: "List phones getting CRM notifications",
    description: "Phones and computers that turned on push notifications in the CRM app (Settings > Notifications): which team member, the device, when it was added, when the last alert reached it, and the last error if one failed. Alerts go out for new leads, inbound texts, missed calls, bookings and owner emails once FF_PUSH is on. Read only; a device is turned on or off from the app itself.",
    inputSchema: {},
    annotations: { readOnlyHint: true }
  }, guarded(async () => {
    const { data, error } = await dbc.from("push_subscriptions").select("id, user_id, device, created_at, last_sent_at, last_error").order("created_at", { ascending: false });
    if (error) return fail("db_error", error.message);
    const ids = [...new Set((data ?? []).map((d) => d.user_id))];
    const { data: users } = ids.length ? await dbc.from("users").select("id, full_name, email").in("id", ids) : { data: [] };
    const who = new Map((users ?? []).map((u) => [u.id, u.full_name || u.email]));
    return ok({ devices: (data ?? []).map((d) => ({ ...d, user: who.get(d.user_id) ?? null })), note: data?.length ? undefined : "No phone has turned on notifications yet. Open the CRM from the Home Screen, then Settings > Notifications > Turn on." });
  }));
}
__name(registerPushTools, "registerPushTools");
