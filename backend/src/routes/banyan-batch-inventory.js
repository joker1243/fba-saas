// v0.8.0 part C: 大榕树批次库存管理
// 
// 业务方在「SKU 资料」→「大榕树库存」页面操作:
//   - 上传大榕树导出 xlsx (覆盖式快照)
//   - 查列表 / 单行编辑 / 删除
//
// 权限: admin / supervisor 可上传/编辑;  operator 只读

import { tenantScope, requireRole } from '../middlewares/authenticate.js';
import { parseBanyanExport, linkDispatchDates, importBanyanInventory } from '../services/banyanImporter.js';
import { gerpClient } from '../services/gerpClient.js';

export default async function banyanBatchInventoryRoutes(app) {
  const prisma = app.prisma;
  app.addHook('preHandler', app.authenticate);

  // ========================================================================
  // GET /api/banyan-batch-inventory  列表
  // ========================================================================
  app.get('/api/banyan-batch-inventory', async (request, reply) => {
    const tenantId = tenantScope(request);
    const { warehouseName, orderCode, batchNo, contractNo } = request.query || {};
    
    const where = { tenantId };
    if (warehouseName) where.warehouseName = warehouseName;
    if (orderCode) where.orderCode = { contains: orderCode };
    if (batchNo) where.batchNo = { contains: batchNo };
    if (contractNo) where.contractNo = { contains: contractNo };
    
    const rows = await prisma.banyanBatchInventory.findMany({
      where,
      orderBy: [
        { warehouseName: 'asc' },
        { arrivedAt: 'asc' },  // FIFO 显示顺序
        { batchNo: 'asc' },
      ],
    });
    
    return reply.send({ data: rows, total: rows.length });
  });

  // ========================================================================
  // POST /api/banyan-batch-inventory/import  上传大榕树 xlsx 覆盖式入库
  // ========================================================================
  app.post('/api/banyan-batch-inventory/import', { 
    preHandler: [requireRole(['admin', 'supervisor', 'superadmin'])],
  }, async (request, reply) => {
    const tenantId = tenantScope(request);
    const userId = request.user.id;
    const { warehouseName = '大榕树' } = request.query || {};
    
    // 接收 multipart 上传
    if (!request.isMultipart()) {
      return reply.code(400).send({ error: '需 multipart/form-data 上传 xlsx' });
    }
    
    const data = await request.file();
    if (!data) return reply.code(400).send({ error: '缺少 file 字段' });
    
    const buffer = await data.toBuffer();
    if (buffer.length > 20 * 1024 * 1024) {
      return reply.code(400).send({ error: 'xlsx 文件超过 20MB' });
    }
    
    // 解析
    let items;
    try {
      items = parseBanyanExport(buffer);
    } catch (e) {
      return reply.code(400).send({ error: '解析失败: ' + e.message });
    }
    
    if (items.length === 0) {
      return reply.code(400).send({ error: 'xlsx 没有有效数据行' });
    }
    
    // 关联 G+ 出运日期
    try {
      await linkDispatchDates(items, { gerpClient, prisma, tenantId, log: request.log });
    } catch (e) {
      request.log.error({ err: e.message }, '[banyan-import] G+ 关联失败, 跳过日期');
    }
    
    // 覆盖式入库
    const result = await importBanyanInventory(prisma, tenantId, warehouseName, items, userId);
    
    // 审计
    await prisma.auditLog.create({ data: {
      tenantId, userId, action: 'banyan_batch_inventory.import',
      detail: JSON.stringify({ 
        warehouseName, 
        rowCount: result.rowCount,
        contractMatched: result.contractMatched,
        contractMissed: result.contractMissed,
        importBatchId: result.importBatchId,
      }),
    }}).catch(() => {});
    
    return reply.send({
      ok: true,
      ...result,
      message: `导入成功: ${result.rowCount} 行 (${result.contractMatched} 个合同号关联到 G+ 出运日, ${result.contractMissed} 个未关联)`,
    });
  });

  // ========================================================================
  // PUT /api/banyan-batch-inventory/:id  编辑单行 (手填出运日 / 改备注 等)
  // ========================================================================
  app.put('/api/banyan-batch-inventory/:id', {
    preHandler: [requireRole(['admin', 'supervisor', 'superadmin'])],
  }, async (request, reply) => {
    const tenantId = tenantScope(request);
    const id = Number(request.params.id);
    const rec = await prisma.banyanBatchInventory.findFirst({ where: { id, tenantId } });
    if (!rec) return reply.code(404).send({ error: '记录不存在' });
    
    const allowed = ['remainingQty', 'arrivedAt', 'notes', 'boxQtyPerCarton', 'contractNo'];
    const data = {};
    for (const k of allowed) {
      if (request.body && request.body[k] !== undefined) {
        if (k === 'arrivedAt') {
          data[k] = request.body[k] ? new Date(request.body[k]) : null;
          data.dispatchDateSource = 'manual';  // 手填标识
        } else {
          data[k] = request.body[k];
        }
      }
    }
    if (Object.keys(data).length === 0) {
      return reply.code(400).send({ error: '没有可更新字段' });
    }
    
    const updated = await prisma.banyanBatchInventory.update({ where: { id }, data });
    
    await prisma.auditLog.create({ data: {
      tenantId, userId: request.user.id,
      action: 'banyan_batch_inventory.update',
      detail: JSON.stringify({ id, changes: data }),
    }}).catch(() => {});
    
    return reply.send({ ok: true, data: updated });
  });

  // ========================================================================
  // DELETE /api/banyan-batch-inventory/:id  删除单行
  // ========================================================================
  app.delete('/api/banyan-batch-inventory/:id', {
    preHandler: [requireRole(['admin', 'supervisor', 'superadmin'])],
  }, async (request, reply) => {
    const tenantId = tenantScope(request);
    const id = Number(request.params.id);
    const rec = await prisma.banyanBatchInventory.findFirst({ where: { id, tenantId } });
    if (!rec) return reply.code(404).send({ error: '记录不存在' });
    
    await prisma.banyanBatchInventory.delete({ where: { id } });
    
    await prisma.auditLog.create({ data: {
      tenantId, userId: request.user.id,
      action: 'banyan_batch_inventory.delete',
      detail: JSON.stringify({ id, batchNo: rec.batchNo, orderCode: rec.orderCode }),
    }}).catch(() => {});
    
    return reply.send({ ok: true });
  });
}
