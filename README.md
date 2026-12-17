# Q站 单店版

在你自己的服务器上开一家自动发货的小店：卡密、激活码、兑换码，顾客付款后自动发货。
开源、免费，可以随便改（GPL-3.0，见文末）。

## 装一家店（推荐）

要准备：

- 一台 Linux 服务器：1 GB 内存以上，x86_64 或 ARM64 都行（Ubuntu、Debian、CentOS / Rocky 都可以）
- 一个域名，先在域名商那里解析到这台服务器

在服务器上运行（**先下载、再运行**，不要用 `curl … | bash`）：

```bash
curl -fsSLO https://github.com/sanqian30006688/qzhan/releases/latest/download/install.sh
less install.sh        # 想看看它做什么，可以先看
sudo bash install.sh
```

它会问你三件事：域名、邮箱、店名。然后自动装好 Docker（没装的话先问你）、下载这一版的安装包并核对 sha256、
启动网站和 HTTPS 证书，最后告诉你后台地址和店主密钥。大约 3～5 分钟。

装好以后：

1. 用店主密钥登录 `https://你的域名/admin`，设好登录密码和两步验证。
2. 存好店主密钥，然后运行 `sudo qzhan forget-owner-key`，把服务器上的那份删掉。
3. 后台填 Cloudflare 人机验证（Turnstile，免费）的两个钥匙。不填的话顾客下不了单，这是为了挡住机器人刷单。
4. 打开一种收款方式，上架第一件商品。后台首页有一步一步的开张路线图。

### 已经装了宝塔 / 1Panel

安装脚本发现 80、443 端口被面板占着时，会改用「面板反向代理」方式：网站只开在本机 `127.0.0.1:3420`，
你在面板里给域名建一个网站、开 HTTPS、反向代理到 `http://127.0.0.1:3420` 就行。

### 从源码自己打镜像

```bash
git clone <这个仓库> qzhan && cd qzhan
cp .env.example .env    # 改里面的域名和邮箱
docker compose up -d --build
docker compose exec site bun /opt/qzhan/start.ts owner-key
```

## 日常

| 想做的事 | 命令 |
| --- | --- |
| 看看是不是都在跑 | `qzhan status` |
| 备份整个店 | `sudo qzhan backup`（放在 `/opt/qzhan/backups`） |
| 升级到最新版 | `sudo qzhan update`（先自动备份；新版本起不来会自动退回） |
| 从备份恢复 | `sudo qzhan restore 备份文件` |
| 看日志 | `qzhan logs site` |

**备份文件里有店的加密钥匙**（卡密是加密存的，没有钥匙就打不开），请和密码一样保管，别发给别人。
钥匙只在第一次启动时生成一次，以后永远不变。

## 从独角数卡、异次元搬过来

从 Q站 托管店搬：看[店主手册](docs/owner-guide.md)里「从 Q站 托管店搬过来」。从独角数卡、异次元搬的工具还在做。也可以先不搬，两边一起开：Q站 能把独角数卡 Next 的店接成进货的地方（站点对接）。

## 有些东西不能卖

店里自带一份禁售词（接码、跑分这类），上架时会自动检查；在后台「更多功能 › 安全 › 风控」里可以自己加减。
请遵守你和你的顾客所在地方的法律。Q站 不提供、也不帮忙绕过任何第三方的地区限制或风控。

## 文档

[店主手册](docs/owner-guide.md)：开好店以后做什么、每个功能在后台哪里。后台左边的「店主手册」也打开它。

[代充和收款踩过的坑](docs/pitfalls.md)：同行真遇到过的坑，每个坑写清 Q站 已经怎么防、你还要注意什么。

## 许可证

GPL-3.0（[LICENSE](LICENSE)），加一条署名附加条款（[ADDITIONAL-TERMS.md](ADDITIONAL-TERMS.md)）：
把这个程序（或你改过的版本）转给别人时，要保留店铺页面上「由 Q站 搭建」的署名。

Copyright (C) 2026 STARRY AI AGENT LLC

安全问题请不要公开发 issue：在本仓库的 Security 页面点「Report a vulnerability」私下告诉我们（[SECURITY.md](SECURITY.md)）。
