// Q站 官网的标题字 (2026-11-09, 官网改成「卡面」风格): 思源宋体粗体，自己托管（国内打不开 Google Fonts），
// 切成很多小片，浏览器只下页面上用到的字。字体文件由 web/fonts-src/qz-serif.py 生成，下面的文件名也是它改的。
// 只在 Q站 的页面里加载，不进商城。
export const QZ_SERIF_CSS = "/fonts/qz-serif/qz-serif.1077cc1928.css";

/** add the font stylesheet once (官网 and its 开店 / 邀请 / 手册 pages call this) */
export function loadQzSerif() {
  if (typeof document === "undefined" || document.getElementById("qz-serif")) return;
  const l = document.createElement("link");
  l.id = "qz-serif";
  l.rel = "stylesheet";
  l.href = QZ_SERIF_CSS;
  document.head.appendChild(l);
}
