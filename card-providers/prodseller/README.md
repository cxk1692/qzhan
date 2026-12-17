# ProdSeller（数字商品批发）

独立模块：自动补货的采购方之一。密钥只走环境变量 `PRODSELLER_API_KEY`，
不进代码、不进聊天。余额扣款制，正式用之前先在 ProdSeller 后台充值 USDT。

- 客户端：`prodseller.ts`（`listProducts` / `getProduct` / `getBalance` / `createOrder`）
- 注册：`server/src/plugins/adapters/prodseller.ts`（类型 `prodseller`）。密钥可在后台 API 实例里填，没填时用环境变量 PRODSELLER_API_KEY
- 下单前强制检查 `requiresEmailActivation`，为 true 拒绝自动采购
- 幂等：`createOrder` 必须带 `Idempotency-Key`（补货任务用 `restock-<taskId>`）

换采购方：写新模块实现四个函数 → registry 加一行 → 池子配置改 `restockProvider`。
