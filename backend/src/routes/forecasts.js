// 月度预测路由 - 上传Excel / 下载模板 / 查询当前预测
// 业务规则: 混合模式 - 上传的覆盖, 未上传的用算法
import { tenantScope, requireRole } from '../middlewares/authenticate.js';
import { buildSkuDeptWhere } from '../middlewares/dataScope.js';
import XLSX from 'xlsx';

export default async function forecastsRoutes(app) {
  const { prisma } = app;
  app.addHook('preHandler', app.authenticate);

  // GET /api/forecasts - 取该租户所有手填的预测 (按部门过滤)
  app.get('/', async (request) => {
    const tenantId = tenantScope(request);
    const skuDeptWhere = await buildSkuDeptWhere(prisma, request.user);
    const forecasts = await prisma.forecast.findMany({
      where: { sku: { tenantId, ...skuDeptWhere } },
      include: { sku: { select: { skuCode: true } } },
      orderBy: { editedAt: 'desc' },
    });
    // 按 SKU code 聚合
    const map = {};
    for (const f of forecasts) {
      const code = f.sku.skuCode;
      if (!map[code]) map[code] = {};
      map[code][f.yearMonth] = {
        qty: Number(f.qty),
        source: f.source,
        editedBy: f.editedBy,
        editedAt: f.editedAt,
      };
    }
    return { forecasts: map, count: forecasts.length };
  });

  // POST /api/forecasts/template - 下载Excel模板
  // body: { months: ["2026-05","2026-06",...], includeAlgo: true }  
  // 返回模板二进制 (前端转blob下载)
  app.post('/template', async (request, reply) => {
    const tenantId = tenantScope(request);
    const { months = [], skuCodes = [] } = request.body || {};
    if (months.length === 0) return reply.code(400).send({ error: 'months 必须提供' });
    
    // 取该租户的SKU列表 (筛选可选)
    const where = { tenantId, isActive: true };
    if (skuCodes.length > 0) where.skuCode = { in: skuCodes };
    const skus = await prisma.sku.findMany({
      where,
      include: { owner: { select: { name: true } } },
      orderBy: { skuCode: 'asc' },
      take: 5000,
    });
    
    // 构建 sheet 数据
    const headers = ['SKU', 'ASIN', '产品名', '负责人', ...months];
    const data = [headers];
    for (const s of skus) {
      const row = [s.skuCode, s.asin || '', s.model || '', s.owner?.name || ''];
      // 月度列暂时留空, 用户填入实际值
      for (let i = 0; i < months.length; i++) row.push('');
      data.push(row);
    }
    
    const ws = XLSX.utils.aoa_to_sheet(data);
    // 设置列宽
    ws['!cols'] = [{ wch: 18 }, { wch: 14 }, { wch: 28 }, { wch: 12 }, ...months.map(() => ({ wch: 10 }))];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, '月度预测');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    
    reply.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    reply.header('Content-Disposition', 'attachment; filename="forecast_template.xlsx"');
    return reply.send(buf);
  });

  // POST /api/forecasts/upload - 上传Excel
  // body: { fileBase64: "..." }
  // 返回 { ok, updated, errors }
  app.post('/upload', async (request, reply) => {
    const tenantId = tenantScope(request);
    const userId = request.user.id;
    const { fileBase64 } = request.body || {};
    if (!fileBase64) return reply.code(400).send({ error: 'fileBase64 required' });
    
    try {
      const buf = Buffer.from(fileBase64, 'base64');
      const wb = XLSX.read(buf, { type: 'buffer' });
      const ws = wb.Sheets[wb.SheetNames[0]];
      if (!ws) return reply.code(400).send({ error: 'Excel无可用sheet' });
      const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
      if (rows.length < 2) return reply.code(400).send({ error: 'Excel无数据行' });
      
      // 第一行是表头, 解析月份列
      const headers = rows[0].map((h) => String(h || '').trim());
      const skuColIdx = headers.findIndex((h) => h === 'SKU' || h.toLowerCase() === 'sku');
      if (skuColIdx < 0) return reply.code(400).send({ error: '找不到 SKU 列' });
      
      // 月份列识别: "2026-05" 或 "5月" 或 "May"
      const monthCols = []; // [{idx, yearMonth}]
      const monthRegex = /^(\d{4})-(\d{1,2})$/;       // 2026-05
      const cnRegex = /^(\d{1,2})月$/;                  // 5月
      // 默认年份 = 当前年, 后续也支持 2026年5月 这种
      const defaultYear = new Date().getFullYear();
      for (let i = 0; i < headers.length; i++) {
        const h = headers[i];
        let m = h.match(monthRegex);
        if (m) {
          monthCols.push({ idx: i, yearMonth: `${m[1]}-${m[2].padStart(2, '0')}` });
          continue;
        }
        m = h.match(cnRegex);
        if (m) {
          monthCols.push({ idx: i, yearMonth: `${defaultYear}-${m[1].padStart(2, '0')}` });
        }
      }
      if (monthCols.length === 0) return reply.code(400).send({ error: '找不到月份列 (如 2026-05 或 5月)' });
      
      // 取出该租户所有SKU code → id 映射
      const skus = await prisma.sku.findMany({
        where: { tenantId, isActive: true },
        select: { id: true, skuCode: true },
      });
      const skuMap = Object.fromEntries(skus.map((s) => [s.skuCode, s.id]));
      // 检测当前 skus 表是否完全为空 (用于精确错误提示)
      const skusEmpty = skus.length === 0;
      
      // 处理数据行
      let updated = 0;
      const errors = [];
      const upsertOps = []; // 收集所有 upsert 用于批量
      const newSkuCodes = []; // 收集需要创建占位的SKU
      for (let r = 1; r < rows.length; r++) {
        const row = rows[r];
        const skuCode = String(row[skuColIdx] || '').trim();
        if (!skuCode) continue;
        let skuId = skuMap[skuCode];
        if (!skuId) {
          // SKU不存在 → 自动创建占位记录(用户上传 = 隐式声明该SKU应存在)
          // 同租户内, 用户认证过, 这是合理行为
          newSkuCodes.push({ skuCode, rowNum: r + 1 });
          continue;
        }
        for (const mc of monthCols) {
          const cell = row[mc.idx];
          if (cell === '' || cell == null) continue; // 留空 = 不覆盖
          const qty = Number(cell);
          if (isNaN(qty) || qty < 0) {
            errors.push(`第${r + 1}行 ${mc.yearMonth}: 值 "${cell}" 不是有效数字`);
            continue;
          }
          upsertOps.push({ skuId, yearMonth: mc.yearMonth, qty, userId });
        }
      }
      
      // 批量创建缺失的SKU占位 (asin/brand等留空, 等下次G+同步时补全)
      if (newSkuCodes.length > 0) {
        // 提示给用户的总结信息(分类)
        if (skusEmpty) {
          // 整个skus表都是空的 - 强烈建议先同步G+
          errors.push(`提示: 您的 SKU 库还是空的, 上传的 ${newSkuCodes.length} 个SKU 已自动创建占位记录, 但建议先同步G+ ERP 让基础信息(ASIN/品牌等)完整`);
        } else {
          // skus表有, 但部分新SKU不在 - 可能是Excel SKU打错
          errors.push(`第 ${newSkuCodes.slice(0, 3).map((x) => x.rowNum).join(',')}... 等 ${newSkuCodes.length} 个 SKU 在G+里不存在, 可能是SKU写错或G+里已下架. 已自动创建占位记录, 请检查`);
        }
        // 批量创建占位
        const BATCH = 100;
        for (let i = 0; i < newSkuCodes.length; i += BATCH) {
          const batch = newSkuCodes.slice(i, i + BATCH);
          await Promise.all(batch.map(async (item) => {
            try {
              const created = await prisma.sku.create({
                data: {
                  tenantId,
                  skuCode: item.skuCode,
                  marketplace: 'US',
                  boxQty: 1,
                  isActive: true,
                },
              });
              skuMap[item.skuCode] = created.id;
              // 然后处理这SKU的预测数据
              const dataRow = rows[item.rowNum - 1];
              for (const mc of monthCols) {
                const cell = dataRow[mc.idx];
                if (cell === '' || cell == null) continue;
                const qty = Number(cell);
                if (isNaN(qty) || qty < 0) continue;
                upsertOps.push({ skuId: created.id, yearMonth: mc.yearMonth, qty, userId });
              }
            } catch (e) {
              errors.push(`第${item.rowNum}行: 创建SKU "${item.skuCode}" 失败: ${e.message}`);
            }
          }));
        }
      }
      
      // 批量 upsert (分批)
      const BATCH = 100;
      for (let i = 0; i < upsertOps.length; i += BATCH) {
        const batch = upsertOps.slice(i, i + BATCH);
        await Promise.all(batch.map((op) => 
          prisma.forecast.upsert({
            where: { skuId_yearMonth: { skuId: op.skuId, yearMonth: op.yearMonth } },
            update: { qty: op.qty, source: 'excel', editedBy: op.userId, editedAt: new Date() },
            create: { skuId: op.skuId, yearMonth: op.yearMonth, qty: op.qty, source: 'excel', editedBy: op.userId },
          })
        ));
        updated += batch.length;
      }
      
      return { ok: true, updated, errors: errors.slice(0, 50), totalErrors: errors.length };
    } catch (e) {
      app.log.error(e);
      return reply.code(500).send({ error: '上传失败: ' + e.message });
    }
  });

  // DELETE /api/forecasts - 清空该租户所有手填预测 (回到算法)
  app.delete('/', { preHandler: requireRole(['admin', 'supervisor', 'superadmin']) }, async (request) => {
    const tenantId = tenantScope(request);
    const result = await prisma.forecast.deleteMany({
      where: { sku: { tenantId } },
    });
    return { ok: true, deleted: result.count };
  });
}
