#!/usr/bin/env bash
# v0.7.7: 一次性生成 backend/frontend 的 package-lock.json
# 
# 用途:
#   sandbox/开发机/EC2 上没有 lockfile 时,首次跑这个脚本生成
#   生成后必须提交到 git, Docker 构建才能跑 npm ci (严格构建)
#
# 用法:
#   bash scripts/gen-lockfiles.sh
#
# 要求:
#   - 能访问 npm registry (https://registry.npmjs.org)
#   - 不要求本地装 node;脚本会用 node:20-alpine 容器跑
set -e

# 项目根目录 (脚本所在目录的上一层)
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(dirname "$SCRIPT_DIR")"

echo "=== v0.7.7: 生成 package-lock.json ==="
echo "项目根目录: $ROOT_DIR"
echo

# 优先用 docker (不污染本机环境); 兜底用本机 npm
USE_DOCKER=1
if ! command -v docker &> /dev/null; then
  USE_DOCKER=0
  echo "⚠ docker 不可用, 改用本机 npm"
  if ! command -v npm &> /dev/null; then
    echo "✗ 错误: 本机也没装 npm; 请装 docker 或 nodejs 后重试"
    exit 1
  fi
fi

gen_lockfile() {
  local dir=$1
  local name=$2
  echo "--- [$name] $dir ---"
  if [ ! -f "$dir/package.json" ]; then
    echo "✗ 错误: $dir/package.json 不存在"
    return 1
  fi
  if [ -f "$dir/package-lock.json" ]; then
    echo "  已存在 lockfile, 跳过 (要重新生成请先删除)"
    return 0
  fi
  
  if [ $USE_DOCKER -eq 1 ]; then
    docker run --rm -v "$dir":/app -w /app node:20-alpine \
      sh -c "npm install --package-lock-only --no-audit --no-fund"
  else
    (cd "$dir" && npm install --package-lock-only --no-audit --no-fund)
  fi
  
  if [ -f "$dir/package-lock.json" ]; then
    echo "✓ 生成 $dir/package-lock.json ($(wc -l < "$dir/package-lock.json") 行)"
  else
    echo "✗ 失败: $dir/package-lock.json 未生成"
    return 1
  fi
}

gen_lockfile "$ROOT_DIR/backend" "backend"
gen_lockfile "$ROOT_DIR/frontend" "frontend"

echo
echo "=== 完成 ==="
echo "下一步:"
echo "  1. git add backend/package-lock.json frontend/package-lock.json"
echo "  2. git commit -m 'chore: 添加 lockfile (v0.7.7 生产构建依赖)'"
echo "  3. docker compose up -d --build  # 构建会用 npm ci, 可复现"
