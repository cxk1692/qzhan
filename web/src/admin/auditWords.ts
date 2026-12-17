// 操作记录的说法（后台重整第 7 步，2026-11-03，方案页「安全 › 操作记录」）：记录里存的是动作代码（order.refunded 这类，500 多种），
// 店主看到的是一句中文。常见的逐条写；其余按「对象 + 动作」拼（order → 订单，refunded → 退款）；实在认不出的显示原样代码。
// 纯函数，server/tests/admin-security.test.ts 直接测。

const EXACT: Record<string, string> = {
  "auth.login": "登录了后台", "auth.login_failed": "登录没成功", "auth.logout": "退出了后台", "auth.logout_all": "让所有设备退出登录",
  "auth.password_set": "设了新密码", "auth.totp_bound": "绑了验证器", "auth.denied": "没有权限，被拦下", "auth.step_up_failed": "二次验证没通过",
  "admin.login": "登录了后台", "admin.order_email_updated": "改了订单的顾客邮箱", "admin.order_delivery_email_resent": "重发了发货邮件",
  "order.created": "顾客下了单", "order.paid": "订单付款了", "order.confirm_paid": "确认到账", "order.batch_confirm": "一起确认了几笔到账",
  "order.delivered": "订单发货了", "order.cancelled": "取消了订单", "order.refunded": "订单退款了", "order.risk_hold_released": "放行了风控扣住的订单",
  "order.high_risk_held": "风控扣住了一单", "order.high_risk": "一单风险分偏高", "order.floor_held": "实付太低，订单被扣住", "order.proof_submitted": "顾客提交了付款凭证",
  "order.customer_nudge": "顾客催单", "order.unpaid_timeout_cancelled": "没付款的订单超时取消", "order.pending_expired_cancelled": "没付款的订单超时取消",
  "order.secret_fields_viewed": "看了订单里的卡密 / 账号", "order.agent_assigned_manually": "给订单补了合作伙伴归属", "order.blacklist_attempt": "黑名单里的人想下单，被拦下",
  "order.turnstile_failed": "人机验证没通过，订单被拦下", "order.double_payment": "同一单付了两次钱", "order.paid_after_cancel": "订单取消后又收到钱",
  "order.disposable_email_blocked": "一次性邮箱下单，被拦下", "order.abuse_limit_hit": "下单太频繁，被拦下", "order.breaker_paused": "紧急停止中，订单没发货",
  "payment.confirmed": "确认到账", "payment.verify_rejected": "驳回了一笔付款", "payment.confirm_undone": "撤回了确认到账", "payment.verify_anomaly": "付款对不上",
  "refund.created": "建了退款", "refund.status_updated": "改了退款状态", "refund.over_refund_rejected": "退款超过实付，被拦下",
  "coupon.created": "新建了优惠券", "coupon.updated": "改了优惠券", "coupon.deleted": "删了优惠券", "coupon.hold_approved": "放行了优惠券订单",
  "coupon.hold_rejected_voided": "作废了优惠券订单", "coupon.hold_created": "优惠券超限，订单等审核",
  "brand.created": "新建了商品", "brand.updated": "改了商品", "brand.deleted": "删了商品", "spec.created": "新建了规格", "spec.updated": "改了规格",
  "category.created": "新建了分类", "category.updated": "改了分类", "category.deleted": "删了分类", "category.reordered": "调了分类顺序",
  "product.cover_updated": "换了商品图片", "voucher_codes.imported": "放了卡密", "voucher_code.deleted": "删了卡密", "voucher_code.restored": "恢复了卡密",
  "voucher_pool.created": "新建了卡密库存", "voucher_pool.updated": "改了卡密库存", "restock_tasks.triggered": "手动补货", "restock_tasks.settled": "核对了结果不明的补货",
  "pay_connect.on": "开启了授权收款", "pay_connect.off": "停用了授权收款",
  "pay_card.saved": "改了收款方式", "pay_card.on": "打开了收款方式", "pay_card.off": "关掉了收款方式",
  "payment_method.created": "新建了收款方式", "payment_method.updated": "改了收款方式", "payment_method.deleted": "删了收款方式",
  "fulfillment_method.created": "新建了发货方式", "fulfillment_method.updated": "改了发货方式", "fulfillment_method.deleted": "删了发货方式",
  "fulfillment.manual_complete": "手动发好了货", "fulfillment.task_created": "开始发货",
  "instance.created": "接了一个外部服务", "instance.updated": "改了外部服务的设置", "instance.deleted": "删了一个外部服务", "instance.mode_switch": "外部服务换了测试 / 正式", "instance.upstream_moved": "平台帮你改好了货源平台的网址",
  "email_template.saved": "改了邮件模板", "email_template.restored_prev": "邮件模板恢复成上一版", "email_instance.updated": "改了发信设置", "email_instance.test_passed": "试发邮件成功",
  "email.platform_mail_set": "平台配好了发信", "email.daily_cap_reached": "今天的发信额度用完了", "email.bounce_flagged": "有邮件被退回",
  "term.edited": "改了网站文字", "term.restored": "网站文字恢复成默认", "config.restored": "把设置恢复成以前的一版",
  "setting.updated": "改了设置", "settings.turnstile_keys_saved": "改了人机验证的钥匙", "legal.published": "发布了法律文书", "legal.company_info_saved": "改了公司信息", "legal.operator_moved": "经营者换成了新的（条款、公司信息）", "legal.clauses_published": "发布了新版条款（改了的条款）",
  "contact_method.created": "加了客服联系方式", "contact_method.updated": "改了客服联系方式", "contact_method.deleted": "删了客服联系方式",
  "banner.deleted": "删了横幅", "banner.reordered": "调了横幅顺序", "blacklist.add": "加了黑名单",
  "breaker.set": "紧急停止的档位变了", "breaker.local_release": "放开了一个商品的停售", "breaker.queue_released": "放行了停住的订单", "breaker.rule_updated": "改了自动停的规则",
  "key.created": "新建了一把钥匙", "key.revoked": "作废了一把钥匙", "key.owner_rotated": "换了店主钥匙",
  "shop.price_terms_agreed": "同意了全网比价的免责声明", "shop.data_exported": "导出了全部数据", "shop.site_address_requested": "申请换店铺网址", "shop.own_domain_requested": "申请用自己的域名", "shop.own_domain_cancel_requested": "不用自己的域名了", "platform.aup_accepted": "同意了禁售清单", "plan.state_applied": "平台更新了套餐",
  "hosted.initialized": "开店完成", "hosted.defaults": "开店时配好了默认设置", "hold.added": "订单被扣住", "ai_operator.call": "AI 助手做了一次操作", "ai_operator.note": "AI 记了一条运营笔记", "ai_operator.denied": "AI 助手的操作被拦下", "ai_support.platform_stop": "平台 AI 今天停用了", "order.big_order_held": "大单扣住，等你放行", "order.sandbox_payment_held": "BBpay 测试密钥收的款（沙箱的钱），扣住等你放行", "order.usdt_same_amount_held": "USDT 到账了，但还有别的单金额一样，没自动确认，等你核对", "order.gateway_forged_notify": "拦下一条伪造的付款成功通知", "order.gateway_confirm_failed": "付款成功通知核验时收款平台没答上来", "order.gateway_trade_no_differs": "付款属实，但通知和收款平台的交易号写法不同", "order.gateway_confirm_wait": "收到付款成功通知，收款平台暂时还说没付，稍后再查", "order.gateway_rechecked": "向收款平台再查了一次付款", "order.gateway_confirmed_on_recheck": "再查一次：收款平台确认已付，已确认收款", "order.gateway_paid_at_timeout": "超时取消前查单：收款平台说已付，已确认收款", "order.gateway_unchecked_at_timeout": "超时取消前查单没查上，先不取消", "email_instance.platform_from_refused": "拦下：平台发信的发件地址不能改", "ai_request.created": "AI 提交了一条申请", "ai_request.approved": "店主同意了 AI 的申请", "ai_request.rejected": "店主拒绝了 AI 的申请", "ai_request.failed": "店主同意了 AI 的申请，但没办成",
  "agent.created": "新建了合作伙伴", "agent.updated": "改了合作伙伴", "agent_application.approved": "通过了合作申请", "agent_application.rejected": "拒绝了合作申请", "agent_program.ended": "结束了合作计划（拒掉申请、关掉合作链接、发了通知）", "usdt.auto_disclaimer_accepted": "同意了 USDT 自动收款免责说明",
  // Q站 自助开店 (2026-11-04, aiqq.io)
  "qzhan.order_created": "官网有人下了开店 / 续费单", "qzhan.order_paid": "官网开店单付款了", "qzhan.order_marked_paid": "确认了官网开店单的收款",
  "qzhan.order_cancelled": "取消了官网开店单", "qzhan.opened": "总控台开好了官网订的店", "qzhan.renewed": "总控台给官网订单续好了费", "qzhan.changed": "总控台给官网订单升级好了", "qzhan.order_released": "总控台放行了优惠码超用的官网订单", "qzhan.agent_offers": "总控台看了老合作伙伴优惠码名单",
  "qzhan.coupon_created": "新建了 Q站 优惠码", "qzhan.coupon_updated": "改了 Q站 优惠码", "qzhan.order_ready": "官网开店单付好了，等总控台开店",
  "qzhan.inviter_joined": "有人参加了邀请有奖", "qzhan.inviter_login": "邀请人用邮件链接登录了", "qzhan.inviter_agreed": "邀请人同意了新的活动规则",
  "qzhan.inviter_address": "邀请人改了 USDT 收款地址", "qzhan.invite_withdraw": "邀请人申请提现", "qzhan.invite_paid": "邀请奖励打款了",
  "qzhan.invite_payout_rejected": "退回了邀请奖励的提现", "qzhan.invite_voided": "作废了一条邀请", "qzhan.inviter_blocked": "取消了邀请人的资格", "qzhan.inviter_unblocked": "恢复了邀请人的资格",
  "qzhan.bbpay_opened": "官网订单去支付宝付款了", "qzhan.bbpay_create_failed": "官网订单打开支付宝付款没成功", "qzhan.bbpay_refunded": "BBpay 显示官网订单已退款",
  "qzhan.stripe_opened": "官网订单去 Stripe 付款了", "qzhan.stripe_create_failed": "官网订单打开 Stripe 付款没成功", "qzhan.stripe_refunded": "Stripe 显示官网订单已退款",
  "qzhan.stripe_test_payment": "官网订单用 Stripe 测试密钥付了（不开店）", "qzhan.stripe_dispute": "官网订单在 Stripe 被拒付", "qzhan.stripe_dispute_closed": "官网订单的 Stripe 拒付结束了", "qzhan.stripe_payment_failed": "官网订单的 Stripe 付款没成功",
  // 预存 + 按单手续费 (2026-11-29): 退预存 by Stripe, and the owner's ask from the shop's admin
  "qzhan.fee_refunded": "Stripe 原路退回了开店预存", "qzhan.fee_refund_failed": "Stripe 没退成开店预存", "qzhan.fee_refund_unknown": "Stripe 退开店预存没有明确回答（结果未知）",
  "shop.home_icon_saved": "换了手机桌面图标", "shop.home_icon_reset": "手机桌面图标改回自动", "shop.fee_refund_asked": "店主申请退开店预存", "shop.fee_refund_refused": "店主申请退开店预存，没有通过",
  "settlement.closed": "结算单已结清", "wholesaler.created": "新建了批发商", "usdt.confirmed": "USDT 到账确认", "usdt.underpaid": "USDT 少付了",
  "refund.pipeline": "退款在处理", "cancel.pipeline": "取消在处理", "payment.healed_from_sub_order": "按子订单补记了付款", "payment.proof_claimed": "记下了付款凭证",
  "payment.verify_to_manual": "付款转给你人工核对", "order.stock_arrived": "补货到了，订单接着发", "order.usdt_realtime_verify": "实时查了一次 USDT 到账",
  "order.revived_after_timeout": "超时的订单又付了钱，恢复了", "order.alipay_handoff": "顾客去支付宝付款", "order.replay_attempt": "重复的付款通知，被拦下",
  "coupon.used_in_cart": "购物车里用了优惠券", "hosted.legal_templates": "开店时放好了法律文书", "admin.owner_key_claimed": "店主领了钥匙",
  "instance.copied": "复制了一个外部服务", "instance.lifecycle": "外部服务的状态变了", "instance.started": "货源平台开始用了", "supply.bound": "改了商品从哪个货源平台进货", "supply.product_refused": "想用货源平台上碰到禁售清单的商品，没让用", "product_usdt_tiers.updated": "改了商品的 USDT 汇率", "spec_cost.updated": "改了成本价",
  "email_scenario.bound": "改了哪些情况发邮件", "email_log.retried": "重发了一封邮件",
  "fulfillment.query_original": "向货源查了一次结果", "fulfillment.query_no_capability": "这个货源不能查结果", "fulfillment.new_operation": "重新开始了一步发货",
  "risk.rule_engine_scored": "风控给订单打了分", "risk.alert_sent": "风控发了提醒", "risk.alert_email_capped": "风控提醒太多，先不发了", "dashboard.risk_handled": "处理了一条风险提醒",
  "breaker.totp_setup_started": "开始绑紧急停止的验证器", "breaker.totp_bound": "绑好了紧急停止的验证器", "breaker.backup_code_used": "用了一个紧急停止备份码",
  "breaker.auto_executed": "自动停的规则执行了", "breaker.auto_dropped": "自动停的规则没执行（放弃）", "breaker.partner_sessions_ended": "紧急停止：合作伙伴和批发商都退出了",
  "telegram.group_bind": "生成了 Telegram 群绑定链接", "telegram.group_unbind": "解绑了一个 Telegram 群", "telegram.group_saved": "改了 Telegram 群设置", "telegram.group_undo": "撤销了 Telegram 群里的一次处理", "telegram.lottery_created": "发起了 Telegram 群抽奖", "telegram.lottery_redrawn": "Telegram 群抽奖补抽", "telegram.lottery_cancelled": "取消了 Telegram 群抽奖", "telegram.bind_link": "生成了 Telegram 绑定链接", "telegram.unbind": "解绑了一个 Telegram 账号", "telegram.ops_on": "允许一个 Telegram 账号管店", "telegram.ops_off": "关掉了一个 Telegram 账号的管店", "telegram.caps_saved": "改了 Telegram 管店的金额上限", "telegram.op_confirm_paid": "在 Telegram 里确认到账", "telegram.op_released": "在 Telegram 里放行发货", "telegram.op_breaker": "在 Telegram 里紧急停止", "breaker.lower_bad_totp": "恢复时验证码不对", "breaker.telegram_bad_passphrase": "Telegram 暗号不对", "breaker.server_command": "在服务器上改了紧急停止", "breaker.owner_override": "店主直接改了紧急停止",
  "usdt.anomaly": "USDT 到账有异常", "usdt.breaker_reset": "USDT 自动暂停解除了", "usdt.deposit_matched": "USDT 到账对上了订单", "usdt.shadow_match": "USDT 到账疑似对上（只记录）",
  "usdt.cursor_jump": "USDT 查账跳过了一段", "usdt.deposit_vanished": "一笔 USDT 到账在链上找不到了", "usdt.hint": "顾客给了 USDT 付款提示", "usdt.ignored": "忽略了一笔 USDT 到账",
  "usdt.address_applied": "换了 USDT 收款地址", "usdt.rate_guard": "USDT 汇率超出范围，被拦下",
  "agent.status": "合作伙伴的状态变了", "agent.archived": "归档了合作伙伴", "agent.code_assigned": "给合作伙伴分了编号", "agent.link_toggled": "开关了合作伙伴的推广链接", "agent.link_clicked": "有人点了合作伙伴的推广链接",
  "agent.key_reset": "重置了合作伙伴的登录钥匙", "agent.demo_order_seeded": "给合作伙伴放了一张演示订单", "agent.settlement_generated": "生成了合作结算单", "agent.settlement_carried_forward": "合作结算顺延到下期",
  "agent.commission_accrued": "合作分成记了一笔", "agent.parent_override_accrued": "上级合作分成记了一笔", "agent.sourced_commission_accrued": "选品分成记了一笔", "agent.commission_voided": "合作分成作废了",
  "agent_application.submitted": "有人申请当合作伙伴", "agent_application.identity_conflict": "合作申请的身份对不上", "agent_price.cleared": "清掉了合作价", "agent_product.bound": "合作伙伴绑了商品",
  "agent_perm.rule_reset": "合作权限恢复默认", "agent_deposit.recorded": "记了一笔合作保证金", "agent_deposit.compensated": "用合作保证金赔付", "agent_deposit.refunded": "退了合作保证金",
  "agent_portal.login_success": "合作伙伴登录了", "agent_portal.login_failed": "合作伙伴登录没成功", "agent_portal.rate_limited": "合作伙伴登录太频繁，被拦下", "agent_tier.doc_viewed": "合作伙伴看了分级说明",
  "agent_request.decided": "处理了合作伙伴的申请", "agent_resend.reviewed": "处理了合作伙伴的重发请求", "agent_domain.migration_started": "合作伙伴域名开始迁移",
  "wholesaler.recharged": "批发商充了值", "wholesaler.recharged_tx": "批发商充值到账", "wholesaler.recharged_usdt_engine": "批发商 USDT 充值到账", "wholesaler.recharge_verify": "核对了批发商充值",
  "wholesaler.bound_shop": "批发商账户接到了一家店", "upstream.connected": "接了上游店铺", "upstream.imported": "从上游一键上架了商品", "upstream.recharge_opened": "向上游开了一笔充值", "upstream.recharge_submitted": "向上游提交了充值", "upstream.disconnected": "断开了上游店铺",
  "wholesaler.key_regenerated": "重置了批发商钥匙", "wholesaler.unpriced_mode": "改了批发商没定价商品的处理", "wholesaler.price_pending": "批发价等确认", "wholesaler.order": "批发商下了单", "wholesaler_price.copied": "复制了批发价",
  "sourced_product.bind": "选品池商品上架", "sourced_product.unbind": "选品池商品下架", "content.activity_submitted": "合作伙伴提交了活动", "content.activity_published": "活动发布了", "content.activity_offlined": "活动下线了",
  "content.doc_retranslate": "重新翻译了文章", "ai_support.handoff": "AI 客服转给你处理", "ai_support.platform_key_set": "平台给这家店配好了 AI 客服", "ai_support.platform_key_removed": "平台收回了 AI 客服（套餐和加购里都没有了）",
  "referral.attributed": "订单记到推广员名下", "referral.excluded": "订单不算推广奖励", "referral.accrued": "推广奖励记了一笔", "referral.signed_up": "有人当了推广员",
  "referral.adjusted": "调整了推广奖励", "referral.forfeited": "推广奖励作废了", "payout.built": "生成了打款清单", "payout.list_built": "生成了打款清单", "payout.withdrawn": "撤回了打款",
  "plan.state_missing": "店铺还没收到授权状态，暂时按基础版", "plan.state_pasted": "手动贴了套餐授权", "settings.cf_saas_tested": "试了一次 Cloudflare 自定义域名", "legal.partner_accepted": "合作伙伴同意了协议",
  "auth.owner_totp_reset": "重置了店主的验证器", "auth.owner_key_replaced_after_setup": "店主设好密码和验证器，开店邮件里的总钥匙换成了新的", "auth.totp_reset_by_admin": "后台重置了验证器", "auth.logout_all_by_admin": "后台让所有设备退出登录",
};

const SUBJECT: Record<string, string> = {
  order: "订单", payment: "付款", refund: "退款", coupon: "优惠券", brand: "商品", spec: "规格", category: "分类", product: "商品",
  voucher_code: "卡密", voucher_codes: "卡密", voucher_pool: "卡密库存", restock_tasks: "自动补货", restock_provider: "补货来源",
  pay_card: "收款方式", payment_method: "收款方式", payment_option: "商品的收款方式", fulfillment: "发货", fulfillment_method: "发货方式", flow: "发货流程",
  instance: "外部服务", email: "邮件", email_template: "邮件模板", email_instance: "发信设置", email_log: "邮件记录", email_scenario: "发邮件的情况",
  term: "网站文字", setting: "设置", settings: "设置", legal: "法律文书", contact_method: "客服联系方式", banner: "横幅", blacklist: "黑名单",
  breaker: "紧急停止", key: "钥匙", auth: "登录", admin: "后台", shop: "店铺", platform: "平台", plan: "套餐", hosted: "开店", hold: "扣单",
  agent: "合作伙伴", agent_application: "合作申请", agent_child: "下级合作伙伴", agent_perm: "合作权限", agent_domain: "合作伙伴域名", agent_price: "合作价",
  settlement: "结算", payout: "打款", payables: "应付", wholesaler: "批发商", wholesaler_price: "批发价", referral: "推广员",
  usdt: "USDT", usdt_tiers: "USDT 汇率", content: "图文内容", translate: "翻译", ai_support: "AI 客服", ai_faq: "AI 客服问答", ai_operator: "AI 助手",
  risk: "风控", cart: "购物车", cancel: "取消", delayed_change: "延时生效的修改", job: "自动任务", watchdog: "自动检查", sourced_product: "选品池商品",
};

// 动作的词：先看「被拦下 / 没成功」（要紧），再看别的；代码里任何一段是这个词就算（delete_blocked_usage → 被拦下）
const VERB: [string[], string][] = [
  [["rejected", "reject", "denied", "blocked", "refused"], "被拦下"], [["failed", "error"], "没成功"],
  [["created", "create", "added", "add", "opened"], "新建"], [["updated", "update", "saved", "edited", "changed", "set"], "修改"],
  [["deleted", "delete", "removed"], "删除"], [["restored", "restore"], "恢复"], [["refunded", "refund"], "退款"],
  [["confirmed", "confirm"], "确认"], [["cancelled", "cancel"], "取消"], [["released", "release"], "放行"], [["approved", "approve"], "通过"],
  [["paid"], "付款"], [["delivered"], "发货"], [["imported"], "导入"], [["reordered"], "调顺序"], [["uploaded"], "上传"],
  [["viewed", "revealed"], "查看"], [["login"], "登录"], [["scan", "run", "processed", "triggered"], "自动检查"],
];

export const OPERATOR_WORD: Record<string, string> = {
  owner: "店主", admin: "后台账号", ai: "AI 助手", system: "系统", jobs: "自动任务", customer: "顾客", agent: "合作伙伴", wholesaler: "批发商", platform: "平台", telegram: "Telegram",
};

/** one Chinese line for an audit action; bad = something was refused or failed */
export function auditLine(action: string): { text: string; bad: boolean; known: boolean } {
  const bad = /denied|failed|rejected|blocked|refused|mismatch|bad_|attempt|anomaly|error|replay/.test(action);
  const exact = EXACT[action];
  if (exact) return { text: exact, bad, known: true };
  const dot = action.indexOf(".");
  const subject = SUBJECT[dot > 0 ? action.slice(0, dot) : action];
  const rest = dot > 0 ? action.slice(dot + 1) : "";
  const words = rest.split(/[._]/);
  const verb = VERB.find(([ws]) => ws.some((w) => words.includes(w)))?.[1];
  if (subject && verb) return { text: `${subject}：${verb}`, bad, known: true };
  if (subject) return { text: `${subject}有变动`, bad, known: false };
  return { text: action, bad, known: false };
}

const ENTITY_WORD: Record<string, string> = {
  spec: "规格", brand: "商品", category: "分类", coupon: "优惠券", terms: "网站文字", email_template: "邮件模板", email_instance: "发信设置",
  instance: "外部服务", payment_method: "收款方式", fulfillment_method: "发货方式", setting: "设置", usdt_tiers: "USDT 汇率", product_usdt_tiers: "商品的 USDT 汇率",
  card_platform: "开卡平台",
};
/** what a saved version is of, in the owner's words: 「商品 · ChatGPT Plus」（有名字用名字，没有用编号） */
export function snapshotLabel(entityType: string, entityKey: string, json = ""): string {
  const what = ENTITY_WORD[entityType] ?? entityType;
  let name = "";
  try {
    const o = JSON.parse(json) as Record<string, unknown> & { spec?: { name?: unknown } };
    const v = o.name ?? o.spec?.name ?? o.subject ?? o.label ?? o.key;
    if (typeof v === "string") name = v;
  } catch { /* not JSON: use the key */ }
  const key = name || entityKey.replace(/^[a-z_]+:/, "");
  return key ? `${what} · ${key.length > 40 ? `${key.slice(0, 40)}…` : key}` : what;
}
