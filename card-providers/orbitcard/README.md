# Orbitcard provider (independent module)

Two APIs on the same base URL + HMAC signing, kept in this one folder
(one provider = one module, per the independence contract):

1. **Open API V1** (`Orbitcard-Open-API-V1.md`) — the actual card platform:
   stored-value card products, card issuing, funding, transactions.
2. **Subscription API V1** (`orbitcard-subscription-api-v1.md`) — GPT
   subscription forwarding using your own Orbitcard card + target Session.

This folder imports nothing from `stripe/` or any other provider.

## Open API — what it can do

| Area | Endpoints | Scope |
| --- | --- | --- |
| Account | `getAccountBalance` | `account:read` |
| Products | `getProductCode` → `product_code`, `bin`, `network`, `issuing_area`, `remaining_open_card_num`, `min_initial_amount`, `min_retained_balance` | `products:read` |
| Issuing | `createCard` (1 or batch 2–20, idempotent), `getCardList`, `cardDetail` | `cards:create`, `cards:read` |
| Sensitive | `cardDetail` with `reveal_sensitive=true` (single card only, audited, no-cache) | + `cards:sensitive` |
| Manage | `freezeCard` (`ACTIVE`=unfreeze / `CANCELLED`=freeze), `deleteCard` (irreversible) | `cards:manage` |
| Funding | `rechargeCard`, `refundCard` (single or batch 1–20, idempotent) | `cards:fund` |
| Data | `cardTransaction` (Authorization/Settlement/Refund/Reversal/Chargeback), `getCardFlow` (recharge/refund ledger) | `transactions:read` |

Amounts are decimal strings (`"100.00"`). All writes need an
`Idempotency-Key` (8–128 bytes, part of the signature). 401 can also mean
**IP whitelist** mismatch — production needs a fixed egress IP.

## Subscription API — summary

Plans `gpt-go/plus/pro-5x/pro-20x/pro-25x` + credit packs; service fee
only on upstream `succeeded` (`success_debit_v1`, example 0.15 USDT);
max 5 concurrent processing orders; captcha via `getSubscription`
(`stage: awaiting_captcha` + `captcha.url`); judge by
`subscription_succeeded`, not local status.

## Status

Client + CLI cover both APIs; signing tests pass locally (dummy keys).
Awaiting the operator's API Key for read-only联调. All write paths require
explicit `--yes` in the CLI and stay disabled until read-only checks pass.

## Setup

1. Create an API Key in the Orbitcard console with least-privilege scopes.
   For read-only联调: `account:read`, `products:read`, `cards:read`,
   `transactions:read`, `subscriptions:read`. Add `cards:create`,
   `cards:fund`, `cards:manage`, `cards:sensitive`, `subscriptions:create`
   only when enabling those writes. Secret shows **once** — if an earlier
   key was pasted into the login email box, rotate it first.
2. Export (never in code/chat):

   ```
   export ORBITCARD_API_KEY="oc_live_..."
   export ORBITCARD_API_SECRET="..."
   ```

3. Read-only联调 in order:

   ```
   cd ~/workspace/card-providers/orbitcard
   python3 cli.py balance
   python3 cli.py products     # issuing_area / BIN / inventory / minimums decide fit
   python3 cli.py cards
   python3 cli.py plans
   python3 cli.py regions --plan gpt-plus
   ```

## Cutover

Flip this provider's enable flag OFF → new cards/orders stop routing
here. In-flight items poll this provider only. Revoke the API Key and
withdraw card balances to fully sever. Other providers unaffected.
