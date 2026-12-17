// Built-in adapters: manual work, and the mock used by drills.
import type { FulfillmentAdapter } from "../types";

/** A person does the work; the step waits in 待人工 until 转人工完成. */
export const manualFulfillment: FulfillmentAdapter = {
  type: "manual",
  label: "人工办理",
  actions: [{ key: "manual", label: "人工办理", description: "付款后进入待人工队列，办完在后台点「转人工完成」" }],
  async execute() {
    return { outcome: "manual", reason: "人工办理：等待后台完成" };
  },
};

/**
 * Mock instances only "succeed" for internal drills (DEMO- orders); for real
 * orders they behave like manual work, so nothing is ever marked delivered
 * that was not actually delivered.
 */
export function mockFulfillment(behavior: string): FulfillmentAdapter {
  return {
    type: "mock",
    label: "模拟",
    actions: [],
    async execute(input) {
      if (!input.orderId.startsWith("DEMO-")) return { outcome: "manual", reason: "模拟实例不能真正交付，已转人工" };
      if (behavior === "fail") return { outcome: "failed", error: "mock fail" };
      if (behavior === "timeout" || behavior === "unknown") return { outcome: "unknown", error: `mock ${behavior}` };
      return { outcome: "success", externalId: `EXT-${input.idempotencyKey}` };
    },
  };
}
