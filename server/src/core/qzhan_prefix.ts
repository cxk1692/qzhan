// 店铺网址前缀（<前缀>.qqai.app）的规矩：总控台开店 / 店主换网址（control/app.ts）和官网自助开店（modules/qzhan_sales.ts）
// 用同一套，免得官网收了钱、总控台却说前缀不行。
export const PREFIX_MIN = 3;
export const PREFIX_MAX = 12;
export const RESERVED_PREFIXES = new Set(["www", "admin", "mail", "smtp", "api", "ctl", "demo", "edge", "origin", "app", "shop", "shops", "static", "cdn", "img", "ns", "ns1", "ns2", "ftp", "test", "dev", "staging", "support", "help", "status", "blog", "docs", "pay", "send", "qzhan", "aiqq", "official", "service", "kefu"]);

/** Why this prefix cannot be used ("" = fine). */
export function prefixRefusal(p: string): string {
  if (p.length < PREFIX_MIN || p.length > PREFIX_MAX || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(p)) return `网址前缀：${PREFIX_MIN}-${PREFIX_MAX} 个小写字母、数字或 -（开头结尾不能是 -）`;
  if (RESERVED_PREFIXES.has(p)) return `网址前缀「${p}」留着自己用，换一个`;
  return "";
}
