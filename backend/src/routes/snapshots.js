// 快照(Snapshot) - 同步G+后存数据库, 其他人登录直接读
// V2 (本版本):
//   - 双写: rawRowsJson (兼容老路径) + snapshot_row 关系表 (新路径)
//   - 新增 GET /:id/rows-paged - 分页/筛选/搜索 + 服务端权限过滤
//   - 旧 GET /:id/rows 保留 - 一次拉全部 (Excel 导出/Manifest 用)
import { tenantScope, requireRole } from '../middlewares/authenticate.js';

// 从 baseRow 提取索引字段
function extractIndexedFields(r) {
  return {
    sku:        String(r.itemCode || r.sku || '').slice(0, 80),
    msku:       r.msku ? String(r.msku).slice(0, 80) : null,
    asin:       r.asin ? String(r.asin).slice(0, 20) : null,
    fnsku:      r.fnsku ? String(r.fnsku).slice(0, 20) : null,
    brand:      r.brand ? String(r.brand).slice(0, 40) : null,
    prodClass:  r.prodClass ? String(r.prodClass).slice(0, 80) : null,
    marketplace: r.marketplace ? String(r.marketplace).slice(0, 20) : null,
    ownerName:  r.owner ? String(r.owner).slice(0, 60) : null,
    ownerUserId: r.ownerId ? Number(r.ownerId) : null,
    deptId:     r.deptId ? Number(r.deptId) : null,
    fbaA:       Math.max(0, Math.round(Number(r.fbaA) || 0)),
    fbaT:       Math.max(0, Math.round(Number(r.fbaT) || 0)),
    fbaI:       Math.max(0, Math.round(Number(r.fbaI) || 0)),
    whTot:      Math.max(0, Math.round(Number(r.whTot) || 0)),
    facStock:   Math.max(0, Math.round(Number(r.facStock) || 0)),
    inProd:     Math.max(0, Math.round(Number(r.inPTot) || r.inProd || 0)),
    sum7:       Number.isFinite(Number(r.sum7ps)) ? Math.round(Number(r.sum7ps)) : null,
    sum30:      Number.isFinite(Number(r.sum30ps)) ? Math.round(Number(r.sum30ps)) : null,
    sum60:      Number.isFinite(Number(r.sum60ps)) ? Math.round(Number(r.sum60ps)) : null,
    sum90:      Number.isFinite(Number(r.sum90ps)) ? Math.round(Number(r.sum90ps)) : null,
  };
}

// 批量插入 snapshot_row
async function bulkInsertRows(prisma, snapshotId, tenantId, rows, log) {
  const BATCH = 500;
  let inserted = 0;
  for (let i = 0; i < rows.length; i += BATCH) {
    const chunk = rows.slice(i, i + BATCH);
    const data = chunk.map((r) => {
      const idx = extractIndexedFields(r);
      return {
        snapshotId, tenantId,
        ...idx,
        fullData: r,
      };
    });
    try {
      await prisma.snapshotRow.createMany({ data, skipDuplicates: true });
      inserted += chunk.length;
    } catch (e) {
      log && log.warn && log.warn({ batch: i, err: e.message }, '[SnapshotRow] 批量插入失败');
      throw e;
    }
  }
  return inserted;
}

export default async function snapshotsRoutes(app) {
  const { prisma } = app;
  app.addHook('preHandler', app.authenticate);

  // GET /api/snapshots/latest - 最新快照元信息
  app.get('/latest', async (request) => {
    const tenantId = tenantScope(request);
    const latest = await prisma.snapshot.findFirst({
      where: { tenantId, source: { in: ['jiajia_api', 'jiajia_auto'] } },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true, snapDate: true, source: true, uploadedBy: true,
        rowCount: true, createdAt: true,
      },
    });
    if (!latest) return { snapshot: null };
    
    let uploaderName = null;
    if (latest.uploadedBy) {
      const u = await prisma.user.findUnique({ 
        where: { id: latest.uploadedBy }, 
        select: { name: true, email: true } 
      });
      uploaderName = u?.name || u?.email || null;
    }
    
    const ageMinutes = Math.floor((Date.now() - latest.createdAt.getTime()) / 60000);
    
    // 看 snapshot_row 是否已填充
    const v2Count = await prisma.snapshotRow.count({ 
      where: { snapshotId: latest.id, tenantId },
    });
    
    return {
      snapshot: { ...latest, uploaderName, ageMinutes, hasV2: v2Count > 0, v2Count },
    };
  });

  // GET /api/snapshots/:id/rows - 一次拉全部 (兼容老路径 + 导出/Manifest用)
  // operator 后端权限过滤
  app.get('/:id/rows', async (request, reply) => {
    const tenantId = tenantScope(request);
    const id = Number(request.params.id);
    
    const snap = await prisma.snapshot.findUnique({
      where: { id },
      select: { id: true, tenantId: true, rawRowsJson: true, rowCount: true, createdAt: true, source: true },
    });
    if (!snap || snap.tenantId !== tenantId) {
      return reply.code(404).send({ error: '快照不存在' });
    }
    if (!snap.rawRowsJson) {
      return { rows: [], count: 0, snapshot: { id: snap.id, createdAt: snap.createdAt } };
    }
    
    let parsed;
    try { parsed = JSON.parse(snap.rawRowsJson); } 
    catch (e) { return reply.code(500).send({ error: '快照数据损坏' }); }
    
    let rows;
    let auxData = null;
    
    if (Array.isArray(parsed)) {
      rows = parsed;
    } else if (parsed && parsed.version === 2 && Array.isArray(parsed.inventory)) {
      rows = parsed.inventory;
      auxData = {
        selling: parsed.selling || [],
        transfers: parsed.transfers || [],
        fbaInventoryV2: parsed.fbaInventoryV2 || [],
        salesAnalysis: parsed.salesAnalysis || [],
        syncedAt: parsed.syncedAt || null,
      };
    } else {
      return reply.code(500).send({ error: '快照数据格式未知' });
    }
    
    // v0.7.0: 后端权限过滤 (operator 个人, supervisor 部门)
    const me = request.user;
    if (me.role === 'operator') {
      rows = rows.filter((r) => r.ownerId === me.id || r.owner === me.name);
    } else if (me.role === 'supervisor') {
      // ⭐ supervisor 按所属部门过滤
      const { getUserDeptIds } = await import('../middlewares/dataScope.js');
      const myDeptIds = await getUserDeptIds(prisma, me.id);
      if (myDeptIds.length > 0) {
        const deptSet = new Set(myDeptIds);
        rows = rows.filter((r) => r.deptId != null && deptSet.has(r.deptId));
      } else {
        // 未分配任何部门 - 保守, 不给数据
        rows = [];
      }
    }
    
    return { 
      rows, count: rows.length, auxData,
      snapshot: { id: snap.id, createdAt: snap.createdAt, rowCount: snap.rowCount, source: snap.source },
    };
  });

  // ⭐ V2: 分页/筛选 - 从 snapshot_row 表读
  // Query: page / pageSize / search / brand / marketplace / ownerName / deptId / sortBy / sortDir / needAux
  app.get('/:id/rows-paged', async (request, reply) => {
    const tenantId = tenantScope(request);
    const id = Number(request.params.id);
    const me = request.user;
    
    const snap = await prisma.snapshot.findUnique({
      where: { id },
      select: { id: true, tenantId: true, rowCount: true, createdAt: true, source: true, rawRowsJson: true },
    });
    if (!snap || snap.tenantId !== tenantId) {
      return reply.code(404).send({ error: '快照不存在' });
    }
    
    const q = request.query || {};
    const page = Math.max(1, Number(q.page) || 1);
    const pageSize = Math.min(5000, Math.max(1, Number(q.pageSize) || 200));
    const search = (q.search || '').trim();
    const brand = (q.brand || '').trim();
    const marketplace = (q.marketplace || '').trim();
    const ownerName = (q.ownerName || '').trim();
    const deptId = q.deptId ? Number(q.deptId) : null;
    const sortBy = ['sku', 'whTot', 'fbaA', 'sum30', 'brand'].includes(q.sortBy) ? q.sortBy : 'sku';
    const sortDir = q.sortDir === 'desc' ? 'desc' : 'asc';
    
    const where = {
      snapshotId: id,
      tenantId,
    };
    if (search) {
      where.OR = [
        { sku: { contains: search } },
        { msku: { contains: search } },
        { asin: { contains: search } },
      ];
    }
    if (brand) where.brand = brand;
    if (marketplace) where.marketplace = marketplace;
    if (ownerName) where.ownerName = ownerName;
    if (deptId) where.deptId = deptId;
    
    // ⭐ operator 强制只见自己 (服务端权限过滤)
    if (me.role === 'operator') {
      // 如果已有 search 等 OR 条件 - 用 AND 嵌套
      const ownerFilter = {
        OR: [
          { ownerUserId: me.id },
          { ownerName: me.name },
        ],
      };
      if (where.OR) {
        where.AND = [{ OR: where.OR }, ownerFilter];
        delete where.OR;
      } else {
        Object.assign(where, ownerFilter);
      }
    } else if (me.role === 'supervisor') {
      // ⭐ supervisor 按其所属部门过滤 (admin/superadmin 不限)
      const { getUserDeptIds } = await import('../middlewares/dataScope.js');
      const myDeptIds = await getUserDeptIds(prisma, me.id);
      if (myDeptIds.length > 0) {
        const deptFilter = { deptId: { in: myDeptIds } };
        if (where.OR) {
          where.AND = [{ OR: where.OR }, deptFilter];
          delete where.OR;
        } else {
          Object.assign(where, deptFilter);
        }
      } else {
        // supervisor 未分配任何部门 - 看不到任何数据 (保守)
        where.deptId = -1;
      }
    }
    
    const total = await prisma.snapshotRow.count({ where });
    
    // ⭐ V1 fallback: 没拆表数据 - 从 rawRowsJson 读 + 内存分页
    if (total === 0) {
      if (!snap.rawRowsJson) {
        return { rows: [], total: 0, page, pageSize, source: 'no-data' };
      }
      try {
        const parsed = JSON.parse(snap.rawRowsJson);
        let allRows = Array.isArray(parsed) ? parsed : (parsed.inventory || []);
        
        if (me.role === 'operator') {
          allRows = allRows.filter((r) => r.ownerId === me.id || r.owner === me.name);
        } else if (me.role === 'supervisor') {
          // v0.7.0: V1 fallback 也加 supervisor 部门过滤 (跟主分支对齐)
          const { getUserDeptIds } = await import('../middlewares/dataScope.js');
          const myDeptIds = await getUserDeptIds(prisma, me.id);
          if (myDeptIds.length > 0) {
            const deptSet = new Set(myDeptIds);
            allRows = allRows.filter((r) => r.deptId != null && deptSet.has(r.deptId));
          } else {
            allRows = [];
          }
        }
        if (search) {
          const sLower = search.toLowerCase();
          allRows = allRows.filter((r) => 
            String(r.itemCode || r.sku || '').toLowerCase().includes(sLower) ||
            String(r.msku || '').toLowerCase().includes(sLower) ||
            String(r.asin || '').toLowerCase().includes(sLower)
          );
        }
        if (brand) allRows = allRows.filter((r) => r.brand === brand);
        if (marketplace) allRows = allRows.filter((r) => r.marketplace === marketplace);
        if (ownerName) allRows = allRows.filter((r) => r.owner === ownerName);
        
        const sortFn = (a, b) => {
          let av = sortBy === 'sku' ? (a.itemCode || a.sku) :
                   sortBy === 'brand' ? a.brand :
                   sortBy === 'sum30' ? (a.sum30ps || 0) :
                   (a[sortBy] || 0);
          let bv = sortBy === 'sku' ? (b.itemCode || b.sku) :
                   sortBy === 'brand' ? b.brand :
                   sortBy === 'sum30' ? (b.sum30ps || 0) :
                   (b[sortBy] || 0);
          if (typeof av === 'string') return sortDir === 'asc' ? (av || '').localeCompare(bv || '') : (bv || '').localeCompare(av || '');
          return sortDir === 'asc' ? (av || 0) - (bv || 0) : (bv || 0) - (av || 0);
        };
        allRows.sort(sortFn);
        
        const sliced = allRows.slice((page - 1) * pageSize, page * pageSize);
        
        let auxData = null;
        if (q.needAux === '1' && parsed.version === 2) {
          auxData = {
            selling: parsed.selling || [],
            transfers: parsed.transfers || [],
            fbaInventoryV2: parsed.fbaInventoryV2 || [],
            syncedAt: parsed.syncedAt || null,
          };
        }
        
        return { 
          rows: sliced, total: allRows.length, page, pageSize, 
          source: 'fallback-rawjson', auxData,
        };
      } catch (e) {
        return reply.code(500).send({ error: '快照数据损坏: ' + e.message });
      }
    }
    
    // V2 主路径
    const orderBy = sortBy === 'sku' ? { sku: sortDir } :
                    sortBy === 'brand' ? { brand: sortDir } :
                    sortBy === 'sum30' ? { sum30: sortDir } :
                    sortBy === 'whTot' ? { whTot: sortDir } :
                    sortBy === 'fbaA' ? { fbaA: sortDir } :
                    { sku: 'asc' };
    
    const dbRows = await prisma.snapshotRow.findMany({
      where, orderBy,
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: { fullData: true },
    });
    
    const rows = dbRows.map((dr) => dr.fullData);
    
    let auxData = null;
    if (q.needAux === '1' && snap.rawRowsJson) {
      try {
        const parsed = JSON.parse(snap.rawRowsJson);
        if (parsed.version === 2) {
          auxData = {
            selling: parsed.selling || [],
            transfers: parsed.transfers || [],
            fbaInventoryV2: parsed.fbaInventoryV2 || [],
            syncedAt: parsed.syncedAt || null,
          };
        }
      } catch (e) {}
    }
    
    return { 
      rows, total, page, pageSize, 
      source: 'snapshot_row', auxData,
    };
  });

  // POST /api/snapshots/save - V2 双写
  app.post('/save', { preHandler: requireRole(['supervisor', 'admin', 'superadmin']) }, async (request, reply) => {
    const tenantId = tenantScope(request);
    const userId = request.user.id;
    const { rows, snapDate, source } = request.body || {};
    
    if (!Array.isArray(rows) || rows.length === 0) {
      return reply.code(400).send({ error: 'rows 必须是非空数组' });
    }
    if (rows.length > 50000) {
      return reply.code(400).send({ error: 'rows 数量超出限制 (50000)' });
    }
    
    const snapDateObj = snapDate ? new Date(snapDate) : new Date();
    const rawJson = JSON.stringify(rows);
    
    if (rawJson.length > 100 * 1024 * 1024) {
      return reply.code(400).send({ error: '快照数据过大 (>100MB)' });
    }
    
    // 1. 创建 snapshot 主表
    const snap = await prisma.snapshot.create({
      data: {
        tenantId, snapDate: snapDateObj,
        source: source || 'jiajia_api',
        uploadedBy: userId, rowCount: rows.length,
        rawRowsJson: rawJson,
      },
      select: { id: true, createdAt: true, rowCount: true },
    });
    
    // 2. ⭐ V2 - snapshot_row 拆表
    let v2Inserted = 0;
    try {
      v2Inserted = await bulkInsertRows(prisma, snap.id, tenantId, rows, app.log);
      app.log.info(`[Snapshot V2] 拆表写入 ${v2Inserted} 行 (snapshot=${snap.id})`);
    } catch (e) {
      app.log.warn(`[Snapshot V2] 拆表写入失败 (rawRowsJson 仍可用): ${e.message}`);
    }
    
    // 3. 审计
    try {
      await prisma.auditLog.create({
        data: {
          tenantId, userId, action: 'snapshot_saved',
          resource: `snapshot:${snap.id}`, ip: request.ip,
          metadata: JSON.stringify({ rowCount: rows.length, v2Rows: v2Inserted, source: source || 'jiajia_api' }),
        },
      });
    } catch (e) {
      app.log.warn('[AUDIT] save failed: ' + e.message);
    }
    
    // 4. 清理旧 (保留 10个)
    try {
      const old = await prisma.snapshot.findMany({
        where: { tenantId, source: { in: ['jiajia_api', 'jiajia_auto'] } },
        orderBy: { createdAt: 'desc' },
        skip: 10,
        select: { id: true },
      });
      if (old.length > 0) {
        const oldIds = old.map((x) => x.id);
        await prisma.snapshotRow.deleteMany({ where: { snapshotId: { in: oldIds } } });
        await prisma.snapshot.deleteMany({ where: { id: { in: oldIds } } });
        app.log.info(`[Snapshot] 清理旧快照 ${old.length} 个`);
      }
    } catch (e) {
      app.log.warn('[Snapshot] 清理旧快照失败:', e.message);
    }
    
    return { ok: true, snapshot: { ...snap, v2Rows: v2Inserted } };
  });
}
