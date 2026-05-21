// Workspace API - 后端补货决策计算
// 第一阶段: 仅暴露 simulate 接口 - 让前端能调后端跑
// 后续: 渐进迁移更多算法
//
// 当前: 前端仍在跑 simulate (旧逻辑) - 后端 simulate 是新的
//   两个并存 - 比对结果是否一致 = 信心建立
import { tenantScope } from '../middlewares/authenticate.js';
import { simulate } from '../services/simulate.js';

export default async function (app) {
  app.addHook('preHandler', app.authenticate);
  
  // POST /api/workspace/simulate
  // 入参: { sku, snapDate, edits, pipe }
  // 出参: { result, durationMs }
  // 用途: 前端用这个验证后端计算 = 前端计算
  app.post('/workspace/simulate', async (req, reply) => {
    const { sku, snapDate, edits, pipe } = req.body || {};
    
    if (!sku || !snapDate || !edits || !pipe) {
      return reply.code(400).send({ error: '缺少必须参数: sku/snapDate/edits/pipe' });
    }
    
    try {
      const t0 = Date.now();
      const result = simulate(sku, snapDate, edits, pipe);
      const durationMs = Date.now() - t0;
      
      // 不返回 函数引用 (qtyForDaysFn)
      const { qtyForDaysFn, ...rest } = result;
      
      return { result: rest, durationMs };
    } catch (e) {
      app.log.error({ error: e.message, stack: e.stack }, 'simulate failed');
      return reply.code(500).send({ error: 'simulate 失败: ' + e.message });
    }
  });
  
  // POST /api/workspace/simulate-batch
  // 入参: { skus: [{sku, edits}], snapDate, pipe }
  // 出参: { results: [{itemCode, result}], totalMs }
  // 用途: 批量场景 - 主表 同时算所有SKU
  app.post('/workspace/simulate-batch', async (req, reply) => {
    const { skus, snapDate, pipe } = req.body || {};
    
    if (!Array.isArray(skus) || !snapDate || !pipe) {
      return reply.code(400).send({ error: '参数错误' });
    }
    if (skus.length > 5000) {
      return reply.code(400).send({ error: 'skus 数量过多 (>5000)' });
    }
    
    const t0 = Date.now();
    const results = [];
    const errors = [];
    
    for (const item of skus) {
      try {
        const r = simulate(item.sku, snapDate, item.edits || {}, pipe);
        const { qtyForDaysFn, ...rest } = r;
        results.push({ 
          itemCode: item.sku.itemCode || item.sku.skuCode,
          result: rest,
        });
      } catch (e) {
        errors.push({ 
          itemCode: item.sku?.itemCode, 
          error: e.message,
        });
      }
    }
    
    return {
      results,
      errors,
      totalMs: Date.now() - t0,
      avgMs: skus.length > 0 ? Math.round((Date.now() - t0) / skus.length * 100) / 100 : 0,
    };
  });
  
  // GET /api/workspace/health - 验证后端 simulate 可用 (无需 token 也能查)
  app.get('/workspace/health', async () => {
    return {
      ok: true,
      service: 'workspace',
      simulate: 'available',
      ts: new Date().toISOString(),
    };
  });
}
