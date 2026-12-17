# 分发器构建验收清单（构建器交付后逐项核）

依据：`DISPATCHER.md` + Orbitcard 两份 API 文档原文（`~/workspace/user/files/Orbitcard-Open-API-V1.md`、`~/workspace/user/files/orbitcard-subscription-api-v1.md`）。构建器只构建、不部署生产；以下全过才谈上线评审。

## 一、上游文档硬规则（最容易被构建器做错）

- [ ] **成功判定**：GPT 步成功只认 `subscription_succeeded=true` / 上游 `status=succeeded`。接口 `code=0`、本地 `status`、网页 `payment` 金额都不算成功证据；本地 `failed` 可能只是超时，未知状态保留原值不猜。
- [ ] **自动续费字段**：`subscriptionCancelled` 三态（true/false/null）分开存，null 不当 false 展示给用户。
- [ ] **人机验证链接**：`captcha.url` 只从 `getSubscription` 详情取（创建/列表只有 `stage` 快照且可能滞后）；链接**不得写入日志、数据库、浏览器存储或缓存**，只能当次展示、`window.open(..., 'noopener,noreferrer')` 打开并保留 `#` 后票据；新 `captcha.id` 到达立即替换旧入口；验证中只串行查原单，**绝不重新下单**。
- [ ] **轮询节奏**：查单间隔 ≥5 秒；同单有约 20 秒租约，遇 `relay_query_busy` / `Retry-After` / `request_error.retry_after_seconds` 退避，不并发猛查。
- [ ] **支付地区**：每个 `plan_type` 单独调 `getSubscriptionPaymentRegions`，不写死、不跨套餐复用；地区参与幂等校验，订单重试必须保持原地区；地区被停用时上游直接拒绝、**不自动换地区**——模板里 pin 地区前要先看过实时返回。
- [ ] **并发上限**：处理中订阅订单上限 5 单（当前 VIP1），分发器必须排队，不能无限并发提交。
- [ ] **服务费口径**：`success_debit_v1`——只有上游明确 succeeded 才从可用余额扣 0.15 USDT/单；服务费扣款失败不改变订阅成功结果，对账时不要把这类单标失败。
- [ ] **套餐目录动态读取**：遍历目录接口返回的 `plans`，不把套餐列表写死在代码里。
- [ ] **写操作幂等**：`createCard` / `rechargeCard` / `refundCard` 重试必须保持 product_code、金额、数量、顺序与原 `Idempotency-Key` 不变；`refundCard` 返回 processing/pending_confirm 时复用原键查单，不新建请求。
- [ ] **敏感卡资料**：完整卡号/CVV 只在单卡 + `reveal_sensitive` + `cards:sensitive` 时实时取、内存传递给下一步，不落库、不进日志、响应禁缓存。
- [ ] **IP 白名单**：401 包含 IP 白名单失败；生产健康检查必须从 EC2 固定出口跑，本机 VPN 出口联调通过不等于生产可用。

## 二、DISPATCHER.md 设计落实核对

- [ ] 能力模型：provider 只声明自己会的能力；GPT-only 平台接入前已确认收「自家卡 ID」还是「任意卡号/CVV」——决定能否跨家接力。
- [ ] 一单 = 步骤链：每步独立 provider / 状态 / 幂等键 / 改派；已完成步不动，只重试出问题的步。
- [ ] 无静默切换：任何步失败先标「失败待人工」，确认上游已拒绝才换 provider 重提，防双扣。
- [ ] 三个入口共用一条流水线：购买（已支付才建任务）、服务类兑换（码先锁定、成功才标已用、失败不释放）、后台手动录单。
- [ ] 兑换任务计入现有 IP/设备未完成单上限。
- [ ] provider 开关默认 OFF；关开关只停新步骤，在飞步骤在原 provider 跑完或逐笔改派。
- [ ] Provider 管理页健康检查只读（余额/库存/套餐/最近联调时间），不自动提交任何写操作。

## 三、上线前实测（各跑一单小流量）

- [ ] 纯 GPT 单一步（Orbitcard 池卡 + Plus）跑通，记录实际 `payment.amount` 与模板预估的差。
- [ ] 纯开卡单一步跑通，记录 `fee_amount` / `total_debit_amount`。
- [ ] 接力链（开卡家 + GPT 家）留到上面两步都稳了再开。
