#!/usr/bin/env bash
# 从 GitHub 同步 api-enhanced / QQMusicApi，应用 ktv-web 本地补丁，可选重建 Docker。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PATCH_DIR="$ROOT/patches"
REBUILD="${SERVICES_SYNC_REBUILD:-0}"

pull_repo() {
  local dir="$1"
  local name="$2"
  echo ""
  echo "==> 同步 $name ($dir)"
  cd "$ROOT/$dir"
  if [[ ! -d .git ]]; then
    echo "错误: $dir 不是 git 仓库，请先 clone："
    echo "  git clone https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced.git services/api-enhanced"
    echo "  git clone https://github.com/L-1124/QQMusicApi.git services/QQMusicApi"
    exit 1
  fi
  git fetch origin
  local branch
  branch="$(git symbolic-ref --short refs/remotes/origin/HEAD 2>/dev/null | sed 's|^origin/||' || true)"
  branch="${branch:-main}"
  git pull --ff-only origin "$branch" 2>/dev/null || git pull --ff-only origin main 2>/dev/null || git pull --ff-only
}

apply_patch() {
  local repo_dir="$1"
  local patch_file="$2"
  local label="$3"
  if [[ ! -f "$patch_file" ]]; then
    echo "  跳过补丁 $label（文件不存在）"
    return 0
  fi
  cd "$ROOT/$repo_dir"
  if git apply --check "$patch_file" 2>/dev/null; then
    git apply "$patch_file"
    echo "  已应用补丁: $label"
  else
    echo "  补丁 $label 已存在或无法应用（可能上游已合并），跳过"
  fi
}

pull_repo services/api-enhanced api-enhanced
apply_patch services/api-enhanced "$PATCH_DIR/api-enhanced-ncm-check-version.patch" "ncm-check-version"
echo "  安装网易云 API 依赖…"
npm install --prefix "$ROOT/services/api-enhanced"

pull_repo services/QQMusicApi QQMusicApi
apply_patch services/QQMusicApi "$PATCH_DIR/qqmusic-top-null-songlist.patch" "top-null-songlist"
echo "  安装 QQ 音乐 API 依赖…"
(cd "$ROOT/services/QQMusicApi" && uv sync --group web)

echo ""
echo "==> 音乐服务同步完成"

if [[ "$REBUILD" == "1" ]]; then
  echo "==> 重建并启动 Docker 全套服务…"
  cd "$ROOT"
  docker compose up -d --build
  echo "==> 完成。访问 http://localhost:3456/"
fi
