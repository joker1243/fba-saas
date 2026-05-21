// JWT 认证中间件 - 回查DB验证用户状态
// 校验 Authorization: Bearer <token> + 验证用户 isActive/deletedAt/role
// 5分钟内缓存 user 状态 - 避免每次请求查DB

const userCache = new Map();
// ⭐ 用户状态缓存窗口 - 30 秒 (原 5 分钟太长)
// 禁用/降权/改密的等操作会主动清缓存 (users.js); 此 TTL 是兜底,即使忘了清也最多 30s 后生效
const CACHE_TTL_MS = 30 * 1000;

// 主动清缓存 - 给改密/禁用 等接口调用
export function invalidateUserCache(userId) {
  if (userId == null) {
    userCache.clear();
    return;
  }
  userCache.delete(userId);
}

// 工厂函数 - 创建带 prisma 的 authenticate
export function makeAuthenticate(prisma) {
  return async function authenticate(request, reply) {
    try {
      await request.jwtVerify();
    } catch (err) {
      return reply.code(401).send({ error: 'Unauthorized: ' + err.message });
    }
    
    if (!request.user || !request.user.id) {
      return reply.code(401).send({ error: 'Invalid token payload' });
    }
    
    const userId = request.user.id;
    const tokenIat = request.user.iat || 0;
    
    let cached = userCache.get(userId);
    let dbUser;
    
    if (cached && (Date.now() - cached.cachedAt) < CACHE_TTL_MS) {
      dbUser = cached.user;
    } else {
      try {
        dbUser = await prisma.user.findUnique({
          where: { id: userId },
          select: { 
            id: true, tenantId: true, email: true, role: true, 
            isActive: true, deletedAt: true,
            passwordChangedAt: true,
            // ⭐ 检查租户是否停用 (租户级 kill switch)
            tenant: { select: { isActive: true } },
          },
        });
      } catch (e) {
        request.log.warn({ event: 'auth_db_check_failed', userId, err: e.message });
        return;
      }
      
      if (!dbUser) {
        return reply.code(401).send({ error: 'User not found (deleted)' });
      }
      
      userCache.set(userId, { user: dbUser, cachedAt: Date.now() });
      
      if (userCache.size > 1000) {
        const oldestKey = userCache.keys().next().value;
        userCache.delete(oldestKey);
      }
    }
    
    if (!dbUser.isActive) {
      return reply.code(401).send({ error: 'Account disabled' });
    }
    if (dbUser.deletedAt) {
      return reply.code(401).send({ error: 'Account deleted' });
    }
    // ⭐ 租户停用 → 整个租户拒绝访问 (即使用户本身 active)
    if (dbUser.tenant && dbUser.tenant.isActive === false) {
      // 立即清缓存 - 防止租户重启用户后 30s 才生效
      userCache.delete(userId);
      return reply.code(403).send({ error: 'Tenant disabled - contact admin' });
    }
    
    // 改密后 老token 失效
    if (dbUser.passwordChangedAt) {
      const pwChangedSec = Math.floor(new Date(dbUser.passwordChangedAt).getTime() / 1000);
      if (pwChangedSec > tokenIat) {
        return reply.code(401).send({ error: 'Password changed - please re-login' });
      }
    }
    
    // 用 DB 最新值覆盖 token
    request.user.role = dbUser.role;
    request.user.tenantId = dbUser.tenantId;
    request.user.email = dbUser.email;
  };
}

// 兼容: 仅验签 (无 prisma 退化)
export async function authenticate(request, reply) {
  try {
    await request.jwtVerify();
    if (!request.user || !request.user.id) {
      return reply.code(401).send({ error: 'Invalid token payload' });
    }
  } catch (err) {
    return reply.code(401).send({ error: 'Unauthorized: ' + err.message });
  }
}

export function requireRole(allowedRoles) {
  return async (request, reply) => {
    if (!request.user) {
      return reply.code(401).send({ error: 'Not authenticated' });
    }
    if (!allowedRoles.includes(request.user.role)) {
      return reply.code(403).send({
        error: `Forbidden. Required role: ${allowedRoles.join(' or ')}, got: ${request.user.role}`,
      });
    }
  };
}

export function tenantScope(request) {
  if (!request.user || !request.user.tenantId) {
    throw new Error('No tenant context');
  }
  return request.user.tenantId;
}
