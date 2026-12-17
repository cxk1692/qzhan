// waits for a mail. On aiqq.io there is no 总控台 to tell, and the alert the caller already sent reaches him.
import { isHostedShop } from "./hosted";

export function alertControl(body: { why: string; count?: number; detail?: string }): void {
  const base = (process.env.SA_CONTROL_URL ?? "").trim().replace(/\/+$/, "");
  const shop = (process.env.SA_SHOP_ID ?? "").trim();
  const token = (process.env.SA_CONTROL_TOKEN ?? "").trim();
  if (!isHostedShop() || !base || !shop || !token) return;
  void fetch(`${base}/ai-alert/${encodeURIComponent(shop)}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) }).catch(() => {});
}
