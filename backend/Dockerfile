FROM node:20-alpine
WORKDIR /app

# 关键: 装 openssl + libc6-compat
# Prisma 在 Alpine 上必须有 openssl, 否则 schema engine 响应解析失败
RUN apk add --no-cache openssl openssl-dev libc6-compat

# v0.7.7: 严格 npm ci 构建 (生产标准)
# 要求 backend/package-lock.json 必须存在并提交
# 如果没有 lockfile, 跑 scripts/gen-lockfiles.sh 一次生成后再 docker compose build
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# 复制prisma + 生成client
COPY prisma ./prisma
RUN npx prisma generate

# 业务代码 + 启动脚本
COPY src ./src
COPY start.sh ./start.sh
RUN chmod +x ./start.sh

EXPOSE 3001
CMD ["./start.sh"]
