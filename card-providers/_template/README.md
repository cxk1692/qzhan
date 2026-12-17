# New provider template

Copy this folder to `card-providers/<new-provider>/` and implement inside
that folder only:

- `client.py` — provider API client; secrets from env with a provider
  prefix (`<PROVIDER>_API_KEY`, …), never logged.
- `cli.py` — read-only commands first; write commands require an
  explicit `--yes` flag.
- `test_*.py` — signing/auth tests with dummy keys, no network.
- `README.md` — status, setup, fees/limits, cutover steps.
- `.env.example` — placeholder env names only.

Rules: no imports from other provider folders; own enable flag (default
OFF); store provider order IDs as `provider` + `provider_order_no` on the
order; pass read-only联调 before enabling any write path.
