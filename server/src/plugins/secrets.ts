// Instance credentials kept in api_instances.config_json (2026-10-20).
// Entered in the admin as write-only fields and stored encrypted
// ("enc:v1:", the same AES-256-GCM format as encryptSecret in actions.ts),
// never returned to the browser, never written to the audit log.
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { decodeKey } from "../core/start_guard";

export const SECRET_CONFIG_KEYS = ["api_key", "api_secret"] as const;
export type SecretConfigKey = (typeof SECRET_CONFIG_KEYS)[number];

function aesKey(): Buffer | null {
  const raw = decodeKey(process.env.SA_ENCRYPTION_KEY); // 64 hex digits or base64, like every other user of the key
  return raw.length === 32 ? raw : null;
}

/** Same output format as encryptSecret(): enc:v1:base64(iv | ciphertext | tag); plain: without a key. */
export function sealSecret(plain: string): string {
  const key = aesKey();
  if (!key) return "plain:" + plain;
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return "enc:v1:" + Buffer.concat([iv, ct, c.getAuthTag()]).toString("base64");
}

export function openSecret(stored: unknown): string {
  if (typeof stored !== "string" || !stored) return "";
  if (stored.startsWith("plain:")) return stored.slice(6);
  if (!stored.startsWith("enc:v1:")) return "";
  const key = aesKey();
  if (!key) return "";
  try {
    const buf = Buffer.from(stored.slice(7), "base64");
    const d = createDecipheriv("aes-256-gcm", key, buf.subarray(0, 12));
    d.setAuthTag(buf.subarray(buf.length - 16));
    return Buffer.concat([d.update(buf.subarray(12, buf.length - 16)), d.final()]).toString("utf8");
  } catch {
    return "";
  }
}

// Card numbers (2026-10-21): card_registry.card_number and
// card_recharges.card_number hold a keyed lookup hash ("cn1:"), so a card can
// still be found by the number a customer types; the number itself is sealed
// in card_registry.card_number_enc. Without SA_ENCRYPTION_KEY both stay plain
// (like every other sealed field) and are converted once the key is set.
const CARD_LOOKUP_PREFIX = "cn1:";
export function hasEncryptionKey(): boolean { return aesKey() !== null; }
export function normCardNumber(n: string): string { return n.replace(/[\s-]/g, ""); }
export function isCardLookup(v: string): boolean { return v.startsWith(CARD_LOOKUP_PREFIX); }
export function cardLookup(n: string): string {
  const key = aesKey();
  const clean = normCardNumber(n);
  if (!key) return clean;
  const sub = createHmac("sha256", key).update("card-number-lookup-v1").digest();
  return CARD_LOOKUP_PREFIX + createHmac("sha256", sub).update(clean).digest("hex");
}
export function sealCardNumber(n: string): string { return aesKey() ? sealSecret(normCardNumber(n)) : ""; }
/** Values a stored card reference may match: rows written before the key was set, or not yet converted, are plain. */
export function cardRefCandidates(ref: string): string[] {
  if (isCardLookup(ref)) return [ref];
  const clean = normCardNumber(ref);
  return [...new Set([ref, clean, cardLookup(clean)])];
}

// Keyed index of an admin key or agent secret (2026-10-21): rows are found by
// it and only that row's slow hash is checked. "" without SA_ENCRYPTION_KEY
// (callers then check every row, as before).
export function secretLookup(purpose: "api-key" | "agent-secret", plain: string): string {
  const key = aesKey();
  if (!key) return "";
  const sub = createHmac("sha256", key).update(`${purpose}-lookup-v1`).digest();
  return createHmac("sha256", sub).update(plain).digest("hex");
}

/** A credential from config: the encrypted field, else a legacy plain one. */
export function configSecret(config: Record<string, unknown>, name: SecretConfigKey): string {
  return openSecret(config[`${name}_enc`]) || String(config[name] ?? "");
}

/** Config without any credential, for the browser, audit log and snapshots. */
export function redactConfig(config: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(config)) {
    if ((SECRET_CONFIG_KEYS as readonly string[]).includes(k) || k.endsWith("_enc")) continue;
    out[k] = v;
  }
  return out;
}
export function secretsSet(config: Record<string, unknown>): Record<SecretConfigKey, boolean> {
  return { api_key: !!configSecret(config, "api_key"), api_secret: !!configSecret(config, "api_secret") };
}

/**
 * A short tag that is the same for every start of one install and different between installs (from its own SA_ENCRYPTION_KEY, which never
 * changes; the key itself can't be got back from it). Order numbers we send a supplier carry it, so two shops on one supplier account
 * (both called "self" in the open-source version) never get each other's order back. Without a key: "".
 */
export function installTag(): string {
  const key = aesKey();
  return key ? createHmac("sha256", key).update("supplier-order-tag-v1").digest("hex").slice(0, 10) : "";
}
