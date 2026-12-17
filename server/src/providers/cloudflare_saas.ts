// Cloudflare side of 合作伙伴自有域名 (2026-10-29, docs/plans/agent-domains.md §2–§4).
// Only the server calls this. Every call: 10 s timeout, up to 3 retries on network errors, timeouts,
// 5xx and 429 (429 waits Retry-After). The API token is only ever put in the Authorization header:
// it is never part of an error, a log line, the audit log or a response.
// fetch is injectable (tests pass a fake); the base URLs can be pointed at a local fake with
// SA_CF_API_BASE / SA_DOH_URL (the test suite does; production leaves them unset).
export type CfFetch = (url: string, init: RequestInit) => Promise<Response>;
export type CfConfig = {
  token: string;
  zoneId: string;
  accountId: string;
  base?: string;
  fetch?: CfFetch;
  timeoutMs?: number;
  retries?: number;
  sleep?: (ms: number) => Promise<void>;
};
export class CfError extends Error {
  constructor(message: string, readonly status: number, readonly code: number, readonly retryable: boolean) { super(message); }
}

const apiBase = (cfg: CfConfig) => (cfg.base ?? process.env.SA_CF_API_BASE ?? "https://api.cloudflare.com/client/v4").replace(/\/+$/, "");
const clip = (s: string, n = 160) => s.replace(/\s+/g, " ").slice(0, n);

/** One API call with timeout / retry / Retry-After; returns `result` or throws CfError (plain message, never the token). */
export async function cfCall<T = any>(cfg: CfConfig, method: string, path: string, body?: unknown): Promise<T> {
  const f = cfg.fetch ?? fetch;
  const sleep = cfg.sleep ?? ((ms: number) => Bun.sleep(ms));
  const retries = cfg.retries ?? 3;
  let last: CfError = new CfError("cloudflare: no attempt made", 0, 0, true);
  for (let attempt = 0; attempt <= retries; attempt++) {
    let res: Response;
    try {
      res = await f(`${apiBase(cfg)}${path}`, {
        method,
        headers: { authorization: `Bearer ${cfg.token}`, "content-type": "application/json", accept: "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(cfg.timeoutMs ?? 10_000),
      });
    } catch (e) {
      const timeout = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
      last = new CfError(timeout ? "cloudflare: 请求超时" : "cloudflare: 连不上", 0, 0, true);
      if (attempt < retries) { await sleep(500 * (attempt + 1)); continue; }
      throw last;
    }
    let j: any = null;
    try { j = await res.json(); } catch { j = null; }
    if (res.ok && j && j.success !== false) return j.result as T;
    const err = Array.isArray(j?.errors) && j.errors[0] ? j.errors[0] : null;
    const code = Number(err?.code ?? 0) || 0;
    const msg = `cloudflare http ${res.status}${code ? ` code ${code}` : ""}${err?.message ? `: ${clip(String(err.message))}` : ""}`;
    const retryable = res.status === 429 || res.status >= 500;
    last = new CfError(msg, res.status, code, retryable);
    if (!retryable || attempt >= retries) throw last;
    const ra = Number(res.headers.get("retry-after") ?? "");
    await sleep(res.status === 429 && Number.isFinite(ra) && ra > 0 ? Math.min(ra, 30) * 1000 : 500 * (attempt + 1));
  }
  throw last;
}

// ------------------------------------------------------------------ custom hostnames

export type CfOwnership = { type: string; name: string; value: string; httpUrl: string; httpBody: string };
export type CfValidationRecord = { txtName: string; txtValue: string; httpUrl: string; httpBody: string; cname: string; cnameTarget: string };
export type CfHostname = {
  id: string; hostname: string; status: string; sslStatus: string;
  ownership: CfOwnership | null; validationRecords: CfValidationRecord[];
  verificationErrors: string[]; sslErrors: string[];
  raw: { ownership: unknown; validation: unknown };
};
const str = (v: unknown) => (typeof v === "string" ? v : "");
export function parseHostname(r: any): CfHostname {
  const ov = r?.ownership_verification ?? null;
  const ovh = r?.ownership_verification_http ?? null;
  const vr = Array.isArray(r?.ssl?.validation_records) ? r.ssl.validation_records : [];
  return {
    id: str(r?.id), hostname: str(r?.hostname), status: str(r?.status), sslStatus: str(r?.ssl?.status),
    ownership: ov || ovh ? { type: str(ov?.type), name: str(ov?.name), value: str(ov?.value), httpUrl: str(ovh?.http_url), httpBody: str(ovh?.http_body) } : null,
    validationRecords: vr.map((x: any) => ({ txtName: str(x?.txt_name), txtValue: str(x?.txt_value), httpUrl: str(x?.http_url), httpBody: str(x?.http_body), cname: str(x?.cname), cnameTarget: str(x?.cname_target) })),
    verificationErrors: Array.isArray(r?.verification_errors) ? r.verification_errors.map(String).slice(0, 5) : [],
    sslErrors: Array.isArray(r?.ssl?.validation_errors) ? r.ssl.validation_errors.map((x: any) => str(x?.message) || String(x)).slice(0, 5) : [],
    raw: { ownership: { ownership_verification: ov, ownership_verification_http: ovh }, validation: vr },
  };
}
/** The one ssl block we always send (create and the "check again" PATCH). */
export const SSL_SETTINGS = { method: "http", type: "dv", settings: { min_tls_version: "1.2" } } as const;

export async function createCustomHostname(cfg: CfConfig, hostname: string): Promise<CfHostname> {
  return parseHostname(await cfCall(cfg, "POST", `/zones/${cfg.zoneId}/custom_hostnames`, { hostname, ssl: SSL_SETTINGS }));
}
export async function getCustomHostname(cfg: CfConfig, id: string): Promise<CfHostname> {
  return parseHostname(await cfCall(cfg, "GET", `/zones/${cfg.zoneId}/custom_hostnames/${encodeURIComponent(id)}`));
}
/** 「立即重查」: PATCH with the same ssl values makes Cloudflare validate again now. */
export async function refreshCustomHostname(cfg: CfConfig, id: string): Promise<CfHostname> {
  return parseHostname(await cfCall(cfg, "PATCH", `/zones/${cfg.zoneId}/custom_hostnames/${encodeURIComponent(id)}`, { ssl: SSL_SETTINGS }));
}
/** Deletes the custom hostname and its certificate; already gone (404) counts as done. */
export async function deleteCustomHostname(cfg: CfConfig, id: string): Promise<void> {
  try { await cfCall(cfg, "DELETE", `/zones/${cfg.zoneId}/custom_hostnames/${encodeURIComponent(id)}`); }
  catch (e) { if (!(e instanceof CfError && e.status === 404)) throw e; }
}
/** Finds an existing custom hostname by name (after a create that timed out, or "already exists"). */
export async function findCustomHostname(cfg: CfConfig, hostname: string): Promise<CfHostname | null> {
  const r = await cfCall<any[]>(cfg, "GET", `/zones/${cfg.zoneId}/custom_hostnames?hostname=${encodeURIComponent(hostname)}`);
  const hit = (Array.isArray(r) ? r : []).find((x) => str(x?.hostname).toLowerCase() === hostname);
  return hit ? parseHostname(hit) : null;
}
/** How many custom hostnames the zone has (for the usage line: 100 free, then $0.10 each a month). */
export async function countCustomHostnames(cfg: CfConfig): Promise<number> {
  const f = cfg.fetch ?? fetch;
  const res = await f(`${apiBase(cfg)}/zones/${cfg.zoneId}/custom_hostnames?per_page=1`, { method: "GET", headers: { authorization: `Bearer ${cfg.token}`, accept: "application/json" }, signal: AbortSignal.timeout(cfg.timeoutMs ?? 10_000) });
  const j: any = await res.json().catch(() => null);
  if (!res.ok || !j || j.success === false) throw new CfError(`cloudflare http ${res.status}`, res.status, Number(j?.errors?.[0]?.code ?? 0) || 0, res.status >= 500);
  return Number(j.result_info?.total_count ?? (Array.isArray(j.result) ? j.result.length : 0)) || 0;
}
export async function getFallbackOrigin(cfg: CfConfig): Promise<{ origin: string; status: string }> {
  const r = await cfCall<any>(cfg, "GET", `/zones/${cfg.zoneId}/custom_hostnames/fallback_origin`);
  return { origin: str(r?.origin), status: str(r?.status) };
}

// ------------------------------------------------------------------ Turnstile widgets

export type CfWidget = { sitekey: string; name: string; mode: string; domains: string[]; secret: string };
const parseWidget = (r: any): CfWidget => ({ sitekey: str(r?.sitekey), name: str(r?.name), mode: str(r?.mode), domains: Array.isArray(r?.domains) ? r.domains.map((d: unknown) => String(d).toLowerCase()) : [], secret: str(r?.secret) });
export async function listWidgets(cfg: CfConfig): Promise<CfWidget[]> {
  const r = await cfCall<any[]>(cfg, "GET", `/accounts/${cfg.accountId}/challenges/widgets?per_page=50`);
  return (Array.isArray(r) ? r : []).map(parseWidget);
}
export async function getWidget(cfg: CfConfig, sitekey: string): Promise<CfWidget> {
  return parseWidget(await cfCall(cfg, "GET", `/accounts/${cfg.accountId}/challenges/widgets/${encodeURIComponent(sitekey)}`));
}
/**
 * clearanceLevel "no_clearance" = pre-clearance off. Pre-clearance only works on a site that runs through Cloudflare:
 * on a domain whose A record points straight at us the widget's /cdn-cgi/ call fails and the order request is cut off
 * (2026-11-01, 耄耋's shop). Left out, the field is not sent.
 */
type WidgetBody = { name: string; mode: string; domains: string[]; clearanceLevel?: "no_clearance" };
const widgetBody = (w: WidgetBody) => ({ name: w.name, mode: w.mode, domains: w.domains, ...(w.clearanceLevel ? { clearance_level: w.clearanceLevel } : {}) });
/** PUT replaces the widget: name, mode and the FULL domain list must always be sent (at most 10 domains). */
export async function updateWidget(cfg: CfConfig, sitekey: string, w: WidgetBody): Promise<CfWidget> {
  return parseWidget(await cfCall(cfg, "PUT", `/accounts/${cfg.accountId}/challenges/widgets/${encodeURIComponent(sitekey)}`, widgetBody(w)));
}
/** A new widget; the answer carries its secret once (the caller seals it straight away). */
export async function createWidget(cfg: CfConfig, w: WidgetBody): Promise<CfWidget> {
  return parseWidget(await cfCall(cfg, "POST", `/accounts/${cfg.accountId}/challenges/widgets`, widgetBody(w)));
}

// ------------------------------------------------------------------ DNS over HTTPS (our own check, for plain-language errors)

export type DohOptions = { fetch?: CfFetch; url?: string; timeoutMs?: number };
const DNS_TYPES: Record<string, number> = { A: 1, NS: 2, CNAME: 5, TXT: 16, AAAA: 28, CAA: 257 };
/** Answers of one type for a name ([] when none / NXDOMAIN); throws only when the resolver cannot be reached. */
export async function dohQuery(name: string, type: keyof typeof DNS_TYPES, opts: DohOptions = {}): Promise<string[]> {
  const f = opts.fetch ?? fetch;
  const url = (opts.url ?? process.env.SA_DOH_URL ?? "https://cloudflare-dns.com/dns-query").replace(/\/+$/, "");
  const res = await f(`${url}?name=${encodeURIComponent(name)}&type=${type}`, { method: "GET", headers: { accept: "application/dns-json" }, signal: AbortSignal.timeout(opts.timeoutMs ?? 5_000) });
  if (!res.ok) throw new Error(`doh http ${res.status}`);
  const j: any = await res.json().catch(() => ({}));
  const want = DNS_TYPES[type];
  return (Array.isArray(j?.Answer) ? j.Answer : []).filter((a: any) => Number(a?.type) === want).map((a: any) => String(a?.data ?? "").replace(/\.$/, "").toLowerCase());
}
