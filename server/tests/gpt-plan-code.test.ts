// 2026-10-29：OrbitCard 新套餐编号不一定以 gpt- 开头（Plus 半价 = chatgptplusplan-50pct-off），
// 认不出来的话这类规格会被当成普通商品，自动代充直接转人工。
import { describe, expect, test } from "bun:test";
import { isGptPlanCode } from "../src/modules/gpt_auto";

describe("isGptPlanCode", () => {
  test("认得 gpt- 和 chatgpt 开头的套餐", () => {
    for (const c of ["gpt-plus", "gpt-go", "gpt-pro-5x", "gpt-pro-25x", "chatgptplusplan-50pct-off"]) expect(isGptPlanCode(c)).toBe(true);
  });
  test("其他编码不算", () => {
    for (const c of ["", null, undefined, "plus", "netflix-1m", "my-gpt-plus"]) expect(isGptPlanCode(c)).toBe(false);
  });
});
