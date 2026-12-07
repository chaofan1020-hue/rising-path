#
# Liorvix workspace —— 独立静态站 + API 反向代理（零依赖 Node 服务）
#
# 构建（在 workspace-app 目录，上下文就是本目录）：
#   docker build -t liorvix-workspace:local .
#
# 运行：
#   docker run --rm -p 127.0.0.1:5300:5300 \
#     -e API_ORIGIN=http://host.docker.internal:5000 \
#     --add-host=host.docker.internal:host-gateway \
#     liorvix-workspace:local
#
# 容器里的 127.0.0.1 是容器自己，不能指向宿主上的 Next：
# - 宿主上跑 Next（liorvix.service, :5000）：用 host.docker.internal，
#   Linux 需要上面的 --add-host。
# - Next 也在 Docker 同一网络：直接写服务名，如 -e API_ORIGIN=http://liorvix:5000。
# 同一个 5300 端口只能有一个进程：本镜像与 systemd 的 liorvix-workspace.service 二选一。

FROM node:22-alpine

LABEL org.opencontainers.image.title="liorvix-workspace" \
      org.opencontainers.image.description="Liorvix workspace static site + API reverse proxy" \
      org.opencontainers.image.licenses="UNLICENSED"

WORKDIR /app

# 运行时配置。HOST 必须是 0.0.0.0，否则容器端口映射不生效。
# PORT 可用 -e PORT=... 覆盖（EXPOSE/HEALTHCHECK 已按 5300 写好）。
# 生产 Next 是 liorvix.service 的 5000；本地 dev 是 5200，按需覆盖 API_ORIGIN。
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=5300 \
    API_ORIGIN=http://host.docker.internal:5000

# 只拷运行所需文件；.dockerignore 已把 .env/.git/tmp/deploy/Dockerfile 挡在上下文外。
# 零依赖，不需要 npm install，也没有构建步骤。
COPY --chown=node:node . .

# 非 root 运行（node 镜像自带 uid/gid 1000 的 node 用户）。
USER node

EXPOSE 5300

# 健康检查打 `/`：server.mjs 对根路径返回 index.html（200）。
# busybox wget 在 alpine 镜像里自带；HTTP 非 2xx 时 wget 退出码非 0。
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT:-5300}/" || exit 1

CMD ["node", "server.mjs"]
