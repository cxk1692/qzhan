// 首页的开张路线图。
// 没开过单的托管店，首页不再是一排「还没开单」的数字，而是一条路线：还差几步能开张、现在做哪一步、做完自动打勾。
// 每一步做没做完由服务端按店里的真实状态算（modules/brief.ts 开店清单）；这里只管顺序和显示哪种首页。
// 纯数据，不用 React：服务端的测试也读（tests/owner-admin-easy.test.ts）。

/** the steps on the road, in the order a new owner does them (法律文书 is not one of them: it is offered after opening) */
export const ROAD_KEYS = ["profile", "pay", "product", "codes", "order"] as const;
export type RoadKey = (typeof ROAD_KEYS)[number];
export type SetupItem = { key: string; label: string; done: boolean; page: string; note?: string };

export type RoadStop = {
  key: RoadKey;
  /** 1–5 */
  n: number;
  /** two short lines under the circle */
  title: [string, string];
  /** about how long it takes */
  minutes: string;
  done: boolean;
  /** the step to do now: the first one that is not done */
  now: boolean;
  /** what was found when it is done (which way to pay, how many products…) */
  note: string;
  /** the admin page where it is done ("" = in the shop itself) */
  page: string;
};

const TITLES: Record<RoadKey, { title: [string, string]; minutes: string; page: string }> = {
  profile: { title: ["起店名", "留客服联系方式"], minutes: "约 2 分钟", page: "profile" },
  pay: { title: ["打开一种", "收款方式"], minutes: "最快 2 分钟", page: "paylib" },
  product: { title: ["上架", "第一个商品"], minutes: "约 3 分钟", page: "products" },
  codes: { title: ["放进卡密", ""], minutes: "约 1 分钟", page: "voucherpools" },
  order: { title: ["分享店铺", "等第一单"], minutes: "", page: "" },
};

export type Road = {
  stops: RoadStop[];
  /** how many steps are left before the shop opens */
  left: number;
  now: RoadStop | null;
  /** every step done: the shop is open */
  opened: boolean;
  /** what the checklist still has that is not on the road (法律文书): offered once the shop is open */
  later: SetupItem[];
};

/** the road, from the checklist the server sends */
export function roadOf(items: readonly SetupItem[]): Road {
  let nowSeen = false;
  const stops = ROAD_KEYS.map((key, i): RoadStop => {
    const item = items.find((x) => x.key === key);
    const done = !!item?.done;
    const now = !done && !nowSeen;
    if (now) nowSeen = true;
    return { key, n: i + 1, title: TITLES[key].title, minutes: TITLES[key].minutes, done, now, note: item?.note ?? "", page: item?.page ?? TITLES[key].page };
  });
  const left = stops.filter((s) => !s.done).length;
  return { stops, left, now: stops.find((s) => s.now) ?? null, opened: left === 0, later: items.filter((x) => !(ROAD_KEYS as readonly string[]).includes(x.key) && !x.done) };
}

export type HomeMode = "road" | "strip" | "opened" | "dash";
/** Which 首页 a viewer gets.
 *  road   = the road map instead of the numbers: a hosted shop that has never sold and still has steps left
 *  strip  = the numbers with one line on top (「下一步：…」): a shop that has sold but has a step undone (its codes ran out…), and aiqq.io's own admin
 *  opened = every step done, something still suggested (法律文书): 「开张了」 with the shop's link on top of the numbers
 *  dash   = the numbers only: all done, or the owner put the checklist away */
export function homeMode(v: { hosted: boolean; show: boolean; items: readonly SetupItem[]; totalOrders: number }): HomeMode {
  if (!v.show) return "dash";
  const road = roadOf(v.items);
  if (road.opened) return v.hosted ? "opened" : "strip";
  return v.hosted && v.totalOrders === 0 ? "road" : "strip";
}

/** 首页路线图、进货指南的「去上架」按钮：先在 sessionStorage 记这一项再去「商品」页，商品页一打开就是「上架新商品」（ProductsPage 读完就删） */
export const NEW_PRODUCT_INTENT = "sa-admin-new-product";

/** One form saves the product and stock. Keep the five underlying checks for existing shops and reports. */
export function startSteps(road: Road) {
  const at = (key: RoadKey) => road.stops.find(s => s.key === key)!;
  const product = at("product"), stock = at("codes");
  return [
    { ...at("profile"), label: "店铺资料" },
    { ...at("pay"), label: "收款" },
    { ...(product.done && !stock.done ? stock : product), label: "商品", done: product.done && stock.done },
    { ...at("order"), label: "开卖" },
  ];
}
