// 很容易看漏，可以做全一点，醒目一点")。Everything delivered is shown in full: every code on
// its own row with its own 复制 button, 账号 / 密码 apart, links clickable, long text with its
// line breaks. A cart shows all its items in one card with 全部复制. Colours come from the
// --xp-* theme variables, so every theme keeps its look.
import { useState, type CSSProperties } from "react";
import { tf, tz } from "./i18n";
import { safeHref } from "./rich";

export type DeliveryItem =
  | { kind: "code"; value: string }
  | { kind: "link"; value: string }
  | { kind: "account"; account: string; password: string }
  | { kind: "text"; value: string };

export type DeliveryGroup = { key: string; title?: string; items: DeliveryItem[] };

const CJK = /[㐀-䶿一-鿿豈-﫿]/u;
const LINK = /^https?:\/\/\S+$/i;

/** Service orders without anything to copy are stored as 交付凭证-<订单号>. */
export function isPlaceholderDelivery(raw: string | null | undefined): boolean {
  return !raw || !raw.trim() || /^交付凭证-/.test(raw.trim());
}

// 账号和密码：制表符 / ---- / 冒号 / 空格分开的两段
function splitAccount(line: string): { account: string; password: string } | null {
  const v = line.trim();
  const tab = v.indexOf("\t");
  if (tab > 0) {
    const account = v.slice(0, tab).trim();
    const password = v.slice(tab + 1).trim();
    if (account && password) return { account, password };
  }
  const pair = v.match(/^(\S+?)\s*-{3,}\s*(\S.*)$/u) ?? v.match(/^([^\s:：]+)\s*[:：]\s*([^\s:：]+)$/u) ?? v.match(/^(\S+)[ \t]+(\S+)$/u);
  return pair?.[1] && pair[2] ? { account: pair[1], password: pair[2].trim() } : null;
}

function parseLine(line: string, allowAccount: boolean): DeliveryItem | null {
  if (LINK.test(line)) return { kind: "link", value: line };
  if (allowAccount) {
    const acc = splitAccount(line);
    if (acc) return { kind: "account", ...acc };
  }
  if (!/\s/u.test(line) && !CJK.test(line)) return { kind: "code", value: line };
  return null;
}

/**
 * One order's delivered content as rows. Several lines that are each a code, a link or an
 * account become one row each; anything else stays one block of text with its line breaks.
 */
export function parseDelivery(raw: string | null | undefined, type = ""): DeliveryItem[] {
  if (isPlaceholderDelivery(raw)) return [];
  const text = String(raw).replace(/\r\n?/g, "\n").replace(/^\n+|\s+$/g, "");
  if (type === "long_text" || type === "text") return [{ kind: "text", value: text }];
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const allowAccount = type !== "code" && type !== "link";
  if (lines.length === 1) {
    const one = parseLine(lines[0]!, allowAccount);
    return [one ?? { kind: "text", value: lines[0]! }];
  }
  const items = lines.map((l) => parseLine(l, allowAccount));
  if (items.every((x): x is DeliveryItem => x !== null)) return items;
  return [{ kind: "text", value: text }];
}

function itemText(item: DeliveryItem): string {
  return item.kind === "account" ? `${tz("账号")}：${item.account}\n${tz("密码")}：${item.password}` : item.value;
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // older phones / pages without clipboard permission
    try {
      const area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(area);
      return ok;
    } catch {
      return false;
    }
  }
}

const MONO = "ui-monospace, 'SFMono-Regular', Menlo, Consolas, 'Courier New', monospace";
const valueStyle: CSSProperties = { fontFamily: MONO, color: "var(--xp-text)", wordBreak: "break-all", overflowWrap: "anywhere", whiteSpace: "pre-wrap" };
const rowStyle: CSSProperties = { background: "var(--xp-inset)", border: "1.5px solid var(--xp-border-strong)" };

function CopyButton({ text, tag, copied, onCopy, label }: { text: string; tag: string; copied: string; onCopy: (text: string, tag: string) => void; label: string }) {
  const done = copied === tag;
  return (
    <button
      type="button"
      aria-label={label}
      onClick={() => onCopy(text, tag)}
      className="jelly-press flex-none rounded-full px-3.5 py-1.5 text-[13px] font-black"
      style={{ minHeight: 34, minWidth: 64, background: done ? "var(--xp-tint-green-bg)" : "var(--xp-surface-3)", color: done ? "var(--xp-success-text)" : "var(--xp-text)", border: "1.5px solid var(--xp-border-strong)" }}
    >
      {done ? tz("已复制") : tz("复制")}
    </button>
  );
}

export function DeliveryCard({ groups, pendingCount = 0, cart = false }: { groups: DeliveryGroup[]; pendingCount?: number; cart?: boolean }) {
  const [copied, setCopied] = useState("");
  const [failed, setFailed] = useState(false);
  const all = groups.flatMap((g) => g.items);
  if (all.length === 0) return null;
  const onCopy = (text: string, tag: string) => {
    void copyText(text).then((ok) => {
      setFailed(!ok);
      if (!ok) return;
      setCopied(tag);
      window.setTimeout(() => setCopied((c) => (c === tag ? "" : c)), 1600);
    });
  };
  const n = all.length;
  const count = all.every((x) => x.kind === "code") ? tf("共 {0} 张", n) : all.every((x) => x.kind === "account") ? tf("共 {0} 个账号", n) : tf("共 {0} 项", n);
  const label = (item: DeliveryItem, i: number) => {
    if (item.kind === "code") return tf("卡密 {0}", i);
    if (item.kind === "link") return tf("链接 {0}", i);
    if (item.kind === "account") return tf("账号 {0}", i);
    return n > 1 ? tf("内容 {0}", i) : tz("内容");
  };
  let index = 0;
  return (
    <section
      aria-label={tz("交付内容")}
      className="mt-3 rounded-[20px] p-3.5 sm:p-4"
      style={{ border: "2px solid var(--xp-gold)", background: "linear-gradient(var(--xp-tint-gold-bg), var(--xp-tint-gold-bg)), var(--xp-surface)", boxShadow: "var(--xp-card-shadow)" }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <h3 className="font-display text-[18px] font-black leading-none" style={{ color: "var(--xp-tint-gold-text)" }}>{cart ? tz("本次付款的交付内容") : tz("交付内容")}</h3>
          <span className="flex-none rounded-full px-2.5 py-1 text-[12px] font-black" style={{ background: "var(--xp-gold)", color: "var(--xp-on-accent)" }}>{count}</span>
        </div>
        {n > 1 || all[0]?.kind === "account" ? (
          <button
            type="button"
            onClick={() => onCopy(all.map(itemText).join("\n"), "all")}
            className="jelly-press flex-none rounded-full px-4 py-2 text-[13px] font-black"
            style={{ minHeight: 36, background: "var(--xp-btn-bg)", color: "var(--xp-btn-text)", border: "2px solid var(--xp-btn-border)" }}
          >
            {copied === "all" ? tz("已复制全部") : tz("全部复制")}
          </button>
        ) : null}
      </div>
      <p className="mt-2 text-[12.5px] font-bold leading-relaxed" style={{ color: "var(--xp-body-text)" }}>
        {tz("请现在就复制保存好。交付邮件里也有同样的内容（金额较大的订单，邮件里是查看按钮）。")}
      </p>
      {failed ? <p role="alert" className="mt-1 text-[12px] font-bold" style={{ color: "var(--xp-danger-text)" }}>{tz("这个浏览器不让自动复制，请长按内容手动复制。")}</p> : null}
      <div className="mt-3 space-y-3">
        {groups.filter((g) => g.items.length > 0).map((g) => (
          <div key={g.key}>
            {g.title ? <p className="mb-1.5 text-[12.5px] font-black" style={{ color: "var(--xp-dim)" }}>{g.title}</p> : null}
            <ol className="space-y-2">
              {g.items.map((item) => {
                index += 1;
                const i = index;
                const tag = `${g.key}-${i}`;
                if (item.kind === "account") {
                  return (
                    <li key={tag} className="rounded-[14px] px-3 py-2.5" style={rowStyle}>
                      <p className="text-[12px] font-bold" style={{ color: "var(--xp-dim)" }}>{label(item, i)}</p>
                      {([["账号", item.account, "a"], ["密码", item.password, "p"]] as const).map(([name, value, part]) => (
                        <div key={part} className={part === "p" ? "mt-2.5 border-t pt-2.5" : "mt-2"} style={part === "p" ? { borderColor: "var(--xp-border)" } : undefined}>
                          <div className="flex items-center justify-between gap-2">
                            <span className="rounded-[8px] px-2 py-1 text-[12px] font-black" style={{ background: "var(--xp-surface-3)", color: "var(--xp-tint-gold-text)" }}>{tz(name)}</span>
                            <CopyButton text={value} tag={`${tag}-${part}`} copied={copied} onCopy={onCopy} label={tf("复制{0} {1}", tz(name), i)} />
                          </div>
                          <div className="mt-1.5 select-all text-[17px] font-bold leading-snug" style={valueStyle}>{value}</div>
                        </div>
                      ))}
                    </li>
                  );
                }
                const href = item.kind === "link" ? safeHref(item.value) : undefined;
                return (
                  <li key={tag} className="rounded-[14px] px-3 py-2.5" style={rowStyle}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[12px] font-bold" style={{ color: "var(--xp-dim)" }}>{label(item, i)}</span>
                      <CopyButton text={item.value} tag={tag} copied={copied} onCopy={onCopy} label={tf("复制{0}", label(item, i))} />
                    </div>
                    {href ? (
                      <a href={href} target="_blank" rel="noopener noreferrer" className="mt-1.5 block select-all text-[16px] font-bold leading-snug underline" style={{ ...valueStyle, color: "var(--xp-blue-text)" }}>{item.value}</a>
                    ) : (
                      <div className={`mt-1.5 select-all font-bold ${item.kind === "text" ? "text-[15px] leading-relaxed" : "text-[17px] leading-snug tracking-[0.02em]"}`} style={valueStyle}>{item.value}</div>
                    )}
                  </li>
                );
              })}
            </ol>
          </div>
        ))}
      </div>
      {pendingCount > 0 ? <p className="mt-3 text-[12.5px] font-bold" style={{ color: "var(--xp-dim)" }}>{tf("还有 {0} 件在办理或等补货，到了会自动补发，也会显示在这里。", pendingCount)}</p> : null}
    </section>
  );
}

/** A delivered service order: nothing to copy, just say it is done. */
export function DeliveryDoneNote() {
  return (
    <p className="mt-3 rounded-[14px] px-3 py-2.5 text-[13px] font-black" style={{ background: "var(--xp-tint-green-bg)", color: "var(--xp-success-text)" }}>
      {tz("已办理完成，这一单没有需要复制的卡密。")}
    </p>
  );
}
