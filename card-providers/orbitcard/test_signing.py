"""Local signing tests — no network, dummy keys only."""
import hashlib
import hmac

from client import build_canonical, sign


def test_canonical_10_lines():
    body = b"{}"
    canonical = build_canonical(
        api_key="oc_live_test",
        timestamp="1720000000",
        nonce="abc123nonceexample",
        method="POST",
        host="orbitcard.cc",
        path="/api/open/v1/getAccountBalance",
        query="",
        body=body,
        idempotency_key="",
    )
    lines = canonical.split("\n")
    assert len(lines) == 10, lines
    assert lines[0] == "ORBITCARD-HMAC-SHA256-V1"
    assert lines[7] == ""  # empty query line preserved
    assert lines[8] == hashlib.sha256(body).hexdigest()
    assert lines[9] == ""
    # 10th line is empty, so join ends with the separator before it; no extra blank line beyond that
    assert canonical == "\n".join(lines)

    expected_sig = hmac.new(b"test-secret", canonical.encode(), hashlib.sha256).hexdigest()
    assert sign("test-secret", canonical) == expected_sig
    print("canonical ok:", canonical.replace("\n", "\\n"))


def test_idempotency_included():
    canonical = build_canonical(
        api_key="k", timestamp="1", nonce="n1234567890123456",
        method="POST", host="orbitcard.cc", path="/api/open/v1/createSubscription",
        query="", body=b'{"a":1}', idempotency_key="SHOP-001-v1",
    )
    assert canonical.split("\n")[-1] == "SHOP-001-v1"
    print("idempotency ok")


if __name__ == "__main__":
    test_canonical_10_lines()
    test_idempotency_included()
    print("all signing tests passed")
