// 起不起得来 (2026-12-18 代码检查). Checked first thing by the web server and the jobs process; any problem stops the
// process with a line saying what to set, instead of running half safe.
//
// 1. The encryption keys. The shop seals what must stay secret (payment keys, 卡密) with SA_ENCRYPTION_KEY and
//    VOUCHER_ENCRYPTION_KEY. Without them it used to go on, warn in the log and keep those secrets in plain text, unless
//    SA_FAIL_CLOSED=1 was set. Docker (docker/start.ts) makes both keys on the first start; started another way the shop
//    now stops. Only the tests (NODE_ENV=test) and someone just trying it out who sets SA_ALLOW_PLAIN_SECRETS=1 go on
//    without them, and SA_FAIL_CLOSED=1 refuses even then.
// 2. 单店版 mode. This code still holds the hosted platform's own parts (its site, the forwarding to a 总控台): they only
//    run when the shop is not marked as a shop (core/hosted.ts). Docker always marks it (SA_HOSTED_SHOP=1, SA_SELF_HOSTED=1,
//    PAY_RETURN_BASE = the shop's address); a shop started another way without those used to come up as that platform. Now it
//    stops, except in the tests (they also cover the platform's parts).

export const ENCRYPTION_KEYS = ["SA_ENCRYPTION_KEY", "VOUCHER_ENCRYPTION_KEY"] as const;
type KeyName = (typeof ENCRYPTION_KEYS)[number];
type Env = Record<string, string | undefined>;

/** Read exactly as the code that uses each key reads it: SA_ENCRYPTION_KEY only as base64 (actions.ts, plugins/secrets.ts),
 *  VOUCHER_ENCRYPTION_KEY as 64 hex digits or base64 (voucher_crypto.ts). The old check also took a hex SA_ENCRYPTION_KEY,
 *  which those read as 48 bytes of base64 and then kept secrets in plain text after all. */
export function keyBytes(name: KeyName, v: string | undefined): number {
  const s = (v ?? "").trim();
  if (!s) return 0;
  if (name === "VOUCHER_ENCRYPTION_KEY" && /^[0-9a-fA-F]{64}$/.test(s)) return Buffer.from(s, "hex").length;
  return Buffer.from(s, "base64").length;
}

export function missingEncryptionKeys(env: Env = process.env): string[] {
  return ENCRYPTION_KEYS.filter((k) => keyBytes(k, env[k]) !== 32);
}

/** going on without the keys (secrets in plain text) is only for the tests and an explicit try-out, never with SA_FAIL_CLOSED=1 */
export function plainSecretsAllowed(env: Env = process.env): boolean {
  if ((env.SA_FAIL_CLOSED ?? "").trim() === "1") return false;
  return env.NODE_ENV === "test" || (env.SA_ALLOW_PLAIN_SECRETS ?? "").trim() === "1";
}

/** What stops this process from starting ([] = nothing). */
export function startProblems(env: Env = process.env): string[] {
  const out: string[] = [];
  const missing = missingEncryptionKeys(env);
  if (missing.length > 0 && !plainSecretsAllowed(env)) {
    out.push(
      `${missing.join(", ")} missing or not 32 bytes. Docker makes them on the first start (docker/start.ts). Started another way, ` +
        "make each one once with `openssl rand -base64 32`, keep them with your backups and never change them (sealed data can't be opened with a new key).",
    );
  }
  if (env.NODE_ENV !== "test") {
    const shop = (env.SA_HOSTED_SHOP ?? "").trim() === "1" && (env.SA_SELF_HOSTED ?? "").trim() === "1";
    if (!shop) {
      out.push("this is the Q站 单店版: start it with Docker (docker compose up, see README), or set SA_HOSTED_SHOP=1 SA_SELF_HOSTED=1 SA_SHOP_ID=self PAY_RETURN_BASE=https://your-shop-domain yourself.");
    } else if (!/^https?:\/\/[a-z0-9.-]+(:\d+)?\/?$/i.test((env.PAY_RETURN_BASE ?? "").trim()) || /^https?:\/\/(www\.)?aiqq\.io\/?$/i.test((env.PAY_RETURN_BASE ?? "").trim())) {
      out.push("PAY_RETURN_BASE must be this shop's own address, e.g. https://shop.example.com (payment pages send buyers back there).");
    }
  }
  return out;
}

/** Called first thing by the web server and the jobs process: stops the process when startProblems() finds anything. */
export function requireStartable(who: string, env: Env = process.env): void {
  const problems = startProblems(env);
  if (problems.length === 0) {
    const missing = missingEncryptionKeys(env);
    if (missing.length > 0 && env.NODE_ENV !== "test") console.warn(`[security] ${who}: ${missing.join(", ")} not set: secrets are kept in plain text (SA_ALLOW_PLAIN_SECRETS=1, only for trying it out)`);
    return;
  }
  for (const p of problems) console.error(`[start] ${who} refusing to start: ${p}`);
  process.exit(1);
}
