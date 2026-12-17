// OrbitCard provider (2026-10-28, docs/plans/orbitcard): error meanings, the regions answer without prices,
// createSubscription's own long timeout, and getSubscription never handing on the returned session.
import { afterAll, expect, test } from "bun:test";
import { classifyOrbit, ORBITCARD_SUBSCRIBE_TIMEOUT_MS, orbit, parsePaymentRegions, subscribeTimeoutMs } from "../src/providers/orbitcard";
import { isUncertainError } from "../src/plugins/types";

let delayMs = 0;
const fake = Bun.serve({
  port: 0,
  idleTimeout: 120,
  async fetch(req) {
    const path = new URL(req.url).pathname;
    if (path.endsWith("/createSubscription")) {
      await Bun.sleep(delayMs);
      return Response.json({ code: 0, msg: "ok", data: { task_no: "SUB-1", status: "running" } }, { status: 201 });
    }
    if (path.endsWith("/getSubscription")) {
      return Response.json({ code: 0, msg: "ok", data: { task_no: "SUB-1", status: "processing", stage: "awaiting_captcha", captcha: { id: "cap_9", status: "pending", url: "https://v.example/x#access=t", expires_at: "2030-01-01T00:00:00Z" }, session: { accessToken: "NEWEST" }, subscription_succeeded: null } });
    }
    return Response.json({ code: 404 }, { status: 404 });
  },
});
afterAll(() => fake.stop(true));
const c = () => ({ apiKey: "k", secret: "s", baseUrl: `http://127.0.0.1:${fake.port}` });

test("error meanings: only 59005 blames the card; 59016 / 59018-unknown / 5xx / timeouts never do", () => {
  expect(classifyOrbit({ ok: false, httpStatus: 200, code: 59016 })).toBe("busy");
  expect(classifyOrbit({ ok: false, httpStatus: 502, code: 59018, submissionOutcome: "unknown" })).toBe("unknown");
  expect(classifyOrbit({ ok: false, httpStatus: 200, code: 59018 })).toBe("unknown");
  expect(classifyOrbit({ ok: false, httpStatus: 400, code: 59018, submissionOutcome: "rejected" })).toBe("rejected");
  expect(classifyOrbit({ ok: false, httpStatus: 401 })).toBe("auth");
  expect(classifyOrbit({ ok: false, httpStatus: 403 })).toBe("auth");
  expect(classifyOrbit({ ok: false, httpStatus: 429 })).toBe("rate");
  expect(classifyOrbit({ ok: false, error: "network: timeout" })).toBe("unknown");
  expect(classifyOrbit({ ok: false, httpStatus: 500 })).toBe("unknown");
  expect(classifyOrbit({ ok: false, httpStatus: 200, code: 59001 })).toBe("paused");
  expect(classifyOrbit({ ok: false, httpStatus: 200, code: 59013 })).toBe("paused");
  expect(classifyOrbit({ ok: false, httpStatus: 200, code: 59004 })).toBe("session");
  expect(classifyOrbit({ ok: false, httpStatus: 400, code: 59018, submissionOutcome: "rejected", upstreamCode: "40027" })).toBe("session");
  expect(classifyOrbit({ ok: false, httpStatus: 200, code: 59005 })).toBe("card");
  // the shared helper used by the other adapters: a 59018 is unclear unless "rejected"
  expect(isUncertainError("api code 59018")).toBe(true);
  expect(isUncertainError("http 502 code 59018 unknown")).toBe(true);
  expect(isUncertainError("api code 59018 rejected")).toBe(false);
  expect(isUncertainError("api code 59016")).toBe(false);
});

test("the regions answer is codes only (no prices)", () => {
  expect(parsePaymentRegions({ plan_type: "gpt-plus", payment_regions: [{ code: "PH", default: true }, { code: "us", default: false }, { code: "" }] })).toEqual([{ code: "PH", isDefault: true }, { code: "US", isDefault: false }]);
  expect(parsePaymentRegions({ regions: [{ region_code: "PH", price: 10 }] })).toEqual([]);
});

test("createSubscription waits at least 90 s by default: a 35-second answer is accepted, not unclear", async () => {
  expect(ORBITCARD_SUBSCRIBE_TIMEOUT_MS).toBeGreaterThanOrEqual(90_000);
  expect(subscribeTimeoutMs()).toBeGreaterThanOrEqual(90_000);
  delayMs = 35_000;
  const x = await orbit.createSubscription(c(), { clientOrderNo: "O-1", planType: "gpt-plus", cardId: 1, sessionJson: { accessToken: "t" }, idem: "idem-12345678" });
  expect(x.kind).toBe("ok");
  expect(x.taskNo).toBe("SUB-1");
}, 60_000);

test("getSubscription drops the returned session; the captcha link is only handed back in memory", async () => {
  const x = await orbit.getSubscription(c(), "SUB-1");
  expect(JSON.stringify(x)).not.toContain("NEWEST");
  expect(x.captcha).toEqual({ id: "cap_9", status: "pending", url: "https://v.example/x#access=t", expiresAt: "2030-01-01T00:00:00Z" });
  expect(x.stage).toBe("awaiting_captcha");
});
