// Text checks for what the public types into applications (2026-10-23, after one IP sent ~2700
// card / agent applications straight to the server with proofs like "a", 40×"A" names and odd
// unicode). Pure functions, no database: the actions call them before anything is stored.
//
// "Printable" here means: no control characters (tabs / new lines only where a field is
// multi-line), no invisible format characters (bidi overrides, zero-width marks, BOM), no
// private-use or unassigned code points, no lone surrogates, no line/paragraph separators.
// Characters outside the basic plane are noise in a payment proof (real ones are ASCII: Alipay
// trade numbers, 0x… hashes, links); in names only letters are allowed there (rare CJK names),
// in free text also emoji.

export type TextKind = "proof" | "name" | "text";

const ALWAYS_BAD = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}\p{Zl}\p{Zp}]/u;
const ASTRAL = /[\u{10000}-\u{10FFFF}]/u;
const ASTRAL_LETTER = /^[\p{L}\p{M}]$/u;
const ASTRAL_TEXT = /^[\p{L}\p{M}\p{So}\p{Sk}]$/u;

/** True when every character is allowed for this kind of field. */
export function printable(s: string, kind: TextKind): boolean {
  for (const ch of s) {
    if (kind === "text" && (ch === "\n" || ch === "\r" || ch === "\t")) continue;
    // emoji sequences in free text join with ZWJ (a format character)
    if (kind === "text" && ch.codePointAt(0) === 0x200d) continue;
    if (ALWAYS_BAD.test(ch)) return false;
    if (ASTRAL.test(ch)) {
      if (kind === "proof") return false;
      if (kind === "name" && !ASTRAL_LETTER.test(ch)) return false;
      if (kind === "text" && !ASTRAL_TEXT.test(ch)) return false;
    }
  }
  return true;
}

/** Length in characters (code points), not UTF-16 units. */
export const charLen = (s: string) => [...s].length;

export type FieldCheck = { ok: true; value: string } | { ok: false; reason: string };

/**
 * Trim and check one field. `label` is the Chinese field name shown to the customer.
 * Reasons: field_required / field_too_long / field_invalid, each "code: 中文说明".
 */
export function checkField(raw: unknown, label: string, opts: { max: number; kind?: TextKind; required?: boolean }): FieldCheck {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) return opts.required === false ? { ok: true, value } : { ok: false, reason: `field_required: 请填写「${label}」` };
  if (charLen(value) > opts.max) return { ok: false, reason: `field_too_long: 「${label}」太长了，最多 ${opts.max} 个字` };
  if (!printable(value, opts.kind ?? "name")) return { ok: false, reason: `field_invalid: 「${label}」里有不支持的特殊字符，请删掉后再提交` };
  return { ok: true, value };
}

export const PROOF_MAX = 500;
/** Shortest real proof: Alipay trade numbers are 28+ digits, hashes 64+, order numbers in screenshots ~16. */
export const PROOF_MIN = 6;
/**
 * A payment proof as typed: trimmed, PROOF_MIN–PROOF_MAX characters, printable, no characters
 * outside the basic plane. Real formats all pass: Alipay trade numbers, 0x… / bare tx hashes,
 * https links, "支付宝 2026…" notes.
 */
export function checkProof(raw: unknown): FieldCheck {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) return { ok: false, reason: "proof_required: 请填写付款凭证" };
  if (charLen(value) > PROOF_MAX) return { ok: false, reason: `proof_too_long: 付款凭证太长了，最多 ${PROOF_MAX} 个字` };
  if (!printable(value, "proof")) return { ok: false, reason: "proof_invalid: 付款凭证里有不支持的特殊字符，请只填交易号、交易哈希或链接" };
  if (charLen(value) < PROOF_MIN) return { ok: false, reason: "proof_too_short: 付款凭证太短了，请填完整的交易号、交易哈希或链接" };
  return { ok: true, value };
}

export const EMAIL_MAX = 254;
const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[A-Za-z]{2,}$/;
/** An email address: trimmed, ≤254 characters, ASCII-printable, local@domain.tld. */
export function checkEmail(raw: unknown): FieldCheck {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value || value.length > EMAIL_MAX || !/^[\x21-\x7e]+$/.test(value) || !EMAIL_RE.test(value)) return { ok: false, reason: "email_invalid: 邮箱格式不对，请检查后再提交" };
  return { ok: true, value };
}
