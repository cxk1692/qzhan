// ZovoCard: fulfilment action "gpt_subscription" (ChatGPT top-up with the customer's session, paid with one of the owner's ZovoCard
// cards). A live instance's step is run by modules/gpt_auto.ts (executeStep and queryStepUpstream route it there; the platform's own
// part is modules/gpt_zovocard.ts). This entry is what the admin's lists read; it never calls ZovoCard.
import type { FulfillmentAdapter } from "../types";

export const zovocardFulfillment: FulfillmentAdapter = {
  type: "zovocard",
  label: "ZovoCard",
  actions: [
    {
      key: "gpt_subscription",
      label: "ChatGPT 会员代充（session）",
      description: "从 ZovoCard 账户余额扣款，为顾客的 ChatGPT 账号开通会员。套餐在后台「GPT 自动代充」第 2 步选。",
      requiredFields: [{ key: "session_json", label: "ChatGPT 账号 Session", secret: true, multiline: true, placeholder: "登录 chatgpt.com 后打开 chatgpt.com/api/auth/session，把页面上的全部内容复制粘贴到这里" }],
    },
  ],
  async execute(input) {
    if (input.action !== "gpt_subscription") return { outcome: "manual", reason: `ZovoCard 不支持动作 ${input.action}` };
    return { outcome: "manual", reason: "GPT 代充只在正式（live）的 ZovoCard 实例上自动办理，这一单请人工办理" };
  },
  async query(input) {
    return { outcome: "pending", externalId: input.externalId };
  },
};
