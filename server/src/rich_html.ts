// 商品富文本 (2026-10-25, L1 第二段; docs/plans/商品富文本和横幅-开发清单.md 第 7-10 条).
// Allow-list HTML sanitizer with no dependencies. The input is tokenised and the output is
// rebuilt from scratch: only allowed tags with allowed attributes are written, every text
// and attribute value is escaped again, and open tags are always closed. Run on save AND
// before the storefront gets the HTML (the browser then renders it through RichContent,
// which keeps its own allow-list as the third layer).
//
// Kept: p h2 h3 ul ol li strong em a img blockquote hr br details summary,
//       div[data-callout=gold|red], div[data-snippet=<id>].
// Mapped: b → strong, i → em, h1 → h2, h4/h5/h6 → h3.
// Dropped with their content: script style iframe object embed svg math template form …
// Unwrapped (content kept): every other tag (span, div without the data attributes, font …).
// Never kept: style / class / id / on* attributes, any attribute not listed below.
// Links: http(s):// or a site path starting with one "/"; external ones get
//        target="_blank" rel="noopener noreferrer nofollow". Anything else: link removed, text kept.
// Images: only files uploaded to this site (/content-assets/<name>.png|jpg|webp).

export const CONTENT_ASSET_RE = /^\/content-assets\/[A-Za-z0-9][A-Za-z0-9_-]{0,80}\.(png|jpg|webp)$/;
export const MAX_RICH_HTML = 200_000;

const KEEP = new Set(["p", "h2", "h3", "ul", "ol", "li", "strong", "em", "a", "img", "blockquote", "hr", "br", "details", "summary", "div"]);
const RENAME: Record<string, string> = { b: "strong", i: "em", h1: "h2", h4: "h3", h5: "h3", h6: "h3" };
const VOID = new Set(["br", "hr", "img", "wbr", "input", "meta", "link", "area", "base", "col", "embed", "param", "source", "track"]);
// raw-text elements: their content is never markup, skip to the matching close tag
const RAW_DROP = new Set(["script", "style", "textarea", "title", "xmp", "iframe", "noembed", "noframes", "noscript", "plaintext"]);
// dropped together with everything inside
const DROP = new Set(["object", "embed", "svg", "math", "template", "form", "select", "button", "input", "head", "frameset", "frame", "applet", "canvas", "video", "audio", "picture", "source", "track", "map", "dialog", "portal", "base", "link", "meta"]);

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", colon: ":", tab: "\t", newline: "\n", sol: "/", lpar: "(", rpar: ")", period: ".", comma: "," };

/** Decode character references (named subset + numeric), as a browser would before it reads a URL. */
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);?/gi, (m, body: string) => {
    if (body[0] === "#") {
      const n = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (!Number.isFinite(n) || n < 0 || n > 0x10ffff) return "";
      try { return String.fromCodePoint(n); } catch { return ""; }
    }
    const v = NAMED[body.toLowerCase()];
    return v ?? m;
  });
}
export function escapeText(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function escapeAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

type Token =
  | { t: "text"; v: string }
  | { t: "open"; name: string; attrs: Record<string, string>; selfClose: boolean }
  | { t: "close"; name: string };

/** A small HTML tokenizer (comments, doctype and processing instructions are discarded). */
export function tokenize(html: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  const n = html.length;
  const pushText = (v: string) => { if (v) out.push({ t: "text", v: decodeEntities(v) }); };
  while (i < n) {
    const lt = html.indexOf("<", i);
    if (lt < 0) { pushText(html.slice(i)); break; }
    pushText(html.slice(i, lt));
    i = lt;
    if (html.startsWith("<!--", i)) {
      const end = html.indexOf("-->", i + 4);
      i = end < 0 ? n : end + 3;
      continue;
    }
    if (html[i + 1] === "!" || html[i + 1] === "?") {
      const end = html.indexOf(">", i + 2);
      i = end < 0 ? n : end + 1;
      continue;
    }
    const close = html[i + 1] === "/";
    const nameMatch = /^[a-zA-Z][a-zA-Z0-9-]*/.exec(html.slice(i + (close ? 2 : 1), i + (close ? 2 : 1) + 64));
    if (!nameMatch) {
      // a "<" that does not start a tag is text
      pushText("<");
      i += 1;
      continue;
    }
    const name = nameMatch[0].toLowerCase();
    let j = i + (close ? 2 : 1) + nameMatch[0].length;
    const attrs: Record<string, string> = {};
    let selfClose = false;
    // attributes
    while (j < n) {
      while (j < n && /[\s/]/.test(html[j]!)) { if (html[j] === "/" && html[j + 1] === ">") selfClose = true; j++; }
      if (j >= n || html[j] === ">") break;
      const an = /^[^\s/>=]+/.exec(html.slice(j, j + 256));
      if (!an) { j++; continue; }
      const attrName = an[0].toLowerCase();
      j += an[0].length;
      while (j < n && /\s/.test(html[j]!)) j++;
      let value = "";
      if (html[j] === "=") {
        j++;
        while (j < n && /\s/.test(html[j]!)) j++;
        const q = html[j];
        if (q === '"' || q === "'") {
          const end = html.indexOf(q, j + 1);
          value = html.slice(j + 1, end < 0 ? n : end);
          j = end < 0 ? n : end + 1;
        } else {
          const m = /^[^\s>]*/.exec(html.slice(j));
          value = m ? m[0] : "";
          j += value.length;
        }
      }
      if (!(attrName in attrs)) attrs[attrName] = decodeEntities(value);
    }
    i = j < n ? j + 1 : n;
    if (close) { out.push({ t: "close", name }); continue; }
    out.push({ t: "open", name, attrs, selfClose });
    if (RAW_DROP.has(name)) {
      // skip the raw text up to </name (case-insensitive); the close token is not needed
      const re = new RegExp(`</${name}[\\s/>]`, "i");
      const m = re.exec(html.slice(i));
      if (!m) { i = n; continue; }
      const endTag = html.indexOf(">", i + m.index);
      i = endTag < 0 ? n : endTag + 1;
      out.push({ t: "close", name });
    }
  }
  return out;
}

/** A safe link target, or null. http(s) and site paths ("/x", never "//x"). */
export function safeLink(raw: string): { href: string; external: boolean } | null {
  // browsers ignore ASCII whitespace and control characters inside a URL scheme
  const v = raw.replace(/[\u0000- \u007f-\u009f]/g, "");
  if (!v) return null;
  if (/^https?:\/\/[^/\\]/i.test(v)) {
    try {
      const u = new URL(v);
      if (u.protocol !== "https:" && u.protocol !== "http:") return null;
      if (u.username || u.password) return null;
      return { href: u.toString(), external: true };
    } catch { return null; }
  }
  if (v.startsWith("/") && !v.startsWith("//") && !v.startsWith("/\\")) return { href: v, external: false };
  return null;
}

export type SanitizeOptions = {
  /** Keep <div data-snippet="id"> placeholders (false inside a snippet: no nesting). */
  allowSnippets?: boolean;
};

/** Clean editor / pasted / translated HTML down to the allow-list. */
export function sanitizeRichHtml(input: string, opts: SanitizeOptions = {}): string {
  const allowSnippets = opts.allowSnippets ?? true;
  const html = String(input ?? "").slice(0, MAX_RICH_HTML * 2);
  const tokens = tokenize(html);
  const out: string[] = [];
  const stack: string[] = []; // allowed tags currently open (output names)
  const opened: (string | null)[] = []; // for every source open tag: the output tag or null (unwrapped)
  const srcStack: string[] = []; // source tag names, parallel to opened
  let dropDepth = 0;
  let dropName = "";
  for (const tok of tokens) {
    if (dropDepth > 0) {
      if (tok.t === "open" && tok.name === dropName && !tok.selfClose && !VOID.has(tok.name)) dropDepth++;
      else if (tok.t === "close" && tok.name === dropName) dropDepth--;
      continue;
    }
    if (tok.t === "text") {
      out.push(escapeText(tok.v));
      continue;
    }
    if (tok.t === "open") {
      const src = tok.name;
      if (RAW_DROP.has(src) || DROP.has(src)) {
        if (RAW_DROP.has(src)) { dropDepth = 1; dropName = src; continue; }
        if (!tok.selfClose && !VOID.has(src)) { dropDepth = 1; dropName = src; }
        continue;
      }
      const name = RENAME[src] ?? src;
      let emit: string | null = null;
      if (KEEP.has(name)) {
        const a = tok.attrs;
        if (name === "a") {
          const link = stack.includes("a") ? null : safeLink(a.href ?? "");
          if (link) emit = link.external ? `<a href="${escapeAttr(link.href)}" target="_blank" rel="noopener noreferrer nofollow">` : `<a href="${escapeAttr(link.href)}">`;
        } else if (name === "img") {
          const src2 = (a.src ?? "").trim();
          if (CONTENT_ASSET_RE.test(src2)) {
            const alt = (a.alt ?? "").replace(/[\u0000-\u001f]/g, " ").slice(0, 200);
            const dim = (k: string) => (/^\d{1,4}$/.test(a[k] ?? "") ? ` ${k}="${a[k]}"` : "");
            out.push(`<img src="${escapeAttr(src2)}" alt="${escapeAttr(alt)}"${dim("width")}${dim("height")} loading="lazy">`);
          }
          continue;
        } else if (name === "br" || name === "hr") {
          out.push(`<${name}>`);
          continue;
        } else if (name === "div") {
          const callout = (a["data-callout"] ?? "").trim().toLowerCase();
          const snippet = (a["data-snippet"] ?? "").trim();
          if (callout === "gold" || callout === "red") emit = `<div data-callout="${callout}">`;
          else if (allowSnippets && /^\d{1,9}$/.test(snippet)) {
            // a placeholder: never has content of its own
            out.push(`<div data-snippet="${Number(snippet)}"></div>`);
            if (!tok.selfClose) { dropDepth = 1; dropName = "div"; }
            continue;
          }
        } else if (name === "details") {
          emit = "<details>";
        } else {
          emit = `<${name}>`;
        }
      } else if (VOID.has(src) || tok.selfClose) {
        continue;
      }
      if (tok.selfClose && !emit) continue;
      if (emit) { out.push(emit); stack.push(name); }
      opened.push(emit ? name : null);
      srcStack.push(src);
      if (tok.selfClose && emit) { out.push(`</${name}>`); stack.pop(); opened.pop(); srcStack.pop(); }
      continue;
    }
    // close tag: find the matching source open tag
    const idx = srcStack.lastIndexOf(tok.name);
    if (idx < 0) continue;
    while (srcStack.length > idx) {
      srcStack.pop();
      const o = opened.pop();
      if (o) {
        const k = stack.lastIndexOf(o);
        if (k >= 0) {
          while (stack.length > k) out.push(`</${stack.pop()}>`);
        }
      }
    }
  }
  while (stack.length) out.push(`</${stack.pop()}>`);
  // (length is checked by the caller: cutting here could split a tag)
  return out.join("").replace(/(<p><\/p>\s*)+/g, "").trim();
}

/** Snippet ids used by a document (<div data-snippet="id">). */
export function snippetIdsOf(html: string): number[] {
  const ids = new Set<number>();
  for (const m of html.matchAll(/<div data-snippet="(\d{1,9})"><\/div>/g)) ids.add(Number(m[1]));
  return [...ids];
}

/** Expand snippet placeholders one level deep (a snippet inside a snippet is removed). */
export function expandSnippets(html: string, snippets: Map<number, string>): string {
  return html.replace(/<div data-snippet="(\d{1,9})"><\/div>/g, (_m, id: string) => {
    const body = snippets.get(Number(id)) ?? "";
    return body.replace(/<div data-snippet="\d{1,9}"><\/div>/g, "");
  });
}

const BLOCK = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "li", "blockquote", "div", "details", "summary", "ul", "ol", "tr", "section", "article"]);
/** Plain text of (sanitized) HTML for AI 客服 / search: tags gone, images by their alt text. */
export function htmlToPlainText(html: string): string {
  const parts: string[] = [];
  for (const tok of tokenize(html)) {
    if (tok.t === "text") parts.push(tok.v);
    else if (tok.t === "open") {
      if (tok.name === "br") parts.push("\n");
      else if (tok.name === "img" && tok.attrs.alt) parts.push(` ${tok.attrs.alt} `);
      else if (tok.name === "li") parts.push("\n- ");
      else if (BLOCK.has(tok.name)) parts.push("\n");
    } else if (BLOCK.has(tok.name)) parts.push("\n");
  }
  return parts.join("").replace(/ /g, " ").replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{2,}/g, "\n").trim();
}

/** Old plain-text intro / 购买必读 → paragraphs (blank line = new paragraph, single newline = <br>). */
export function plainTextToHtml(text: string): string {
  const t = String(text ?? "").replace(/\r\n?/g, "\n").trim();
  if (!t) return "";
  return t.split(/\n{2,}/).map((para) => `<p>${para.split("\n").map(escapeText).join("<br>")}</p>`).join("");
}
