// 地基 B · 子单状态机 (统一规范 第 2 条).
//
// A sub-order (an order, a card application, a card recharge, a GPT top-up)
// changes status only through transition(): ONE conditional UPDATE that names
// the state it moves from, so two callers can never both make the same move
// (the loser gets `false`). tests/order-state.test.ts fails when code outside
// this module writes a status column directly (existing legacy writes are
// counted and may only go down).
//
// Two lines per sub-order: payment (status / payment_status) and delivery
// (fulfillment_status). The words used are in STATUS below — one dictionary;
// old synonyms map to one word (已作废 → 已取消, 需人工 → 待人工) for reading.
import { and, eq, inArray, type SQL } from "drizzle-orm";
import type { Ctx } from "../space-sdk";
import * as schema from "../schema";
import { changesOf } from "./db";
import type { SubOrderKind } from "./events";

/** The status words, one dictionary for every sub-order table. */
export const STATUS = {
  /** status column (the payment line) */
  order: {
    pending: "待支付", // gateway order opened, not paid yet
    submitted: "已提交", // waiting for a payment check (proof / USDT)
    paid: "已支付",
    delivered: "已交付",
    refunded: "已退款",
    rejected: "被拒绝",
    cancelled: "已取消",
  },
  /** payment_status column */
  payment: {
    pending: "待支付",
    checking: "待核验",
    confirmed: "已确认",
    manualReview: "需人工审核",
    anomaly: "核验异常",
    rejected: "已拒绝",
    cancelled: "已取消",
  },
  /** fulfillment_status column (the delivery line) */
  fulfillment: {
    pending: "待支付",
    queued: "排队",
    running: "执行中",
    done: "成功",
    failed: "失败",
    unknown: "结果未知",
    manual: "待人工",
    riskReview: "风控审核",
    customerConfirm: "等顾客确认",
    breakerPaused: "熔断暂停",
    manualReview: "需人工审核",
    cancelled: "已取消",
  },
} as const;

/** Old words that mean the same thing as a dictionary word (for reading and reports). */
export const STATUS_SYNONYMS: Record<string, string> = { 已作废: "已取消", 需人工: "待人工" };
export const canonicalStatus = (w: string | null | undefined) => STATUS_SYNONYMS[w ?? ""] ?? (w ?? "");

export const UNPAID_STATUSES = [STATUS.order.submitted, STATUS.order.pending] as const;

const TABLES = {
  order: schema.orders,
  card_application: schema.cardApplications,
  card_recharge: schema.cardRecharges,
  gpt: schema.gptSubscriptions,
} as const;
type StateKind = keyof typeof TABLES;
type TableOf<K extends StateKind> = (typeof TABLES)[K];
type SetOf<K extends StateKind> = Partial<TableOf<K>["$inferInsert"]>;

export type TransitionSpec<K extends StateKind> = {
  /** status words the row must be in now (any of) */
  from?: readonly string[];
  /** payment_status words the row must be in now (any of) */
  fromPayment?: readonly string[];
  /** fulfillment_status words the row must be in now (any of) */
  fromFulfillment?: readonly string[];
  /** extra conditions (e.g. voided = 1) */
  where?: SQL;
  /** the new values: status / paymentStatus / fulfillmentStatus and any columns that go with the move */
  set: SetOf<K>;
};

/**
 * Move one sub-order. Returns true when this call made the move, false when the
 * row was not in a `from` state (someone else moved it first, or it does not exist).
 */
export function transition<K extends StateKind>(ctx: Ctx, kind: K, id: string, spec: TransitionSpec<K>): boolean {
  const t = TABLES[kind] as typeof schema.orders; // same column names on all four tables
  const conds: SQL[] = [eq(t.id, id)];
  if (spec.from?.length) conds.push(inArray(t.status, spec.from as string[] as never[]));
  if (spec.fromPayment?.length) conds.push(inArray(t.paymentStatus, spec.fromPayment as string[]));
  if (spec.fromFulfillment?.length) conds.push(inArray(t.fulfillmentStatus, spec.fromFulfillment as string[]));
  if (spec.where) conds.push(spec.where);
  const set = { ...(spec.set as Record<string, unknown>) };
  if (!("updatedAt" in set)) set.updatedAt = Date.now();
  const db = ctx.db<typeof schema>();
  return changesOf(db.update(t).set(set as never).where(and(...conds)).run()) === 1;
}

export function isStateKind(kind: SubOrderKind): kind is StateKind {
  return Object.hasOwn(TABLES, kind);
}
