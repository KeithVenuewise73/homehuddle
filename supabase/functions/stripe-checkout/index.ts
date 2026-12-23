// ============================================================================
// Edge Function: stripe-checkout  (web Founder / Standard checkout)
// ----------------------------------------------------------------------------
//   • Only an active member of the family (with edit rights) can start checkout.
//   • Founder: $4.99/month, billed today, no trial. The slot is RESERVED here,
//     atomically, against the shared 100-family pool (founder_config), so two
//     people cannot both take the last one.
//   • Standard: $9.99/month with a 14-day trial, first subscription only.
// Prices resolve by Stripe lookup key, with a pinned id as fallback.
// ============================================================================
import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { createClient } from 'jsr:@supabase/supabase-js@2';

const STRIPE_SECRET    = Deno.env.get('STRIPE_SECRET_KEY')!;
const SUPABASE_URL     = Deno.env.get('SUPABASE_URL')!;
const SUPABASE_SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

const FOUNDING_LOOKUP_KEY = Deno.env.get('STRIPE_FOUNDING_LOOKUP_KEY') ?? 'founding_member_monthly';
const STANDARD_LOOKUP_KEY = Deno.env.get('STRIPE_STANDARD_LOOKUP_KEY') ?? 'standard_monthly';
const PRICE_FOUNDING_FALLBACK = Deno.env.get('STRIPE_FOUNDING_PRICE_ID') ?? 'price_1TliAoPqdDGv5YmHOF88NED9'; // $4.99
const PRICE_STANDARD_FALLBACK = Deno.env.get('STRIPE_STANDARD_PRICE_ID') ?? 'price_1TliApPqdDGv5YmHcxaaDG1J'; // $9.99
const TRIAL_DAYS = 14;
const SITE_URL = 'https://venuewise.net';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, apikey',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', ...CORS } });
}

async function stripePost(path: string, params: Record<string, string>) {
  const res = await fetch(`https://api.stripe.com/v1/${path}`, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${STRIPE_SECRET}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString(),
  });
  return res.json();
}

async function resolvePrice(lookupKey: string, fallbackId: string): Promise<string> {
  try {
    const res = await fetch(`https://api.stripe.com/v1/prices?lookup_keys[]=${encodeURIComponent(lookupKey)}&active=true&limit=1`,
      { headers: { 'Authorization': `Bearer ${STRIPE_SECRET}` } });
    const data = await res.json();
    if (data?.data?.[0]?.id) return data.data[0].id;
  } catch (_e) { /* fall through */ }
  return fallbackId;
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
  const authHeader = req.headers.get('Authorization');
  if (!authHeader) return json({ error: 'Unauthorized' }, 401);

  const sb = createClient(SUPABASE_URL, SUPABASE_SERVICE);
  const { data: { user }, error: authErr } = await sb.auth.getUser(authHeader.replace('Bearer ', ''));
  if (authErr || !user) return json({ error: 'Unauthorized' }, 401);

  const body = await req.json().catch(() => ({}));
  const family_id = body?.family_id;
  if (!family_id) return json({ error: 'family_id required' }, 400);

  const { data: person } = await sb.from('people').select('id').eq('auth_user_id', user.id).maybeSingle();
  if (!person) return json({ error: 'Person not found' }, 404);

  const { data: access } = await sb.from('family_access').select('can_edit')
    .eq('person_id', person.id).eq('family_id', family_id).eq('status', 'active').limit(1);
  if (!access?.[0]?.can_edit) return json({ error: 'Not allowed for this family' }, 403);

  // Any source: a family already paying through Apple must not be charged twice.
  const { data: rows, error: rowsErr } = await sb.from('subscriptions')
    .select('source, stripe_customer_id, stripe_subscription_id, status')
    .eq('family_id', family_id).eq('product', 'homehuddle');
  if (rowsErr) return json({ error: 'Could not check the current subscription' }, 500);
  // past_due still has a live subscription: fix the card in the portal, do not buy a second one.
  if ((rows ?? []).some((r: { status: string }) => ['active', 'trialing', 'past_due'].includes(r.status))) {
    return json({ error: 'Already subscribed' }, 400);
  }
  const existing = (rows ?? []).find((r: { source: string }) => r.source === 'stripe');

  // True only if this family now holds a Founder slot (new, or one it already had).
  const { data: reserved, error: reserveErr } = await sb.rpc('reserve_founder_slot',
    { p_family_id: family_id, p_product: 'homehuddle', p_source: 'stripe', p_ref: null });
  if (reserveErr) return json({ error: 'Could not check Founder availability' }, 500);
  const isFounding = reserved === true;

  const priceId = isFounding
    ? await resolvePrice(FOUNDING_LOOKUP_KEY, PRICE_FOUNDING_FALLBACK)
    : await resolvePrice(STANDARD_LOOKUP_KEY, PRICE_STANDARD_FALLBACK);

  let customerId = existing?.stripe_customer_id;
  if (!customerId) {
    const { data: family } = await sb.from('families').select('family_name, email').eq('id', family_id).maybeSingle();
    const customer = await stripePost('customers', {
      email: family?.email || '', name: family?.family_name || '',
      'metadata[family_id]': family_id, 'metadata[person_id]': person.id,
    });
    customerId = customer.id;
  }
  if (!customerId) return json({ error: 'Failed to create billing customer' }, 500);

  const trialDays = !isFounding && !existing?.stripe_subscription_id ? TRIAL_DAYS : 0;
  const params: Record<string, string> = {
    customer: customerId, mode: 'subscription',
    'line_items[0][price]': priceId, 'line_items[0][quantity]': '1',
    'metadata[family_id]': family_id,
    'subscription_data[metadata][family_id]': family_id,
    'subscription_data[metadata][founding]': isFounding ? 'true' : 'false',
    success_url: `${SITE_URL}/homehuddle/calendar.html?checkout=success`,
    cancel_url: `${SITE_URL}/homehuddle/join.html?checkout=cancelled`,
    'payment_method_types[0]': 'card',
    // Abandoned checkouts expire quickly so their Founder reservation is released.
    expires_at: String(Math.floor(Date.now() / 1000) + 60 * 60),
  };
  if (trialDays) params['subscription_data[trial_period_days]'] = String(trialDays);

  const session = await stripePost('checkout/sessions', params);
  if (!session.url) return json({ error: 'Failed to create checkout session' }, 500);

  const { error: saveErr } = await sb.from('subscriptions').upsert({
    family_id, product: 'homehuddle', source: 'stripe',
    stripe_customer_id: customerId, stripe_price_id: priceId,
    status: 'incomplete', founder: isFounding, updated_at: new Date().toISOString(),
  }, { onConflict: 'family_id,product,source' });
  if (saveErr) return json({ error: 'Could not record the checkout' }, 500);

  return json({ url: session.url, price_tier: isFounding ? 'founding' : 'standard', trial_days: trialDays });
});
