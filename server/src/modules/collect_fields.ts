// 顾客填账号发货: an owner selling memberships or top-ups gives no code; the customer types
// the phone number, QQ, Telegram or X account to fill, and the owner does it by hand after payment. The fields are the 选品池's
// 「顾客下单要填的资料」 (sourced_rules.ts), on a method of the delivery library: checkout, the order and 要处理 already know those.
// One method per set of fields; products with the same set share it.
import { audit, checkScope } from "../actions";
import { sq } from "../core/db";
import { normalizeSourcedFields } from "../sourced_rules";
import { defineAction, z } from "../space-sdk";

const SECRET_WORDS = /密码|口令|验证码|password|passcode|pwd|session|token|cookie/i;

export const CollectFieldActions = {
  adminSaveCollectMethod: defineAction({
    request: z.object({
      apiKey: z.string(),
      fields: z.array(z.object({ key: z.string().optional(), label: z.string(), required: z.boolean().default(true), placeholder: z.string().default(""), secret: z.boolean().default(false) })).min(1),
    }),
    response: z.object({ ok: z.boolean(), reason: z.string(), methodId: z.number() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "products:write", "adminSaveCollectMethod", "fulfillment_method:collect");
      if (!auth.ok) return { ok: false, reason: auth.reason, methodId: 0 };
      // a field that asks for a password is encrypted whether or not the owner ticked 加密 (第 8 次核对 C)
      const checked = normalizeSourcedFields(args.fields.map((f) => ({ ...f, type: "account", secret: f.secret || SECRET_WORDS.test(f.label) })));
      if (!checked.ok) return { ok: false, reason: checked.reason, methodId: 0 };
      const json = JSON.stringify(checked.fields.map((f) => ({ key: f.key, label: f.label, placeholder: f.placeholder, required: f.required, secret: f.secret, multiline: false })));
      const db = sq(ctx);
      const have = db.query("SELECT id FROM fulfillment_methods WHERE required_fields_json = ? AND bound_instance_key = '' AND flow_id IS NULL ORDER BY id LIMIT 1").get(json) as { id: number } | null;
      if (have) {
        db.query("UPDATE fulfillment_methods SET is_active = 1 WHERE id = ?").run(have.id);
        return { ok: true, reason: "same", methodId: have.id };
      }
      const name = `填账号发货（${checked.fields.map((f) => f.label).join("、")}）`.slice(0, 80);
      const sort = (db.query("SELECT COALESCE(MAX(sort_order), 0) + 1 n FROM fulfillment_methods").get() as { n: number }).n;
      const r = db.query("INSERT INTO fulfillment_methods (name, description, price_delta_yuan, bound_instance_key, required_fields_json, required_capability, is_active, sort_order) VALUES (?, '下单时填好账号，付款后店主按这个账号办理', 0, '', ?, '', 1, ?)").run(name, json, sort);
      const methodId = Number(r.lastInsertRowid);
      await audit(ctx, auth.caller.operatorType, "fulfillment_method.created", `fulfillment_method:${methodId}`, { name }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      ctx.invalidateQueries();
      return { ok: true, reason: "created", methodId };
    },
  }),
};
