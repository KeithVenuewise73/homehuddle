// Runs the real edge-function source with a fake database and a fake Stripe.
// Run: node --test tests/billing/   (Node 22.13 or newer; no packages needed)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { stripTypeScriptTypes } from 'node:module';

const FOUNDING = 'price_1TliAoPqdDGv5YmHOF88NED9';
const STANDARD = 'price_1TliApPqdDGv5YmHcxaaDG1J';
const SECRET = 'test-signing-secret';

function fakeDb(tables, { slots = 100, fail = null } = {}) {
  tables = { people: [], family_access: [], families: [], subscriptions: [], founder_grants: [], ...tables };
  const rpcCalls = [];
  const from = (name) => {
    const filters = [];
    let op = 'select', value, one = false;
    const run = () => {
      if (fail === name && op !== 'select') return { data: null, error: { message: 'boom' } };
      const match = (r) => filters.every((f) => f(r));
      if (op === 'upsert') {
        const i = tables[name].findIndex((r) => ['family_id', 'product', 'source'].every((k) => r[k] === value[k]));
        if (i < 0) tables[name].push({ ...value }); else Object.assign(tables[name][i], value);
      } else if (op === 'update') tables[name].filter(match).forEach((r) => Object.assign(r, value));
      else if (op === 'delete') tables[name] = tables[name].filter((r) => !match(r));
      const found = tables[name].filter(match);
      return { data: one ? found[0] ?? null : found, error: null };
    };
    const q = {
      select: () => q, limit: () => q,
      eq: (k, v) => (filters.push((r) => r[k] === v), q),
      in: (k, v) => (filters.push((r) => v.includes(r[k])), q),
      update: (v) => ((op = 'update'), (value = v), q),
      upsert: (v) => ((op = 'upsert'), (value = v), q),
      delete: () => ((op = 'delete'), q),
      maybeSingle: () => ((one = true), q),
      then: (resolve, reject) => Promise.resolve(run()).then(resolve, reject),
    };
    return q;
  };
  const rpc = async (fn, args) => {
    rpcCalls.push([fn, args]);
    if (fn !== 'reserve_founder_slot') return { data: null, error: null };
    const mine = tables.founder_grants.find((g) => g.family_id === args.p_family_id);
    if (mine) return { data: mine.state !== 'released', error: null };
    if (tables.founder_grants.length >= slots) return { data: false, error: null };
    tables.founder_grants.push({ family_id: args.p_family_id, product: 'homehuddle', state: 'reserved' });
    return { data: true, error: null };
  };
  const auth = { getUser: async (t) => ({ data: { user: t === 'good' ? { id: 'auth-1' } : null }, error: null }) };
  return { client: { from, rpc, auth }, tables: () => tables, rpcCalls };
}

function load(name, db, stripe = {}) {
  const source = readFileSync(new URL(`../../supabase/functions/${name}/index.ts`, import.meta.url), 'utf8');
  const code = stripTypeScriptTypes(source.replace(/^import .*$/gm, ''));
  let handler;
  const calls = [];
  const env = { STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: SECRET, SUPABASE_URL: 'u', SUPABASE_SERVICE_ROLE_KEY: 'k' };
  const Deno = { env: { get: (k) => env[k] }, serve: (h) => (handler = h) };
  const fetch = async (url, init) => {
    calls.push({ url, params: new URLSearchParams(init?.body ?? '') });
    const path = new URL(url).pathname.replace('/v1/', '');
    const body = path === 'prices' ? { data: [] }
      : path === 'customers' ? { id: 'cus_new' }
      : path.startsWith('subscriptions/') ? stripe.subscription
      : { url: 'https://stripe.test/session' };
    return new Response(JSON.stringify(body));
  };
  new Function('Deno', 'createClient', 'fetch', 'console', code)(Deno, () => db.client, fetch, { error() {} });
  return { handler, calls, session: () => calls.find((c) => c.url.endsWith('/sessions'))?.params };
}

const member = (over = {}) => ({
  people: [{ id: 'p1', auth_user_id: 'auth-1' }],
  family_access: [{ person_id: 'p1', family_id: 'fam', status: 'active', can_edit: true }],
  families: [{ id: 'fam', family_name: 'Test', email: 't@example.test' }],
  ...over,
});
const post = (body, token = 'good') => new Request('http://x', {
  method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(body),
});
const webhook = (event, { at = Math.floor(Date.now() / 1000), secret = SECRET } = {}) => {
  const payload = JSON.stringify(event);
  const sig = createHmac('sha256', secret).update(`${at}.${payload}`).digest('hex');
  return new Request('http://x', { method: 'POST', headers: { 'stripe-signature': `t=${at},v1=${sig}` }, body: payload });
};

test('checkout and portal refuse a family the caller does not belong to', async () => {
  for (const fn of ['stripe-checkout', 'stripe-portal']) {
    const db = fakeDb(member({ subscriptions: [{ family_id: 'other', product: 'homehuddle', source: 'stripe', stripe_customer_id: 'cus_other', status: 'active' }] }));
    const f = load(fn, db);
    const res = await f.handler(post({ family_id: 'other' }));
    assert.equal(res.status, 403, fn);
    assert.equal(f.calls.length, 0, `${fn} must not call Stripe`);
    assert.equal((await f.handler(post({ family_id: 'fam' }, 'bad'))).status, 401, fn);
  }
});

test('founder: $4.99 price, no trial, slot reserved before payment', async () => {
  const db = fakeDb(member());
  const f = load('stripe-checkout', db);
  const out = await (await f.handler(post({ family_id: 'fam' }))).json();
  assert.equal(out.price_tier, 'founding');
  assert.equal(out.trial_days, 0);
  assert.equal(f.session().get('line_items[0][price]'), FOUNDING);
  assert.equal(f.session().get('subscription_data[trial_period_days]'), null);
  assert.equal(db.tables().founder_grants.length, 1);
});

test('the 101st family gets Standard with a 14-day trial', async () => {
  const grants = Array.from({ length: 100 }, (_, i) => ({ family_id: `f${i}`, state: 'granted' }));
  const f = load('stripe-checkout', fakeDb(member({ founder_grants: grants })));
  const out = await (await f.handler(post({ family_id: 'fam' }))).json();
  assert.equal(out.price_tier, 'standard');
  assert.equal(f.session().get('line_items[0][price]'), STANDARD);
  assert.equal(f.session().get('subscription_data[trial_period_days]'), '14');
});

test('no second trial for a returning family', async () => {
  const grants = Array.from({ length: 100 }, (_, i) => ({ family_id: `f${i}`, state: 'granted' }));
  const db = fakeDb(member({ founder_grants: grants, subscriptions: [{ family_id: 'fam', product: 'homehuddle', source: 'stripe', status: 'canceled', stripe_customer_id: 'cus_1', stripe_subscription_id: 'sub_old' }] }));
  const out = await (await load('stripe-checkout', db).handler(post({ family_id: 'fam' }))).json();
  assert.equal(out.trial_days, 0);
});

test('a paying or past-due family cannot buy a second subscription', async () => {
  for (const [status, source] of [['active', 'stripe'], ['past_due', 'stripe'], ['active', 'apple']]) {
    const f = load('stripe-checkout', fakeDb(member({ subscriptions: [{ family_id: 'fam', product: 'homehuddle', source, status }] })));
    assert.equal((await f.handler(post({ family_id: 'fam' }))).status, 400, `${status}/${source}`);
    assert.equal(f.calls.length, 0);
  }
});

test('webhook rejects a wrong or stale signature', async () => {
  const f = load('stripe-webhook', fakeDb({}));
  const event = { type: 'charge.refunded', data: { object: {} } };
  assert.equal((await f.handler(webhook(event, { secret: 'wrong' }))).status, 400);
  assert.equal((await f.handler(webhook(event, { at: Math.floor(Date.now() / 1000) - 3600 }))).status, 400);
  assert.equal((await f.handler(webhook(event))).status, 200);
});

test('an expired checkout frees the founder slot and the family can try again', async () => {
  const db = fakeDb(member());
  const checkout = load('stripe-checkout', db);
  await checkout.handler(post({ family_id: 'fam' }));
  const res = await load('stripe-webhook', db).handler(webhook({ type: 'checkout.session.expired', data: { object: { metadata: { family_id: 'fam' } } } }));
  assert.equal(res.status, 200);
  assert.equal(db.tables().founder_grants.length, 0);
  assert.equal(db.tables().subscriptions[0].founder, false);
  const again = await (await checkout.handler(post({ family_id: 'fam' }))).json();
  assert.equal(again.price_tier, 'founding');
});

test('a paid invoice activates and grants; a $0 trial invoice does neither', async () => {
  const rows = () => [{ family_id: 'fam', product: 'homehuddle', source: 'stripe', stripe_customer_id: 'cus_1', status: 'trialing' }];
  for (const [amount, status, granted] of [[0, 'trialing', false], [499, 'active', true]]) {
    const db = fakeDb({ subscriptions: rows() });
    await load('stripe-webhook', db).handler(webhook({ type: 'invoice.payment_succeeded', data: { object: { customer: 'cus_1', amount_paid: amount, subscription_details: { metadata: { founding: 'true' } } } } }));
    assert.equal(db.tables().subscriptions[0].status, status);
    assert.equal(db.rpcCalls.some(([fn]) => fn === 'grant_founder_slot'), granted);
  }
});

test('a failed database write answers 500 so Stripe retries', async () => {
  const db = fakeDb({ subscriptions: [] }, { fail: 'subscriptions' });
  const f = load('stripe-webhook', db, { subscription: { status: 'active', metadata: { family_id: 'fam' }, items: { data: [{ price: { id: FOUNDING }, current_period_end: 2000000000 }] } } });
  const res = await f.handler(webhook({ type: 'checkout.session.completed', data: { object: { subscription: 'sub_1', customer: 'cus_1', metadata: { family_id: 'fam' } } } }));
  assert.equal(res.status, 500);
});

test('the retired key check reveals nothing', async () => {
  const res = await load('stripe-secret-check', fakeDb({})).handler(new Request('http://x'));
  assert.equal(res.status, 410);
});
