// Admin actions the web client calls but the production backend never had
// (they existed only in the old ts-spaces backend). Restored 2026-10-20,
// adapted to this backend: files are written to the public folder like
// agentUploadLogo does, instead of the hosted runtime's blob store.
import { eq } from "drizzle-orm";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { agentBrandOwner, agentThemeSchema, audit, checkScope, normalizeAgentTheme } from "../actions";
import * as schema from "../schema";
import { defineAction, z } from "../space-sdk";
import { isGif, sniffImage as sniffKind, stripGif, stripImageMetadata } from "../image_clean";

const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

export function publicDir(): string {
  return process.env.SA_PUBLIC_DIR ?? join(import.meta.dir, "..", "public");
}

/** Detect image type from the file's first bytes (never trust the declared type). */
function sniffImage(buf: Buffer): "image/png" | "image/jpeg" | "image/webp" | null {
  const s = buf.subarray(0, 12);
  if (s[0] === 0x89 && s[1] === 0x50 && s[2] === 0x4e && s[3] === 0x47) return "image/png";
  if (s[0] === 0xff && s[1] === 0xd8 && s[2] === 0xff) return "image/jpeg";
  if (s[0] === 0x52 && s[1] === 0x49 && s[2] === 0x46 && s[3] === 0x46 && s[8] === 0x57 && s[9] === 0x45 && s[10] === 0x42 && s[11] === 0x50) return "image/webp";
  return null;
}

const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };

function decodeImage(dataBase64: string, declared: string, allowed: readonly string[]): { ok: true; buf: Buffer } | { ok: false; reason: string } {
  let buf: Buffer;
  try {
    buf = Buffer.from(dataBase64, "base64");
  } catch {
    return { ok: false, reason: "图片数据无效，请重新选择" };
  }
  if (buf.length === 0) return { ok: false, reason: "图片数据为空，请重新选择" };
  if (buf.length > MAX_IMAGE_BYTES) return { ok: false, reason: "图片不能超过 2MB" };
  const detected = sniffImage(buf);
  if (!detected || detected !== declared || !allowed.includes(detected)) return { ok: false, reason: `只支持 ${allowed.map((m) => EXT[m]!.toUpperCase()).join(" / ")} 图片` };
  return { ok: true, buf };
}

export async function saveUpload(folder: string, filename: string, buf: Buffer): Promise<string> {
  const dir = join(publicDir(), folder);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, filename), buf);
  return `/${folder}/${filename}`;
}

const rand = () => Math.random().toString(36).slice(2, 8);

export const RestoredAdminActions = {
  // 2026-10-20：退款订单的卡密不再自动放回库存（顾客已经看到过）。
  // 管理员确认这张卡密确实没被用过，可以手动重新上架。
  adminRestoreVoucherCode: defineAction({
    request: z.object({ apiKey: z.string().optional(), id: z.number(), confirm: z.literal(true) }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminRestoreVoucherCode", `voucher_code:${args.id}`);
      if (!auth.ok) return { ok: false, reason: auth.reason };
      const db = ctx.db<typeof schema>();
      const code = (await db.select().from(schema.voucherCodes).where(eq(schema.voucherCodes.id, args.id)))[0];
      if (!code) return { ok: false, reason: "not_found" };
      if (code.status !== "refunded") return { ok: false, reason: "only_refunded_codes: 只有退款订单收回的卡密可以重新上架" };
      await db.update(schema.voucherCodes).set({ status: "available", orderId: "", usedAt: null }).where(eq(schema.voucherCodes.id, code.id));
      await audit(ctx, auth.caller.operatorType, "voucher_code.restored", `voucher_code:${code.id}`, { fromOrder: code.orderId }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      ctx.invalidateQueries();
      return { ok: true, reason: "restored" };
    },
  }),

  // 首页风险提醒标记"已处理"（不改订单，只是不再在首页显示）
  adminHandleDashboardRisk: defineAction({
    request: z.object({ apiKey: z.string().optional(), riskKey: z.string().min(1).max(500), sourceType: z.enum(["anomaly", "order"]), sourceId: z.string().min(1).max(300) }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "dashboard:read", "adminHandleDashboardRisk");
      if (!auth.ok) return { ok: false, reason: auth.reason };
      const expectedKey =
        args.sourceType === "anomaly" ? `anomaly:${args.sourceId}` : args.riskKey.startsWith(`order:${args.sourceId}:`) ? args.riskKey : "";
      if (!expectedKey || expectedKey !== args.riskKey) return { ok: false, reason: "invalid_risk_key" };
      const db = ctx.db<typeof schema>();
      const existing = await db.select().from(schema.dashboardHandledRisks).where(eq(schema.dashboardHandledRisks.riskKey, args.riskKey));
      if (!existing[0]) {
        await db.insert(schema.dashboardHandledRisks).values({ riskKey: args.riskKey, sourceType: args.sourceType, sourceId: args.sourceId, handledAt: Date.now(), handledBy: auth.caller.row.name });
        await audit(ctx, auth.caller.operatorType, "dashboard.risk_handled", args.riskKey, { sourceType: args.sourceType, sourceId: args.sourceId }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      }
      return { ok: true, reason: "ok" };
    },
  }),

  // 管理员代为修改一级合作伙伴的品牌（店名、联系方式、主色、主题、Logo）
  adminSaveAgentBranding: defineAction({
    request: z.object({
      apiKey: z.string().optional(),
      agentId: z.number(),
      storeName: z.string().min(1).max(80),
      contact: z.string().max(200),
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
      theme: agentThemeSchema.optional(),
      logoMime: z.enum(["image/png", "image/jpeg", "image/webp"]).optional(),
      logoBase64: z.string().max(2_900_000).optional(),
    }),
    response: z.object({ ok: z.boolean(), reason: z.string(), logoUrl: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminSaveAgentBranding", `agent:${args.agentId}`);
      if (!auth.ok) return { ok: false, reason: auth.reason, logoUrl: "" };
      const db = ctx.db<typeof schema>();
      const agent = (await db.select().from(schema.agents).where(eq(schema.agents.id, args.agentId)))[0];
      if (!agent) return { ok: false, reason: "agent_not_found", logoUrl: "" };
      const { canEdit } = await agentBrandOwner(db, agent);
      if (!canEdit) return { ok: false, reason: "二级合作伙伴沿用上级品牌，不能单独修改", logoUrl: "" };
      let logoUrl = String(agent.brandLogoKey ?? "");
      if (args.logoBase64 && args.logoMime) {
        const img = decodeImage(args.logoBase64, args.logoMime, ["image/png", "image/jpeg", "image/webp"]);
        if (!img.ok) return { ok: false, reason: img.reason, logoUrl: "" };
        try {
          logoUrl = await saveUpload("agent-logos", `agent-${agent.id}-${Date.now()}.${EXT[args.logoMime]}`, img.buf);
        } catch {
          return { ok: false, reason: "图片保存失败，请稍后重试", logoUrl: "" };
        }
      }
      const before = { brandStoreName: agent.brandStoreName, brandContact: agent.brandContact, brandColor: agent.brandColor, brandTheme: agent.brandTheme, brandLogoKey: agent.brandLogoKey };
      await db
        .update(schema.agents)
        .set({ brandStoreName: args.storeName.trim(), brandContact: args.contact.trim(), brandColor: args.color, brandTheme: args.theme ?? normalizeAgentTheme(agent.brandTheme), brandLogoKey: logoUrl })
        .where(eq(schema.agents.id, agent.id));
      await audit(ctx, auth.caller.operatorType, "agent.branding_admin_updated", `agent:${agent.id}`, { storeName: args.storeName.trim(), color: args.color, logoUpdated: !!args.logoBase64 }, {
        operatorType: auth.caller.operatorType,
        operatorId: auth.caller.operatorId,
        before,
      });
      ctx.invalidateQueries();
      return { ok: true, reason: "saved", logoUrl };
    },
  }),

  // 商品主图 (B 端, 2026-10-31): one large picture or GIF per product, every plan. PNG / JPG / WebP / GIF, ≤ 3MB;
  // the real type is read from the bytes and metadata (EXIF, XMP, comments) is removed. clear = take it away.
  adminUploadBrandCover: defineAction({
    request: z.object({
      apiKey: z.string().optional(),
      brandId: z.number().int().positive(),
      clear: z.boolean().default(false),
      mime: z.enum(["image/png", "image/jpeg", "image/webp", "image/gif"]).optional(),
      dataBase64: z.string().max(Math.ceil((3 * 1024 * 1024) / 3) * 4 + 8).optional(),
    }),
    response: z.object({ ok: z.boolean(), reason: z.string(), url: z.string() }),
    async handler(ctx, args) {
      const target = `brand:${args.brandId}`;
      const auth = await checkScope(ctx, args.apiKey, "products:write", "adminUploadBrandCover", target);
      if (!auth.ok) return { ok: false, reason: auth.reason, url: "" };
      const db = ctx.db<typeof schema>();
      const brand = (await db.select().from(schema.brands).where(eq(schema.brands.id, args.brandId)))[0];
      if (!brand) return { ok: false, reason: "商品不存在", url: "" };
      let url = "";
      if (!args.clear) {
        const buf = Buffer.from(args.dataBase64 ?? "", "base64");
        if (!buf.length) return { ok: false, reason: "图片数据为空，请重新选择", url: "" };
        if (buf.length > 3 * 1024 * 1024) return { ok: false, reason: "图片不能超过 3MB", url: "" };
        const kind = isGif(buf) ? "gif" : sniffKind(buf);
        const declared = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" }[args.mime ?? "image/png"];
        if (!kind || kind !== declared) return { ok: false, reason: "只支持 PNG / JPG / WebP / GIF 图片", url: "" };
        const clean = kind === "gif" ? stripGif(buf) : stripImageMetadata(kind, buf);
        if (!clean) return { ok: false, reason: "这张图片读不出来，请换一张", url: "" };
        try {
          url = await saveUpload("logos", `cover-${args.brandId}-${Date.now()}-${rand()}.${kind}`, Buffer.from(clean));
        } catch {
          return { ok: false, reason: "图片保存失败，请稍后重试", url: "" };
        }
      }
      await db.update(schema.brands).set({ coverUrl: url }).where(eq(schema.brands.id, args.brandId));
      await audit(ctx, auth.caller.operatorType, "product.cover_updated", target, { cleared: args.clear }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId, before: { coverUrl: brand.coverUrl }, after: { coverUrl: url } });
      ctx.invalidateQueries();
      return { ok: true, reason: args.clear ? "cleared" : "saved", url };
    },
  }),

  // 上传品牌或规格的 Logo（JPG / PNG，≤ 2MB）
  adminUploadProductLogo: defineAction({
    request: z.object({
      apiKey: z.string().optional(),
      entityType: z.enum(["brand", "spec"]),
      entityId: z.number().int().positive(),
      mime: z.enum(["image/png", "image/jpeg"]),
      dataBase64: z.string().min(1).max(2_900_000),
    }),
    response: z.object({ ok: z.boolean(), reason: z.string(), url: z.string() }),
    async handler(ctx, args) {
      const target = `${args.entityType}:${args.entityId}`;
      const auth = await checkScope(ctx, args.apiKey, "products:write", "adminUploadProductLogo", target);
      if (!auth.ok) return { ok: false, reason: auth.reason, url: "" };
      const img = decodeImage(args.dataBase64, args.mime, ["image/png", "image/jpeg"]);
      if (!img.ok) return { ok: false, reason: img.reason, url: "" };
      const db = ctx.db<typeof schema>();
      const existing =
        args.entityType === "brand"
          ? (await db.select().from(schema.brands).where(eq(schema.brands.id, args.entityId)))[0]
          : (await db.select().from(schema.specs).where(eq(schema.specs.id, args.entityId)))[0];
      if (!existing) return { ok: false, reason: args.entityType === "brand" ? "品牌不存在" : "规格不存在", url: "" };
      let url: string;
      try {
        url = await saveUpload("logos", `${args.entityType}-${args.entityId}-${Date.now()}-${rand()}.${EXT[args.mime]}`, img.buf);
      } catch {
        await audit(ctx, auth.caller.operatorType, "product.logo_upload_failed", target, {}, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
        return { ok: false, reason: "图片保存失败，请稍后重试", url: "" };
      }
      const beforeUrl = (existing as { logoUrl?: string | null }).logoUrl ?? "";
      if (args.entityType === "brand") await db.update(schema.brands).set({ logoUrl: url }).where(eq(schema.brands.id, args.entityId));
      else await db.update(schema.specs).set({ logoUrl: url }).where(eq(schema.specs.id, args.entityId));
      await audit(ctx, auth.caller.operatorType, "product.logo_updated", target, { mime: args.mime, bytes: img.buf.length }, {
        operatorType: auth.caller.operatorType,
        operatorId: auth.caller.operatorId,
        before: { logoUrl: beforeUrl },
        after: { logoUrl: url },
      });
      ctx.invalidateQueries();
      return { ok: true, reason: "uploaded", url };
    },
  }),
};
