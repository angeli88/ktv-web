# ── 前端构建 ──
FROM node:22-alpine AS client-build

WORKDIR /app/client
COPY client/package.json client/package-lock.json ./
RUN npm ci
COPY client/ ./
RUN npm run build

# ── KTV 主服务（Debian slim：apk 在部分环境拉包不稳定，apt 更可靠）──
FROM node:22-bookworm-slim

ARG INSTALL_KTV_PIPELINE=1

RUN apt-get update \
  && apt-get install -y --no-install-recommends tini python3 ffmpeg ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY server/package.json server/package-lock.json ./server/
RUN npm ci --prefix server --omit=dev

COPY services/ktv-pipeline/requirements.txt /tmp/ktv-requirements.txt

# 逐字 KTV 流水线依赖较重，单独成层并缓存；INSTALL_KTV_PIPELINE=0 可只构建点歌/曲库镜像。
RUN --mount=type=cache,target=/root/.cache/pip \
    set -eux; \
    if [ "$INSTALL_KTV_PIPELINE" = "1" ]; then \
      apt-get update; \
      apt-get install -y --no-install-recommends \
        python3-venv python3-pip python3-dev build-essential \
        libsamplerate0-dev libsndfile1 sox libsox-fmt-all fonts-noto-cjk; \
      rm -rf /var/lib/apt/lists/*; \
      python3 -m venv /opt/ktv-venv; \
      /opt/ktv-venv/bin/pip install --upgrade pip setuptools wheel; \
      /opt/ktv-venv/bin/pip install \
        --index-url https://download.pytorch.org/whl/cpu \
        "torch==2.7.1" "torchvision==0.22.1"; \
      printf 'torch==2.7.1\ntorchvision==0.22.1\n' > /tmp/ktv-constraints.txt; \
      /opt/ktv-venv/bin/pip install \
        -c /tmp/ktv-constraints.txt -r /tmp/ktv-requirements.txt; \
    fi

COPY server/ ./server/
COPY --from=client-build /app/client/dist ./client/dist
# 制作流水线源码；模型会在首次制作时下载到挂载的模型缓存卷。
COPY services/ktv-pipeline/ ./services/ktv-pipeline/
# QQ 加密歌词解密（仅需 qqmusic_api/algorithms，无需完整 uv 环境）
COPY services/QQMusicApi/qqmusic_api ./qqmusic_api/qqmusic_api

ENV NODE_ENV=production
ENV PORT=5173
ENV QQ_PYTHON=python3
ENV QQ_PYTHONPATH=/app/qqmusic_api
ENV KTV_PYTHON=/opt/ktv-venv/bin/python
ENV KTV_FONT_NAME="Noto Sans CJK SC"
ENV HF_HOME=/data/ktv-models/huggingface
ENV AUDIO_SEPARATOR_MODEL_DIR=/data/ktv-models/audio-separator
ENV TORCH_HOME=/data/ktv-models/torch
ENV XDG_CACHE_HOME=/data/ktv-models/cache
RUN mkdir -p /data/ktv-models/huggingface /data/ktv-models/audio-separator \
    /data/ktv-models/torch /data/ktv-models/cache

EXPOSE 5173

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:5173/api/health').then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["/usr/bin/tini", "--", "node", "server/index.js"]
