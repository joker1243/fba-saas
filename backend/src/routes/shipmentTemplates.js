// 发货模板管理 API
// 用户上传 .xlsx 模板 + 占位符 ${SKU}/${ASIN}/... 系统自动替换
import { tenantScope, requireRole } from '../middlewares/authenticate.js';
import * as XLSX from 'xlsx';

// 审计封装
async function audit(prisma, { tenantId, userId, action, resource, metadata, ip }) {
  try {
    await prisma.auditLog.create({
      data: {
        tenantId, userId, action,
        resource: resource || null,
        ip: ip || null,
        metadata: metadata ? JSON.stringify(metadata) : null,
      },
    });
  } catch (e) {
    console.warn('[AUDIT]', e.message);
  }
}

// 占位符替换 - 在 Excel 单元格里找 ${KEY} 替换成 row[KEY]
// 每个 SKU 行 = 一份模板的 数据行
// 模板第1行=表头(不替换), 第2行往后= 复制N份(N=SKUs数) + 替换占位符
function fillTemplate(templateBuffer, rows) {
  const wb = XLSX.read(templateBuffer, { type: 'buffer', cellStyles: true });
  const sheetName = wb.SheetNames[0];
  const ws = wb.Sheets[sheetName];
  
  // 找模板的"数据行" - 通常 第1行表头 + 第2行有占位符
  // 简化策略: 找第一个含 ${...} 的行作为 模板行
  const range = XLSX.utils.decode_range(ws['!ref'] || 'A1');
  let templateRowIdx = -1;
  let templateRowCells = {}; // { col: { v: "${SKU}", s: style } }
  
  for (let r = range.s.r; r <= range.e.r; r++) {
    const rowHasPlaceholder = [];
    for (let c = range.s.c; c <= range.e.c; c++) {
      const addr = XLSX.utils.encode_cell({ r, c });
      const cell = ws[addr];
      if (cell && typeof cell.v === 'string' && /\$\{[A-Z_]+\}/.test(cell.v)) {
        rowHasPlaceholder.push({ c, addr, cell });
      }
    }
    if (rowHasPlaceholder.length > 0) {
      templateRowIdx = r;
      // 缓存这行所有单元格 (含没占位符的)
      for (let c = range.s.c; c <= range.e.c; c++) {
        const addr = XLSX.utils.encode_cell({ r, c });
        if (ws[addr]) {
          templateRowCells[c] = { ...ws[addr] };
        }
      }
      break;
    }
  }
  
  if (templateRowIdx === -1) {
    // 没找到占位符 - 直接返回原文件 (用户没用模板功能)
    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  }
  
  // 删除原模板行
  for (let c = range.s.c; c <= range.e.c; c++) {
    const addr = XLSX.utils.encode_cell({ r: templateRowIdx, c });
    delete ws[addr];
  }
  
  // 把每个 SKU 行 写到 templateRowIdx 开始 往下
  rows.forEach((row, ri) => {
    const targetRow = templateRowIdx + ri;
    Object.entries(templateRowCells).forEach(([col, tplCell]) => {
      const c = Number(col);
      const addr = XLSX.utils.encode_cell({ r: targetRow, c });
      let v = tplCell.v;
      if (typeof v === 'string') {
        // 替换 ${KEY} 占位符
        v = v.replace(/\$\{([A-Z_]+)\}/g, (m, key) => {
          if (row[key] !== undefined && row[key] !== null) {
            return String(row[key]);
          }
          return ''; // 未定义占位符 替换为空
        });
        // 如果替换后 是纯数字字符串 - 转 number
        if (/^-?\d+(\.\d+)?$/.test(v) && v !== '') {
          v = Number(v);
        }
      }
      ws[addr] = { ...tplCell, v, t: typeof v === 'number' ? 'n' : 's' };
      // 移除 公式 (如果有 - 避免引用错乱)
      if (ws[addr].f) delete ws[addr].f;
    });
  });
  
  // 更新 range
  const newLastRow = templateRowIdx + rows.length - 1;
  ws['!ref'] = XLSX.utils.encode_range({ s: range.s, e: { r: Math.max(range.e.r, newLastRow), c: range.e.c } });
  
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

export default async function (app) {
  const { prisma } = app;
  app.addHook('preHandler', app.authenticate);
  
  // 列表 - 所有登录用户可看 (用于下载发货指令时检查是否有模板)
  app.get('/shipment-templates', async (req) => {
    const tenantId = tenantScope(req);
    const list = await prisma.shipmentTemplate.findMany({
      where: { tenantId },
      select: {
        id: true, warehouseMatch: true, templateName: true, 
        fileName: true, fileSize: true, description: true,
        isActive: true, createdBy: true, createdAt: true, updatedAt: true,
      },
      orderBy: [{ warehouseMatch: 'asc' }],
    });
    return list;
  });
  
  // 下载模板 - 任何登录用户能下 (查看)
  app.get('/shipment-templates/:id/download', async (req, reply) => {
    const tenantId = tenantScope(req);
    const id = Number(req.params.id);
    const tpl = await prisma.shipmentTemplate.findFirst({
      where: { id, tenantId },
    });
    if (!tpl) return reply.code(404).send({ error: '模板不存在' });
    
    reply.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    reply.header('Content-Disposition', `attachment; filename="${encodeURIComponent(tpl.fileName)}"`);
    return reply.send(tpl.fileBlob);
  });
  
  // 上传 - admin only
  // body: multipart/form-data { file, warehouseMatch, templateName, description? }
  app.post('/shipment-templates', { preHandler: requireRole(['admin', 'superadmin']) }, async (req, reply) => {
    const tenantId = tenantScope(req);
    const userId = req.user.id;
    
    // 接受 JSON (含 base64 文件) 简化实现 - 不依赖 multipart
    // 前端要把文件转 base64 再 POST
    const { warehouseMatch, templateName, description, fileName, fileBase64 } = req.body || {};
    
    if (!warehouseMatch || !templateName) {
      return reply.code(400).send({ error: 'warehouseMatch 和 templateName 必填' });
    }
    if (!fileBase64 || typeof fileBase64 !== 'string') {
      return reply.code(400).send({ error: 'fileBase64 必填 (base64 编码的 .xlsx)' });
    }
    if (!/[\u4e00-\u9fa5\w-]/.test(warehouseMatch)) {
      return reply.code(400).send({ error: 'warehouseMatch 不能为空' });
    }
    
    let fileBuffer;
    try {
      fileBuffer = Buffer.from(fileBase64, 'base64');
    } catch (e) {
      return reply.code(400).send({ error: 'fileBase64 解码失败' });
    }
    
    if (fileBuffer.length > 10 * 1024 * 1024) {
      return reply.code(400).send({ error: '文件过大 (>10MB)' });
    }
    if (fileBuffer.length < 100) {
      return reply.code(400).send({ error: '文件过小 - 应该不是有效Excel' });
    }
    
    // 验证 是 .xlsx
    try {
      XLSX.read(fileBuffer, { type: 'buffer' });
    } catch (e) {
      return reply.code(400).send({ error: '文件不是有效Excel: ' + e.message });
    }
    
    // 检查 同 warehouseMatch 是否已存在
    const existing = await prisma.shipmentTemplate.findFirst({
      where: { tenantId, warehouseMatch },
    });
    
    let saved;
    if (existing) {
      // 更新
      saved = await prisma.shipmentTemplate.update({
        where: { id: existing.id },
        data: {
          templateName,
          fileName: fileName || 'template.xlsx',
          fileBlob: fileBuffer,
          fileSize: fileBuffer.length,
          description: description || null,
          isActive: true,
          createdBy: userId,
        },
      });
    } else {
      saved = await prisma.shipmentTemplate.create({
        data: {
          tenantId,
          warehouseMatch,
          templateName,
          fileName: fileName || 'template.xlsx',
          fileBlob: fileBuffer,
          fileSize: fileBuffer.length,
          description: description || null,
          isActive: true,
          createdBy: userId,
        },
      });
    }
    
    await audit(prisma, {
      tenantId, userId,
      action: existing ? 'shipment_template.update' : 'shipment_template.create',
      resource: 'shipment_template:' + saved.id,
      ip: req.ip,
      metadata: { warehouseMatch, templateName, fileName, fileSize: fileBuffer.length },
    });
    
    return { 
      ok: true, 
      template: { 
        id: saved.id, 
        warehouseMatch: saved.warehouseMatch, 
        templateName: saved.templateName,
        fileName: saved.fileName,
        fileSize: saved.fileSize,
        isActive: saved.isActive,
      },
    };
  });
  
  // 删除 - admin only
  app.delete('/shipment-templates/:id', { preHandler: requireRole(['admin', 'superadmin']) }, async (req, reply) => {
    const tenantId = tenantScope(req);
    const userId = req.user.id;
    const id = Number(req.params.id);
    
    const tpl = await prisma.shipmentTemplate.findFirst({ where: { id, tenantId } });
    if (!tpl) return reply.code(404).send({ error: '模板不存在' });
    
    await prisma.shipmentTemplate.delete({ where: { id } });
    
    await audit(prisma, {
      tenantId, userId,
      action: 'shipment_template.delete',
      resource: 'shipment_template:' + id,
      ip: req.ip,
      metadata: { warehouseMatch: tpl.warehouseMatch, templateName: tpl.templateName },
    });
    
    return { ok: true };
  });
  
  // ⭐ 核心: 用模板生成发货指令 (前端下载时调用)
  // body: { warehouseName, rows: [{ SKU, ASIN, FNSKU, QTY, BOXES, BOX_QTY, ... }] }
  // return: 直接返回 .xlsx 二进制
  app.post('/shipment-templates/render', async (req, reply) => {
    const tenantId = tenantScope(req);
    const userId = req.user.id;
    const { warehouseName, rows } = req.body || {};
    
    if (!warehouseName) return reply.code(400).send({ error: 'warehouseName 必填' });
    if (!Array.isArray(rows)) return reply.code(400).send({ error: 'rows 必填' });
    if (rows.length === 0) return reply.code(400).send({ error: 'rows 不能为空' });
    
    // 找模板 - 用 warehouseMatch 包含匹配 (如 "多发货" 可匹配 "多发货-TOPPURE")
    const templates = await prisma.shipmentTemplate.findMany({
      where: { tenantId, isActive: true },
    });
    
    let matched = null;
    for (const t of templates) {
      if (warehouseName.indexOf(t.warehouseMatch) >= 0 || t.warehouseMatch.indexOf(warehouseName) >= 0) {
        matched = t;
        break;
      }
    }
    
    if (!matched) {
      return reply.code(404).send({ 
        error: '没找到 ' + warehouseName + ' 的发货模板',
        availableTemplates: templates.map(t => t.warehouseMatch),
      });
    }
    
    // 填充模板
    let outputBuffer;
    try {
      outputBuffer = fillTemplate(matched.fileBlob, rows);
    } catch (e) {
      app.log.error('[shipment_template render] ' + e.message);
      return reply.code(500).send({ error: '模板渲染失败: ' + e.message });
    }
    
    await audit(prisma, {
      tenantId, userId,
      action: 'shipment_template.render',
      resource: 'shipment_template:' + matched.id,
      ip: req.ip,
      metadata: { warehouseName, rowCount: rows.length, templateName: matched.templateName },
    });
    
    reply.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    const downloadName = `${matched.templateName}_${new Date().toISOString().slice(0,10)}.xlsx`;
    reply.header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(downloadName)}`);
    return reply.send(outputBuffer);
  });
}
