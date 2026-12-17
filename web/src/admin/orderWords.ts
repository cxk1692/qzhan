// 订单列表的说法（后台重整第 7 步，2026-11-03，方案页改名词表：待核验 → 等你确认到账、已交付 → 已发货、
// 结果不明 → 不确定成功没有（先查，别重做））。服务端的状态词不变（core/order_state.ts STATUS），这里只管店主看到的字。
// 纯函数，server/tests/order-todo.test.ts 直接测。

export type Tone = "ok" | "warn" | "bad" | "gold" | "plain";
export type OrderLike = {
  kind: string; status: string; paymentStatus: string; fulfillmentStatus: string; emailStatus: string;
  emailAnomaly: boolean; partialBadge: string; customerNudged: boolean; holdReason?: string; todo?: string;
};

const STATUS_WORD: Record<string, [string, Tone]> = {
  待支付: ["未付款", "plain"], 已提交: ["未付款", "plain"], 已支付: ["已付款", "gold"], 已交付: ["已发货", "ok"],
  已退款: ["已退款", "plain"], 被拒绝: ["已驳回", "plain"], 已取消: ["已取消", "plain"], 已作废: ["已取消", "plain"],
};
const PAY_WORD: Record<string, [string, Tone]> = {
  待核验: ["等你确认到账", "warn"], 核验异常: ["付款对不上", "bad"], 需人工审核: ["付款要你核对", "warn"], 已拒绝: ["付款被驳回", "bad"],
};
const FUL_WORD: Record<string, [string, Tone]> = {
  排队: ["发货中", "plain"], 执行中: ["发货中", "plain"], 失败: ["发货没成功", "bad"], 结果未知: ["不确定发出去没有", "bad"],
  待人工: ["等你手动发货", "warn"], 需人工: ["等你手动发货", "warn"], 需人工审核: ["等你手动发货", "warn"], 风控审核: ["风控扣住", "bad"],
  等顾客确认: ["等顾客确认", "warn"], 熔断暂停: ["紧急停止中，没发货", "warn"],
};

/** the small labels on an order card, most important first */
export function orderBadges(o: OrderLike): { text: string; tone: Tone }[] {
  const out: { text: string; tone: Tone }[] = [];
  // 优惠券扣住的单还没到收钱那一步：说「优惠券待审核」，不说「等你确认到账」
  const pay: [string, Tone] | undefined = o.todo === "coupon" ? ["优惠券待审核", "warn"] : PAY_WORD[o.paymentStatus];
  const unpaid = o.status === "已提交" || o.status === "待支付";
  // 「未付款 · 等你确认到账」自相矛盾：付款这一栏有话说时，没付的单只显示付款那句
  if (!(pay && unpaid)) {
    const st = STATUS_WORD[o.status] ?? [o.status, "plain" as Tone];
    out.push({ text: st[0], tone: st[1] });
  }
  if (pay) out.push({ text: pay[0], tone: pay[1] });
  // 发货这一栏只在「已付款、还没发完」时有话说；已发货的单不再说「发货中」
  const ful = FUL_WORD[o.fulfillmentStatus];
  if (ful && o.status === "已支付") out.push({ text: ful[0], tone: ful[1] });
  else if (o.fulfillmentStatus === "成功" && o.status !== "已交付") out.push({ text: "已发货", tone: "ok" });
  if (o.emailAnomaly || o.emailStatus === "失败") out.push({ text: "邮件没发出去", tone: "bad" });
  else if (o.emailStatus === "已发") out.push({ text: "邮件已发", tone: "ok" });
  if (o.partialBadge) out.push({ text: o.partialBadge, tone: "warn" });
  if (o.customerNudged) out.push({ text: "顾客催过", tone: "warn" });
  return out;
}

/** what the owner has to do, in one line (the label above already says what is wrong), and the label of the one main button */
export function orderTodoLine(o: OrderLike): { text: string; button: string; tone: Tone } | null {
  const why = (o.holdReason ?? "").trim();
  switch (o.todo) {
    case "pay": return { text: "在收款记录里看到这笔钱再点「确认到账」，确认后就发货。", button: "确认到账", tone: "warn" };
    case "paycheck": return { text: "金额或付款人和订单对不上，核对后确认到账或驳回。", button: "确认到账", tone: "bad" };
    case "gwcheck": return { text: "收款平台通知已付款，但查单没答上，还没发货。系统每几分钟会自己再查；等不及就到收款平台后台核对，再点「再查一次」。", button: "再查一次", tone: "bad" };
    case "risk": return { text: `钱已经收到、还没发货${why ? `（${why}）` : ""}。核对没问题就放行，不放心就退款。`, button: "放行发货", tone: "bad" };
    case "confirm": return { text: `等顾客点邮件里的确认链接才发货${why ? `（${why}）` : ""}。你核对过也可以直接放行。`, button: "放行发货", tone: "warn" };
    case "coupon": return { text: "优惠券超过了限制，放行后券才算用掉，作废后订单不发货。", button: "放行", tone: "warn" };
    case "manual": return { text: "发给顾客以后，在详情里点「我已手动处理好」。", button: "去发货", tone: "warn" };
    case "unknown": return { text: "先在详情里查一下这一步的结果，别重做。", button: "去查", tone: "bad" };
    case "failed": return { text: "在详情里重试，或手动发给顾客。", button: "去看", tone: "bad" };
    default: return null;
  }
}

/** 14:32 today, 11-01 14:32 this year, 2025-12-30 otherwise */
export function orderTime(ms: number, nowMs = Date.now()): string {
  const d = new Date(ms);
  const n = new Date(nowMs);
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const md = `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  if (d.toDateString() === n.toDateString()) return `今天 ${hm}`;
  if (d.getFullYear() === n.getFullYear()) return `${md} ${hm}`;
  return `${d.getFullYear()}-${md}`;
}
