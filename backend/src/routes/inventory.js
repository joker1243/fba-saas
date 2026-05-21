// 库存路由 - Excel上传 + 快照管理
import { tenantScope } from '../middlewares/authenticate.js';
import { parseWorkbook } from '../services/parser.js';
import XLSX from 'xlsx';

export default async function inventoryRoutes(app) {
  const { prisma } = app;
  app.addHook('preHandler', app.authenticate);

  // GET /api/inventory/snapshots - 列出该租户的所有快照
  app.get('/snapshots', async (request) => {
    const tenantId = tenantScope(request);
    const snapshots = await prisma.snapshot.findMany({
      where: { tenantId },
      orderBy: { snapDate: 'desc' },
      take: 100,
    });
    return { snapshots };
  });

  // GET /api/inventory/snapshots/:id - 获取快照下所有SKU库存记录
  app.get('/snapshots/:id', async (request, reply) => {
    const tenantId = tenantScope(request);
    const id = parseInt(request.params.id, 10);
    const snap = await prisma.snapshot.findFirst({
      where: { id, tenantId },
      include: {
        records: { include: { sku: true }, take: 2000 },
      },
    });
    if (!snap) return reply.code(404).send({ error: 'Snapshot not found' });
    return { snapshot: snap };
  });

  // POST /api/inventory/parse - 仅解析Excel不存储 (用于前端预览)
  // body: { fileBase64: "...", snapDate: "2026-04-29" }
  app.post('/parse', async (request, reply) => {
    const { fileBase64, snapDate } = request.body || {};
    if (!fileBase64) return reply.code(400).send({ error: 'fileBase64 required' });
    
    try {
      const buf = Buffer.from(fileBase64, 'base64');
      const wb = XLSX.read(buf, { type: 'buffer' });
      const rows = parseWorkbook(wb, snapDate);
      // 摘要返回, 不返回所有detail避免响应过大
      return {
        sheetCount: wb.SheetNames.length,
        rowCount: rows.length,
        marketplaces: Object.fromEntries(
          rows.reduce((m, r) => { m.set(r.marketplace, (m.get(r.marketplace) || 0) + 1); return m; }, new Map())
        ),
        sample: rows.slice(0, 3).map(r => ({
          itemCode: r.itemCode, asin: r.asin, marketplace: r.marketplace,
          fbaA: r.fbaA, whTot: r.whTot, boxQty: r.boxQty, a7: r.a7,
        })),
        // 完整数据可选返回(大文件慎用)
        rows: rows.length <= 1000 ? rows : null,
      };
    } catch (e) {
      app.log.error(e);
      return reply.code(400).send({ error: 'Parse failed: ' + e.message });
    }
  });

  // POST /api/inventory/upload - 解析Excel并存储为快照
  // body: { fileBase64: "...", snapDate: "2026-04-29", source: "excel_us" }
  app.post('/upload', async (request, reply) => {
    const tenantId = tenantScope(request);
    const userId = request.user.id;
    const { fileBase64, snapDate, source = 'excel' } = request.body || {};
    if (!fileBase64 || !snapDate) {
      return reply.code(400).send({ error: 'fileBase64, snapDate required' });
    }
    
    try {
      const buf = Buffer.from(fileBase64, 'base64');
      const wb = XLSX.read(buf, { type: 'buffer' });
      const rows = parseWorkbook(wb, snapDate);
      if (rows.length === 0) return reply.code(400).send({ error: 'Excel解析为空' });
      
      // 创建快照 + 库存记录(批量)
      const result = await prisma.$transaction(async (tx) => {
        const snap = await tx.snapshot.create({
          data: {
            tenantId,
            snapDate: new Date(snapDate),
            source,
            uploadedBy: userId,
            rowCount: rows.length,
          },
        });
        
        // 处理每个SKU: upsert到skus表, 然后插inventory_records
        const records = [];
        for (const r of rows) {
          const sku = await tx.sku.upsert({
            where: { tenantId_skuCode: { tenantId, skuCode: r.itemCode } },
            update: {
              asin: r.asin || undefined,
              fnsku: r.fnsku || undefined,
              model: r.model || undefined,
              prodClass: r.prodClass || undefined,
              brand: r.brand || undefined,
              marketplace: r.marketplace || 'US',
              boxQty: r.boxQty || 1,
              factory: r.factory || undefined,
            },
            create: {
              tenantId, skuCode: r.itemCode,
              asin: r.asin, fnsku: r.fnsku, model: r.model,
              prodClass: r.prodClass, brand: r.brand,
              marketplace: r.marketplace || 'US',
              boxQty: r.boxQty || 1, factory: r.factory,
            },
          });
          records.push({
            snapshotId: snap.id, skuId: sku.id,
            fbaA: r.fbaA || 0, fbaT: r.fbaT || 0, fbaI: r.fbaI || 0,
            owArrJson: JSON.stringify(r.owArr || []),
            whTot: r.whTot || 0,
            facRem: r.facRem || 0, inPTot: r.inPTot || 0,
            s7: 0, s30: r.mFcst || 0,
            a7: r.a7 || 0, a7_14: r.a7_14 || 0, a14_21: r.a14_21 || 0,
            monthlyInboundJson: JSON.stringify(r.monthlyInbound || {}),
            recQtyFromExcel: r.recQtyFromExcel || 0,
          });
        }
        // 批量插入(分批避免过大事务)
        const BATCH = 200;
        for (let i = 0; i < records.length; i += BATCH) {
          await tx.inventoryRecord.createMany({ data: records.slice(i, i + BATCH) });
        }
        return snap;
      }, { timeout: 60000 });
      
      return { snapshot: result, rowCount: rows.length };
    } catch (e) {
      app.log.error(e);
      return reply.code(500).send({ error: 'Upload failed: ' + e.message });
    }
  });
}
