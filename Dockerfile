# Q站 单店版：一个镜像，网站和定时任务各开一个容器（compose.yaml）。
#   docker build -t qzhan:local .
# 数据都在 /data（compose 里是一个 Docker 卷）：数据库、上传的图片、加密钥匙。镜像里没有任何钥匙。
# 基础镜像按 sha256 固定（升级 Bun 时两行一起改，和服务器上的 Bun 同一个版本）
ARG BUN_IMAGE=oven/bun:1.4.4@sha256:1d22548f177f4ff38e0c15baa3c2c46c6c2060ba2d1bc573bb4720b407548f1d
ARG BUN_SLIM_IMAGE=oven/bun:1.4.4-slim@sha256:1846adf22496bd711036aae8be147e57bdebbaea2e5264e3e0b5af1db187d9a4

FROM ${BUN_IMAGE} AS build
WORKDIR /src
COPY package.json bun.lock ./
COPY server/package.json server/package.json
COPY web/package.json web/package.json
RUN bun install --frozen-lockfile
COPY server server
COPY web web
COPY card-providers card-providers
RUN cd server && bun run build.ts && cd ../web && bunx vite build

FROM ${BUN_SLIM_IMAGE}
ARG QZHAN_VERSION=dev
LABEL org.opencontainers.image.title="Q站 单店版" \
      org.opencontainers.image.licenses="GPL-3.0-only" \
      org.opencontainers.image.version="${QZHAN_VERSION}"
# releases/<版本> 这一层目录名就是网站 /healthz 里报的版本号
WORKDIR /opt/qzhan/releases/${QZHAN_VERSION}
COPY --from=build /src/server/dist server/dist
COPY --from=build /src/server/drizzle server/drizzle
COPY --from=build /src/web/dist public
COPY docker/start.ts /opt/qzhan/start.ts
RUN ln -s /opt/qzhan/releases/${QZHAN_VERSION} /opt/qzhan/current \
 && mkdir -p /data /run/qzhan \
 && chown bun:bun /data /run/qzhan
ENV QZHAN_VERSION=${QZHAN_VERSION} NODE_ENV=production
USER bun
VOLUME ["/data"]
EXPOSE 3420
HEALTHCHECK --interval=15s --timeout=5s --start-period=60s --retries=4 CMD ["bun", "/opt/qzhan/start.ts", "health"]
ENTRYPOINT ["bun", "/opt/qzhan/start.ts"]
CMD ["site"]
