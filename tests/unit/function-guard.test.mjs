// Run: node --experimental-strip-types --test tests/unit/function-guard.test.mjs
import "./edge-stub.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const FUNCTIONS = ["sync-schedules", "send-notifications", "hyper-action", "super-processor"];
const DISABLED = ["smart-task", "smart-function"];
const ENV = {
  SUPABASE_URL: "https://project.test",
  SUPABASE_ANON_KEY: "anon",
  SERVICE_ROLE_KEY: "the-service-key",
  VAPID_PUBLIC_KEY: "pub",
  VAPID_PRIVATE_KEY: "priv",
};
const jwt = (role) => `x.${Buffer.from(JSON.stringify({ role })).toString("base64url")}.sig`;

let handler;
globalThis.Deno = {
  serve: (fn) => (handler = fn),
  env: { get: (k) => ENV[k], toObject: () => ({ ...ENV }) },
};

async function load(name) {
  handler = undefined;
  await import(`../../supabase/functions/${name}/index.ts?${Math.random()}`);
  return handler;
}

// A fake Supabase auth: one signed-in parent; no other token is genuine.
function world(rows = {}) {
  globalThis.__db = [];
  globalThis.__rows = rows;
  const outbound = [];
  globalThis.fetch = async (url, init = {}) => {
    const auth = init.headers?.authorization ?? init.headers?.Authorization ?? "";
    if (String(url).includes("/auth/v1/admin/users")) return new Response("{}", { status: 401 });
    if (String(url).includes("/rpc/current_family_emails")) {
      return auth === `Bearer ${jwt("authenticated")}`
        ? Response.json(["parent@example.test"])
        : new Response("{}", { status: 401 });
    }
    outbound.push(String(url));
    return Response.json({});
  };
  return { db: globalThis.__db, outbound };
}

const request = (token, body = {}) =>
  new Request("https://project.test/functions/v1/x", {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });

const ATTACK = {
  email: "victim@example.test", title: "t", body: "b", type: "test", family_name: "f",
  to_phone: "5550000000", sent_by: "victim@example.test", calendar_url: "https://evil.test/",
};

for (const name of FUNCTIONS) {
  test(`${name} refuses the public key, no key, and a forged service token`, async () => {
    const fn = await load(name);
    for (const token of ["", jwt("anon"), jwt("service_role")]) {
      const w = world();
      const res = await fn(request(token, ATTACK));
      assert.equal(res.status, 401, `${name} with ${token || "no token"}`);
      assert.deepEqual(w.db, [], "no database access");
      assert.deepEqual(w.outbound, [], "nothing sent");
    }
  });

  test(`${name} carries the same guard`, () => {
    const read = (p) => readFileSync(new URL(`../../supabase/functions/${p}`, import.meta.url), "utf8");
    assert.equal(read(`${name}/guard.mjs`), read("_shared/guard.mjs"));
  });
}

for (const name of DISABLED) {
  test(`${name} does nothing for anyone`, async () => {
    const fn = await load(name);
    for (const token of ["", jwt("anon"), jwt("authenticated"), "the-service-key"]) {
      const w = world();
      assert.equal((await fn(request(token, ATTACK))).status, 410);
      assert.deepEqual([w.db, w.outbound], [[], []]);
    }
  });
}

for (const name of ["send-notifications", "hyper-action"]) {
  test(`${name} is closed to signed-in users too`, async () => {
    const fn = await load(name);
    world();
    assert.equal((await fn(request(jwt("authenticated"), ATTACK))).status, 401);
  });
  test(`${name} still works for the project's own key`, async () => {
    const fn = await load(name);
    world();
    assert.notEqual((await fn(request("the-service-key", ATTACK))).status, 401);
  });
}

const FEED = { id: "1", family_name: "Test", kid_name: "Kid", email: "parent@example.test", platform: "p", ical_url: "", is_active: true };

test("the scheduled sync gets the full report its cleanup job reads", async () => {
  const fn = await load("sync-schedules");
  const w = world({ feeds: [FEED] });
  const data = await (await fn(request("the-service-key"))).json();
  assert.equal(data.feeds[0].kid, "Kid");
  assert.ok(!w.db.some(([t, m]) => t === "feeds" && m === "in"), "every family is synced");
});

test("a signed-in parent syncs only their own feeds and learns no names", async () => {
  const fn = await load("sync-schedules");
  const w = world({ feeds: [FEED] });
  const res = await fn(request(jwt("authenticated")));
  const data = await res.json();
  assert.equal(res.status, 200);
  assert.deepEqual(Object.keys(data).sort(), ["feeds_loaded", "timestamp", "total_upserted"]);
  assert.ok(w.db.some(([t, m, col, v]) => t === "feeds" && m === "in" && col === "email" && v[0] === "parent@example.test"));
  assert.ok(!w.db.some(([t]) => t === "reminders"), "global reminders are not triggered");
});

test("a parent may invite only as themselves and only with a venuewise.net link", async () => {
  const fn = await load("super-processor");
  const base = { to_phone: "5550000000", family_name: "Test", sent_by: "parent@example.test", calendar_url: "https://venuewise.net/c" };
  for (const bad of [{ sent_by: "other@example.test" }, { calendar_url: "https://evil.test/" }, { calendar_url: "https://venuewise.net/c\nhttps://evil.test" }, { family_name: "Win at evil.test" }, { kid_name: "see http://x" }]) {
    const w = world();
    assert.equal((await fn(request(jwt("authenticated"), { ...base, ...bad }))).status, 401);
    assert.deepEqual(w.outbound, []);
  }
  world();
  assert.notEqual((await fn(request(jwt("authenticated"), base))).status, 401);
});
