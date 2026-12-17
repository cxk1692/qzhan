// 停止零售 (B 端清单第 0 步, 2026-10-31): aiqq.io stops selling — main site and agents' sites together — on the day
// the hosted version opens. Settings:
//   retail_closing_at     the date shown in a banner before (nothing is refused yet)
//   retail_closed = 1     every new-order way in answers retail_closed with the notice
//   retail_closed_notice  the notice (a default when empty)
// Still open: order lookups and delivery, confirming receipt, contacts, legal pages, payment callbacks and paying an
// order placed before (it is delivered; an unpaid one is cancelled by the 24 h rule), the admin, the agents' and
// wholesalers' read-only pages and settlements. Not the MAINTENANCE file: that one stops order lookups too.
import type { Ctx } from "../space-sdk";
import { ACTION_CATEGORIES } from "./action_categories";
import { settingRaw } from "./db";

export const RETAIL_CLOSED_DEFAULT = "本站已停止零售，不再接新订单。已有订单照常查询、发货和售后。";
/** besides every order_create action: the other ways something new starts */
export const RETAIL_CLOSED_ACTIONS = new Set(["wholesalerCreateOrder", "wholesalerOpenRecharge", "submitAgentApplication", "referralSignup", "referralSendSignupCode"]);

/** what the Q站 官网 sells after retail stopped (modules/qzhan_sales.ts): shops and renewals, not retail */
export const RETAIL_CLOSED_EXEMPT = new Set(["qzhanCreateOrder", "qzhanCreateRenewal", "qzhanCreateChange", "qzhanCreateTopup", "qzhanBbpayPay", "qzhanStripePay"]);

export function retailClosedRefusal(ctx: Ctx, action: string): string {
  if (RETAIL_CLOSED_EXEMPT.has(action)) return "";
  if (ACTION_CATEGORIES[action] !== "order_create" && !RETAIL_CLOSED_ACTIONS.has(action)) return "";
  if (settingRaw(ctx, "retail_closed", "0") !== "1") return "";
  return `retail_closed: ${settingRaw(ctx, "retail_closed_notice", "").trim() || RETAIL_CLOSED_DEFAULT}`;
}
