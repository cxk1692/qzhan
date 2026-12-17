// 更多功能：托管店的菜单只留 首页 · 商品 · 进货 · 收款 · 订单 · 店铺，
// 其余的功能都列在这一页，每个一句大白话说它是干什么的，点一下进去。列什么由页面登记表算（adminPages.ts moreSections）：
// 只列这家店的套餐有的；什么都没拿掉，只是不堆在菜单里。
import { AdmIcon, type AdminBadges } from "../AdminShell";
import { moreSections, type AdminPage } from "../adminPages";
import { guideUrl } from "../QzhanGuide";
import { Button, PageLead } from "./ui";

/** one plain sentence per page: what it is for, for someone who has never seen it (falls back to the registry's desc) */
const PLAIN: Partial<Record<AdminPage, string>> = {
  coupons: "给顾客发优惠码：满减、打折、限量",
  banners: "店铺首页的轮播图和公告条",
  share: "顾客把商品分享出去时的按钮、链接卡片和海报",
  promoters: "顾客帮你带来订单，就给他奖励",
  agents: "找人帮你卖，按你定的比例分成",
  settlements: "每周该给合作伙伴打多少钱",
  wholesalers: "给别的店主供货：账户、余额、折扣、供货码",
  sourcedproducts: "给合作伙伴挑的商品",
  email: "发给顾客的卡密邮件、给你的订单提醒邮件：模板和发送记录",
  tggroup: "管你自己的 Telegram 群：进群验证、挡广告、免费抽奖",
  terms: "改店里页面上的各种文字（中英两列）",
  aisupport: "顾客的问题让 AI 先回答，答不了再转给你",
  aihosting: "让 AI 长期帮你打理商品、卡密和优惠券",
  blacklist: "出事时一键停止发货、挡刷单、黑名单",
  system: "改密码、换验证器、管钥匙",
  audit: "谁在什么时候动过什么；改坏的设置能恢复",
  export: "把订单、商品、顾客、卡密全部导出来带走",
  fulllib: "顾客能选的发货方式。上架商品时已经能选，一般不用动这里",
  providerdash: "接的货源平台成功了多少单、花了多少钱",
  flows: "要分几步发货的商品，每一步做什么。一般不用动",
};
/** one line under each group's name */
const HINT: Record<string, string> = {
  marketing: "让更多人来买",
  store: "邮件、Telegram 群、店里的文字、AI 帮手",
  partners: "找人帮你卖，或者给别的店供货",
  security: "防刷单、改密码、查记录、导出数据",
  products: "商品的进阶设置",
  supply: "进货的进阶设置",
};

export function MorePage({ allowed, badges, onGo, upgradeTo }: {
  /** the pages this viewer may open (adminPages.ts visiblePages) */
  allowed: ReadonlySet<string>;
  badges: AdminBadges;
  onGo: (page: AdminPage) => void;
  /** 「升级到 X 版」: the next plan's name (none on 旗舰版) */
  upgradeTo?: string;
}) {
  const sections = moreSections(allowed);
  return (
    <div className="adm-ui adm-morepage">
      <PageLead title="更多功能">这些用得上再来开，不开也不影响卖货。每个功能下面一句话说它是干什么的，点一下就进去。</PageLead>
      {sections.map((s) => (
        <section key={s.key} aria-label={s.title}>
          <h2><AdmIcon name={s.icon} /><span>{s.title}</span>{HINT[s.key] ? <small>{HINT[s.key]}</small> : null}</h2>
          <div className="adm-morepage-cards">
            {s.pages.map((p) => {
              const n = badges[p.key as AdminPage] ?? 0;
              return (
                <button key={p.key} type="button" className="adm-morepage-card jelly-press" onClick={() => onGo(p.key as AdminPage)}>
                  <b>{p.label}{n ? <span className="adm-badge" aria-label={`${n} 项要处理`}>{n}</span> : null}</b>
                  <span>{PLAIN[p.key as AdminPage] ?? p.desc}</span>
                  <em aria-hidden="true">›</em>
                </button>
              );
            })}
          </div>
        </section>
      ))}
      {sections.length === 0 ? <p className="adm-morepage-none">你的套餐现在没有别的功能要设置。</p> : null}
      <div className="adm-morepage-foot">
        <span>没找到想要的？在菜单上面的「找功能」里搜它的名字（手机上点右上角的放大镜），或者看店主手册。</span>
        <a className="adm-b jelly-press" data-kind="outline" data-size="sm" href={guideUrl()} target="_blank" rel="noreferrer">店主手册</a>
        {upgradeTo && allowed.has("upgrade") ? <Button kind="text" size="sm" onClick={() => onGo("upgrade")}>看看{upgradeTo}多了什么 ›</Button> : null}
      </div>
    </div>
  );
}
