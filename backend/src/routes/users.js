// 用户管理路由 - 完整版
// 第1批: list, role, active, password (已有)
// 第2批: invite (admin直接创建), delete (软删), audit (审计)
import { tenantScope, requireRole, invalidateUserCache } from '../middlewares/authenticate.js';
import bcrypt from 'bcryptjs';

const VALID_ROLES = ['admin', 'supervisor', 'operator'];

// 辅助: 写审计日志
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
    // 审计失败不影响主流程, 但记到 server log
    console.warn('[AUDIT] write failed:', e.message);
  }
}

export default async function usersRoutes(app) {
  const { prisma } = app;
  app.addHook('preHandler', app.authenticate);

  // GET /api/users/jiajia-name-map - 任何认证用户可调
  // 返回 本租户用户的 G+负责人姓名/姓名 → user.id 映射
  // 用于: 前端同步G+时, 把G+负责人姓名 转成 ownerId
  app.get('/jiajia-name-map', async (request) => {
    const tenantId = tenantScope(request);
    const users = await prisma.user.findMany({
      where: { tenantId, deletedAt: null, isActive: true },
      select: { id: true, name: true, jiajiaAccountName: true },
    });
    // 构建 name → id 的映射 (优先 jiajiaAccountName, 兜底 name)
    const map = {};
    // 先放 name (低优先)
    for (const u of users) {
      const n = (u.name || '').trim().toLowerCase();
      if (n) map[n] = u.id;
    }
    // 再放 jiajiaAccountName (覆盖低优先)
    for (const u of users) {
      const j = (u.jiajiaAccountName || '').trim().toLowerCase();
      if (j) map[j] = u.id;
    }
    return { map, count: Object.keys(map).length };
  });

  // GET /api/users - 列出本公司所有用户(排除已软删除)
  app.get('/', { preHandler: requireRole(['admin', 'superadmin']) }, async (request) => {
    const tenantId = tenantScope(request);
    const users = await prisma.user.findMany({
      where: { tenantId, deletedAt: null }, // 排除已删除
      select: {
        id: true, email: true, name: true, role: true,
        isActive: true, lastLoginAt: true, createdAt: true,
        jiajiaAccountName: true,
      },
      orderBy: [{ role: 'asc' }, { createdAt: 'asc' }],
    });
    
    // ⭐ 加部门信息 (含 isLeader)
    if (users.length > 0) {
      const userIds = users.map(u => u.id);
      const deptList = await prisma.userDepartment.findMany({
        where: { userId: { in: userIds } },
        include: { department: { select: { id: true, code: true, name: true } } },
      });
      const userDeptMap = {};
      for (const ud of deptList) {
        if (!userDeptMap[ud.userId]) userDeptMap[ud.userId] = [];
        userDeptMap[ud.userId].push({
          id: ud.department.id,
          code: ud.department.code,
          name: ud.department.name,
          isPrimary: ud.isPrimary,
          isLeader: ud.isLeader,
        });
      }
      for (const u of users) {
        u.departments = userDeptMap[u.id] || [];
      }
    }
    
    return { users, count: users.length };
  });

  // PUT /api/users/:id/jiajia-name - 设置某用户的 G+负责人姓名 (admin only)
  // body: { jiajiaAccountName: "刘瀚阳" | null }
  app.put('/:id/jiajia-name', { preHandler: requireRole(['admin', 'superadmin']) }, async (request, reply) => {
    const tenantId = tenantScope(request);
    const targetId = Number(request.params.id);
    let { jiajiaAccountName } = request.body || {};
    
    // 允许 null 或 字符串
    if (jiajiaAccountName !== null && typeof jiajiaAccountName !== 'string') {
      return reply.code(400).send({ error: 'jiajiaAccountName 必须是字符串或null' });
    }
    if (typeof jiajiaAccountName === 'string') {
      jiajiaAccountName = jiajiaAccountName.trim();
      if (jiajiaAccountName.length > 80) return reply.code(400).send({ error: '姓名过长' });
      if (jiajiaAccountName === '') jiajiaAccountName = null;
    }
    
    const target = await prisma.user.findUnique({ where: { id: targetId } });
    if (!target || target.tenantId !== tenantId || target.deletedAt) {
      return reply.code(404).send({ error: '用户不存在或已删除' });
    }
    
    // 检查同租户内 jiajiaAccountName 唯一(避免两人都标"刘瀚阳")
    if (jiajiaAccountName) {
      const dup = await prisma.user.findFirst({
        where: { tenantId, jiajiaAccountName, deletedAt: null, id: { not: targetId } },
      });
      if (dup) return reply.code(400).send({ error: `G+负责人姓名 "${jiajiaAccountName}" 已被 ${dup.email} 占用, 同名只能绑定一人` });
    }
    
    const oldValue = target.jiajiaAccountName;
    await prisma.user.update({ where: { id: targetId }, data: { jiajiaAccountName } });
    await audit(prisma, {
      tenantId, userId: request.user.id, action: 'user_jiajia_name_changed',
      resource: `user:${targetId}`, ip: request.ip,
      metadata: { targetEmail: target.email, oldValue, newValue: jiajiaAccountName },
    });
    return { ok: true, id: targetId, jiajiaAccountName };
  });

  // PUT /api/users/:id/role - 改角色
  app.put('/:id/role', { preHandler: requireRole(['admin', 'superadmin']) }, async (request, reply) => {
    const tenantId = tenantScope(request);
    const targetId = Number(request.params.id);
    const { role } = request.body || {};
    
    if (!VALID_ROLES.includes(role)) return reply.code(400).send({ error: '无效角色' });
    if (targetId === request.user.id) return reply.code(403).send({ error: '不能修改自己的角色' });
    
    const target = await prisma.user.findUnique({ where: { id: targetId } });
    if (!target || target.tenantId !== tenantId || target.deletedAt) {
      return reply.code(404).send({ error: '用户不存在或已删除' });
    }
    if (target.role === 'superadmin') return reply.code(403).send({ error: '不能修改超级管理员' });
    
    const oldRole = target.role;
    await prisma.user.update({ where: { id: targetId }, data: { role } });
    invalidateUserCache(targetId); // 角色变 立即生效
    await audit(prisma, {
      tenantId, userId: request.user.id, action: 'user_role_changed',
      resource: `user:${targetId}`, ip: request.ip,
      metadata: { targetEmail: target.email, oldRole, newRole: role },
    });
    return { ok: true, id: targetId, role };
  });

  // PUT /api/users/:id/active - 启用/禁用
  app.put('/:id/active', { preHandler: requireRole(['admin', 'superadmin']) }, async (request, reply) => {
    const tenantId = tenantScope(request);
    const targetId = Number(request.params.id);
    const { isActive } = request.body || {};
    
    if (typeof isActive !== 'boolean') return reply.code(400).send({ error: 'isActive 必须是 boolean' });
    if (targetId === request.user.id) return reply.code(403).send({ error: '不能禁用自己' });
    
    const target = await prisma.user.findUnique({ where: { id: targetId } });
    if (!target || target.tenantId !== tenantId || target.deletedAt) {
      return reply.code(404).send({ error: '用户不存在或已删除' });
    }
    if (target.role === 'superadmin') return reply.code(403).send({ error: '不能禁用超级管理员' });
    
    await prisma.user.update({ where: { id: targetId }, data: { isActive } });
    invalidateUserCache(targetId); // 禁用 立即生效
    await audit(prisma, {
      tenantId, userId: request.user.id, action: isActive ? 'user_enabled' : 'user_disabled',
      resource: `user:${targetId}`, ip: request.ip,
      metadata: { targetEmail: target.email },
    });
    return { ok: true, id: targetId, isActive };
  });

  // PUT /api/users/me/password - 改自己密码
  app.put('/me/password', async (request, reply) => {
    const userId = request.user.id;
    const { oldPassword, newPassword } = request.body || {};
    
    if (!oldPassword || !newPassword) return reply.code(400).send({ error: '旧密码和新密码必须提供' });
    
    // ⭐ 强密码校验 - 8位+ + 至少3类 (大写/小写/数字/特殊符)
    if (newPassword.length < 8) return reply.code(400).send({ error: '新密码至少 8 位' });
    if (newPassword.length > 80) return reply.code(400).send({ error: '新密码最多 80 位' });
    const hasLower = /[a-z]/.test(newPassword);
    const hasUpper = /[A-Z]/.test(newPassword);
    const hasDigit = /[0-9]/.test(newPassword);
    const hasSpec  = /[^A-Za-z0-9]/.test(newPassword);
    if ([hasLower, hasUpper, hasDigit, hasSpec].filter(Boolean).length < 3) {
      return reply.code(400).send({ error: '密码必须包含 大写 / 小写 / 数字 / 特殊符号 至少 3 类' });
    }
    if (oldPassword === newPassword) return reply.code(400).send({ error: '新密码不能与旧密码相同' });
    
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) return reply.code(404).send({ error: '用户不存在' });
    
    const valid = await bcrypt.compare(oldPassword, user.passwordHash);
    if (!valid) return reply.code(401).send({ error: '旧密码错误' });
    
    const newHash = await bcrypt.hash(newPassword, 10);
    await prisma.user.update({ 
      where: { id: userId }, 
      data: { 
        passwordHash: newHash, 
        passwordChangedAt: new Date(),
        mustChangePassword: false,  // ⭐ 清首次登录强制改密标记
      } 
    });
    invalidateUserCache(userId); // 强制 老token 失效
    await audit(prisma, {
      tenantId: user.tenantId, userId, action: 'password_changed',
      resource: `user:${userId}`, ip: request.ip,
    });
    return { ok: true, message: '密码已更新' };
  });

  // POST /api/users/invite - admin创建新用户(填邮箱+临时密码)
  // body: { email, name, role, password }
  app.post('/invite', { preHandler: requireRole(['admin', 'superadmin']) }, async (request, reply) => {
    const tenantId = tenantScope(request);
    const { email, name, role, password } = request.body || {};
    
    if (!email || !name || !role || !password) {
      return reply.code(400).send({ error: '邮箱/姓名/角色/临时密码 都必须提供' });
    }
    const trimEmail = String(email).trim().toLowerCase();
    if (!trimEmail.match(/^[^\s@]+@[^\s@]+\.[^\s@]+$/)) {
      return reply.code(400).send({ error: '邮箱格式不正确' });
    }
    if (!VALID_ROLES.includes(role)) return reply.code(400).send({ error: '无效角色' });
    if (password.length < 6) return reply.code(400).send({ error: '临时密码至少6位' });
    if (String(name).trim().length < 1) return reply.code(400).send({ error: '姓名不能为空' });
    
    // 检查邮箱是否已存在
    const existing = await prisma.user.findUnique({ where: { email: trimEmail } });
    if (existing) {
      if (existing.deletedAt) {
        return reply.code(400).send({ error: '此邮箱曾被使用过, 已软删除. 请联系超级管理员恢复或换邮箱' });
      }
      return reply.code(400).send({ error: '邮箱已被注册' });
    }
    
    // 创建用户 - 设 mustChangePassword=true (首次登录必改)
    const passwordHash = await bcrypt.hash(password, 10);
    const newUser = await prisma.user.create({
      data: {
        tenantId, email: trimEmail, name: String(name).trim(),
        role, passwordHash, isActive: true,
        mustChangePassword: true,  // ⭐ 首次登录强制改密
      },
      select: { id: true, email: true, name: true, role: true },
    });
    
    await audit(prisma, {
      tenantId, userId: request.user.id, action: 'user_invited',
      resource: `user:${newUser.id}`, ip: request.ip,
      metadata: { invitedEmail: trimEmail, role, name: newUser.name },
    });
    
    return { ok: true, user: newUser, message: `用户 ${trimEmail} 已创建. 请告知用户初始密码, 用户首次登录必须修改密码.` };
  });

  // DELETE /api/users/:id - 软删除用户
  app.delete('/:id', { preHandler: requireRole(['admin', 'superadmin']) }, async (request, reply) => {
    const tenantId = tenantScope(request);
    const targetId = Number(request.params.id);
    
    if (targetId === request.user.id) return reply.code(403).send({ error: '不能删除自己' });
    
    const target = await prisma.user.findUnique({ where: { id: targetId } });
    if (!target || target.tenantId !== tenantId) {
      return reply.code(404).send({ error: '用户不存在' });
    }
    if (target.deletedAt) return reply.code(400).send({ error: '用户已删除' });
    if (target.role === 'superadmin') return reply.code(403).send({ error: '不能删除超级管理员' });
    
    // 软删除: 标记 deletedAt + isActive=false (双保险, 即使代码遗漏 deletedAt 检查 也无法登录)
    await prisma.user.update({
      where: { id: targetId },
      data: { deletedAt: new Date(), isActive: false },
    });
    
    await audit(prisma, {
      tenantId, userId: request.user.id, action: 'user_deleted',
      resource: `user:${targetId}`, ip: request.ip,
      metadata: { targetEmail: target.email, targetName: target.name },
    });
    
    return { ok: true, id: targetId, message: '用户已软删除' };
  });

  // GET /api/users/audit-logs - 审计日志
  // query: ?limit=50&offset=0&action=user_role_changed
  app.get('/audit-logs', { preHandler: requireRole(['admin', 'superadmin']) }, async (request) => {
    const tenantId = tenantScope(request);
    const { limit = '50', offset = '0', action } = request.query || {};
    const lim = Math.min(200, Math.max(1, Number(limit) || 50));
    const off = Math.max(0, Number(offset) || 0);
    
    // 只看用户管理类事件
    const userMgmtActions = [
      'user_role_changed', 'user_enabled', 'user_disabled',
      'password_changed', 'user_invited', 'user_deleted',
      'user_jiajia_name_changed',
    ];
    const where = { tenantId, action: { in: userMgmtActions } };
    if (action && userMgmtActions.includes(action)) where.action = action;
    
    const [logs, total] = await Promise.all([
      prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: lim,
        skip: off,
      }),
      prisma.auditLog.count({ where }),
    ]);
    
    // 加 actor 信息(谁做的)
    const actorIds = [...new Set(logs.map((l) => l.userId).filter(Boolean))];
    const actors = actorIds.length > 0
      ? await prisma.user.findMany({
          where: { id: { in: actorIds } },
          select: { id: true, email: true, name: true },
        })
      : [];
    const actorMap = Object.fromEntries(actors.map((u) => [u.id, u]));
    
    const enriched = logs.map((l) => ({
      ...l,
      metadata: l.metadata ? (function() { try { return JSON.parse(l.metadata); } catch (e) { return l.metadata; } })() : null,
      actor: l.userId ? actorMap[l.userId] : null,
    }));
    
    return { logs: enriched, total, limit: lim, offset: off };
  });
}
