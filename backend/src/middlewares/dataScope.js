// 数据权限 helper - 集中处理 部门 数据隔离 + 字段权限
// 所有 业务路由 用这个 计算用户能看的数据范围

/**
 * 获取用户所属部门 id 列表 (含 isLeader 标识)
 * @returns {Promise<Array<{departmentId, isPrimary, isLeader}>>}
 */
export async function getUserDeptList(prisma, userId) {
  return await prisma.userDepartment.findMany({
    where: { userId },
    select: { departmentId: true, isPrimary: true, isLeader: true },
  });
}

/**
 * 获取用户所属部门 id 数组 (简化版)
 */
export async function getUserDeptIds(prisma, userId) {
  const list = await getUserDeptList(prisma, userId);
  return list.map(x => x.departmentId);
}

/**
 * 获取用户作为"负责人"的部门 id 数组 (G+ 部门负责人 概念)
 */
export async function getUserLeaderDeptIds(prisma, userId) {
  const list = await getUserDeptList(prisma, userId);
  return list.filter(x => x.isLeader).map(x => x.departmentId);
}

/**
 * 检查用户是否为指定部门的负责人
 */
export async function isUserDeptLeader(prisma, userId, deptId) {
  if (deptId == null) return false;
  const ud = await prisma.userDepartment.findFirst({
    where: { userId, departmentId: deptId, isLeader: true },
    select: { id: true },
  });
  return !!ud;
}

/**
 * 检查用户是否有访问指定部门的权限
 */
export async function userHasDept(prisma, userId, deptId) {
  if (deptId == null) return true;
  const exists = await prisma.userDepartment.findFirst({
    where: { userId, departmentId: deptId },
    select: { id: true },
  });
  return !!exists;
}

/**
 * 构建 SKU 列表的 部门过滤条件 (Prisma where)
 * 用法: const where = { tenantId, ...(await buildSkuDeptWhere(prisma, user)) };
 * 
 * - admin/superadmin: 全部 (返回 {})
 * - 其他: 仅本部门的 SKU (含 deptId=null 的 - 未分类视为公共)
 */
export async function buildSkuDeptWhere(prisma, user) {
  if (user.role === 'admin' || user.role === 'superadmin') {
    return {}; // 看全部
  }
  const deptIds = await getUserDeptIds(prisma, user.id);
  if (deptIds.length === 0) {
    return { id: -1 }; // 没部门 - 看不到任何数据 (除了未分类)
  }
  return {
    OR: [
      { deptId: { in: deptIds } },
      { deptId: null }, // 未分类 SKU 全员可见 (admin 应该处理掉)
    ],
  };
}

/**
 * 同上 - 给货件用 (按 deptId 过滤)
 */
export async function buildShipmentDeptWhere(prisma, user) {
  if (user.role === 'admin' || user.role === 'superadmin') {
    return {};
  }
  const deptIds = await getUserDeptIds(prisma, user.id);
  if (deptIds.length === 0) {
    return { id: -1 };
  }
  return {
    OR: [
      { deptId: { in: deptIds } },
      { deptId: null },
    ],
  };
}

/**
 * 同上 - 给仓库用
 */
export async function buildWarehouseDeptWhere(prisma, user) {
  if (user.role === 'admin' || user.role === 'superadmin') {
    return {};
  }
  const deptIds = await getUserDeptIds(prisma, user.id);
  if (deptIds.length === 0) {
    return { id: -1 };
  }
  return {
    OR: [
      { deptId: { in: deptIds } },
      { deptId: null }, // 共享仓 (无部门归属)
    ],
  };
}

/**
 * 校验: 创建/更新资源时 用户能否操作指定 deptId
 * 用法: assertUserCanDept(prisma, user, requestedDeptId)
 * @throws Error 没权限
 */
export async function assertUserCanDept(prisma, user, deptId) {
  if (user.role === 'admin' || user.role === 'superadmin') return;
  if (deptId == null) return; // 无归属 - 允许 (admin 应在创建时分配部门)
  const ok = await userHasDept(prisma, user.id, deptId);
  if (!ok) {
    const e = new Error('没有该部门权限');
    e.statusCode = 403;
    throw e;
  }
}

/**
 * 校验 SKU 操作权限 (主要用于 SKU 修改)
 * - admin: 全部
 * - 其他: 必须 SKU.deptId 在用户部门内
 */
export async function assertUserCanSku(prisma, user, sku) {
  if (user.role === 'admin' || user.role === 'superadmin') return;
  if (!sku) {
    const e = new Error('SKU 不存在');
    e.statusCode = 404;
    throw e;
  }
  // SKU 的 deptId 必须在用户部门内 (除非 deptId=null)
  await assertUserCanDept(prisma, user, sku.deptId);
}

// =================== 字段权限 ===================
// G+ 借鉴: cost/利润 字段单独控制 - 跨菜单生效
// 我们简化版: 按角色 + 是否部门负责人 决定字段可见性

/**
 * 获取用户对 SKU 表 的可见字段集合
 * - admin/superadmin: 全部
 * - 部门负责人 (任何部门): cost 可见 (类似 supervisor)
 * - supervisor: cost 可见
 * - operator (普通): cost 不可见
 * 
 * @returns {Set<string>} 可见字段名集合 (null = 全部)
 */
export async function getUserSkuFieldVisibility(prisma, user) {
  if (user.role === 'admin' || user.role === 'superadmin') {
    return null; // 全部
  }
  if (user.role === 'supervisor') {
    return null; // 全部 (主管能看cost)
  }
  
  // operator: 看自己是不是任意部门的负责人
  const isAnyDeptLeader = (await getUserLeaderDeptIds(prisma, user.id)).length > 0;
  
  if (isAnyDeptLeader) {
    return null; // 部门负责人 等同 supervisor
  }
  
  // 普通 operator - 隐藏敏感字段
  return new Set([
    'id', 'tenantId', 'skuCode', 'asin', 'msku', 'fnsku', 'model',
    'prodClass', 'brand', 'category', 'marketplace', 'boxQty', 'pack',
    'factory', 'ownerId', 'deptId', 'isActive',
    'createdAt', 'updatedAt',
    // 关联字段
    'owner', 'department',
    // 注意: 'cost' 不在列表 - operator 看不到
  ]);
}

/**
 * 把 SKU 对象 按字段权限 过滤敏感字段
 * @param {Object|Array} skuOrList SKU对象或数组
 * @param {Set<string>|null} visibleFields 可见字段集合 (null=全部)
 */
export function filterSkuFields(skuOrList, visibleFields) {
  if (visibleFields == null) return skuOrList; // 不限制
  if (Array.isArray(skuOrList)) {
    return skuOrList.map(s => filterOne(s, visibleFields));
  }
  return filterOne(skuOrList, visibleFields);
}

function filterOne(obj, visibleFields) {
  if (!obj || typeof obj !== 'object') return obj;
  const out = {};
  for (const k in obj) {
    if (visibleFields.has(k)) out[k] = obj[k];
  }
  return out;
}

/**
 * 批量过滤 SKU 列表 (用于 GET /api/skus)
 */
export async function applySkuFieldFilter(prisma, user, skuList) {
  const visible = await getUserSkuFieldVisibility(prisma, user);
  return filterSkuFields(skuList, visible);
}
