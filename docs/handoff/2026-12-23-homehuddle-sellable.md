# HomeHuddle: getting it sellable (2026-12-23)

Branch `claude/nifty-planck-46epaj`. Nothing live has changed.

Done
- Billing functions brought into the repo and fixed: family membership check on
  checkout and billing portal; Founder spot reserved atomically and released on
  expired checkout; no second subscription or second trial; webhook rejects old
  signatures and retries failed writes; public key-check function retired.
- Pages match checkout: $4.99 Founding (first 100, billed today, no trial),
  $9.99 Standard (14-day trial). Old /join.html redirects to the current form.

Verified: 10 billing tests (fake database, fake Stripe), inline script syntax,
redirect and pricing section in a local browser.

Not verified: under Deno, against Stripe, real sign-up, whether the Stripe key is
test or live, whether terms wording satisfies legal review.

Waiting on approval: deploy and merge, see docs/runbooks/billing-go-live.md.

Still open: admin PIN is written into public pages; 100-family cap counts only
spots reserved through these functions and Apple.

## Update: functions deployed (2026-12-23, approved by Keith)

stripe-webhook v8, stripe-checkout v10, stripe-portal v5, stripe-secret-check v6.
Unauthenticated probes: key check 410, webhook 400 (bad signature), checkout and
portal 200 to OPTIONS and 401 without a token. No signed-in or Stripe flow run.

Still to do: add `checkout.session.expired` in Stripe, merge the pages, one real
sign-up then cancel and refund.

Rollback: redeploy the previous source (checkout v9, webhook v7, portal v4).

## Update: main merged in (2026-12-24)

One conflict, in the old /join.html (kept the redirect). 32 billing and unit tests pass on the merged branch.
**Admin PIN:** #5, since merged to main, moves admin sign-in to a server-side check. I have not verified it is deployed, or that the old PIN is gone from every page.
