"""
Orbitcard Open API V1 + Subscription API V1 client (independent provider module).

Implements ORBITCARD-HMAC-SHA256-V1 signing per Orbitcard-Open-API-V1.md.
Secrets are read only from environment variables, never logged.
Full card numbers / CVV are never logged by this client.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import secrets
import time
from dataclasses import dataclass
from typing import Any, Callable, Optional
from urllib.parse import urlparse

import requests


BASE_URL_DEFAULT = "https://orbitcard.cc"


def _sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def build_canonical(
    *,
    api_key: str,
    timestamp: str,
    nonce: str,
    method: str,
    host: str,
    path: str,
    query: str,
    body: bytes,
    idempotency_key: str,
) -> str:
    """Strict 10-line canonical request, no trailing newline."""
    lines = [
        "ORBITCARD-HMAC-SHA256-V1",
        api_key,
        timestamp,
        nonce,
        method.upper(),
        host,
        path,
        query or "",
        _sha256_hex(body),
        idempotency_key or "",
    ]
    return "\n".join(lines)


def sign(secret: str, canonical: str) -> str:
    return hmac.new(secret.encode("utf-8"), canonical.encode("utf-8"), hashlib.sha256).hexdigest()


@dataclass
class OrbitcardError(Exception):
    message: str
    http_status: Optional[int] = None
    code: Any = None
    request_error: Any = None

    def __str__(self) -> str:  # pragma: no cover
        parts = [self.message]
        if self.http_status is not None:
            parts.append(f"http={self.http_status}")
        if self.code is not None:
            parts.append(f"code={self.code}")
        return " ".join(parts)


class OrbitcardClient:
    def __init__(
        self,
        api_key: str,
        secret: str,
        base_url: str = BASE_URL_DEFAULT,
        timeout: int = 30,
        session: Optional[requests.Session] = None,
    ):
        if not api_key:
            raise ValueError("api_key is required")
        if not secret:
            raise ValueError("secret is required")
        self.api_key = api_key
        self._secret = secret
        self.base_url = base_url.rstrip("/")
        parsed = urlparse(self.base_url)
        if parsed.scheme != "https":
            raise ValueError("base_url must be https")
        self._host = parsed.netloc
        self.timeout = timeout
        self._session = session or requests.Session()

    @classmethod
    def from_env(cls) -> "OrbitcardClient":
        api_key = os.environ.get("ORBITCARD_API_KEY", "").strip()
        secret = os.environ.get("ORBITCARD_API_SECRET", "").strip()
        base_url = os.environ.get("ORBITCARD_BASE_URL", BASE_URL_DEFAULT).strip() or BASE_URL_DEFAULT
        if not api_key or not secret:
            raise ValueError(
                "Missing ORBITCARD_API_KEY / ORBITCARD_API_SECRET env vars. "
                "Create an API Key in Orbitcard console and export them; do not put them in code."
            )
        return cls(api_key=api_key, secret=secret, base_url=base_url)

    # --- core request ---
    def _post(self, path: str, body_obj: Any, idempotency_key: Optional[str] = None) -> dict:
        # Serialize once; the exact bytes are signed and sent. Never re-serialize after signing.
        if body_obj is None:
            body_obj = {}
        raw_body = json.dumps(body_obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        # Empty body must be b"{}" per doc example
        if body_obj == {}:
            raw_body = b"{}"

        timestamp = str(int(time.time()))
        nonce = secrets.token_urlsafe(24)  # 32 chars, within 16-128
        canonical = build_canonical(
            api_key=self.api_key,
            timestamp=timestamp,
            nonce=nonce,
            method="POST",
            host=self._host,
            path=path,
            query="",
            body=raw_body,
            idempotency_key=idempotency_key or "",
        )
        signature = sign(self._secret, canonical)

        headers = {
            "Content-Type": "application/json",
            "X-API-Key": self.api_key,
            "X-Timestamp": timestamp,
            "X-Nonce": nonce,
            "X-Signature": signature,
        }
        if idempotency_key:
            headers["Idempotency-Key"] = idempotency_key

        try:
            resp = self._session.post(
                self.base_url + path,
                data=raw_body,
                headers=headers,
                timeout=self.timeout,
            )
        except requests.RequestException as exc:
            raise OrbitcardError(f"network error calling {path}: {exc}") from exc

        # Try parse JSON envelope
        try:
            payload = resp.json()
        except ValueError:
            raise OrbitcardError(
                f"non-JSON response from {path}", http_status=resp.status_code
            )

        if resp.status_code >= 400:
            raise OrbitcardError(
                payload.get("msg") or payload.get("message") or f"HTTP {resp.status_code} from {path}",
                http_status=resp.status_code,
                code=payload.get("code"),
                request_error=payload.get("data", {}).get("request_error") if isinstance(payload.get("data"), dict) else None,
            )

        # Business code check: 0 is ok. Keep payload intact for caller to inspect
        # fee_status / subscription_succeeded etc. Raise only for clearly non-zero here
        # if caller wants raw, use _post_raw. For convenience, return payload.
        return payload

    @staticmethod
    def _check_idempotency(idempotency_key: Optional[str]) -> str:
        if not idempotency_key or not (8 <= len(idempotency_key.encode()) <= 128):
            raise ValueError("Idempotency-Key required, 8-128 bytes")
        return idempotency_key

    # --- account / products (Open API) ---
    def get_account_balance(self) -> dict:
        return self._post("/api/open/v1/getAccountBalance", {})

    def get_product_code(self) -> dict:
        """Scope products:read. Returns available stored-value card products."""
        return self._post("/api/open/v1/getProductCode", {})

    # --- card lifecycle (Open API) ---
    def create_card(
        self,
        *,
        product_code: str,
        amount: str,
        quantity: int = 1,
        idempotency_key: str,
    ) -> dict:
        """Scope cards:create. amount is decimal string e.g. "100.00". quantity 1 or 2-20."""
        if not product_code:
            raise ValueError("product_code required")
        if quantity != 1 and not (2 <= quantity <= 20):
            raise ValueError("quantity must be 1 or 2-20")
        body: dict[str, Any] = {"product_code": product_code, "amount": str(amount), "quantity": quantity}
        return self._post("/api/open/v1/createCard", body, idempotency_key=self._check_idempotency(idempotency_key))

    def card_detail(
        self,
        *,
        card_id: Optional[int] = None,
        card_ids: Optional[list[int]] = None,
        reveal_sensitive: bool = False,
    ) -> dict:
        """Scope cards:read (+ cards:sensitive for full PAN/CVV, single-card only)."""
        if bool(card_id) == bool(card_ids):
            raise ValueError("provide exactly one of card_id or card_ids")
        body: dict[str, Any] = {"reveal_sensitive": bool(reveal_sensitive)}
        if card_id:
            body["card_id"] = card_id
        else:
            if not card_ids or not (1 <= len(card_ids) <= 20):
                raise ValueError("card_ids must be 1-20 items")
            body["card_ids"] = card_ids
        return self._post("/api/open/v1/cardDetail", body)

    def freeze_card(
        self,
        *,
        status: str,
        card_id: Optional[int] = None,
        card_ids: Optional[list[int]] = None,
        idempotency_key: str,
    ) -> dict:
        """Scope cards:manage. status ACTIVE=unfreeze, CANCELLED=freeze (per doc)."""
        if status not in ("ACTIVE", "CANCELLED"):
            raise ValueError("status must be ACTIVE (unfreeze) or CANCELLED (freeze)")
        if bool(card_id) == bool(card_ids):
            raise ValueError("provide exactly one of card_id or card_ids")
        body: dict[str, Any] = {"status": status}
        if card_id:
            body["card_id"] = card_id
        else:
            body["card_ids"] = card_ids
        return self._post("/api/open/v1/freezeCard", body, idempotency_key=self._check_idempotency(idempotency_key))

    def delete_card(
        self,
        *,
        card_id: Optional[int] = None,
        card_ids: Optional[list[int]] = None,
        idempotency_key: str,
    ) -> dict:
        """Scope cards:manage. Irreversible. ACTIVE can delete; CANCELLED must unfreeze first."""
        if bool(card_id) == bool(card_ids):
            raise ValueError("provide exactly one of card_id or card_ids")
        body: dict[str, Any] = {}
        if card_id:
            body["card_id"] = card_id
        else:
            body["card_ids"] = card_ids
        return self._post("/api/open/v1/deleteCard", body, idempotency_key=self._check_idempotency(idempotency_key))

    # --- stored-value funding (Open API) ---
    def recharge_card(
        self,
        *,
        idempotency_key: str,
        card_id: Optional[int] = None,
        amount: Optional[str] = None,
        items: Optional[list[dict]] = None,
    ) -> dict:
        """Scope cards:fund. Single card_id+amount OR batch items[1-20]."""
        if items:
            if not (1 <= len(items) <= 20):
                raise ValueError("items must be 1-20")
            body = {"items": items}
        elif card_id and amount:
            body = {"card_id": card_id, "amount": str(amount)}
        else:
            raise ValueError("provide card_id+amount or items")
        return self._post("/api/open/v1/rechargeCard", body, idempotency_key=self._check_idempotency(idempotency_key))

    def refund_card(
        self,
        *,
        idempotency_key: str,
        card_id: Optional[int] = None,
        amount: Optional[str] = None,
        items: Optional[list[dict]] = None,
    ) -> dict:
        """Scope cards:fund. Path spelling per doc: /refundCard (verify in console)."""
        if items:
            if not (1 <= len(items) <= 20):
                raise ValueError("items must be 1-20")
            body = {"items": items}
        elif card_id and amount:
            body = {"card_id": card_id, "amount": str(amount)}
        else:
            raise ValueError("provide card_id+amount or items")
        return self._post("/api/open/v1/refundCard", body, idempotency_key=self._check_idempotency(idempotency_key))

    # --- transactions (Open API) ---
    def card_transaction(
        self,
        *,
        card_id: Optional[int] = None,
        page: int = 1,
        page_size: int = 20,
        transaction_type: Optional[str] = None,
        status: Optional[str] = None,
        merchant: Optional[str] = None,
        start_time: Optional[str] = None,
        end_time: Optional[str] = None,
    ) -> dict:
        """Scope transactions:read."""
        body: dict[str, Any] = {"page": page, "page_size": page_size}
        if card_id:
            body["card_id"] = card_id
        if transaction_type:
            body["transaction_type"] = transaction_type
        if status:
            body["status"] = status
        if merchant:
            body["merchant"] = merchant
        if start_time:
            body["start_time"] = start_time
        if end_time:
            body["end_time"] = end_time
        return self._post("/api/open/v1/cardTransaction", body)

    def get_card_flow(self, *, card_id: int, type: str, page: int = 1, page_size: int = 20) -> dict:
        """Scope transactions:read. type recharge|refund — platform ledger, not consumption."""
        if type.lower() not in ("recharge", "refund"):
            raise ValueError("type must be recharge or refund")
        return self._post("/api/open/v1/getCardFlow", {"card_id": card_id, "type": type, "page": page, "page_size": page_size})

    # --- subscription APIs ---

    def get_subscription_plans(self) -> dict:
        return self._post("/api/open/v1/getSubscriptionPlans", {})

    def get_subscription_catalog(self) -> dict:
        return self._post("/api/open/v1/getSubscriptionCatalog", {})

    def get_subscription_payment_regions(self, plan_type: str) -> dict:
        if not plan_type:
            raise ValueError("plan_type required")
        return self._post("/api/open/v1/getSubscriptionPaymentRegions", {"plan_type": plan_type})

    def get_card_list(
        self,
        page: int = 1,
        page_size: int = 20,
        status: Optional[str] = None,
        product_code: Optional[str] = None,
        card_id: Optional[int] = None,
        card_type: Optional[str] = None,
        search: Optional[str] = None,
        start_time: Optional[str] = None,
        end_time: Optional[str] = None,
    ) -> dict:
        """Scope cards:read. Only undeleted stored-value cards, masked by default."""
        body: dict[str, Any] = {"page": page, "page_size": page_size}
        if status:
            body["status"] = status
        if product_code:
            body["product_code"] = product_code
        if card_id:
            body["card_id"] = card_id
        if card_type:
            body["card_type"] = card_type
        if search:
            body["search"] = search
        if start_time:
            body["start_time"] = start_time
        if end_time:
            body["end_time"] = end_time
        return self._post("/api/open/v1/getCardList", body)

    def get_subscription_list(
        self,
        page: int = 1,
        page_size: int = 20,
        status: Optional[str] = None,
        plan_type: Optional[str] = None,
    ) -> dict:
        body: dict[str, Any] = {"page": page, "page_size": page_size}
        if status:
            body["status"] = status
        if plan_type:
            body["plan_type"] = plan_type
        return self._post("/api/open/v1/getSubscriptionList", body)

    def get_subscription(
        self,
        task_no: Optional[str] = None,
        client_order_no: Optional[str] = None,
        order_id: Optional[str] = None,
    ) -> dict:
        provided = [x for x in [task_no, client_order_no, order_id] if x]
        if len(provided) != 1:
            raise ValueError("get_subscription requires exactly one of task_no, client_order_no, order_id")
        if task_no:
            body = {"task_no": task_no}
        elif client_order_no:
            body = {"client_order_no": client_order_no}
        else:
            body = {"orderId": order_id}
        return self._post("/api/open/v1/getSubscription", body)

    # --- write API ---
    def create_subscription(
        self,
        *,
        client_order_no: str,
        plan_type: str,
        card_id: int,
        session_json: dict,
        authorized: bool = True,
        payment_region: Optional[str] = None,
        max_service_fee: Optional[str] = None,
        idempotency_key: str,
    ) -> dict:
        if not client_order_no or len(client_order_no.encode()) > 128:
            raise ValueError("client_order_no required, max 128 bytes")
        if not idempotency_key or not (8 <= len(idempotency_key.encode()) <= 128):
            raise ValueError("Idempotency-Key required, 8-128 bytes")
        if authorized is not True:
            raise ValueError("authorized must be true (customer authorization required)")
        if not isinstance(session_json, dict) or not session_json:
            raise ValueError("session_json must be a non-empty dict (full target account session)")

        body: dict[str, Any] = {
            "client_order_no": client_order_no,
            "plan_type": plan_type,
            "card_id": card_id,
            "session_json": session_json,
            "authorized": True,
        }
        if payment_region:
            body["payment_region"] = payment_region
        if max_service_fee is not None:
            body["max_service_fee"] = str(max_service_fee)

        return self._post("/api/open/v1/createSubscription", body, idempotency_key=idempotency_key)

    # --- polling helper ---
    def poll_subscription(
        self,
        *,
        task_no: Optional[str] = None,
        client_order_no: Optional[str] = None,
        order_id: Optional[str] = None,
        timeout_seconds: int = 15 * 60,
        initial_interval: float = 5.0,
        on_captcha: Optional[Callable[[dict], None]] = None,
        on_update: Optional[Callable[[dict], None]] = None,
    ) -> dict:
        """
        Poll getSubscription until succeeded/failed or timeout.
        - Never re-creates an order to solve captcha.
        - When stage == awaiting_captcha and captcha.status == pending,
          calls on_captcha(data) so caller can surface captcha.url to user/staff.
        - Respects Retry-After / request_error.retry_after_seconds if present.
        Returns final payload (caller must judge by subscription_succeeded).
        """
        deadline = time.time() + timeout_seconds
        interval = max(5.0, initial_interval)
        last_payload: Optional[dict] = None
        seen_captcha_ids: set[str] = set()

        while True:
            payload = self.get_subscription(
                task_no=task_no, client_order_no=client_order_no, order_id=order_id
            )
            last_payload = payload
            if on_update:
                on_update(payload)

            data = payload.get("data") or {}
            stage = data.get("stage")
            captcha = data.get("captcha") or {}
            captcha_id = captcha.get("id")
            if stage == "awaiting_captcha" and captcha.get("status") == "pending" and captcha_id:
                if captcha_id not in seen_captcha_ids:
                    seen_captcha_ids.add(captcha_id)
                    if on_captcha:
                        on_captcha(data)

            status = data.get("status") or data.get("task_status")
            succeeded = data.get("subscription_succeeded")
            if succeeded is True or status == "succeeded":
                return payload
            if succeeded is False or status == "failed":
                return payload

            if time.time() >= deadline:
                return payload

            # backoff: respect retry_after if present
            wait = interval
            req_err = data.get("request_error") or payload.get("request_error") or {}
            if isinstance(req_err, dict) and req_err.get("retry_after_seconds"):
                try:
                    wait = max(wait, float(req_err["retry_after_seconds"]))
                except (TypeError, ValueError):
                    pass
            time.sleep(wait)
            # gentle increase capped at 30s per doc guidance (2/5/10/30)
            interval = min(30.0, interval * 1.5 if interval < 10 else interval)
