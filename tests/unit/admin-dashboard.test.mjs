import assert from "node:assert/strict";
import test from "node:test";

import { COLUMNS, createHandler } from "../../supabase/functions/admin-dashboard/handler.mjs";

const calls = [];
const handler = createHandler({
  getUser: async (t) => (t === "admin" ? { id: "a" } : t === "member" ? { id: "m" } : null),
  isAdmin: async (id) => id === "a",
  select: async (...a) => (calls.push(a), []),
  invoke: async (name, body) => (calls.push([name, body]), { total_upserted: 3, sent: 1, feeds: [{ kid: "x" }] }),
});
const ask = (token, body, method = "POST") =>
  handler(
    new Request("https://x/admin-dashboard", {
      method,
      headers: { origin: "https://evil.example", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
    }),
  );

test("refuses no token, a bad token and a signed-in non-admin, touching no data", async () => {
  calls.length = 0;
  assert.equal((await ask(undefined, { action: "dashboard" })).status, 401);
  assert.equal((await ask("forged", { action: "dashboard" })).status, 401);
  for (const action of ["dashboard", "members", "sync", "testPush"])
    assert.equal((await ask("member", { action })).status, 403);
  assert.equal(calls.length, 0);
});

test("gives an admin the listed columns only", async () => {
  calls.length = 0;
  assert.equal((await ask("admin", { action: "dashboard" })).status, 200);
  assert.equal(calls.length, 4);
  for (const c of Object.values(COLUMNS)) assert.doesNotMatch(c, /\bpin\b|ical|keys|\*/);
});

test("validates input and returns only counts from sync", async () => {
  assert.equal((await ask("admin", { action: "members", familyId: "1 or 1=1" })).status, 400);
  assert.equal((await ask("admin", { action: "nope" })).status, 400);
  assert.deepEqual(await (await ask("admin", { action: "sync" })).json(), { total_upserted: 3 });
});

test("does not allow other websites", async () => {
  const res = await ask("admin", undefined, "OPTIONS");
  assert.equal(res.headers.get("access-control-allow-origin"), "https://venuewise.net");
});
