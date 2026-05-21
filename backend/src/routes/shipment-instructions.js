// v0.8.0 part C: 发货指令归档系统主路由
//
// API:
//   POST   /api/shipment-instructions             创建 draft (上传 CSV+PDF 解析)
//   GET    /api/shipment-instructions             列表 (按 status/warehouse 过滤)
//   GET    /api/shipment-instructions/:id         详情 + items
//   PUT    /api/shipment-instructions/:id         改 draft 元数据
//   PUT    /api/shipment-instructions/:id/items/:itemId  改单行
//   POST   /api/shipment-instructions/:id/render  预览渲染
//   POST   /api/shipment-instructions/:id/confirm 冻结归档
//   GET    /api/shipment-instructions/:id/download/:kind  下载文件
//                kind = xlsx / pdf-zip / csv / pdf-original
//   POST   /api/shipment-instructions/:id/clone   克隆 confirmed 为新 draft
//   DELETE /api/shipment-instructions/:id         删除 draft
//
// 冻结机制: status='confirmed' 后, 所有 PUT/DELETE 返 403
// 部门权限: 仅看部门内 SKU 涉及的指令

import { randomUUID } from 'node:crypto';
import JSZip from 'jszip';
import { tenantScope, requireRole } from '../middlewares/authenticate.js';
import { parseAmazonShipmentCsv, buildBoxIndex } from '../services/csvParser.js';
import { indexPdfBoxes, splitPdfBySkuAndShipment, sanitizeFilename } from '../services/pdfSplitter.js';
import { parseShipToFromPdf } from '../services/amazonPdfParser.js';
import { 
  renderXlsxWithTemplate, renderBanyanImportTemplate, 
  renderXlsxFromScratch, compressBoxNumbers, 
} from '../services/xlsxRenderer.js';
import { sortBatchesFifo, allocateFifoLtl, allocateFifoUps } from '../services/fifoAllocator.js';

export default async function shipmentInstructionRoutes(app) {
  const prisma = app.prisma;
  app.addHook('preHandler', app.authenticate);

  // ============== 工具 ==============
  
  /**
   * 找业务方上传的模板 - 大小写不敏感 + 忽略 空格/破折号/下划线
   * 命名规范: "{warehouseName}-{shipMode}" 例如 "未半-LTL"
   * 大榕树导入模板: "{warehouseName}-{shipMode}-import" 例如 "大榕树-LTL-import"
   */
  async function findTemplate(tenantId, warehouseName, shipMode, isImport = false) {
    const templates = await prisma.shipmentTemplate.findMany({
      where: { tenantId },
    });
    if (templates.length === 0) return null;
    
    // 标准化: 大小写 + 去除分隔符 + 去除常见的"模板"等后缀
    const norm = s => String(s || '')
      .toLowerCase()
      .replace(/[-\s_]+/g, '')
      .replace(/模板|template|发货指令|发货|指令/g, '');
    
    const wantKey = isImport 
      ? `${warehouseName}-${shipMode}-import`
      : `${warehouseName}-${shipMode}`;
    const wantNorm = norm(wantKey);
    
    // 1. 精确匹配 (标准化后)
    let tpl = templates.find(t => norm(t.warehouseMatch) === wantNorm);
    if (tpl) return tpl;
    
    // 2. 未办/未班/etc → 未半 别名兼容
    const aliasMap = { '未半': ['未办', '未班', '维半', 'weiban'] };
    const aliases = aliasMap[warehouseName] || [];
    for (const alias of aliases) {
      const aliasKey = isImport ? `${alias}-${shipMode}-import` : `${alias}-${shipMode}`;
      tpl = templates.find(t => norm(t.warehouseMatch) === norm(aliasKey));
      if (tpl) return tpl;
    }
    
    // 3. 模糊兜底: warehouseMatch 含 warehouseName + shipMode (大小写不敏感)
    const warehouseNorm = norm(warehouseName);
    const shipModeNorm = shipMode.toLowerCase();
    const importFlag = isImport;
    
    const candidates = templates.filter(t => {
      const m = norm(t.warehouseMatch);
      const matchWh = m.includes(warehouseNorm) 
        || aliases.some(a => m.includes(norm(a)));
      if (!matchWh) return false;
      const hasImport = /import|导入/.test(m);
      if (importFlag !== hasImport) return false;
      // shipMode 匹配 (放宽: 没含 ltl 也没含 ups 时, 默认 LTL)
      const hasLtl = m.includes('ltl');
      const hasUps = m.includes('ups');
      if (shipModeNorm === 'ltl') {
        return hasLtl || (!hasLtl && !hasUps);  // 含 LTL 或都不含 → 默认 LTL
      }
      return hasUps;
    });
    
    if (candidates.length === 1) return candidates[0];
    if (candidates.length > 1) {
      // 多候选: 优先精确匹配 shipMode 的
      const withMode = candidates.find(t => norm(t.warehouseMatch).includes(shipModeNorm));
      if (withMode) return withMode;
      return candidates[0];
    }
    
    return null;
  }
  
  async function requireDraft(request, reply) {
    const id = Number(request.params.id);
    const tenantId = tenantScope(request);
    const rec = await prisma.shipmentInstruction.findFirst({ where: { id, tenantId } });
    if (!rec) {
      reply.code(404).send({ error: '发货指令不存在' });
      return null;
    }
    if (rec.status === 'confirmed') {
      reply.code(403).send({ 
        error: `该发货指令已冻结于 ${rec.confirmedAt} 不可修改。如需更改请点"克隆"创建新单`,
      });
      return null;
    }
    return rec;
  }
  
  // ============== POST /api/shipment-instructions (创建 draft + 解析 CSV+PDF) ==============
  app.post('/api/shipment-instructions', async (request, reply) => {
    const tenantId = tenantScope(request);
    const userId = request.user.id;
    
    if (!request.isMultipart()) {
      return reply.code(400).send({ error: '需要 multipart/form-data 上传' });
    }
    
    // 收集所有上传文件
    const files = [];
    const fields = {};
    for await (const part of request.parts()) {
      if (part.type === 'file') {
        const buffer = await part.toBuffer();
        files.push({
          fieldname: part.fieldname,
          filename: part.filename,
          mimetype: part.mimetype,
          buffer,
        });
      } else {
        fields[part.fieldname] = part.value;
      }
    }
    
    // 参数
    let warehouseName = (fields.warehouseName || '').trim();
    // v0.8.0 修复 #11: 仓名规范化 (业务方截图发现 "未办"→实际"未半"的同音错字)
    const WAREHOUSE_ALIASES = {
      '未办': '未半', '未班': '未半', '维半': '未半',
      'WeiBan': '未半', 'weiban': '未半',
      '九方悦信': '九方', 'JiuFang': '九方',
      'DaRongShu': '大榕树', '榕树': '大榕树',
    };
    if (WAREHOUSE_ALIASES[warehouseName]) {
      request.log.info({ original: warehouseName, normalized: WAREHOUSE_ALIASES[warehouseName] }, 
        '[shipment-instruction] 海外仓名规范化');
      warehouseName = WAREHOUSE_ALIASES[warehouseName];
    }
    
    const shipMode = (fields.shipMode || 'LTL').toUpperCase();
    const shipDate = fields.shipDate || new Date().toISOString().substring(0, 10);
    const waybillPrefix = fields.waybillPrefix || '';
    const notes = fields.notes || null;
    
    if (!warehouseName) return reply.code(400).send({ error: '缺少 warehouseName' });
    if (!['LTL', 'UPS'].includes(shipMode)) return reply.code(400).send({ error: 'shipMode 必须 LTL 或 UPS' });
    
    // 分类 CSV / PDF
    const csvFiles = files.filter(f => /\.csv$/i.test(f.filename));
    const pdfFiles = files.filter(f => /\.pdf$/i.test(f.filename));
    
    if (csvFiles.length === 0 || pdfFiles.length === 0) {
      return reply.code(400).send({ error: '需要至少 1 个 CSV + 1 个 PDF' });
    }
    
    // 解析每个 CSV
    const csvResults = [];
    for (const csvFile of csvFiles) {
      try {
        const r = parseAmazonShipmentCsv(csvFile.buffer);
        r._fileName = csvFile.filename;
        r._buffer = csvFile.buffer;
        csvResults.push(r);
      } catch (e) {
        return reply.code(400).send({ error: `CSV 解析失败 ${csvFile.filename}: ${e.message}` });
      }
    }
    
    // 配对 PDF (按 shipmentId)
    const pdfByShipment = {};
    for (const pdfFile of pdfFiles) {
      const m = pdfFile.filename.match(/(FBA\w{8,})/);
      if (m) pdfByShipment[m[1]] = pdfFile;
    }
    
    // 索引每个 PDF 的箱号
    const pdfIndexes = {};
    const pdfBuffers = {};
    for (const csv of csvResults) {
      const pdfFile = pdfByShipment[csv.shipmentId];
      if (!pdfFile) {
        return reply.code(400).send({ error: `未找到 ${csv.shipmentId} 对应的 PDF (文件名应含此货件号)` });
      }
      const { index } = await indexPdfBoxes(pdfFile.buffer, csv.shipmentId);
      pdfIndexes[csv.shipmentId] = index;
      pdfBuffers[csv.shipmentId] = pdfFile.buffer;
      
      // 解析 SHIP TO 地址 (用于九方等需要的)
      try {
        const addr = await parseShipToFromPdf(pdfFile.buffer);
        if (addr && addr.fullAddress) {
          csv._toFbaAddress = addr.fullAddress;
        }
      } catch (e) {
        request.log.warn({ err: e.message }, `[shipment-instruction] PDF 地址解析失败 ${csv.shipmentId}`);
      }
    }
    
    // 拉 sku_base_info 给 orderCode/brand
    const allSkus = [...new Set(csvResults.flatMap(r => r.items.map(it => it.sku)))];
    const skuBaseInfos = await prisma.skuBaseInfo.findMany({
      where: { tenantId, sku: { in: allSkus } },
    });
    const skuInfoMap = Object.fromEntries(skuBaseInfos.map(s => [s.sku, s]));
    
    // 创建主表 + 子表
    const instruction = await prisma.shipmentInstruction.create({ data: {
      tenantId,
      shipmentIds: csvResults.map(r => r.shipmentId),
      shipDate: new Date(shipDate),
      shipMode,
      waybillPrefix: waybillPrefix || null,
      notes,
      csvFileCount: csvFiles.length,
      pdfFileCount: pdfFiles.length,
      totalBoxes: csvResults.reduce((a, r) => a + r.totalBoxes, 0),
      totalItems: csvResults.reduce((a, r) => a + r.totalItems, 0),
      warehouses: [warehouseName],
      status: 'draft',
      createdBy: userId,
    }});
    
    // 写 InstructionItem (每个 SKU × 货件一行)
    let rowOrder = 0;
    const itemsToCreate = [];
    csvResults.forEach((csv, csvIdx) => {
      const waybillNo = waybillPrefix ? `${waybillPrefix}-${csvIdx + 1}` : '';
      
      csv.items.forEach(it => {
        const info = skuInfoMap[it.sku];
        itemsToCreate.push({
          instructionId: instruction.id,
          amazonShipmentId: csv.shipmentId,
          toFbaWarehouse: csv.toFbaWarehouse,
          toFbaAddress: csv._toFbaAddress || null,
          waybillNo,
          warehouseName,
          warehouseCode: null,  // 业务方在 Step 3 填或导入大榕树时填
          internalSku: it.sku,
          orderCode: info ? info.orderCode : it.sku,
          brand: info ? info.brandCode : null,
          fnsku: it.fnsku,
          asin: it.asin,
          contractNo: null,  // 业务方在 Step 3 填或 FIFO 算
          containerNo: null,
          batchNo: null,
          boxCount: it.boxCount,
          itemCount: it.itemCount,
          boxQtyPerCarton: it.boxQty,
          boxNumbers: it.boxNumbers,
          rowOrder: rowOrder++,
        });
      });
    });
    
    await prisma.instructionItem.createMany({ data: itemsToCreate });
    
    // 存原始文件
    const fileRecords = [];
    for (const csv of csvResults) {
      fileRecords.push({
        instructionId: instruction.id,
        fileType: 'csv',
        shipmentId: csv.shipmentId,
        fileName: csv._fileName,
        fileSize: csv._buffer.length,
        fileBlob: csv._buffer,
      });
    }
    for (const [shipmentId, buffer] of Object.entries(pdfBuffers)) {
      const fileName = pdfByShipment[shipmentId].filename;
      fileRecords.push({
        instructionId: instruction.id,
        fileType: 'pdf_original',
        shipmentId,
        fileName,
        fileSize: buffer.length,
        fileBlob: buffer,
      });
    }
    // 分批插入避免单条 SQL 过大
    for (let i = 0; i < fileRecords.length; i++) {
      await prisma.shipmentInstructionFile.create({ data: fileRecords[i] });
    }
    
    await prisma.auditLog.create({ data: {
      tenantId, userId, action: 'shipment_instruction.create',
      detail: JSON.stringify({ 
        id: instruction.id, warehouseName, shipMode, 
        shipmentIds: csvResults.map(r => r.shipmentId),
        totalBoxes: instruction.totalBoxes,
      }),
    }}).catch(() => {});
    
    return reply.send({ 
      ok: true,
      id: instruction.id,
      shipmentIds: csvResults.map(r => r.shipmentId),
      totalBoxes: instruction.totalBoxes,
      totalItems: instruction.totalItems,
      itemCount: itemsToCreate.length,
      message: '草稿创建成功',
    });
  });
  
  // ============== GET /api/shipment-instructions (列表) ==============
  app.get('/api/shipment-instructions', async (request, reply) => {
    const tenantId = tenantScope(request);
    const { status, warehouseName, fromDate, toDate } = request.query || {};
    
    const where = { tenantId };
    if (status) where.status = status;
    if (fromDate || toDate) {
      where.shipDate = {};
      if (fromDate) where.shipDate.gte = new Date(fromDate);
      if (toDate) where.shipDate.lte = new Date(toDate);
    }
    
    const rows = await prisma.shipmentInstruction.findMany({
      where,
      orderBy: [{ shipDate: 'desc' }, { id: 'desc' }],
      select: {
        id: true, shipmentIds: true, shipDate: true, shipMode: true,
        waybillPrefix: true, totalBoxes: true, totalItems: true,
        warehouses: true, status: true, confirmedAt: true,
        csvFileCount: true, pdfFileCount: true,
        createdAt: true, createdBy: true,
      },
    });
    
    return reply.send({ data: rows, total: rows.length });
  });
  
  // ============== GET /api/shipment-instructions/:id (详情) ==============
  app.get('/api/shipment-instructions/:id', async (request, reply) => {
    const tenantId = tenantScope(request);
    const id = Number(request.params.id);
    const rec = await prisma.shipmentInstruction.findFirst({
      where: { id, tenantId },
      include: { 
        items: { orderBy: { rowOrder: 'asc' } },
      },
    });
    if (!rec) return reply.code(404).send({ error: '不存在' });
    
    // 列出 files (不返回 blob, 只返回 metadata)
    const files = await prisma.shipmentInstructionFile.findMany({
      where: { instructionId: id },
      select: { id: true, fileType: true, fileName: true, fileSize: true, 
                shipmentId: true, sku: true, warehouseName: true, createdAt: true },
    });
    
    return reply.send({ data: rec, files });
  });
  
  // ============== PUT /api/shipment-instructions/:id (改 draft 元数据) ==============
  app.put('/api/shipment-instructions/:id', async (request, reply) => {
    const rec = await requireDraft(request, reply);
    if (!rec) return;
    
    const allowed = ['shipDate', 'waybillPrefix', 'notes'];
    const data = {};
    for (const k of allowed) {
      if (request.body && request.body[k] !== undefined) {
        data[k] = k === 'shipDate' ? new Date(request.body[k]) : request.body[k];
      }
    }
    if (Object.keys(data).length === 0) return reply.code(400).send({ error: '没有可更新字段' });
    
    const updated = await prisma.shipmentInstruction.update({ where: { id: rec.id }, data });
    return reply.send({ ok: true, data: updated });
  });
  
  // ============== PUT /api/shipment-instructions/:id/items/:itemId (改单行) ==============
  app.put('/api/shipment-instructions/:id/items/:itemId', async (request, reply) => {
    const rec = await requireDraft(request, reply);
    if (!rec) return;
    
    const itemId = Number(request.params.itemId);
    const item = await prisma.instructionItem.findFirst({ 
      where: { id: itemId, instructionId: rec.id } 
    });
    if (!item) return reply.code(404).send({ error: 'item 不存在' });
    
    const allowed = [
      'contractNo', 'containerNo', 'batchNo', 'warehouseCode',
      'boxCount', 'itemCount', 'boxQtyPerCarton',
      'orderCode', 'brand', 'fnsku', 'newFnsku', 'palletCount',
      'toFbaAddress', 'shopCode', 'operationDesc', 'packingReq',
      'shipChannel', 'remark', 'waybillNo',
    ];
    const data = {};
    for (const k of allowed) {
      if (request.body && request.body[k] !== undefined) data[k] = request.body[k];
    }
    if (Object.keys(data).length === 0) return reply.code(400).send({ error: '没有可更新字段' });
    
    const updated = await prisma.instructionItem.update({ where: { id: itemId }, data });
    return reply.send({ ok: true, data: updated });
  });
  
  // ============== POST /:id/batch-fill (批量填字段, 按 SKU 映射) ==============
  // 业务方填一份 {orderCode: {contractNo, containerNo, batchNo}} 映射, 系统批量应用到所有匹配行
  // 解决: G+ 拉不到"已完成"调拨批次, 业务方需手填的场景
  app.post('/api/shipment-instructions/:id/batch-fill', async (request, reply) => {
    const rec = await requireDraft(request, reply);
    if (!rec) return;
    
    const { mappings } = request.body || {};
    if (!mappings || typeof mappings !== 'object') {
      return reply.code(400).send({ error: '缺少 mappings 字段 (格式: {orderCode: {contractNo, containerNo?, batchNo?}})' });
    }
    
    const items = await prisma.instructionItem.findMany({
      where: { instructionId: rec.id }, orderBy: { rowOrder: 'asc' }
    });
    
    let updated = 0;
    let skipped = 0;
    const unmatchedSkus = [];
    
    await prisma.$transaction(async (tx) => {
      for (const it of items) {
        const m = mappings[it.orderCode] || mappings[it.internalSku];
        if (!m) {
          if (!unmatchedSkus.includes(it.orderCode || it.internalSku)) {
            unmatchedSkus.push(it.orderCode || it.internalSku);
          }
          skipped++;
          continue;
        }
        const data = {};
        if (m.contractNo !== undefined) data.contractNo = m.contractNo || null;
        if (m.containerNo !== undefined) data.containerNo = m.containerNo || null;
        if (m.batchNo !== undefined) data.batchNo = m.batchNo || null;
        if (Object.keys(data).length === 0) { skipped++; continue; }
        await tx.instructionItem.update({ where: { id: it.id }, data });
        updated++;
      }
    });
    
    await prisma.auditLog.create({ data: {
      tenantId: rec.tenantId, userId: request.user.id,
      action: 'shipment_instruction.batch_fill',
      detail: JSON.stringify({ id: rec.id, updated, skipped, mappingCount: Object.keys(mappings).length }),
    }}).catch(() => {});
    
    return reply.send({
      ok: true,
      updated, skipped, unmatchedSkus,
      message: `已应用到 ${updated} 行${skipped > 0 ? `, ${skipped} 行没匹配的 SKU 跳过` : ''}`,
    });
  });
  
  // ============== POST /:id/auto-fifo (自动按 FIFO 填合同号/批次号) ==============
  // 大榕树: 用 banyan_batch_inventory 表的批次按出运日 FIFO
  // 未半/九方: 用最新 snapshot 里的 owBatches (contractNo) 按 arriveDate FIFO
  app.post('/api/shipment-instructions/:id/auto-fifo', async (request, reply) => {
    const rec = await requireDraft(request, reply);
    if (!rec) return;
    
    const tenantId = tenantScope(request);
    const warehouseName = rec.warehouses[0] || '';
    const isBanyan = warehouseName.includes('大榕树');
    
    const items = await prisma.instructionItem.findMany({
      where: { instructionId: rec.id }, orderBy: { rowOrder: 'asc' }
    });
    
    // 按 SKU(海外仓 orderCode) 聚合需求 - 业务方明确: FIFO 用 SKU(海外仓), 不用内部 SKU
    // 修复 v0.8.0 stageE-hotfix6: 未半/九方/大榕树统一用 orderCode (CSV 里的内部 SKU 是 POL-PLF-INTA-3OZ-2PACK, 
    //                              G+/海外仓里实际是 POL-PLF-INTA-2PACK)
    const skus = [...new Set(items.map(it => it.orderCode).filter(Boolean))];
    if (skus.length === 0) return reply.send({ ok: false, error: '没有可处理的 SKU (orderCode 全空 - 业务方需先维护 sku_base_info)' });
    
    let allocResults = {};  // { sku: [...allocations] }
    let unmatchedSkus = [];
    
    if (isBanyan) {
      // 大榕树: 拉 banyan_batch_inventory 按 SKU
      const batches = await prisma.banyanBatchInventory.findMany({
        where: { tenantId, warehouseName: '大榕树', orderCode: { in: skus }, remainingQty: { gt: 0 } },
      });
      
      // 按 SKU 分组
      const bySku = {};
      for (const b of batches) {
        if (!bySku[b.orderCode]) bySku[b.orderCode] = [];
        bySku[b.orderCode].push({
          batchNo: b.batchNo,
          contractNo: b.contractNo,
          remainingQty: b.remainingQty,
          arrivedAt: b.arrivedAt,
        });
      }
      
      // 按 SKU 做 LTL/UPS 拆分
      for (const sku of skus) {
        const skuItems = items.filter(it => it.orderCode === sku);
        if (skuItems.length === 0) continue;
        
        const sortedBatches = sortBatchesFifo(bySku[sku] || []);
        if (sortedBatches.length === 0) { unmatchedSkus.push(sku); continue; }
        
        const boxQty = skuItems[0].boxQtyPerCarton || 1;
        const isUps = rec.shipMode === 'UPS';
        
        if (isUps) {
          // UPS: 跨货件聚合
          const demand = {
            sku, boxQtyPerCarton: boxQty,
            byShipment: {},
          };
          for (const it of skuItems) {
            demand.byShipment[it.amazonShipmentId] = {
              boxes: it.boxCount, items: it.itemCount,
              boxNumbers: Array.isArray(it.boxNumbers) ? it.boxNumbers : [],
            };
          }
          // 大榕树 UPS 按件数计算
          allocResults[sku] = allocateFifoUps(demand, sortedBatches, { unit: 'piece', strictRemaining: false });
        } else {
          // LTL: 按货件 + 批次
          const demand = {
            sku, boxQtyPerCarton: boxQty,
            byShipment: {},
          };
          for (const it of skuItems) {
            demand.byShipment[it.amazonShipmentId] = {
              boxes: it.boxCount, items: it.itemCount,
              boxNumbers: Array.isArray(it.boxNumbers) ? it.boxNumbers : [],
              toFbaWarehouse: it.toFbaWarehouse,
            };
          }
          allocResults[sku] = allocateFifoLtl(demand, sortedBatches, { unit: 'box', strictRemaining: false });
        }
      }
    } else {
      // 未半/九方: 拉最新 snapshot 找 owBatches (contractNo)
      const latestSnapshot = await prisma.snapshot.findFirst({
        where: { tenantId }, orderBy: { createdAt: 'desc' },
      });
      
      if (!latestSnapshot) {
        return reply.code(400).send({ error: '没有可用 snapshot, 无法 FIFO (需先 G+ 同步)' });
      }
      
      // 拉 snapshot_row 按 SKU
      const snapRows = await prisma.snapshotRow.findMany({
        where: { snapshotId: latestSnapshot.id, tenantId, sku: { in: skus } },
        select: { sku: true, fullData: true },
      });
      
      const bySkuBatches = {};
      let totalCandidates = 0;
      let matchedByWarehouse = 0;
      const diagSamples = [];  // 收集前 3 个不匹配样本用于日志
      
      for (const r of snapRows) {
        const base = r.fullData;
        if (!base || !Array.isArray(base.transferBatches)) continue;
        
        // hotfix10: 用 arrivedQty 兜底 qty (已到货批次 inboundQty>0 也算)
        const allBatches = base.transferBatches
          .filter(b => b.contractNo)
          .filter(b => (b.arrivedQty || 0) > 0 || (b.qty || 0) > 0)
          .map(b => ({ ...b, _avail: (b.arrivedQty || b.qty || 0) }));
        totalCandidates += allBatches.length;
        
        if (diagSamples.length < 3 && allBatches.length > 0) {
          diagSamples.push({ sku: r.sku, samples: allBatches.slice(0, 3).map(b => ({ to: b.to, type: b.type, qty: b.qty, arrivedQty: b.arrivedQty, contractNo: b.contractNo })) });
        }
        
        const whNormalized = warehouseName.toLowerCase();
        const whAliases = warehouseName === '未半' ? ['weiban', 'wei ban', '未办', '未班'] : [];
        
        const batches = allBatches.filter(b => {
          if (b.to) {
            const toLower = String(b.to).toLowerCase();
            if (toLower.includes(whNormalized)) return true;
            for (const alias of whAliases) {
              if (toLower.includes(alias)) return true;
            }
            return false;
          }
          if (b.type === 'dom2ow' || b.type === 'ow2ow') return true;
          return false;
        }).map(b => ({
          batchNo: b.contractNo,
          contractNo: b.contractNo,
          remainingQty: b._avail,
          arrivedAt: b.realExpectArrival || b.deliveryDate || null,
          _to: b.to,
        }));
        
        if (batches.length > 0) {
          matchedByWarehouse += batches.length;
          bySkuBatches[r.sku] = batches;
        }
      }
      
      request.log.info({
        snapshotId: latestSnapshot.id,
        skusInDemand: skus.length,
        skusInSnapshot: snapRows.length,
        totalCandidates,
        matchedByWarehouse,
        warehouseFilter: warehouseName,
        diagSamples,
      }, '[auto-fifo] 批次过滤诊断');
      
      for (const sku of skus) {
        const skuItems = items.filter(it => it.orderCode === sku);
        if (skuItems.length === 0) continue;
        
        const sortedBatches = sortBatchesFifo(bySkuBatches[sku] || []);
        if (sortedBatches.length === 0) { unmatchedSkus.push(sku); continue; }
        
        const boxQty = skuItems[0].boxQtyPerCarton || 1;
        const isUps = rec.shipMode === 'UPS';
        const demand = { sku, boxQtyPerCarton: boxQty, byShipment: {} };
        for (const it of skuItems) {
          demand.byShipment[it.amazonShipmentId] = {
            boxes: it.boxCount, items: it.itemCount,
            boxNumbers: Array.isArray(it.boxNumbers) ? it.boxNumbers : [],
            toFbaWarehouse: it.toFbaWarehouse,
          };
        }
        allocResults[sku] = isUps
          ? allocateFifoUps(demand, sortedBatches, { unit: 'box', strictRemaining: false })
          : allocateFifoLtl(demand, sortedBatches, { unit: 'box', strictRemaining: false });
      }
    }
    
    // 把 alloc 结果写回 items
    // 关键: 一个 SKU 可能拆成多个批次行 → 需要 DELETE 旧 items + CREATE 新 items
    const newItemsByRowOrder = [];
    let newRowOrder = 0;
    
    for (const orig of items) {
      const skuKey = orig.orderCode;  // hotfix6: 统一用 orderCode
      const allocs = allocResults[skuKey] || [];
      const matched = allocs.filter(a => a.shipmentId === orig.amazonShipmentId || (rec.shipMode === 'UPS'));
      
      if (matched.length === 0) {
        // 无 alloc, 保留原行
        newItemsByRowOrder.push({ ...orig, rowOrder: newRowOrder++ });
        continue;
      }
      
      // 替换为 alloc 后的多行
      for (const a of matched) {
        if (rec.shipMode === 'UPS' && a.shipmentIds && !a.shipmentIds.includes(orig.amazonShipmentId)) continue;
        newItemsByRowOrder.push({
          ...orig,
          contractNo: a.contractNo,
          batchNo: a.batchNo,
          boxCount: a.boxCount,
          itemCount: a.itemCount,
          boxNumbers: a.boxNumbers || orig.boxNumbers,
          rowOrder: newRowOrder++,
        });
      }
      
      // UPS 一次写完所有 alloc 就停 (避免每个货件都重写一次)
      if (rec.shipMode === 'UPS') {
        allocResults[skuKey] = [];  // 标记已用
      }
    }
    
    // 应用更改 (事务)
    await prisma.$transaction(async (tx) => {
      await tx.instructionItem.deleteMany({ where: { instructionId: rec.id } });
      const dataToInsert = newItemsByRowOrder.map(it => {
        const { id, ...rest } = it;
        return rest;
      });
      // chunks of 50 to avoid prepared stmt limit
      for (let i = 0; i < dataToInsert.length; i += 50) {
        await tx.instructionItem.createMany({ data: dataToInsert.slice(i, i + 50) });
      }
    }, { timeout: 30000 });
    
    return reply.send({
      ok: true,
      rowsBeforeFifo: items.length,
      rowsAfterFifo: newItemsByRowOrder.length,
      unmatchedSkus,
      message: unmatchedSkus.length > 0
        ? `FIFO 已应用 (${newItemsByRowOrder.length} 行)。⚠ ${unmatchedSkus.length} 个 SKU 没找到批次数据,保留原行 - 业务方可手动编辑`
        : `FIFO 已应用 (${newItemsByRowOrder.length} 行)`,
    });
  });
  
  // ============== POST /api/shipment-instructions/:id/render (预览渲染) ==============
  app.post('/api/shipment-instructions/:id/render', async (request, reply) => {
    const tenantId = tenantScope(request);
    const id = Number(request.params.id);
    const rec = await prisma.shipmentInstruction.findFirst({
      where: { id, tenantId },
      include: { items: { orderBy: { rowOrder: 'asc' } } },
    });
    if (!rec) return reply.code(404).send({ error: '不存在' });
    
    const warehouseName = rec.warehouses[0] || '';
    const isImportNeeded = warehouseName.includes('大榕树');
    
    // 大榕树需要 2 个 xlsx (发货指令 + 导入模板) - 用 ?type=import 查询参数切换
    const wantImport = request.query?.type === 'import';
    
    const tpl = await findTemplate(tenantId, warehouseName, rec.shipMode, wantImport);
    
    if (!tpl) {
      request.log.warn({ warehouseName, shipMode: rec.shipMode, wantImport }, 
        '[render] 找不到匹配模板, 用兜底生成');
    }
    
    const ctx = { 
      shipDate: rec.shipDate, 
      shipMode: rec.shipMode,
      waybillPrefix: rec.waybillPrefix,
      shipmentList: rec.shipmentIds,
    };
    
    let xlsxBuffer;
    if (tpl && wantImport) {
      xlsxBuffer = renderBanyanImportTemplate(tpl.fileBlob, rec.items, ctx);
    } else if (tpl) {
      xlsxBuffer = renderXlsxWithTemplate(tpl.fileBlob, rec.items, ctx);
    } else {
      xlsxBuffer = renderXlsxFromScratch(rec.items, ctx);
    }
    
    reply.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    const suffix = wantImport ? '_import' : '_shipment';
    const cnName = `${warehouseName}_${rec.shipMode}${wantImport ? '_导入模板' : '_发货指令'}.xlsx`;
    reply.header('Content-Disposition', 
      `attachment; filename="instruction_${rec.id}${suffix}.xlsx"; filename*=UTF-8''${encodeURIComponent(cnName)}`);
    return reply.send(xlsxBuffer);
  });
  
  // ============== POST /api/shipment-instructions/:id/confirm (冻结归档) ==============
  app.post('/api/shipment-instructions/:id/confirm', async (request, reply) => {
    const rec = await requireDraft(request, reply);
    if (!rec) return;
    
    const tenantId = tenantScope(request);
    
    // 拉 items + 原始 PDF
    const items = await prisma.instructionItem.findMany({ 
      where: { instructionId: rec.id }, 
      orderBy: { rowOrder: 'asc' },
    });
    const pdfFiles = await prisma.shipmentInstructionFile.findMany({
      where: { instructionId: rec.id, fileType: 'pdf_original' },
    });
    const pdfBuffers = Object.fromEntries(pdfFiles.map(f => [f.shipmentId, f.fileBlob]));
    
    // 重新索引 PDF (因为没存索引)
    const sources = [];
    for (const f of pdfFiles) {
      const { index } = await indexPdfBoxes(f.fileBlob, f.shipmentId);
      sources.push({ pdfBuffer: f.fileBlob, shipmentId: f.shipmentId, pageIndex: index });
    }
    
    // 拆 PDF (按 SKU × 货件)
    const demands = items.map(it => ({
      sku: it.orderCode || it.internalSku,
      shipmentId: it.amazonShipmentId,
      boxNumbers: Array.isArray(it.boxNumbers) ? it.boxNumbers : [],
      shipMode: rec.shipMode,
    }));
    
    const splitPdfs = await splitPdfBySkuAndShipment(sources, demands);
    
    // 渲染 xlsx
    const warehouseName = rec.warehouses[0] || '';
    const isBanyan = warehouseName.includes('大榕树');
    
    const ctx = { 
      shipDate: rec.shipDate, shipMode: rec.shipMode, 
      waybillPrefix: rec.waybillPrefix, shipmentList: rec.shipmentIds,
    };
    
    // 主 xlsx (发货指令 - 占位符版)
    const tplMain = await findTemplate(tenantId, warehouseName, rec.shipMode, false);
    let xlsxBuffer;
    if (tplMain) {
      xlsxBuffer = renderXlsxWithTemplate(tplMain.fileBlob, items, ctx);
    } else {
      xlsxBuffer = renderXlsxFromScratch(items, ctx);
    }
    
    // 大榕树额外产 导入模板 xlsx (固定列硬填)
    let importXlsx = null;
    if (isBanyan) {
      const tplImport = await findTemplate(tenantId, warehouseName, rec.shipMode, true);
      if (tplImport) {
        importXlsx = renderBanyanImportTemplate(tplImport.fileBlob, items, ctx);
      } else {
        request.log.warn(`[confirm] 大榕树 ${rec.shipMode} 没找到导入模板, 跳过`);
      }
    }
    
    // 存生成的文件
    await prisma.$transaction(async (tx) => {
      // 存拆分 PDF
      for (const p of splitPdfs) {
        await tx.shipmentInstructionFile.create({ data: {
          instructionId: rec.id,
          fileType: 'pdf_split',
          warehouseName,
          sku: p.sku,
          shipmentId: p.shipmentId,
          fileName: p.fileName,
          fileSize: p.pdfBuffer.length,
          fileBlob: p.pdfBuffer,
        }});
      }
      
      // 存生成 xlsx (主)
      await tx.shipmentInstructionFile.create({ data: {
        instructionId: rec.id,
        fileType: 'xlsx_output',
        warehouseName,
        fileName: `${warehouseName}_${rec.shipMode}_发货指令.xlsx`,
        fileSize: xlsxBuffer.length,
        fileBlob: xlsxBuffer,
      }});
      
      // 存大榕树第二份 xlsx (导入模板)
      if (importXlsx) {
        await tx.shipmentInstructionFile.create({ data: {
          instructionId: rec.id,
          fileType: 'xlsx_import',
          warehouseName,
          fileName: `${warehouseName}_${rec.shipMode}_导入模板.xlsx`,
          fileSize: importXlsx.length,
          fileBlob: importXlsx,
        }});
      }
      
      // 标记冻结
      await tx.shipmentInstruction.update({
        where: { id: rec.id },
        data: {
          status: 'confirmed',
          confirmedAt: new Date(),
          confirmedBy: request.user.id,
        },
      });
    }, { timeout: 60000 });
    
    await prisma.auditLog.create({ data: {
      tenantId, userId: request.user.id, action: 'shipment_instruction.confirm',
      detail: JSON.stringify({ id: rec.id, splitPdfCount: splitPdfs.length }),
    }}).catch(() => {});
    
    return reply.send({ 
      ok: true, 
      splitPdfCount: splitPdfs.length,
      xlsxSize: xlsxBuffer.length,
      importXlsxSize: importXlsx ? importXlsx.length : 0,
      isBanyan,
      message: importXlsx ? '已冻结归档 (发货指令 + 导入模板)' : '已冻结归档',
    });
  });
  
  // ============== GET /:id/download/:kind ==============
  app.get('/api/shipment-instructions/:id/download/:kind', async (request, reply) => {
    const tenantId = tenantScope(request);
    const id = Number(request.params.id);
    const kind = request.params.kind;
    
    const rec = await prisma.shipmentInstruction.findFirst({ where: { id, tenantId } });
    if (!rec) return reply.code(404).send({ error: '不存在' });
    
    if (kind === 'xlsx' || kind === 'xlsx-import') {
      const fileType = kind === 'xlsx-import' ? 'xlsx_import' : 'xlsx_output';
      const f = await prisma.shipmentInstructionFile.findFirst({ 
        where: { instructionId: id, fileType } 
      });
      if (!f) return reply.code(404).send({ 
        error: kind === 'xlsx-import' 
          ? '导入模板尚未生成 (需先 confirm 且模板已上传)' 
          : 'xlsx 尚未生成 (需先 confirm)' 
      });
      reply.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      {
        const _name = String(f.fileName || 'download');
        const _asciiName = _name.replace(/[^\x20-\x7e]/g, '_');
        reply.header('Content-Disposition', 
          `attachment; filename="${_asciiName}"; filename*=UTF-8''${encodeURIComponent(_name)}`);
      }
      return reply.send(f.fileBlob);
    }
    
    if (kind === 'pdf-zip') {
      const splitPdfs = await prisma.shipmentInstructionFile.findMany({ 
        where: { instructionId: id, fileType: 'pdf_split' } 
      });
      const xlsxFiles = await prisma.shipmentInstructionFile.findMany({ 
        where: { instructionId: id, fileType: { in: ['xlsx_output', 'xlsx_import'] } } 
      });
      
      if (splitPdfs.length === 0 && xlsxFiles.length === 0) {
        return reply.code(404).send({ error: '尚未生成产物 (需先 confirm)' });
      }
      
      const zip = new JSZip();
      const skuTotalBoxes = {};
      for (const p of splitPdfs) {
        const m = p.fileName.match(/^(.+?)_(\d+)箱_/);
        if (m) {
          const sku = m[1];
          const boxes = parseInt(m[2], 10);
          skuTotalBoxes[sku] = (skuTotalBoxes[sku] || 0) + boxes;
        }
      }
      
      for (const p of splitPdfs) {
        const m = p.fileName.match(/^(.+?)_(\d+)箱_/);
        const sku = m ? m[1] : 'unknown';
        const folder = `${sanitizeFilename(sku)}_${skuTotalBoxes[sku] || 0}箱`;
        zip.file(`${folder}/${p.fileName}`, p.fileBlob);
      }
      
      for (const xf of xlsxFiles) {
        zip.file(xf.fileName, xf.fileBlob);
      }
      
      const buf = await zip.generateAsync({ type: 'nodebuffer' });
      reply.header('Content-Type', 'application/zip');
      const zipName = `${rec.warehouses[0] || 'output'}_${rec.shipMode}.zip`;
      {
        const _name = String(zipName || 'download');
        const _asciiName = _name.replace(/[^\x20-\x7e]/g, '_');
        reply.header('Content-Disposition', 
          `attachment; filename="${_asciiName}"; filename*=UTF-8''${encodeURIComponent(_name)}`);
      }
      return reply.send(buf);
    }
    
    if (kind === 'csv' || kind === 'pdf-original') {
      const fileType = kind === 'csv' ? 'csv' : 'pdf_original';
      const { shipmentId } = request.query || {};
      const where = { instructionId: id, fileType };
      if (shipmentId) where.shipmentId = shipmentId;
      const f = await prisma.shipmentInstructionFile.findFirst({ where });
      if (!f) return reply.code(404).send({ error: '文件不存在' });
      reply.header('Content-Type', kind === 'csv' ? 'text/csv' : 'application/pdf');
      {
        const _name = String(f.fileName || 'download');
        const _asciiName = _name.replace(/[^\x20-\x7e]/g, '_');
        reply.header('Content-Disposition', 
          `attachment; filename="${_asciiName}"; filename*=UTF-8''${encodeURIComponent(_name)}`);
      }
      return reply.send(f.fileBlob);
    }
    
    return reply.code(400).send({ error: 'kind 必须 xlsx / pdf-zip / csv / pdf-original' });
  });
  
  // ============== POST /:id/clone (克隆 confirmed 为新 draft) ==============
  app.post('/api/shipment-instructions/:id/clone', async (request, reply) => {
    const tenantId = tenantScope(request);
    const id = Number(request.params.id);
    const userId = request.user.id;
    
    const src = await prisma.shipmentInstruction.findFirst({
      where: { id, tenantId },
      include: { items: true },
    });
    if (!src) return reply.code(404).send({ error: '源记录不存在' });
    
    const newRec = await prisma.shipmentInstruction.create({ data: {
      tenantId,
      shipmentIds: src.shipmentIds,
      shipDate: src.shipDate,
      shipMode: src.shipMode,
      waybillPrefix: src.waybillPrefix,
      notes: `(克隆自 #${src.id}) ${src.notes || ''}`,
      csvFileCount: 0,
      pdfFileCount: 0,
      totalBoxes: src.totalBoxes,
      totalItems: src.totalItems,
      warehouses: src.warehouses,
      status: 'draft',
      createdBy: userId,
    }});
    
    // 复制 items
    await prisma.instructionItem.createMany({
      data: src.items.map(it => {
        const copy = { ...it };
        delete copy.id;
        copy.instructionId = newRec.id;
        return copy;
      }),
    });
    
    return reply.send({ ok: true, id: newRec.id });
  });
  
  // ============== DELETE /:id (删除 draft, confirmed 不能删) ==============
  app.delete('/api/shipment-instructions/:id', async (request, reply) => {
    const rec = await requireDraft(request, reply);
    if (!rec) return;
    
    await prisma.shipmentInstruction.delete({ where: { id: rec.id } });
    // cascade 会删 items + files
    
    await prisma.auditLog.create({ data: {
      tenantId: rec.tenantId, userId: request.user.id,
      action: 'shipment_instruction.delete',
      detail: JSON.stringify({ id: rec.id }),
    }}).catch(() => {});
    
    return reply.send({ ok: true });
  });
}
