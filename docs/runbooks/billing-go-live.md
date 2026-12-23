# HomeHuddle billing: go-live

Prices: Founding $4.99/month (first 100 families, billed at sign-up, no trial).
Standard $9.99/month, 14-day trial on a family's first subscription.

The functions in `supabase/functions/` replace deployed code. Merging this repo
publishes the web pages only; the functions need their own deploy.

Order:

1. Deploy `stripe-webhook` (JWT verification OFF), then `stripe-checkout` and
   `stripe-portal` (JWT verification ON), then `stripe-secret-check` (stub).
2. In Stripe, add `checkout.session.expired` to the webhook endpoint's events.
   Without it an abandoned checkout keeps one of the 100 Founding spots.
3. Merge, so the pages match what checkout charges.
4. One real sign-up, then cancel and refund it. Confirm the family sees the
   calendar, "Manage Subscription" opens, and cancelling is reflected.

Tests: `node --test tests/billing/*.mjs` (fake database and fake Stripe; the
functions have not been run under Deno or against Stripe).
