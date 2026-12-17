import { test, expect } from "bun:test";
import { roadOf, startSteps } from "../../web/src/admin/road";
import { taskMatches } from "../../web/src/adminPages";

test("开店只做一件事，商品和卡密共用一步，等首单时可以分享，不要求改价自购", () => {
  const stage = (done: string[]) => startSteps(roadOf(done.map(key => ({ key, done: true, page: "", label: key }))));
  expect(stage([]).map(x => x.label)).toEqual(["店铺资料", "收款", "商品", "开卖"]);
  expect(stage(["pay"]).find(x => x.now)?.key).toBe("profile");
  expect(stage(["profile", "pay"]).find(x => x.now)?.key).toBe("product");
  expect(stage(["profile", "pay", "product"]).find(x => x.now)?.key).toBe("codes");
  expect(stage(["profile", "pay", "product", "codes"]).find(x => x.now)?.key).toBe("order");
  expect(stage(["profile", "pay", "product", "codes", "order"]).every(x => x.done)).toBe(true);
});

test("店主搜索自己的说法能找到对应页，找不到的不会跳错", () => {
  for (const [s, key] of [["我想上新", "products"], ["怎么补货", "voucherpools"], ["顾客付了钱还没发货", "trade_review"], ["绑定支付宝", "paylib"], ["怎么接 Claude", "aihosting"], ["MCP", "aihosting"], ["更换域名", "profile"], ["钱去哪了", "finance"]]) {
    expect([s, taskMatches(key, s)]).toEqual([s, true]);
    expect(taskMatches("legal", s)).toBe(false);
  }
});

test("保存店名后，两处入口都通知页头，没有浮在表单上的助手按钮", async () => {
  const src = (name: string) => Bun.file(new URL("../../web/src/" + name, import.meta.url)).text();
  for (const file of ["admin/StartForms.tsx", "admin/ProfilePage.tsx"]) {
    expect((await src(file)).includes("syncSiteName(")).toBe(true);
  }
  const shell = await src("AdminShell.tsx");
  expect(shell.includes("useSyncExternalStore(subscribeSiteName, siteName)")).toBe(true);
  expect(shell.includes("setHelperSlot")).toBe(false);
  expect((await src("theme.css")).includes(".adm-helper-fab")).toBe(false);
});
