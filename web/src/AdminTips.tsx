// 后台按钮提示。
// 电脑上鼠标停在按钮上（或用键盘移到按钮上）一会儿，手机上长按按钮，就冒出一句话说明这个按钮会做什么。
// 文字来自三处：元素自己的 data-tip（菜单里的每一页用登记表的说明），否则按按钮上的字查下面的词表；都没有就不显示。
// 长按看说明时不会触发按钮本身。保存、取消、关闭这类一看就懂的按钮不加说明。
import { useEffect, useState } from "react";

export const ADMIN_TIPS: Record<string, string> = {
  // 订单和收款
  确认收款: "确认顾客的钱已经到了你的账上：订单变成「已付款」并开始发货。钱没到别点。",
  确认到账: "确认这笔钱真的到了你的账上，之后会照常发货。钱没到别点。",
  批量确认: "把勾选的几单一起确认收款。每一单都要先核对钱确实到了。",
  批量核验: "把勾选的付款凭证一起去核对，核对通过的才确认收款。",
  全选待核验: "勾上所有等你确认收款的订单。",
  驳回凭证: "顾客交的付款凭证不对（金额、单号对不上），退回去让他重新提交。",
  放行: "检查过没问题，让这一单继续发货。",
  放行发货: "检查过没问题，让这一单继续发货。",
  放行并发货: "检查过没问题，让这一单继续发货。",
  按实收放行: "顾客少付或多付了，按实际收到的钱放行这一单。",
  驳回: "不通过：这一单不会发货，按页面上的说明退款或作废。",
  作废: "让这一项失效，以后不能再用；已经发生的记录还在。",
  取消订单: "取消这一单：不会再发货；顾客已经付了钱的，要另外办理退款。",
  取消这一单: "取消这一单：不会再发货；顾客已经付了钱的，要另外办理退款。",
  退款: "给这一单办理退款。钱要你自己从收款的账户退给顾客，这里只记录。",
  办理退款: "给这一单办理退款。钱要你自己从收款的账户退给顾客，这里只记录。",
  标记已退款: "你已经把钱退给顾客了，在这里记一笔，订单变成已退款。",
  修改邮箱: "改这一单的联系邮箱。之后的发货邮件会发到新邮箱。",
  重发交付邮件: "把卡密或发货内容再发一次邮件给顾客（顾客说没收到时用）。",
  查看顾客填写的敏感信息: "看顾客下单时填的账号、密码这类信息。每看一次都会记进操作记录。",
  "查看（记审计）": "看这一项的详细内容，每看一次都会记进操作记录。",
  重试这一步: "这一步失败了，再做一次。结果不清楚的步骤不能重试，先「查询原单」。",
  查询原单: "去对方系统查这一步到底做成没有，不会重新下单，也不会多扣钱。",
  重新开始这一步: "把这一步从头再来一次。先确认上一次确实没做成，不然可能做两次。",
  转人工完成: "这一步由你自己手动做完，系统不再自动处理。",
  人工办结: "你已经手动处理好了，把这一单记为完成。",
  人工办理: "这一单交给你手动处理，系统不再自动发货。",
  标记完成: "你已经手动处理好了，把这一单记为完成。",
  标记这一单已完成: "你已经手动处理好了，把这一单记为完成。",
  重新执行这一单: "这一单失败了，从头再自动办理一次。",
  立即回查上游: "马上去对方系统问一下这一单的结果，不会重新下单。",
  补归属给合作伙伴: "这一单本来该算某个合作伙伴的，补记到他名下，他能拿到分成。确认后不能改成别的合作伙伴。",
  匹配到订单: "把这笔到账的钱对上一张订单，订单就算付了款。",
  忽略: "这一条不用处理，先放一边。",
  "导出 CSV": "把列表下载成表格文件（Excel 能打开），方便对账。",
  "导出订单 CSV": "把订单下载成表格文件（Excel 能打开），方便对账。",
  // 商品和卡密
  "保存规格（同步前台）": "保存这个规格；顾客在店里马上就能看到改动。",
  上架: "放到店里卖，顾客能看到、能下单。",
  下架: "从店里撤下来，顾客看不到，已经下的单不受影响。",
  批量粘贴: "一次贴进很多张卡密，一行一张，系统会自动去掉重复的。",
  单个添加: "一张一张地加卡密。",
  一次贴很多: "一次贴进很多张卡密，一行一张，系统会自动去掉重复的。",
  加一张: "一张一张地加卡密。",
  传文本文件: "卡密存在一个 .txt 文件里的，直接传上来，一行一张。",
  放进库存: "把上面这些卡密存进库存，之后自动发给付了款的顾客。",
  "下一步：先看一眼": "先看看系统认出多少张卡密、认得对不对，没问题再放进库存。这一步还不会保存。",
  先看一眼: "先看看系统认出多少张卡密、认得对不对，没问题再放进库存。这一步还不会保存。",
  手动加一格: "一般用不到：上架商品时选「自动发卡密」，这里会自动多出一格。商品已经有了、想单独给它建一格卡密时才用。",
  "放卡密、看卡密": "打开这个商品的卡密库存：贴新的卡密进去，或者看还剩哪些、哪些已经发给顾客。",
  "上传 Logo": "上传店铺的标志图片，显示在店铺顶部。",
  上传收款码: "上传你的支付宝或微信收款码图片，顾客付款时扫这张码。",
  // 收款、货源、外部服务
  测试连接: "用填好的钥匙连一下对方，看通不通；不会收钱，也不会下单。",
  测试: "测试模式：不会真的收钱、发货或发信。",
  正式: "正式模式：会真的收钱、发货或发信。",
  切换到正式: "从测试改成正式：之后会真的收钱、发货或发信。先「测试连接」通过再切。",
  切换到测试: "改成测试模式：之后不会真的收钱、发货或发信，正式开张前别忘了切回来。",
  启用: "打开这一项，顾客下单时就会用到它。",
  "启用（需测试通过）": "打开这一项；要先测试通过才能打开。",
  "重新启用（校验测试）": "重新打开这一项；会先测试一次，通过才打开。",
  停用: "先关掉，设置都留着，随时能再打开。",
  失效: "先关掉，设置都留着，随时能再「启用」。",
  复制: "复制一份做成草稿，原来那份不变。",
  新建收款方式: "加一种顾客付款的方式（收款码、USDT 等），建好后在商品里勾上它。",
  新建发货方式: "加一种发货的方式（自动发卡密、人工发货等），建好后在商品里勾上它。",
  保存实例: "保存这个外部服务的设置。钥匙只写不读，保存后看不到原文。",
  保存密钥: "保存钥匙。保存后只显示「已设置」，看不到原文。",
  保存手续费率: "保存顾客付款时要多付的手续费比例。",
  保存阶梯汇率: "保存不同金额用的 USDT 汇率。",
  保存采购方: "保存自动补货从哪里买、用什么钥匙。",
  马上扫一次: "马上去链上查一遍有没有新的 USDT 到账。",
  马上扫一次链: "马上去链上查一遍有没有新的 USDT 到账。",
  "核对无误，放回匹配": "你核对过这笔钱没问题，放回去让系统自动对上订单。",
  // 风控和安全
  停止全部放行: "先停下所有自动发货，订单都停在原地等你处理。",
  复位熔断: "确认问题已经查清楚了，恢复自动发货。",
  局部熔断: "只停一部分（某个商品、某种收款或某个服务），别的照常。",
  解除: "解除这一项限制，恢复正常。",
  生成恢复对账: "停下来以后，列出这段时间所有要核对的订单，核对完再恢复。",
  创建密钥: "新建一把登录钥匙。钥匙只显示一次，马上存好。",
  吊销: "让这把钥匙马上失效，用它的人立刻登录不了。",
  轮换所有者密钥: "换一把新的所有者钥匙，旧的立刻失效。换完要用新钥匙登录。",
  恢复此版: "把设置恢复成这个版本的样子，现在的设置会被替换。",
  恢复默认: "改回系统原来的默认值。",
  清空: "把这里填的内容清掉。",
  发布: "让改动对顾客生效。",
  "发布（要输验证码）": "让改动对顾客生效；要输一次手机验证器里的数字。",
  写新版本: "保存成新的版本，旧版本留着，随时能恢复。",
  加进AI客服问答: "把这个问题和答案加进 AI 客服的问答库，以后顾客问到它就这么答。",
  重新翻译: "用自动翻译重新生成英文，你可以再手动改。",
  现在翻译一批: "马上把还没有英文的商品自动翻译一批。",
  // 合作伙伴、批发、推广员
  发起结算: "按选的周期给合作伙伴算一张结算单，算好后要你审核。",
  审核通过并推送给合作伙伴: "结算单没问题，发给合作伙伴确认；合作伙伴确认后就该给他打款。",
  驳回这张结算单: "这张结算单不对，退回去重新算。",
  已打款: "你已经把钱转给他了，记为已打款，并发邮件通知他。",
  冻结: "先冻结这个账户，他暂时不能下单、不能提现。",
  解除冻结: "恢复这个账户，可以正常使用。",
  记充值: "对方转了预存款给你，在这里记一笔，他的余额会增加。",
  调整余额: "手动加减对方的余额（比如补偿或扣款），会记进操作记录。",
  代为确认: "替合作伙伴确认收款，订单照常发货。",
  代为确认收款: "替合作伙伴确认收款，订单照常发货。",
  退回余额: "把这笔钱退回到对方的余额里。",
  从保证金赔付: "用合作伙伴交的保证金赔给顾客。",
  结案: "这件事处理完了，关掉它。",
  不赔付结案: "查过以后不用赔，直接关掉。",
  记保证金到账: "合作伙伴交的保证金到你账上了，在这里记一笔。",
  退回保证金: "把保证金退还给合作伙伴，在这里记一笔。",
  暂停全部权限: "这个合作伙伴暂时什么都不能做，随时能恢复。",
  恢复权限: "让这个合作伙伴恢复原来的权限。",
  单独放开: "只给这个合作伙伴打开这一项，不跟他的级别走。",
  单独关掉: "只给这个合作伙伴关掉这一项，不跟他的级别走。",
  跟级别走: "这一项跟着他的级别设置走。",
  批准: "同意这个申请。",
  拒绝: "不同意这个申请，对方会收到通知。",
  "重新生成 API Key": "给批发商换一把新钥匙，旧的马上失效，记得通知对方更新。",
  // 首页和系统
  现在补漏巡检: "马上检查一遍有没有付了钱却没发货的订单，有就补发。",
  现在查卡单: "马上找出卡住太久的订单，提醒你处理。",
  现在检查服务连通: "马上检查一遍接的外部服务通不通。",
  去设置发信: "去设置发信，顾客才能收到卡密和订单邮件。",
  看我的店: "打开你的店铺前台，看看顾客看到的样子。",
  退出登录: "退出后台，下次要重新登录。",
  "测试发送到该地址": "发一封测试邮件到上面填的地址，看看能不能收到。",
};

// looked up without spaces (a button's words are compared without them)
const TIPS = Object.fromEntries(Object.entries(ADMIN_TIPS).map(([k, v]) => [k.replace(/\s+/g, ""), v]));

/** the words on a button, without spaces, a trailing 「…」 or a badge number */
function labelOf(el: HTMLElement): string {
  const own = (el.textContent ?? "").trim();
  const text = own || el.getAttribute("aria-label") || "";
  return text.replace(/\s+/g, "").replace(/[…↗]+$/u, "").replace(/\d+$/u, "");
}
export function tipFor(el: HTMLElement): string {
  const own = el.getAttribute("data-tip");
  if (own !== null) return own;
  return TIPS[labelOf(el)] ?? "";
}

type Shown = { text: string; x: number; y: number; below: boolean };

/** One bubble for the whole admin: it watches the pointer and keyboard focus instead of wrapping every button. */
export function TipLayer() {
  const [tip, setTip] = useState<Shown | null>(null);
  useEffect(() => {
    let timer = 0;
    let current: HTMLElement | null = null;
    let swallowClick = false;
    const pick = (e: Event): HTMLElement | null => {
      const el = e.target instanceof Element ? e.target.closest<HTMLElement>("button, a, [role='tab'], [data-tip]") : null;
      return el && el.closest(".adm") && tipFor(el) ? el : null;
    };
    const show = (el: HTMLElement) => {
      const text = tipFor(el);
      if (!text || !el.isConnected) return;
      const r = el.getBoundingClientRect();
      const below = r.top < 96;
      setTip({ text, x: Math.min(Math.max(r.left + r.width / 2, 150), window.innerWidth - 150), y: below ? r.bottom + 8 : r.top - 8, below });
    };
    const hide = () => { window.clearTimeout(timer); current = null; setTip(null); };
    const over = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      const el = pick(e);
      if (el === current) return;
      hide();
      if (!el) return;
      current = el;
      timer = window.setTimeout(() => show(el), 450);
    };
    const out = (e: PointerEvent) => {
      if (current && !(e.relatedTarget instanceof Node && current.contains(e.relatedTarget))) hide();
    };
    const focusIn = (e: FocusEvent) => {
      const el = pick(e);
      if (el && el.matches(":focus-visible")) { current = el; show(el); }
    };
    // a phone: hold a button for a moment to read what it does; that press does not click it
    const down = (e: PointerEvent) => {
      if (e.pointerType !== "touch") { hide(); return; }
      const el = pick(e);
      if (!el) return;
      current = el;
      timer = window.setTimeout(() => { show(el); swallowClick = true; window.setTimeout(hide, 3500); }, 550);
    };
    const up = () => { window.clearTimeout(timer); if (swallowClick) window.setTimeout(() => { swallowClick = false; }, 450); };
    const click = (e: MouseEvent) => { if (swallowClick) { swallowClick = false; e.preventDefault(); e.stopPropagation(); } };
    const scroll = () => { if (current) hide(); };
    document.addEventListener("pointerover", over);
    document.addEventListener("pointerout", out);
    document.addEventListener("focusin", focusIn);
    document.addEventListener("focusout", hide);
    document.addEventListener("pointerdown", down);
    document.addEventListener("pointerup", up);
    document.addEventListener("pointercancel", up);
    document.addEventListener("click", click, true);
    window.addEventListener("scroll", scroll, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("pointerover", over);
      document.removeEventListener("pointerout", out);
      document.removeEventListener("focusin", focusIn);
      document.removeEventListener("focusout", hide);
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("pointerup", up);
      document.removeEventListener("pointercancel", up);
      document.removeEventListener("click", click, true);
      window.removeEventListener("scroll", scroll, true);
    };
  }, []);
  if (!tip) return null;
  return <div role="tooltip" className="adm-tip" data-below={tip.below ? "true" : "false"} style={{ left: tip.x, top: tip.y }}>{tip.text}</div>;
}
