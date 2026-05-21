// FBA 货件追踪 API
import { tenantScope, requireRole } from '../middlewares/authenticate.js';
import { buildShipmentDeptWhere, assertUserCanDept } from '../middlewares/dataScope.js';

// 审计日志 (跟 users.js 一致风格)
async function audit(prisma, { tenantId, userId, action, resource, metadata, ip }) {
  try {
    await prisma.auditLog.create({
      data: {
        tenantId,
        userId,
        action,
        resource: resource || null,
        ip: ip || null,
        metadata: metadata ? JSON.stringify(metadata) : null,
      },
    });
  } catch (e) {
    console.warn('[AUDIT] write failed:', e.message);
  }
}

export default async function (app) {
  const { prisma } = app;
  // 鉴权: 所有路由都需登录
  app.addHook('preHandler', app.authenticate);
  
  // 列表 - 支持 status 过滤 + 分页 + 部门过滤
  app.get('/shipments', async (req, reply) => {
    const tenantId = tenantScope(req);
    const { status, fromWarehouse, marketplace, fromDate, toDate, page, pageSize } = req.query;
    const deptWhere = await buildShipmentDeptWhere(prisma, req.user);
    const where = { tenantId, ...deptWhere };
    if (status) where.status = status;
    if (fromWarehouse) where.fromWarehouse = { contains: fromWarehouse };
    if (marketplace) where.marketplace = marketplace;
    if (fromDate || toDate) {
      where.createdDate = {};
      if (fromDate) where.createdDate.gte = new Date(fromDate);
      if (toDate) where.createdDate.lte = new Date(toDate);
    }
    
    const pageNum = Math.max(1, Number(page) || 1);
    const sizeNum = Math.min(200, Math.max(10, Number(pageSize) || 50));
    const skip = (pageNum - 1) * sizeNum;
    
    const [list, total] = await Promise.all([
      prisma.fbaShipment.findMany({
        where,
        orderBy: [{ createdDate: 'desc' }, { id: 'desc' }],
        take: sizeNum,
        skip,
      }),
      prisma.fbaShipment.count({ where }),
    ]);
    
    return { list, total, page: pageNum, pageSize: sizeNum, totalPages: Math.ceil(total / sizeNum) };
  });
  
  // 状态统计 - 按部门过滤
  app.get('/shipments/stats', async (req, reply) => {
    const tenantId = tenantScope(req);
    const deptWhere = await buildShipmentDeptWhere(prisma, req.user);
    const all = await prisma.fbaShipment.findMany({
      where: { tenantId, ...deptWhere },
      select: { status: true },
    });
    const stats = { total: all.length };
    all.forEach(s => {
      const k = s.status || 'unknown';
      stats[k] = (stats[k] || 0) + 1;
    });
    return stats;
  });
  
  // 创建 - supervisor+ (运营员有权创建货件)
  app.post('/shipments', { preHandler: requireRole(['supervisor', 'admin', 'superadmin']) }, async (req, reply) => {
    const tenantId = tenantScope(req);
    const userId = req.user.id;
    const data = req.body || {};
    
    // ⭐ 从 skuList[0].sku 派生 deptId
    let deptId = data.deptId || null;
    if (deptId == null && data.skuList && data.skuList.length > 0) {
      const firstSku = await prisma.sku.findFirst({
        where: { tenantId, skuCode: data.skuList[0].sku },
        select: { deptId: true },
      });
      if (firstSku && firstSku.deptId) deptId = firstSku.deptId;
    }
    
    // 校验用户能否往这个部门创建货件
    if (deptId != null) {
      try {
        await assertUserCanDept(prisma, req.user, deptId);
      } catch (e) {
        return reply.code(e.statusCode || 403).send({ error: e.message });
      }
    }
    
    const created = await prisma.fbaShipment.create({
      data: {
        tenantId,
        shipmentId: data.shipmentId || null,
        gerpCode: data.gerpCode || null,
        fromWarehouse: data.fromWarehouse || null,
        toFbaWarehouse: data.toFbaWarehouse || null,
        marketplace: data.marketplace || null,
        carrier: data.carrier || null,
        deptId,
        skuList: data.skuList ? JSON.stringify(data.skuList) : null,
        estPallets: data.estPallets || null,
        estWeightKg: data.estWeightKg || null,
        estCBM: data.estCBM || null,
        estBoxes: data.estBoxes || null,
        status: data.status || 'pending_pallet',
        createdDate: data.createdDate ? new Date(data.createdDate) : new Date(),
        contractNo: data.contractNo || null,
        notes: data.notes || null,
        createdBy: userId,
        updatedBy: userId,
      },
    });
    return created;
  });
  
  // 批量创建 + 去重 - supervisor+ (主力接口 工作台 [一键下载] 后调用)
  // ⚠ operator 也需要能用 (运营员日常发货) - 暂保留 后续按用户ownerId 过滤
  app.post('/shipments/batch', { preHandler: requireRole(['supervisor', 'admin', 'superadmin']) }, async (req, reply) => {
    const tenantId = tenantScope(req);
    const userId = req.user.id;
    const list = req.body?.shipments || [];
    if (!Array.isArray(list) || list.length === 0) {
      return reply.code(400).send({ error: 'shipments 必须是非空数组' });
    }
    
    const out = [];
    const skipped = [];
    
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const tomorrowStart = new Date(todayStart);
    tomorrowStart.setDate(tomorrowStart.getDate() + 1);
    
    const existingToday = await prisma.fbaShipment.findMany({
      where: {
        tenantId,
        createdDate: { gte: todayStart, lt: tomorrowStart },
      },
      select: { id: true, fromWarehouse: true, estBoxes: true, skuList: true },
    });
    
    const existingKeys = new Set();
    existingToday.forEach((e) => {
      try {
        const sl = e.skuList ? JSON.parse(e.skuList) : [];
        const mainSku = sl[0]?.sku || '';
        const key = (e.fromWarehouse || '') + '|' + mainSku + '|' + (e.estBoxes || 0);
        existingKeys.add(key);
      } catch (err) {}
    });
    
    // ⭐ 预加载所有 SKU 的 deptId 用于派生
    const allSkuCodes = [...new Set(list.map(d => (d.skuList || [])[0]?.sku).filter(Boolean))];
    const skuDeptMap = {};
    if (allSkuCodes.length > 0) {
      const skus = await prisma.sku.findMany({
        where: { tenantId, skuCode: { in: allSkuCodes } },
        select: { skuCode: true, deptId: true },
      });
      skus.forEach(s => { skuDeptMap[s.skuCode] = s.deptId; });
    }
    
    for (const data of list) {
      const skuList = data.skuList || [];
      const mainSku = skuList[0]?.sku || '';
      const dedupKey = (data.fromWarehouse || '') + '|' + mainSku + '|' + (data.estBoxes || 0);
      if (existingKeys.has(dedupKey)) {
        skipped.push({ key: dedupKey, reason: '今日已创建相同货件' });
        continue;
      }
      existingKeys.add(dedupKey);
      
      // 派生 deptId
      const deptId = data.deptId || skuDeptMap[mainSku] || null;
      
      // ⭐ 校验当前用户能否操作该 deptId (跟单条创建一致)
      try {
        await assertUserCanDept(prisma, req.user, deptId);
      } catch (e) {
        skipped.push({ key: dedupKey, reason: '部门权限不足 (deptId=' + deptId + ')' });
        continue;
      }
      
      const c = await prisma.fbaShipment.create({
        data: {
          tenantId,
          shipmentId: data.shipmentId || null,
          gerpCode: data.gerpCode || null,
          fromWarehouse: data.fromWarehouse || null,
          toFbaWarehouse: data.toFbaWarehouse || null,
          marketplace: data.marketplace || null,
          carrier: data.carrier || null,
          deptId,
          skuList: data.skuList ? JSON.stringify(data.skuList) : null,
          estPallets: data.estPallets || null,
          estWeightKg: data.estWeightKg || null,
          estCBM: data.estCBM || null,
          estBoxes: data.estBoxes || null,
          status: data.status || 'pending_pallet',
          createdDate: data.createdDate ? new Date(data.createdDate) : new Date(),
          contractNo: data.contractNo || null,
          notes: data.notes || null,
          createdBy: userId,
          updatedBy: userId,
        },
      });
      out.push(c);
    }
    return { count: out.length, skipped: skipped.length, skippedDetail: skipped, shipments: out };
  });
  
  // 补录托数 - supervisor+ (运营员日常需要补录)
  app.put('/shipments/:id/pallet', { preHandler: requireRole(['supervisor', 'admin', 'superadmin']) }, async (req, reply) => {
    const tenantId = tenantScope(req);
    const userId = req.user.id;
    const id = Number(req.params.id);
    const { actualPallets, actualWeightKg, actualCBM, actualBoxes, palletDetails, shipmentId } = req.body || {};
    const exist = await prisma.fbaShipment.findFirst({ where: { id, tenantId } });
    if (!exist) return reply.code(404).send({ error: 'shipment not found' });
    // ⭐ 校验部门权限
    try { await assertUserCanDept(prisma, req.user, exist.deptId); }
    catch (e) { return reply.code(403).send({ error: e.message }); }
    const updated = await prisma.fbaShipment.update({
      where: { id },
      data: {
        actualPallets: actualPallets != null ? Number(actualPallets) : exist.actualPallets,
        actualWeightKg: actualWeightKg != null ? Number(actualWeightKg) : exist.actualWeightKg,
        actualCBM: actualCBM != null ? Number(actualCBM) : exist.actualCBM,
        actualBoxes: actualBoxes != null ? Number(actualBoxes) : exist.actualBoxes,
        palletDetails: palletDetails ? JSON.stringify(palletDetails) : exist.palletDetails,
        shipmentId: shipmentId || exist.shipmentId,
        status: 'ready_pickup',
        updatedBy: userId,
      },
    });
    return updated;
  });
  
  // ⭐ 拆分货件 - admin+ (高风险: 删除原货件 + 创建多条新货件)
  app.post('/shipments/:id/split', { preHandler: requireRole(['admin', 'superadmin']) }, async (req, reply) => {
    const tenantId = tenantScope(req);
    const userId = req.user.id;
    const id = Number(req.params.id);
    const exist = await prisma.fbaShipment.findFirst({ where: { id, tenantId } });
    if (!exist) return reply.code(404).send({ error: 'shipment not found' });
    
    const splits = req.body?.splits || [];
    if (!Array.isArray(splits)) return reply.code(400).send({ error: 'splits 必须是数组' });
    if (splits.length < 2) return reply.code(400).send({ error: '至少拆成2个分仓' });
    if (splits.length > 10) return reply.code(400).send({ error: '最多拆成10个分仓' });
    
    const seenWh = new Set();
    for (let i = 0; i < splits.length; i++) {
      const sp = splits[i];
      const ratio = Number(sp.qtyRatio);
      if (isNaN(ratio) || ratio <= 0) {
        return reply.code(400).send({ error: '分仓 #' + (i + 1) + ' 比例必须 >0' });
      }
      if (ratio > 1) {
        return reply.code(400).send({ error: '分仓 #' + (i + 1) + ' 比例不能 >1' });
      }
      if (!sp.toFbaWarehouse || !String(sp.toFbaWarehouse).trim()) {
        return reply.code(400).send({ error: '分仓 #' + (i + 1) + ' 必须填 FBA仓代号' });
      }
      const whKey = String(sp.toFbaWarehouse).trim().toUpperCase();
      if (seenWh.has(whKey)) {
        return reply.code(400).send({ error: 'FBA仓代号重复: ' + whKey });
      }
      seenWh.add(whKey);
    }
    
    const ratioSum = splits.reduce((s, x) => s + (Number(x.qtyRatio) || 0), 0);
    if (ratioSum < 0.99 || ratioSum > 1.01) {
      return reply.code(400).send({ error: '分仓比例总和必须=1, 当前=' + ratioSum.toFixed(2) });
    }
    
    let origSkuList = [];
    try { origSkuList = exist.skuList ? JSON.parse(exist.skuList) : []; } catch(e) {}
    
    const newShipments = [];
    for (const sp of splits) {
      const ratio = Number(sp.qtyRatio) || 0;
      const newSkuList = origSkuList.map(item => ({
        sku: item.sku,
        qty: Math.round((item.qty || 0) * ratio),
        boxes: Math.round((item.boxes || 0) * ratio),
      }));
      const created = await prisma.fbaShipment.create({
        data: {
          tenantId,
          shipmentId: sp.shipmentId || null,
          gerpCode: exist.gerpCode,
          fromWarehouse: exist.fromWarehouse,
          toFbaWarehouse: sp.toFbaWarehouse || null,
          marketplace: exist.marketplace,
          carrier: exist.carrier,
          skuList: JSON.stringify(newSkuList),
          estPallets: Math.ceil((exist.estPallets || 0) * ratio),
          estWeightKg: Math.round((exist.estWeightKg || 0) * ratio * 10) / 10,
          estCBM: Math.round((exist.estCBM || 0) * ratio * 1000) / 1000,
          estBoxes: Math.round((exist.estBoxes || 0) * ratio),
          status: 'pending_pallet',
          createdDate: exist.createdDate,
          contractNo: exist.contractNo,
          notes: sp.notes || ('从 #' + exist.id + ' 拆分 (' + Math.round(ratio*100) + '%)'),
          createdBy: userId,
          updatedBy: userId,
        },
      });
      newShipments.push(created);
    }
    await prisma.fbaShipment.delete({ where: { id } });
    
    await audit(prisma, {
      tenantId,
      userId,
      action: 'shipment.split',
      resource: 'shipment:' + id,
      ip: req.ip,
      metadata: {
        origShipmentId: id,
        origShipmentCode: exist.shipmentId,
        origFromWh: exist.fromWarehouse,
        splitInto: newShipments.map(n => ({ id: n.id, fbaWh: n.toFbaWarehouse })),
        splits,
      },
    });
    
    return { count: newShipments.length, shipments: newShipments };
  });
  
  // 通用更新 - supervisor+ (改状态/Shipment ID 等元数据)
  app.put('/shipments/:id', { preHandler: requireRole(['supervisor', 'admin', 'superadmin']) }, async (req, reply) => {
    const tenantId = tenantScope(req);
    const userId = req.user.id;
    const id = Number(req.params.id);
    const exist = await prisma.fbaShipment.findFirst({ where: { id, tenantId } });
    if (!exist) return reply.code(404).send({ error: 'shipment not found' });
    // ⭐ 校验部门权限
    try { await assertUserCanDept(prisma, req.user, exist.deptId); }
    catch (e) { return reply.code(403).send({ error: e.message }); }
    const allowed = ['status', 'shipmentId', 'shipDate', 'arrivalDate', 'pickupDate', 'notes', 'toFbaWarehouse', 'carrier'];
    const data = { updatedBy: userId };
    for (const k of allowed) {
      if (req.body[k] != null) {
        data[k] = ['shipDate', 'arrivalDate', 'pickupDate'].includes(k) ? new Date(req.body[k]) : req.body[k];
      }
    }
    const updated = await prisma.fbaShipment.update({ where: { id }, data });
    return updated;
  });
  
  // 删除 - admin+ (高风险 - 不可恢复)
  app.delete('/shipments/:id', { preHandler: requireRole(['admin', 'superadmin']) }, async (req, reply) => {
    const tenantId = tenantScope(req);
    const userId = req.user.id;
    const id = Number(req.params.id);
    const exist = await prisma.fbaShipment.findFirst({ where: { id, tenantId } });
    if (!exist) return { ok: true };
    // ⭐ 校验部门权限 (admin 自动放行,但 superadmin 跨租户需小心)
    try { await assertUserCanDept(prisma, req.user, exist.deptId); }
    catch (e) { return reply.code(403).send({ error: e.message }); }
    await prisma.fbaShipment.delete({ where: { id } });
    await audit(prisma, {
      tenantId,
      userId,
      action: 'shipment.delete',
      resource: 'shipment:' + id,
      ip: req.ip,
      metadata: { shipmentId: exist.shipmentId, fromWh: exist.fromWarehouse, toFba: exist.toFbaWarehouse },
    });
    return { ok: true };
  });
}
