// 合作伙伴自有域名：自助绑定 (2026-10-29, docs/plans/agent-domains.md, owner-approved 「开发吧」).
// An agent types a domain in 合作中心 › 品牌设置 › 我的域名 → we register it as a Cloudflare for SaaS custom
// hostname → the page shows one CNAME (to cf_saas_cname_target, DNS only) and the TXT check → the jobs
// process polls Cloudflare; once the hostname AND its certificate are active and the domain is on a
// Turnstile widget, the domain goes live by itself (no review) and the agent and the owner are told.
// Decided with the owner: Cloudflare for SaaS; no manual review; old A-record agents get a 14-day window.
// Guard rails:
// - master switch agent_domain_selfserve_enabled (default 0): off = agents cannot add, no Cloudflare call,
//   the owner can still add a domain the old way (A record, legacy_a) exactly as the old profile field did;
// - the Cloudflare token / zone id / account id are entered in 账号和密钥, write-only and sealed (never
//   returned, never logged, never audited); only the server calls Cloudflare;
// - a domain is never active unless Cloudflare says status=active AND ssl.status=active AND it is on a
//   Turnstile widget (else every order on it would fail the human check);
// - existing domains keep working: they were copied into agent_domains as active legacy_a (0207, was 0195 on its branch), lookups
//   read the new table, agents.custom_domain is kept as a mirror for one week and a difference is logged.
// Foundation (merged 2026-10-30, docs/refactor/foundation-merge.md): the settings live in the settings registry
// (core/settings_registry.ts AGENT_DOMAIN_DEFS; the Cloudflare keys are registered as write-only secrets), owner
// alerts go through alerts.emit (kinds agent_domain_*), and the request's site (core/site.ts siteFromHost) reads
// agent_domains with the same rule as agentIdByHost below. Agent status changes still call the hooks below
// directly: the event bus (core/events.ts) only carries sub-order events.
import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import { audit, checkScope, DOMAIN_RE, emitEmail, findAgentBySecret, getSetting, normDomain } from "../actions";
import { emit as emitAlert } from "../core/alerts";
import { siteBase, siteHost } from "../core/brand";
import { AGENT_DOMAIN_DEFS, checkAgentDomainValue, type AgentDomainSettingKind } from "../core/settings_registry";
import { stepUp } from "../auth";
import { isCloudflareIp } from "../client_ip";
import { openSecret, sealSecret } from "../plugins/secrets";
import * as cf from "../providers/cloudflare_saas";
import * as schema from "../schema";
import { defineAction, z, type Ctx } from "../space-sdk";
import { moreMenu } from "../core/menu_path";

const now = () => Date.now();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
type Row = typeof schema.agentDomains.$inferSelect;
type Agent = typeof schema.agents.$inferSelect;

// ------------------------------------------------------------------ settings

/** The agent-domain settings (key → default, label, kind), built from the settings registry (AGENT_DOMAIN_DEFS). */
export const AGENT_DOMAIN_SETTINGS: Record<string, { def: string; label: string; kind: AgentDomainSettingKind; min?: number; max?: number }> =
  Object.fromEntries(AGENT_DOMAIN_DEFS.map(({ key, ...d }) => [key, d]));
/** Write-only, sealed: only adminSetCfSaasKeys writes them, nothing returns them. */
export const CF_SECRET_KEYS = { token: "cf_saas_api_token_enc", zoneId: "cf_saas_zone_id_enc", accountId: "cf_account_id_enc" } as const;
/** aiqq.io's zone id (TECH-HANDOFF); used until the owner enters one. */
export const DEFAULT_ZONE_ID = "bee95d2bd5459e97dc646d7c034ba21f";
export const MIGRATE_DEADLINE_KEY = "agent_domain_migrate_deadline";
const TURNSTILE_POOL_KEY = "turnstile_widgets_json";

/** "" when the value is fine, else a plain reason (adminUpdateSetting). */
export function checkAgentDomainSetting(key: string, value: string): string {
  const d = AGENT_DOMAIN_SETTINGS[key];
  return d ? checkAgentDomainValue(d, value) : "";
}
async function setting(ctx: Ctx, key: string): Promise<string> {
  return (await getSetting(ctx, key, AGENT_DOMAIN_SETTINGS[key]?.def ?? "")).trim();
}
export async function selfServeEnabled(ctx: Ctx): Promise<boolean> {
  return (await setting(ctx, "agent_domain_selfserve_enabled")) === "1";
}
async function cnameTarget(ctx: Ctx): Promise<string> {
  return (await setting(ctx, "cf_saas_cname_target")).toLowerCase() || "edge.aiqq.io";
}
async function freeSuffixes(ctx: Ctx): Promise<string[]> {
  return (await setting(ctx, "agent_domain_free_suffixes")).toLowerCase().split(/[,，\s]+/).filter(Boolean);
}
async function secretSetting(ctx: Ctx, key: string): Promise<string> {
  return openSecret((await getSetting(ctx, key, "")).trim()).trim();
}
/** The Cloudflare client config, or null while the owner has not entered the token / account id. */
export async function cfConfig(ctx: Ctx): Promise<cf.CfConfig | null> {
  const token = await secretSetting(ctx, CF_SECRET_KEYS.token);
  if (!token) return null;
  return { token, zoneId: (await secretSetting(ctx, CF_SECRET_KEYS.zoneId)) || DEFAULT_ZONE_ID, accountId: await secretSetting(ctx, CF_SECRET_KEYS.accountId) };
}
const putSetting = (ctx: Ctx, key: string, value: string) => ctx.db<typeof schema>().insert(schema.settings).values({ key, value }).onConflictDoUpdate({ target: schema.settings.key, set: { value } });

// ------------------------------------------------------------------ hostnames

/** Lower case, no scheme / path / port / trailing dot. Unlike normDomain it keeps "www." (each hostname is its own row). */
export function cleanHost(raw: string): string {
  let d = (raw ?? "").trim().toLowerCase();
  d = d.replace(/^[a-z]+:\/\//, "").split(/[/?#]/)[0] ?? "";
  return d.replace(/:\d+$/, "").replace(/\.$/, "");
}
const KNOWN_SECOND_LEVEL = ["com.cn", "net.cn", "org.cn", "gov.cn", "com.hk", "com.tw", "com.sg", "com.my", "co.uk", "org.uk", "co.jp", "com.au", "co.kr", "com.br", "co.in", "co.nz"];
/** The registrable part ("shop.x.com" → "x.com"; "a.cc.cd" → "a.cc.cd" when cc.cd is a shared free suffix). */
export function rootOf(host: string, extraSuffixes: string[] = []): string {
  const labels = host.split(".");
  const suffixes = [...KNOWN_SECOND_LEVEL, ...extraSuffixes];
  const twoLevel = labels.length >= 3 && suffixes.includes(labels.slice(-2).join("."));
  return labels.slice(twoLevel ? -3 : -2).join(".");
}
/** The record name an agent types at the DNS provider: "@" for the root, else the part before the root. */
export function recordName(host: string, root: string): string {
  return host === root ? "@" : host.slice(0, host.length - root.length - 1);
}
async function reservedHosts(ctx: Ctx): Promise<string[]> {
  const base = [siteHost(), normDomain(await getSetting(ctx, "production_domain", "")), normDomain(await getSetting(ctx, "deployment_domain", "")), await cnameTarget(ctx)];
  return [...new Set(base.filter(Boolean))];
}
async function isChildAgent(ctx: Ctx, agentId: number): Promise<boolean> {
  return !!(await ctx.db<typeof schema>().select().from(schema.agentChildren).where(eq(schema.agentChildren.childAgentId, agentId)))[0];
}
/** Live (not removed) rows whose shop is this host, www or not. */
async function liveRowsFor(ctx: Ctx, host: string): Promise<Row[]> {
  const h = normDomain(host);
  if (!h) return [];
  return ctx.db<typeof schema>().select().from(schema.agentDomains).where(and(inArray(schema.agentDomains.hostname, [h, `www.${h}`]), ne(schema.agentDomains.status, "removed")));
}
/** Another agent already has this shop (new table or the old column): its name, else null. Used by checkAgentDomains too. */
export async function domainTakenBy(ctx: Ctx, agentId: number | null, host: string): Promise<{ name: string; refCode: string } | null> {
  const db = ctx.db<typeof schema>();
  const other = (await liveRowsFor(ctx, host)).find((r) => r.agentId !== agentId);
  if (other) {
    const a = (await db.select().from(schema.agents).where(eq(schema.agents.id, other.agentId)))[0];
    return { name: a?.name ?? `#${other.agentId}`, refCode: a?.refCode ?? "" };
  }
  const h = normDomain(host);
  const legacy = (await db.select().from(schema.agents).where(sql`${schema.agents.customDomain} != ''`)).find((a) => a.id !== agentId && String(a.customDomain).split(",").map(normDomain).includes(h));
  return legacy ? { name: legacy.name, refCode: legacy.refCode } : null;
}
/** Checks one new hostname for an agent; ok → the cleaned hostname and whether it is on a free suffix. */
export async function checkNewHostname(ctx: Ctx, agentId: number, raw: string): Promise<{ ok: true; host: string; free: boolean } | { ok: false; reason: string }> {
  const host = cleanHost(raw);
  if (!DOMAIN_RE.test(host)) return { ok: false, reason: `domain_invalid: 「${host || raw}」不是有效域名` };
  if (await isChildAgent(ctx, agentId)) return { ok: false, reason: "child_no_domain: 二级合作伙伴使用上级合作伙伴的域名（/r/编号），不能单独设置域名" };
  for (const r of await reservedHosts(ctx)) {
    if (normDomain(host) === r || host.endsWith(`.${r}`)) return { ok: false, reason: `domain_reserved: 「${host}」是主站域名，不能分给合作伙伴` };
  }
  const taken = await domainTakenBy(ctx, agentId, host);
  if (taken) return { ok: false, reason: `domain_taken: 「${host}」已分配给合作伙伴「${taken.name}」（${taken.refCode}）` };
  const db = ctx.db<typeof schema>();
  const mine = await db.select().from(schema.agentDomains).where(and(eq(schema.agentDomains.agentId, agentId), ne(schema.agentDomains.status, "removed")));
  if (mine.some((r) => r.hostname === host)) return { ok: false, reason: `domain_exists: 「${host}」已经绑定过了` };
  const max = Number(await setting(ctx, "agent_domain_max_per_agent")) || 3;
  if (mine.length >= max) return { ok: false, reason: `domain_limit: 每个合作伙伴最多绑定 ${max} 个域名（www 也算一个），先解绑不用的再加` };
  const free = (await freeSuffixes(ctx)).some((s) => host.endsWith(`.${s}`));
  return { ok: true, host, free };
}

// ------------------------------------------------------------------ the old column (kept one week as a mirror)

/** agents.custom_domain = the active shops of this agent (old code reads it for share links); the column goes after one week. */
export async function syncMirror(ctx: Ctx, agentId: number): Promise<void> {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.agentDomains).where(and(eq(schema.agentDomains.agentId, agentId), eq(schema.agentDomains.status, "active"))).orderBy(asc(schema.agentDomains.id));
  const value = [...new Set(rows.map((r) => normDomain(r.hostname)).filter(Boolean))].join(",");
  await db.update(schema.agents).set({ customDomain: value }).where(eq(schema.agents.id, agentId));
}
/** Domains still only in the old column (written there before 0207 or by hand) become active legacy_a rows. */
export async function adoptLegacy(ctx: Ctx, agentId?: number): Promise<number> {
  const db = ctx.db<typeof schema>();
  const agents = agentId == null
    ? await db.select().from(schema.agents).where(sql`${schema.agents.customDomain} != ''`)
    : await db.select().from(schema.agents).where(eq(schema.agents.id, agentId));
  let n = 0;
  for (const a of agents) {
    for (const d of String(a.customDomain ?? "").split(",").map(normDomain).filter(Boolean)) {
      if ((await liveRowsFor(ctx, d)).length) continue;
      try {
        await db.insert(schema.agentDomains).values({ agentId: a.id, hostname: d, status: "active", mode: "legacy_a", source: "migrated", createdAt: now(), activatedAt: now() });
        n++;
      } catch { /* taken meanwhile */ }
    }
  }
  return n;
}
/** adminUpsertAgent's old 「自定义域名」 field (kept for older callers): its list replaces the agent's legacy_a rows. */
export async function syncLegacyFromField(ctx: Ctx, agentId: number, list: string[]): Promise<void> {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.agentDomains).where(and(eq(schema.agentDomains.agentId, agentId), ne(schema.agentDomains.status, "removed")));
  for (const d of list) {
    if (rows.some((r) => normDomain(r.hostname) === d)) continue;
    await db.insert(schema.agentDomains).values({ agentId, hostname: d, status: "active", mode: "legacy_a", source: "admin", createdAt: now(), activatedAt: now() });
  }
  for (const r of rows) {
    if (r.mode !== "legacy_a" || list.includes(normDomain(r.hostname))) continue;
    await cleanupUpstream(ctx, r);
    await db.update(schema.agentDomains).set({ status: "removed", disabledAt: now(), disabledBy: "admin:field" }).where(eq(schema.agentDomains.id, r.id));
  }
  await syncMirror(ctx, agentId);
}

// ------------------------------------------------------------------ lookup (findAgentByHost)

const mismatchLogged = new Map<string, number>();
/**
 * The agent id whose shop this host is (www or not), from agent_domains (status active). A host the new
 * table does not know at all falls back to the old column for the parallel week; any difference between the
 * two is logged at most once an hour per host.
 */
export async function agentIdByHost(ctx: Ctx, host: string): Promise<number | null> {
  const h = normDomain(host);
  if (!h) return null;
  const rows = await liveRowsFor(ctx, h);
  const active = rows.find((r) => r.status === "active");
  const legacy = (await ctx.db<typeof schema>().select({ id: schema.agents.id, customDomain: schema.agents.customDomain }).from(schema.agents).where(sql`${schema.agents.customDomain} != ''`))
    .find((a) => String(a.customDomain).split(",").map(normDomain).includes(h));
  const answer = active ? active.agentId : rows.length === 0 ? (legacy?.id ?? null) : null;
  if ((legacy?.id ?? null) !== (active?.agentId ?? null)) {
    const t = now();
    if ((mismatchLogged.get(h) ?? 0) < t - HOUR) {
      if (mismatchLogged.size > 1000) mismatchLogged.clear();
      mismatchLogged.set(h, t);
      console.warn(`[partner-domains] lookup differs for ${h}: new=${active?.agentId ?? "-"} (${rows.map((r) => r.status).join("/") || "none"}) old=${legacy?.id ?? "-"} → ${answer ?? "main site"}`);
    }
  }
  return answer;
}

// ------------------------------------------------------------------ Turnstile widget pool (§3)

type PoolWidget = { sitekey: string; secret_enc: string; name: string; mode: string; domains: string[] };
async function loadPool(ctx: Ctx): Promise<PoolWidget[]> {
  let pool: PoolWidget[] = [];
  try {
    const raw = JSON.parse((await getSetting(ctx, TURNSTILE_POOL_KEY, "")) || "[]");
    if (Array.isArray(raw)) pool = raw.filter((w) => w && typeof w.sitekey === "string" && w.sitekey).map((w) => ({ sitekey: String(w.sitekey), secret_enc: String(w.secret_enc ?? ""), name: String(w.name ?? ""), mode: String(w.mode ?? ""), domains: Array.isArray(w.domains) ? w.domains.map(String) : [] }));
  } catch { pool = []; }
  // the widget the site already uses (its secret stays in 「Turnstile 验证」: secret_enc "" means "that one")
  const siteKey = (await getSetting(ctx, "turnstile_site_key", "")).trim();
  if (siteKey && !pool.some((w) => w.sitekey === siteKey)) pool.unshift({ sitekey: siteKey, secret_enc: "", name: "", mode: "", domains: [] });
  return pool;
}
const savePool = (ctx: Ctx, pool: PoolWidget[]) => putSetting(ctx, TURNSTILE_POOL_KEY, JSON.stringify(pool));
/** A widget's hostname list includes its subdomains. */
const covers = (domains: string[], host: string) => domains.some((d) => host === d || host.endsWith(`.${d}`));

/**
 * Puts a hostname on a Turnstile widget (free plan: 10 hostnames a widget, 20 widgets an account). Always reads
 * the widget first and sends the full list back; a new widget is
 * made only when every one is full. Returns the sitekey the host is on.
 */
export async function turnstileAdd(ctx: Ctx, cfg: cf.CfConfig, host: string): Promise<string> {
  if (!cfg.accountId) throw new Error("还没填 Cloudflare Account ID（后台「账号和密钥」）");
  const pool = await loadPool(ctx);
  if (pool.length === 0) throw new Error("还没有 Turnstile widget：先在后台「Turnstile 验证」填 Site Key 和 Secret Key");
  for (const w of pool) {
    const live = await cf.getWidget(cfg, w.sitekey);
    w.name = live.name; w.mode = live.mode; w.domains = live.domains;
    if (covers(live.domains, host)) { await savePool(ctx, pool); return w.sitekey; }
  }
  for (const w of pool) {
    if (w.domains.length >= 10) continue;
    const out = await cf.updateWidget(cfg, w.sitekey, { name: w.name, mode: w.mode, domains: [...w.domains, host] });
    w.domains = out.domains.length ? out.domains : [...w.domains, host];
    await savePool(ctx, pool);
    return w.sitekey;
  }
  if (pool.length >= 20) throw new Error("Turnstile widget 已用满 20 个（免费版上限），加不进新域名");
  const made = await cf.createWidget(cfg, { name: `aiqq partners ${pool.length + 1}`, mode: pool[0]?.mode || "invisible", domains: [host] });
  if (!made.sitekey || !made.secret) throw new Error("Cloudflare 新建 Turnstile widget 没有返回 sitekey / secret");
  pool.push({ sitekey: made.sitekey, secret_enc: sealSecret(made.secret), name: made.name, mode: made.mode, domains: made.domains.length ? made.domains : [host] });
  await savePool(ctx, pool);
  return made.sitekey;
}
/** Takes a hostname off its widget; other live shops on that widget that only it covered are kept on. */
export async function turnstileRemove(ctx: Ctx, cfg: cf.CfConfig, host: string, sitekey: string): Promise<void> {
  if (!sitekey || !cfg.accountId) return;
  const pool = await loadPool(ctx);
  const w = pool.find((x) => x.sitekey === sitekey);
  if (!w) return;
  const live = await cf.getWidget(cfg, sitekey);
  if (!live.domains.includes(host)) { w.domains = live.domains; await savePool(ctx, pool); return; }
  const rest = live.domains.filter((d) => d !== host);
  const others = await ctx.db<typeof schema>().select().from(schema.agentDomains).where(and(eq(schema.agentDomains.turnstileSitekey, sitekey), eq(schema.agentDomains.status, "active"), ne(schema.agentDomains.hostname, host)));
  for (const o of others) if (!covers(rest, o.hostname) && rest.length < 10) rest.push(o.hostname);
  const out = await cf.updateWidget(cfg, sitekey, { name: live.name, mode: live.mode, domains: rest });
  w.domains = out.domains.length || rest.length === 0 ? out.domains : rest;
  await savePool(ctx, pool);
}
/** The sitekey the storefront on this host must load ("" = the normal one). */
export async function turnstileSiteKeyForHost(ctx: Ctx, host: string | undefined): Promise<string> {
  const h = cleanHost(host ?? "");
  if (!h) return "";
  const row = (await ctx.db<typeof schema>().select().from(schema.agentDomains).where(and(eq(schema.agentDomains.hostname, h), eq(schema.agentDomains.status, "active"))))[0];
  return row?.turnstileSitekey ?? "";
}
/**
 * For siteverify on a shop that is on its own widget: that widget's secret (its own, or the normal one for the
 * first widget) and the hostname Cloudflare must report back. null = not such a shop: use the normal check.
 */
export async function turnstileSecretForHost(ctx: Ctx, host: string | undefined, normalSecret: string): Promise<{ secret: string; expectHost: string } | null> {
  const h = cleanHost(host ?? "");
  const sitekey = h ? await turnstileSiteKeyForHost(ctx, h) : "";
  if (!sitekey) return null;
  const w = (await loadPool(ctx)).find((x) => x.sitekey === sitekey);
  const secret = w?.secret_enc ? openSecret(w.secret_enc) : normalSecret;
  return secret ? { secret, expectHost: h } : null;
}

// ------------------------------------------------------------------ DNS check (plain-language errors, §4)

const ALLOWED_CAS = ["letsencrypt.org", "pki.goog", "ssl.com", "digicert.com", "sectigo.com", "comodoca.com"];
/** "" when the host points at us (CNAME to the target, or a flattened root on the target's addresses), else what is wrong. */
export async function dnsProblem(host: string, target: string, opts: cf.DohOptions = {}): Promise<{ problem: string; o2o: boolean }> {
  let problem = "";
  let o2o = false;
  try {
    const cnames = await cf.dohQuery(host, "CNAME", opts);
    if (cnames.length && !cnames.includes(target)) problem = `查到 CNAME 指向 ${cnames[0]}，应该是 ${target}`;
    else if (!cnames.length) {
      const a = await cf.dohQuery(host, "A", opts);
      if (!a.length) problem = "没查到任何记录（刚加的话等几分钟）";
      else {
        const targetA = await cf.dohQuery(target, "A", opts).catch(() => [] as string[]);
        if (!a.some((ip) => targetA.includes(ip))) {
          if (a.every((ip) => isCloudflareIp(ip))) { problem = "查到的是 Cloudflare 的地址但没有 CNAME：可能开了橙色云朵，请改成仅 DNS（灰色云朵）"; o2o = true; }
          else problem = `查到 A 记录 ${a.slice(0, 2).join("、")}，应该是 CNAME ${target}`;
        }
      }
    }
    // CAA: the first name up the tree that has CAA records decides which CAs may issue
    const labels = host.split(".");
    for (let i = 0; i <= labels.length - 2; i++) {
      const caa = await cf.dohQuery(labels.slice(i).join("."), "CAA", opts);
      if (!caa.length) continue;
      const issuers = caa.filter((x) => /\bissue(wild)?\b/.test(x)).map((x) => (x.match(/"([^"]*)"/)?.[1] ?? x.split(/\s+/).pop() ?? "").toLowerCase().split(";")[0]!.trim());
      if (issuers.length && !issuers.some((x) => ALLOWED_CAS.includes(x))) {
        problem = (problem ? `${problem}；` : "") + `CAA 记录只允许 ${issuers.join("、")} 出证书，Cloudflare 用的 Let's Encrypt / Google 被挡住了：请删掉这条 CAA，或加一条 0 issue "letsencrypt.org" 和 0 issue "pki.goog"`;
      }
      break;
    }
  } catch { /* resolver unreachable: Cloudflare's own status still decides */ }
  return { problem, o2o };
}
/** Which DNS provider runs the zone, guessed from its NS records ("" when unknown). */
export async function guessDnsProvider(root: string, opts: cf.DohOptions = {}): Promise<string> {
  try {
    const ns = (await cf.dohQuery(root, "NS", opts)).join(" ");
    if (/cloudflare\.com/.test(ns)) return "cloudflare";
    if (/alidns|hichina/.test(ns)) return "aliyun";
    if (/dnspod/.test(ns)) return "dnspod";
    if (/domaincontrol\.com/.test(ns)) return "godaddy";
    if (/dnsowl\.com|namesilo/.test(ns)) return "namesilo";
    if (/registrar-servers\.com/.test(ns)) return "namecheap";
  } catch { /* unknown */ }
  return "";
}
/** Cloudflare's own words for a waiting hostname, in plain Chinese. */
function cfProblem(h: cf.CfHostname): string {
  const errs = [...h.verificationErrors, ...h.sslErrors].join(" ");
  if (/caa/i.test(errs)) return "证书被 CAA 记录挡住了，请删掉或放行 CAA";
  if (/cname|not.*point|does not resolve/i.test(errs)) return `Cloudflare 还没看到你的 CNAME：${errs.slice(0, 120)}`;
  if (errs) return `Cloudflare 提示：${errs.slice(0, 160)}`;
  if (h.status === "active" && h.sslStatus !== "active") return "域名已验证，证书正在签发（一般几分钟）";
  return "";
}

// ------------------------------------------------------------------ state changes

const portalUrl = () => `${siteBase()}/#/partner`;
async function agentOf(ctx: Ctx, id: number): Promise<Agent | undefined> {
  return (await ctx.db<typeof schema>().select().from(schema.agents).where(eq(schema.agents.id, id)))[0];
}
/** The agent email (template A) and an owner alert through alerts.emit (kind agent_domain_<event>_<row id>). */
async function notify(ctx: Ctx, event: "active" | "failed" | "disabled" | "migrate", row: Row, vars: Record<string, string> = {}): Promise<void> {
  const a = await agentOf(ctx, row.agentId);
  if (!a) return;
  const v = { agent_name: a.brandStoreName || a.name, hostname: row.hostname, reason: row.lastError || "", ...vars };
  if ((a.email ?? "").trim()) await emitEmail(ctx, `agent_domain_${event}`, a.email.trim(), v, `agent:${a.id}`, { buttonUrl: portalUrl() }).catch(() => null);
  if (event === "migrate") return;
  const label = event === "active" ? "已生效" : event === "failed" ? "没有生效" : "已停用";
  await emitAlert(ctx, `agent_domain_${event}_${row.id}`, { subject: `【合作伙伴域名】${row.hostname} ${label}`, body: `合作伙伴：${a.name}（${a.refCode}）\n域名：${row.hostname}\n${event === "active" ? "已通过 Cloudflare 验证、证书已签、已加进 Turnstile，顾客现在可以打开。" : `原因：${v.reason || "—"}`}\n可以在后台「${moreMenu("合作伙伴和批发 › 合作伙伴")}」的「合作伙伴域名」随时停用。`, everyMin: 60, destinations: ["telegram", "email"] });
}
async function patch(ctx: Ctx, id: number, set: Partial<Row>): Promise<void> {
  await ctx.db<typeof schema>().update(schema.agentDomains).set(set).where(eq(schema.agentDomains.id, id));
}
async function record(ctx: Ctx, actor: { type: string; id: string }, action: string, row: Row, detail: Record<string, unknown> = {}): Promise<void> {
  await audit(ctx, actor.type, `agent_domain.${action}`, `agent_domain:${row.id}`, { hostname: row.hostname, agentId: row.agentId, ...detail }, { operatorType: actor.type, operatorId: actor.id });
}
const SYSTEM = { type: "system", id: "agent-domains" };

/** Store what Cloudflare said about the hostname (status, certificate, the raw verification records). */
function cfFields(h: cf.CfHostname): Partial<Row> {
  return { cfHostnameId: h.id, cfStatus: h.status, sslStatus: h.sslStatus, ownershipJson: JSON.stringify(h.raw.ownership), validationJson: JSON.stringify(h.raw.validation) };
}
/** Registers the custom hostname (or finds the one a lost answer already made). */
async function ensureCustomHostname(ctx: Ctx, cfg: cf.CfConfig, row: Row): Promise<cf.CfHostname> {
  try {
    let h = await cf.createCustomHostname(cfg, row.hostname);
    if (!h.validationRecords.length && h.id) h = await cf.getCustomHostname(cfg, h.id).catch(() => h);
    return h;
  } catch (e) {
    // "duplicate custom hostname" (1406) or a create whose answer was lost: look it up instead of making another
    const found = await cf.findCustomHostname(cfg, row.hostname).catch(() => null);
    if (found) return found;
    throw e;
  }
}
/** Deletes the custom hostname and takes the host off Turnstile; a failure is kept in last_error and retried by the tick. */
async function cleanupUpstream(ctx: Ctx, row: Row): Promise<boolean> {
  if (!row.cfHostnameId && !row.turnstileSitekey) return true;
  const cfg = await cfConfig(ctx);
  if (!cfg) return false;
  try {
    if (row.cfHostnameId) { await cf.deleteCustomHostname(cfg, row.cfHostnameId); await patch(ctx, row.id, { cfHostnameId: "", cfStatus: "deleted", sslStatus: "" }); }
    if (row.turnstileSitekey) { await turnstileRemove(ctx, cfg, row.hostname, row.turnstileSitekey); await patch(ctx, row.id, { turnstileSitekey: "" }); }
    return true;
  } catch (e) {
    await patch(ctx, row.id, { lastError: `Cloudflare 那边没清理完，稍后自动重试：${e instanceof Error ? e.message : String(e)}`.slice(0, 300) });
    return false;
  }
}

/**
 * One check of a domain that is not live yet: register / read the custom hostname (force = PATCH, Cloudflare
 * validates again now), our own DNS check for a plain reason, and the step to active once Cloudflare says the
 * hostname and its certificate are active and Turnstile has it. 72 hours without success → failed.
 */
export async function checkPending(ctx: Ctx, row: Row, force = false): Promise<Row> {
  const t = now();
  const cfg = await cfConfig(ctx);
  if (!cfg) { await patch(ctx, row.id, { lastCheckAt: t, lastError: "平台还没配置好 Cloudflare，稍后会自动继续" }); return reload(ctx, row.id); }
  let h: cf.CfHostname;
  try {
    h = !row.cfHostnameId ? await ensureCustomHostname(ctx, cfg, row) : force ? await cf.refreshCustomHostname(cfg, row.cfHostnameId) : await cf.getCustomHostname(cfg, row.cfHostnameId);
  } catch (e) {
    const gone = e instanceof cf.CfError && e.status === 404 && !!row.cfHostnameId;
    await patch(ctx, row.id, { lastCheckAt: t, ...(gone ? { cfHostnameId: "", cfStatus: "" } : {}), lastError: gone ? "Cloudflare 那边的登记不见了，下次检查会重新登记" : `暂时连不上 Cloudflare，稍后自动重试（${e instanceof Error ? e.message : String(e)}）`.slice(0, 300) });
    return reload(ctx, row.id);
  }
  const target = await cnameTarget(ctx);
  const dns = await dnsProblem(row.hostname, target);
  const fields: Partial<Row> = { ...cfFields(h), lastCheckAt: t };
  if (h.status === "active" && h.sslStatus === "active") {
    let sitekey = "";
    try { sitekey = await turnstileAdd(ctx, cfg, row.hostname); } catch (e) {
      await patch(ctx, row.id, { ...fields, status: "verifying", lastError: `证书好了，但人机验证名单没加上，暂不生效：${e instanceof Error ? e.message : String(e)}`.slice(0, 300) });
      return reload(ctx, row.id);
    }
    const claim = ctx.db<typeof schema>().update(schema.agentDomains).set({ ...fields, status: "active", activatedAt: t, turnstileSitekey: sitekey, lastError: "" })
      .where(and(eq(schema.agentDomains.id, row.id), inArray(schema.agentDomains.status, ["pending_dns", "verifying"]))).run() as unknown as { changes?: number };
    if ((claim.changes ?? 0) === 1) {
      const live = await reload(ctx, row.id);
      await syncMirror(ctx, row.agentId);
      await record(ctx, SYSTEM, "active", live, { sitekey });
      await notify(ctx, "active", live);
    }
    return reload(ctx, row.id);
  }
  const waiting = dns.problem === "" || h.status !== "pending" ? "verifying" : "pending_dns";
  const reason = dns.problem || cfProblem(h) || (waiting === "verifying" ? "Cloudflare 正在验证，一般几分钟" : "");
  if (t - row.createdAt > 72 * HOUR) {
    await patch(ctx, row.id, { ...fields, status: "failed", lastError: reason || "72 小时内没有通过验证" });
    const failed = await reload(ctx, row.id);
    await record(ctx, SYSTEM, "failed", failed, { reason: failed.lastError });
    await notify(ctx, "failed", failed);
    return failed;
  }
  await patch(ctx, row.id, { ...fields, status: waiting, lastError: reason });
  return reload(ctx, row.id);
}
async function reload(ctx: Ctx, id: number): Promise<Row> {
  return (await ctx.db<typeof schema>().select().from(schema.agentDomains).where(eq(schema.agentDomains.id, id)))[0]!;
}

/**
 * An old A-record domain during the migration window: Cloudflare pre-validates it through our HTTP route while the
 * A record still points here; once hostname and certificate are active and Turnstile has it, the agent is asked to
 * switch to the CNAME; when our DNS check sees the switch the row becomes saas.
 */
export async function checkMigrating(ctx: Ctx, row: Row): Promise<Row> {
  const t = now();
  const cfg = await cfConfig(ctx);
  if (!cfg || !row.cfHostnameId) return row;
  let h: cf.CfHostname;
  try { h = await cf.getCustomHostname(cfg, row.cfHostnameId); } catch (e) {
    await patch(ctx, row.id, { lastCheckAt: t, lastError: `迁移：暂时连不上 Cloudflare（${e instanceof Error ? e.message : String(e)}）`.slice(0, 300) });
    return reload(ctx, row.id);
  }
  const fields: Partial<Row> = { ...cfFields(h), lastCheckAt: t };
  const dns = await dnsProblem(row.hostname, await cnameTarget(ctx));
  if (!(h.status === "active" && h.sslStatus === "active")) {
    const reason = dns.o2o ? "合作伙伴自己的 Cloudflare 开着橙色云朵，预验证不支持：请合作伙伴在半夜直接把 A 记录改成 CNAME（仅 DNS），会有几分钟证书未就绪" : cfProblem(h) || "迁移：Cloudflare 正在预验证";
    await patch(ctx, row.id, { ...fields, lastError: reason });
    return reload(ctx, row.id);
  }
  let sitekey = row.turnstileSitekey;
  if (!sitekey) {
    try { sitekey = await turnstileAdd(ctx, cfg, row.hostname); } catch (e) {
      await patch(ctx, row.id, { ...fields, lastError: `迁移：人机验证名单没加上（${e instanceof Error ? e.message : String(e)}）`.slice(0, 300) });
      return reload(ctx, row.id);
    }
  }
  await patch(ctx, row.id, { ...fields, turnstileSitekey: sitekey });
  if (!dns.problem) {
    await patch(ctx, row.id, { mode: "saas", lastError: "" });
    const done = await reload(ctx, row.id);
    await record(ctx, SYSTEM, "migrated", done);
    return done;
  }
  if (!row.migrateNotifiedAt) {
    const deadline = Number(await getSetting(ctx, MIGRATE_DEADLINE_KEY, "")) || t + 14 * DAY;
    await notify(ctx, "migrate", row, { deadline: new Date(deadline + 8 * HOUR).toISOString().slice(0, 10), target: await cnameTarget(ctx) });
    await patch(ctx, row.id, { migrateNotifiedAt: t });
  }
  await patch(ctx, row.id, { lastError: `新线路已就绪，等合作伙伴把 A 记录改成 CNAME（现在：${dns.problem}）` });
  return reload(ctx, row.id);
}

/** Stops a domain at once: Cloudflare hostname deleted, off Turnstile, no longer opens the shop. */
export async function disableDomain(ctx: Ctx, row: Row, by: string, reason: string, tell: boolean): Promise<Row> {
  await patch(ctx, row.id, { status: "disabled", disabledAt: now(), disabledBy: by, lastError: reason });
  await cleanupUpstream(ctx, row);
  await syncMirror(ctx, row.agentId);
  const done = await reload(ctx, row.id);
  if (tell) await notify(ctx, "disabled", done, { reason });
  return done;
}
/** Back from disabled / failed: an old A-record domain is live again at once; a SaaS one is registered and checked again. */
export async function restoreDomain(ctx: Ctx, row: Row): Promise<Row> {
  if (row.mode === "legacy_a" && !row.cfHostnameId) {
    await patch(ctx, row.id, { status: "active", disabledAt: null, disabledBy: "", lastError: "", activatedAt: now() });
    await syncMirror(ctx, row.agentId);
    return reload(ctx, row.id);
  }
  await patch(ctx, row.id, { status: "pending_dns", mode: "saas", disabledAt: null, disabledBy: "", lastError: "", createdAt: now(), lastCheckAt: null });
  return reload(ctx, row.id);
}

// ------------------------------------------------------------------ hooks other code calls (direct calls: the event bus carries sub-order events only)

/** An agent was frozen / archived (or unfrozen): with the switch on, its domains stop (or come back). */
export async function onAgentStatusChanged(ctx: Ctx, agentId: number, status: string): Promise<void> {
  if (!(await selfServeEnabled(ctx))) return;
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.agentDomains).where(eq(schema.agentDomains.agentId, agentId));
  if (status === "approved") {
    for (const r of rows) if (r.status === "disabled" && r.disabledBy === "system:agent") await restoreDomain(ctx, r);
    return;
  }
  for (const r of rows) {
    if (!["active", "pending_dns", "verifying", "failed"].includes(r.status)) continue;
    const done = await disableDomain(ctx, r, "system:agent", "合作伙伴已停用或归档", false);
    await record(ctx, SYSTEM, "disabled", done, { reason: "agent_status", status });
  }
}
/** The agent row is gone (彻底删除): its domains are released. */
export async function onAgentDeleted(ctx: Ctx, agentId: number): Promise<void> {
  const db = ctx.db<typeof schema>();
  for (const r of await db.select().from(schema.agentDomains).where(and(eq(schema.agentDomains.agentId, agentId), ne(schema.agentDomains.status, "removed")))) {
    await cleanupUpstream(ctx, r);
    await patch(ctx, r.id, { status: "removed", disabledAt: now(), disabledBy: "system:agent_deleted" });
  }
}

// ------------------------------------------------------------------ the pre-validation route (§7.2)

/**
 * Cloudflare's HTTP pre-validation while an old domain still points here: GET http://<host>/.well-known/
 * cf-custom-hostname-challenge/<id> (hostname ownership) and the http_url of a certificate's HTTP DCV.
 * Answers only an exact Host + path stored for a live row; anything else is null (404 / falls through).
 */
export async function challengeBody(ctx: Ctx, hostHeader: string, path: string): Promise<string | null> {
  const host = cleanHost(hostHeader);
  if (!host || !path.startsWith("/.well-known/") || path.startsWith("/.well-known/acme-challenge/")) return null;
  const rows = await ctx.db<typeof schema>().select().from(schema.agentDomains).where(and(eq(schema.agentDomains.hostname, host), ne(schema.agentDomains.status, "removed"), ne(schema.agentDomains.cfHostnameId, "")));
  const match = (url: string) => { try { const u = new URL(url); return cleanHost(u.host) === host && u.pathname === path; } catch { return false; } };
  for (const r of rows) {
    try {
      const own = JSON.parse(r.ownershipJson || "{}") as { ownership_verification_http?: { http_url?: string; http_body?: string } };
      const ov = own.ownership_verification_http;
      if (ov?.http_url && ov.http_body && match(ov.http_url)) return ov.http_body;
    } catch { /* bad json */ }
    try {
      const recs = JSON.parse(r.validationJson || "[]") as { http_url?: string; http_body?: string }[];
      for (const v of Array.isArray(recs) ? recs : []) if (v?.http_url && v.http_body && match(v.http_url)) return v.http_body;
    } catch { /* bad json */ }
  }
  return null;
}

// ------------------------------------------------------------------ what the pages show

type RecordOut = { type: string; name: string; content: string; proxy: string; note: string };
/** The exact records the agent creates: the CNAME (required) and the TXT ownership check Cloudflare gave. */
function recordsFor(row: Row, target: string, root: string): RecordOut[] {
  const out: RecordOut[] = [{ type: "CNAME", name: recordName(row.hostname, root), content: target, proxy: "仅 DNS（灰色云朵）", note: "必须加" }];
  const rel = (n: string) => (n === root ? "@" : n.endsWith(`.${root}`) ? n.slice(0, n.length - root.length - 1) : n);
  try {
    const own = JSON.parse(row.ownershipJson || "{}") as { ownership_verification?: { type?: string; name?: string; value?: string } };
    const ov = own.ownership_verification;
    if (ov?.type === "txt" && ov.name && ov.value) out.push({ type: "TXT", name: rel(ov.name), content: ov.value, proxy: "—", note: "验证域名归你：建议一起加，通过得更快" });
  } catch { /* none yet */ }
  try {
    for (const v of JSON.parse(row.validationJson || "[]") as { txt_name?: string; txt_value?: string }[]) {
      if (v?.txt_name && v.txt_value) out.push({ type: "TXT", name: rel(v.txt_name), content: v.txt_value, proxy: "—", note: "证书验证" });
    }
  } catch { /* none yet */ }
  return out;
}
const STATUS_TEXT: Record<string, string> = { pending_dns: "等你加 DNS", verifying: "验证中", active: "已生效", failed: "没有生效", disabled: "已停用", removed: "已解绑" };
const rowOut = z.object({
  id: z.number(), hostname: z.string(), status: z.string(), statusText: z.string(), mode: z.string(), lastCheckAt: z.number().nullable(), lastError: z.string(),
  isRoot: z.boolean(), dnsProvider: z.string(), records: z.array(z.object({ type: z.string(), name: z.string(), content: z.string(), proxy: z.string(), note: z.string() })),
  migrating: z.boolean(), free: z.boolean(),
});
async function rowsForAgent(ctx: Ctx, agentId: number, withProvider: boolean): Promise<z.input<typeof rowOut>[]> {
  const db = ctx.db<typeof schema>();
  const target = await cnameTarget(ctx);
  const suffixes = await freeSuffixes(ctx);
  const rows = await db.select().from(schema.agentDomains).where(and(eq(schema.agentDomains.agentId, agentId), ne(schema.agentDomains.status, "removed"))).orderBy(asc(schema.agentDomains.id));
  const providers = new Map<string, string>();
  return Promise.all(rows.map(async (r) => {
    const root = rootOf(r.hostname, suffixes);
    let provider = "";
    if (withProvider && r.status !== "active") {
      if (!providers.has(root)) providers.set(root, await guessDnsProvider(root, { timeoutMs: 3000 }));
      provider = providers.get(root) ?? "";
    }
    // the banner asks the agent to switch only once the new line is ready (certificate active, email sent)
    const migrating = r.mode === "legacy_a" && !!r.cfHostnameId && r.migrateNotifiedAt != null;
    return {
      id: r.id, hostname: r.hostname, status: r.status, statusText: r.mode === "legacy_a" && r.status === "active" ? (r.cfHostnameId ? "已生效（迁移中）" : "已生效（旧方式）") : STATUS_TEXT[r.status] ?? r.status,
      mode: r.mode, lastCheckAt: r.lastCheckAt ?? null, lastError: r.lastError, isRoot: r.hostname === root, dnsProvider: provider,
      records: r.mode === "saas" || migrating ? recordsFor(r, target, root) : [], migrating, free: suffixes.some((s) => r.hostname.endsWith(`.${s}`)),
    };
  }));
}

/** Add one hostname (and its www twin): rows first, then one Cloudflare registration try each (the tick retries). */
async function addDomains(ctx: Ctx, agentId: number, raw: string, withWww: boolean, source: "agent" | "admin", actor: { type: string; id: string }): Promise<{ ok: boolean; reason: string; free: boolean }> {
  const db = ctx.db<typeof schema>();
  await adoptLegacy(ctx, agentId);
  const first = await checkNewHostname(ctx, agentId, raw);
  if (!first.ok) return { ok: false, reason: first.reason, free: false };
  const hosts = [first.host];
  if (withWww && !first.host.startsWith("www.")) {
    const www = await checkNewHostname(ctx, agentId, `www.${first.host}`);
    if (!www.ok && !www.reason.startsWith("domain_exists")) return { ok: false, reason: www.reason.startsWith("domain_limit") ? `${www.reason}（勾了「同时绑定 www」要占两个名额）` : www.reason, free: false };
    if (www.ok) hosts.push(www.host);
  }
  const saas = await selfServeEnabled(ctx);
  const cfg = saas ? await cfConfig(ctx) : null;
  if (saas && !cfg) return { ok: false, reason: "not_configured: 平台还没配置好 Cloudflare，暂时不能绑定，请联系平台运营", free: false };
  for (const host of hosts) {
    let id = 0;
    try {
      const ins = await db.insert(schema.agentDomains).values(saas
        ? { agentId, hostname: host, status: "pending_dns", mode: "saas", source, createdAt: now() }
        : { agentId, hostname: host, status: "active", mode: "legacy_a", source, createdAt: now(), activatedAt: now(), lastError: "旧方式：A 记录指向服务器，还要手工改 nginx 和证书" }).returning({ id: schema.agentDomains.id });
      id = ins[0]?.id ?? 0;
    } catch { return { ok: false, reason: `domain_taken: 「${host}」刚被别人绑定了`, free: false }; }
    const row = await reload(ctx, id);
    await record(ctx, actor, "added", row, { mode: row.mode, source });
    if (saas) await checkPending(ctx, row, false);
    else await syncMirror(ctx, agentId);
  }
  return { ok: true, reason: saas ? "added" : "added_legacy", free: first.free };
}

// ------------------------------------------------------------------ jobs

/** Every minute (jobs): pending / verifying domains on their cadence, old domains being migrated, leftover clean-ups. */
export async function domainsTick(ctx: Ctx): Promise<{ checked: number; active: number; failed: number; summary: string }> {
  if (!(await selfServeEnabled(ctx))) return { checked: 0, active: 0, failed: 0, summary: "总开关没开" };
  const db = ctx.db<typeof schema>();
  const t = now();
  let checked = 0, active = 0, failed = 0;
  const pending = await db.select().from(schema.agentDomains).where(inArray(schema.agentDomains.status, ["pending_dns", "verifying"])).orderBy(asc(schema.agentDomains.lastCheckAt));
  for (const r of pending.slice(0, 30)) {
    const every = t - r.createdAt < 30 * MIN ? MIN : 10 * MIN;
    if (r.lastCheckAt && t - r.lastCheckAt < every - 5_000) continue;
    const out = await checkPending(ctx, r, false);
    checked++;
    if (out.status === "active") active++;
    if (out.status === "failed") failed++;
  }
  const migrating = await db.select().from(schema.agentDomains).where(and(eq(schema.agentDomains.status, "active"), eq(schema.agentDomains.mode, "legacy_a"), ne(schema.agentDomains.cfHostnameId, "")));
  let switched = 0;
  for (const r of migrating.slice(0, 30)) {
    if (r.lastCheckAt && t - r.lastCheckAt < 10 * MIN - 5_000) continue;
    if ((await checkMigrating(ctx, r)).mode === "saas") switched++;
    checked++;
  }
  // Cloudflare / Turnstile clean-up that failed when a domain was stopped or removed
  for (const r of await db.select().from(schema.agentDomains).where(and(inArray(schema.agentDomains.status, ["disabled", "removed"]), sql`(${schema.agentDomains.cfHostnameId} != '' OR ${schema.agentDomains.turnstileSitekey} != '')`))) await cleanupUpstream(ctx, r);
  const parts = [checked ? `检查 ${checked} 个` : "", active ? `生效 ${active} 个` : "", failed ? `失败 ${failed} 个` : "", switched ? `迁移完成 ${switched} 个` : ""].filter(Boolean);
  return { checked, active, failed, summary: parts.join("，") || "没有要检查的域名" };
}

/** Once a day (jobs): live SaaS domains still fine at Cloudflare and in DNS; the migration deadline list. */
export async function domainsDaily(ctx: Ctx): Promise<{ checked: number; problems: number; overdue: number; summary: string }> {
  if (!(await selfServeEnabled(ctx))) return { checked: 0, problems: 0, overdue: 0, summary: "总开关没开" };
  const db = ctx.db<typeof schema>();
  const cfg = await cfConfig(ctx);
  const target = await cnameTarget(ctx);
  const problems: string[] = [];
  const live = await db.select().from(schema.agentDomains).where(and(eq(schema.agentDomains.status, "active"), eq(schema.agentDomains.mode, "saas")));
  for (const r of live) {
    let issue = "";
    if (!cfg) issue = "Cloudflare 钥匙没了，查不了";
    else if (!r.cfHostnameId) issue = "Cloudflare 那边没有登记";
    else {
      try {
        const h = await cf.getCustomHostname(cfg, r.cfHostnameId);
        await patch(ctx, r.id, { cfStatus: h.status, sslStatus: h.sslStatus, lastCheckAt: now() });
        if (h.status !== "active") issue = `Cloudflare 状态是 ${h.status || "未知"}`;
        else if (h.sslStatus !== "active") issue = `证书状态是 ${h.sslStatus || "未知"}`;
      } catch (e) { issue = e instanceof cf.CfError && e.status === 404 ? "Cloudflare 那边的登记被删了" : ""; }
    }
    if (!issue) { const d = await dnsProblem(r.hostname, target); if (d.problem) issue = `DNS 不再指向我们：${d.problem}`; }
    if (issue) problems.push(`${r.hostname}（合作伙伴 #${r.agentId}）：${issue}`);
  }
  if (problems.length) await emitAlert(ctx, "agent_domain_daily", { subject: `【合作伙伴域名】${problems.length} 个已生效的域名有问题`, body: `没有自动下线，请看一下：\n${problems.join("\n")}\n后台「${moreMenu("合作伙伴和批发 › 合作伙伴")}」的「合作伙伴域名」可以重新检查或停用。`, everyMin: 20 * 60, destinations: ["telegram", "email"] });
  const deadline = Number(await getSetting(ctx, MIGRATE_DEADLINE_KEY, "")) || 0;
  let overdue = 0;
  if (deadline && now() > deadline) {
    const left = await db.select().from(schema.agentDomains).where(and(eq(schema.agentDomains.status, "active"), eq(schema.agentDomains.mode, "legacy_a")));
    overdue = left.length;
    if (left.length) {
      const names = await Promise.all(left.map(async (r) => { const a = await agentOf(ctx, r.agentId); return `${r.hostname}（${a?.name ?? "#" + r.agentId}${a?.refCode ? " " + a.refCode : ""}）`; }));
      await emitAlert(ctx, "agent_domain_migrate_overdue", { subject: `【合作伙伴域名】迁移期已过，还有 ${left.length} 个老域名没改 CNAME`, body: `这些域名还在用 A 记录直连服务器，没有自动停用，请决定怎么办：\n${names.join("\n")}`, everyMin: 20 * 60, destinations: ["telegram", "email"] });
    }
  }
  return { checked: live.length, problems: problems.length, overdue, summary: `已生效 ${live.length} 个，有问题 ${problems.length} 个${overdue ? `，迁移超期 ${overdue} 个` : ""}` };
}

// ------------------------------------------------------------------ actions

const plainError = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 200);
async function agentFor(ctx: Ctx, secretKey: string): Promise<Agent | null> {
  return (await findAgentBySecret(ctx.db<typeof schema>(), secretKey)) as Agent | null;
}
async function myRow(ctx: Ctx, agentId: number, id: number): Promise<Row | null> {
  const r = await reload(ctx, id).catch(() => undefined);
  return r && r.agentId === agentId && r.status !== "removed" ? r : null;
}
const ok = { ok: true, reason: "ok" };

export const AgentDomainActions = {
  // ---------- 合作中心 › 品牌设置 › 我的域名 ----------
  agentListDomains: defineAction({
    request: z.object({ secretKey: z.string().min(4) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), enabled: z.boolean(), canBind: z.boolean(), max: z.number(), target: z.string(), freeSuffixes: z.array(z.string()), rows: z.array(rowOut) }),
    async handler(ctx, args) {
      const agent = await agentFor(ctx, args.secretKey);
      const empty = { enabled: false, canBind: false, max: 0, target: "", freeSuffixes: [] as string[], rows: [] };
      if (!agent) return { ok: false, reason: "invalid_key", ...empty };
      await adoptLegacy(ctx, agent.id);
      const enabled = await selfServeEnabled(ctx);
      return { ok: true, reason: "ok", enabled, canBind: enabled && !(await isChildAgent(ctx, agent.id)), max: Number(await setting(ctx, "agent_domain_max_per_agent")) || 3, target: await cnameTarget(ctx), freeSuffixes: await freeSuffixes(ctx), rows: await rowsForAgent(ctx, agent.id, true) };
    },
  }),
  agentAddDomain: defineAction({
    request: z.object({ secretKey: z.string().min(4), hostname: z.string().min(1).max(260), withWww: z.boolean().default(false) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), free: z.boolean() }),
    async handler(ctx, args) {
      const agent = await agentFor(ctx, args.secretKey);
      if (!agent) return { ok: false, reason: "invalid_key", free: false };
      if (!(await selfServeEnabled(ctx))) return { ok: false, reason: "not_enabled: 自助绑定域名还没开放，请联系平台运营", free: false };
      const r = await addDomains(ctx, agent.id, args.hostname, args.withWww, "agent", { type: "customer", id: String(agent.id) });
      ctx.invalidateQueries();
      return r;
    },
  }),
  agentRecheckDomain: defineAction({
    request: z.object({ secretKey: z.string().min(4), id: z.number().int() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), status: z.string() }),
    async handler(ctx, args) {
      const agent = await agentFor(ctx, args.secretKey);
      if (!agent) return { ok: false, reason: "invalid_key", status: "" };
      if (!(await selfServeEnabled(ctx))) return { ok: false, reason: "not_enabled: 自助绑定域名还没开放", status: "" };
      let row = await myRow(ctx, agent.id, args.id);
      if (!row) return { ok: false, reason: "not_found: 没有这个域名", status: "" };
      if (row.status === "failed") row = await restoreDomain(ctx, row);
      if (!["pending_dns", "verifying"].includes(row.status)) return { ok: true, reason: "nothing_to_check", status: row.status };
      const out = await checkPending(ctx, row, true);
      await record(ctx, { type: "customer", id: String(agent.id) }, "rechecked", out, { status: out.status });
      ctx.invalidateQueries();
      return { ok: true, reason: "checked", status: out.status };
    },
  }),
  // 解绑：要动态码（会话登录时，auth.ts STEP_UP_ACTIONS）
  agentRemoveDomain: defineAction({
    request: z.object({ secretKey: z.string().min(4), id: z.number().int() }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const agent = await agentFor(ctx, args.secretKey);
      if (!agent) return { ok: false, reason: "invalid_key" };
      const su = await stepUp(ctx, args.secretKey);
      if (!su.ok) return su;
      const row = await myRow(ctx, agent.id, args.id);
      if (!row) return { ok: false, reason: "not_found: 没有这个域名" };
      if (row.status === "disabled" && row.disabledBy.startsWith("admin")) return { ok: false, reason: "disabled_by_admin: 这个域名被平台停用了，要解绑请联系平台运营" };
      await patch(ctx, row.id, { status: "removed", disabledAt: now(), disabledBy: `agent:${agent.id}` });
      await cleanupUpstream(ctx, row);
      await syncMirror(ctx, agent.id);
      await record(ctx, { type: "customer", id: String(agent.id) }, "removed", row, { previous: row.status });
      ctx.invalidateQueries();
      return { ok: true, reason: "removed" };
    },
  }),

  // ---------- 合作伙伴和批发 › 合作伙伴域名（店主） ----------
  adminAgentDomainsOverview: defineAction({
    request: z.object({ apiKey: z.string().optional(), status: z.string().max(20).default("") }),
    response: z.object({
      ok: z.boolean(), reason: z.string(), enabled: z.boolean(),
      config: z.object({ token: z.boolean(), accountId: z.boolean(), zoneId: z.string(), target: z.string(), maxPerAgent: z.number(), freeSuffixes: z.string() }),
      usage: z.object({ customHostnames: z.number(), freeHostnames: z.number(), widgets: z.number(), maxWidgets: z.number() }),
      migrateDeadline: z.number().nullable(), legacyLeft: z.number(),
      rows: z.array(z.object({ id: z.number(), agentId: z.number(), agentName: z.string(), refCode: z.string(), hostname: z.string(), status: z.string(), statusText: z.string(), mode: z.string(), source: z.string(), activatedAt: z.number().nullable(), createdAt: z.number(), sslStatus: z.string(), cfStatus: z.string(), widget: z.string(), lastError: z.string(), lastCheckAt: z.number().nullable(), migrateNotifiedAt: z.number().nullable() })),
      agents: z.array(z.object({ id: z.number(), name: z.string(), refCode: z.string() })),
    }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "dashboard:read", "adminAgentDomainsOverview");
      const blank = { enabled: false, config: { token: false, accountId: false, zoneId: "", target: "", maxPerAgent: 0, freeSuffixes: "" }, usage: { customHostnames: 0, freeHostnames: 100, widgets: 0, maxWidgets: 20 }, migrateDeadline: null, legacyLeft: 0, rows: [], agents: [] };
      if (!auth.ok) return { ok: false, reason: auth.reason, ...blank };
      await adoptLegacy(ctx);
      const db = ctx.db<typeof schema>();
      const agents = await db.select().from(schema.agents);
      const byId = new Map(agents.map((a) => [a.id, a]));
      const all = await db.select().from(schema.agentDomains).where(ne(schema.agentDomains.status, "removed")).orderBy(asc(schema.agentDomains.id));
      const rows = all.filter((r) => !args.status || r.status === args.status);
      const zone = await secretSetting(ctx, CF_SECRET_KEYS.zoneId);
      const children = new Set((await db.select().from(schema.agentChildren)).map((c) => c.childAgentId));
      return {
        ok: true, reason: "ok", enabled: await selfServeEnabled(ctx),
        config: { token: !!(await secretSetting(ctx, CF_SECRET_KEYS.token)), accountId: !!(await secretSetting(ctx, CF_SECRET_KEYS.accountId)), zoneId: zone ? `…${zone.slice(-4)}` : `默认 …${DEFAULT_ZONE_ID.slice(-4)}`, target: await cnameTarget(ctx), maxPerAgent: Number(await setting(ctx, "agent_domain_max_per_agent")) || 3, freeSuffixes: (await freeSuffixes(ctx)).join(",") },
        // counted from our own rows: every custom hostname on the zone is one we registered
        usage: { customHostnames: all.filter((r) => r.cfHostnameId).length, freeHostnames: 100, widgets: (await loadPool(ctx)).length, maxWidgets: 20 },
        migrateDeadline: Number(await getSetting(ctx, MIGRATE_DEADLINE_KEY, "")) || null,
        legacyLeft: all.filter((r) => r.status === "active" && r.mode === "legacy_a").length,
        rows: rows.map((r) => {
          const a = byId.get(r.agentId);
          return { id: r.id, agentId: r.agentId, agentName: a?.name ?? `#${r.agentId}`, refCode: a?.refCode ?? "", hostname: r.hostname, status: r.status, statusText: STATUS_TEXT[r.status] ?? r.status, mode: r.mode, source: r.source, activatedAt: r.activatedAt ?? null, createdAt: r.createdAt, sslStatus: r.sslStatus, cfStatus: r.cfStatus, widget: r.turnstileSitekey ? `…${r.turnstileSitekey.slice(-6)}` : "", lastError: r.lastError, lastCheckAt: r.lastCheckAt ?? null, migrateNotifiedAt: r.migrateNotifiedAt ?? null };
        }),
        agents: agents.filter((a) => a.archivedAt == null && !children.has(a.id)).map((a) => ({ id: a.id, name: a.name, refCode: a.refCode })),
      };
    },
  }),
  adminAddAgentDomain: defineAction({
    request: z.object({ apiKey: z.string().optional(), agentId: z.number().int(), hostname: z.string().min(1).max(260), withWww: z.boolean().default(false) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), free: z.boolean() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminAddAgentDomain", `agent:${args.agentId}`);
      if (!auth.ok) return { ok: false, reason: auth.reason, free: false };
      if (!(await agentOf(ctx, args.agentId))) return { ok: false, reason: "not_found: 没有这个合作伙伴", free: false };
      const r = await addDomains(ctx, args.agentId, args.hostname, args.withWww, "admin", { type: auth.caller.operatorType, id: auth.caller.operatorId });
      ctx.invalidateQueries();
      return r;
    },
  }),
  adminDisableAgentDomain: defineAction({
    request: z.object({ apiKey: z.string().optional(), id: z.number().int(), reason: z.string().max(200).default("") }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminDisableAgentDomain", `agent_domain:${args.id}`);
      if (!auth.ok) return { ok: false, reason: auth.reason };
      const row = await reload(ctx, args.id).catch(() => undefined);
      if (!row || row.status === "removed") return { ok: false, reason: "not_found: 没有这个域名" };
      if (row.status === "disabled") return { ok: true, reason: "already_disabled" };
      const done = await disableDomain(ctx, row, `admin:${auth.caller.operatorId || auth.caller.operatorType}`, args.reason.trim() || "平台停用", true);
      await record(ctx, { type: auth.caller.operatorType, id: auth.caller.operatorId }, "disabled", done, { reason: args.reason, previous: row.status });
      ctx.invalidateQueries();
      return ok;
    },
  }),
  adminRestoreAgentDomain: defineAction({
    request: z.object({ apiKey: z.string().optional(), id: z.number().int() }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminRestoreAgentDomain", `agent_domain:${args.id}`);
      if (!auth.ok) return { ok: false, reason: auth.reason };
      const row = await reload(ctx, args.id).catch(() => undefined);
      if (!row || !["disabled", "failed"].includes(row.status)) return { ok: false, reason: "not_disabled: 只有已停用或没生效的域名能恢复" };
      const taken = await domainTakenBy(ctx, row.agentId, row.hostname);
      if (taken) return { ok: false, reason: `domain_taken: 「${row.hostname}」现在是合作伙伴「${taken.name}」的` };
      const a = await agentOf(ctx, row.agentId);
      if (!a || a.status !== "approved") return { ok: false, reason: "agent_not_active: 这个合作伙伴现在是停用或归档状态，先恢复合作伙伴" };
      if (!(row.mode === "legacy_a" && !row.cfHostnameId) && !(await selfServeEnabled(ctx))) return { ok: false, reason: "not_enabled: 新方式的域名要先打开总开关才能恢复" };
      let out = await restoreDomain(ctx, row);
      if (out.status === "pending_dns") out = await checkPending(ctx, out, false);
      await record(ctx, { type: auth.caller.operatorType, id: auth.caller.operatorId }, "restored", out, { status: out.status });
      ctx.invalidateQueries();
      return { ok: true, reason: out.status };
    },
  }),
  adminRecheckAgentDomain: defineAction({
    request: z.object({ apiKey: z.string().optional(), id: z.number().int() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), status: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminRecheckAgentDomain", `agent_domain:${args.id}`);
      if (!auth.ok) return { ok: false, reason: auth.reason, status: "" };
      const row = await reload(ctx, args.id).catch(() => undefined);
      if (!row || row.status === "removed") return { ok: false, reason: "not_found: 没有这个域名", status: "" };
      if (!(await selfServeEnabled(ctx))) return { ok: false, reason: "not_enabled: 总开关没开，不调 Cloudflare", status: row.status };
      const out = ["pending_dns", "verifying"].includes(row.status) ? await checkPending(ctx, row, true) : row.mode === "legacy_a" && row.cfHostnameId ? await checkMigrating(ctx, row) : row;
      ctx.invalidateQueries();
      return { ok: true, reason: "checked", status: out.status };
    },
  }),
  // 「开始迁移老合作伙伴」：每个旧 A 记录域名在 Cloudflare 登记（HTTP 预验证经我们的路由），14 天迁移期，期间旧域名照常能用
  adminStartDomainMigration: defineAction({
    request: z.object({ apiKey: z.string().optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), registered: z.number(), failed: z.array(z.string()), deadline: z.number() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminStartDomainMigration");
      if (!auth.ok) return { ok: false, reason: auth.reason, registered: 0, failed: [], deadline: 0 };
      if (!(await selfServeEnabled(ctx))) return { ok: false, reason: "not_enabled: 先打开总开关", registered: 0, failed: [], deadline: 0 };
      const cfg = await cfConfig(ctx);
      if (!cfg) return { ok: false, reason: "not_configured: 先在「账号和密钥」填 Cloudflare 钥匙并测试连接", registered: 0, failed: [], deadline: 0 };
      await adoptLegacy(ctx);
      const db = ctx.db<typeof schema>();
      let deadline = Number(await getSetting(ctx, MIGRATE_DEADLINE_KEY, "")) || 0;
      if (!deadline) { deadline = now() + 14 * DAY; await putSetting(ctx, MIGRATE_DEADLINE_KEY, String(deadline)); }
      const legacy = await db.select().from(schema.agentDomains).where(and(eq(schema.agentDomains.status, "active"), eq(schema.agentDomains.mode, "legacy_a"), eq(schema.agentDomains.cfHostnameId, "")));
      let registered = 0;
      const failed: string[] = [];
      for (const r of legacy) {
        try {
          const h = await ensureCustomHostname(ctx, cfg, r);
          await patch(ctx, r.id, { ...cfFields(h), lastCheckAt: now(), lastError: "迁移：已在 Cloudflare 登记，等预验证" });
          registered++;
        } catch (e) { failed.push(`${r.hostname}：${plainError(e)}`); await patch(ctx, r.id, { lastError: `迁移登记失败：${plainError(e)}` }); }
      }
      await audit(ctx, auth.caller.operatorType, "agent_domain.migration_started", "agent_domains", { registered, failed: failed.length, deadline }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      ctx.invalidateQueries();
      return { ok: true, reason: "started", registered, failed, deadline };
    },
  }),
  // 「Cloudflare 合作伙伴域名钥匙」卡：只写不读，密封保存，不进审计（审计只记哪几项改了）。要动态码（auth.ts）。
  adminSetCfSaasKeys: defineAction({
    request: z.object({ apiKey: z.string().optional(), token: z.string().max(200).optional(), accountId: z.string().max(64).optional(), zoneId: z.string().max(64).optional(), cnameTarget: z.string().max(253).optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminSetCfSaasKeys");
      if (!auth.ok) return { ok: false, reason: auth.reason };
      const token = (args.token ?? "").trim(), accountId = (args.accountId ?? "").trim(), zoneId = (args.zoneId ?? "").trim(), target = (args.cnameTarget ?? "").trim().toLowerCase();
      if (!token && !accountId && !zoneId && !target) return { ok: false, reason: "nothing_to_save: 请至少填一项" };
      if (token && !/^[A-Za-z0-9_-]{20,200}$/.test(token)) return { ok: false, reason: "token_invalid: API 令牌格式不对（只有字母、数字、- 和 _）" };
      if (accountId && !/^[0-9a-f]{32}$/i.test(accountId)) return { ok: false, reason: "account_invalid: Account ID 是 32 位十六进制" };
      if (zoneId && !/^[0-9a-f]{32}$/i.test(zoneId)) return { ok: false, reason: "zone_invalid: Zone ID 是 32 位十六进制" };
      if (target && checkAgentDomainSetting("cf_saas_cname_target", target)) return { ok: false, reason: checkAgentDomainSetting("cf_saas_cname_target", target) };
      if (token) await putSetting(ctx, CF_SECRET_KEYS.token, sealSecret(token));
      if (accountId) await putSetting(ctx, CF_SECRET_KEYS.accountId, sealSecret(accountId.toLowerCase()));
      if (zoneId) await putSetting(ctx, CF_SECRET_KEYS.zoneId, sealSecret(zoneId.toLowerCase()));
      if (target) await putSetting(ctx, "cf_saas_cname_target", target);
      await audit(ctx, auth.caller.operatorType, "settings.cf_saas_keys_saved", "cloudflare_saas", { token: token ? "changed" : "kept", accountId: accountId ? "changed" : "kept", zoneId: zoneId ? "changed" : "kept", cnameTarget: target || "kept" }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      ctx.invalidateQueries();
      return { ok: true, reason: "saved" };
    },
  }),
  // 「测试连接」：只读三项，逐项显示成功或失败原因
  adminTestCfSaas: defineAction({
    request: z.object({ apiKey: z.string().optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), items: z.array(z.object({ label: z.string(), ok: z.boolean(), detail: z.string() })) }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminTestCfSaas");
      if (!auth.ok) return { ok: false, reason: auth.reason, items: [] };
      const cfg = await cfConfig(ctx);
      if (!cfg) return { ok: false, reason: "not_configured: 还没填 API 令牌", items: [] };
      const target = await cnameTarget(ctx);
      const items: { label: string; ok: boolean; detail: string }[] = [];
      try { const n = await cf.countCustomHostnames(cfg); items.push({ label: "读取 custom hostname", ok: true, detail: `可以读，现在有 ${n} 个` }); }
      catch (e) { items.push({ label: "读取 custom hostname", ok: false, detail: `${plainError(e)}（检查令牌权限 SSL and Certificates · Edit、Zone ID，以及是否已开通 Cloudflare for SaaS）` }); }
      try {
        const fo = await cf.getFallbackOrigin(cfg);
        const good = fo.status === "active" && fo.origin.toLowerCase() === target;
        items.push({ label: "Fallback Origin", ok: good, detail: good ? `${fo.origin}，已生效` : `现在是「${fo.origin || "没设"}」，状态「${fo.status || "—"}」；应该是 ${target} 且 active` });
      } catch (e) { items.push({ label: "Fallback Origin", ok: false, detail: `${plainError(e)}（还没设 Fallback Origin 时也会这样）` }); }
      if (!cfg.accountId) items.push({ label: "Turnstile widget", ok: false, detail: "还没填 Account ID" });
      else {
        try { const ws = await cf.listWidgets(cfg); items.push({ label: "Turnstile widget", ok: true, detail: `可以读，账户里有 ${ws.length} 个 widget（上限 20）` }); }
        catch (e) { items.push({ label: "Turnstile widget", ok: false, detail: `${plainError(e)}（检查令牌权限 Account · Turnstile · Edit 和 Account ID）` }); }
      }
      await audit(ctx, auth.caller.operatorType, "settings.cf_saas_tested", "cloudflare_saas", { passed: items.filter((i) => i.ok).length, total: items.length }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      return { ok: true, reason: "tested", items };
    },
  }),
  // jobs：每分钟 / 每天
  adminAgentDomainsTick: defineAction({
    request: z.object({ apiKey: z.string().optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), checked: z.number(), active: z.number(), failed: z.number(), summary: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminAgentDomainsTick");
      if (!auth.ok) return { ok: false, reason: auth.reason, checked: 0, active: 0, failed: 0, summary: "" };
      return { ok: true, reason: "ok", ...(await domainsTick(ctx)) };
    },
  }),
  adminAgentDomainsDaily: defineAction({
    request: z.object({ apiKey: z.string().optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), checked: z.number(), problems: z.number(), overdue: z.number(), summary: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminAgentDomainsDaily");
      if (!auth.ok) return { ok: false, reason: auth.reason, checked: 0, problems: 0, overdue: 0, summary: "" };
      return { ok: true, reason: "ok", ...(await domainsDaily(ctx)) };
    },
  }),
};
