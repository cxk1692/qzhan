#!/usr/bin/env bash
# 把 install.sh 照店主的样子真的跑一遍（CI 用；会占用 80、443 和 /opt/qzhan，只在用完就扔的机器上跑）：
#   sudo bash scripts/install-check.sh qzhan:ci
# 1. 从头装，四个问题在终端里答；2. 上次停在半路（设置写了、网站没启动过），再运行一次能接着装；3. 装好以后再运行会拒绝，店不受影响。
set -euo pipefail
cd "$(dirname "$0")/.."
SOURCE="${1:?镜像，例如 qzhan:ci}"
[ "$(id -u)" = 0 ] || { echo "请用 root 运行" >&2; exit 1; }
[ ! -e /opt/qzhan ] || { echo "/opt/qzhan 已经有东西，不在这台机器上试" >&2; exit 1; }
# .internal 不是公开域名：Caddy 用自己签的证书，不会去申请真的；店也不会把它报给货名单
DOMAIN=shop.qzhan-check.internal
dc() { docker compose --project-directory /opt/qzhan "$@"; }
fail() { echo "没通过：$*" >&2; cat /tmp/install-check.log >&2; exit 1; }

# 安装包里的镜像要按 sha256 固定，所以先推到本机的临时仓库
docker run -d --rm --name qzhan-check-registry -p 127.0.0.1:5000:5000 mirror.gcr.io/library/registry:2@sha256:a3d8aaa63ed8681a604f1dea0aa03f100d5895b6a58ace528858a7b332415373 >/dev/null
trap 'docker rm -f qzhan-check-registry >/dev/null 2>&1 || true' EXIT
docker tag "$SOURCE" localhost:5000/qzhan:check
for _ in $(seq 1 20); do curl -fsS --noproxy '*' http://127.0.0.1:5000/v2/ >/dev/null 2>&1 && break; sleep 1; done
docker push -q localhost:5000/qzhan:check >/dev/null
DIGEST="$(curl -fsSI --noproxy '*' -H 'Accept: application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json' http://127.0.0.1:5000/v2/qzhan/manifests/check | tr -d '\r' | sed -n 's/^[Dd]ocker-[Cc]ontent-[Dd]igest: //p')"
IMAGE="localhost:5000/qzhan@$DIGEST"
bash scripts/make-release.sh v0.0.1 "$IMAGE" owner/qzhan

install() { # 在一个真的终端里跑，问题照着答（收录那一问直接回车）
  printf 'https://Shop.Qzhan-Check.internal/\nowner@example.com\n试装的店\n\n' \
    | script -qec "bash dist/site/install.sh --package dist/qzhan.tar.gz" /dev/null > /tmp/install-check.log 2>&1
}
works() {
  grep -q "装好了：Q站 v0.0.1" /tmp/install-check.log || fail "$1：没有装完"
  grep -Eq "店主密钥：.{16,}" /tmp/install-check.log || fail "$1：没有给出店主密钥"
  local got=""
  for _ in $(seq 1 20); do
    got="$(curl -fsSk --noproxy '*' --resolve "$DOMAIN:443:127.0.0.1" "https://$DOMAIN/bigejia.json" 2>/dev/null || true)"
    [ -z "$got" ] || break
    sleep 1
  done
  [[ "$got" == *'"name":"试装的店"'* ]] || fail "$1：网站或者价目表打不开（$got）"
  [ -n "$(dc ps -q --status running jobs)" ] || fail "$1：定时任务没启动"
  echo "通过：$1"
}

install || fail "从头装：脚本出错"
works "从头装"

dc down -v >/dev/null 2>&1
install || fail "接着装：脚本出错"
grep -q "上次没装完就停了，现在接着装" /tmp/install-check.log || fail "接着装：没认出上次停在半路"
works "上次停在半路，接着装"

if install; then fail "已经装好的店上又装了一遍"; fi
grep -q "已经装过" /tmp/install-check.log || fail "已经装好：没说清楚"
[ -n "$(dc ps -q --status running site)" ] || fail "已经装好：再运行一次把店弄停了"
echo "通过：装好以后再运行会拒绝"
[ "$(qzhan version)" = v0.0.1 ] || fail "qzhan 命令不能用"

dc down -v >/dev/null 2>&1
rm -rf /opt/qzhan /usr/local/bin/qzhan dist
