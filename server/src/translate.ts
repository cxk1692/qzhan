// automatic translation, hand edits kept). One request translates a batch of Chinese
// strings to English through the Anthropic Messages API; the key is a sealed admin
// setting (ai_anthropic_api_key, shared with AI 客服) and never leaves the server.
// ANTHROPIC_API_BASE lets tests point this at a local fake.
import { createHash } from "node:crypto";

export const TRANSLATE_MODEL_DEFAULT = "claude-haiku-5-5";
export const TRANSLATED_FIELDS: Record<string, string[]> = {
  spec: ["name", "description", "intro", "mustRead"],
  brand: ["name", "subtitle", "description"],
  category: ["name", "description"],
};

export function sourceHash(text: string): string {
  return createHash("sha256").update(text.trim()).digest("hex").slice(0, 24);
}

export type TranslateItem = { id: string; text: string };

/** Translate the items to English; missing ids come back untranslated (caller retries later). */
export async function translateToEnglish(apiKey: string, items: TranslateItem[], opts: { model?: string; fetchImpl?: typeof fetch; timeoutMs?: number; html?: boolean } = {}): Promise<Record<string, string>> {
  if (items.length === 0) return {};
  const base = (process.env.ANTHROPIC_API_BASE || "https://api.anthropic.com").replace(/\/+$/, "");
  const fetchImpl = opts.fetchImpl ?? fetch;
  const payload = items.map((it) => ({ id: it.id, zh: it.text }));
  const system = [
    "You translate product copy for a Chinese online shop (AI accounts, gift codes, virtual cards) into natural, concise English for customers.",
    "Keep product names, brand names, prices, numbers, URLs, placeholders like {{x}} and line breaks exactly as they are; do not add or drop information; do not translate the Chinese word 卡密 as 'card secret' (use 'code').",
    // 商品富文本 (2026-10-25): product descriptions are HTML; the answer is sanitized again before use
    ...(opts.html ? ["The texts are HTML: keep every tag and attribute exactly as given and translate only the visible text (and img alt text)."] : []),
    "Answer with ONLY a JSON object mapping each id to its English text, no markdown, no commentary.",
  ].join(" ");
  const res = await fetchImpl(`${base}/v1/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({ model: opts.model || TRANSLATE_MODEL_DEFAULT, max_tokens: 4000, system, messages: [{ role: "user", content: JSON.stringify(payload) }] }),
    signal: AbortSignal.timeout(opts.timeoutMs ?? 60_000),
  });
  if (!res.ok) throw new Error(`translate: HTTP ${res.status} ${(await res.text().catch(() => "")).slice(0, 200)}`);
  const data = (await res.json()) as { content?: { type: string; text?: string }[] };
  const text = (data.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "").join("");
  const start = text.indexOf("{"), end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("translate: no JSON in the answer");
  const parsed = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const it of items) {
    const v = parsed[it.id];
    if (typeof v === "string" && v.trim()) out[it.id] = v.trim();
  }
  return out;
}
