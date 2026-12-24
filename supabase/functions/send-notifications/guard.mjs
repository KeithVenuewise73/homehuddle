// Server-side authorisation for HomeHuddle edge functions.
// The website's public key identifies the project, not a person, so it grants nothing here.
// Kept identical in every function folder; tests/unit/function-guard.test.mjs enforces that.

export const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

export function bearer(req) {
  const header = req.headers.get("authorization") || "";
  return /^Bearer\s+/i.test(header) ? header.replace(/^Bearer\s+/i, "").trim() : "";
}

// Unverified read, used only to skip pointless lookups. Supabase verifies the token below.
function claimedRole(token) {
  try {
    return JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).role;
  } catch {
    return null;
  }
}

/** True only for the project's own secret key (scheduled jobs and other functions). */
export async function isService(req, env, fetchImpl = fetch) {
  const token = bearer(req);
  if (!token) return false;
  if ([env.SERVICE_ROLE_KEY, env.SUPABASE_SERVICE_ROLE_KEY].some((k) => k && k === token)) return true;
  if (claimedRole(token) !== "service_role" && !token.startsWith("sb_secret_")) return false;
  // Only a genuine secret key can call the admin API, so this proves the signature.
  const res = await fetchImpl(`${env.SUPABASE_URL}/auth/v1/admin/users?page=1&per_page=1`, {
    headers: { apikey: token, authorization: `Bearer ${token}` },
  });
  return res.ok;
}

/** The family email addresses the signed-in person belongs to. Empty for anyone else. */
export async function familyEmails(req, env, fetchImpl = fetch) {
  const token = bearer(req);
  if (!token || claimedRole(token) !== "authenticated") return [];
  const res = await fetchImpl(`${env.SUPABASE_URL}/rest/v1/rpc/current_family_emails`, {
    method: "POST",
    headers: {
      apikey: env.SUPABASE_ANON_KEY,
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: "{}",
  });
  if (!res.ok) return [];
  const data = await res.json();
  return Array.isArray(data) ? data.filter((x) => typeof x === "string" && x) : [];
}

export function refuse() {
  return new Response(JSON.stringify({ error: "Not authorised" }), {
    status: 401,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}
