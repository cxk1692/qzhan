#!/usr/bin/env bash
# Q站 卡网 安装脚本。先下载、再运行（不要 curl | bash）；想看看它做什么，下载完先 less install.sh：
#   curl -fsSLO https://github.com/sanqian30006688/qzhan/releases/latest/download/install.sh && sudo bash install.sh
# 它会：装 Docker（没装的话，先问你）→ 问你的域名、邮箱、店名、要不要让比价网站收录 → 下载这一版的安装包并核对 sha256 →
#       装到 /opt/qzhan → 启动网站、定时任务和 Caddy（自动申请 HTTPS 证书）→ 告诉你后台地址和店主密钥。
# 不问问题直接装：sudo bash install.sh --domain shop.example.com --email you@example.com --name 我的小店 --yes
#   （--yes 时会让货名单收录；不要的话加 --no-hmd）
set -Eeuo pipefail

# 发布时由 scripts/make-release.sh 填好（这三行没填的 install.sh 不能用）
QZHAN_VERSION="__QZHAN_VERSION__"
QZHAN_SHA256="__QZHAN_SHA256__"
QZHAN_URL="__QZHAN_URL__"

QZHAN_HOME="${QZHAN_HOME:-/opt/qzhan}"
DOMAIN="" EMAIL="" NAME="" YES="" PACKAGE="" PANEL="" HMD="" OLD_DATA=""

say() { printf '\033[1m%s\033[0m\n' "$*"; }
warn() { printf '\033[33m%s\033[0m\n' "$*"; }
die() { printf '\033[31m%s\033[0m\n' "$*" >&2; exit 1; }
ask() { # ask 变量名 问题 [默认值]
  local v="" def="${3:-}"
  if [ -n "$YES" ]; then v="$def"; else read -r -p "$2${def:+（直接回车 = $def）}：" v </dev/tty || true; v="${v:-$def}"; fi
  printf -v "$1" '%s' "$v"
}
# 意料之外的错误也要说一声，从不一声不响地停在半路
trap 'warn "安装没做完就停了（install.sh 第 $LINENO 行）。再运行一次同一条命令会接着装；还是停在这里，就把上面的字发到 https://github.com/sanqian30006688/qzhan/issues" >&2' ERR
yes_no() { [ -n "$YES" ] && return 0; local a=""; read -r -p "$1 [Y/n] " a </dev/tty || true; [[ ! "$a" =~ ^[Nn] ]]; }

while [ $# -gt 0 ]; do
  case "$1" in
    --domain) DOMAIN="${2:-}"; shift 2 ;;
    --email) EMAIL="${2:-}"; shift 2 ;;
    --name) NAME="${2:-}"; shift 2 ;;
    --yes|-y) YES=1; shift ;;
    --hmd) HMD=1; shift ;;       # 让免费比价网站货名单（hmd.ngo）收录
    --no-hmd) HMD=0; shift ;;    # 不要收录
    --panel) PANEL=1; shift ;; # 宝塔 / 1Panel：不开 Caddy，用面板的反向代理
    --package) PACKAGE="${2:-}"; shift 2 ;; # 已经下载好的安装包（还是要核对 sha256）
    --sha256) QZHAN_SHA256="${2:-}"; shift 2 ;;
    *) die "不认识的参数：$1" ;;
  esac
done

# ---- 1. 这台机器能不能装 ----
[ "$(id -u)" = 0 ] || die "请用 root 运行：sudo bash install.sh"
[ "$(uname -s)" = Linux ] || die "只支持 Linux 服务器"
case "$(uname -m)" in x86_64|amd64|aarch64|arm64) ;; *) die "不支持这种 CPU：$(uname -m)（只支持 x86_64 和 ARM64）" ;; esac
[[ "$QZHAN_SHA256" =~ ^[0-9a-f]{64}$ ]] || die "这份 install.sh 不是发布版（没有填 sha256）。请从 https://github.com/sanqian30006688/qzhan/releases/latest/download/install.sh 下载。"
if [ -z "$PACKAGE" ]; then
  [[ "$QZHAN_VERSION" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "这份 install.sh 不是发布版（没有填版本号）。"
  [[ "$QZHAN_URL" =~ ^https://github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/releases/download/ ]] || die "这份 install.sh 的下载地址不对。"
fi
if [ -f "$QZHAN_HOME/.env" ]; then
  # 上次停在半路（设置写好了，网站从没启动过，所以还没有数据）：接着装。Docker 没开、看不到有没有数据，就什么都不动
  if docker info >/dev/null 2>&1 && ! docker volume inspect qzhan_data >/dev/null 2>&1; then
    warn "上次没装完就停了，现在接着装。"
  else
    die "这台服务器已经装过 Q站（$QZHAN_HOME）。网站没开着就运行：sudo qzhan start；升级请运行：sudo qzhan update"
  fi
fi
for c in curl tar sha256sum; do command -v "$c" >/dev/null || die "缺少命令 $c，请先装上"; done
mem_kb="$(sed -n 's/^MemTotal: *\([0-9]*\).*/\1/p' /proc/meminfo 2>/dev/null || echo 0)"
[ "${mem_kb:-0}" -ge 900000 ] || warn "这台服务器内存不到 1 GB，可能跑不动（建议 1 GB 以上）"

# ---- 2. Docker ----
install_docker() {
  local NAME VERSION # os-release 里也有这两个名字：不挡住的话，店名会变成「Ubuntu」
  . /etc/os-release
  case "${ID:-}:${ID_LIKE:-}" in
    ubuntu:*|debian:*|*:*debian*)
      local base="debian"; [ "${ID}" = ubuntu ] && base="ubuntu"
      apt-get update -qq
      apt-get install -y -qq ca-certificates curl >/dev/null
      install -m 0755 -d /etc/apt/keyrings
      curl -fsSL "https://download.docker.com/linux/$base/gpg" -o /etc/apt/keyrings/docker.asc
      chmod a+r /etc/apt/keyrings/docker.asc
      echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/$base ${VERSION_CODENAME} stable" > /etc/apt/sources.list.d/docker.list
      apt-get update -qq
      apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin >/dev/null ;;
    centos:*|rhel:*|rocky:*|almalinux:*|*:*rhel*|*:*fedora*)
      command -v dnf >/dev/null || die "请先自己装 Docker：https://docs.docker.com/engine/install/"
      dnf -y -q install dnf-plugins-core
      dnf config-manager --add-repo https://download.docker.com/linux/centos/docker-ce.repo 2>/dev/null \
        || dnf config-manager addrepo --from-repofile=https://download.docker.com/linux/centos/docker-ce.repo
      dnf -y -q install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin ;;
    *) die "不认识这个系统（${PRETTY_NAME:-?}）。请先自己装 Docker：https://docs.docker.com/engine/install/" ;;
  esac
  systemctl enable --now docker
}
if ! docker compose version >/dev/null 2>&1; then
  if command -v docker >/dev/null; then
    die "装了 Docker 但没有 docker compose。请装上 docker-compose-plugin 再运行。"
  fi
  yes_no "这台服务器还没有 Docker，现在用 Docker 官方的软件源装上吗？" || die "没装 Docker，停在这里。"
  say "正在装 Docker（几分钟）…"
  install_docker
  docker compose version >/dev/null 2>&1 || die "Docker 没装好，请看上面的错误"
fi

if docker volume inspect qzhan_data >/dev/null 2>&1; then
  warn "这台服务器上有以前装过的 Q站 留下的数据（Docker 卷 qzhan_data）：会接着用它，店里的东西都还在。"
  warn "想从头开一家新店，先停下来备份或删掉这个卷（docker volume rm qzhan_data，删了就找不回来）。"
  yes_no "接着用以前的数据吗？" || die "停在这里，什么都没改。"
  OLD_DATA=1
fi

# ---- 3. 问四个问题 ----
while :; do
  ask DOMAIN "店的域名（例如 shop.example.com，要先在域名商那里解析到这台服务器）" "$DOMAIN"
  DOMAIN="$(printf '%s' "$DOMAIN" | tr 'A-Z' 'a-z' | sed -e 's#^https\{0,1\}://##' -e 's#/.*$##' -e 's#^www\.##')"
  [[ "$DOMAIN" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]] && break
  [ -n "$YES" ] && die "域名不对：$DOMAIN"
  warn "这不像一个域名，再输一次"
done
while :; do
  ask EMAIL "你的邮箱（申请 HTTPS 证书用，也是店里收提醒的邮箱）" "$EMAIL"
  [[ "$EMAIL" =~ ^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$ ]] && break
  [ -n "$YES" ] && die "邮箱不对：$EMAIL"
  warn "这不像一个邮箱，再输一次"
done
ask NAME "店名（以后在后台还能改）" "${NAME:-我的小店}"
NAME="$(printf '%s' "$NAME" | tr -d '\n\r"$`\\' | cut -c1-40)"
if [ -n "$OLD_DATA" ]; then HMD="" # 接着用以前的店：它自己的选择还在，不重新问
elif [ -z "$HMD" ]; then
  echo "货名单（https://hmd.ngo）是本项目作者做的免费比价网站，顾客在那里比价，点一下就到你店里买。"
  echo "选「要」：店里有东西卖以后，自动把店铺网址提交给它；公开的只有店名、商品名、价格和有没有货。后台「店铺资料」随时能关。"
  if yes_no "要让它收录你的店吗？"; then HMD=1; else HMD=0; fi
fi

resolved="$(getent ahostsv4 "$DOMAIN" 2>/dev/null | awk '{print $1}' | sort -u | tr '\n' ' ' || true)"
if [ -z "$resolved" ]; then
  warn "现在还查不到 $DOMAIN 解析到哪里。可以先装，解析好以后证书会自动申请。"
else
  say "$DOMAIN 现在解析到：$resolved（应该是这台服务器的公网地址；用 Cloudflare 橙色云朵代理时是 Cloudflare 的地址）"
fi

# ---- 4. 80 / 443 有没有被面板占着 ----
port_busy() { # 有程序在听这个端口吗（没有 ss 就直接连一下试试）
  if command -v ss >/dev/null; then [ -n "$(ss -ltnH "sport = :$1" 2>/dev/null)" ]; return; fi
  (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null
}
if [ -z "$PANEL" ] && { port_busy 80 || port_busy 443; }; then
  warn "80 或 443 端口已经有程序在用（常见的是宝塔、1Panel 的 Nginx）。"
  yes_no "改用「面板反向代理」方式装吗？（网站只开在本机 127.0.0.1:3420，你在面板里把域名反向代理过来）" || die "请先空出 80 和 443 端口再装。"
  PANEL=1
fi
if [ -n "$PANEL" ] && port_busy 3420; then die "3420 端口已经有程序在用，面板方式装不了"; fi

# ---- 5. 下载并核对安装包 ----
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
if [ -n "$PACKAGE" ]; then
  cp "$PACKAGE" "$tmp/qzhan.tar.gz"
else
  say "下载 Q站 $QZHAN_VERSION …"
  curl -fsSL --proto '=https' --tlsv1.2 -o "$tmp/qzhan.tar.gz" "$QZHAN_URL" || die "下载失败：$QZHAN_URL"
fi
printf '%s  %s\n' "$QZHAN_SHA256" "$tmp/qzhan.tar.gz" | sha256sum -c --status || die "安装包的 sha256 对不上，停止安装（文件可能被改过或没下完整）。"
mkdir -p "$tmp/pkg"
tar -xzf "$tmp/qzhan.tar.gz" -C "$tmp/pkg" --no-same-owner
VERSION="$(sed -n 's/^QZHAN_VERSION=//p' "$tmp/pkg/VERSION" | head -1)"
IMAGE="$(sed -n 's/^QZHAN_IMAGE=//p' "$tmp/pkg/VERSION" | head -1)"
[[ "$IMAGE" == *@sha256:* ]] || die "安装包里的镜像没有固定 sha256，停止安装"
[ -z "$PACKAGE" ] && [ "$VERSION" != "$QZHAN_VERSION" ] && die "安装包里的版本号（$VERSION）和说好的（$QZHAN_VERSION）不一样"

# ---- 6. 装到 /opt/qzhan ----
mkdir -p "$QZHAN_HOME/releases/$VERSION" "$QZHAN_HOME/backups"
chmod 700 "$QZHAN_HOME/backups"
cp -a "$tmp/pkg/." "$QZHAN_HOME/releases/$VERSION/"
cp -a "$tmp/pkg/." "$QZHAN_HOME/"
chmod 755 "$QZHAN_HOME/bin/qzhan"
ln -sf "$QZHAN_HOME/bin/qzhan" /usr/local/bin/qzhan
( umask 077
  {
    echo "# Q站 卡网的设置（install.sh 写的；改了以后运行 sudo qzhan start）"
    echo "QZHAN_DOMAIN=$DOMAIN"
    echo "QZHAN_EMAIL=$EMAIL"
    echo "QZHAN_NAME=\"$NAME\""
    echo "QZHAN_HMD=$HMD"
    echo "QZHAN_IMAGE=$IMAGE"
    if [ -n "$PANEL" ]; then echo "COMPOSE_FILE=compose.yaml:compose.panel.yaml"; fi
  } > "$QZHAN_HOME/.env" )

# ---- 7. 启动 ----
say "下载镜像、启动网站（第一次大约 1～3 分钟）…"
cd "$QZHAN_HOME"
docker compose pull --quiet || warn "有镜像这次没拉下来，再试一次…"
docker compose up -d # 还缺的镜像它会自己再拉一次；真拉不下来就停在这里
ok=""
for _ in $(seq 1 100); do
  if docker compose exec -T site bun /opt/qzhan/start.ts health >/dev/null 2>&1; then ok=1; break; fi
  sleep 3
done
[ -n "$ok" ] || die "网站没起来。运行 qzhan logs site 看看原因，或者到项目主页提问题。"
OWNER_KEY="$(docker compose exec -T site bun /opt/qzhan/start.ts owner-key 2>/dev/null || true)"

echo
say "装好了：Q站 $VERSION"
echo
echo "  店铺首页：https://$DOMAIN/"
echo "  店主后台：https://$DOMAIN/admin"
if [ -n "$OWNER_KEY" ]; then echo "  店主密钥：$OWNER_KEY"
else echo "  店主密钥：用以前的（这次没有新生成：店里已经有主人了）"; fi
echo
case "$HMD" in
  1) echo "  比价网站：开着。店里有东西卖以后，自动把网址提交给货名单（https://hmd.ngo）；不想要，在后台「店铺资料」关掉。"; echo ;;
  0) echo "  比价网站：没开。以后想让货名单收录，在后台「店铺资料」打开。"; echo ;;
esac
echo "接下来（店主手册里每一步都有图）："
echo "  1. 用上面的店主密钥登录后台，设好登录密码和两步验证（手机验证器）。"
echo "  2. 存好店主密钥以后，运行：sudo qzhan forget-owner-key（把服务器上的那份删掉）。"
echo "  3. 后台填 Cloudflare 人机验证（Turnstile）的两个钥匙：不填的话，顾客下不了单。"
echo "  4. 打开一种收款方式，上架第一件商品。"
echo "  5. 发信：后台 › 邮件，填你自己的发信账号（例如 Resend）。"
echo
echo "常用命令：qzhan status · qzhan backup · qzhan update · qzhan logs"
if [ -n "$PANEL" ]; then
  echo
  warn "你用的是面板方式：现在去面板里给 $DOMAIN 建一个网站，开 HTTPS，反向代理到 http://127.0.0.1:3420"
  warn "（反向代理里要有：proxy_set_header X-Real-IP \$remote_addr;）"
fi
