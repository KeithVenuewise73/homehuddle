// Retired. The earlier version showed the start of the Stripe secret key to
// anyone who opened its address. It was a one-time setup check.
Deno.serve(() => new Response('Gone', { status: 410 }));
