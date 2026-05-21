// 认证路由: 注册 / 登录 / 获取当前用户
import bcrypt from 'bcryptjs';
import { z } from 'zod';

// ⭐ 强密码校验
// 要求: 8-80字符 + 至少3类 (大写/小写/数字/特殊符)
const StrongPasswordSchema = z.string()
  .min(8, '密码至少 8 位')
  .max(80, '密码最长 80 位')
  .refine((p) => {
    const hasLower = /[a-z]/.test(p);
    const hasUpper = /[A-Z]/.test(p);
    const hasDigit = /[0-9]/.test(p);
    const hasSpec = /[^A-Za-z0-9]/.test(p);
    return [hasLower, hasUpper, hasDigit, hasSpec].filter(Boolean).length >= 3;
  }, '密码必须包含 大写 / 小写 / 数字 / 特殊符号 至少3类');

const RegisterSchema = z.object({
  tenantName: z.string().min(2).max(120),
  email: z.string().email(),
  password: StrongPasswordSchema,
  name: z.string().min(1).max(80),
});

const LoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

// ⭐ 登录限流 - 内存(进程级)版 简单可用
// 生产建议用 Redis - 但小团队 内存够用
// 维度: email + IP 二者其一达上限就锁
const loginAttempts = new Map(); // key -> { count, firstAt, lockedUntil }
const MAX_ATTEMPTS = 5;          // 5 次失败
const LOCK_MS = 15 * 60 * 1000;  // 锁 15 分钟
const RESET_MS = 30 * 60 * 1000; // 30 分钟内累计

function getAttemptKey(email, ip) {
  return [`e:${(email || '').toLowerCase()}`, `i:${ip || ''}`];
}

function isLocked(keys) {
  const now = Date.now();
  for (const k of keys) {
    const rec = loginAttempts.get(k);
    if (rec && rec.lockedUntil && rec.lockedUntil > now) {
      return { locked: true, until: rec.lockedUntil, key: k };
    }
  }
  return { locked: false };
}

function recordFailure(keys) {
  const now = Date.now();
  for (const k of keys) {
    let rec = loginAttempts.get(k);
    if (!rec || (now - rec.firstAt) > RESET_MS) {
      rec = { count: 0, firstAt: now, lockedUntil: 0 };
    }
    rec.count++;
    if (rec.count >= MAX_ATTEMPTS) {
      rec.lockedUntil = now + LOCK_MS;
    }
    loginAttempts.set(k, rec);
  }
}

function clearAttempts(keys) {
  for (const k of keys) loginAttempts.delete(k);
}

// 定时清旧记录 (避免内存涨)
setInterval(() => {
  const now = Date.now();
  for (const [k, rec] of loginAttempts.entries()) {
    if ((now - rec.firstAt) > 2 * RESET_MS && (!rec.lockedUntil || rec.lockedUntil < now)) {
      loginAttempts.delete(k);
    }
  }
}, 5 * 60 * 1000);

export default async function authRoutes(app) {
  const { prisma } = app;

  // POST /api/auth/register - 新公司注册(创建租户+管理员)
  // ⚠ 默认关闭 (ALLOW_REGISTRATION=true 才允许)
  // 内部企业系统 应该关闭公开注册 通过 admin 邀请创建用户
  app.post('/register', async (request, reply) => {
    if (process.env.ALLOW_REGISTRATION !== 'true') {
      return reply.code(403).send({ 
        error: '公开注册已关闭, 请联系管理员邀请您加入' 
      });
    }
    
    const body = RegisterSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: body.error.issues });
    const { tenantName, email, password, name } = body.data;

    // 检查邮箱是否已注册
    const exists = await prisma.user.findUnique({ where: { email } });
    if (exists) return reply.code(409).send({ error: '邮箱已被注册' });

    const passwordHash = await bcrypt.hash(password, 10);
    
    // 事务: 创建tenant + 第一个管理员用户
    const result = await prisma.$transaction(async (tx) => {
      const tenant = await tx.tenant.create({ data: { name: tenantName } });
      const user = await tx.user.create({
        data: {
          tenantId: tenant.id,
          email,
          passwordHash,
          name,
          role: 'admin', // 注册的第一个用户=该租户管理员
        },
      });
      return { tenant, user };
    });

    const token = app.jwt.sign({
      id: result.user.id,
      tenantId: result.tenant.id,
      email: result.user.email,
      role: result.user.role,
      name: result.user.name,
    });

    return { token, user: { id: result.user.id, email, name, role: 'admin' }, tenant: { id: result.tenant.id, name: tenantName } };
  });

  // POST /api/auth/login
  app.post('/login', async (request, reply) => {
    const body = LoginSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: '邮箱或密码错误' });
    const { email, password } = body.data;
    const ip = request.ip;
    const keys = getAttemptKey(email, ip);
    
    // ⭐ 限流检查
    const lock = isLocked(keys);
    if (lock.locked) {
      const minsLeft = Math.ceil((lock.until - Date.now()) / 60000);
      // 写审计
      try {
        await prisma.auditLog.create({
          data: { tenantId: null, userId: null, action: 'login.rate_limited', ip, metadata: JSON.stringify({ email }) },
        });
      } catch(e) {}
      return reply.code(429).send({ 
        error: `登录失败次数过多, 已锁定 ${minsLeft} 分钟后再试`,
        retryAfter: minsLeft * 60,
      });
    }

    const user = await prisma.user.findUnique({
      where: { email },
      include: { tenant: true },
    });
    
    // ⭐ 统一失败提示 (不区分账号不存在/密码错 - 防枚举)
    if (!user || !user.isActive) {
      recordFailure(keys);
      try {
        await prisma.auditLog.create({
          data: { tenantId: null, userId: null, action: 'login.failed', ip, 
                  metadata: JSON.stringify({ email, reason: !user ? 'no_user' : 'inactive' }) },
        });
      } catch(e) {}
      return reply.code(401).send({ error: '邮箱或密码错误' });
    }

    const valid = await bcrypt.compare(password, user.passwordHash);
    if (!valid) {
      recordFailure(keys);
      try {
        await prisma.auditLog.create({
          data: { tenantId: user.tenantId, userId: user.id, action: 'login.failed', ip, 
                  metadata: JSON.stringify({ email, reason: 'bad_password' }) },
        });
      } catch(e) {}
      return reply.code(401).send({ error: '邮箱或密码错误' });
    }
    
    // ⭐ 成功 - 清失败记录
    clearAttempts(keys);

    // 更新最后登录时间
    await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    
    // 写成功审计
    try {
      await prisma.auditLog.create({
        data: { tenantId: user.tenantId, userId: user.id, action: 'login.success', ip, metadata: JSON.stringify({ email }) },
      });
    } catch(e) {}
    
    // 拉取部门信息 (含 isLeader)
    const deptList = await prisma.userDepartment.findMany({
      where: { userId: user.id },
      include: { department: { select: { id: true, code: true, name: true } } },
    });
    const departments = deptList.map(ud => ({
      id: ud.department.id,
      code: ud.department.code,
      name: ud.department.name,
      isPrimary: ud.isPrimary,
      isLeader: ud.isLeader,
    }));

    const token = app.jwt.sign({
      id: user.id,
      tenantId: user.tenantId,
      email: user.email,
      role: user.role,
      name: user.name,
    });

    return {
      token,
      user: { 
        id: user.id, email: user.email, name: user.name, role: user.role,
        // ⭐ 首次登录强制改密 标记
        mustChangePassword: !!user.mustChangePassword,
        departments,
        deptIds: departments.map(d => d.id),
        deptCodes: departments.map(d => d.code),
        deptNames: departments.map(d => d.name),
        isAnyDeptLeader: departments.some(d => d.isLeader),
      },
      tenant: { id: user.tenant.id, name: user.tenant.name },
    };
  });

  // GET /api/auth/me - 获取当前登录用户信息
  app.get('/me', { preHandler: app.authenticate }, async (request) => {
    const user = await prisma.user.findUnique({
      where: { id: request.user.id },
      include: { tenant: true },
    });
    if (!user) return { error: 'User not found' };
    
    // 部门信息
    const deptList = await prisma.userDepartment.findMany({
      where: { userId: user.id },
      include: { department: { select: { id: true, code: true, name: true } } },
    });
    const departments = deptList.map(ud => ({
      id: ud.department.id,
      code: ud.department.code,
      name: ud.department.name,
      isPrimary: ud.isPrimary,
      isLeader: ud.isLeader,
    }));
    
    return {
      user: { 
        id: user.id, email: user.email, name: user.name, role: user.role,
        departments,
        deptIds: departments.map(d => d.id),
        deptCodes: departments.map(d => d.code),
        deptNames: departments.map(d => d.name),
        isAnyDeptLeader: departments.some(d => d.isLeader),
      },
      tenant: { id: user.tenant.id, name: user.tenant.name, plan: user.tenant.plan },
    };
  });
}
