// 安全这一组（后台重整第 7 步，2026-11-03，方案页：风控 · 登录和账号 · 操作记录 · 数据导出）：
// 菜单（风控在最前、紧急停止从风控页进、数据导出只给托管店）；操作记录里每条动作代码都说成一句中文，被拦下的标红；
// 「改坏了可以恢复」的版本有名字。
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ADMIN_GROUPS, visibleGroups, visiblePages } from "../../web/src/adminPages";
import { auditLine, OPERATOR_WORD, snapshotLabel } from "../../web/src/admin/auditWords";

const shop = (plan: string) => ({ hosted: true, plan, has: () => true });

describe("安全", () => {
  test("the menu: 风控 first, 紧急停止 opens from it, 数据导出 is a page of its own in a shop", () => {
    const sec = ADMIN_GROUPS.find((g) => g.key === "security")!;
    expect(sec.pages.map((p) => p.key)).toEqual(["blacklist", "breaker", "system", "audit", "export"]);
    expect(sec.pages[0].label).toBe("风控");
    const tabs = visibleGroups(shop("lite")).find((g) => g.key === "security")!.pages.filter((p) => !("navHidden" in p && p.navHidden)).map((p) => p.label);
    expect(tabs).toEqual(["风控", "登录和账号", "操作记录", "数据导出"]);
    expect(visiblePages(shop("lite")).has("breaker")).toBe(true); // still opens (from the 风控 card)
    expect(visiblePages({ hosted: false, has: () => true }).has("export")).toBe(false);
  });

  test("操作记录: every action a shop can log reads as Chinese, refusals are red, unknown codes stay as they are", () => {
    expect(auditLine("pay_connect.on")).toMatchObject({ text: "开启了授权收款", known: true });
    expect(auditLine("pay_connect.off")).toMatchObject({ text: "停用了授权收款", known: true });
    expect(auditLine("order.refunded")).toEqual({ text: "订单退款了", bad: false, known: true });
    expect(auditLine("auth.login_failed")).toMatchObject({ text: "登录没成功", bad: true });
    expect(auditLine("order.blacklist_attempt").bad).toBe(true);
    expect(auditLine("coupon.delete_blocked_usage")).toMatchObject({ text: "优惠券：被拦下", bad: true }); // built from 对象 + 动作
    expect(auditLine("something_new")).toEqual({ text: "something_new", bad: false, known: false });
    expect(OPERATOR_WORD.owner).toBe("店主");

    // every literal audit code in the server that a hosted shop can produce (aiqq.io-only areas left out) gets a sentence
    const AIQQ_ONLY = /^(gpt|gpt_auto|card|card_platform|self_collect|lottery|deployment|superwatchdog|drills?|jobs?|telegram|agent_gpt_price|blockchain_mode|compensation|ledger|identity|intervention|alipay|platform|payables|delayed_change|instance_health|watchdog|translate)\b/;
    const files: string[] = [];
    const walk = (d: string) => { for (const e of readdirSync(d, { withFileTypes: true })) { const f = join(d, e.name); if (e.isDirectory()) walk(f); else if (f.endsWith(".ts")) files.push(f); } };
    walk(join(import.meta.dir, "../src"));
    const codes = new Set<string>();
    for (const f of files) for (const m of readFileSync(f, "utf8").matchAll(/audit(?:Row)?\(ctx, [^,]+, "([a-z_]+\.[a-z_.]+)"/g)) codes.add(m[1]!);
    expect(codes.size).toBeGreaterThan(300);
    const raw = [...codes].filter((c) => !AIQQ_ONLY.test(c)).filter((c) => !auditLine(c).known);
    expect(raw).toEqual([]);
  });

  test("改坏了可以恢复: a saved version is named after the thing, not its id", () => {
    expect(snapshotLabel("brand", "brand:3", JSON.stringify({ id: 3, name: "ChatGPT Plus" }))).toBe("商品 · ChatGPT Plus");
    expect(snapshotLabel("spec", "spec:9", JSON.stringify({ spec: { id: 9, name: "1 个月" } }))).toBe("规格 · 1 个月");
    expect(snapshotLabel("email_template", "order_delivered", "not json")).toBe("邮件模板 · order_delivered");
    expect(snapshotLabel("category", "category:4", "{}")).toBe("分类 · 4");
  });

  test("全后台检查: the shop owner's pages ask with the admin's own boxes, not the browser's (the editor's link box keeps the selection)", () => {
    const web = join(import.meta.dir, "../../web/src");
    const pages = ["Admin.tsx", "AdminAuthTools.tsx", "AgentPermAdmin.tsx", "BreakerAdmin.tsx", "AiSupportAdmin.tsx", "LegalAdmin.tsx", "RichContentAdmin.tsx", "SourcedProductsAdmin.tsx", "UsdtAdmin.tsx", "WholesalerPricesAdmin.tsx", "GptAutoAdmin.tsx", "VoucherPoolsAdmin.tsx", "AgentDomainsAdmin.tsx", "BannersAdmin.tsx", "ReferralAdmin.tsx", "ShareAdmin.tsx", "CouponsAdmin.tsx"];
    const left = pages.flatMap((f) => [...readFileSync(join(web, f), "utf8").matchAll(/window\.(confirm|prompt)\(/g)].map(() => f));
    expect(left).toEqual([]);
    const editor = readFileSync(join(web, "RichEditor.tsx"), "utf8");
    expect([...editor.matchAll(/window\.confirm\(/g)].length).toBe(0);
  });
});
