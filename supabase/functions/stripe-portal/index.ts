// ============================================================================
// Edge Function: stripe-portal  (manage / cancel a web subscription)
// Only an active member of the family (with edit rights) can open its portal.
// ============================================================================
import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { createClient } from 'jsr:@supabase/supabase-js@2';

const STRIPE_SECRET    = Deno.env.get('STRIPE_SECRET_KEY')!;
const SUPABASE_URL     = Deno.env.get('SUPABASE_URL')!;
const SUPABASE_SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const RETURN_URL = 'https://venuewise.net/homehuddle/account.html';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, apikey',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', ...CORS } });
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

  const { data: sub } = await sb.from('subscriptions').select('stripe_customer_id')
    .eq('family_id', family_id).eq('product', 'homehuddle').eq('source', 'stripe').maybeSingle();
  if (!sub?.stripe_customer_id) return json({ error: 'No subscription found' }, 404);

  const res = await fetch('https://api.stripe.com/v1/billing_portal/sessions', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${STRIPE_SECRET}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ customer: sub.stripe_customer_id, return_url: RETURN_URL }).toString(),
  });
  const session = await res.json();
  if (!session.url) return json({ error: 'Failed to create portal session' }, 500);
  return json({ url: session.url });
});
