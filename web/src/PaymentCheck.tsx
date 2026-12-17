import { useState, type ReactNode } from "react";
import "./payment-check.css";

const goods = [
  ["第三方会员代充", "准备上游授权、充值方式和退款规则。跨区低价代充可能被拒绝。"],
  ["兑换码、卡密", "准备发行方授权、进货证明和核销规则，另请机构确认是否接受整站自动发卡。"],
  ["账号或会员权益转售", "先确认原平台允许转售，再问收款机构是否接受账号权益交易。"],
  ["自营 AI 应用会员", "准备自己运营的应用、服务说明和退款规则。仅限自有服务，不含代充。"],
];
const paths = ["还没签约", "已有商户号", "已有网关"];
export function PaymentCheck({ children, contact }: { children?: (tab: number) => ReactNode; contact?: string }) {
  const [tab, setTab] = useState(0);
  const [product, setProduct] = useState(0);
  const [subject, setSubject] = useState("个人无执照");
  const [icp, setIcp] = useState(false);
  const [store, setStore] = useState(false);
  const personal = subject === "个人无执照";
  return (
    <section className="qpc" aria-label="收款条件自查">
      <div className="qpc-head">
        <div>
          <h2>{contact ? "开店前，先看能不能收款" : "连接微信支付或支付宝"}</h2>
          <p>按真实商品和经营情况核对。自查免费，无需上传证件。</p>
        </div>
        <div className="qpc-tabs" role="group" aria-label="签约情况">
          {paths.map((title, i) => (
            <button type="button" key={title} aria-pressed={i === tab} onClick={() => setTab(i)}>
              {title}
            </button>
          ))}
        </div>
      </div>
      {tab === 0 ? (
        <div className="qpc-grid">
          <div className="qpc-choices">
            <label>
              主要卖什么
              <select value={product} onChange={(e) => setProduct(Number(e.target.value))}>
                {goods.map(([g], i) => (
                  <option key={g} value={i}>
                    {g}
                  </option>
                ))}
              </select>
            </label>
            <label>
              经营主体
              <select value={subject} onChange={(e) => setSubject(e.target.value)}>
                {["个人无执照", "个体工商户", "企业"].map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
            </label>
            <label>
              <input type="checkbox" checked={icp} onChange={(e) => setIcp(e.target.checked)} /> 已有备案网站
            </label>
            <label>
              <input type="checkbox" checked={store} onChange={(e) => setStore(e.target.checked)} /> 有真实实体门店
            </label>
          </div>
          <div className="qpc-note" role="status">
            <strong>{personal && !icp && product !== 3 ? "暂未确认有机构接受这一组合" : "还需收款机构审核"}</strong>
            <p>
              <b>微信支付</b>　
              {personal ? "小微商户渠道不接受线上虚拟行业。" : "向签约机构确认线上类目和实际支付域名能否通过审核。"}
            </p>
            <p>
              <b>支付宝</b>　
              {!icp ? "没有备案网站，需确认网站支付的长期使用条件。" : "请确认手机和电脑网站支付签约范围。"}
              {store ? "实体店签约不代表可以在线销售数字商品。" : "不能借用他人门店或商户号。"}
            </p>
            <p>{goods[product]?.[1]} 购买或升级套餐不保证获批。</p>
          </div>
        </div>
      ) : (
        <div className="qpc-note">
          <strong>{tab === 1 ? "先核对已签约的支付产品" : "选择你的签约机构"}</strong>
          <p>
            {tab === 1
              ? "支付宝要用你自己在支付宝开放平台签约的应用（专业版起「官方支付宝」）；BBpay 2027 年 1 月 18 日停止服务，不再接入。微信需原签约机构支持本店线上收款，单有商户号无法启用。"
              : "支持已审核的易支付兼容机构。机构提供的商户号和密钥只在本店后台填写，系统会自动设置通知地址。"}
          </p>
          <p>
            {tab === 1
              ? "请核对实际经营网址、商品和结算账户。"
              : "找不到机构时，可以照着已有的收款插件自己接一个，或者到项目主页提问；切勿把密钥发给别人。"}
          </p>
        </div>
      )}
      {children?.(tab)}
      {contact && (
        <div className="qpc-row">
          <span>还没确定能否收款？先核实商品和资质，再选套餐。</span>
          <a href={contact} target="_blank" rel="noreferrer">
            咨询收款条件 ↗
          </a>
        </div>
      )}
    </section>
  );
}
