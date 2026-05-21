// G+ ERP API 集成 - 自动管理 accessToken (1天过期, 自动刷新)
// token 逻辑 已抽到 services/gerpClient.js - 这里仅做单页代理
import { tenantScope, requireRole } from '../middlewares/authenticate.js';
import { gerpClient } from '../services/gerpClient.js';
import { encrypt } from '../services/crypto.js';

// G+ API 路径
const JIAJIA_HOST = 'https://open.gerpgo.com';
const JIAJIA_API_BASE = `${JIAJIA_HOST}/api/open`;
// v0.7.8 修复: 之前 /config 保存路由引用了未定义的 JIAJIA_TOKEN_URL 导致 ReferenceError
// 跟 gerpClient.js 的 GERP_BASE/api_token 保持一致
const JIAJIA_TOKEN_URL = `${JIAJIA_API_BASE}/api_token`;

// 检测G+API返回是否是 token 失效错误
function isTokenInvalidError(json) {
  if (!json) return false;
  // 常见错误码
  if (json.code === 401 || json.code === 403) return true;
  // 检查错误消息
  const msgs = (json.messages || [json.message || '']).join(' ').toLowerCase();
  return msgs.includes('token') && (msgs.includes('失效') || msgs.includes('invalid') || msgs.includes('expir') || msgs.includes('授权'));
}

// 委托给 gerpClient (统一逻辑 + safeDecrypt/encrypt)
async function getOrRefreshAccessToken(prisma, tenantId, log, forceRefresh) {
  try {
    return await gerpClient.getAccessToken(prisma, tenantId, log, forceRefresh);
  } catch (e) {
    throw e;
  }
}

export default async function jiajiaRoutes(app) {
  const { prisma } = app;
  app.addHook('preHandler', app.authenticate);

  // GET /api/jiajia/config - 查看当前租户的 G+ 配置 (仅 admin)
  app.get('/config', { preHandler: requireRole(['admin', 'superadmin']) }, async (request) => {
    const tenantId = tenantScope(request);
    const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
    // v0.5.4: 同时统计 sku_base_info 数量, 供前端开关 UI 显示
    let skuBaseInfoCount = 0;
    try {
      skuBaseInfoCount = await prisma.skuBaseInfo.count({ where: { tenantId } });
    } catch (e) { /* 表可能未迁移, 忽略 */ }
    return {
      hasAppId: !!tenant?.jiajiaAppId,
      hasAppKey: !!tenant?.jiajiaAppKey,
      appIdMasked: tenant?.jiajiaAppId ? tenant.jiajiaAppId.slice(0, 8) + '****' + tenant.jiajiaAppId.slice(-4) : '',
      tokenExpireAt: tenant?.jiajiaTokenExpireAt,
      hasValidToken: tenant?.jiajiaTokenExpireAt && new Date(tenant.jiajiaTokenExpireAt) > new Date(),
      // v0.5.4: SKU 白名单过滤
      skuFilterEnabled: !!tenant?.skuFilterEnabled,
      skuBaseInfoCount,
    };
  });

  // v0.5.4: PATCH /api/jiajia/config/sku-filter - 切换 SKU 白名单过滤开关
  app.patch('/config/sku-filter', { preHandler: requireRole(['admin', 'superadmin']) }, async (request, reply) => {
    const tenantId = tenantScope(request);
    const { enabled } = request.body || {};
    if (typeof enabled !== 'boolean') return reply.code(400).send({ error: 'enabled 必须是 boolean' });
    
    if (enabled) {
      // 打开前检查 sku_base_info 是否有数据
      const count = await prisma.skuBaseInfo.count({ where: { tenantId } });
      if (count === 0) {
        return reply.code(400).send({ error: 'sku_base_info 为空,无法启用过滤 — 请先上传 SKU 基础信息' });
      }
    }
    
    await prisma.tenant.update({
      where: { id: tenantId },
      data: { skuFilterEnabled: enabled },
    });
    
    // 审计日志
    await prisma.auditLog.create({
      data: {
        tenantId,
        userId: request.user.id,
        action: enabled ? 'enable_sku_filter' : 'disable_sku_filter',
        metadata: JSON.stringify({ enabled }),
      },
    });
    
    return { success: true, enabled };
  });

  // POST /api/jiajia/config - 保存 appId + appKey (仅 admin)
  app.post('/config', { preHandler: requireRole(['admin', 'superadmin']) }, async (request, reply) => {
    const tenantId = tenantScope(request);
    const { appId, appKey } = request.body || {};
    if (!appId || !appKey) return reply.code(400).send({ error: 'appId 和 appKey 都必须提供' });
    if (typeof appId !== 'string' || typeof appKey !== 'string') return reply.code(400).send({ error: 'appId/appKey 必须是字符串' });
    
    // 立即试一次换token 验证凭证
    try {
      const resp = await fetch(JIAJIA_TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ appId, appKey }),
      });
      const json = await resp.json();
      if (!resp.ok || (json.code !== 200 && json.code !== 0)) {
        return reply.code(400).send({ error: '凭证验证失败: ' + (json.messages || [json.message || 'unknown']).join('; ') });
      }
      const data = json.data || {};
      const newToken = data.accessToken || data.access_token || data.token;
      if (!newToken) return reply.code(400).send({ error: 'G+ 未返回 accessToken' });
      const expiresIn = data.expiresIn || data.expire || 86400;
      const expireAt = new Date(Date.now() + expiresIn * 1000);
      
      await prisma.tenant.update({
        where: { id: tenantId },
        data: { 
          jiajiaAppId: appId,                   // appId 不敏感(像账号) 明文
          jiajiaAppKey: encrypt(appKey),        // ⭐ 加密 appKey
          jiajiaAccessToken: encrypt(newToken), // ⭐ 加密 accessToken
          jiajiaTokenExpireAt: expireAt 
        },
      });
      return { ok: true, expireAt, message: '凭证已保存 (已加密存储), accessToken 自动刷新中' };
    } catch (e) {
      app.log.error(e);
      return reply.code(500).send({ error: '保存失败: ' + e.message });
    }
  });

  // DELETE /api/jiajia/config - 删除凭证(仅 admin)
  app.delete('/config', { preHandler: requireRole(['admin', 'superadmin']) }, async (request) => {
    const tenantId = tenantScope(request);
    await prisma.tenant.update({
      where: { id: tenantId },
      data: { jiajiaAppId: null, jiajiaAppKey: null, jiajiaAccessToken: null, jiajiaTokenExpireAt: null },
    });
    return { ok: true };
  });

  // POST /api/jiajia/inventory - 拉取库存
  // 优先用 自动管理的token; 兜底用 Header里的临时token
  // POST /api/jiajia/inventory - 拉G+商品列表+库存信息 (核心接口)
  // ⚠ 业务设计: operator/supervisor/admin 都能调此接口
  // ⚠ TODO 后续优化: 后端按 user.role + user.id 过滤数据
  //   当前: 返回全租户SKU - 前端按 ownerId 过滤显示
  //   理想: operator 只拿 ownerId=自己的 SKU (数据过滤前移到后端)
  app.post('/inventory', { preHandler: requireRole(['supervisor', 'admin', 'superadmin']) }, async (request, reply) => {
    const tenantId = tenantScope(request);
    let token;
    try {
      token = await getOrRefreshAccessToken(prisma, tenantId, app.log);
    } catch (e) {
      // 没配置 → 看Header
      if (e.message === 'CREDENTIAL_NOT_CONFIGURED') {
        token = request.headers['accesstoken'] || request.headers['x-access-token'];
        if (!token) {
          return reply.code(400).send({ 
            error: '尚未配置G+凭证, 请管理员先设置 appId/appKey, 或在请求头传 accessToken',
            code: 'CREDENTIAL_NOT_CONFIGURED'
          });
        }
      } else {
        return reply.code(500).send({ error: 'token 获取失败: ' + e.message });
      }
    }
    
    try {
      // 用一个内嵌函数让我们能重试
      var doFetch = async (curToken) => {
        const resp = await fetch(`${JIAJIA_API_BASE}/purchase/store/inventory/page`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', accessToken: curToken },
          body: JSON.stringify(request.body || {}),
        });
        return await resp.json();
      };
      
      let json = await doFetch(token);
      
      // 如果是token失效错误, 强制刷新token + 重试一次
      if (isTokenInvalidError(json)) {
        app.log.warn({ tenantId, code: json.code, msgs: json.messages }, '[G+] token失效, 强制换新+重试');
        try {
          token = await getOrRefreshAccessToken(prisma, tenantId, app.log, true); // forceRefresh=true
          json = await doFetch(token);
          if (isTokenInvalidError(json)) {
            app.log.error({ tenantId, json }, '[G+] 重试后仍token错误');
            return reply.code(401).send({ 
              error: 'G+ token持续失效, 请管理员去设置页[更新凭证]重置AppKey', 
              code: 'TOKEN_INVALID_AFTER_RETRY' 
            });
          }
        } catch (refreshErr) {
          app.log.error(refreshErr, '[G+] 强制刷新token失败');
          return reply.code(500).send({ error: '换token失败: ' + refreshErr.message });
        }
      }
      
      // 调试日志: 第1页时打印 完整 sample (找有没有隐藏字段)
      if ((request.body || {}).page === 1 && json.data && json.data.rows && json.data.rows.length > 0) {
        // 打印第1条 完整字段 - 看所有字段名(包括我们没用的)
        const sample = json.data.rows[0];
        app.log.info({
          msg: 'G+API_FULL_SAMPLE_FIELDS',
          total: json.data.total,
          allFieldNames: Object.keys(sample).sort(),  // 所有字段名
        }, '[G+API DEBUG] 第1条所有字段名 - 找有没有调拨/在途明细字段');
        
        // 打印第1条 完整数据(JSON)
        app.log.info({
          msg: 'G+API_FULL_SAMPLE_DATA',
          fullSampleJson: JSON.stringify(sample),
        }, '[G+API DEBUG] 第1条完整原始数据');
        
        // 找几条 有inbound 的 - 看在途相关字段什么样
        const withInbound = json.data.rows.filter(r => 
          (r.inboundQuantity || 0) > 0 
          || (r.inboundReceiving || 0) > 0 
          || (r.inboundWorking || 0) > 0
          || (r.inboundShipped || 0) > 0
        ).slice(0, 3);
        if (withInbound.length > 0) {
          app.log.info({
            msg: 'G+API_INBOUND_SAMPLES',
            samples: withInbound.map(r => ({
              sku: r.sku, warehouseName: r.warehouseName, warehouseCountry: r.warehouseCountry,
              inboundQuantity: r.inboundQuantity, inboundReceiving: r.inboundReceiving,
              inboundShipped: r.inboundShipped, inboundWorking: r.inboundWorking,
              fbaInboundQuantity: r.fbaInboundQuantity,
              // 打印整条 让我们看其他可能有的字段
              fullJson: JSON.stringify(r),
            })),
          }, '[G+API DEBUG] 3条带在途数据的完整字段');
        }
      }
      return json;
    } catch (e) {
      app.log.error(e);
      return reply.code(502).send({ error: '上游API错误: ' + e.message });
    }
  });

  // POST /api/jiajia/transfers - 拉取G+调拨单(transfer)列表 - 解决"国内直发FBA"问题
  // body: { statusList?: ["on_the_way", "approve"], page?: 1, pagesize?: 100 }
  // 默认拉 on_the_way + approve 状态 (即"在途"+"已批准未出库")
  app.post('/transfers', { preHandler: requireRole(['supervisor', 'admin', 'superadmin']) }, async (request, reply) => {
    const tenantId = tenantScope(request);
    
    // 取token (跟inventory走同一逻辑)
    let token = request.headers.accesstoken || request.headers.accessToken;
    if (!token) {
      try {
        token = await getOrRefreshAccessToken(prisma, tenantId, app.log);
      } catch (e) {
        if (e.message === 'CREDENTIAL_NOT_CONFIGURED') {
          return reply.code(400).send({ 
            error: '尚未配置G+凭证, 请管理员先设置 appId/appKey',
            code: 'CREDENTIAL_NOT_CONFIGURED'
          });
        }
        return reply.code(500).send({ error: 'token 获取失败: ' + e.message });
      }
    }
    
    // 默认拉 on_the_way + approve 状态
    const body = request.body || {};
    const reqBody = {
      page: body.page || 1,
      pagesize: body.pagesize || 100,
      statusList: body.statusList || ['on_the_way', 'approve'],
      ...(body.createDateStart && { createDateStart: body.createDateStart }),
      ...(body.createDateEnd && { createDateEnd: body.createDateEnd }),
      ...(body.warehouseIds && { warehouseIds: body.warehouseIds }),
      ...(body.arrivalWarehouseIds && { arrivalWarehouseIds: body.arrivalWarehouseIds }),
    };
    
    try {
      var doFetch = async (curToken) => {
        const resp = await fetch(`${JIAJIA_API_BASE}/fulfillment/inventory/transfer/page`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', accessToken: curToken },
          body: JSON.stringify(reqBody),
        });
        return await resp.json();
      };
      let json = await doFetch(token);
      
      if (isTokenInvalidError(json)) {
        app.log.warn({ tenantId, code: json.code }, '[G+TRANSFER] token失效, 强制刷新+重试');
        try {
          token = await getOrRefreshAccessToken(prisma, tenantId, app.log, true);
          json = await doFetch(token);
          if (isTokenInvalidError(json)) {
            return reply.code(401).send({ 
              error: 'G+ token持续失效, 请管理员去[更新凭证]重置AppKey',
              code: 'TOKEN_INVALID_AFTER_RETRY' 
            });
          }
        } catch (e) {
          return reply.code(500).send({ error: '换token失败: ' + e.message });
        }
      }
      
      // 调试log: 第1页打印1条样本
      if (reqBody.page === 1 && json.data?.rows?.length > 0) {
        const s = json.data.rows[0];
        app.log.info({
          msg: 'G+TRANSFER_SAMPLE',
          total: json.data.total,
          sample: {
            code: s.code, status: s.status, statusName: s.statusName,
            warehouseId: s.warehouseId, warehouseName: s.warehouseName, cnWarehouse: s.cnWarehouse,
            arrivalWarehouseId: s.arrivalWarehouseId, arrivalWarehouseName: s.arrivalWarehouseName,
            fbaArrivalWarehouseFlag: s.fbaArrivalWarehouseFlag,
            totalQuantity: s.totalQuantity, skuSpecies: s.skuSpecies,
            createDate: s.createDate, deliveryDate: s.deliveryDate,
            transportName: s.transportName,
            detailCount: (s.detail || []).length,
            detailSample: (s.detail || [])[0] ? {
              product: s.detail[0].product, quantity: s.detail[0].quantity,
              inboundQuantity: s.detail[0].inboundQuantity, asin: s.detail[0].asin,
              memo: s.detail[0].memo, // ⭐ 合同号
            } : null,
          }
        }, '[G+TRANSFER DEBUG]');
      }
      
      return json;
    } catch (e) {
      app.log.error(e);
      return reply.code(502).send({ error: '调拨单API错误: ' + e.message });
    }
  });

  // POST /api/jiajia/selling - 拉取G+商品信息列表(销售) - 解决"销量字段null"问题
  // 这接口返回 销量数据 (todayPs/sevenPs/thirtyPs等) - 库存接口不返回这些
  // body: { page, pagesize, marketIdList?, fulfillment?, state? }
  app.post('/selling', { preHandler: requireRole(['supervisor', 'admin', 'superadmin']) }, async (request, reply) => {
    const tenantId = tenantScope(request);
    
    let token = request.headers.accesstoken || request.headers.accessToken;
    if (!token) {
      try {
        token = await getOrRefreshAccessToken(prisma, tenantId, app.log);
      } catch (e) {
        if (e.message === 'CREDENTIAL_NOT_CONFIGURED') {
          return reply.code(400).send({ 
            error: '尚未配置G+凭证, 请管理员先设置 appId/appKey',
            code: 'CREDENTIAL_NOT_CONFIGURED'
          });
        }
        return reply.code(500).send({ error: 'token 获取失败: ' + e.message });
      }
    }
    
    const body = request.body || {};
    const reqBody = {
      page: body.page || 1,
      pagesize: body.pagesize || 100,
      // 默认: 在售
      ...(body.state !== undefined ? { state: body.state } : { state: 0 }),
      ...(body.fulfillment && { fulfillment: body.fulfillment }),
      ...(body.marketIdList && { marketIdList: body.marketIdList }),
      ...(body.sku && { sku: body.sku }),
    };
    
    try {
      var doFetch = async (curToken) => {
        const resp = await fetch(`${JIAJIA_API_BASE}/operation/sale/selling/page`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', accessToken: curToken },
          body: JSON.stringify(reqBody),
        });
        return await resp.json();
      };
      let json = await doFetch(token);
      
      if (isTokenInvalidError(json)) {
        app.log.warn({ tenantId, code: json.code }, '[G+SELLING] token失效, 强制刷新+重试');
        try {
          token = await getOrRefreshAccessToken(prisma, tenantId, app.log, true);
          json = await doFetch(token);
          if (isTokenInvalidError(json)) {
            return reply.code(401).send({ 
              error: 'G+ token持续失效',
              code: 'TOKEN_INVALID_AFTER_RETRY' 
            });
          }
        } catch (e) {
          return reply.code(500).send({ error: '换token失败: ' + e.message });
        }
      }
      
      // 第1页 调试log
      if (reqBody.page === 1 && json.data?.rows?.length > 0) {
        const s = json.data.rows[0];
        app.log.info({
          msg: 'G+SELLING_SAMPLE',
          total: json.data.total,
          sample: {
            sellerSku: s.sellerSku, asin: s.asin, product: s.product,
            marketId: s.marketId, marketName: s.marketName,
            fulfillment: s.fulfillment, state: s.state,
            sevenPs: s.sevenPs, fifteenPs: s.fifteenPs, thirtyPs: s.thirtyPs,
            yesterdayPs: s.yesterdayPs, todayPs: s.todayPs,
            fbaQuantity: s.fbaQuantity, fbmQuantity: s.fbmQuantity,
          }
        }, '[G+SELLING DEBUG]');
      }
      
      return json;
    } catch (e) {
      app.log.error(e);
      return reply.code(502).send({ error: 'selling API错误: ' + e.message });
    }
  });

  // POST /api/jiajia/sales-analysis - 拉G+ 销售表现/统计接口
  // 含 fbaTurnover (G+算好的周转), invAgeList (库龄8段), listingState (清货/衰退/新品/长期),
  //    averageDailySales (G+算好的日均), reservedXXX (FBA各种预留), 广告/流量数据
  // ⚠ 限流严: 每5秒1次 - 必须串行
  // body: { beginDate, endDate, showCurrencyType, groupByType, page, pagesize }
  app.post('/sales-analysis', { preHandler: requireRole(['supervisor', 'admin', 'superadmin']) }, async (request, reply) => {
    const tenantId = tenantScope(request);
    
    let token = request.headers.accesstoken || request.headers.accessToken;
    if (!token) {
      try {
        token = await getOrRefreshAccessToken(prisma, tenantId, app.log);
      } catch (e) {
        if (e.message === 'CREDENTIAL_NOT_CONFIGURED') {
          return reply.code(400).send({ 
            error: '尚未配置G+凭证, 请管理员先设置 appId/appKey',
            code: 'CREDENTIAL_NOT_CONFIGURED'
          });
        }
        return reply.code(500).send({ error: 'token 获取失败: ' + e.message });
      }
    }
    
    const body = request.body || {};
    // 默认: 查最近30天 USD 按sku维度
    const today = new Date();
    const beginDef = new Date(today.getTime() - 30 * 86400000);
    const fmt = (d) => d.toISOString().slice(0, 10);
    const reqBody = {
      page: body.page || 1,
      pagesize: body.pagesize || 100,
      showCurrencyType: body.showCurrencyType || 'USD',
      groupByType: body.groupByType || 'sku',
      beginDate: body.beginDate || fmt(beginDef),
      endDate: body.endDate || fmt(today),
    };
    
    try {
      var doFetch = async (curToken) => {
        const resp = await fetch(`${JIAJIA_API_BASE}/operation/sts/salesAnalysis/page`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', accessToken: curToken },
          body: JSON.stringify(reqBody),
        });
        return await resp.json();
      };
      let json = await doFetch(token);
      
      if (isTokenInvalidError(json)) {
        app.log.warn({ tenantId, code: json.code }, '[G+SALES_ANALYSIS] token失效, 强制刷新+重试');
        try {
          token = await getOrRefreshAccessToken(prisma, tenantId, app.log, true);
          json = await doFetch(token);
          if (isTokenInvalidError(json)) {
            return reply.code(401).send({ 
              error: 'G+ token持续失效',
              code: 'TOKEN_INVALID_AFTER_RETRY' 
            });
          }
        } catch (e) {
          return reply.code(500).send({ error: '换token失败: ' + e.message });
        }
      }
      
      // 第1页 调试log
      if (reqBody.page === 1 && json.data?.rows?.length > 0) {
        const s = json.data.rows[0];
        app.log.info({
          msg: 'G+SALES_ANALYSIS_SAMPLE',
          total: json.data.total,
          beginDate: reqBody.beginDate, endDate: reqBody.endDate,
          sample: {
            sku: s.sku, asin: s.asin, msku: s.msku, marketName: s.marketName,
            fbaTurnover: s.fbaTurnover, libraryTurnover: s.libraryTurnover, 
            shippedTurnover: s.shippedTurnover, turnover: s.turnover,
            fbaQuantity: s.fbaQuantity, fbmQuantity: s.fbmQuantity, mfnQuantity: s.mfnQuantity,
            inboundQuantity: s.inboundQuantity, shippedQuantity: s.shippedQuantity,
            receivingQuantity: s.receivingQuantity, reservedTransfers: s.reservedTransfers,
            reservedProcessing: s.reservedProcessing, reservedCustomerOrders: s.reservedCustomerOrders,
            averageDailySales: s.averageDailySales, listingState: s.listingState,
            invAgeList: s.invAgeList,
            productManagerName: s.productManagerName,
          }
        }, '[G+SALES_ANALYSIS DEBUG]');
      }
      
      return json;
    } catch (e) {
      app.log.error(e);
      return reply.code(502).send({ error: 'salesAnalysis API错误: ' + e.message });
    }
  });

  // POST /api/jiajia/fba-inventory - 拉G+ FBA库存列表V2
  // /purchase/store/fbaInventory/page/V2
  // 含: FBA库存细分 + 销量(7/15/30天) + 周转 + 库龄8段 + listingState + 健康度
  // ⚠ 限流 每秒2次
  // body: { page, pagesize, state?, hideZeroQuantity?, ... }
  app.post('/fba-inventory', { preHandler: requireRole(['supervisor', 'admin', 'superadmin']) }, async (request, reply) => {
    const tenantId = tenantScope(request);
    
    let token = request.headers.accesstoken || request.headers.accessToken;
    if (!token) {
      try {
        token = await getOrRefreshAccessToken(prisma, tenantId, app.log);
      } catch (e) {
        if (e.message === 'CREDENTIAL_NOT_CONFIGURED') {
          return reply.code(400).send({ 
            error: '尚未配置G+凭证, 请管理员先设置 appId/appKey',
            code: 'CREDENTIAL_NOT_CONFIGURED'
          });
        }
        return reply.code(500).send({ error: 'token 获取失败: ' + e.message });
      }
    }
    
    const body = request.body || {};
    const reqBody = {
      page: body.page || 1,
      pagesize: body.pagesize || 100,
      // 默认 state=1 (在售) - 注释: 但用户截图返回 state:1 是各种状态都有, 不传效果一样
      // ...(body.state !== undefined ? { state: body.state } : {}),
      ...(body.hideZeroQuantity !== undefined ? { hideZeroQuantity: body.hideZeroQuantity } : {}),
      ...(body.mskuList && { mskuList: body.mskuList }),
      ...(body.asinList && { asinList: body.asinList }),
    };
    
    try {
      var doFetch = async (curToken) => {
        const resp = await fetch(`${JIAJIA_API_BASE}/purchase/store/fbaInventory/page/V2`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', accessToken: curToken },
          body: JSON.stringify(reqBody),
        });
        return await resp.json();
      };
      let json = await doFetch(token);
      
      if (isTokenInvalidError(json)) {
        app.log.warn({ tenantId, code: json.code }, '[G+FBA_INV] token失效, 强制刷新+重试');
        try {
          token = await getOrRefreshAccessToken(prisma, tenantId, app.log, true);
          json = await doFetch(token);
          if (isTokenInvalidError(json)) {
            return reply.code(401).send({ 
              error: 'G+ token持续失效',
              code: 'TOKEN_INVALID_AFTER_RETRY' 
            });
          }
        } catch (e) {
          return reply.code(500).send({ error: '换token失败: ' + e.message });
        }
      }
      
      if (reqBody.page === 1 && json.data?.rows?.length > 0) {
        const s = json.data.rows[0];
        app.log.info({
          msg: 'G+FBA_INV_SAMPLE',
          total: json.data.total,
          sample: {
            sku: s.sku, msku: s.msku, asin: s.asin, fnsku: s.fnsku,
            warehouseName: s.warehouseName, warehouseCountry: s.warehouseCountry,
            // FBA库存细分
            availableQty: s.availableQty, onHandQty: s.onHandQty, totalQuantity: s.totalQuantity,
            afnFulfillableQuantity: s.afnFulfillableQuantity,
            afnFulfillableQuantityLocal: s.afnFulfillableQuantityLocal,
            afnFulfillableQuantityRemote: s.afnFulfillableQuantityRemote,
            inboundTotal: s.inboundTotal, workingQuantity: s.workingQuantity,
            // 销量(关键)
            unitsOrdered7Days: s.unitsOrdered7Days, unitsOrdered15Days: s.unitsOrdered15Days,
            unitsOrdered30Days: s.unitsOrdered30Days, unitsOrdered60Days: s.unitsOrdered60Days,
            avgUnitsOrdered7Days: s.avgUnitsOrdered7Days, avgUnitsOrdered15Days: s.avgUnitsOrdered15Days,
            avgUnitsOrdered30Days: s.avgUnitsOrdered30Days,
            // 周转
            inventoryTurnoverDays: s.inventoryTurnoverDays,
            availableTurnoverDays: s.availableTurnoverDays,
            shipmentTotalTurnoverDays: s.shipmentTotalTurnoverDays,
            historicalDaysOfSupply: s.historicalDaysOfSupply,
            // 库龄
            invAge0To30Days: s.invAge0To30Days, invAge31To60Days: s.invAge31To60Days,
            // 状态
            listingStateList: s.listingStateList, listingLevelList: s.listingLevelList,
            fbaInventoryLevelHealthStatus: s.fbaInventoryLevelHealthStatus,
            fbaMinimumInventoryLevel: s.fbaMinimumInventoryLevel,
            productManagerAccount: s.productManagerAccount,
          }
        }, '[G+FBA_INV DEBUG]');
      }
      
      return json;
    } catch (e) {
      app.log.error(e);
      return reply.code(502).send({ error: 'fbaInventory API错误: ' + e.message });
    }
  });

  // POST /api/jiajia/shipment - 拉G+ 发货单列表
  // /fulfillment/ship/delivery/page - 限流2/秒
  // 含 expectArrivalDate (真实到货日) + relevanceCodeList (关联调拨单/交货单)
  // 用于把"估算到货日 +7/+30天" 替换为真实到货日
  app.post('/shipment', { preHandler: requireRole(['supervisor', 'admin', 'superadmin']) }, async (request, reply) => {
    const tenantId = tenantScope(request);
    
    let token = request.headers.accesstoken || request.headers.accessToken;
    if (!token) {
      try {
        token = await getOrRefreshAccessToken(prisma, tenantId, app.log);
      } catch (e) {
        if (e.message === 'CREDENTIAL_NOT_CONFIGURED') {
          return reply.code(400).send({ 
            error: '尚未配置G+凭证, 请管理员先设置 appId/appKey',
            code: 'CREDENTIAL_NOT_CONFIGURED'
          });
        }
        return reply.code(500).send({ error: 'token 获取失败: ' + e.message });
      }
    }
    
    const body = request.body || {};
    const reqBody = {
      page: body.page || 1,
      pagesize: body.pagesize || 100,
      // 默认: 拉"在路上"的 - shipped(已出运) + receiving(入库中) + in_delivery(提货中)
      statusList: body.statusList || ['shipped', 'receiving', 'in_delivery'],
      ...(body.country && { country: body.country }),
      ...(body.createdTimeBegin && { createdTimeBegin: body.createdTimeBegin }),
      ...(body.createdTimeEnd && { createdTimeEnd: body.createdTimeEnd }),
      ...(body.warehouseIdList && { warehouseIdList: body.warehouseIdList }),
    };
    
    try {
      var doFetch = async (curToken) => {
        const resp = await fetch(`${JIAJIA_API_BASE}/fulfillment/ship/delivery/page`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', accessToken: curToken },
          body: JSON.stringify(reqBody),
        });
        return await resp.json();
      };
      let json = await doFetch(token);
      
      if (isTokenInvalidError(json)) {
        app.log.warn({ tenantId }, '[G+SHIPMENT] token失效, 强制刷新+重试');
        try {
          token = await getOrRefreshAccessToken(prisma, tenantId, app.log, true);
          json = await doFetch(token);
          if (isTokenInvalidError(json)) {
            return reply.code(401).send({ 
              error: 'G+ token持续失效',
              code: 'TOKEN_INVALID_AFTER_RETRY' 
            });
          }
        } catch (e) {
          return reply.code(500).send({ error: '换token失败: ' + e.message });
        }
      }
      
      if (reqBody.page === 1 && json.data?.rows?.length > 0) {
        const s = json.data.rows[0];
        app.log.info({
          msg: 'G+SHIPMENT_SAMPLE',
          total: json.data.total,
          sample: {
            code: s.code, status: s.status, statusName: s.statusName,
            warehouseType: s.warehouseType, country: s.country,
            arrivalWarehouseId: s.arrivalWarehouseId,
            warehouseNames: s.warehouseNames, fromWarehouseNames: s.fromWarehouseNames,
            // 关键日期
            expectShipmentDate: s.expectShipmentDate,
            shipmentDate: s.shipmentDate,
            confirmShipmentDate: s.confirmShipmentDate,
            expectArrivalDate: s.expectArrivalDate,    // ⭐ 真实预计到货日
            receiptDate: s.receiptDate,
            receivingAt: s.receivingAt,
            transport: s.transport, transportName: s.transportName,
            quantity: s.quantity,
            shippedQuantity: s.shippedQuantity,
            receiptQuantity: s.receiptQuantity,
            // 关联(关键!)
            relevanceCodeList: s.relevanceCodeList,
          }
        }, '[G+SHIPMENT DEBUG]');
      }
      
      // ⭐ 同步G+状态 → fba_shipments 表
      // G+ status (processing/in_delivery/shipped/receiving/finished/cancelled) → 我们的状态
      const statusMap = {
        'processing': 'pending_pallet',  // 处理中 → 待补录
        'draft': 'pending_pallet',
        'in_delivery': 'in_transit',     // 配送中 → 在途
        'shipped': 'in_transit',         // 已发货 → 在途
        'receiving': 'in_transit',       // 接收中 → 在途
        'finished': 'delivered',         // 已完成 → 已签收
        'cancelled': 'cancelled',
      };
      try {
        const shipments = json?.data?.list || [];
        let syncedCount = 0;
        for (const s of shipments) {
          if (!s.code) continue;
          const newStatus = statusMap[s.status] || null;
          if (!newStatus) continue;
          // 找匹配 (gerpCode)
          const matched = await prisma.fbaShipment.findFirst({
            where: { tenantId, gerpCode: s.code },
          });
          if (matched && matched.status !== newStatus) {
            // 不要让已签收(终态) 倒退
            if (matched.status !== 'delivered') {
              await prisma.fbaShipment.update({
                where: { id: matched.id },
                data: {
                  status: newStatus,
                  shipDate: s.shipmentDate ? new Date(s.shipmentDate) : matched.shipDate,
                  arrivalDate: s.receiptDate ? new Date(s.receiptDate) : matched.arrivalDate,
                },
              });
              syncedCount++;
            }
          }
        }
        if (syncedCount > 0) {
          app.log.info({ event: 'fba_shipment_status_sync', syncedCount }, '[G+SHIPMENT] 同步状态');
        }
      } catch (e) {
        app.log.warn('fba_shipment 状态同步失败 (不影响主流程): ' + e.message);
      }
      
      return json;
    } catch (e) {
      app.log.error(e);
      return reply.code(502).send({ error: 'shipment API错误: ' + e.message });
    }
  });

  // POST /api/jiajia/sync-to-db - 把G+同步的SKU列表批量upsert到skus表
  // body: { skus: [{ skuCode, asin?, msku?, fnsku?, model?, brand?, category?, boxQty?, marketplace?, ownerName? }, ...] }
  // ownerName: G+里的负责人姓名 (productManagerAccountName), 用于自动绑定到本租户用户
  // 返回 { ok, upserted, ownerBoundCount, ownerNotFound: [...] }
  app.post('/sync-to-db', { preHandler: requireRole(['supervisor', 'admin', 'superadmin']) }, async (request, reply) => {
    const tenantId = tenantScope(request);
    const { skus = [] } = request.body || {};
    if (!Array.isArray(skus) || skus.length === 0) {
      return reply.code(400).send({ error: 'skus 必须是非空数组' });
    }
    if (skus.length > 10000) {
      return reply.code(400).send({ error: 'skus 数量超出限制 (10000)' });
    }
    
    // 预加载本租户所有用户, 建 name->id 映射 (优先 jiajiaAccountName, 其次 name)
    const tenantUsers = await prisma.user.findMany({
      where: { tenantId, deletedAt: null },
      select: { id: true, name: true, jiajiaAccountName: true },
    });
    const nameToUserId = {};
    // 优先级: jiajiaAccountName > name (字符串完全匹配, 不区分大小写, trim)
    for (const u of tenantUsers) {
      const trimName = (u.name || '').trim();
      if (trimName) nameToUserId[trimName.toLowerCase()] = u.id;
    }
    // jiajiaAccountName 优先级更高(覆盖 name)
    for (const u of tenantUsers) {
      const j = (u.jiajiaAccountName || '').trim();
      if (j) nameToUserId[j.toLowerCase()] = u.id;
    }
    
    let upserted = 0;
    let ownerBoundCount = 0;
    const ownerNotFoundSet = new Set(); // 收集找不到的 ownerName, 用于提示
    const errors = [];
    const BATCH_SIZE = 100;
    
    for (let i = 0; i < skus.length; i += BATCH_SIZE) {
      const batch = skus.slice(i, i + BATCH_SIZE);
      await Promise.all(batch.map(async (s) => {
        const skuCode = String(s.skuCode || '').trim();
        if (!skuCode) {
          errors.push({ skuCode: '(空)', error: 'skuCode 必须提供' });
          return;
        }
        // 自动绑定 owner
        const ownerName = (s.ownerName || '').trim();
        let resolvedOwnerId = null;
        if (ownerName) {
          const matched = nameToUserId[ownerName.toLowerCase()];
          if (matched) {
            resolvedOwnerId = matched;
            ownerBoundCount++;
          } else {
            ownerNotFoundSet.add(ownerName);
          }
        }
        
        try {
          // 注意: 即使 resolvedOwnerId 是null, 也要写入(覆盖之前可能错误的绑定)
          // 但 update 时仅在 ownerName 提供时才动 ownerId, 避免清空管理员手动设的
          const updateData = {
            ...(s.asin ? { asin: String(s.asin).slice(0, 20) } : {}),
            ...(s.msku ? { msku: String(s.msku).slice(0, 120) } : {}),
            ...(s.fnsku ? { fnsku: String(s.fnsku).slice(0, 20) } : {}),
            ...(s.model ? { model: String(s.model).slice(0, 120) } : {}),
            ...(s.brand ? { brand: String(s.brand).slice(0, 80) } : {}),
            ...(s.category ? { category: String(s.category).slice(0, 80) } : {}),
            ...(s.boxQty && Number(s.boxQty) > 0 ? { boxQty: Number(s.boxQty) } : {}),
            isActive: true,
          };
          // 只有提供了ownerName 且 找到匹配 的情况下才更新 ownerId
          // 防止: G+里没设负责人, 我们错误地把已有 ownerId 清掉
          if (resolvedOwnerId !== null) updateData.ownerId = resolvedOwnerId;
          
          await prisma.sku.upsert({
            where: { tenantId_skuCode: { tenantId, skuCode } },
            update: updateData,
            create: {
              tenantId,
              skuCode,
              asin: s.asin ? String(s.asin).slice(0, 20) : null,
              msku: s.msku ? String(s.msku).slice(0, 120) : null,
              fnsku: s.fnsku ? String(s.fnsku).slice(0, 20) : null,
              model: s.model ? String(s.model).slice(0, 120) : null,
              brand: s.brand ? String(s.brand).slice(0, 80) : null,
              category: s.category ? String(s.category).slice(0, 80) : null,
              marketplace: s.marketplace || 'US',
              boxQty: s.boxQty && Number(s.boxQty) > 0 ? Number(s.boxQty) : 1,
              ownerId: resolvedOwnerId,
              // 注意: 新建SKU 默认 deptId=null - 等管理员到部门管理 手工分配
              isActive: true,
            },
          });
          upserted++;
        } catch (e) {
          errors.push({ skuCode, error: e.message });
        }
      }));
    }
    
    const ownerNotFound = Array.from(ownerNotFoundSet).slice(0, 50);
    app.log.info(
      { tenantId, upserted, ownerBoundCount, unboundOwners: ownerNotFound.length, errorCount: errors.length },
      '[G+] SKU sync-to-db 完成'
    );
    return {
      ok: true,
      upserted,
      ownerBoundCount,
      ownerNotFound,
      ownerNotFoundCount: ownerNotFoundSet.size,
      errors: errors.slice(0, 50),
      totalErrors: errors.length,
    };
  });

  // GET /api/jiajia/warehouse-classification - 返回 warehouseName → type 映射 (供前端同步G+时用)
  // 任何认证用户都可以调
  app.get('/warehouse-classification', async (request) => {
    const tenantId = tenantScope(request);
    const warehouses = await prisma.warehouse.findMany({
      where: { tenantId, isActive: true },
      select: { name: true, type: true, country: true, shopName: true },
    });
    // 返回 { name → {type, country, shopName} }
    const map = {};
    for (const w of warehouses) {
      map[w.name] = { type: w.type, country: w.country, shopName: w.shopName };
    }
    return { classification: map, count: warehouses.length };
  });
}
