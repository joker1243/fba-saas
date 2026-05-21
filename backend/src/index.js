// FBA SaaS Backend - Fastify 入口
import Fastify from 'fastify';
import cors from '@fastify/cors';
import jwt from '@fastify/jwt';
import { PrismaClient } from '@prisma/client';

import authRoutes from './routes/auth.js';
import skusRoutes from './routes/skus.js';
import inventoryRoutes from './routes/inventory.js';
import jiajiaRoutes from './routes/jiajia.js';
import forecastsRoutes from './routes/forecasts.js';
import usersRoutes from './routes/users.js';
import warehousesRoutes from './routes/warehouses.js';
import snapshotsRoutes from './routes/snapshots.js';
import shipmentsRoutes from './routes/shipments.js';
import departmentsRoutes from './routes/departments.js';
import cronRoutes from './routes/cron.js';
import shipmentTemplatesRoutes from './routes/shipmentTemplates.js';
import workspaceRoutes from './routes/workspace.js';
import skuBaseInfoRoutes from './routes/sku-base-info.js';
import inboundDateOverrideRoutes from './routes/inbound-date-overrides.js';
import shipmentInstructionRoutes from './routes/shipment-instructions.js';
import banyanBatchInventoryRoutes from './routes/banyan-batch-inventory.js';
import multipart from '@fastify/multipart';
import { makeAuthenticate } from './middlewares/authenticate.js';

const prisma = new PrismaClient();
const app = Fastify({ 
  logger: { level: process.env.LOG_LEVEL || 'info' },
  bodyLimit: 100 * 1024 * 1024, // 100MB - 支持大snapshot (10000+ SKU JSON)
});

// ====== 全局插件 ======
await app.register(cors, {
  origin: process.env.CORS_ORIGIN?.split(',') || true,
  credentials: true,
});

// ⭐ 安全强制: JWT_SECRET 必须由 .env 显式设置且足够长
// 启动时校验 - 不达标直接退出 (防止生产用默认值)
function validateJwtSecret() {
  const s = process.env.JWT_SECRET;
  if (!s) {
    console.error('[FATAL] 环境变量 JWT_SECRET 未设置');
    console.error('生成方法: openssl rand -base64 48');
    console.error('然后在 .env 添加: JWT_SECRET=<生成的值>');
    process.exit(1);
  }
  if (s.length < 32) {
    console.error(`[FATAL] JWT_SECRET 长度不足 (${s.length} 字符) - 至少32字符`);
    console.error('生成方法: openssl rand -base64 48');
    process.exit(1);
  }
  if (s.indexOf('CHANGE_ME') >= 0 || s === 'dev-secret' || s === 'secret') {
    console.error(`[FATAL] JWT_SECRET 是默认/示例值 - 必须改成强随机`);
    process.exit(1);
  }
  return s;
}

const JWT_SECRET = validateJwtSecret();

await app.register(jwt, {
  secret: JWT_SECRET,
  sign: { expiresIn: '12h' },
});

// v0.8.0: 注册 multipart 插件 (用于上传 CSV+PDF / 大榕树库存 xlsx)
await app.register(multipart, {
  limits: {
    fileSize: 100 * 1024 * 1024,  // 100MB 单文件 (大批量发货 PDF 可能大)
    files: 50,                     // 一次最多 50 个文件 (CSV+PDF 配对, 25 个货件)
  },
});

// 注入 prisma 到所有 handler
app.decorate('prisma', prisma);
app.decorate('authenticate', makeAuthenticate(prisma));

// ====== 路由 ======
app.register(authRoutes, { prefix: '/api/auth' });
app.register(skusRoutes, { prefix: '/api/skus' });
app.register(inventoryRoutes, { prefix: '/api/inventory' });
app.register(jiajiaRoutes, { prefix: '/api/jiajia' });
app.register(forecastsRoutes, { prefix: '/api/forecasts' });
app.register(usersRoutes, { prefix: '/api/users' });
app.register(warehousesRoutes, { prefix: '/api/warehouses' });
app.register(snapshotsRoutes, { prefix: '/api/snapshots' });
app.register(shipmentsRoutes, { prefix: '/api' }); // /api/shipments
app.register(departmentsRoutes, { prefix: '/api' }); // /api/departments + /api/users/:id/departments
app.register(cronRoutes, { prefix: '/api' }); // /api/cron/status + /api/cron/trigger
app.register(shipmentTemplatesRoutes, { prefix: '/api' }); // /api/shipment-templates/*
app.register(workspaceRoutes, { prefix: '/api' }); // /api/workspace/simulate
app.register(skuBaseInfoRoutes, { prefix: '/api/sku-base-info' }); // v0.5.2 SKU基础信息
app.register(inboundDateOverrideRoutes, { prefix: '/api/inbound-date-overrides' }); // v0.7.1 入库日期覆盖
app.register(shipmentInstructionRoutes); // v0.8.0 发货指令归档 (路由内含完整 /api 路径)
app.register(banyanBatchInventoryRoutes); // v0.8.0 大榕树批次库存

// ⭐ 健康检查 - 不需要 auth (运维/监控用)
// GET /health - 进程活着
app.get('/health', async () => ({
  status: 'ok',
  service: 'fba-saas-backend',
  version: process.env.npm_package_version || '0.2.0',
  uptime: Math.round(process.uptime()),
  timestamp: new Date().toISOString(),
}));

// GET /health/db - DB 连接
app.get('/health/db', async (request, reply) => {
  try {
    await prisma.$queryRaw`SELECT 1 as alive`;
    return {
      status: 'ok',
      db: 'connected',
      timestamp: new Date().toISOString(),
    };
  } catch (e) {
    reply.code(503);
    return {
      status: 'error',
      db: 'disconnected',
      error: e.message,
      timestamp: new Date().toISOString(),
    };
  }
});

// GET /health/gerp - G+ API 连通性 (不带 token 测试基础URL)
app.get('/health/gerp', async (request, reply) => {
  const start = Date.now();
  try {
    const resp = await fetch('https://open.gerpgo.com/api/open/api_token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appId: 'health-check-probe', appKey: 'invalid' }),
      signal: AbortSignal.timeout(10000),
    });
    // 即使 401 也算 通 (能连到 G+ 服务器)
    return {
      status: 'ok',
      gerp: 'reachable',
      httpStatus: resp.status,
      latencyMs: Date.now() - start,
      timestamp: new Date().toISOString(),
    };
  } catch (e) {
    reply.code(503);
    return {
      status: 'error',
      gerp: 'unreachable',
      error: e.message,
      latencyMs: Date.now() - start,
      timestamp: new Date().toISOString(),
    };
  }
});

// GET /health/all - 完整体检 (DB + G+ + crypto)
app.get('/health/all', async (request, reply) => {
  const checks = { db: 'pending', crypto: 'pending', timestamp: new Date().toISOString() };
  let httpStatus = 200;
  
  // DB
  try {
    await prisma.$queryRaw`SELECT 1`;
    checks.db = 'ok';
  } catch (e) {
    checks.db = 'error: ' + e.message;
    httpStatus = 503;
  }
  
  // crypto self test
  try {
    const { selfTest } = await import('./services/crypto.js');
    selfTest();
    checks.crypto = 'ok';
  } catch (e) {
    checks.crypto = 'error: ' + e.message;
    httpStatus = 503;
  }
  
  if (httpStatus !== 200) reply.code(httpStatus);
  return { status: httpStatus === 200 ? 'ok' : 'degraded', ...checks };
});

import { startCronJobs } from './cron.js';

// ====== 启动 ======
const PORT = parseInt(process.env.PORT || '3001', 10);
const HOST = process.env.HOST || '0.0.0.0';

try {
  // ⭐ 启动前自检 crypto - 密钥不可用直接退出
  const { selfTest: cryptoSelfTest } = await import('./services/crypto.js');
  try {
    const r = cryptoSelfTest();
    app.log.info(r, '[CRYPTO] 自检通过');
  } catch (cryptoErr) {
    console.error('[FATAL] CRYPTO 自检失败:', cryptoErr.message);
    console.error('生成方法: openssl rand -base64 32');
    console.error('然后 .env 添加: APP_ENCRYPTION_KEY=<生成的值>');
    process.exit(1);
  }
  
  // ⭐ 强制 MySQL 连接 utf8mb4 (防中文乱码 "未半-AMZ" → "??-AMZ")
  // Prisma 默认连接是 latin1 - 必须 SET NAMES 校正
  try {
    await prisma.$executeRawUnsafe(`SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci`);
    app.log.info('[DB] SET NAMES utf8mb4 - 中文编码正确');
  } catch (e) {
    app.log.warn({ err: e.message }, '[DB] SET NAMES utf8mb4 失败 - 可能有中文乱码');
  }
  
  await app.listen({ port: PORT, host: HOST });
  app.log.info(`Backend listening on http://${HOST}:${PORT}`);
  
  // 启动定时任务 (每天凌晨2点同步G+)
  if (process.env.DISABLE_CRON !== '1') {
    const cronJob = startCronJobs(prisma, app.log);
    // 暴露给全局, 供调试触发
    global.__cronJob = cronJob;
  } else {
    app.log.info('[CRON] 已禁用 (DISABLE_CRON=1)');
  }
} catch (err) {
  app.log.error(err);
  process.exit(1);
}

// 优雅退出
process.on('SIGTERM', async () => {
  app.log.info('SIGTERM received, closing...');
  await app.close();
  await prisma.$disconnect();
  process.exit(0);
});
