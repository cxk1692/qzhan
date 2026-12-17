// 商品富文本: the allow-list sanitizer (no server needed).
import { expect, test } from "bun:test";
import { expandSnippets, htmlToPlainText, plainTextToHtml, safeLink, sanitizeRichHtml as clean, snippetIdsOf } from "../src/rich_html";

test("script, style, iframe, svg and their contents are removed", () => {
  expect(clean(`<p>Hi <b>there</b><script>alert(1)</script></p>`)).toBe("<p>Hi <strong>there</strong></p>");
  expect(clean(`<style>p{color:red}</style><iframe src="https://e.com"></iframe><svg><a href="https://x.com">s</a></svg>t`)).toBe("t");
  expect(clean(`<SCRIPT>alert(1)</SCRIPT >x`)).toBe("x");
  expect(clean(`<object data="x"><p>in</p></object><template><p>t</p></template>ok`)).toBe("ok");
  expect(clean(`<scr<script>ipt>alert(1)</script>`)).not.toContain("<script");
});

test("event handlers, style, class and unknown attributes never survive", () => {
  const out = clean(`<p style="color:red" class="x" id="y" onclick="alert(1)">a</p><img src=x onerror=alert(1)><img src="/content-assets/abc.png" onerror="x" alt='a"b'>`);
  expect(out).toBe(`<p>a</p><img src="/content-assets/abc.png" alt="a&quot;b" loading="lazy">`);
  expect(out).not.toMatch(/on\w+=|style=|class=/i);
});

test("links: only http(s) or one-slash site paths; javascript: and //evil are removed, text kept", () => {
  expect(clean(`<a href="javascript:alert(1)">x</a>`)).toBe("x");
  expect(clean(`<a href="java&#x09;script:alert(1)">y</a>`)).toBe("y");
  expect(clean(`<a href="javascript&#58;alert(1)">y</a>`)).toBe("y");
  expect(clean(`<a href=" JAVASCRIPT:alert(1)">y</a>`)).toBe("y");
  expect(clean(`<a href="data:text/html,x">d</a>`)).toBe("d");
  expect(clean(`<a href="//evil.com">z</a>`)).toBe("z");
  expect(clean(`<a href="/\\evil.com">z</a>`)).toBe("z");
  expect(clean(`<a href="https://ok.com/a?b=1&amp;c=2" onclick="y">ok</a>`)).toBe(`<a href="https://ok.com/a?b=1&amp;c=2" target="_blank" rel="noopener noreferrer nofollow">ok</a>`);
  expect(clean(`<a href="/zh/help">in</a>`)).toBe(`<a href="/zh/help">in</a>`);
  expect(safeLink("https://user:pw@x.com")).toBeNull();
});

test("images: only files uploaded to this site", () => {
  expect(clean(`<img src="https://evil.com/a.png">`)).toBe("");
  expect(clean(`<img src="//evil.com/a.png">`)).toBe("");
  expect(clean(`<img src="data:image/png;base64,AAAA">`)).toBe("");
  expect(clean(`<img src="/content-assets/../secret.png">`)).toBe("");
  expect(clean(`<img src="/content-assets/a.svg">`)).toBe("");
  expect(clean(`<img src="/content-assets/c-1a2b.webp" width="800" height="x">`)).toBe(`<img src="/content-assets/c-1a2b.webp" alt="" width="800" loading="lazy">`);
});

test("callouts, details and snippets; a snippet cannot contain another", () => {
  expect(clean(`<div data-callout="gold" class="x"><p>c</p></div><div data-callout="blue">b</div>`)).toBe(`<div data-callout="gold"><p>c</p></div>b`);
  expect(clean(`<div data-snippet="5">junk<div>x</div>more</div>after`)).toBe(`<div data-snippet="5"></div>after`);
  expect(clean(`<div data-snippet="5"></div>`, { allowSnippets: false })).toBe("");
  expect(clean(`<details open><summary>S</summary><p>body</p></details><hr/><br>`)).toBe(`<details><summary>S</summary><p>body</p></details><hr><br>`);
  const html = `<p>a</p><div data-snippet="1"></div><div data-snippet="2"></div>`;
  expect(snippetIdsOf(html)).toEqual([1, 2]);
  // snippet 1 refers to snippet 2 (and itself): expanded one level only, no loop
  const out = expandSnippets(html, new Map([[1, `<p>one</p><div data-snippet="1"></div><div data-snippet="2"></div>`], [2, `<p>two</p>`]]));
  expect(out).toBe(`<p>a</p><p>one</p><p>two</p>`);
});

test("broken nesting is closed and text is escaped again", () => {
  expect(clean(`<p><strong>x</p>y</strong>`)).toBe("<p><strong>x</strong></p>y");
  expect(clean(`&lt;script&gt;alert(1)&lt;/script&gt; <x-foo>t</x-foo> <!-- c --> < notatag`)).toBe("&lt;script&gt;alert(1)&lt;/script&gt; t  &lt; notatag");
  expect(clean(`<a href="https://a.com">1<a href="https://b.com">2</a></a>`)).toBe(`<a href="https://a.com/" target="_blank" rel="noopener noreferrer nofollow">12</a>`);
  expect(clean(`<p>unclosed <em>em`)).toBe("<p>unclosed <em>em</em></p>");
});

test("plain text for AI 客服 and old text to paragraphs", () => {
  expect(htmlToPlainText(`<h2>T</h2><p>a<br>b</p><ul><li>x</li><li>y</li></ul><img src="/content-assets/a.png" alt="图">`)).toBe("T\na\nb\n- x\n- y\n图");
  expect(plainTextToHtml("第一段\n第二行\n\n第二段 <b>")).toBe("<p>第一段<br>第二行</p><p>第二段 &lt;b&gt;</p>");
  expect(plainTextToHtml("  ")).toBe("");
});
