// Deploy with JWT verification ON. See handler.mjs for the rules.
import { createClient } from "jsr:@supabase/supabase-js@2";
import { createHandler } from "./handler.mjs";

const URL_ = Deno.env.get("SUPABASE_URL")!;
const KEY = Deno.env.get("SERVICE_ROLE_KEY") ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const sb = createClient(URL_, KEY, { auth: { persistSession: false } });

Deno.serve(
  createHandler({
    async getUser(token: string) {
      const { data, error } = await sb.auth.getUser(token);
      return error ? null : data.user;
    },
    async isAdmin(userId: string) {
      const { data, error } = await sb.from("admin_users").select("user_id").eq("user_id", userId).limit(1);
      if (error) throw error;
      return data.length === 1;
    },
    async select(table: string, columns: string, eq?: [string, string]) {
      // Paged, so a list longer than the API's row limit is not silently cut off.
      const rows: unknown[] = [];
      for (let from = 0; ; from += 1000) {
        let q = sb.from(table).select(columns).range(from, from + 999);
        if (eq) q = q.eq(eq[0], eq[1]);
        const { data, error } = await q;
        if (error) throw error;
        rows.push(...data);
        if (data.length < 1000) return rows;
      }
    },
    async invoke(name: string, body: unknown) {
      const res = await fetch(`${URL_}/functions/v1/${name}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", apikey: KEY, Authorization: `Bearer ${KEY}` },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(`${name} answered ${res.status}`);
      return await res.json();
    },
  }),
);
