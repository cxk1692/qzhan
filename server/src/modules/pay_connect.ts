import { randomBytes } from "node:crypto";
import { audit, checkScope, tellOwnerPaymentChanged } from "../actions";
import { now, sq } from "../core/db";
import { isHostedShop } from "../core/hosted";
import { stateGet, stateSet } from "../core/job_state";
import { safeEqual } from "../core/safe_equal";
import { channels, managed, type Provider } from "../core/pay_directory";
import { currentPlan, featureAllowed } from "../core/plan";
import { binding, recipient, type PaymentBinding } from "../plugins/adapters/connected_pay";
import { configSecret, hasEncryptionKey, openSecret, sealSecret } from "../plugins/secrets";
import { defineAction, z, type Ctx } from "../space-sdk";

const WAIT = "payment_connect_pending";
const ttl = 10 * 60_000;
const rand = () => randomBytes(32).toString("hex");
const label = (channel: string) => (channel === "wxpay" ? "微信支付" : "支付宝");
function providers(ctx: Ctx) {
  const v = currentPlan(ctx);
  return v.hosted && v.plan !== "lite" && !v.stale && v.stage === "active" && hasEncryptionKey()
    ? (v.state?.payGateways ?? []).filter((g) => g.id !== "bbpay" || featureAllowed(ctx, "bbpay"))
    : [];
}
// BBpay 一键接入 (/api/partner/qshop) stopped 2026-12-17: BBpay stops 2027-01-18. A BBpay connection made before keeps
// working until the widget goes off on 2027-01-11 (core/bbpay_stop.ts); no new one is offered or made.
const connectable = (ctx: Ctx) => providers(ctx).filter((g) => g.id !== "bbpay");
function products(ctx: Ctx, p: Provider) {
  const list = sq(ctx)
    .query(
      `SELECT s.id, b.name || ' · ' || s.name name FROM specs s JOIN brands b ON s.brand_id=b.id
    WHERE s.is_sellable=1 AND COALESCE(s.is_sourced,0)=0 AND (EXISTS(SELECT 1 FROM spec_payment_methods l WHERE l.spec_id=s.id)
    OR NOT EXISTS(SELECT 1 FROM payment_options o WHERE o.spec_id=s.id)) ORDER BY s.id`,
    )
    .all() as { id: number; name: string }[];
  return list.filter((s) => p.specIds.includes(s.id));
}
type Active = { id: number; name: string; key: string; type: string; cfg: string; enabled: number };
function active(ctx: Ctx) {
  return sq(ctx)
    .query(
      `SELECT m.id,m.name,i.key,i.type,i.config_json cfg,i.enabled FROM payment_methods m
    JOIN api_instances i ON m.bound_instance_key=i.key AND m.method_key=i.type
    WHERE m.method_key IN ('epay_wxpay','epay_alipay') AND m.is_active=1`,
    )
    .all() as Active[];
}
function details(ctx: Ctx, r: Active) {
  const empty = { recipient: "", provider: "", specIds: [] as number[] };
  try {
    const cfg = JSON.parse(r.cfg);
    const c = binding(configSecret(cfg, "api_secret"));
    if (!c) return empty;
    const p = providers(ctx).find(
      (p) => p.id === c.provider && p.base === c.base && p.domain === c.domain && p.channels.includes(c.channel),
    );
    const linked = new Set(
      (
        sq(ctx).query("SELECT spec_id FROM spec_payment_methods WHERE payment_method_id=?").all(r.id) as {
          spec_id: number;
        }[]
      ).map((l) => l.spec_id),
    );
    const specIds =
      !p || !r.enabled || r.type !== "epay_" + c.channel
        ? []
        : products(ctx, p)
            .filter((x) => linked.has(x.id) && cfg.products?.[x.id] === x.name)
            .map((x) => x.id);
    return { recipient: c.recipient, provider: c.provider, specIds };
  } catch {
    return empty;
  }
}
export function connections(ctx: Ctx) {
  return active(ctx).map((r) => ({ methodId: r.id, name: r.name, key: r.key, type: r.type, ...details(ctx, r) }));
}
export function allowedPayment(ctx: Ctx, method: string, key: string, specId: number) {
  if (!managed(method)) return true;
  const r = active(ctx).find((x) => x.key === key && x.type === method);
  return !!r && details(ctx, r).specIds.includes(specId);
}

const empty = { ok: false, reason: "", url: "", token: "", recipient: "" };
const fail = (reason: string) => ({ ...empty, reason });
const product = z.object({ id: z.number(), name: z.string() });
type Pending = {
  owner: string;
  until: number;
  provider: Provider;
  token?: string;
  binding?: PaymentBinding;
  products?: Record<number, string>;
};
function pending(ctx: Ctx, owner: string) {
  try {
    const v = JSON.parse(openSecret(stateGet(ctx, WAIT))) as Pending;
    return v.owner === owner &&
      v.until > now() &&
      providers(ctx).some((g) => JSON.stringify(g) === JSON.stringify(v.provider))
      ? v
      : null;
  } catch {
    return null;
  }
}
function save(ctx: Ctx, p: Pending) {
  const sealed = sealSecret(JSON.stringify(p));
  if (!sealed.startsWith("enc:v1:")) throw Error("无法加密收款设置");
  stateSet(ctx, WAIT, sealed);
}
const restart = "这次核对已过期或收款范围有变化，请重新连接。";
export const PayConnectActions = {
  adminPaymentDirectory: defineAction({
    request: z.object({ apiKey: z.string() }),
    response: z.object({
      ok: z.boolean(),
      reason: z.string(),
      providers: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          domain: z.string(),
          apply: z.string(),
          terms: z.string(),
          conditions: z.string(),
          channels: z.array(z.enum(channels)),
          products: z.array(product),
        }),
      ),
      connections: z.array(
        z.object({
          methodId: z.number(),
          name: z.string(),
          recipient: z.string(),
          provider: z.string(),
          specIds: z.array(z.number()),
        }),
      ),
    }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminPaymentDirectory");
      if (!auth.ok || !auth.caller.isOwner || !isHostedShop())
        return { ok: false, reason: "仅限托管店铺的店主", providers: [], connections: [] };
      return {
        ok: true,
        reason: "",
        providers: connectable(ctx).map(({ base, specIds, ...p }) => ({
          ...p,
          products: products(ctx, { ...p, base, specIds }),
        })),
        connections: connections(ctx),
      };
    },
  }),
  adminPayConnect: defineAction({
    request: z.object({
      apiKey: z.string(),
      op: z.enum(["start", "finish", "bind", "enable", "disable", "cancel"]),
      provider: z.string().max(32).optional(),
      channel: z.enum(channels).optional(),
      pid: z.string().max(32).optional(),
      secret: z.string().max(256).optional(),
      code: z.string().max(8).optional(),
      token: z.string().max(64).optional(),
      specIds: z.array(z.number().int().positive()).max(2000).optional(),
      accepted: z.boolean().optional(),
      methodId: z.number().int().optional(),
    }),
    response: z.object({
      ok: z.boolean(),
      reason: z.string(),
      url: z.string(),
      token: z.string(),
      recipient: z.string(),
    }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminPayConnect", "payment:connect");
      if (!auth.ok || !auth.caller.isOwner || !isHostedShop()) return fail("仅限托管店铺的店主");
      const owner = auth.caller.operatorId,
        db = sq(ctx),
        who = { operatorType: "owner", operatorId: owner };
      const success = { ...empty, ok: true };
      if (args.op === "disable") {
        const row = active(ctx).find((r) => r.id === args.methodId);
        if (!row || !db.query("UPDATE payment_methods SET is_active=0 WHERE id=? AND is_active=1").run(row.id).changes)
          return fail("已停用，请刷新");
        await audit(ctx, "owner", "pay_connect.off", "payment_method:" + row.id, {}, who);
        ctx.invalidateQueries();
        await tellOwnerPaymentChanged(ctx, "已停用「" + row.name + "」，已发起的付款仍会核对到账。");
        return success;
      }
      if (args.op === "cancel") {
        stateSet(ctx, WAIT, "");
        return success;
      }
      const prev = pending(ctx, owner);
      if (args.op === "enable") {
        const c = prev?.binding;
        if (!prev || !c || !prev.token || !safeEqual(prev.token, String(args.token ?? ""))) return fail(restart);
        const ids = [...new Set(args.specIds)];
        if (!ids.length || !args.accepted) return fail("请核对收款人并选择已获批的商品");
        if ((await recipient(c)) !== c.recipient) return fail("收款账户或已签约权限有变化，请重新连接");
        const type = "epay_" + c.channel,
          key = "pc-" + randomBytes(7).toString("hex"),
          name = label(c.channel);
        const id = db
          .transaction(() => {
            if (pending(ctx, owner)?.token !== prev.token || active(ctx).some((r) => r.type === type)) return 0;
            const rows = products(ctx, prev.provider).filter(
              (x) => ids.includes(x.id) && x.name === prev.products?.[x.id],
            );
            if (rows.length !== ids.length) return 0;
            const cfg = JSON.stringify({
              api_secret_enc: sealSecret(JSON.stringify(c)),
              fee_rate: 0,
              products: Object.fromEntries(rows.map((x) => [x.id, x.name])),
            });
            db.query(
              `INSERT INTO api_instances (key,name,type,enabled,env_ref,config_json,mode,capabilities_json,test_status,base_url,auth_type,timeout_sec,retry_count,notes,status)
            VALUES (?,?,?,1,'',?,'live','{}','passed','','none',10,0,'店主授权收款','enabled')`,
            ).run(key, prev.provider.name + " " + name + " " + key, type, cfg);
            const method = Number(
              db
                .query("INSERT INTO payment_methods (name,method_key,bound_instance_key,is_active) VALUES (?,?,?,1)")
                .run(name, type, key).lastInsertRowid,
            );
            for (const specId of ids)
              db.query("INSERT INTO spec_payment_methods (spec_id,payment_method_id,sort_order) VALUES (?,?,0)").run(
                specId,
                method,
              );
            stateSet(ctx, WAIT, "");
            return method;
          })
          .immediate();
        if (!id) return fail("请先停用同一渠道的旧连接，并核对所选商品是否仍在批准范围内。");
        await audit(
          ctx,
          "owner",
          "pay_connect.on",
          "payment_method:" + id,
          { provider: c.provider, channel: c.channel, specIds: ids, acceptedAt: now() },
          who,
        );
        ctx.invalidateQueries();
        await tellOwnerPaymentChanged(
          ctx,
          "已通过 " + prev.provider.name + " 为 " + ids.length + " 件商品开启" + name + "，收款方为 " + c.recipient,
        );
        return success;
      }
      const p = connectable(ctx).find((g) => g.id === args.provider);
      const ch = args.channel;
      if (!p || !ch || !p.channels.includes(ch) || !products(ctx, p).length)
        return fail("这家店暂无该渠道已批准的商品。");
      if (active(ctx).some((r) => r.type === "epay_" + ch)) return fail("请先停用同一渠道的旧连接。");
      const until = now() + ttl;
      const pid = args.pid ?? "",
        key = args.secret ?? "";
      const before = stateGet(ctx, WAIT);
      if (args.op !== "bind") return fail("此机构需要商户号和密钥。");
      if (!/^\d{1,24}$/.test(pid) || !/^[!-~]{8,256}$/.test(key)) return fail("请核对商户号和密钥。");
      const c = { provider: p.id, base: p.base, domain: p.domain, channel: ch, pid, key, recipient: "" };
      c.recipient = await recipient(c);
      if (!c.recipient) return fail("机构未确认正式收款权限或收款人，请核对商户号、密钥和签约渠道。");
      if (before !== stateGet(ctx, WAIT) || !providers(ctx).some((g) => JSON.stringify(g) === JSON.stringify(p)))
        return fail(restart);
      const token = rand();
      save(ctx, {
        owner,
        until,
        provider: p,
        token,
        binding: c,
        products: Object.fromEntries(products(ctx, p).map((x) => [x.id, x.name])),
      });
      return { ...success, token, recipient: c.recipient };
    },
  }),
};
