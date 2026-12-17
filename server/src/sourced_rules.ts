// 选品池 (2026-10-27, 0193): one product with several specs, and 「手动发货」.
// Pure rules shared by checkout, the storefront and the admin / agent actions.

/** The pseudo fulfilment instance of a manual sourced order: its one step waits (待人工) until the agent or the owner clicks 已交付. */
export const SOURCED_MANUAL_KEY = "sourced-manual";
/** 手动发货 switch (0/1, default 0). Off: no new manual products, manual products hidden from agent shops and refused at checkout. */
export const SOURCED_MANUAL_SETTING = "sourced_manual_delivery_enabled";
/** The 办理方式 name a manual sourced order shows (storefront, order, emails). */
export const SOURCED_MANUAL_FUL_NAME = "人工发货";
/** Not delivered after this long: flagged (overdue) in the 待手动发货 lists. */
export const SOURCED_MANUAL_OVERDUE_MS = 24 * 3600_000;

export const SOURCED_FIELD_TYPES = ["text", "account", "link", "contact"] as const;
export type SourcedFieldType = (typeof SOURCED_FIELD_TYPES)[number];
export type SourcedField = { key: string; label: string; type: SourcedFieldType; required: boolean; placeholder: string; secret: boolean };
export type SourcedDeliveryMode = "voucher" | "manual";

const KEY_RE = /^[a-z][a-z0-9_]{0,23}$/;
const MAX_FIELDS = 10;

export function parseSourcedFields(json: string | null | undefined): SourcedField[] {
  let raw: unknown;
  try { raw = JSON.parse(json || "[]"); } catch { return []; }
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((f) => {
    if (!f || typeof f !== "object") return [];
    const o = f as Record<string, unknown>;
    const key = String(o.key ?? "");
    if (!KEY_RE.test(key)) return [];
    const type = (SOURCED_FIELD_TYPES as readonly string[]).includes(String(o.type)) ? (String(o.type) as SourcedFieldType) : "text";
    return [{ key, label: String(o.label ?? key), type, required: o.required === true, placeholder: String(o.placeholder ?? ""), secret: o.secret === true }];
  });
}

/** Checks the fields the owner typed in the editor; keeps a field's key when it has one, else gives it the next free f1, f2 … */
export function normalizeSourcedFields(input: { key?: string; label: string; type: string; required?: boolean; placeholder?: string; secret?: boolean }[]): { ok: true; fields: SourcedField[] } | { ok: false; reason: string } {
  if (input.length > MAX_FIELDS) return { ok: false, reason: `too_many_fields: 最多 ${MAX_FIELDS} 项资料` };
  const used = new Set(input.map((f) => (f.key ?? "").trim()).filter((k) => KEY_RE.test(k)));
  const labels = new Set<string>();
  let n = 1;
  const fields: SourcedField[] = [];
  for (const f of input) {
    const label = f.label.trim();
    if (!label || label.length > 30) return { ok: false, reason: "field_label_invalid: 资料名称要填，最多 30 个字" };
    if (labels.has(label)) return { ok: false, reason: `field_label_duplicate: 资料名称「${label}」重复了` };
    labels.add(label);
    if (!(SOURCED_FIELD_TYPES as readonly string[]).includes(f.type)) return { ok: false, reason: "field_type_invalid: 资料类型只能是 文字 / 账号 / 链接 / 联系方式" };
    let key = (f.key ?? "").trim();
    if (!KEY_RE.test(key)) {
      while (used.has(`f${n}`)) n++;
      key = `f${n}`;
      used.add(key);
    }
    fields.push({ key, label, type: f.type as SourcedFieldType, required: f.required === true, placeholder: (f.placeholder ?? "").trim().slice(0, 60), secret: f.secret === true });
  }
  return { ok: true, fields };
}

/** The fields as the storefront's 办理方式 lists them (requiredFields), so checkout shows and checks them like any product's fields. */
export function sourcedFieldsForCheckout(fields: SourcedField[]): { key: string; label: string; placeholder: string; required: boolean; secret: boolean; multiline: boolean; type: SourcedFieldType }[] {
  return fields.map((f) => ({ key: f.key, label: f.label, placeholder: f.placeholder, required: f.required, secret: f.secret, multiline: false, type: f.type }));
}

/** What the customer typed, checked against the product's fields (null = fine). */
export function sourcedFieldRefusal(fields: SourcedField[], values: Record<string, string>): string | null {
  for (const f of fields) {
    const v = (values[f.key] ?? "").trim();
    if (f.required && !v) return `missing_${f.key}`;
    if (v.length > 500) return `field_too_long: 「${f.label}」最多 500 个字`;
    if (v && f.type === "link" && !/^https?:\/\/\S+$/i.test(v)) return `field_invalid: 「${f.label}」要填 http:// 或 https:// 开头的链接`;
  }
  return null;
}

/** The delivery text the customer gets: the content, and the note under it. */
export function sourcedDeliveryText(content: string, note: string): string {
  const c = content.trim(), n = note.trim();
  if (c && n) return `${c}\n\n备注：${n}`;
  return c || n;
}
