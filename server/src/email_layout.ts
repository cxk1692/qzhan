// The look of every email. The
// layout lives here in code; the admin edits only the words (subject, preview
// line, title, body, button, notice). Table layout with inline styles, 600 px
// wide, text logo, a colour-block button: QQ邮箱, 163, Gmail, Outlook and phones
// show it the same way, with or without images. Every email also has a plain
// text version. Every value is escaped.

export type MailRow = [label: string, value: string, emphasize?: boolean];
export interface MailContent {
  subject: string;
  preheader: string;
  chip: string;
  title: string;
  intro: string;
  rows?: MailRow[];
  codes?: { name: string; qty?: string; codes: string[] }[];
  pending?: [title: string, note: string];
  todo?: string[];
  box?: string;
  button?: { label: string; url: string };
  tail?: string;
  /** a small link under everything (每日行情's 「不想收」, control/owner_digest.ts); only https */
  footLink?: { text: string; url: string };
}
export interface MailLook {
  brand: string;
  footer: string;
  admin?: boolean;
  alert?: boolean;
  /** the customer's language (orders.lang); the few words the layout adds follow it */
  lang?: "zh" | "en";
  /** Q站: a hosted shop's customer emails end with a line about Q站 */
  promo?: { text: string; url: string };
}
const LAYOUT_WORDS = {
  zh: { code: (i: number) => `卡密 ${i}`, todo: "待办", sep: "：", html: "zh-CN" },
  en: { code: (i: number) => `Code ${i}`, todo: "To do", sep: ": ", html: "en" },
};

const PALETTE = {
  customer: { page: "#050506", card: "#121214", card2: "#0b0b0d", line: "#2a2a2f", text: "#f2f2f3", body: "#b6b6bd", muted: "#7c7c85", gold: "#e3c766", onGold: "#0b0b0d", chipBg: "#1f1f23", chipFg: "#f2f2f3", headFg: "#e3c766", warnBg: "#1a1712", warnLine: "#3a3222" },
  admin: { page: "#1b1c20", card: "#25262b", card2: "#202126", line: "#34363d", text: "#ecedf0", body: "#b4b6be", muted: "#868892", gold: "#d9bf6a", onGold: "#16171a", chipBg: "#30323a", chipFg: "#ecedf0", headFg: "#d9bf6a", warnBg: "#2c2222", warnLine: "#5a3434" },
};
const FONT = "-apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei','Helvetica Neue',Arial,sans-serif";
const MONO = "'SFMono-Regular',Menlo,Consolas,'Courier New',monospace";

export function esc(s: unknown): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}
/** Only http(s) links into a button; anything else becomes "#". */
function safeUrl(u: string): string {
  return /^https?:\/\//i.test(u.trim()) ? u.trim() : "#";
}

export function renderMailHtml(m: MailContent, look: MailLook): string {
  const c = look.admin ? PALETTE.admin : PALETTE.customer;
  const W = LAYOUT_WORDS[look.lang === "en" ? "en" : "zh"];
  const chipBg = look.alert ? "#5a2a2a" : c.chipBg;
  const chipFg = look.alert ? "#ffd7d7" : c.chipFg;
  const table = (inner: string, extra = "") => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"${extra}>${inner}</table>`;
  // a row that is just a web address (店铺网址、后台、店主手册) is a link
  const rowValue = (v: string) => (/^https:\/\/\S+$/.test(v) ? `<a href="${esc(safeUrl(v))}" style="color:inherit;text-decoration:underline">${esc(v)}</a>` : esc(v));
  const rows = (m.rows ?? []).map(([k, v, em]) => `<tr><td style="padding:10px 0;border-top:1px solid ${c.line};font:14px ${FONT};color:${c.muted};width:38%;vertical-align:top">${esc(k)}</td><td style="padding:10px 0;border-top:1px solid ${c.line};font:${em ? "700 16px" : "14px"} ${FONT};color:${em ? c.gold : c.text};text-align:right;vertical-align:top;word-break:break-all">${rowValue(v)}</td></tr>`).join("");
  const codes = (m.codes ?? []).map((g) =>
    `<tr><td style="padding:16px 0 6px;font:500 14px ${FONT};color:${c.text}">${esc(g.name)}${g.qty ? ` <span style="color:${c.muted}">${esc(g.qty)}</span>` : ""}</td></tr>` +
    g.codes.map((code, i) => `<tr><td style="padding:0 0 8px">${table(`<tr><td style="padding:12px 14px;font:12px ${FONT};color:${c.muted};width:56px;vertical-align:top">${esc(W.code(i + 1))}</td><td style="padding:12px 14px 12px 0;font:600 16px ${MONO};letter-spacing:.04em;color:${c.text};word-break:break-all;white-space:pre-wrap">${esc(code)}</td></tr>`, ` bgcolor="${c.card2}" style="background:${c.card2};border:1px solid ${c.line};border-radius:10px"`)}</td></tr>`).join("")).join("");
  const pending = m.pending ? `<tr><td style="padding:8px 0 0">${table(`<tr><td style="padding:12px 14px;font:14px ${FONT};color:${c.text}">${esc(m.pending[0])}<div style="font:13px ${FONT};color:${c.muted};padding-top:2px">${esc(m.pending[1])}</div></td></tr>`, ` style="border:1px dashed ${c.line};border-radius:10px"`)}</td></tr>` : "";
  const todo = m.todo && m.todo.length ? `<tr><td style="padding:18px 0 6px;font:500 14px ${FONT};color:${c.text}">${esc(W.todo)}</td></tr>` + m.todo.map((x) => `<tr><td style="padding:6px 0;font:14px ${FONT};color:${c.body}"><span style="color:${c.gold}">●</span>&nbsp; ${esc(x)}</td></tr>`).join("") : "";
  const box = m.box ? `<tr><td style="padding:20px 0 0">${table(`<tr><td style="padding:12px 14px;font:13px/1.6 ${FONT};color:${c.body};white-space:pre-wrap">${esc(m.box)}</td></tr>`, ` bgcolor="${c.warnBg}" style="background:${c.warnBg};border:1px solid ${c.warnLine};border-radius:10px"`)}</td></tr>` : "";
  const button = m.button ? `<tr><td align="center" style="padding:24px 0 0"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="${c.gold}" style="background:${c.gold};border-radius:999px"><a href="${esc(safeUrl(m.button.url))}" style="display:inline-block;padding:14px 32px;font:700 15px ${FONT};color:${c.onGold};text-decoration:none;border-radius:999px">${esc(m.button.label)}</a></td></tr></table></td></tr>` : "";
  const tail = m.tail ? `<tr><td style="padding:14px 0 0;font:13px/1.6 ${FONT};color:${c.muted};text-align:center">${esc(m.tail)}</td></tr>` : "";
  const foot = m.footLink && /^https:\/\//.test(m.footLink.url) ? `<tr><td style="padding:12px 0 0;font:12px/1.6 ${FONT};color:${c.muted};text-align:center"><a href="${esc(safeUrl(m.footLink.url))}" style="color:${c.muted};text-decoration:underline">${esc(m.footLink.text)}</a></td></tr>` : "";
  return `<!doctype html><html lang="${W.html}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark"><title>${esc(m.subject)}</title></head>
<body style="margin:0;padding:0;background:${c.page}" bgcolor="${c.page}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(m.preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${c.page}" style="background:${c.page}"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px">
<tr><td style="padding:6px 4px 18px"><span style="font:800 20px ${FONT};letter-spacing:.06em;color:${c.headFg}">${esc(look.brand)}</span></td></tr>
<tr><td bgcolor="${c.card}" style="background:${c.card};border:1px solid ${c.line};border-radius:16px;padding:28px 28px 24px">
${table(`${m.chip ? `<tr><td style="padding:0 0 14px"><span style="display:inline-block;background:${chipBg};color:${chipFg};font:600 12px ${FONT};padding:5px 12px;border-radius:999px;border:1px solid ${c.line}">${esc(m.chip)}</span></td></tr>` : ""}
<tr><td style="font:700 24px/1.35 ${FONT};color:${c.text};padding:0 0 8px">${esc(m.title)}</td></tr>
${m.intro ? `<tr><td style="font:15px/1.7 ${FONT};color:${c.body};padding:0 0 18px;white-space:pre-wrap">${esc(m.intro)}</td></tr>` : ""}
${rows ? `<tr><td>${table(rows)}</td></tr>` : ""}
${codes || pending ? `<tr><td>${table(codes + pending)}</td></tr>` : ""}
${todo ? `<tr><td>${table(todo)}</td></tr>` : ""}
${box ? `<tr><td>${table(box)}</td></tr>` : ""}
${button}
${tail ? `<tr><td>${table(tail)}</td></tr>` : ""}
${foot ? `<tr><td>${table(foot)}</td></tr>` : ""}`)}
</td></tr>
<tr><td style="padding:20px 8px 0;font:12px/1.7 ${FONT};color:${c.muted};text-align:center">${esc(look.footer)}</td></tr>
${look.promo?.text ? `<tr><td style="padding:10px 8px 0;font:12px/1.7 ${FONT};color:${c.muted};text-align:center">${look.promo.url ? `<a href="${esc(safeUrl(look.promo.url))}" style="color:${c.gold};text-decoration:none">${esc(look.promo.text)} →</a>` : esc(look.promo.text)}</td></tr>` : ""}
</table></td></tr></table></body></html>`;
}

export function renderMailText(m: MailContent, look: MailLook): string {
  const W = LAYOUT_WORDS[look.lang === "en" ? "en" : "zh"];
  const L: string[] = [look.brand, "", m.chip ? `[${m.chip}] ${m.title}` : m.title, ""];
  if (m.intro) L.push(m.intro, "");
  for (const [k, v] of m.rows ?? []) L.push(`${k}${W.sep}${v}`);
  for (const g of m.codes ?? []) {
    L.push("", `${g.name}${g.qty ? ` ${g.qty}` : ""}`);
    g.codes.forEach((code, i) => L.push(`  ${W.code(i + 1)}${W.sep}${code}`));
  }
  if (m.pending) L.push("", `${m.pending[0]}${W.sep}${m.pending[1]}`);
  if (m.todo && m.todo.length) { L.push("", `${W.todo}${W.sep}`); for (const x of m.todo) L.push(`  - ${x}`); }
  if (m.box) L.push("", `! ${m.box}`);
  if (m.button) L.push("", `${m.button.label}${W.sep}${safeUrl(m.button.url)}`);
  if (m.tail) L.push(m.tail);
  if (m.footLink && /^https:\/\//.test(m.footLink.url)) L.push("", `${m.footLink.text}：${m.footLink.url}`);
  L.push("", "--", look.footer);
  if (look.promo?.text) L.push(look.promo.url ? `${look.promo.text}：${safeUrl(look.promo.url)}` : look.promo.text);
  return L.join("\n");
}
