#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if ! command -v ffmpeg >/dev/null 2>&1; then
  echo "需要先安装 ffmpeg 和 ffprobe" >&2
  exit 1
fi

PYTHON_BIN="${KTV_SETUP_PYTHON:-python3.12}"
if ! command -v "$PYTHON_BIN" >/dev/null 2>&1; then
  PYTHON_BIN=python3
fi

if ! "$PYTHON_BIN" -c 'import sys; raise SystemExit(0 if sys.version_info >= (3, 11) else 1)' 2>/dev/null; then
  echo "需要 Python 3.11 或更高版本；可通过 KTV_SETUP_PYTHON 指定解释器。" >&2
  exit 1
fi

if [ -d .venv ] && ! .venv/bin/python -c 'import sys' >/dev/null 2>&1; then
  echo "检测到不可用的 .venv，正在重建..."
  rm -rf .venv
fi

if [ ! -d .venv ]; then
  if command -v uv >/dev/null 2>&1; then
    uv venv --python "$PYTHON_BIN" .venv
  else
    "$PYTHON_BIN" -m venv .venv
  fi
fi

if command -v uv >/dev/null 2>&1; then
  uv pip install --python .venv/bin/python --upgrade pip
  if ! .venv/bin/python -c 'import torch' >/dev/null 2>&1; then
    echo "安装 PyTorch（首次会下载较大文件）..."
    uv pip install --python .venv/bin/python torch
  fi
  uv pip install --python .venv/bin/python -r requirements.txt
else
  .venv/bin/python -m pip install --upgrade pip
  if ! .venv/bin/python -c 'import torch' >/dev/null 2>&1; then
    echo "安装 PyTorch（首次会下载较大文件）..."
    .venv/bin/python -m pip install torch
  fi
  .venv/bin/python -m pip install -r requirements.txt
fi

if [ "${KTV_DOWNLOAD_QWEN:-0}" = "1" ]; then
  echo "预下载 Qwen3-ForcedAligner-0.6B（约 1.8 GB）..."
  .venv/bin/python -c "from huggingface_hub import snapshot_download; snapshot_download('Qwen/Qwen3-ForcedAligner-0.6B')"
fi

echo
echo "KTV 制作环境已准备：$PWD/.venv"
echo "首次对齐会自动下载 Qwen3-ForcedAligner-0.6B（约 1.8 GB），首次分离也会下载分离模型。"
echo "可通过 KTV_QWEN_MODEL（本地目录或 Hugging Face ID）和 KTV_SEPARATOR_MODEL 调整模型。"
echo "如需离线使用，先运行 KTV_DOWNLOAD_QWEN=1 npm run ktv:setup 预下载，再设置 KTV_QWEN_LOCAL_ONLY=1。"
