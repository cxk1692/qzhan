import { useMemo, type ReactNode } from "react";
import activityBybitCover from "./assets/activity-bybit-cover.webp";
import activityAiCover from "./assets/activity-ai-cover.webp";
import activityAiBody from "./assets/activity-ai-body.webp";

// Shared customer-grade rich-content rendering: used by the storefront
// article pages AND by the admin activity review queue, so what a reviewer
// previews is exactly what customers see.
export const COVER_IMAGES: Record<string, string> = {
  bybit: activityBybitCover,
  ai: activityAiCover,
};
export const BODY_IMAGES: Record<string, string> = {
  "asset:bybit-cover": activityBybitCover,
  "asset:ai-cover": activityAiCover,
  "asset:ai-body": activityAiBody,
};

export function coverSrc(a: { coverKey: string; content?: string }): string | null {
  const builtInCover = COVER_IMAGES[a.coverKey];
  if (builtInCover) return builtInCover;
  if (typeof DOMParser === "undefined" || !a.content) return null;

  const doc = new DOMParser().parseFromString(a.content, "text/html");
  for (const image of Array.from(doc.querySelectorAll("img"))) {
    const srcRaw = image.getAttribute("src") ?? "";
    const src = BODY_IMAGES[srcRaw] ?? srcRaw;
    const isOwned = Object.values(BODY_IMAGES).includes(src);
    const isSafeRemote = src.startsWith("https://") || src.startsWith("http://");
    if (isOwned || isSafeRemote) return src;
  }
  return null;
}

export function RichContent({ html }: { html: string }) {
  const nodes = useMemo<ReactNode[]>(() => {
    if (typeof window === "undefined" || !html) return [];
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, "text/html");
    // strip dangerous elements entirely
    doc.querySelectorAll("script, style, iframe, object, embed, form, link, meta, title").forEach((el) => el.remove());
    const allowedTags = new Set(["P", "H2", "H3", "H4", "UL", "OL", "LI", "STRONG", "B", "EM", "I", "A", "IMG", "BLOCKQUOTE", "BR"]);
    const renderNode = (node: Node, key: string): ReactNode => {
      if (node.nodeType === Node.TEXT_NODE) return node.textContent;
      if (node.nodeType !== Node.ELEMENT_NODE) return null;
      const el = node as HTMLElement;
      const tag = el.tagName.toUpperCase();
      if (!allowedTags.has(tag)) {
        // unwrap disallowed element, keep its children as text/blocks
        return Array.from(el.childNodes).map((c, i) => renderNode(c, `${key}-${i}`));
      }
      const children = Array.from(el.childNodes).map((c, i) => renderNode(c, `${key}-${i}`));
      switch (tag) {
        case "P": return <p key={key} className="mt-3 text-[14.5px] leading-[1.9] text-[#222] first:mt-0">{children}</p>;
        case "H2": return <h2 key={key} className="font-display mt-6 text-[19px] font-black leading-snug text-black first:mt-0">{children}</h2>;
        case "H3": return <h3 key={key} className="font-display mt-5 text-[16px] font-black leading-snug text-black">{children}</h3>;
        case "H4": return <h4 key={key} className="font-display mt-4 text-[15px] font-black text-black">{children}</h4>;
        case "UL": return <ul key={key} className="mt-3 list-disc space-y-1.5 pl-5 text-[14.5px] leading-[1.8] text-[#222]">{children}</ul>;
        case "OL": return <ol key={key} className="mt-3 list-decimal space-y-1.5 pl-5 text-[14.5px] leading-[1.8] text-[#222]">{children}</ol>;
        case "LI": return <li key={key}>{children}</li>;
        case "STRONG": case "B": return <strong key={key} className="font-black">{children}</strong>;
        case "EM": case "I": return <em key={key}>{children}</em>;
        case "BLOCKQUOTE": return <blockquote key={key} className="mt-4 rounded-[16px] border-2 border-[#dde4ef] bg-[#f7f9fc] p-4 text-[14px] leading-relaxed text-[#333]">{children}</blockquote>;
        case "BR": return <br key={key} />;
        case "A": {
          const hrefRaw = el.getAttribute("href") ?? "";
          const href = BODY_IMAGES[hrefRaw] ?? hrefRaw;
          const isSafe = href.startsWith("https://") || href.startsWith("http://") || (href.startsWith("/") && !href.startsWith("//")) || href.startsWith("#");
          if (!isSafe) return <span key={key}>{children}</span>;
          return <a key={key} href={href} target="_blank" rel="noreferrer" className="font-bold underline decoration-2 underline-offset-2" style={{ color: "#0b5fa5" }}>{children}</a>;
        }
        case "IMG": {
          const srcRaw = el.getAttribute("src") ?? "";
          const src = BODY_IMAGES[srcRaw] ?? srcRaw;
          const isOwned = Object.values(BODY_IMAGES).includes(src);
          const isSafeRemote = src.startsWith("https://") || src.startsWith("http://");
          if (!isOwned && !isSafeRemote) return null;
          const alt = el.getAttribute("alt") ?? "";
          return <img key={key} src={src} alt={alt} className="mt-4 w-full rounded-[20px] border-2 border-[#dde4ef] object-cover" loading="lazy" />;
        }
        default: return <span key={key}>{children}</span>;
      }
    };
    return Array.from(doc.body.childNodes).map((n, i) => renderNode(n, `n-${i}`));
  }, [html]);
  // If content is plain text (legacy help articles), render as paragraphs
  const isHtml = /<\/?(p|h2|h3|ul|ol|li|a|img|strong|blockquote)[\s>]/i.test(html);
  if (!isHtml) {
    return <div>{html.split(/\n{2,}/).map((para, i) => <p key={i} className="mt-3 whitespace-pre-line text-[14.5px] leading-[1.9] text-[#222] first:mt-0">{para}</p>)}</div>;
  }
  return <div>{nodes}</div>;
}

// 2026-10-20: links coming from settings or an upstream API are only followed
// when they are web / mail / Telegram links (a "javascript:" URL would run).
export function safeHref(url: string | null | undefined): string | undefined {
  const u = (url ?? "").trim();
  return /^(https?:\/\/|mailto:|tg:\/\/)/i.test(u) ? u : undefined;
}

// 商品富文本 (2026-10-25, phase5-rich-content.md): product descriptions and 购买必读.
// The server already cleaned the HTML twice (on save and on the way out); this is the third
// allow-list, and React builds the elements itself (no innerHTML). Colours follow the theme
// variables, so all five storefront themes work. Articles keep using RichContent above.
const CONTENT_IMG_RE = /^\/content-assets\/[A-Za-z0-9][A-Za-z0-9_-]{0,80}\.(png|jpg|webp)$/;
export function ProductRichContent({ html, className }: { html: string; className?: string }) {
  const nodes = useMemo<ReactNode[]>(() => {
    if (typeof window === "undefined" || !html) return [];
    const doc = new DOMParser().parseFromString(html, "text/html");
    doc.querySelectorAll("script, style, iframe, object, embed, form, link, meta, title, svg, math, template").forEach((el) => el.remove());
    const text = { color: "var(--xp-body-text, var(--xp-text))" } as const;
    const render = (node: Node, key: string): ReactNode => {
      if (node.nodeType === Node.TEXT_NODE) return node.textContent;
      if (node.nodeType !== Node.ELEMENT_NODE) return null;
      const el = node as HTMLElement;
      const kids = () => Array.from(el.childNodes).map((c, i) => render(c, `${key}-${i}`));
      switch (el.tagName.toUpperCase()) {
        case "P": return <p key={key} className="mt-2.5 text-[14px] leading-[1.85] first:mt-0" style={text}>{kids()}</p>;
        case "H2": return <h2 key={key} className="font-display mt-5 text-[17px] font-black leading-snug first:mt-0" style={{ color: "var(--xp-text)" }}>{kids()}</h2>;
        case "H3": return <h3 key={key} className="font-display mt-4 text-[15px] font-black leading-snug first:mt-0" style={{ color: "var(--xp-text)" }}>{kids()}</h3>;
        case "UL": return <ul key={key} className="mt-2.5 list-disc space-y-1 pl-5 text-[14px] leading-[1.8]" style={text}>{kids()}</ul>;
        case "OL": return <ol key={key} className="mt-2.5 list-decimal space-y-1 pl-5 text-[14px] leading-[1.8]" style={text}>{kids()}</ol>;
        case "LI": return <li key={key}>{kids()}</li>;
        case "STRONG": case "B": return <strong key={key} className="font-black" style={{ color: "var(--xp-text)" }}>{kids()}</strong>;
        case "EM": case "I": return <em key={key}>{kids()}</em>;
        case "BR": return <br key={key} />;
        case "HR": return <hr key={key} className="my-4 border-0 border-t" style={{ borderColor: "var(--xp-border)" }} />;
        case "BLOCKQUOTE": return <blockquote key={key} className="mt-3 border-l-[3px] pl-3 text-[13.5px] leading-relaxed" style={{ borderColor: "var(--xp-border-strong)", color: "var(--xp-dim)" }}>{kids()}</blockquote>;
        case "DETAILS": return <details key={key} className="mt-3 rounded-[14px] border px-3 py-2" style={{ borderColor: "var(--xp-border)" }}>{kids()}</details>;
        case "SUMMARY": return <summary key={key} className="cursor-pointer text-[13.5px] font-black" style={{ color: "var(--xp-text)" }}>{kids()}</summary>;
        case "DIV": {
          const callout = el.getAttribute("data-callout");
          if (callout === "gold" || callout === "red") {
            return <div key={key} role="note" className="mt-3 rounded-[14px] border p-3 text-[13.5px] leading-relaxed" style={callout === "gold" ? { background: "var(--xp-tint-gold-bg)", borderColor: "var(--xp-border-strong)", color: "var(--xp-tint-gold-text)" } : { background: "var(--xp-tint-red-bg)", borderColor: "var(--xp-border-strong)", color: "var(--xp-danger-text)" }}>{kids()}</div>;
          }
          if (el.hasAttribute("data-snippet")) return null; // the server expands snippets
          return <span key={key}>{kids()}</span>;
        }
        case "A": {
          const href = (el.getAttribute("href") ?? "").trim();
          const external = /^https?:\/\//i.test(href);
          const internal = href.startsWith("/") && !href.startsWith("//") && !href.startsWith("/\\");
          if (!external && !internal) return <span key={key}>{kids()}</span>;
          return <a key={key} href={href} {...(external ? { target: "_blank", rel: "noopener noreferrer nofollow" } : {})} className="font-bold underline underline-offset-2" style={{ color: "var(--xp-blue-text)" }}>{kids()}</a>;
        }
        case "IMG": {
          const src = el.getAttribute("src") ?? "";
          if (!CONTENT_IMG_RE.test(src)) return null;
          const w = Number(el.getAttribute("width")) || undefined, h = Number(el.getAttribute("height")) || undefined;
          return <img key={key} src={src} alt={el.getAttribute("alt") ?? ""} width={w} height={h} loading="lazy" decoding="async" className="mt-3 h-auto w-full rounded-[16px] border" style={{ borderColor: "var(--xp-border)" }} />;
        }
        default: return <span key={key}>{kids()}</span>;
      }
    };
    return Array.from(doc.body.childNodes).map((n, i) => render(n, `r-${i}`));
  }, [html]);
  if (!html) return null;
  return <div className={className}>{nodes}</div>;
}
