// Cron 任务状态 + 手动触发 API
// admin 用于监控 + 手动触发
import { tenantScope, requireRole } from '../middlewares/authenticate.js';

export default async function (app) {
  const { prisma } = app;
  app.addHook('preHandler', app.authenticate);
  
  // GET /api/cron/status - 任意角色 看本租户最近的cron状态
  // 返回最近10条 + 概览
  app.get('/cron/status', async (req) => {
    const tenantId = tenantScope(req);
    
    const [latest, recent, totalRuns, lastSuccess, lastFailure] = await Promise.all([
      // 最近1次 (任意状态)
      prisma.cronJobStatus.findFirst({
        where: { tenantId, jobName: 'sync_g_full' },
        orderBy: { startedAt: 'desc' },
      }),
      // 最近10次
      prisma.cronJobStatus.findMany({
        where: { tenantId, jobName: 'sync_g_full' },
        orderBy: { startedAt: 'desc' },
        take: 10,
      }),
      // 总数
      prisma.cronJobStatus.count({
        where: { tenantId, jobName: 'sync_g_full' },
      }),
      // 最近一次成功
      prisma.cronJobStatus.findFirst({
        where: { tenantId, jobName: 'sync_g_full', status: 'success' },
        orderBy: { startedAt: 'desc' },
      }),
      // 最近一次失败
      prisma.cronJobStatus.findFirst({
        where: { tenantId, jobName: 'sync_g_full', status: 'failed' },
        orderBy: { startedAt: 'desc' },
      }),
    ]);
    
    // 简单 健康度判断
    let health = 'unknown';
    let healthMessage = '';
    if (!latest) {
      health = 'never_ran';
      healthMessage = '从未运行';
    } else if (latest.status === 'running') {
      health = 'running';
      healthMessage = '正在运行中';
    } else if (latest.status === 'success') {
      const hoursAgo = (Date.now() - new Date(latest.startedAt).getTime()) / 3600000;
      if (hoursAgo > 30) {
        health = 'stale';
        healthMessage = `最近一次成功 ${Math.round(hoursAgo)}小时前 - 超过预期 (24h)`;
      } else {
        health = 'ok';
        healthMessage = `最近一次成功 ${Math.round(hoursAgo)}小时前`;
      }
    } else if (latest.status === 'failed') {
      health = 'failed';
      healthMessage = `最近一次失败: ${latest.errorMessage || '未知错误'}`;
    }
    
    return {
      health,
      healthMessage,
      latest,
      recent: recent.map(r => ({
        id: r.id,
        status: r.status,
        startedAt: r.startedAt,
        finishedAt: r.finishedAt,
        durationMs: r.durationMs,
        triggerType: r.triggerType,
        errorMessage: r.errorMessage,
        metadata: r.metadata,  // 前端 JSON.parse
      })),
      stats: {
        totalRuns,
        lastSuccessAt: lastSuccess?.startedAt || null,
        lastFailureAt: lastFailure?.startedAt || null,
        lastFailureMessage: lastFailure?.errorMessage || null,
      },
      schedule: '0 2 * * *',
      timezone: 'Asia/Shanghai',
    };
  });
  
  // POST /api/cron/trigger - 手动触发同步 (admin only)
  app.post('/cron/trigger', { preHandler: requireRole(['admin', 'superadmin']) }, async (req, reply) => {
    const tenantId = tenantScope(req);
    const userId = req.user.id;
    
    // 检查是否已有正在跑的任务
    const running = await prisma.cronJobStatus.findFirst({
      where: { tenantId, jobName: 'sync_g_full', status: 'running' },
    });
    if (running) {
      // 看运行了多久 - 超过30分钟视为僵死
      const minsAgo = (Date.now() - new Date(running.startedAt).getTime()) / 60000;
      if (minsAgo < 30) {
        return reply.code(409).send({ 
          error: '已有任务在运行', 
          runningSince: running.startedAt,
          minutesAgo: Math.round(minsAgo),
        });
      }
      // 超过30分钟 标记为失败
      await prisma.cronJobStatus.update({
        where: { id: running.id },
        data: { status: 'failed', finishedAt: new Date(), errorMessage: '运行超时(>30min) 自动标记失败' },
      });
    }
    
    // 触发 - 用 cronJob 引用 (从 index.js 注入)
    const job = global.__cronJob;
    if (!job || typeof job.triggerNow !== 'function') {
      return reply.code(500).send({ error: 'Cron 任务未注册' });
    }
    
    // 异步触发 - 立即返回
    (async () => {
      try {
        await job.triggerNow('manual');
      } catch (e) {
        app.log.error('[CRON] 手动触发失败 ' + e.message);
      }
    })();
    
    // 写审计
    await prisma.auditLog.create({
      data: {
        tenantId, userId,
        action: 'cron_manual_trigger',
        ip: req.ip,
        metadata: JSON.stringify({ jobName: 'sync_g_full' }),
      },
    });
    
    return { ok: true, message: '已触发 - 在后台运行 - 几分钟后查看状态' };
  });
}
