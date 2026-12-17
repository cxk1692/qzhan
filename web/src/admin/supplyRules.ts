// 进货前要看的 6 件事。同一份文字用在三处：后台「进货 › 进货指南」、
// 「进货 › 全网比价」页顶，和店主手册（QzhanGuide.tsx，店主助手照它回答）。Q站 不卖货也不供货：这里只讲怎么自己把关。
// 纯数据，不用 React：服务端的测试也读（tests/owner-admin-easy.test.ts）。

/** where an owner checks a seller before buying: 货名单's 卡网溯源 (paste the seller's address) */
export const TRACE_URL = "https://hmd.ngo/trace";
/** 货名单 itself: what other shops sell and at what price (for a shop whose plan has no 全网比价) */
export const HMD_URL = "https://hmd.ngo/";

export type SupplyRule = { title: string; text: string; /** the one about what must not be sold at all */ never?: boolean };
export const SUPPLY_RULES: readonly SupplyRule[] = [
  { title: "先查这家靠不靠谱", text: "到货名单的「卡网溯源」（hmd.ngo/trace）贴上对方的网址，看有没有人投诉过它。有投诉的要格外小心。" },
  { title: "第一次只买 1 张", text: "到手试过能用，再多进。别一上来就大额打款。" },
  { title: "便宜得离谱的要小心", text: "标着「明显偏低」的报价，可能是占位商品，或者放错了分类。下单前一定先问清楚。" },
  { title: "先问清楚售后", text: "卡密用不了怎么换、几天内能换。聊天记录截图留着。" },
  { title: "禁售的东西不要进", text: "接码、实名认证过的账号、盗来或破解来的账号，都在《禁售清单》里。上架会被下架，严重的会停店。", never: true },
  { title: "价格以对方页面为准", text: "比价是几小时前读到的，价格和库存随时在变。付款前再看一眼。" },
];
/** under the rules: who answers for a purchase */
export const SUPPLY_FINE = "比价里的每条报价都是卖家自己公开的信息，只供你对比参考。你和卖家之间的付款、发货、售后由你们双方负责，Q站 不经手货款，也不担保。";
/** the line under the page title */
export const SUPPLY_LEAD = "Q站 不卖货，也不供货：我们给你工具和行情，货源由你自己找、自己决定。按你的情况选一条路。";
