// HomeHuddle admin API. Every request must carry a signed-in user's token, and that user must be listed in
// public.admin_users. The page is never trusted: authentication and authorization both happen here.
// Plain JavaScript with its outside calls injected, so it is tested with `node --test`.

export const ALLOWED_ORIGINS = ["https://venuewise.net", "https://www.venuewise.net"];

// Columns are listed on purpose. PINs, calendar links and push keys never leave the server.
export const COLUMNS = {
  feeds: "email,family_name,kid_name,sport,platform,team_name,is_active,status,created_at",
  push_subscriptions: "email",
  families: "id,family_name,email,phone,status,created_at",
  family_members: "id,family_id,name,role,is_owner,phone,receives_sms,can_add_events",
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createHandler(deps) {
  return async function handle(req) {
    const origin = req.headers.get("origin") ?? "";
    const cors = {
      "Access-Control-Allow-Origin": ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
      "Access-Control-Allow-Headers": "authorization, apikey, content-type",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      Vary: "Origin",
    };
    const reply = (status, body) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
      });

    if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
    if (req.method !== "POST") return reply(405, { error: "Method not allowed" });

    const token = /^Bearer (.+)$/i.exec(req.headers.get("authorization") ?? "")?.[1];
    if (!token) return reply(401, { error: "Sign in first" });

    try {
      const user = await deps.getUser(token);
      if (!user?.id) return reply(401, { error: "Sign in first" });
      if (!(await deps.isAdmin(user.id))) return reply(403, { error: "This account is not an administrator" });

      const body = await req.json().catch(() => ({}));
      switch (body.action) {
        case "dashboard": {
          const [feeds, pushSubs, families, members] = await Promise.all([
            deps.select("feeds", COLUMNS.feeds),
            deps.select("push_subscriptions", COLUMNS.push_subscriptions),
            deps.select("families", COLUMNS.families),
            deps.select("family_members", COLUMNS.family_members),
          ]);
          return reply(200, { feeds, pushSubs, families, members });
        }
        case "members": {
          if (!UUID.test(body.familyId ?? "")) return reply(400, { error: "Unknown family" });
          return reply(200, {
            members: await deps.select("family_members", COLUMNS.family_members, ["family_id", body.familyId]),
          });
        }
        case "sync": {
          const data = await deps.invoke("sync-schedules", {});
          return reply(200, { total_upserted: data?.total_upserted ?? 0 });
        }
        case "testPush": {
          const email = typeof body.email === "string" ? body.email.trim() : "";
          if (!email || email.length > 254) return reply(400, { error: "Email required" });
          const data = await deps.invoke("send-notifications", { type: "test", email });
          return reply(200, { sent: data?.sent ?? 0 });
        }
        default:
          return reply(400, { error: "Unknown action" });
      }
    } catch (e) {
      console.error("admin-dashboard error:", e);
      return reply(500, { error: "Something went wrong" });
    }
  };
}
