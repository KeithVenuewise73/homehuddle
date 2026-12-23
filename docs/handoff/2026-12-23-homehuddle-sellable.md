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
