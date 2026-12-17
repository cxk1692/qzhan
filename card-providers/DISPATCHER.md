# 履约分发器设计 — starry ai 订单 → 独立发卡/GPT 平台（能力流水线版）

目的：starry ai 订单付款确认后，后台可**按能力手动选 provider**完成
整单。有的 provider 全能（Orbitcard：开卡 + 充 GPT 都有），有的只能
开卡、有的只能充 GPT — 一整套订单可能要**两个 provider 接力**才能
完成。任一 provider 停用/跑路时，只切它负责的那一步。

## 能力模型（不按 provider 分，按能力分）

每个 provider 声明自己会哪些能力，会哪个才接哪个：

| 能力 | 说明 | Orbitcard | Stripe Issuing | GPT-only 平台（示例） | 开卡-only 平台（示例） |
| --- | --- | --- | --- | --- | --- |
| `card_issue` | 开卡（单/批量） | ✓ | ✓ | — | ✓ |
| `card_fund` | 卡充值/退款 | ✓ | ✓（调额近似） | — | ✓/— |
| `card_manage` | 冻结/删卡/详情/敏感读取 | ✓ | ✓ | — | ✓/— |
| `gpt_subscription` | 用卡 + Session 自动充 GPT | ✓（须用自家卡） | — | ✓（须外部卡或自家卡，待确认） | — |
| `transaction_query` | 交易/流水查询 | ✓ | ✓ | — | ✓/— |
| `digital_goods` | 卡券/兑换码类货源 | — | — | — | —（ProdSeller 属此类） |

关键差异要在接入时确认：GPT-only 平台接的是**自家卡 ID**还是
**任意卡的卡号/CVV/有效期**。前者必须和开卡是同一家；后者才能跨家接力。

## 流水线：一单 = 多步，每步一个 provider

订单履约不再是“选一个 provider”，而是一个**履约计划（步骤链）**，
每步独立选 provider、独立状态、独立改派：

```
步骤示例 —「开卡 + 充 GPT」整套单：
  step1 card_issue   → provider A 开卡 → 产出 card（provider + card_id）
  step2 card_fund    → 同卡所属 provider 充值到目标金额
  step3 gpt_subscription → provider B（若 B 收外部卡，用 step1 的卡资料；
                           若 B 只收自家卡，则 step1 必须和 step3 同一家）
  step4 deliver      → 本地交付（发卡资料/标已充值），不依赖外部 provider

步骤示例 — 纯 Session 充 GPT 单：
  step1 gpt_subscription → Orbitcard（用我们预开好的 Orbitcard 池卡）
                           或 开卡家 + GPT 家接力

步骤示例 — 纯开卡单：
  step1 card_issue → 任一 card_issue provider
  step2 deliver
```

- 每步字段：`step_type`（能力）、`provider`、`status`
  （pending/processing/succeeded/failed）、`provider_order_no`、
  `input_ref`（上一步产出，如 card_id，只存 ID/脱敏引用）、
  `idempotency_key`（每步固定）、`error`（脱敏）、时间线。
- 上一步产出才能喂下一步；完整卡号/CVV 只在步骤间内存传递，
  不落库明文、不进日志（需用时向开卡 provider 实时敏感读取）。
- **改派只改出问题的那一步**：卡已开成功、GPT 步失败 → 只换 GPT
  provider 重提 GPT 步，卡不重开。只有已确认上游拒绝才换，unknown 只查单。

## 后台怎么选（四级，后台可手动改）

1. **能力默认**：全局给每个能力设默认 provider（开卡默认 X、GPT 默认 Y）。
2. **规格计划模板**：每个商品规格存一个步骤链模板（如 ChatGPT 规格 =
   `[gpt_subscription: orbitcard]`；开卡+GPT 套装 =
   `[card_issue: A, card_fund: A, gpt_subscription: B]`）。
3. **单笔订单改派**：订单详情里每一步都能单独换 provider 再重试。
4. **provider 开关**：关掉某 provider，只停新步骤分发给它；在飞步骤
   继续在原 provider 跑完或由管理员逐笔改派。

没有模板或所选 provider 开关 OFF 时，步骤停在“待分发”，等管理员手动选。

## 统一入口：一整套逻辑，三个来源共用一条流水线

付款订单、商品兑换、后台手动录单最终都汇成同一个「履约任务」，
后面走同一条能力流水线，不为兑换单独再写一套：

| 来源 | 权益确认方式（确认后才建履约任务） | 说明 |
| --- | --- | --- |
| 前台购买 | USDT 自动核验 / 支付宝人工核销 / 后台标已支付 | 现有订单流 |
| **商品兑换** | 兑换码校验通过并锁定 | 见下节，新增与规格绑定的服务类兑换 |
| 后台手动录单 | 管理员创建即确认 | 现有手动录单，按类型校验最低金额 |

### 商品兑换（服务类，新增）

现有兑换是卡券池类（扣券发邮件）。新增**服务类兑换**：兑换配置里把
一个兑换商品绑定到某个规格（如「ChatGPT Pro Session 代充」规格），
用户在前台兑换时：

```
填兑换码 + 邮箱 → 校验码（未用/未锁/未过期，防并发锁定）
  → 收集该规格需要的资料（Session 代充就收 邮箱 + 完整 Session，
    与购买流程复用同一套采集组件）
  → 建履约任务（source=redemption，关联兑换码记录）
  → 按该规格的步骤链模板自动分发（卡台开卡/GPT 上游接力，同购买单）
  → 成功：兑换码标已用，任务标已充值，用户按邮箱+码可查结果
  → 已确认失败：任务转失败待人工，码保持锁定不释放，
    管理员改派重试或人工处理后决定作废/补发，防止一码多兑
```

规则：码在提交那一刻先**锁定**（同一码不能再建第二个任务），
**成功才标已用**；失败不自动释放、不自动换 provider 重提，
与购买单的防双扣规矩一致。兑换任务同样计入现有的
IP/设备未完成单上限（防滥用口径与购买单一致）。

## 分发流程（权益确认后）

```
履约任务已建（购买已支付 / 兑换码已锁定 / 手动录单）
  → 按规格模板生成步骤链（无模板则单步待人工选）
  → 逐步执行：每步按「单笔改派 > 模板 > 能力默认」定 provider
     → 成功：保存产出引用，进下一步
     → captcha（GPT 步）：推验证链接给管理员/用户，继续查原步，不重提
     → failed 已确认：该步标失败待人工，可换 provider 或转纯人工
     → unknown：保留幂等键只查单
  → 全部步骤成功：订单标 已充值/已交付
```

## 后台页面

- **Provider 管理**：每行一个 provider — 开关、能力标签、健康检查
  （余额/库存/套餐、最近联调时间）、备注。开关旁标注它影响哪些能力。
- **能力路由**：按能力设默认 provider 的页面，一眼看出开卡走谁、GPT 走谁。
- **规格模板**：给每个规格编步骤链（选每步能力+默认 provider+参数，
  如 plan_type、地区、product_code、首充金额）。
- **订单详情**：步骤链时间线图，每步可单独选 provider/重试/转人工；
  列表可按“待分发 / 卡住的步骤 / 失败待人工”筛选。

## Provider 适配接口（各自文件夹内实现，按能力提供，互不 import）

```
capabilities() -> [card_issue, card_fund, gpt_subscription, ...]
healthcheck() -> {balance, inventory/plans summary, ok_at}
card_issue(...) / card_fund(...) / gpt_subscribe(...)   # 按能力命名，必须幂等
query(step provider_order_no) -> {status, succeeded?, output_ref?, captcha?, error?}
```

分发器只按能力调接口，不含任何 provider 的签名/字段细节。

## 切换演练

1. 关掉出问题 provider 的开关 → 新步骤不再分给它（只影响它会的能力）。
2. 把能力默认/规格模板里那一步改到新 provider 或 manual。
3. 在飞订单：已完成步骤不动；卡住的步骤逐笔改派或转人工。
4. 在原 provider 吊销 Key、提走余额，完成切割。其他能力/ provider 不受影响。

## 上线顺序（一整套一起做，不分期留半成品）

1. 数据层：订单/兑换统一建履约任务 + 步骤链字段（购买与兑换共用）。
2. 后台：Provider 管理/能力路由/规格步骤链模板 + 兑换商品可绑规格（服务类）。
3. 前台：兑换流程补资料采集（邮箱+Session，复用购买的采集组件）。
4. 执行层：Orbitcard 只读健康检查 → 管理员手动单步分发验证
   （纯 GPT 单一步、纯开卡单一步各跑通）。
5. 最后开「开卡家 + GPT 家」接力链和按模板自动执行，购买与兑换同时生效。
