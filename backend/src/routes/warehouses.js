// 仓库分类管理 - admin 上传Excel, 系统据此分类G+同步的库存
import { tenantScope, requireRole } from '../middlewares/authenticate.js';
import { buildWarehouseDeptWhere, assertUserCanDept } from '../middlewares/dataScope.js';
import XLSX from 'xlsx';

// G+ Excel sheet名 → 标准type 映射
// 5种细分 type:
//   'fba'        → "FBA在库/在途" 列
//   'overseas'   → "海外仓(多仓)" 列
//   'supplier'   → "工厂" 列 (供应商仓 + 中国自营品牌仓)
//   'transit'    → 不显示, 仅记录 (中转仓, 客户业务规则)
//   'rma'        → 不显示, 仅记录 (RMA仓 + 虚拟仓/星仓, 不是可售)
//   'thirdparty' → "海外仓(多仓)" 列 (兜底)
const SHEET_TO_TYPE = {
  'Amazon.FBA':       'fba',
  'Amazon.AWD':       'fba',
  'Amazon.VC':        'fba',
  '海外仓':            'overseas',  // sheet 默认是 overseas, 但要按仓库名细分
  '供应商仓':          'supplier',
  '三方仓':            'thirdparty',
  'Walmart':          'thirdparty',
  'eBay':             'thirdparty',
  'Cdiscount':        'thirdparty',
  'Mercado Libre':    'thirdparty',
  'Mercadolibre本土': 'thirdparty',
  'AliExpress自运营': 'thirdparty',
  'Tiktok自运营':     'thirdparty',
  'Wayfair':          'thirdparty',
  'eMAG':             'thirdparty',
  'Wildberries':      'thirdparty',
  'Yandex':           'thirdparty',
  'Ozon':             'thirdparty',
};

// 按仓库名二次细分 (仅当 sheetType='overseas' 时生效)
// 用户业务规则:
//   "中转仓" 后缀  → transit (报关中转, 业务=在途, 不计库存)
//   "RMA仓" 后缀   → rma (售后, 不可售)
//   "星仓"/"虚拟仓" → rma (店铺虚拟, 不可售)
//   "品-"/"优品-" 开头 → supplier (中国自营仓 = 工厂库存)
//   其他 → overseas (真海外仓)
function classifyOverseasByName(name) {
  if (!name) return 'overseas';
  if (name.indexOf('中转仓') >= 0) return 'transit';
  if (name.indexOf('RMA仓') >= 0) return 'rma';
  if (name.indexOf('星仓') >= 0 || name.indexOf('虚拟仓') >= 0) return 'rma';
  if (name.indexOf('品-') === 0 || name.indexOf('优品-') === 0) return 'supplier';
  return 'overseas';
}

// 写审计日志
async function audit(prisma, { tenantId, userId, action, metadata, ip }) {
  try {
    await prisma.auditLog.create({
      data: {
        tenantId, userId, action,
        ip: ip || null,
        metadata: metadata ? JSON.stringify(metadata) : null,
      },
    });
  } catch (e) {
    console.warn('[AUDIT] write failed:', e.message);
  }
}

export default async function warehousesRoutes(app) {
  const { prisma } = app;
  app.addHook('preHandler', app.authenticate);

  // GET /api/warehouses - 列出本租户所有仓库分类 (admin 可看)
  // 普通用户只能看, 不能改
  app.get('/', async (request) => {
    const tenantId = tenantScope(request);
    const deptWhere = await buildWarehouseDeptWhere(prisma, request.user);
    const warehouses = await prisma.warehouse.findMany({
      where: { tenantId, ...deptWhere },
      orderBy: [{ type: 'asc' }, { name: 'asc' }],
    });
    
    // 按 type 聚合统计
    const stats = { fba: 0, overseas: 0, supplier: 0, transit: 0, rma: 0, thirdparty: 0 };
    for (const w of warehouses) {
      if (w.isActive && stats[w.type] !== undefined) stats[w.type]++;
    }
    
    return { warehouses, count: warehouses.length, stats };
  });

  // POST /api/warehouses/upload - admin 上传 G+ "仓库资料" Excel
  // body: { fileBase64 }
  // 返回: { ok, processed, byType: {fba, overseas, supplier, thirdparty} }
  app.post('/upload', { preHandler: requireRole(['admin', 'superadmin']) }, async (request, reply) => {
    const tenantId = tenantScope(request);
    const userId = request.user.id;
    const { fileBase64 } = request.body || {};
    if (!fileBase64) return reply.code(400).send({ error: 'fileBase64 required' });
    
    try {
      const buf = Buffer.from(fileBase64, 'base64');
      const wb = XLSX.read(buf, { type: 'buffer' });
      
      // 收集所有仓库行 [{ name, type, subtype, country, shopName, isActive }]
      const allWarehouses = [];
      const skippedSheets = [];
      
      for (const sheetName of wb.SheetNames) {
        const sheetType = SHEET_TO_TYPE[sheetName];
        if (!sheetType) {
          skippedSheets.push(sheetName);
          continue;
        }
        
        const ws = wb.Sheets[sheetName];
        const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
        if (rows.length < 2) continue;
        
        const headers = rows[0].map((h) => String(h || '').trim());
        const nameCol = headers.indexOf('仓库名称');
        if (nameCol < 0) continue;
        
        const countryCol = ['国家', '国家/地区'].map((h) => headers.indexOf(h)).find((i) => i >= 0);
        const shopCol = headers.indexOf('店铺名称');
        const statusCol = headers.indexOf('启用状态');
        
        for (let r = 1; r < rows.length; r++) {
          const row = rows[r];
          const name = String(row[nameCol] || '').trim();
          if (!name) continue;
          
          const country = countryCol >= 0 ? String(row[countryCol] || '').trim() : '';
          const shopName = shopCol >= 0 ? String(row[shopCol] || '').trim() : '';
          const status = statusCol >= 0 ? String(row[statusCol] || '').trim() : '启用';
          
          // 细分: 仅 sheet=海外仓 时, 按仓库名二次分类
          let finalType = sheetType;
          if (sheetType === 'overseas') {
            finalType = classifyOverseasByName(name);
          }
          
          allWarehouses.push({
            name,
            type: finalType,
            subtype: sheetName,
            country: country || null,
            shopName: shopName || null,
            isActive: status === '启用',
          });
        }
      }
      
      if (allWarehouses.length === 0) {
        return reply.code(400).send({ 
          error: '未读取到任何仓库. 请检查Excel格式是否为G+导出的"仓库资料"',
          skippedSheets,
        });
      }
      
      // 批量 upsert
      let processed = 0;
      const byType = { fba: 0, overseas: 0, supplier: 0, transit: 0, rma: 0, thirdparty: 0 };
      const BATCH = 50;
      
      for (let i = 0; i < allWarehouses.length; i += BATCH) {
        const batch = allWarehouses.slice(i, i + BATCH);
        await Promise.all(batch.map(async (w) => {
          try {
            await prisma.warehouse.upsert({
              where: { tenantId_name: { tenantId, name: w.name } },
              update: {
                type: w.type, subtype: w.subtype,
                country: w.country, shopName: w.shopName,
                isActive: w.isActive,
              },
              create: {
                tenantId, name: w.name,
                type: w.type, subtype: w.subtype,
                country: w.country, shopName: w.shopName,
                isActive: w.isActive,
              },
            });
            processed++;
            if (w.isActive) byType[w.type]++;
          } catch (e) {
            console.warn(`[Warehouse upload] ${w.name} 失败:`, e.message);
          }
        }));
      }
      
      await audit(prisma, {
        tenantId, userId, action: 'warehouses_uploaded',
        ip: request.ip,
        metadata: { processed, byType, skippedSheets },
      });
      
      return { ok: true, processed, byType, skippedSheets, total: allWarehouses.length };
    } catch (e) {
      app.log.error(e);
      return reply.code(500).send({ error: '上传失败: ' + e.message });
    }
  });

  // PUT /api/warehouses/:id - 改 type / deptId (admin only)
  // body: { type?, deptId? }
  app.put('/:id', { preHandler: requireRole(['admin', 'superadmin']) }, async (request, reply) => {
    const tenantId = tenantScope(request);
    const id = Number(request.params.id);
    const { type, deptId } = request.body || {};
    
    const target = await prisma.warehouse.findUnique({ where: { id } });
    if (!target || target.tenantId !== tenantId) {
      return reply.code(404).send({ error: '仓库不存在' });
    }
    
    const updates = {};
    if (type != null) {
      if (!['fba', 'overseas', 'supplier', 'transit', 'rma', 'thirdparty'].includes(type)) {
        return reply.code(400).send({ error: '无效type' });
      }
      updates.type = type;
    }
    if (deptId !== undefined) {
      // 校验 deptId 存在
      if (deptId != null) {
        const dept = await prisma.department.findFirst({ where: { id: Number(deptId), tenantId } });
        if (!dept) return reply.code(400).send({ error: 'deptId 无效' });
      }
      updates.deptId = deptId == null ? null : Number(deptId);
    }
    
    if (Object.keys(updates).length === 0) {
      return reply.code(400).send({ error: '没有可更新字段' });
    }
    
    await prisma.warehouse.update({ where: { id }, data: updates });
    await audit(prisma, {
      tenantId, userId: request.user.id, 
      action: 'warehouse_updated',
      ip: request.ip,
      metadata: { warehouseId: id, name: target.name, changes: updates },
    });
    return { ok: true, id, ...updates };
  });

  // DELETE /api/warehouses/clear - 清空本租户所有仓库分类 (admin only)
  app.delete('/clear', { preHandler: requireRole(['admin', 'superadmin']) }, async (request) => {
    const tenantId = tenantScope(request);
    const result = await prisma.warehouse.deleteMany({ where: { tenantId } });
    await audit(prisma, {
      tenantId, userId: request.user.id, action: 'warehouses_cleared',
      ip: request.ip,
      metadata: { deletedCount: result.count },
    });
    return { ok: true, deleted: result.count };
  });
}
