// One working form per step. The next step is derived from the server, not clicks.
import { useState } from "react";
import type { AdminPage } from "../adminPages";
import { NEW_PRODUCT_INTENT, startSteps, type Road, type RoadKey, type SetupItem } from "./road";
import { Button, Panel } from "./ui";
import { ProductsPage } from "./ProductsPage";
import { PayCardsPage } from "./PayCardsPage";
import { StartProfile, StartStock } from "./StartForms";

const PATH: Record<string, string> = {
  check: "m5 10.5 3.2 3.2L15 6.8",
  flag: "M5.5 17V3.5m0 .5h9l-1.8 3.2 1.8 3.3h-9",
  arrow: "M4 10h12m-4.5-4.5L16 10l-4.5 4.5",
  truck: "M2.5 5.5h9v8h-9zM11.5 8.5h3.2l2.8 2.8v2.2h-6M5.8 16.4a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM14.2 16.4a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z",
  bell: "M5.5 13.5V9a4.5 4.5 0 0 1 9 0v4.5l1.5 1.5H4zM8.5 16.5a1.6 1.6 0 0 0 3 0",
  doc: "M5.5 3h6l3 3v11h-9zM11.5 3v3h3M8 10h4M8 13h4",
  brush: "M4 16c2 0 3-1 3-3l7.5-8.5a1.4 1.4 0 0 1 2 2L8 14c-2 0-3 0-4 2Z",
};
function Ic({ name }: { name: string }) {
  return <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round"><path d={PATH[name]} /></svg>;
}

const TITLES: Record<RoadKey, string> = {
  profile: "先给你的店起个名字",
  pay: "你想用什么收钱？",
  product: "放上第一个商品",
  codes: "补上缺货的兑换码",
  order: "看看顾客眼里的店",
};

export function ShopLink({ share }: { share: boolean }) {
  const [state, setState] = useState("");
  const url = window.location.origin + "/";
  const copy = async () => {
    try { await navigator.clipboard.writeText(url); setState("网址已复制，可以发给顾客了。"); }
    catch { setState("请选中上面的网址，手动复制。"); }
  };
  return <div>
    <div className="adm-road-url">
      <code>{url}</code>
      <Button kind="primary" size="sm" onClick={() => window.open(url, "_blank", "noopener")}>打开我的店 ↗</Button>
      {share && <Button size="sm" onClick={() => void copy()}>复制网址</Button>}
    </div>
    {state && <p role="status">{state}</p>}
  </div>;
}

export function RoadMap({ road, onGo, canOpen, onDismiss, lite, bbpayOn, share }: {
  road: Road;
  onGo: (page: AdminPage) => void;
  canOpen: (page: AdminPage) => boolean;
  onDismiss: () => void;
  lite: boolean;
  bbpayOn: boolean;
  share: boolean;
}) {
  const steps = startSteps(road);
  const now = steps.find(s => s.now);
  if (!now) return null;
  const product = now.key === "product";
  const full = () => {
    if (product) {
      try { window.sessionStorage.setItem(NEW_PRODUCT_INTENT, "1"); } catch { /* opens the list */ }
    }
    if (now.page && canOpen(now.page as AdminPage)) onGo(now.page as AdminPage);
  };
  return (
    <div className="adm-start adm-ui">
      <div className="adm-start-head">
        <b>开张路线</b>
        <Button kind="text" size="sm" onClick={onDismiss}>看经营首页 ›</Button>
      </div>
      <Panel className="adm-start-panel">
        <ol className="adm-start-steps" aria-label="开张进度">
          {steps.map((s, idx) => <li key={s.label} aria-current={s.now ? "step" : undefined} data-done={s.done}>
            <span>{s.done ? <Ic name="check" /> : idx + 1}</span>
            <b>{s.label}</b>
            {s.done && <small>{s.note || "已完成"}</small>}
          </li>)}
        </ol>
        <div className="adm-start-main" key={now.key}>
          <h1 aria-live="polite">{TITLES[now.key]}</h1>
          {now.key === "profile" && <StartProfile />}
          {now.key === "pay" && <PayCardsPage guided onGo={onGo} onOpenLegacy={full} />}
          {product && <ProductsPage guided lite={lite} bbpayOn={bbpayOn} collectOn={false} onOpenLegacy={full} />}
          {now.key === "codes" && <StartStock />}
          {now.key === "order" && <>
            <p>{share ? "核对一下商品、售价和收款方式。都对了，就可以把网址发给顾客，不用先自己买一单。" : "先预览商品和价格。请按页面上的提示确认店铺状态，恢复接单后再分享。"}</p>
            <ShopLink share={share} />
            <div className="adm-start-note"><b>收到第一单后</b>
              <p>如果顾客扫了收款码，先在自己的账单里核实到账，再回后台确认。自己发货的商品也在这里处理。</p>
              <Button kind="text" onClick={() => onGo("trade_review")}>查看要处理的订单 ›</Button>
            </div>
          </>}
          {now.page && now.key !== "pay" && <div className="adm-start-links">
            <Button size="sm" kind="text" onClick={full}>{product ? "多种价格、填账号或其他发货方式" : now.key === "codes" ? "查看全部卡密库存" : "完整店铺资料"} ›</Button>
            {(product || now.key === "codes") && canOpen("supplyguide") && <Button size="sm" kind="text" onClick={() => onGo("supplyguide")}>还没有货 ›</Button>}
          </div>}
        </div>
      </Panel>
      {canOpen("aihosting") && <button className="adm-start-ai" type="button" onClick={() => onGo("aihosting")}>
        <span aria-hidden="true">AI</span><div><b>连接自己的 AI</b><small>让它检查开店进度，告诉你下一步做什么。</small></div><Ic name="arrow" />
      </button>}
    </div>
  );
}

/** 开张了：每一步都做完以后，数字上面的一张卡。店铺网址、复制，和接下来建议做的几件事。 */
export function OpenedCard({ later, onGo, canOpen, onDismiss, dismissing }: {
  later: SetupItem[];
  onGo: (page: AdminPage) => void;
  canOpen: (page: AdminPage) => boolean;
  onDismiss: () => void;
  dismissing: boolean;
}) {
  const next: { icon: string; text: string; page: AdminPage }[] = [
    ...later.filter((i) => i.page).map((i) => ({ icon: "doc", text: i.label, page: i.page as AdminPage })),
    { icon: "bell", text: "绑定 Telegram，有新订单手机马上知道", page: "telegram" as AdminPage },
    { icon: "brush", text: "给店铺换个样式和配色", page: "theme" as AdminPage },
    { icon: "truck", text: "货不够卖？看进货指南", page: "supplyguide" as AdminPage },
  ].filter((x) => canOpen(x.page));
  return (
    <Panel className="adm-road-opened" aria-label="开张了">
      <div className="adm-road-opened-top">
        <span className="adm-road-n" data-big="true"><Ic name="flag" /></span>
        <div>
          <h2>你的店开张了</h2>
          <p>核对好商品和收款方式后，可以把网址发给顾客。</p>
        </div>
      </div>
      <ShopLink share />
      {next.length ? (
        <>
          <p className="adm-road-next-h">接下来建议做（不做也能卖）</p>
          <div className="adm-road-next">
            {next.map((x) => (
              <button key={x.page} type="button" className="jelly-press" onClick={() => onGo(x.page)}><Ic name={x.icon} /><span>{x.text}</span><em>›</em></button>
            ))}
          </div>
        </>
      ) : null}
      <div className="adm-road-opened-foot">
        <Button kind="text" size="sm" disabled={dismissing} onClick={onDismiss} data-tip="把这张卡收起来，以后不再显示">知道了，收起</Button>
      </div>
    </Panel>
  );
}
