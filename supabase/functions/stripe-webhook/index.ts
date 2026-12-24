// ============================================================================
// Edge Function: stripe-webhook  (web billing → canonical entitlement)
// ----------------------------------------------------------------------------
//   • Purchase records: product='homehuddle', source='stripe'
//     (onConflict family_id,product,source → coexists with Apple rows).
//   • Founder slot: reserved at checkout, granted on the first paid invoice,
//     released if the checkout expires or the subscription never paid.
//   • A failed database write answers 500 so Stripe sends the event again.
//   • Stripe must send: checkout.session.completed, checkout.session.expired,
//     customer.subscription.updated, customer.subscription.deleted,
//     invoice.payment_succeeded, invoice.payment_failed, charge.refunded.
// ============================================================================
import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { createClient } from 'jsr:@supabase/supabase-js@2';

const STRIPE_SECRET         = Deno.env.get('STRIPE_SECRET_KEY')!;
const STRIPE_WEBHOOK_SECRET = Deno.env.get('STRIPE_WEBHOOK_SECRET')!;
const SUPABASE_URL          = Deno.env.get('SUPABASE_URL')!;
const SUPABASE_SERVICE      = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const FOUNDING_PRICE_ID = Deno.env.get('STRIPE_FOUNDING_PRICE_ID') ?? 'price_1TliAoPqdDGv5YmHOF88NED9';
const isFoundingPrice = (id?: string | null): boolean => !!id && id === FOUNDING_PRICE_ID;
const SIGNATURE_TOLERANCE_SECONDS = 300;

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let out = 0;
  for (let i = 0; i < a.length; i++) out |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return out === 0;
}

async function verifyStripeSignature(payload: string, sigHeader: string, secret: string): Promise<boolean> {
  const parts = sigHeader.split(',');
  const ts = parts.find(p => p.startsWith('t='))?.slice(2);
  // Stripe sends several v1 values while a signing secret is being rotated.
  const sigs = parts.filter(p => p.startsWith('v1=')).map(p => p.slice(3));
  if (!ts || sigs.length === 0) return false;
  if (!(Math.abs(Date.now() / 1000 - Number(ts)) <= SIGNATURE_TOLERANCE_SECONDS)) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name:'HMAC', hash:'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${ts}.${payload}`));
  const expected = Array.from(new Uint8Array(mac)).map(b => b.toString(16).padStart(2,'0')).join('');
  return sigs.some(sig => timingSafeEqual(expected, sig));
}

const iso = (seconds?: number | null) => seconds ? new Date(seconds * 1000).toISOString() : null;
// Newer Stripe API versions moved the period onto the subscription item.
const periodEnd = (sub: any) => iso(sub.current_period_end ?? sub.items?.data?.[0]?.current_period_end);

function check(result: { error?: unknown }) {
  if (result?.error) throw new Error('database write failed');
  return result;
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });

  const payload   = await req.text();
  const sigHeader = req.headers.get('stripe-signature') || '';
  if (!(await verifyStripeSignature(payload, sigHeader, STRIPE_WEBHOOK_SECRET))) {
    return new Response('Invalid signature', { status: 400 });
  }

  const event = JSON.parse(payload);
  const sb  = createClient(SUPABASE_URL, SUPABASE_SERVICE, { auth: { persistSession: false } });
  const obj = event.data?.object;

  async function familyByCustomer(customerId: string): Promise<string | null> {
    if (!customerId) return null;
    const { data } = await sb.from('subscriptions')
      .select('family_id').eq('stripe_customer_id', customerId).eq('source', 'stripe')
      .eq('product', 'homehuddle').maybeSingle();
    return data?.family_id ?? null;
  }
  const release = async (fid: string) =>
    check(await sb.rpc('release_founder_slot', { p_family_id: fid, p_product: 'homehuddle' }));

  async function handle() {
    let familyId: string | null = null;

    switch (event.type) {
      case 'checkout.session.completed': {
        familyId = obj.metadata?.family_id ?? null;
        const subscriptionId = obj.subscription;
        if (!subscriptionId) break;
        const subRes = await fetch(`https://api.stripe.com/v1/subscriptions/${subscriptionId}`,
          { headers: { 'Authorization': `Bearer ${STRIPE_SECRET}` } });
        if (!subRes.ok) throw new Error('could not read the subscription');
        const sub = await subRes.json();
        familyId = familyId ?? sub.metadata?.family_id ?? await familyByCustomer(obj.customer);
        if (!familyId) break;
        const priceId = sub.items?.data?.[0]?.price?.id;
        const isFounding = sub.metadata?.founding === 'true' || isFoundingPrice(priceId);

        check(await sb.from('subscriptions').upsert({
          family_id: familyId, product: 'homehuddle', source: 'stripe',
          stripe_customer_id: obj.customer, stripe_subscription_id: subscriptionId, stripe_price_id: priceId,
          status: sub.status,
          trial_end: iso(sub.trial_end), current_period_end: periodEnd(sub),
          cancel_at_period_end: sub.cancel_at_period_end ?? false,
          founder: isFounding, updated_at: new Date().toISOString(),
        }, { onConflict: 'family_id,product,source' }));

        if (isFounding) {
          check(await sb.rpc('reserve_founder_slot',
            { p_family_id: familyId, p_product: 'homehuddle', p_source: 'stripe', p_ref: subscriptionId }));
        }
        break;
      }

      case 'checkout.session.expired': {
        // Abandoned checkout: give the Founder slot back. The row is removed rather
        // than marked released, so the same family can try again later.
        familyId = obj.metadata?.family_id ?? null;
        if (!familyId) break;
        const { data: live } = await sb.from('subscriptions').select('status')
          .eq('family_id', familyId).eq('product', 'homehuddle')
          .in('status', ['active', 'trialing', 'past_due']).limit(1);
        if (live?.length) break;
        check(await sb.from('founder_grants').delete()
          .eq('family_id', familyId).eq('product', 'homehuddle').eq('state', 'reserved'));
        check(await sb.from('subscriptions').update({ founder: false, updated_at: new Date().toISOString() })
          .eq('family_id', familyId).eq('product', 'homehuddle').eq('source', 'stripe').eq('status', 'incomplete'));
        break;
      }

      case 'customer.subscription.updated':
      case 'customer.subscription.deleted': {
        familyId = obj.metadata?.family_id ?? null;
        if (!familyId) break;
        const deleted = event.type === 'customer.subscription.deleted';
        check(await sb.from('subscriptions').update({
          stripe_subscription_id: obj.id, stripe_price_id: obj.items?.data?.[0]?.price?.id,
          status: deleted ? 'canceled' : obj.status,
          trial_end: iso(obj.trial_end), current_period_end: periodEnd(obj),
          cancel_at_period_end: obj.cancel_at_period_end ?? false,
          updated_at: new Date().toISOString(),
        }).eq('family_id', familyId).eq('product', 'homehuddle').eq('source', 'stripe'));
        // Releases a reservation only; a granted (paid) Founder slot is permanent.
        if (deleted) await release(familyId);
        break;
      }

      case 'invoice.payment_failed': {
        familyId = await familyByCustomer(obj.customer);
        check(await sb.from('subscriptions').update({ status: 'past_due', updated_at: new Date().toISOString() })
          .eq('stripe_customer_id', obj.customer).eq('source', 'stripe'));
        break;
      }

      case 'invoice.payment_succeeded': {
        const details = obj.subscription_details ?? obj.parent?.subscription_details;
        familyId = await familyByCustomer(obj.customer) ?? details?.metadata?.family_id ?? null;
        const line = obj.lines?.data?.[0];
        const isPaid = (obj.amount_paid ?? 0) > 0;
        // A $0 trial invoice must not turn a trial into "active".
        if (isPaid) {
          check(await sb.from('subscriptions').update({ status: 'active', updated_at: new Date().toISOString() })
            .eq('stripe_customer_id', obj.customer).eq('source', 'stripe'));
        }
        const isFounding = details?.metadata?.founding === 'true'
          || line?.metadata?.founding === 'true'
          || isFoundingPrice(line?.price?.id ?? line?.pricing?.price_details?.price);
        if (familyId && isFounding && isPaid) {
          check(await sb.rpc('grant_founder_slot', { p_family_id: familyId, p_product: 'homehuddle',
            p_source: 'stripe', p_ref: obj.subscription ?? details?.subscription ?? null }));
        }
        break;
      }

      case 'charge.refunded': {
        familyId = await familyByCustomer(obj.customer);
        break;
      }
    }

    if (familyId) check(await sb.rpc('recompute_entitlement', { p_family_id: familyId, p_product: 'homehuddle' }));
  }

  try {
    await handle();
  } catch (e) {
    console.error(event.type, (e as Error).message);
    return new Response('Processing failed', { status: 500 });
  }
  return new Response(JSON.stringify({ received: true }), { headers: { 'Content-Type': 'application/json' } });
});
