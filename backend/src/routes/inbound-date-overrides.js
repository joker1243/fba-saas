// v0.7.1: 入库日期手动覆盖
// 业务方手动调整某批次的预计入库日期 (G+ 算的预计到货日 跟实际情况可能有差)
// 修改后 影响仿真覆盖天数 + 补货决策
// batchKey 格式: <transferCode>|<sku>  例: TF2602260041|EP-PP10BB-2PACK
//
// v0.7.7: 加部门权限过滤
// - GET 按 SKU 所属部门过滤 (跨部门看不到)
// - POST/DELETE 校验当前 SKU 是否在用户部门内 (跨部门改不动)
// - admin/superadmin 不限部门
import { tenantScope, requireRole } from '../middlewares/authenticate.js';
import { getUserDeptIds } from '../middlewares/dataScope.js';

export default async function inboundDateOverrideRoutes(app) {
  const prisma = app.prisma;
  app.addHook('preHandler', app.authenticate);
  
  // v0.7.7: helper - 当前用户能看的 SKU 列表 (在租户内, 按部门过滤)
  // 返回:
  //   { all: true }                  - admin/superadmin: 不限制
  //   { all: false, skus: Set<string> } - 普通用户: 仅本部门 SKU codes
  // null 部门的 SKU 任何人都能看 (无主 SKU 兜底,避免破坏)
  async function getAllowedSkuFilter(request) {
    const tenantId = tenantScope(request);
    const me = request.user;
    if (me.role === 'admin' || me.role === 'superadmin') {
      return { all: true, tenantId };
    }
    const myDeptIds = await getUserDeptIds(prisma, me.id);
    if (myDeptIds.length === 0) {
      // 没绑部门 = 看不到任何 SKU
      return { all: false, tenantId, skus: new Set() };
    }
    // 查我能看的 SKU codes (deptId 在我部门内, 或 deptId 为空 = 共享 SKU)
    const rows = await prisma.sku.findMany({
      where: {
        tenantId,
        OR: [
          { deptId: { in: myDeptIds } },
          { deptId: null }, // 未分配部门的 SKU 任何人都能管 (兜底)
        ],
      },
      select: { skuCode: true },
    });
    const skuSet = new Set(rows.map(r => r.skuCode));
    return { all: false, tenantId, skus: skuSet };
  }
  
  // 校验单个 SKU 是否在用户权限内 (POST/DELETE 用)
  async function checkSkuAllowed(request, skuCode) {
    const filter = await getAllowedSkuFilter(request);
    if (filter.all) return true;
    return filter.skus.has(skuCode);
  }
  
  // GET /api/inbound-date-overrides
  // 工作台加载时调用,合并到 batches.arriveDate
  // 可选过滤: ?sku=xxx
  // v0.7.7: 按部门过滤
  app.get('/', async (request) => {
    const filter = await getAllowedSkuFilter(request);
    const { sku } = request.query || {};
    
    // admin 不限制部门; 普通用户限制在自己 SKU 范围内
    const where = { tenantId: filter.tenantId };
    if (sku) {
      // 单个 SKU 查询: 先校验权限
      if (!filter.all && !filter.skus.has(sku)) {
        return { overrides: [], count: 0 };  // 跨部门查 → 空
      }
      where.sku = sku;
    } else if (!filter.all) {
      // 列出所有: 限制在我能看的 SKU 内
      if (filter.skus.size === 0) {
        return { overrides: [], count: 0 };
      }
      where.sku = { in: Array.from(filter.skus) };
    }
    
    const rows = await prisma.inboundDateOverride.findMany({
      where,
      select: {
        sku: true, batchKey: true,
        originalDate: true, overrideDate: true,
        note: true, updatedAt: true, updatedBy: true,
      },
      orderBy: { updatedAt: 'desc' },
    });
    return { overrides: rows, count: rows.length };
  });

  // POST /api/inbound-date-overrides
  // upsert (sku + batchKey + overrideDate)
  // 权限: supervisor+ (影响补货决策, operator 不允许)
  // v0.7.7: 还要在用户部门内 (跨部门不能改)
  app.post('/', { preHandler: requireRole(['supervisor', 'admin', 'superadmin']) }, async (request, reply) => {
    const tenantId = tenantScope(request);
    const userId = request.user.id;
    const { sku, batchKey, originalDate, overrideDate, note } = request.body || {};
    
    if (!sku || !batchKey || !overrideDate) {
      return reply.code(400).send({ error: 'sku, batchKey, overrideDate 都必填' });
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(overrideDate)) {
      return reply.code(400).send({ error: 'overrideDate 格式必须是 YYYY-MM-DD' });
    }
    if (originalDate && !/^\d{4}-\d{2}-\d{2}$/.test(originalDate)) {
      return reply.code(400).send({ error: 'originalDate 格式必须是 YYYY-MM-DD' });
    }
    
    // v0.7.7: 部门权限校验
    const allowed = await checkSkuAllowed(request, sku);
    if (!allowed) {
      return reply.code(403).send({ error: '无权修改该 SKU 的入库日期 (SKU 不在你的部门权限内)' });
    }
    
    const row = await prisma.inboundDateOverride.upsert({
      where: {
        tenantId_sku_batchKey: { tenantId, sku, batchKey },
      },
      update: {
        overrideDate,
        originalDate: originalDate || undefined,
        note: note || null,
        updatedBy: userId,
      },
      create: {
        tenantId, sku, batchKey,
        originalDate: originalDate || null,
        overrideDate,
        note: note || null,
        updatedBy: userId,
      },
    });
    
    // 审计
    await prisma.auditLog.create({
      data: {
        tenantId, userId,
        action: 'set_inbound_date_override',
        resource: `sku:${sku}|${batchKey}`,
        metadata: JSON.stringify({ originalDate, overrideDate, note }),
      },
    });
    
    return { success: true, override: row };
  });

  // DELETE /api/inbound-date-overrides
  // 恢复原日期
  // v0.7.7: 也要部门权限校验
  app.delete('/', { preHandler: requireRole(['supervisor', 'admin', 'superadmin']) }, async (request, reply) => {
    const tenantId = tenantScope(request);
    const userId = request.user.id;
    const { sku, batchKey } = request.body || {};
    if (!sku || !batchKey) return reply.code(400).send({ error: 'sku, batchKey 必填' });
    
    // v0.7.7: 部门权限校验
    const allowed = await checkSkuAllowed(request, sku);
    if (!allowed) {
      return reply.code(403).send({ error: '无权删除该 SKU 的入库日期覆盖 (SKU 不在你的部门权限内)' });
    }
    
    try {
      await prisma.inboundDateOverride.delete({
        where: { tenantId_sku_batchKey: { tenantId, sku, batchKey } },
      });
    } catch (e) {
      if (e.code === 'P2025') return { success: true, deleted: 0 };
      throw e;
    }
    
    await prisma.auditLog.create({
      data: {
        tenantId, userId,
        action: 'clear_inbound_date_override',
        resource: `sku:${sku}|${batchKey}`,
      },
    });
    
    return { success: true, deleted: 1 };
  });
}
