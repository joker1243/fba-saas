#!/bin/sh
# 启动脚本 - 自动检查关键安全配置
set -e

mkdir -p /app/data

NODE_ENV=${NODE_ENV:-development}

# === 1. JWT_SECRET 检查 - 生产强制显式配置, dev 可自动生成 ===
JWT_PLACEHOLDERS="dev-only|CHANGE-IN-PRODUCTION|please-change|change-me|your-secret"
JWT_MISSING=false
if [ -z "$JWT_SECRET" ] || echo "$JWT_SECRET" | grep -qE "$JWT_PLACEHOLDERS"; then
  JWT_MISSING=true
fi

if [ "$JWT_MISSING" = "true" ]; then
  if [ "$NODE_ENV" = "production" ]; then
    echo "❌ 生产环境必须显式设置 JWT_SECRET (≥32 字符)"
    echo "   生成命令: openssl rand -base64 48"
    echo "   然后写入 .env: JWT_SECRET=<生成的值>"
    exit 1
  fi
  echo "⚠️  JWT_SECRET 未设置或是占位符, dev 模式自动生成..."
  if [ -f /app/data/.jwt_secret ]; then
    export JWT_SECRET=$(cat /app/data/.jwt_secret)
    echo "✓ 复用已生成的 JWT_SECRET (dev only)"
  else
    export JWT_SECRET=$(node -e "console.log(require('crypto').randomBytes(48).toString('base64'))")
    echo "$JWT_SECRET" > /app/data/.jwt_secret
    chmod 600 /app/data/.jwt_secret
    echo "✓ 已生成并保存 (dev only)"
  fi
fi

# === 1b. APP_ENCRYPTION_KEY 检查 - 生产强制显式配置 ===
if [ "$NODE_ENV" = "production" ] && [ -z "$APP_ENCRYPTION_KEY" ]; then
  echo "❌ 生产环境必须显式设置 APP_ENCRYPTION_KEY (32字节 base64)"
  echo "   生成命令: openssl rand -base64 32"
  echo "   然后写入 .env: APP_ENCRYPTION_KEY=<生成的值>"
  echo "   注意: 此密钥加密 G+ AppKey / AccessToken, 丢失/更换会导致已存凭证失效"
  exit 1
fi

# === 2. 数据库迁移 - 按环境受控 ===
echo "🔄 数据库迁移... (NODE_ENV=$NODE_ENV)"

if [ "$NODE_ENV" = "production" ]; then
  # 生产: 强制 migrate deploy (受控变更治理)
  # v0.7.0: 已经有 prisma/migrations/0_init/ baseline 文件
  if [ ! -d "prisma/migrations" ] || [ -z "$(ls -A prisma/migrations 2>/dev/null | grep -v migration_lock)" ]; then
    echo "❌ 生产环境必须有 prisma/migrations/ 迁移文件"
    echo "   v0.7.0+ 不再允许生产环境用 prisma db push"
    echo "   首次部署 v0.7.0 应:"
    echo "     1. 确保 prisma/migrations/0_init/ 存在"
    echo "     2. 容器内跑: npx prisma migrate resolve --applied 0_init"
    echo "     3. 重启容器"
    exit 1
  fi
  
  # 检查 baseline (0_init) 是否已 mark applied
  # 如果是从 v0.6.x 升级或 dev push 来,数据库已有 schema 但 _prisma_migrations 表空
  # prisma 行为差异: status 输出 "have not yet been applied", deploy 才报 P3005
  # 所以两个阶段都要捕获
  MIGRATION_STATUS=$(npx prisma migrate status 2>&1 || true)
  if echo "$MIGRATION_STATUS" | grep -q "Database schema is up to date"; then
    echo "✓ 迁移状态: 已是最新"
  elif echo "$MIGRATION_STATUS" | grep -qE "P3005|database schema is not empty"; then
    # status 阶段就报 P3005 - 自动 baseline
    echo "⚠ 检测到已存在 schema 但未 baseline (status 阶段) - 自动 baseline 0_init"
    npx prisma migrate resolve --applied 0_init
    npx prisma migrate deploy
  elif echo "$MIGRATION_STATUS" | grep -q "have not yet been applied"; then
    echo "✓ 应用待执行迁移..."
    # v0.7.7 修复: deploy 可能在 schema 非空时报 P3005, 也要捕获 + 自动 baseline
    DEPLOY_OUT=$(npx prisma migrate deploy 2>&1)
    DEPLOY_CODE=$?
    echo "$DEPLOY_OUT"
    if [ $DEPLOY_CODE -ne 0 ]; then
      if echo "$DEPLOY_OUT" | grep -qE "P3005|database schema is not empty"; then
        echo "⚠ deploy 阶段检测到 schema 已存在 - 自动 baseline 0_init 后重试"
        npx prisma migrate resolve --applied 0_init
        npx prisma migrate deploy
      else
        echo "❌ prisma migrate deploy 失败 (非 P3005, 见上方错误)"
        exit 1
      fi
    fi
  else
    # 其他情况尝试 deploy, 失败也试 baseline 兜底
    DEPLOY_OUT=$(npx prisma migrate deploy 2>&1)
    DEPLOY_CODE=$?
    echo "$DEPLOY_OUT"
    if [ $DEPLOY_CODE -ne 0 ]; then
      if echo "$DEPLOY_OUT" | grep -qE "P3005|database schema is not empty"; then
        echo "⚠ 兜底分支检测到 P3005 - 自动 baseline 0_init"
        npx prisma migrate resolve --applied 0_init
        npx prisma migrate deploy
      else
        echo "❌ prisma migrate deploy 失败"
        echo "$MIGRATION_STATUS"
        exit 1
      fi
    fi
  fi
  echo "✓ 生产数据库迁移完成"
else
  # dev: 用 db push 方便快速迭代
  echo "✓ 使用 prisma db push (开发模式 - 不安全 仅 dev 用)"
  npx prisma db push --accept-data-loss --skip-generate
fi

# === 3. Seed 必须满足 双重条件: !production + ALLOW_DEMO_SEED=true ===
if [ "$NODE_ENV" = "production" ]; then
  echo "🚫 production 模式 - 禁止 seed (避免 demo 账号入库)"
elif [ "$ALLOW_DEMO_SEED" != "true" ]; then
  echo "🚫 ALLOW_DEMO_SEED != true - 跳过 seed"
  echo "   (如需 demo 账号 在 .env 添加 ALLOW_DEMO_SEED=true)"
else
  echo "⚠ ALLOW_DEMO_SEED=true - 创建 demo 账号 (admin@demo.com / demo123 等)"
  ALLOW_DEMO_SEED=true npx prisma db seed 2>/dev/null || echo "(seed 已运行过 跳过)"
fi

# === 4. 启动 ===
echo "🚀 启动 Fastify..."
exec node src/index.js
