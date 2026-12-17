# Stripe Issuing provider (independent module)

Existing Stripe Issuing business (秦组 card group, daily reconciliation).
Kept independent from Orbitcard and any future provider: its connector,
keys, cardholders and limits live only under Stripe, and cutting Stripe
would not touch the Orbitcard module (and vice versa).

- Status: Issuing data readable via OAuth connector; direct Issuing API
  write pending the operator completing Issuing onboarding in Stripe Dashboard.
- Limit edits today: manual Dashboard steps (cards 9378 / 7868 pending).
- Secrets: Stripe keys via connector / Secure Vault only, `STRIPE_*` prefix.
- Cutover: disable Stripe routing flag, revoke keys, cards/balance are
  Stripe-side only.
