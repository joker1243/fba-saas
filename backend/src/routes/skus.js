// SKU路由 - 演示多租户数据隔离 + 角色权限 + 部门权限 + 字段权限
import { tenantScope, requireRole } from '../middlewares/authenticate.js';
import { buildSkuDeptWhere, assertUserCanSku, assertUserCanDept, applySkuFieldFilter } from '../middlewares/dataScope.js';
import { z } from 'zod';

export default async function skusRoutes(app) {
  const { prisma } = app;

  // 所有路由都需要登录
  app.addHook('preHandler', app.authenticate);

  // GET /api/skus - 列表
  // 数据权限: admin看全部 / 其他按部门过滤
  // 字段权限: operator(非部门负责人) 看不到 cost
  app.get('/', async (request) => {
    const tenantId = tenantScope(request);
    const user = request.user;

    const deptWhere = await buildSkuDeptWhere(prisma, user);
    const where = { tenantId, isActive: true, ...deptWhere };

    const skus = await prisma.sku.findMany({
      where,
      include: { owner: { select: { id: true, name: true } } },
      orderBy: { skuCode: 'asc' },
      take: 1000,
    });
    
    // 应用字段权限 - operator(非部门负责人) cost 字段会被剔除
    const filtered = await applySkuFieldFilter(prisma, user, skus);
    return { skus: filtered, total: filtered.length };
  });

  // GET /api/skus/:id
  app.get('/:id', async (request, reply) => {
    const tenantId = tenantScope(request);
    const id = parseInt(request.params.id, 10);
    const sku = await prisma.sku.findFirst({
      where: { id, tenantId },
      include: { owner: { select: { id: true, name: true } } },
    });
    if (!sku) return reply.code(404).send({ error: 'SKU not found' });
    // 运营员只能看自己负责的
    if (request.user.role === 'operator' && sku.ownerId !== request.user.id) {
      return reply.code(403).send({ error: 'Not your SKU' });
    }
    return { sku };
  });

  // POST /api/skus - 创建 (主管/管理员)
  app.post('/', { preHandler: requireRole(['supervisor', 'admin', 'superadmin']) }, async (request, reply) => {
    const tenantId = tenantScope(request);
    const schema = z.object({
      skuCode: z.string().min(1).max(120),
      asin: z.string().optional(),
      model: z.string().optional(),
      marketplace: z.enum(['US', 'CA', 'UK', 'DE']).default('US'),
      boxQty: z.number().int().min(1).default(1),
      ownerId: z.number().int().optional(),
    });
    const body = schema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: body.error.issues });

    // 检查重复
    const exists = await prisma.sku.findFirst({ where: { tenantId, skuCode: body.data.skuCode } });
    if (exists) return reply.code(409).send({ error: 'SKU已存在' });
    
    // 校验 ownerId - 必须是当前租户的真实用户
    if (body.data.ownerId != null) {
      const owner = await prisma.user.findFirst({ 
        where: { id: Number(body.data.ownerId), tenantId, deletedAt: null } 
      });
      if (!owner) {
        return reply.code(400).send({ error: 'ownerId 无效 - 不是当前租户的有效用户' });
      }
    }

    const sku = await prisma.sku.create({
      data: { ...body.data, tenantId },
    });
    return { sku };
  });

  // PUT /api/skus/:id - 更新 (字段白名单 + 部门权限)
  app.put('/:id', async (request, reply) => {
    const tenantId = tenantScope(request);
    const id = parseInt(request.params.id, 10);
    const sku = await prisma.sku.findFirst({ where: { id, tenantId } });
    if (!sku) return reply.code(404).send({ error: 'SKU not found' });
    
    // ⭐ 部门权限校验
    try {
      await assertUserCanSku(prisma, request.user, sku);
    } catch (e) {
      return reply.code(e.statusCode || 403).send({ error: e.message });
    }

    // ⭐ 字段白名单 - 按角色控制
    // 注意: Q3 改为 operator = supervisor 范围 (本部门内能改)
    const baseAllowed = ['asin', 'fnsku', 'model', 'msku', 'marketplace', 'boxQty', 'brand', 'category', 'prodClass', 'note'];
    const supervisorAllowed = [...baseAllowed, 'cost', 'ownerId', 'deptId'];
    const adminAllowed = [...supervisorAllowed, 'isActive', 'skuCode'];
    
    const role = request.user.role;
    const allowed = role === 'operator' ? baseAllowed
                  : role === 'supervisor' ? supervisorAllowed
                  : adminAllowed;
    
    const body = request.body || {};
    const updates = {};
    for (const k of allowed) {
      if (body[k] !== undefined) updates[k] = body[k];
    }
    
    if (Object.keys(updates).length === 0) {
      return reply.code(400).send({ error: '没有可更新的字段' });
    }
    
    // 校验 ownerId - 必须是当前租户的真实用户
    if (updates.ownerId != null) {
      const newOwner = await prisma.user.findFirst({ 
        where: { id: Number(updates.ownerId), tenantId, deletedAt: null } 
      });
      if (!newOwner) {
        return reply.code(400).send({ error: 'ownerId 无效 - 不是当前租户的有效用户' });
      }
      updates.ownerId = Number(updates.ownerId);
    }
    
    // ⭐ 校验 deptId - 必须是用户能操作的部门
    if (updates.deptId !== undefined) {
      const newDeptId = updates.deptId == null ? null : Number(updates.deptId);
      if (newDeptId != null) {
        const dept = await prisma.department.findFirst({ where: { id: newDeptId, tenantId } });
        if (!dept) return reply.code(400).send({ error: 'deptId 无效' });
        try {
          await assertUserCanDept(prisma, request.user, newDeptId);
        } catch (e) {
          return reply.code(e.statusCode || 403).send({ error: '不能将SKU分配到您没权限的部门' });
        }
      }
      updates.deptId = newDeptId;
    }
    
    const updated = await prisma.sku.update({ where: { id }, data: updates });
    return { sku: updated };
  });

  // DELETE /api/skus/:id - 软删除 (仅管理员)
  app.delete('/:id', { preHandler: requireRole(['admin', 'superadmin']) }, async (request, reply) => {
    const tenantId = tenantScope(request);
    const id = parseInt(request.params.id, 10);
    const sku = await prisma.sku.findFirst({ where: { id, tenantId } });
    if (!sku) return reply.code(404).send({ error: 'SKU not found' });
    await prisma.sku.update({ where: { id }, data: { isActive: false } });
    return { ok: true };
  });
}
