#!/usr/bin/env python3
"""
Orbitcard Open API + Subscription API CLI — independent provider module.
Read-only checks first; every write command requires --yes + Idempotency-Key.

Secrets from env only:
  export ORBITCARD_API_KEY="oc_live_..."
  export ORBITCARD_API_SECRET="..."
  # optional: export ORBITCARD_BASE_URL="https://orbitcard.cc"

Read-only:
  python3 cli.py balance
  python3 cli.py products
  python3 cli.py cards [--status ...] [--product-code ...]
  python3 cli.py card-detail --card-id 42 [--reveal-sensitive --yes]
  python3 cli.py transactions [--card-id 42] [--type Authorization]
  python3 cli.py flow --card-id 42 --type recharge
  python3 cli.py plans
  python3 cli.py regions --plan gpt-plus
  python3 cli.py list --status succeeded --plan gpt-plus
  python3 cli.py get --task-no SUB-...

Writes (all require --yes):
  python3 cli.py create-card --product-code YK537SAVE --amount 100.00 --quantity 3 --idempotency-key ... --yes
  python3 cli.py recharge --card-id 42 --amount 50.00 --idempotency-key ... --yes
  python3 cli.py refund --card-id 42 --amount 20.00 --idempotency-key ... --yes
  python3 cli.py freeze --card-id 42 --status CANCELLED --idempotency-key ... --yes
  python3 cli.py delete-card --card-id 42 --idempotency-key ... --yes
  python3 cli.py create --client-order-no SHOP-001 --plan gpt-plus --card-id 123 --session-file ./session.json --idempotency-key ... --yes
  python3 cli.py poll --task-no SUB-...
"""
from __future__ import annotations

import argparse
import json
import sys

from client import OrbitcardClient, OrbitcardError


def _print(payload: dict) -> None:
    print(json.dumps(payload, ensure_ascii=False, indent=2))


def _require_yes(args) -> bool:
    if not getattr(args, "yes", False):
        print("Refusing write without --yes.", file=sys.stderr)
        return False
    return True


def main(argv=None) -> int:
    p = argparse.ArgumentParser(prog="orbitcard")
    sub = p.add_subparsers(dest="cmd", required=True)

    # account / products
    sub.add_parser("balance")
    sub.add_parser("products")

    # cards read
    pc = sub.add_parser("cards")
    pc.add_argument("--page", type=int, default=1)
    pc.add_argument("--page-size", type=int, default=20)
    pc.add_argument("--status", default=None)
    pc.add_argument("--product-code", default=None)
    pc.add_argument("--card-type", default=None)
    pc.add_argument("--search", default=None)

    pd = sub.add_parser("card-detail")
    pd.add_argument("--card-id", type=int, default=None)
    pd.add_argument("--card-ids", default=None, help="comma-separated 1-20 ids")
    pd.add_argument("--reveal-sensitive", action="store_true")
    pd.add_argument("--yes", action="store_true", help="Required when --reveal-sensitive (audited)")

    pt = sub.add_parser("transactions")
    pt.add_argument("--card-id", type=int, default=None)
    pt.add_argument("--page", type=int, default=1)
    pt.add_argument("--page-size", type=int, default=20)
    pt.add_argument("--type", default=None, dest="tx_type")
    pt.add_argument("--status", default=None)
    pt.add_argument("--merchant", default=None)

    pf = sub.add_parser("flow")
    pf.add_argument("--card-id", type=int, required=True)
    pf.add_argument("--type", required=True, choices=["recharge", "refund"])
    pf.add_argument("--page", type=int, default=1)
    pf.add_argument("--page-size", type=int, default=20)

    # writes: card lifecycle / funding
    pcc = sub.add_parser("create-card")
    pcc.add_argument("--product-code", required=True)
    pcc.add_argument("--amount", required=True)
    pcc.add_argument("--quantity", type=int, default=1)
    pcc.add_argument("--idempotency-key", required=True)
    pcc.add_argument("--yes", action="store_true")

    prc = sub.add_parser("recharge")
    prc.add_argument("--card-id", type=int, required=True)
    prc.add_argument("--amount", required=True)
    prc.add_argument("--idempotency-key", required=True)
    prc.add_argument("--yes", action="store_true")

    prf = sub.add_parser("refund")
    prf.add_argument("--card-id", type=int, required=True)
    prf.add_argument("--amount", required=True)
    prf.add_argument("--idempotency-key", required=True)
    prf.add_argument("--yes", action="store_true")

    pfr = sub.add_parser("freeze")
    pfr.add_argument("--card-id", type=int, required=True)
    pfr.add_argument("--status", required=True, choices=["ACTIVE", "CANCELLED"], help="ACTIVE=unfreeze, CANCELLED=freeze")
    pfr.add_argument("--idempotency-key", required=True)
    pfr.add_argument("--yes", action="store_true")

    pdel = sub.add_parser("delete-card")
    pdel.add_argument("--card-id", type=int, required=True)
    pdel.add_argument("--idempotency-key", required=True)
    pdel.add_argument("--yes", action="store_true")

    # subscriptions
    sub.add_parser("plans")
    sub.add_parser("catalog")
    pr = sub.add_parser("regions")
    pr.add_argument("--plan", required=True)

    pl = sub.add_parser("list")
    pl.add_argument("--page", type=int, default=1)
    pl.add_argument("--page-size", type=int, default=20)
    pl.add_argument("--status", default=None)
    pl.add_argument("--plan", default=None)

    pg = sub.add_parser("get")
    g = pg.add_mutually_exclusive_group(required=True)
    g.add_argument("--task-no"); g.add_argument("--client-order-no"); g.add_argument("--order-id")

    pp = sub.add_parser("poll")
    gp = pp.add_mutually_exclusive_group(required=True)
    gp.add_argument("--task-no"); gp.add_argument("--client-order-no"); gp.add_argument("--order-id")
    pp.add_argument("--timeout", type=int, default=900)

    pcr = sub.add_parser("create")
    pcr.add_argument("--client-order-no", required=True)
    pcr.add_argument("--plan", required=True)
    pcr.add_argument("--region", default=None)
    pcr.add_argument("--card-id", type=int, required=True)
    pcr.add_argument("--session-file", required=True)
    pcr.add_argument("--max-service-fee", default=None)
    pcr.add_argument("--idempotency-key", required=True)
    pcr.add_argument("--yes", action="store_true")

    args = p.parse_args(argv)

    try:
        client = OrbitcardClient.from_env()
    except ValueError as exc:
        print(f"config error: {exc}", file=sys.stderr)
        return 2

    try:
        if args.cmd == "balance":
            _print(client.get_account_balance())
        elif args.cmd == "products":
            _print(client.get_product_code())
        elif args.cmd == "cards":
            _print(client.get_card_list(page=args.page, page_size=args.page_size, status=args.status, product_code=args.product_code, card_type=args.card_type, search=args.search))
        elif args.cmd == "card-detail":
            if args.reveal_sensitive and not args.yes:
                print("Refusing sensitive reveal without --yes (audited read).", file=sys.stderr); return 2
            card_ids = [int(x) for x in args.card_ids.split(",")] if args.card_ids else None
            _print(client.card_detail(card_id=args.card_id, card_ids=card_ids, reveal_sensitive=args.reveal_sensitive))
        elif args.cmd == "transactions":
            _print(client.card_transaction(card_id=args.card_id, page=args.page, page_size=args.page_size, transaction_type=args.tx_type, status=args.status, merchant=args.merchant))
        elif args.cmd == "flow":
            _print(client.get_card_flow(card_id=args.card_id, type=args.type, page=args.page, page_size=args.page_size))
        elif args.cmd == "create-card":
            if not _require_yes(args): return 2
            _print(client.create_card(product_code=args.product_code, amount=args.amount, quantity=args.quantity, idempotency_key=args.idempotency_key))
        elif args.cmd == "recharge":
            if not _require_yes(args): return 2
            _print(client.recharge_card(card_id=args.card_id, amount=args.amount, idempotency_key=args.idempotency_key))
        elif args.cmd == "refund":
            if not _require_yes(args): return 2
            _print(client.refund_card(card_id=args.card_id, amount=args.amount, idempotency_key=args.idempotency_key))
        elif args.cmd == "freeze":
            if not _require_yes(args): return 2
            _print(client.freeze_card(card_id=args.card_id, status=args.status, idempotency_key=args.idempotency_key))
        elif args.cmd == "delete-card":
            if not _require_yes(args): return 2
            _print(client.delete_card(card_id=args.card_id, idempotency_key=args.idempotency_key))
        elif args.cmd == "plans":
            _print(client.get_subscription_plans())
        elif args.cmd == "catalog":
            _print(client.get_subscription_catalog())
        elif args.cmd == "regions":
            _print(client.get_subscription_payment_regions(args.plan))
        elif args.cmd == "list":
            _print(client.get_subscription_list(page=args.page, page_size=args.page_size, status=args.status, plan_type=args.plan))
        elif args.cmd == "get":
            _print(client.get_subscription(task_no=args.task_no, client_order_no=args.client_order_no, order_id=args.order_id))
        elif args.cmd == "poll":
            def on_captcha(data):
                cap = data.get("captcha") or {}
                print(f"[captcha] stage=awaiting_captcha id={cap.get('id')} expires={cap.get('expires_at')}", file=sys.stderr)
                if cap.get("url"):
                    print(f"[captcha] open this URL to verify: {cap['url']}", file=sys.stderr)
            payload = client.poll_subscription(task_no=args.task_no, client_order_no=args.client_order_no, order_id=args.order_id, timeout_seconds=args.timeout, on_captcha=on_captcha)
            _print(payload)
            data = payload.get("data") or {}
            return 0 if data.get("subscription_succeeded") is True else 1
        elif args.cmd == "create":
            if not _require_yes(args): return 2
            with open(args.session_file, "r", encoding="utf-8") as f:
                session_json = json.load(f)
            _print(client.create_subscription(client_order_no=args.client_order_no, plan_type=args.plan, payment_region=args.region, card_id=args.card_id, session_json=session_json, authorized=True, max_service_fee=args.max_service_fee, idempotency_key=args.idempotency_key))
        else:
            p.print_help(); return 2
    except OrbitcardError as exc:
        print(f"orbitcard error: {exc}", file=sys.stderr)
        if exc.request_error:
            print(f"request_error: {exc.request_error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
