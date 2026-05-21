// 部门管理 - admin only
// CRUD + 分配用户/仓库
import { tenantScope, requireRole } from '../middlewares/authenticate.js';

// 审计日志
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

export default async function (app) {
  const { prisma } = app;
  app.addHook('preHandler', app.authenticate);
  
  // 列表 - 任何登录用户都能看 (用于下拉选择 等)
  app.get('/departments', async (req) => {
    const tenantId = tenantScope(req);
    const list = await prisma.department.findMany({
      where: { tenantId, isActive: true },
      orderBy: [{ id: 'asc' }],
    });
    // 加 SKU/用户/仓库 计数 + 部门负责人列表
    const enriched = await Promise.all(list.map(async (d) => {
      const [skuCount, userCount, whCount, leaders] = await Promise.all([
        prisma.sku.count({ where: { tenantId, deptId: d.id, isActive: true } }),
        prisma.userDepartment.count({ where: { departmentId: d.id } }),
        prisma.warehouse.count({ where: { tenantId, deptId: d.id, isActive: true } }),
        prisma.userDepartment.findMany({
          where: { departmentId: d.id, isLeader: true },
          select: { userId: true },
        }),
      ]);
      // 拉 leader 用户基础信息
      const leaderUsers = leaders.length > 0
        ? await prisma.user.findMany({
            where: { id: { in: leaders.map(x => x.userId) } },
            select: { id: true, name: true, email: true },
          })
        : [];
      return { ...d, skuCount, userCount, whCount, leaders: leaderUsers };
    }));
    return enriched;
  });
  
  // 创建 - admin only
  app.post('/departments', { preHandler: requireRole(['admin', 'superadmin']) }, async (req, reply) => {
    const tenantId = tenantScope(req);
    const userId = req.user.id;
    const { code, name, description } = req.body || {};
    
    if (!code || !name) {
      return reply.code(400).send({ error: 'code 和 name 必填' });
    }
    if (!/^[A-Z0-9]{2,20}$/.test(code)) {
      return reply.code(400).send({ error: 'code 必须是 2-20位大写字母/数字' });
    }
    
    // 检查重复
    const exists = await prisma.department.findFirst({
      where: { tenantId, OR: [{ code }, { name }] },
    });
    if (exists) {
      return reply.code(409).send({ error: '部门代号或名称已存在' });
    }
    
    const dept = await prisma.department.create({
      data: { tenantId, code, name, description: description || null, createdBy: userId },
    });
    
    await audit(prisma, {
      tenantId, userId,
      action: 'department.create',
      resource: 'department:' + dept.id,
      ip: req.ip,
      metadata: { code, name },
    });
    
    return dept;
  });
  
  // 更新 - admin only
  app.put('/departments/:id', { preHandler: requireRole(['admin', 'superadmin']) }, async (req, reply) => {
    const tenantId = tenantScope(req);
    const userId = req.user.id;
    const id = Number(req.params.id);
    const { name, description, isActive } = req.body || {};
    
    const exist = await prisma.department.findFirst({ where: { id, tenantId } });
    if (!exist) return reply.code(404).send({ error: '部门不存在' });
    
    const data = {};
    if (name != null && name !== exist.name) {
      // 检查重名
      const dup = await prisma.department.findFirst({ where: { tenantId, name, id: { not: id } } });
      if (dup) return reply.code(409).send({ error: '部门名重复' });
      data.name = name;
    }
    if (description !== undefined) data.description = description;
    if (isActive != null) data.isActive = !!isActive;
    
    const updated = await prisma.department.update({ where: { id }, data });
    
    await audit(prisma, {
      tenantId, userId,
      action: 'department.update',
      resource: 'department:' + id,
      ip: req.ip,
      metadata: { changes: data },
    });
    
    return updated;
  });
  
  // 删除 - admin only - 只允许 SKU/仓库都不挂在此部门时
  app.delete('/departments/:id', { preHandler: requireRole(['admin', 'superadmin']) }, async (req, reply) => {
    const tenantId = tenantScope(req);
    const userId = req.user.id;
    const id = Number(req.params.id);
    
    const exist = await prisma.department.findFirst({ where: { id, tenantId } });
    if (!exist) return reply.code(404).send({ error: '部门不存在' });
    
    // 检查 占用
    const [skuCount, whCount, userCount] = await Promise.all([
      prisma.sku.count({ where: { tenantId, deptId: id } }),
      prisma.warehouse.count({ where: { tenantId, deptId: id } }),
      prisma.userDepartment.count({ where: { departmentId: id } }),
    ]);
    
    if (skuCount > 0 || whCount > 0 || userCount > 0) {
      return reply.code(409).send({ 
        error: '部门有资源未清理 - 不能删除',
        detail: { skuCount, whCount, userCount },
      });
    }
    
    await prisma.department.delete({ where: { id } });
    
    await audit(prisma, {
      tenantId, userId,
      action: 'department.delete',
      resource: 'department:' + id,
      ip: req.ip,
      metadata: { code: exist.code, name: exist.name },
    });
    
    return { ok: true };
  });
  
  // 分配用户到部门 - admin only
  // body: { userIds: [1,2,3], leaderUserIds?: [1] }
  // userIds: 全量替换部门成员
  // leaderUserIds: 这些用户是部门负责人 (必须是 userIds 子集)
  app.post('/departments/:id/users', { preHandler: requireRole(['admin', 'superadmin']) }, async (req, reply) => {
    const tenantId = tenantScope(req);
    const userId = req.user.id;
    const deptId = Number(req.params.id);
    const { userIds, leaderUserIds } = req.body || {};
    
    if (!Array.isArray(userIds)) return reply.code(400).send({ error: 'userIds 必须是数组' });
    const leaders = Array.isArray(leaderUserIds) ? leaderUserIds.map(Number) : [];
    
    const dept = await prisma.department.findFirst({ where: { id: deptId, tenantId } });
    if (!dept) return reply.code(404).send({ error: '部门不存在' });
    
    // 校验 userIds 都是本租户用户
    if (userIds.length > 0) {
      const validUsers = await prisma.user.count({
        where: { id: { in: userIds.map(Number) }, tenantId, deletedAt: null },
      });
      if (validUsers !== userIds.length) {
        return reply.code(400).send({ error: '部分 userId 无效' });
      }
    }
    
    // 校验 leaders 必须是 userIds 子集
    for (const lid of leaders) {
      if (!userIds.map(Number).includes(lid)) {
        return reply.code(400).send({ error: '部门负责人必须是部门成员' });
      }
    }
    
    // 全量替换: 先删 后加
    await prisma.userDepartment.deleteMany({ where: { departmentId: deptId } });
    
    if (userIds.length > 0) {
      await prisma.userDepartment.createMany({
        data: userIds.map(uid => ({
          userId: Number(uid),
          departmentId: deptId,
          isLeader: leaders.includes(Number(uid)),
          assignedBy: userId,
        })),
      });
    }
    
    await audit(prisma, {
      tenantId, userId,
      action: 'department.users_assigned',
      resource: 'department:' + deptId,
      ip: req.ip,
      metadata: { userIds, leaderUserIds: leaders },
    });
    
    return { ok: true, count: userIds.length, leaderCount: leaders.length };
  });
  
  // 设置/取消 部门负责人 - admin only
  // body: { isLeader: true/false }
  app.put('/departments/:id/users/:userId/leader', { preHandler: requireRole(['admin', 'superadmin']) }, async (req, reply) => {
    const tenantId = tenantScope(req);
    const userId = req.user.id;
    const deptId = Number(req.params.id);
    const targetUserId = Number(req.params.userId);
    const { isLeader } = req.body || {};
    
    const ud = await prisma.userDepartment.findFirst({
      where: { departmentId: deptId, userId: targetUserId },
    });
    if (!ud) return reply.code(404).send({ error: '该用户不在该部门' });
    
    await prisma.userDepartment.update({
      where: { id: ud.id },
      data: { isLeader: !!isLeader },
    });
    
    await audit(prisma, {
      tenantId, userId,
      action: 'department.leader_changed',
      resource: 'department:' + deptId,
      ip: req.ip,
      metadata: { targetUserId, isLeader: !!isLeader },
    });
    
    return { ok: true };
  });
  
  // 给某用户分配多个部门 - admin only
  // body: { deptIds: [1,2,3] }
  app.put('/users/:id/departments', { preHandler: requireRole(['admin', 'superadmin']) }, async (req, reply) => {
    const tenantId = tenantScope(req);
    const userId = req.user.id;
    const targetUserId = Number(req.params.id);
    const { deptIds } = req.body || {};
    
    if (!Array.isArray(deptIds)) return reply.code(400).send({ error: 'deptIds 必须是数组' });
    
    const target = await prisma.user.findFirst({ where: { id: targetUserId, tenantId, deletedAt: null } });
    if (!target) return reply.code(404).send({ error: '用户不存在' });
    
    if (deptIds.length > 0) {
      const validDepts = await prisma.department.count({
        where: { id: { in: deptIds.map(Number) }, tenantId },
      });
      if (validDepts !== deptIds.length) {
        return reply.code(400).send({ error: '部分 deptId 无效' });
      }
    }
    
    await prisma.userDepartment.deleteMany({ where: { userId: targetUserId } });
    
    if (deptIds.length > 0) {
      await prisma.userDepartment.createMany({
        data: deptIds.map(did => ({
          userId: targetUserId,
          departmentId: Number(did),
          assignedBy: userId,
        })),
      });
    }
    
    await audit(prisma, {
      tenantId, userId,
      action: 'user.departments_assigned',
      resource: 'user:' + targetUserId,
      ip: req.ip,
      metadata: { deptIds, targetEmail: target.email },
    });
    
    return { ok: true, count: deptIds.length };
  });
  
  // 获取某用户的部门列表
  app.get('/users/:id/departments', async (req, reply) => {
    const tenantId = tenantScope(req);
    const targetUserId = Number(req.params.id);
    
    const target = await prisma.user.findFirst({ where: { id: targetUserId, tenantId } });
    if (!target) return reply.code(404).send({ error: '用户不存在' });
    
    const list = await prisma.userDepartment.findMany({
      where: { userId: targetUserId },
      include: { department: true },
    });
    return list.map(x => x.department);
  });
}
