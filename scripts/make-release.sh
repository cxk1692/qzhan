#!/usr/bin/env bash
# 做一版发布文件（release.yml 在打 v* 标签时调用；本机也能跑，只是不上传）：
#   bash scripts/make-release.sh v0.1.0 ghcr.io/owner/qzhan@sha256:… owner/qzhan
# 产出 dist/：
#   qzhan.tar.gz          安装包（compose、Caddyfile、qzhan 命令、VERSION；镜像按 sha256 固定）
#   qzhan.tar.gz.sha256
#   site/install.sh       填好版本号、sha256、下载地址的安装脚本（放在 GitHub 发布页）
#   site/latest.txt       qzhan update 读的最新版本
#   site/v/<版本>.txt     qzhan update <版本> 读的
set -euo pipefail
VERSION="${1:?版本号，例如 v0.1.0}"
IMAGE="${2:?镜像，带 @sha256:}"
REPO="${3:?GitHub 仓库，例如 owner/qzhan}"
[[ "$VERSION" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "版本号要像 v0.1.0" >&2; exit 1; }
[[ "$IMAGE" == *@sha256:* ]] || { echo "镜像要带 @sha256:" >&2; exit 1; }
cd "$(dirname "$0")/.."
URL="https://github.com/$REPO/releases/download/$VERSION/qzhan.tar.gz"

rm -rf dist && mkdir -p dist/pkg/bin dist/site/v
cp compose.yaml compose.panel.yaml Caddyfile .env.example LICENSE dist/pkg/
sed -e "s|__QZHAN_REPO__|$REPO|" bin/qzhan > dist/pkg/bin/qzhan && chmod 755 dist/pkg/bin/qzhan
grep -q "__QZHAN_REPO__" dist/pkg/bin/qzhan && { echo "bin/qzhan 里还有没填的仓库名" >&2; exit 1; }
printf 'QZHAN_VERSION=%s\nQZHAN_IMAGE=%s\n' "$VERSION" "$IMAGE" > dist/pkg/VERSION
# 同样的输入打出同样的包：文件顺序、属主、时间都固定
EPOCH="${SOURCE_DATE_EPOCH:-$(git log -1 --format=%ct 2>/dev/null || echo 0)}"
tar --sort=name --owner=0 --group=0 --numeric-owner --mtime="@$EPOCH" -C dist/pkg -cf - . | gzip -n -9 > dist/qzhan.tar.gz
SHA="$(sha256sum dist/qzhan.tar.gz | cut -d' ' -f1)"
printf '%s  qzhan.tar.gz\n' "$SHA" > dist/qzhan.tar.gz.sha256

sed -e "s|__QZHAN_VERSION__|$VERSION|" -e "s|__QZHAN_SHA256__|$SHA|" -e "s|__QZHAN_URL__|$URL|" install.sh > dist/site/install.sh
if grep -q '"__QZHAN_' dist/site/install.sh; then echo "install.sh 里还有没填的" >&2; exit 1; fi
printf 'version=%s\nsha256=%s\nurl=%s\n' "$VERSION" "$SHA" "$URL" > dist/site/latest.txt
cp dist/site/latest.txt "dist/site/v/$VERSION.txt"
echo "dist/qzhan.tar.gz  sha256 $SHA"
