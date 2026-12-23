# 云兜品牌分支与升级说明

本仓库是官方 [`sanqian30006688/qzhan`](https://github.com/sanqian30006688/qzhan) 的 fork：`cxk1692/qzhan`。云兜 AI 订阅站的定制不再直接改运行中的容器，而是落在 Git 分支里。

## 分支

| 分支 | 基线 | 用途 |
|---|---|---|
| `yundou/brand` | `v1.2.0` | 旧线上版本对应的源码与品牌补丁 |
| `yundou/v1.4.1` | `v1.4.1` | 合并了同一套品牌补丁的升级分支 |
| `yundou/standalone` | `yundou/v1.4.1` | **当前线上**：独立品牌分支，前台/后台可见的「Q站」品牌改为「云兜」，保留页脚署名与开源许可说明 |

### yundou/standalone：去 Q站 品牌化

- 前台、后台、邮件与提示文案里把作为服务品牌的「Q站」改为「云兜」（约 30 个文件，仅改展示文案，不改功能、数据库 key 与接口名）。
- **保留不改**（GPL-3.0 附加条款要求的署名与法律声明）：店铺页脚「由 Q站 搭建」及项目链接（`web/src/BuiltWith.tsx`、`server/src/core/plan.ts` mailPromo）、后台侧栏与「关于」页的署名/许可说明（`AdminShell.tsx`、`PlanBar.tsx`）、法律模板中「本站用开源软件 Q站 搭建」的说明（`server/src/legal_templates.ts`）。
- 运营数据：`settings.tech_provider_name` 改为 `云兜 AI 订阅站`（不再显示「技术服务：Q站」）。

## 品牌补丁（共 4 个文件）

- `web/index.html`：站点标题「云兜 AI 订阅站」、云朵 favicon。
- `web/src/main.tsx` + `web/src/yundou-theme.css`：奶油薄荷橙主题（`yundou-theme.css` 在 `theme.css` 之后引入）。
- `server/src/actions.ts`：首页「精选推荐」返回 `logoUrl`，让推荐卡也显示品牌 Logo。

其他品牌运行数据（Logo 图片、商品、品牌 logo_url、站点设置）都在 Docker 卷 `/data` 和数据库里，升级镜像不会丢。

## 构建自定义镜像

```bash
docker build \
  -t qzhan:yundou-v1.4.1 \
  --build-arg QZHAN_VERSION=v1.4.1-yundou.1 \
  -f /mnt/e/Workbenches/ai-daichong/qzhan/Dockerfile \
  /mnt/e/Workbenches/ai-daichong/qzhan
```

## 合并上游更新

```bash
git fetch upstream --tags
git checkout -b yundou/vX.Y.Z vX.Y.Z
git cherry-pick yundou/brand
# 如有冲突，解决后 git cherry-pick --continue
```

也可以把 `yundou/brand` 重建到新基线（保留一个提交）：

```bash
git checkout -B yundou/brand vX.Y.Z
git cherry-pick <品牌补丁提交>
```

## 升级线上（确认后执行）

1. 先备份：`sudo qzhan backup`；记录当前 `/opt/qzhan/.env` 的 `QZHAN_IMAGE`。
2. 把 `/opt/qzhan/.env` 的 `QZHAN_IMAGE` 改成新镜像，例如 `qzhan:yundou-v1.4.1`。
3. `cd /opt/qzhan && docker compose up -d`。
4. 验证 `/healthz`、首页主题、推荐 Logo、商品与订单。
5. 升级失败：把 `QZHAN_IMAGE` 改回旧值，`docker compose up -d` 即回滚；数据库备份在 `/opt/qzhan/backups/`。

## 服务器现状

- 运行目录：WSL2 Ubuntu `/opt/qzhan`（非 Git 仓库，只放 compose、`.env`、`bin/`、`backups/`、`releases/`）。
- 数据卷：`qzhan_data`（容器内 `/data/app.db`、上传 Logo 等）。
- 不要直接在容器里改 `/opt/qzhan/releases/...` 文件；容器重建后改动会消失。
## 独立分支镜像

```bash
docker build \
  -t qzhan:yundou-v1.4.1-standalone \
  --build-arg QZHAN_VERSION=v1.4.1-yundou.2 \
  -f /mnt/e/Workbenches/ai-daichong/qzhan/Dockerfile \
  /mnt/e/Workbenches/ai-daichong/qzhan
```
