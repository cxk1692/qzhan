// A ZovoCard for the tests. It answers in the shapes its API doc shows, keeps its orders the way the doc says (the same client_request_id
// gives the same order back, never a second one), and can be told to answer something else. No test talks to the real one.
export type ZovoCall = { method: string; path: string; key: string; idem: string; body: any };
export type FakeCard = { id: number; number: string; amount: string; status: string; remaining: number };
export type FakeZovoOrder = { id: number; client_request_id: string; plan: string; card_id: number; status: string; [k: string]: unknown };
type Answer = (body: any) => Response | Promise<Response>;

export const ok = (data: unknown, status = 200, msg = "ok") => Response.json({ code: 0, msg, data }, { status });
/** an error as ZovoCard sends it: the HTTP status again as `code`, the words, and an error_code where the doc has one */
export const no = (status: number, errorCode: string, msg: string) => Response.json({ code: status, msg, ...(errorCode ? { error_code: errorCode } : {}) }, { status });

const row = (key: string, label: string, minor: number, more: Record<string, unknown> = {}) =>
  ({ key, product: "gpt", acc_plan_key: key, label, checkout_currency: "PHP", checkout_amount_minor: minor, service_fee_usd_minor: 15, purchasable: true, is_credit: false, sort_order: 1, tier: 1, ...more });
const conf = (label: string, minor: number, more: Record<string, unknown> = {}) =>
  ({ label, currency: "PHP", enabled: true, serviceFeeUsdMinor: 15, expectedAmountMinor: minor, minAmountMinor: Math.round(minor * 0.9), maxAmountMinor: Math.round(minor * 1.12), ...more });
/** what `GET /gpt-direct/plans` says: three memberships on sale, and four rows a shop can't sell */
export const PLANS = {
  version: 2,
  plans: { go: conf("Go", 26786), plus: conf("Plus", 98214), pro_50x: conf("Pro 50x", 2900893, { maxAmountMinor: undefined }), pro_5x: conf("Pro 5x", 554464), pro_20x_renew: conf("Pro 20x 续费", 0), credit250: conf("Codex 250", 56500), pro_20x: conf("Pro 20x", 892857, { enabled: false }) },
  registry: [
    row("plus", "Plus", 98214, { sort_order: 20 }), row("go", "Go", 26786, { sort_order: 10 }), row("pro_50x", "Pro 50x", 2900893, { sort_order: 60 }),
    row("pro_5x", "Pro 5x", 554464, { purchasable: false }), row("pro_20x", "Pro 20x", 892857), row("credit250", "Codex 250", 56500, { is_credit: true, requires_active_subscription: true }),
    row("pro_20x_renew", "Pro 20x 续费", 0, { requires_active_subscription: true }), row("claude_pro", "Claude Pro", 2000, { product: "claude" }),
  ],
};

export function fakeZovoCard() {
  const calls: ZovoCall[] = [];
  const start = () => ({
    balance: "100.00",
    cards: [] as FakeCard[],
    plans: PLANS as unknown,
    /** the ChatGPT account the customer's session belongs to */
    account: { email: "chatgpt.buyer@example.com", plan: "free" },
    quotes: { plus: { country: "PH", currency: "PHP", plan: "plus", amountMinor: 98214, minorUnitExponent: 2 } } as Record<string, unknown>,
    quoteError: "",
    orders: [] as FakeZovoOrder[],
    /** what cancel-renewal answers */
    renewal: "success",
    /** the next answers of one call ("POST /gpt-direct/orders"), used in order before the usual one */
    next: {} as Record<string, Answer[]>,
  });
  const up = start();
  let nextId = 981;
  /** ZovoCard takes an order: a new one, or the one it already has under this client_request_id */
  const accept = (body: any): FakeZovoOrder => {
    const have = up.orders.find((o) => o.client_request_id === body.client_request_id);
    if (have) return have;
    const o: FakeZovoOrder = { id: nextId++, plan: body.plan, card_id: body.card_id, source: "api", status: "queued", stage: "", message: "", service_fee_status: "held", pricing_version: 2, quoted_amount_minor: 98214, currency: "PHP", client_request_id: body.client_request_id, renewal_status: "not_requested" };
    up.orders.unshift(o);
    return o;
  };
  const server = Bun.serve({
    port: 0,
    idleTimeout: 60,
    async fetch(req) {
      const u = new URL(req.url);
      const path = u.pathname.replace(/^\/openapi\/v1/, "");
      const body: any = req.method === "GET" ? null : await req.json().catch(() => ({}));
      calls.push({ method: req.method, path: `${path}${u.search}`, key: req.headers.get("x-api-key") ?? "", idem: req.headers.get("idempotency-key") ?? "", body });
      if (!req.headers.get("x-api-key")) return no(401, "", "缺少 API Key");
      const special = up.next[`${req.method} ${path}`]?.shift();
      if (special) return special(body);
      const page = Number(u.searchParams.get("page") ?? 1), size = Number(u.searchParams.get("page_size") ?? 20);
      const cut = <T>(list: T[]) => ({ total: list.length, page, page_size: size, list: list.slice((page - 1) * size, page * size) });
      if (path === "/balance") return ok({ balance: up.balance, spendable_balance: up.balance, account_reserve_amount: "0.00", currency: "USD" });
      if (path === "/cards") return ok(cut(up.cards.map((c) => ({ id: c.id, card_number: c.number, available_amount: c.amount, status: c.status, name: "MR DEMO" }))));
      if (path === "/gpt-direct/plans") return ok(up.plans);
      if (path === "/gpt-direct/preflight") {
        const cred = body.credential ?? {};
        if (!(cred.session || cred.accessToken)) return no(400, "SESSION_REQUIRED", "缺少会话");
        return ok({ email: up.account.email, currentPlan: up.account.plan, credentialMode: cred.mode, preflight_token: `one-time-ticket-${calls.length}`, payment_country: "PH", payment_currency: "PHP", quotes: up.quotes, quote_error: up.quoteError });
      }
      if (path === "/gpt-direct/orders") return req.method === "POST" ? ok(accept(body), 202, "accepted") : ok(cut(up.orders));
      const usage = /^\/gpt-direct\/cards\/(\d+)\/usage$/.exec(path);
      if (usage) return ok({ card_id: Number(usage[1]), product: "gpt", remaining: up.cards.find((c) => c.id === Number(usage[1]))?.remaining ?? 0 });
      const one = /^\/gpt-direct\/orders\/(\w+)(\/cancel-renewal)?$/.exec(path);
      if (one) {
        const o = up.orders.find((x) => String(x.id) === one[1]);
        if (!o) return Response.json({ code: 404, msg: "订单不存在" }); // in the body only, with a 200
        if (!one[2]) return ok({ order: o, events: (o.events as unknown[]) ?? [{ public_code: "queued", public_message: "已进入队列" }] });
        if (o.status !== "completed") return no(409, "", "订单未完成");
        o.renewal_status = up.renewal;
        return ok({ id: o.id, renewal_status: up.renewal });
      }
      return no(404, "", "not found");
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}/openapi/v1`, port: server.port, calls, up, accept,
    reset() { calls.length = 0; Object.assign(up, start()); },
    stop() { server.stop(true); },
  };
}
