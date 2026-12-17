# Card / Payment Providers — Independent Modules

the operator may use multiple issuing / payment providers over time (Stripe today,
Orbitcard evaluating, others later). Any provider can become unusable or
disappear, so **each provider is a fully independent module that can be
cut off at any time without affecting the others.**

## Independence contract (applies to every provider)

1. **Self-contained folder** — `card-providers/<provider>/` holds its own
   client, CLI, tests, README and `.env.example`. It does **not** import code
   from another provider folder, and no other provider imports from it.
2. **Own secrets, own prefix** — credentials live only in env vars with the
   provider prefix (`ORBITCARD_*`, `STRIPE_*`, …). Never in code, never in
   chat, never shared between providers.
3. **Own state** — provider order/card IDs are stored on the order as
   `provider` + `provider_order_no` (+ `provider_card_id` where relevant).
   No cross-provider foreign keys, no shared balance pool.
4. **Enable flag per provider** — routing new orders to a provider requires
   its explicit enable flag. Default is OFF until read-only联调 passes.
5. **Cutover procedure** — to cut a provider:
   - flip its enable flag OFF (new orders stop routing there),
   - let in-flight orders poll to terminal state on that provider only,
   - revoke/rotate its API keys at the provider,
   - funds at risk are limited to that provider's own cards/balance.
   Other providers keep running unchanged.
6. **No silent fallback** — if a provider fails, orders stay in a visible
   failed/manual state. Never auto-retry the same payment on another
   provider without a new, explicit decision (double-charge risk).

## Registry

Fulfillment is routed **by capability, not by provider** (see
`DISPATCHER.md`): one order can chain two providers, e.g. card issuing
from A + GPT subscription from B. Each provider declares only the
capabilities it actually has.

| Provider | Folder | Capabilities | Status |
| --- | --- | --- | --- |
| Stripe Issuing | `stripe/` | `card_issue`, `card_manage`, `transaction_query` | Live via connector, Issuing API write pending onboarding; manual Dashboard for limit edits |
| Orbitcard | `orbitcard/` | `card_issue`, `card_fund`, `card_manage`, `gpt_subscription`, `transaction_query` | Client written; read-only联调 passed 2026-10-09 (balance 0, no cards yet, US/UK products in stock, GPT fee 0.15 USDT) |
| _template | `_template/` | declare on copy | Copy this to add a new provider |

## Adding a new provider

Copy `_template/`, implement its client inside that folder only, give it its
own env prefix and enable flag, and pass read-only checks
(balance / list / plans or equivalent) before any write path is enabled.
