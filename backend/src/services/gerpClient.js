// G+ API 客户端服务 - 统一 cron + 手动同步
// 之前 cron.js 和 routes/jiajia.js 各有一套 - 现在共用
//
// 用法:
//   import { gerpClient } from './gerpClient.js';
//   const inventory = await gerpClient.fetchInventory(tenantId, prisma, log);
//   const selling = await gerpClient.fetchSelling(tenantId, prisma, log);
//   ...
import axios from 'axios';
import { encrypt, safeDecrypt } from './crypto.js';

const GERP_BASE = process.env.GERP_API_BASE || 'https://open.gerpgo.com/api/open';

// =========== 工具 ===========

async function withRetry(fn, opts = {}) {
  const { retries = 3, delayMs = 2000, label = 'request' } = opts;
  let lastErr;
  for (let i = 0; i < retries; i++) {
    try {
      return await fn();
    } catch (e) {
      lastErr = e;
      const status = e?.response?.status;
      // G+ 业务错误码 (HTTP 200/400 但 body.code 是 G+ 的错误码)
      const gerpCode = e?.response?.data?.code;
      // ⭐ v0.5.6.1: G+ 临时性错误码也重试
      //   50096: API调用超时 (G+ 后端超时, 重试通常成功)
      //   50098: 限流 (等几秒重试)
      //   其他 50xxx 系列 G+ 内部错误
      const gerpRetryableCodes = [50096, 50098, 50099];
      const isGerpRetryable = gerpCode && gerpRetryableCodes.includes(gerpCode);
      // 4xx/5xx 默认不重试 (除非是 429 限流 或 G+ 业务可重试码)
      if (status >= 400 && status < 500 && status !== 429 && !isGerpRetryable) {
        break;
      }
      if (i < retries - 1) {
        // G+ 超时类错误用更长退避 (3s, 6s, 9s)
        const wait = isGerpRetryable ? (3000 * (i + 1)) : (delayMs * (i + 1));
        await new Promise(r => setTimeout(r, wait));
      }
    }
  }
  // 错误信息附加 G+ 响应 body, 便于诊断
  const respData = lastErr?.response?.data;
  const respStatus = lastErr?.response?.status;
  let bodyHint = '';
  if (respData) {
    try { bodyHint = ' | resp=' + JSON.stringify(respData).slice(0, 300); }
    catch (_) { bodyHint = ' | resp=<unserializable>'; }
  }
  const err = new Error(`${label} ${respStatus ? `HTTP ${respStatus}` : `重试${retries}次均失败`}: ${lastErr.message}${bodyHint}`);
  err.originalError = lastErr;
  throw err;
}

/**
 * 获取/刷新 accessToken
 * 自动从 DB 拿凭证(safeDecrypt) + 过期前10分钟自动刷新
 * 刷新时把新token加密回写
 */
export async function getAccessToken(prisma, tenantId, log, forceRefresh = false) {
  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: { jiajiaAppId: true, jiajiaAppKey: true, jiajiaAccessToken: true, jiajiaTokenExpireAt: true },
  });
  if (!tenant?.jiajiaAppId || !tenant?.jiajiaAppKey) {
    throw new Error('CREDENTIAL_NOT_CONFIGURED');
  }
  
  const appKey = safeDecrypt(tenant.jiajiaAppKey);
  const currentToken = safeDecrypt(tenant.jiajiaAccessToken);
  
  const now = Date.now();
  const expireMs = tenant.jiajiaTokenExpireAt ? new Date(tenant.jiajiaTokenExpireAt).getTime() : 0;
  
  // 过期前10分钟换 token
  if (!forceRefresh && currentToken && now < expireMs - 10 * 60 * 1000) {
    return currentToken;
  }
  
  log && log.info && log.info({ tenantId }, '[GerpClient] 刷新 accessToken');
  const resp = await withRetry(
    () => axios.post(`${GERP_BASE}/api_token`, {
      appId: tenant.jiajiaAppId,
      appKey: appKey,
    }, { timeout: 30000 }),
    { retries: 3, label: 'getAccessToken' }
  );
  
  if (resp.data?.code !== 200 && resp.data?.code !== 0) {
    const msg = (resp.data?.messages || [resp.data?.message || 'unknown']).join('; ');
    throw new Error(`G+ /api_token 失败: ${msg}`);
  }
  
  const data = resp.data.data || {};
  const newToken = data.accessToken || data.access_token || data.token;
  if (!newToken) throw new Error('G+ /api_token 未返回 accessToken');
  
  const expiresIn = data.expiresIn || data.expire || 86400;
  const expireAt = new Date(now + expiresIn * 1000);
  
  await prisma.tenant.update({
    where: { id: tenantId },
    data: {
      jiajiaAccessToken: encrypt(newToken),
      jiajiaTokenExpireAt: expireAt,
    },
  });
  
  return newToken;
}

/**
 * 检测 token 失效错误
 */
function isTokenExpiredError(json) {
  if (!json) return false;
  const msgs = (json.messages || [json.message || '']).join(' ').toLowerCase();
  return msgs.includes('token') && (msgs.includes('失效') || msgs.includes('invalid') || msgs.includes('expir') || msgs.includes('授权'));
}

/**
 * 通用分页拉取 - 跟前端手动同步同样的字段名 (page/pagesize 小写)
 * 自动处理 token 失效 (一次重试 强制刷新token)
 */
async function fetchAllPages(prisma, tenantId, log, url, baseBody, opts = {}) {
  const { maxPages = 2000, pageSize = 500, label = url, delayMs = 200, maxConsecutiveFailures = 3 } = opts;
  const allRows = [];
  let page = 1;
  let accessToken = await getAccessToken(prisma, tenantId, log);
  let tokenRefreshed = false;
  // ⭐ v0.5.6.1: 单页失败容错
  // - 单页 withRetry 内重试 3 次 (已含 G+ 50096 重试)
  // - 仍失败 → 跳过该页继续 (不让 1 页拖垮整个同步)
  // - 连续 maxConsecutiveFailures 页失败 → 才整体放弃
  let consecutiveFailures = 0;
  const failedPages = [];
  
  while (true) {
    const reqBody = { page, pagesize: pageSize, ...baseBody };
    
    let resp;
    try {
      resp = await withRetry(
        () => axios.post(url, reqBody, {
          headers: { accessToken, 'Content-Type': 'application/json' },
          timeout: 60000,
        }),
        { retries: 3, label: `${label} p${page}` }
      );
      consecutiveFailures = 0; // 成功 → 重置计数
    } catch (e) {
      consecutiveFailures++;
      failedPages.push(page);
      log && log.warn && log.warn(
        { label, page, consecutiveFailures, err: e.message?.slice(0, 200) },
        `[GerpClient] ⚠ 第 ${page} 页失败 (连续 ${consecutiveFailures} 页), 跳过继续`
      );
      if (consecutiveFailures >= maxConsecutiveFailures) {
        log && log.error && log.error(
          { label, page, failedPages: failedPages.slice(-10) },
          `[GerpClient] ❌ 连续 ${maxConsecutiveFailures} 页失败 - 提前结束,已拉 ${allRows.length} 行`
        );
        break;
      }
      page++;
      await new Promise(r => setTimeout(r, delayMs));
      continue;
    }
    
    // token 失效 - 强制刷新一次重试
    if (isTokenExpiredError(resp.data) && !tokenRefreshed) {
      log && log.warn && log.warn({ tenantId, label }, '[GerpClient] token 失效 - 强制刷新');
      accessToken = await getAccessToken(prisma, tenantId, log, true);
      tokenRefreshed = true;
      continue;
    }
    
    if (resp.data?.code !== 200 && resp.data?.code !== 0) {
      throw new Error(`${label} 接口错误 page=${page}: ${JSON.stringify(resp.data).slice(0, 200)}`);
    }
    
    const list = resp.data.data?.list || resp.data.data?.rows || [];
    const total = resp.data.data?.total || 0;
    allRows.push(...list);
    
    if (list.length < pageSize || allRows.length >= total) break;
    page++;
    if (page > maxPages) {
      log && log.warn && log.warn({ label, page }, `[GerpClient] 超出${maxPages}页 提前停止`);
      break;
    }
    
    // 防限流 (默认 200ms,salesAnalysis 用 5000ms)
    await new Promise(r => setTimeout(r, delayMs));
  }
  
  if (failedPages.length > 0) {
    log && log.warn && log.warn(
      { label, totalRows: allRows.length, failedPagesCount: failedPages.length, failedPages: failedPages.slice(0, 20) },
      `[GerpClient] ⚠ ${label} 完成但有 ${failedPages.length} 页失败 (已含 G+ 重试) - 数据可能不完整`
    );
  }
  
  return allRows;
}

// =========== 公开 API ===========

/**
 * 拉 库存 - 全部正常+在售产品
 */
export async function fetchInventory(prisma, tenantId, log, extraBody = {}) {
  return await fetchAllPages(prisma, tenantId, log,
    `${GERP_BASE}/purchase/store/inventory/page`,
    { productState: 0, state: 1, productTypeList: [0], ...extraBody },
    { label: 'inventory' }
  );
}

/**
 * 拉 商品 - 含 ASIN/FNSKU/MSKU + 销量
 */
export async function fetchSelling(prisma, tenantId, log, extraBody = {}) {
  return await fetchAllPages(prisma, tenantId, log,
    `${GERP_BASE}/operation/sale/selling/page`,
    { state: 0, ...extraBody },
    { label: 'selling' }
  );
}

/**
 * 拉 调拨单
 * v0.8.0 stageE-hotfix9: 不传 statusList - G+ API 不识别某些英文枚举值导致只返回 42 条,
 *   不传 statusList 让 G+ 返回所有状态调拨单 (含已完成的, 业务方发货指令需要历史合同号)
 */
export async function fetchTransfers(prisma, tenantId, log, extraBody = {}) {
  return await fetchAllPages(prisma, tenantId, log,
    `${GERP_BASE}/fulfillment/inventory/transfer/page`,
    { ...extraBody },  // 完全不传 statusList
    { label: 'transfers' }
  );
}

/**
 * 拉 FBA库存 V2 (更准确销量)
 */
export async function fetchFbaInventoryV2(prisma, tenantId, log, extraBody = {}) {
  return await fetchAllPages(prisma, tenantId, log,
    `${GERP_BASE}/purchase/store/fbaInventory/page/V2`,
    { ...extraBody },
    { label: 'fbaInventoryV2' }
  );
}

/**
 * 拉 销售表现 salesAnalysis (按时间范围)
 * - 接口限流: 5秒/次 (比 V2 严格)
 * - beginDate / endDate: 'YYYY-MM-DD' 字符串
 * - 必填字段: showCurrencyType / isShowTotal / groupByType
 * - groupByType: 'asin' = 按 ASIN 分组返回 (每行含 sku/asin/marketName)
 * - pagesize: G+ 支持 10~1000, 用 1000 最大化吞吐 (4000条只需 4-5 次调用)
 */
export async function fetchSalesAnalysis(prisma, tenantId, log, beginDate, endDate, extraBody = {}) {
  if (!beginDate || !endDate) {
    throw new Error('fetchSalesAnalysis 必须传 beginDate / endDate');
  }
  return await fetchAllPages(prisma, tenantId, log,
    `${GERP_BASE}/operation/sts/salesAnalysis/page`,
    {
      beginDate, endDate,
      showCurrencyType: 'USD',
      isShowTotal: false,
      groupByType: 'asin',
      ...extraBody
    },
    { label: `salesAnalysis(${beginDate}~${endDate})`, pageSize: 1000, delayMs: 5000 }
  );
}

/**
 * 5 个预设时间段的 salesAnalysis 数据
 * 返回 { last7d: [...rows], last14d, last30d, lastWeek, thisMonth }
 * 单个时间段失败不影响其他
 */
export async function fetchSalesAnalysisAllRanges(prisma, tenantId, log) {
  const today = new Date();
  const fmt = (d) => d.toISOString().slice(0, 10);
  const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  
  // ⭐ v0.5.9: G+ 官方口径 - "不算今天和昨天, 从前天往前取 N 天"
  // 参考: https://help.jijiaerp.com/docs/Amazon-shang-pin
  //   "7天销量: 最近 7 天的销量, 不算今天和昨天, 从前天往前取 7 天的所有销量"
  // endDate = 前天 (today - 2)
  // beginDate = endDate - (N-1) 即 today - (N+1)
  const dayBeforeYesterday = addDays(today, -2);           // 前天 - 所有近 N 天的 endDate
  const dbyStr = fmt(dayBeforeYesterday);
  const last7Begin  = fmt(addDays(today, -8));             // 前天往前 7 天
  const last14Begin = fmt(addDays(today, -15));
  const last30Begin = fmt(addDays(today, -31));
  
  // 上周 - 周一到周日 (这个跟 G+ 后台一致, 不受"不算今/昨天"影响)
  const dow = today.getDay() || 7;
  const thisMon = addDays(today, -(dow - 1));
  const lastWeekBegin = fmt(addDays(thisMon, -7));
  const lastWeekEnd = fmt(addDays(thisMon, -1));
  
  // 本月 - 1 日 到 前天 (而不是今天) - 跟 G+ 业务口径一致
  const monthBegin = fmt(new Date(today.getFullYear(), today.getMonth(), 1));
  
  const ranges = [
    { key: 'last7d',    begin: last7Begin,    end: dbyStr,       label: '近7天' },
    { key: 'last14d',   begin: last14Begin,   end: dbyStr,       label: '近14天' },
    { key: 'last30d',   begin: last30Begin,   end: dbyStr,       label: '近30天' },
    { key: 'lastWeek',  begin: lastWeekBegin, end: lastWeekEnd,  label: '上周' },
    { key: 'thisMonth', begin: monthBegin,    end: dbyStr,       label: '本月' },
  ];
  
  const result = {};
  const errors = [];
  
  for (const r of ranges) {
    const t0 = Date.now();
    try {
      log && log.info && log.info({ tenantId, range: r.label, begin: r.begin, end: r.end }, '[salesAnalysis] 开始拉取');
      const rows = await fetchSalesAnalysis(prisma, tenantId, log, r.begin, r.end);
      result[r.key] = rows;
      const dt = ((Date.now() - t0) / 1000).toFixed(1);
      log && log.info && log.info({ tenantId, range: r.label, count: rows.length, seconds: dt }, '[salesAnalysis] 完成');
    } catch (e) {
      result[r.key] = [];
      errors.push({ range: r.key, error: e.message });
      log && log.warn && log.warn({ tenantId, range: r.label, err: e.message }, '[salesAnalysis] 单时间段失败 - 容错继续');
    }
  }
  
  return { ranges: result, rangeDefs: ranges, errors };
}

/**
 * 全套同步 - 5个接口 (跟 cron 一致)
 * 返回 { inventory, selling, transfers, fbaInventoryV2 }
 * 接口失败容错 - 单个失败不影响其他
 */
// v0.7.0: 拉 G+ 发货单列表 - 用于 realExpectArrival 真实到货日
// URL: /fulfillment/ship/delivery/page  限流: 2/秒
export async function fetchShipments(prisma, tenantId, log, extraBody = {}) {
  return await fetchAllPages(
    prisma, tenantId, log,
    `${GERP_BASE}/fulfillment/ship/delivery/page`,
    {
      // 拉近期(过去30天到未来90天 - 已发未到 + 已到的)
      shipmentDateFrom: new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10),
      shipmentDateTo: new Date(Date.now() + 90 * 86400000).toISOString().slice(0, 10),
      ...extraBody,
    },
    { label: 'shipments', pageSize: 500, delayMs: 600 }
  );
}

/**
 * v0.8.0 part2b: 按 contractNo 批量查 G+ 调拨单的预计出运日期
 *
 * 用于大榕树库存导入时关联出运日, FIFO 排序依据
 *
 * @param {object} prisma
 * @param {number} tenantId
 * @param {Array<string>} contractNos
 * @param {object} log
 * @returns {Promise<{[contractNo]: { expectedDispatchDate: string, transferCode: string, status: string }}>}
 */
export async function queryTransfersByContractNos(prisma, tenantId, contractNos, log) {
  if (!contractNos || contractNos.length === 0) return {};
  
  // G+ transfer 接口不支持按 memo 过滤, 拉全量后内存匹配
  // 注意: fetchTransfers 默认只拉 on_the_way + approve, 这里需要更广范围 (含已完成的)
  const transfers = await fetchAllPages(prisma, tenantId, log,
    `${GERP_BASE}/fulfillment/inventory/transfer/page`,
    { statusList: ['on_the_way', 'approve', 'normal_finish', 'auto_finish'] },
    { label: 'transfers-for-banyan' }
  );
  
  const wanted = new Set(contractNos);
  const result = {};
  
  for (const tf of transfers || []) {
    if (!tf || !tf.detail || !Array.isArray(tf.detail)) continue;
    const dispatchDate = tf.deliveryDate || tf.expectShipmentDate || null;
    
    for (const d of tf.detail) {
      const contractNo = (d.memo || '').trim();
      if (!contractNo || !wanted.has(contractNo)) continue;
      
      // 同一 contractNo 可能在多个 transfer 出现, 取最早的出运日 (FIFO 原则)
      const existing = result[contractNo];
      if (!existing || (dispatchDate && (!existing.expectedDispatchDate || dispatchDate < existing.expectedDispatchDate))) {
        result[contractNo] = {
          expectedDispatchDate: dispatchDate,
          transferCode: tf.code,
          status: tf.statusName || tf.status,
        };
      }
    }
  }
  
  log && log.info && log.info({ requested: contractNos.length, matched: Object.keys(result).length }, '[queryTransfersByContractNos] 完成');
  return result;
}

export async function fetchAllForTenant(prisma, tenantId, log) {
  const result = {
    inventory: [], selling: [], transfers: [], fbaInventoryV2: [], shipments: [],
    errors: [],
  };
  
  // inventory 是主接口 - 失败应抛
  result.inventory = await fetchInventory(prisma, tenantId, log);
  
  // 其他容错
  const safe = async (label, fn) => {
    try {
      return await fn();
    } catch (e) {
      result.errors.push({ label, error: e.message });
      log && log.warn && log.warn({ tenantId, label, err: e.message }, '[GerpClient] 接口失败 (容错)');
      return [];
    }
  };
  
  result.selling = await safe('selling', () => fetchSelling(prisma, tenantId, log));
  result.transfers = await safe('transfers', () => fetchTransfers(prisma, tenantId, log));
  result.fbaInventoryV2 = await safe('fbaInventoryV2', () => fetchFbaInventoryV2(prisma, tenantId, log));
  // v0.7.0: shipment 接入主同步 - 提供真实 expectArrivalDate 数据
  result.shipments = await safe('shipments', () => fetchShipments(prisma, tenantId, log));
  
  return result;
}

export const gerpClient = {
  getAccessToken,
  fetchInventory,
  fetchSelling,
  fetchTransfers,
  fetchFbaInventoryV2,
  fetchSalesAnalysis,
  fetchSalesAnalysisAllRanges,
  fetchShipments,
  fetchAllForTenant,
  queryTransfersByContractNos,  // v0.8.0 part2b
};
