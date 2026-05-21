# 构建阶段
FROM node:20-alpine AS builder
WORKDIR /app

# v0.7.7: 严格 npm ci 构建 (生产标准)
# 要求 frontend/package-lock.json 必须存在并提交
# 如果没有 lockfile, 跑 scripts/gen-lockfiles.sh 一次生成后再 docker compose build
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY . .
RUN npm run build

# 运行阶段 - nginx 托管静态文件 + 代理 /api
FROM nginx:alpine
COPY --from=builder /app/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
