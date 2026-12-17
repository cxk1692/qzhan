// 订单列表的一单（后台重整第 7 步，2026-11-03，方案页「手机 · 订单」）：电脑和手机都是一张卡片。
// 上面商品、金额、订单号和时间（点开看详情）；中间几个小标签；要店主动手的单多一句话和一个主按钮，旁边是它的反面（驳回 / 退款 / 作废）。
// 取消订单、退款这些不常用的在详情里。确认框、接口调用都还在 Admin.tsx（openTradeConfirm 这些），这里只摆按钮。
import { Badge, Button } from "./ui";
import { orderBadges, orderTime, orderTodoLine, type OrderLike } from "./orderWords";

export type OrderCardRow = OrderLike & { id: string; email: string; brandName: string; specName: string; payableYuan: number; createdAt: number };
export type OrderCardActions = {
  open: () => void; confirm: () => void; reject: () => void; release: () => void; refund: () => void;
  approveCoupon: () => void; rejectCoupon: () => void;
  /** 第 9 次核对 G: ask the gateway again about a payment we could not check */
  recheck: () => void;
};

const KIND_WORD: Record<string, string> = { card_apply: "开卡单", card_recharge: "充值单", gpt_topup: "GPT 单" };

export function OrderCard({ o, act, selected, onSelect }: { o: OrderCardRow; act: OrderCardActions; selected?: boolean; onSelect?: (on: boolean) => void }) {
  const todo = orderTodoLine(o);
  const name = [o.brandName, o.specName].filter(Boolean).join(" · ") || "（没有商品名）";
  const main = !todo ? null
    : o.todo === "pay" || o.todo === "paycheck" ? act.confirm
    : o.todo === "risk" || o.todo === "confirm" ? act.release
    : o.todo === "coupon" ? act.approveCoupon
    : o.todo === "gwcheck" ? act.recheck
    : act.open;
  const opposite = o.todo === "pay" || o.todo === "paycheck" ? { label: "驳回", run: act.reject }
    : (o.todo === "risk" || o.todo === "confirm") && o.kind === "order" && o.status === "已支付" ? { label: "退款", run: act.refund }
    : o.todo === "coupon" ? { label: "作废", run: act.rejectCoupon }
    : null;
  return (
    <article className="adm-order" data-todo={todo ? todo.tone : undefined} aria-label={`订单 ${o.id}`}>
      <div className="adm-order-top">
        {onSelect ? <input type="checkbox" className="adm-order-check" aria-label={`选中订单 ${o.id}`} checked={!!selected} onChange={(e) => onSelect(e.target.checked)} /> : null}
        <button type="button" className="adm-order-open" onClick={act.open} aria-label={`看订单 ${o.id} 的详情`}>
          <span className="adm-order-name">{KIND_WORD[o.kind] ? <Badge>{KIND_WORD[o.kind]}</Badge> : null}<b>{name}</b></span>
          <span className="adm-order-sum adm-fig">¥{o.payableYuan.toFixed(2)}</span>
          <span className="adm-order-meta"><span className="adm-fig">{o.id}</span><span>{orderTime(o.createdAt)}</span>{o.email ? <span className="adm-order-mail">{o.email}</span> : null}</span>
        </button>
      </div>
      <div className="adm-order-tags">{orderBadges(o).map((b) => <Badge key={b.text} tone={b.tone}>{b.text}</Badge>)}</div>
      {todo ? <p className="adm-order-todo">{todo.text}</p> : null}
      <div className="adm-order-actions">
        {todo && main ? <Button kind="primary" size="sm" onClick={main}>{todo.button}</Button> : null}
        {opposite ? <Button kind="danger" size="sm" onClick={opposite.run}>{opposite.label}</Button> : null}
        <Button kind={todo ? "text" : "outline"} size="sm" onClick={act.open}>详情</Button>
      </div>
    </article>
  );
}
