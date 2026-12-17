// Menu paths in messages to the owner.
// A hosted shop's menu shows 首页 · 商品 · 进货 · 收款 · 订单 · 店铺; the groups 营销 / 合作伙伴和批发 / 安全 open from 「更多功能」, and a group's
// less-used pages sit behind 「更多」 at the end of its tabs (web/src/adminPages.ts `more`). An alert, a Telegram answer or an email that sends
// the owner to one of those pages says the path the way their own menu shows it; aiqq.io's own admin keeps the full menu.
// No imports on purpose (core/alerts.ts and its callers use it). tests/owner-admin-easy.test.ts checks every use against the page registry.

const hosted = (): boolean => (process.env.SA_HOSTED_SHOP ?? "").trim() === "1";

/** a page of a group outside the short menu: 「安全 › 风控」 → 「更多功能 › 安全 › 风控」 in a hosted shop */
export function moreMenu(path: string): string {
  return hosted() ? `更多功能 › ${path}` : path;
}

/** a page behind 「更多」 at the end of its group's tabs: 「店铺 › 更多 › 邮件」 in a hosted shop, 「店铺 › 邮件」 on aiqq.io */
export function moreTab(group: string, page: string): string {
  return hosted() ? `${group} › 更多 › ${page}` : `${group} › ${page}`;
}
