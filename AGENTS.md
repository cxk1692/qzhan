# AGENTS.md — qzhan / 云兜 AI 订阅站

> 来源：@开发（bot-3）迁移交接（2026-12-25）。原始备份：`H:\AI记忆库\归档\bot-3_开发交接备份_20261224\`。通用红线见 `H:\AI记忆库\MEMORY_INDEX.md` 全局铁律。

## 项目事实

- 业务名：云兜 AI 订阅站（qzhan 单店版）。仓库为 `cxk1692/qzhan`（fork 自 `sanqian30006688/qzhan`）。
- 2026-12-24 老板确认切换至 `qzhan:yundou-v1.4.1`，并接入 loran 货源按单代采。
- 2026-12-20 上线形态：本机 WSL2 Docker + Cloudflare 隧道；Windows 计划任务 `QzhanCloudflaredTunnel` / `QzhanWslKeepAlive`；项目文档在 `E:\Workbenches\ai-daichong\`（README + 01 业务落地方案 + 02 部署上线清单）。账号侧曾交接 `运营`（msg_7a8e7245ef42：雪糕账号转 AI 代充方向 + 信任建设 + 专属虚拟 IP）。
- 2026-12-24 起云兜站点、雪糕素材与制作进度由 `@云兜`（bot-5）承接；云兜工作区统一放 E 盘，不占用 C 盘。
- 主域已迁至 `kuailab.top`（2026-12-24，健康检查 `https://kuailab.top/healthz`）；旧域 `shop.ku-ai.ggff.net` 闲置。以 `E:\Workbenches\ai-daichong\README.md` 为准。

## 本地工作树

- 主工作树 `E:\Workbenches\ai-daichong\qzhan`：当前分支 `yundou/standalone`，另有 `yundou/v1.4.1`、`yundou/brand` 等本地分支，远端 `origin`（cxk1692/qzhan）+ `upstream`（sanqian30006688/qzhan）。
- worktree `E:\Workbenches\orca-workspaces\qzhan\yundou-v141`：分支 `yundou/work-v141`，归 `@云兜` 的 Orca 工作区。
- `E:\Workbenches\qzhan-isolated-731705`：无远端测试副本，分支 `test/isolated-delivery`；支付链路保持停测。

## 边界

- 支付链路保持停测；发布基线（standalone 或 yundou/v1.4.1）未定，未推送、未部署。
- 未经授权不发布、不推送、不部署、不操作资金；不把未验证的供货、收款或交付写成已开通。

## 工程红线

- 先方案后落盘：改动代码、配置或数据库前，先给清修改清单再动手；每完成一个模块立即本地 Commit。
- 公开仓库脱敏铁律：推送前逐个 tracked 文件精读复查，严禁只靠关键词扫描；绝不泄露本地路径、真实账号或密钥。