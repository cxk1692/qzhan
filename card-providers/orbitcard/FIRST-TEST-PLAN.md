# Orbitcard 首测决策包（充值 → 开第一张卡 → 跑一单 Plus）

现状（2026-10-09 只读联调，side chat 已报）：账户余额全 0、一张卡未开；订阅 VIP1、9 套餐全开、服务费 0.15 USDT/单（成功才扣）；处理中订阅并发上限 5。

## 第 0 步（先于充值）：轮换聊天里贴过的 Key

- 2026-10-09 14:25 UTC 在 Orbitcard side chat 里贴出的那对 Key+Secret 已进聊天记录，按已泄露处理；更早误填进登录邮箱框的那串 `oc_live_` 同样处理。
- 新 Key 在控制台创建：先只给只读 scope（account/products/cards/transactions/subscriptions:read），Secret 只存服务器环境变量（模板见同目录 `.env.example`），不再进聊天。
- 生产跑在 EC2 固定出口（API 的 401 包含 IP 白名单校验），本机 VPN 出口联调通过不代表生产可用。

## 第 1 步：给账户充值（金额你拍板）

- API 文档不含充值入口，充值方式/网络在 Orbitcard 控制台确认，文档未写明，不要按猜的网络转。
- 首测总敞口建议只覆盖一单测试：1 张卡首充（最低 $20）+ 开卡/充值手续费（金额以 `createCard` 返回的 `fee_amount`/`total_debit_amount` 为准，联调前未知）+ 0.15 USDT 服务费。先小额充、跑通再加。

## 第 2 步：开第一张测试卡 — 选 US 产品

| 产品 | 地区/卡组织 | 余量 | Plus 参考价 | Pro 20x 参考价 | 判断 |
| --- | --- | --- | --- | --- | --- |
| `P5378OX` | US Mastercard 虚拟 | 11,333 | $15.69 | $142.37 | **首测选它**：余量最大、Pro 档便宜 |
| `P5556XV` | US Mastercard 虚拟 | 9,502 | 约同上 | 约同上 | 备选 |
| `S2460OL` | UK Mastercard 虚拟 | 仅 110 | $15.99 | $200 | 余量告急且 Pro 贵约 29%，只在 US BIN 出问题时考虑 |

- 首充金额建议 $30 档：高于 $20 最低首充，覆盖 Plus 参考价 $15.69 + 最低留存 $0.1 + 未知手续费 headroom；实际扣款以返回为准，超预期就停。
- 开卡带固定幂等键；批量 2–20 张留到单卡跑通后。

## 第 3 步：跑一单 gpt-plus 订阅实测

- 下单前先调 `getSubscriptionPaymentRegions` 查 Plus 的实时地区（每个套餐单独查）；GO 的实测地区价差很大（埃及 $3.70 vs 印尼 $15.71），Plus 不要凭参考价 pin 地区，先用默认地区跑一单看实际 `payment.amount`。
- 轮询 ≥5 秒间隔；遇 `awaiting_captcha` 打开当次链接完成验证（链接不存库不进日志），继续查原单，不重提。
- 成功只认 `subscription_succeeded=true`；记录实际扣款额、`subscriptionCancelled`、服务费扣款，三项回填到规格模板再定默认 product_code / 首充额 / 地区。
- 失败或未知：停在人工，不换卡不换平台重试（防双扣）。

## 跑通后才定的模板默认值

product_code（暂定 `P5378OX`）、每规格首充金额、每套餐支付地区、池卡数量与并发排队参数——全部以首测实测数字为准，不照参考价写死。
