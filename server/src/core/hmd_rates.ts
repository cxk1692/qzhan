// 货名单广告。同一份报价用于招租页、审核和主站生成 Stripe 收款页。
export const adLabel = (slot: string) => slot === "home" ? "首页通栏" : slot + " 商品页";
export const adYuan = (slot: string, days: 7 | 30) => slot === "home" ? (days === 7 ? 89 : 299) : (days === 7 ? 59 : 199);

// 联系邮箱不接受显示名称、列表或换行。浏览器、总控台和签名接口使用相同的长度上限。
export function adEmail(input:string): string {
  const email=input.trim().toLowerCase();
  if (email.length>254 || !/^[a-z0-9_+.%'-]{1,64}@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(email)) return "";
  const [local,host]=email.split("@");
  return local.startsWith(".") || local.endsWith(".") || local.includes("..") ||
    host.split(".").some(p=>p.startsWith("-") || p.endsWith("-") || p.length>63) ? "" : email;
}
