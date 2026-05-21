# FBA 备货协同工作台 (v0.7.7)

亚马逊 FBA 全链路智能备货系统:G+ ERP 数据集成 + 多市场 SKU 拆分 + 销量趋势分析 + 补货决策。

## 架构

- **Backend**: Node.js 20 + Fastify + Prisma + MySQL 8
- **Frontend**: React 18 + Vite + Nginx
- **数据源**: G+ ERP API (https://open.gerpgo.com/api/open)
- **部署**: docker compose,单实例或多实例(已支持分布式锁)

## 生产部署

### 前置准备(必须)

服务器需要 Docker 20.10+ 和 docker-compose 2.0+。

**1. 创建 `.env`** — 关键密钥**必须显式配置**,生产环境缺失会启动失败:

```bash
# === 数据库 ===
MYSQL_PASSWORD=<强密码,16字符+>

# === JWT 密钥 - 生成: openssl rand -base64 48 ===
JWT_SECRET=<显式配置,生产强制>

# === 加密密钥 - 加密 G+ AppKey/AccessToken,生成: openssl rand -base64 32 ===
APP_ENCRYPTION_KEY=<显式配置,生产强制;一旦丢失/更换,已存的 G+ 凭证将失效>

# === 生产模式标记 ===
NODE_ENV=production

# === Seed 控制(production 下完全禁用)===
# ALLOW_DEMO_SEED=true   ← 仅 dev 用,生产严禁开启
```

**2. 生成 lockfile**(v0.7.7 起 Docker 严格要求 lockfile,首次部署必做):

```bash
# 一键脚本: 用 docker 容器跑,避免污染本机环境
bash scripts/gen-lockfiles.sh

# 生成完成后必须提交到 git (后续 CI/部署都依赖它)
git add backend/package-lock.json frontend/package-lock.json
git commit -m "chore: 添加 lockfile"
```

或手动:

```bash
cd backend && npm install --package-lock-only   # 仅生成 lockfile, 不装到本地
cd ../frontend && npm install --package-lock-only
```

Dockerfile 用 `npm ci`(严格按 lockfile 装),缺 lockfile 会直接构建失败。这是生产标准。

### 启动

```bash
docker compose up -d --build
```

### 全新生产数据库(干净库)冷启动

v0.7.7 起 `prisma/migrations/0_init/migration.sql` 已是完整 baseline(20 张表 + 8 个外键)。

干净库流程:
1. `docker compose up -d mysql`(先起数据库)
2. 等数据库 ready(`docker compose logs mysql` 看到 "ready for connections")
3. `docker compose up -d --build backend frontend`
4. start.sh 自动检测干净库 → 跑 `prisma migrate deploy` → 应用 0_init → 建全部表
5. `docker logs fba-saas-backend-1` 看到 `✓ 生产数据库迁移完成` 即成功
6. 如需 demo 账号,**单独**:`docker exec fba-saas-backend-1 sh -c 'ALLOW_DEMO_SEED=true npx prisma db seed'`

### 从 v0.6.x 升级(已有 schema)

start.sh 会检测到已存在 schema 但 `_prisma_migrations` 表空,**自动** baseline:
```
⚠ 检测到已存在 schema 但未 baseline - 自动 baseline 0_init
```

无需手工操作。如果自动失败,手动:

```bash
docker exec fba-saas-backend-1 npx prisma migrate resolve --applied 0_init
docker compose restart backend
```

之后所有 schema 改动必须通过 `prisma migrate dev` 生成迁移文件并提交。

## 数据库迁移规范(v0.7.0+)

**禁止**:生产环境用 `prisma db push`(start.sh 会拒绝启动)

**正确流程**:
1. 本地 dev 环境改 `prisma/schema.prisma`
2. `npx prisma migrate dev --name <change_name>` 生成新 migration
3. commit `prisma/migrations/<timestamp>_<name>/migration.sql`
4. 部署到生产,start.sh 自动跑 `prisma migrate deploy` 应用

## 多实例部署

v0.7.0 已实现 cron 分布式锁(`cron_locks` 表),多实例只一个会执行同步。

```bash
docker compose up -d --scale backend=3
```

注意:多实例前**必须**先用 migration 流程治理 schema(db push 不能并发)。

## 健康检查

```bash
docker compose ps
docker logs fba-saas-backend-1 2>&1 | grep -E "CRYPTO|JWT|migrate"
docker exec fba-saas-backend-1 npx prisma migrate status
```

## 同步数据流(G+ ERP)

每天凌晨 2 点(北京时间)自动同步,admin 也可手动触发:

```bash
TOKEN=$(curl -s -X POST http://localhost:3001/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"<admin_email>","password":"<password>"}' | grep -oP '"token":"[^"]+"' | cut -d'"' -f4)

curl -X POST http://localhost:3001/api/cron/trigger \
  -H "Authorization: Bearer $TOKEN"

docker logs -f fba-saas-backend-1 | grep CRON
```

6 个 G+ 接口被串行拉取:
1. `inventory` — 库存(按仓拆,~108K 行)
2. `selling` — 商品销量(~5K)
3. `transfers` — 调拨单(~50)
4. `fbaInventoryV2` — FBA 库存(销量/周转/库龄,~23K)
5. `salesAnalysis` — 销售表现(5 时段 × ~400 SKU)
6. `shipments` — 发货单(真实预计到货日,v0.7.0 新增)

## 安全模型

- **JWT 鉴权**:有效期 7 天;改密/禁用即失效
- **角色**:`superadmin` > `admin` > `supervisor` > `operator`
- **租户隔离**:`tenantId` 强隔离;`isActive=false` → 全员 403
- **部门权限**:`supervisor` 按所属部门过滤;`operator` 只看自己负责的 SKU
- **G+ 凭证**:AES-256-GCM 加密存储
- **审计日志**:关键操作均记录

## 故障排查

| 现象 | 处理 |
|---|---|
| `❌ 生产环境必须显式设置 APP_ENCRYPTION_KEY` | `echo "APP_ENCRYPTION_KEY=$(openssl rand -base64 32)" >> .env` |
| `❌ 生产环境必须有 prisma/migrations/` | 见"首次部署 v0.7.0" |
| Cron `inventory p91 HTTP 400 50096` | v0.5.6.2 已加双层容错,自动重试 + 单页跳过 |
| 工作台 0 个 SKU | 白名单过滤打开但 sku_base_info 为空 — 关闭过滤或上传 SKU |

## 开发

```bash
cd backend && npm install && npm run dev   # 端口 3001
cd frontend && npm install && npm run dev  # 端口 5173
```

dev 模式下 `APP_ENCRYPTION_KEY` 可缺失(从 JWT_SECRET 派生),仅供本地开发用。

## v0.7.0 关键变更

- 生产强制密钥校验(JWT_SECRET + APP_ENCRYPTION_KEY 缺失即拒启动)
- Prisma migrations 治理(禁止生产 db push)
- 构建可复现(npm ci 优先)
- Cron 分布式锁(多实例支持)
- G+ shipment 接入主同步(真实到货日)
- 快照查询统一 supervisor 部门过滤
- 销量口径对齐 G+ 官方"前天向前 N 天"
- FBA 在途字段重复计算 bug 修复
