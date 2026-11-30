# ── 前端构建 ──
FROM node:22-alpine AS client-build

WORKDIR /app/client
COPY client/package.json client/package-lock.json ./
RUN npm ci
COPY client/ ./
RUN npm run build

# ── KTV 主服务（Debian slim：apk 在部分环境拉包不稳定，apt 更可靠）──
FROM node:22-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends tini python3 ffmpeg \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY server/package.json server/package-lock.json ./server/
RUN npm ci --prefix server --omit=dev

COPY server/ ./server/
COPY --from=client-build /app/client/dist ./client/dist
# 制作流水线源码；模型依赖需按 README 在宿主机或自定义镜像中准备
COPY services/ktv-pipeline/ ./services/ktv-pipeline/
# QQ 加密歌词解密（仅需 qqmusic_api/algorithms，无需完整 uv 环境）
COPY services/QQMusicApi/qqmusic_api ./qqmusic_api/qqmusic_api

ENV NODE_ENV=production
ENV PORT=5173
ENV QQ_PYTHON=python3
ENV QQ_PYTHONPATH=/app/qqmusic_api

EXPOSE 5173

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:5173/api/health').then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["/usr/bin/tini", "--", "node", "server/index.js"]
