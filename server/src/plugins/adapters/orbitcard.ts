// Orbitcard: fulfilment action "gpt_subscription" (ChatGPT top-up with the
// customer's session, paid with one of our Orbitcard cards) and the card
// platform (issue / top up). Ported from the old inline code in actions.ts
// with the 2026-10-20 safety rules: stable idempotency keys, and an unclear
// answer stops instead of trying the next card.
import { orbitcardCardProvider, orbitcardPost } from "../../providers/orbitcard";
import { isUncertainError, type CardAdapter, type FulfillmentAdapter, type FulfillmentInput, type InstanceInfo, type StepResult } from "../types";

const creds = (i: InstanceInfo) => ({ apiKey: i.apiKey, secret: i.secret, baseUrl: i.baseUrl || "https://orbitcard.cc" });

// 2026-10-28: a live instance's "gpt_subscription" step is run by modules/gpt_auto.ts (executeStep and
// queryStepUpstream route it there: card pool, merchant balance gate, measured-price region, one submit).
// The old inline flow read prices the regions answer never has (every order went to manual) and treated
// 59016 / 59018 as a bad card; it is gone. A non-live instance never calls OrbitCard.
async function gptSubmit(_input: FulfillmentInput): Promise<StepResult> {
  return { outcome: "manual", reason: "GPT 代充只在正式（live）的 Orbitcard 实例上自动办理，这一单请人工办理" };
}
async function gptQuery(input: FulfillmentInput & { externalId: string }): Promise<StepResult> {
  return { outcome: "pending", externalId: input.externalId };
}

export const orbitcardFulfillment: FulfillmentAdapter = {
  type: "orbitcard",
  label: "Orbitcard",
  actions: [
    {
      key: "gpt_subscription",
      label: "ChatGPT 会员代充（session）",
      description: "用卡池里的卡为顾客的 ChatGPT 账号开通会员。规格的「上游商品编码」填套餐，如 gpt-plus。",
      requiredFields: [{ key: "session_json", label: "ChatGPT 账号 Session", secret: true, multiline: true, placeholder: "登录 chatgpt.com 后打开 chatgpt.com/api/auth/session，把页面上的全部内容复制粘贴到这里" }],
    },
  ],
  async execute(input) {
    if (input.action === "gpt_subscription") return gptSubmit(input);
    return { outcome: "manual", reason: `Orbitcard 不支持动作 ${input.action}` };
  },
  async query(input) {
    if (input.action === "gpt_subscription") return gptQuery(input);
    return { outcome: "pending", externalId: input.externalId };
  },
};

export const orbitcardCards: CardAdapter = {
  type: "orbitcard",
  label: "Orbitcard",
  async issueCard({ instance, amountUsd, idempotencyKey }) {
    const c = creds(instance);
    if (!c.apiKey || !c.secret) return { outcome: "failed", error: "Orbitcard 凭证未配置" };
    let productCode = String(instance.config.card_product_code ?? "").trim();
    if (!productCode) {
      const p = await orbitcardPost(c.baseUrl, "/api/open/v1/getProductCode", c.apiKey, c.secret, {});
      // nothing is created by this lookup, so any error here is a clean failure
      if (!p.ok) return { outcome: "failed", error: `getProductCode: ${p.error}` };
      const list = (((p.data ?? {}) as Record<string, unknown>).list as Record<string, unknown>[]) ?? [];
      productCode = String(list[0]?.product_code ?? "");
    }
    if (!productCode) return { outcome: "failed", error: "没有可用的开卡产品" };
    const created = await orbitcardCardProvider.createCard({ ...c, productCode, amount: String(amountUsd), quantity: 1, idempotencyKey });
    if (!created.ok || !created.cardId) {
      return isUncertainError(created.error) || created.ok ? { outcome: "unknown", error: `开卡没有明确结果：${created.error ?? "无卡号"}` } : { outcome: "failed", error: `开卡失败：${created.error}` };
    }
    const det = await orbitcardCardProvider.cardDetail({ ...c, cardId: created.cardId, revealSensitive: true });
    const d = (det.data ?? {}) as Record<string, unknown>;
    const pan = String(d.card_number ?? "");
    const last4 = (pan.slice(-4) || String(d.last4 ?? d.card_no_masked ?? "").slice(-4)) || "";
    return {
      outcome: "success",
      providerCardId: String(created.cardId),
      cardNumber: pan || `orbitcard:${created.cardId}`,
      last4,
      expiry: String(d.expiry ?? d.expire_date ?? ""),
    };
  },
  async topUp({ instance, providerCardId, amountUsd, idempotencyKey }) {
    const r = await orbitcardCardProvider.rechargeCard({ ...creds(instance), cardId: Number(providerCardId), amount: amountUsd.toFixed(2), idempotencyKey });
    if (r.ok) return { outcome: "success", orderNo: r.orderNo };
    return isUncertainError(r.error) ? { outcome: "unknown", error: r.error ?? "" } : { outcome: "failed", error: r.error ?? "" };
  },
};
