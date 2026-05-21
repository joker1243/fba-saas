// SKU 基础信息表 (v0.5.2)
// - 列表查询 / 单条 / 批量 Excel 上传 (增量) / 单条编辑 / 模板下载
// - 字段: 30+ 包含装量(boxQty)/采购价/箱重/箱体积/尺寸等
// - 关键应用: 装量 boxQty → simulate (5箱过滤生效)
import { tenantScope, requireRole } from '../middlewares/authenticate.js';
import XLSX from 'xlsx';

// ============ 字段映射: Excel 列名(中文) → DB 字段 ============
// 业务方 Excel 表头按这个顺序; 列名匹配支持别名
const FIELD_MAP = [
  { col: '负责人',        field: 'ownerName',     type: 'str' },
  { col: 'SKU',           field: 'sku',           type: 'str', required: true },
  { col: 'FNSKU',         field: 'fnsku',         type: 'str' },
  { col: 'U8C编码',       field: 'u8cCode',       type: 'str' },
  { col: '下单存货编码',  field: 'orderCode',     type: 'str' },
  { col: '品牌',          field: 'brandCode',     type: 'str' },
  { col: '远大型号',      field: 'modelName',     type: 'str' },
  { col: '品类',          field: 'productClass',  type: 'str' },
  { col: '品类细',        field: 'category',      type: 'str', aliases: ['子品类', 'Category', 'Sub'] },
  { col: '采购价-PCS',    field: 'costPcs',       type: 'num', aliases: ['采购价PCS', '单件采购价'] },
  { col: '采购价-Set',    field: 'costSet',       type: 'num', aliases: ['采购价Set', '套装采购价'] },
  { col: 'PACK',          field: 'packQty',       type: 'int' },
  { col: '装量',          field: 'boxQty',        type: 'int', aliases: ['每箱套数', '箱装量'] },
  { col: '内盒长',        field: 'innerLen',      type: 'num' },
  { col: '内盒宽',        field: 'innerWid',      type: 'num' },
  { col: '内盒高',        field: 'innerHei',      type: 'num' },
  { col: '外箱长',        field: 'outerLen',      type: 'num' },
  { col: '外箱宽',        field: 'outerWid',      type: 'num' },
  { col: '外箱高',        field: 'outerHei',      type: 'num' },
  { col: '外箱重量',      field: 'outerWeight',   type: 'num' },
  { col: '单箱体积',      field: 'boxVolume',     type: 'num' },
  { col: '单套体积',      field: 'setVolume',     type: 'num' },
  { col: '尺寸类型',      field: 'sizeType',      type: 'str' },
  { col: '新分段',        field: 'amzSizeTier',   type: 'str' },
  // 英寸/磅 版 - 列名重复, 用 _in 后缀区分
  { col: '内盒长_in',     field: 'innerLenIn',    type: 'num', aliases: ['内盒长(in)', '内盒长(英寸)'] },
  { col: '内盒宽_in',     field: 'innerWidIn',    type: 'num', aliases: ['内盒宽(in)', '内盒宽(英寸)'] },
  { col: '内盒高_in',     field: 'innerHeiIn',    type: 'num', aliases: ['内盒高(in)', '内盒高(英寸)'] },
  { col: '外箱长_in',     field: 'outerLenIn',    type: 'num', aliases: ['外箱长(in)', '外箱长(英寸)'] },
  { col: '外箱宽_in',     field: 'outerWidIn',    type: 'num', aliases: ['外箱宽(in)', '外箱宽(英寸)'] },
  { col: '外箱高_in',     field: 'outerHeiIn',    type: 'num', aliases: ['外箱高(in)', '外箱高(英寸)'] },
  { col: '外箱重量_lb',   field: 'outerWeightLb', type: 'num', aliases: ['外箱重量(lb)', '外箱重量(磅)'] },
];

// 找列索引: 列名 + 别名 (大小写不敏感)
function findColIdx(headers, candidates) {
  const cands = candidates.map((s) => String(s).trim().toLowerCase());
  for (let i = 0; i < headers.length; i++) {
    const h = String(headers[i] || '').trim().toLowerCase();
    if (cands.includes(h)) return i;
  }
  return -1;
}

// 解析单元格: 数字/整数/字符串
function parseCell(raw, type) {
  if (raw === '' || raw == null) return null;
  if (type === 'str') return String(raw).trim();
  const n = Number(String(raw).trim());
  if (isNaN(n)) return null;
  if (type === 'int') return Math.round(n);
  return n;
}

// 通用 Excel→记录列表 解析
// 处理"列名重复"(内盒长/外箱长 中英文都叫一样): 按位置区分,前7个英尺=cm,后7个=in
function parseExcelToRows(rows) {
  if (rows.length < 2) return { rows: [], errors: ['Excel无数据行'] };
  
  const headers = rows[0].map((h) => String(h || '').trim());
  
  // 找到所有重复列: 内盒长/宽/高 + 外箱长/宽/高 + 外箱重量 (前7列是 cm, 后7列是 in/lb)
  // 业务方表里出现两次 "内盒长" "外箱长" 等; 用"出现的第一次=cm, 第二次=in"规则解析
  const dupCols = ['内盒长', '内盒宽', '内盒高', '外箱长', '外箱宽', '外箱高', '外箱重量'];
  const cmFieldMap = { '内盒长': 'innerLen', '内盒宽': 'innerWid', '内盒高': 'innerHei',
                        '外箱长': 'outerLen', '外箱宽': 'outerWid', '外箱高': 'outerHei',
                        '外箱重量': 'outerWeight' };
  const inFieldMap = { '内盒长': 'innerLenIn', '内盒宽': 'innerWidIn', '内盒高': 'innerHeiIn',
                        '外箱长': 'outerLenIn', '外箱宽': 'outerWidIn', '外箱高': 'outerHeiIn',
                        '外箱重量': 'outerWeightLb' };
  
  // 构建 colIdx → field 映射
  const colToField = {};
  const seenDup = {}; // 记录每个重复列名出现次数
  for (let i = 0; i < headers.length; i++) {
    const h = headers[i].toLowerCase();
    
    // 优先处理重复列名(按出现次数判断 cm vs in)
    let matched = false;
    for (const dupCol of dupCols) {
      if (h === dupCol.toLowerCase()) {
        const count = (seenDup[dupCol] || 0) + 1;
        seenDup[dupCol] = count;
        if (count === 1) {
          colToField[i] = { field: cmFieldMap[dupCol], type: 'num' };
        } else if (count === 2) {
          colToField[i] = { field: inFieldMap[dupCol], type: 'num' };
        }
        matched = true;
        break;
      }
    }
    if (matched) continue;
    
    // 普通列名匹配
    for (const m of FIELD_MAP) {
      if (dupCols.includes(m.col)) continue; // 跳过重复列(已处理)
      if (dupCols.some((d) => m.col.startsWith(d))) continue; // 跳过 _in 列(模板下载时用,上传时按"重复出现"识别)
      const candidates = [m.col, ...(m.aliases || [])];
      if (candidates.some((c) => c.toLowerCase() === h)) {
        colToField[i] = { field: m.field, type: m.type };
        break;
      }
    }
  }
  
  // 验证 SKU 列存在
  const skuColIdx = Object.entries(colToField).find(([, v]) => v.field === 'sku');
  if (!skuColIdx) return { rows: [], errors: ['找不到 SKU 列'] };
  
  const result = [];
  const errors = [];
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    if (!row || row.length === 0) continue;
    const rec = {};
    for (const [idxStr, info] of Object.entries(colToField)) {
      const idx = Number(idxStr);
      const val = parseCell(row[idx], info.type);
      if (val !== null) rec[info.field] = val;
    }
    if (!rec.sku) continue; // SKU 为空 跳过
    result.push({ rec, rowNum: r + 1 });
  }
  return { rows: result, errors };
}

export default async function skuBaseInfoRoutes(app) {
  const { prisma } = app;
  app.addHook('preHandler', app.authenticate);

  // GET /api/sku-base-info - 列表 (支持 q 搜索)
  app.get('/', async (request) => {
    const tenantId = tenantScope(request);
    const { q, brand, limit = 1000 } = request.query || {};
    const where = { tenantId };
    if (brand) where.brandCode = brand;
    if (q) {
      where.OR = [
        { sku: { contains: String(q) } },
        { fnsku: { contains: String(q) } },
        { u8cCode: { contains: String(q) } },
        { modelName: { contains: String(q) } },
      ];
    }
    const list = await prisma.skuBaseInfo.findMany({
      where,
      orderBy: { sku: 'asc' },
      take: Number(limit),
    });
    return { rows: list, count: list.length };
  });

  // GET /api/sku-base-info/:sku - 单个
  app.get('/:sku', async (request, reply) => {
    const tenantId = tenantScope(request);
    const row = await prisma.skuBaseInfo.findUnique({
      where: { tenantId_sku: { tenantId, sku: request.params.sku } },
    });
    if (!row) return reply.code(404).send({ error: 'SKU 不存在' });
    return row;
  });

  // POST /api/sku-base-info - 单条创建/更新 (upsert)
  app.post('/', { preHandler: requireRole(['admin', 'supervisor']) }, async (request, reply) => {
    const tenantId = tenantScope(request);
    const userId = request.user.id;
    const body = request.body || {};
    if (!body.sku) return reply.code(400).send({ error: 'sku 必填' });
    
    // 只允许已知字段
    const data = { tenantId, sku: String(body.sku).trim(), uploadedBy: userId };
    for (const m of FIELD_MAP) {
      if (m.field === 'sku') continue;
      if (body[m.field] === undefined || body[m.field] === null || body[m.field] === '') continue;
      data[m.field] = parseCell(body[m.field], m.type);
    }
    
    const row = await prisma.skuBaseInfo.upsert({
      where: { tenantId_sku: { tenantId, sku: data.sku } },
      create: data,
      update: { ...data, tenantId: undefined, sku: undefined }, // 更新时不改这两个
    });
    return row;
  });

  // PATCH /api/sku-base-info/:sku - 单条修改
  app.patch('/:sku', { preHandler: requireRole(['admin', 'supervisor']) }, async (request, reply) => {
    const tenantId = tenantScope(request);
    const userId = request.user.id;
    const body = request.body || {};
    
    const update = { uploadedBy: userId };
    for (const m of FIELD_MAP) {
      if (m.field === 'sku') continue;
      if (body[m.field] === undefined) continue;
      // null/'' 显式清空
      if (body[m.field] === null || body[m.field] === '') {
        update[m.field] = null;
      } else {
        update[m.field] = parseCell(body[m.field], m.type);
      }
    }
    
    try {
      const row = await prisma.skuBaseInfo.update({
        where: { tenantId_sku: { tenantId, sku: request.params.sku } },
        data: update,
      });
      return row;
    } catch (e) {
      if (e.code === 'P2025') return reply.code(404).send({ error: 'SKU 不存在' });
      throw e;
    }
  });

  // DELETE /api/sku-base-info/:sku
  app.delete('/:sku', { preHandler: requireRole(['admin']) }, async (request, reply) => {
    const tenantId = tenantScope(request);
    try {
      await prisma.skuBaseInfo.delete({
        where: { tenantId_sku: { tenantId, sku: request.params.sku } },
      });
      return { success: true };
    } catch (e) {
      if (e.code === 'P2025') return reply.code(404).send({ error: 'SKU 不存在' });
      throw e;
    }
  });

  // v0.5.7: POST /api/sku-base-info/batch-delete - 批量删除选中
  // body: { skus: ["SKU1", "SKU2", ...] }
  app.post('/batch-delete', { preHandler: requireRole(['admin']) }, async (request, reply) => {
    const tenantId = tenantScope(request);
    const userId = request.user.id;
    const { skus } = request.body || {};
    if (!Array.isArray(skus) || skus.length === 0) {
      return reply.code(400).send({ error: 'skus 必须是非空数组' });
    }
    if (skus.length > 1000) {
      return reply.code(400).send({ error: '单次最多删除 1000 条,请分批' });
    }
    
    const result = await prisma.skuBaseInfo.deleteMany({
      where: { tenantId, sku: { in: skus } },
    });
    
    // 审计
    await prisma.auditLog.create({
      data: {
        tenantId, userId,
        action: 'batch_delete_sku_base_info',
        metadata: JSON.stringify({ requested: skus.length, deleted: result.count }),
      },
    });
    
    return { success: true, deleted: result.count, requested: skus.length };
  });

  // v0.5.7: DELETE /api/sku-base-info/all/confirm - 清空全部 (admin 专属, 二次确认)
  // 必须 body 带 { confirm: "DELETE-ALL" } 才执行
  app.delete('/all/confirm', { preHandler: requireRole(['admin']) }, async (request, reply) => {
    const tenantId = tenantScope(request);
    const userId = request.user.id;
    const { confirm } = request.body || {};
    if (confirm !== 'DELETE-ALL') {
      return reply.code(400).send({ error: '需要 body 提供 confirm:"DELETE-ALL" 才能执行清空' });
    }
    
    const result = await prisma.skuBaseInfo.deleteMany({ where: { tenantId } });
    
    await prisma.auditLog.create({
      data: {
        tenantId, userId,
        action: 'clear_all_sku_base_info',
        metadata: JSON.stringify({ deleted: result.count }),
      },
    });
    
    return { success: true, deleted: result.count };
  });

  // POST /api/sku-base-info/upload - Excel 增量上传
  // body: { fileBase64: "..." }
  app.post('/upload', { preHandler: requireRole(['admin', 'supervisor']) }, async (request, reply) => {
    const tenantId = tenantScope(request);
    const userId = request.user.id;
    const { fileBase64 } = request.body || {};
    if (!fileBase64) return reply.code(400).send({ error: 'fileBase64 required' });
    
    try {
      const buf = Buffer.from(fileBase64, 'base64');
      const wb = XLSX.read(buf, { type: 'buffer' });
      const ws = wb.Sheets[wb.SheetNames[0]];
      if (!ws) return reply.code(400).send({ error: 'Excel无可用sheet' });
      const rawRows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
      
      // 自动跳过表头之上的空行 - 找第一行含 "SKU" 的当表头
      let headerIdx = 0;
      for (let i = 0; i < Math.min(rawRows.length, 5); i++) {
        const row = rawRows[i] || [];
        if (row.some((c) => String(c || '').trim().toUpperCase() === 'SKU')) {
          headerIdx = i;
          break;
        }
      }
      const rows = rawRows.slice(headerIdx);
      
      const { rows: records, errors: parseErrors } = parseExcelToRows(rows);
      if (parseErrors.length > 0) return reply.code(400).send({ error: parseErrors.join('; ') });
      if (records.length === 0) return reply.code(400).send({ error: 'Excel 无有效数据行' });
      
      // 批量 upsert
      let created = 0, updated = 0;
      const errors = [];
      for (const { rec, rowNum } of records) {
        try {
          const data = { tenantId, ...rec, uploadedBy: userId };
          const existing = await prisma.skuBaseInfo.findUnique({
            where: { tenantId_sku: { tenantId, sku: rec.sku } },
          });
          if (existing) {
            await prisma.skuBaseInfo.update({
              where: { tenantId_sku: { tenantId, sku: rec.sku } },
              data: { ...data, tenantId: undefined, sku: undefined },
            });
            updated++;
          } else {
            await prisma.skuBaseInfo.create({ data });
            created++;
          }
        } catch (e) {
          errors.push(`第${rowNum}行 ${rec.sku}: ${e.message}`);
        }
      }
      
      // 审计日志
      await prisma.auditLog.create({
        data: {
          tenantId,
          userId,
          action: 'upload_sku_base_info',
          metadata: JSON.stringify({ created, updated, errors: errors.length }),
        },
      });
      
      return { success: true, created, updated, total: records.length, errors };
    } catch (e) {
      return reply.code(500).send({ error: 'Excel 解析失败: ' + e.message });
    }
  });

  // GET /api/sku-base-info/template/download - 下载 Excel 模板
  // 返回 base64 字符串
  app.get('/template/download', async (request) => {
    // 模板表头(中文,按业务方 Excel 顺序; 重复列名加 _in/_lb 后缀)
    const headers = FIELD_MAP.map((m) => m.col);
    // 示例行
    const example = [
      '高聪聪',                             // 负责人
      'POL-PLFPRB25-IN-3oz-1P',            // SKU
      'B07MTBTZSV',                         // FNSKU
      'X0020PNDAX',                         // U8C编码
      'POL-PLFPRB25-IN-1PACK',             // 下单存货编码
      'Z12I2011110614701016',              // 品牌
      'POOLPURE',                           // 远大型号
      'PLFPRB25-IN',                        // 品类
      'Spa',                                // 品类细
      30.47, 30.47,                         // 采购价 PCS/Set
      1, 16,                                // PACK, 装量
      35.81, 14.22, 13.72,                  // 内盒长宽高 cm
      56.5, 56.5, 38,                       // 外箱长宽高 cm
      11.5,                                 // 外箱重量 kg
      0.1213, 0.0076,                       // 单箱/单套体积
      'Standard-Size', 'UsLargeStandardSize',
      14.10, 5.60, 5.40,                    // 内盒长宽高 in
      22.24, 22.24, 14.96,                  // 外箱长宽高 in
      25.35,                                // 外箱重量 lb
    ];
    const wsData = [headers, example];
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet(wsData);
    XLSX.utils.book_append_sheet(wb, ws, 'SKU基础信息');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    return { fileBase64: buf.toString('base64'), filename: 'SKU基础信息模板.xlsx' };
  });
}
