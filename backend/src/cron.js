// 定时任务 - 每天凌晨2点 自动同步G+ 全套数据
// A: 拉全套 (跟手动同步一致) - inventory/selling/transfers/fbaInventoryV2
// B: 状态记录 - 写入 cronJobStatus 表 供前端查询
// C: 失败重试 + 告警 (重试3次 失败写日志 + 状态)
import cron from 'node-cron';
import axios from 'axios';  // 仅用于 webhook 告警
import { gerpClient } from './services/gerpClient.js';
import { normalizeRows } from './services/normalizer.js';

// 从 baseRow 提取 snapshot_row 索引字段 (跟 snapshots.js 一致)
function extractBaseRowFields(r) {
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
async function withRetry(fn, opts = {}) {
  const { retries = 3, delayMs = 2000, label = 'request' } = opts;
  let lastErr;
  for (let i = 0; i < retries; i++) {
    try {
      return await fn();
    } catch (e) {
      lastErr = e;
      if (i < retries - 1) {
        await new Promise(r => setTimeout(r, delayMs * (i + 1))); // 退避
      }
    }
  }
  const err = new Error(`${label} 重试${retries}次均失败: ${lastErr.message}`);
  err.originalError = lastErr;
  throw err;
}


// ============== 同步主流程 ==============

async function syncTenant(prisma, tenantId, log) {
  const startTime = Date.now();
  const startedAt = new Date();
  log.info({ tenantId }, '[CRON] 开始同步租户');
  
  // 状态: 进行中
  let statusId = null;
  try {
    const st = await prisma.cronJobStatus.create({
      data: {
        tenantId,
        jobName: 'sync_g_full',
        status: 'running',
        startedAt,
        triggerType: 'scheduled',
      },
    });
    statusId = st.id;
  } catch (e) {
    log.warn('[CRON] 写状态失败 (跳过) ' + e.message);
  }
  
  let result = { ok: false };
  try {
    // ⭐ 用 gerpClient 服务 - cron + 手动同步 共享逻辑
    log.info({ tenantId }, '[CRON] 用 gerpClient 拉取全套 G+ 数据...');
    let allData;
    try {
      allData = await gerpClient.fetchAllForTenant(prisma, tenantId, log);
    } catch (e) {
      if (e.message === 'CREDENTIAL_NOT_CONFIGURED') {
        log.warn({ tenantId }, '[CRON] 没G+凭证 跳过');
        result = { ok: false, reason: 'no_credentials' };
        return result;
      }
      throw e;
    }
    
    const inventoryRows = allData.inventory;
    const sellingRows = allData.selling;
    const transferRows = allData.transfers;
    const fbaInvRows = allData.fbaInventoryV2;
    // v0.7.0: 接入 shipments - 提供真实 expectArrivalDate 数据给 normalizer
    const shipmentRows = allData.shipments || [];
    
    // v0.4.9: 拉 5 时间段 salesAnalysis (限流 5秒/次, 5 个时段串行)
    // 容错: 整个调用失败 = saByRange null (走 V2 兜底, 兼容旧行为)
    let salesAnalysisByRange = null;
    let saRangesMeta = null;
    let salesAnalysisCount = 0;
    if (process.env.GERP_SALES_ANALYSIS_ENABLED !== 'false') {
      try {
        log.info({ tenantId }, '[CRON] 开始拉取 salesAnalysis (5 时间段, 限流 5秒/次, 预计 3-4 小时)...');
        const t0 = Date.now();
        const saResult = await gerpClient.fetchSalesAnalysisAllRanges(prisma, tenantId, log);
        salesAnalysisByRange = saResult.ranges;
        saRangesMeta = { defs: saResult.rangeDefs, errors: saResult.errors };
        salesAnalysisCount = Object.values(saResult.ranges).reduce((sum, arr) => sum + arr.length, 0);
        const dt = ((Date.now() - t0) / 1000 / 60).toFixed(1);
        log.info({ 
          tenantId, 
          totalRows: salesAnalysisCount,
          ranges: Object.keys(saResult.ranges).map(k => `${k}:${saResult.ranges[k].length}`).join(', '),
          errorCount: saResult.errors.length,
          minutes: dt 
        }, '[CRON] salesAnalysis 5 时段拉取完成');
        if (saResult.errors.length > 0) {
          log.warn({ tenantId, errors: saResult.errors }, '[CRON] salesAnalysis 部分时段失败 (容错)');
        }
      } catch (e) {
        log.warn({ tenantId, err: e.message }, '[CRON] salesAnalysis 全部失败 - 走 V2 兜底');
        salesAnalysisByRange = null;
      }
    } else {
      log.info({ tenantId }, '[CRON] salesAnalysis 拉取已禁用 (GERP_SALES_ANALYSIS_ENABLED=false)');
    }
    const salesAnalysisRows = []; // 旧 normalizer 参数兼容,真正数据走 byRange
    
    log.info({ 
      tenantId, 
      inventory: inventoryRows.length, 
      selling: sellingRows.length, 
      transfers: transferRows.length, 
      fbaInv: fbaInvRows.length,
      salesAnalysis: salesAnalysisCount,
      errors: allData.errors.length,
    }, '[CRON] gerpClient 拉取完成');
    
    if (allData.errors.length > 0) {
      log.warn({ tenantId, errors: allData.errors }, '[CRON] 部分接口失败 (容错)');
    }
    
    if (inventoryRows.length === 0) {
      log.warn({ tenantId }, '[CRON] G+ inventory 返回空 不创建snapshot');
      result = { ok: false, reason: 'empty_data' };
      return result;
    }
    
    // ⭐ 调 normalizer - G+ raw → baseRows[] 标准格式 (跟手动同步一致)
    log.info({ tenantId, rawCount: inventoryRows.length }, '[CRON] 转换 raw → baseRows...');
    
    // 拉用户列表 (建 ownerNameToIdMap - G+负责人名字 → 系统user.id)
    const users = await prisma.user.findMany({
      where: { tenantId, isActive: true, deletedAt: null },
      select: { id: true, name: true, jiajiaAccountName: true },
    });
    const ownerNameToIdMap = {};
    users.forEach((u) => {
      if (u.jiajiaAccountName) ownerNameToIdMap[u.jiajiaAccountName] = u.id;
      if (u.name) ownerNameToIdMap[u.name] = u.id;  // 兜底 名字相同
    });
    
    // ⭐ 拉仓库分类映射 (settings/warehouses 页面配的 fba/overseas/supplier/transit/rma/thirdparty)
    // 之前 bug: 这里写死 {} → normalizer 全走兜底字符串规则 → 中转仓/RMA仓 被当成普通海外仓
    // → wh_tot 虚高 → 周转分母错算 → 推荐发货量偏少 → 断货风险
    // 跟 routes/jiajia.js:829 warehouse-classification API 同款查询
    const warehouses = await prisma.warehouse.findMany({
      where: { tenantId, isActive: true },
      select: { name: true, type: true, country: true, shopName: true },
    });
    const whClassMap = {};
    warehouses.forEach((w) => {
      whClassMap[w.name] = { type: w.type, country: w.country, shopName: w.shopName };
    });
    // 按 type 统计 - 看日志验证配置生效
    const whTypeStats = {};
    warehouses.forEach((w) => { whTypeStats[w.type] = (whTypeStats[w.type] || 0) + 1; });
    log.info({ tenantId, total: warehouses.length, byType: whTypeStats }, '[CRON] whClassMap 装载完成');
    
    const snapDateStr = new Date().toISOString().substring(0, 10);
    
    // v0.5.2: 拉 SKU 基础信息表 - 业务方上传的 boxQty / 成本等
    // v0.5.8: skuBaseInfoMap 同时按 sku 和 order_code(下单存货编码)双索引
    //   - 业务方 Excel 的"SKU"列 = 内部销售 SKU (亚马逊店铺 SKU 等)
    //   - 业务方 Excel 的"下单存货编码"列 = 对应 G+ 实际 SKU
    //   - G+ inventory 接口的 r.sku 可能匹配任一字段, 所以两个都做 key
    let skuBaseInfoMap = {};
    try {
      const sbiRows = await prisma.skuBaseInfo.findMany({ where: { tenantId } });
      sbiRows.forEach((r) => { 
        if (r.sku) skuBaseInfoMap[r.sku] = r; 
        if (r.orderCode && r.orderCode !== r.sku) skuBaseInfoMap[r.orderCode] = r;
      });
      log.info({ tenantId, sbiRows: sbiRows.length, mapKeys: Object.keys(skuBaseInfoMap).length }, '[CRON] SkuBaseInfo 装载完成(双索引: sku + orderCode)');
    } catch (e) {
      log.warn({ tenantId, err: e.message }, '[CRON] SkuBaseInfo 装载失败 (表可能未迁移)');
    }
    
    // ⭐ v0.5.4: SKU 白名单过滤 - 业务方在 G+ 设置里打开开关后只保留 sku_base_info 里的 SKU
    // 安全保护: 即使开关 ON,如果 sku_base_info 为空也不过滤(避免误操作清空数据)
    // ⚠ v0.5.6 bugfix: inventoryRows 字段名是 r.sku (不是 itemCode), 用错字段会过滤掉全部数据
    // ⭐ v0.5.8: 同时按 sku 和 order_code 匹配 (skuBaseInfoMap 已是双索引, 直接用)
    let filteredInventoryRows = inventoryRows;
    try {
      const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { skuFilterEnabled: true } });
      const sbiKeys = Object.keys(skuBaseInfoMap);
      if (tenant?.skuFilterEnabled && sbiKeys.length > 0) {
        const allowed = new Set(sbiKeys);
        const beforeCount = inventoryRows.length;
        filteredInventoryRows = inventoryRows.filter((r) => allowed.has(r.sku));
        const afterCount = filteredInventoryRows.length;
        log.info({ tenantId, before: beforeCount, after: afterCount, whitelistSize: sbiKeys.length }, '[CRON] ✓ SKU白名单过滤生效(双索引)');
        if (afterCount === 0 && beforeCount > 0) {
          const gerpSampleSkus = inventoryRows.slice(0, 5).map((r) => r.sku).filter(Boolean);
          const whitelistSample = sbiKeys.slice(0, 5);
          log.error({
            tenantId, gerpSampleSkus, whitelistSample,
            hint: 'G+ 拉的 SKU 跟白名单完全不重合 - 检查 SKU 命名是否一致 (空格/大小写/前后缀)',
          }, '[CRON] ⚠ 白名单过滤后剩 0 个 SKU');
        }
      } else if (tenant?.skuFilterEnabled && sbiKeys.length === 0) {
        log.warn({ tenantId }, '[CRON] ⚠ skuFilterEnabled=true 但 sku_base_info 为空 - 自动跳过过滤(避免清空)');
      }
    } catch (e) {
      log.warn({ tenantId, err: e.message }, '[CRON] 检查白名单过滤失败 - 跳过');
    }
    
    let baseRows;
    try {
      baseRows = normalizeRows(
        filteredInventoryRows,
        snapDateStr,
        whClassMap,
        ownerNameToIdMap,
        transferRows,
        sellingRows,
        salesAnalysisRows,
        fbaInvRows,
        shipmentRows,  // ⭐ v0.7.0: 真实 shipments (替代之前的空 [])
        salesAnalysisByRange,
        skuBaseInfoMap
      );
      log.info({ tenantId, baseCount: baseRows.length }, '[CRON] ✓ normalizeRows 完成');
    } catch (e) {
      log.error({ tenantId, err: e.message, stack: e.stack }, '[CRON] normalizeRows 失败');
      // fallback: 仍写老格式 raw
      baseRows = null;
    }
    
    // 3. 序列化 + 大小检查
    const rawJson = baseRows
      ? JSON.stringify(baseRows)
      : JSON.stringify({
          version: 2,
          inventory: inventoryRows,
          selling: sellingRows,
          transfers: transferRows,
          fbaInventoryV2: fbaInvRows,
          salesAnalysis: salesAnalysisRows,
          syncedAt: new Date().toISOString(),
        });
    
    const jsonSizeMB = (rawJson.length / 1024 / 1024).toFixed(2);
    log.info({ tenantId, sizeMB: jsonSizeMB, rowCount: baseRows ? baseRows.length : inventoryRows.length }, 
      '[CRON] rawJson 序列化完成');
    
    if (rawJson.length > 200 * 1024 * 1024) {
      // 超过 200MB - 跳过 rawRowsJson (仅写 V2 拆表)
      log.warn({ tenantId, sizeMB: jsonSizeMB }, 
        '[CRON] ⚠ rawJson 过大 (>200MB) - 跳过 rawRowsJson 仅写 V2 拆表');
    }
    
    // 4. 存 snapshot
    const snap = await prisma.snapshot.create({
      data: {
        tenantId,
        snapDate: new Date(),
        source: 'jiajia_auto',
        uploadedBy: null,
        rowCount: baseRows ? baseRows.length : inventoryRows.length,
        // 大小检查 - 超 200MB 直接 null (V2 拆表 仍可用)
        rawRowsJson: rawJson.length > 200 * 1024 * 1024 ? null : rawJson,
      },
      select: { id: true, rowCount: true },
    });
    
    // ⭐ V2 双写 - snapshot_row 拆表 (用 baseRows 字段映射)
    if (baseRows && baseRows.length > 0) {
      try {
        const BATCH = 500;
        for (let i = 0; i < baseRows.length; i += BATCH) {
          const chunk = baseRows.slice(i, i + BATCH);
          const data = chunk.map((r) => {
            const idx = extractBaseRowFields(r);
            return {
              snapshotId: snap.id, tenantId, ...idx, fullData: r,
            };
          });
          try {
            await prisma.snapshotRow.createMany({ data, skipDuplicates: true });
          } catch (e) {
            log.warn({ batch: i, err: e.message }, '[CRON V2] 拆表插入失败');
            break;
          }
        }
        log.info({ tenantId, snapshotId: snap.id, rows: baseRows.length }, '[CRON V2] snapshot_row 双写完成');
      } catch (e) {
        log.warn({ err: e.message }, '[CRON V2] 双写过程出错');
      }
    } else {
      log.warn({ tenantId }, '[CRON V2] baseRows 空 - 跳过拆表 (但 raw 仍存了)');
    }
    
    // 4. 写审计
    await prisma.auditLog.create({
      data: {
        tenantId, userId: null, action: 'cron_auto_sync',
        resource: `snapshot:${snap.id}`,
        metadata: JSON.stringify({ 
          rowCount: inventoryRows.length, 
          sellingCount: sellingRows.length,
          transferCount: transferRows.length,
          fbaInvCount: fbaInvRows.length,
          salesAnalysisCount: salesAnalysisCount,
          salesAnalysisRanges: saRangesMeta ? saRangesMeta.defs.map(d => `${d.key}:${d.label}`) : [],
          salesAnalysisErrors: saRangesMeta ? saRangesMeta.errors : [],
          durationMs: Date.now() - startTime,
        }),
      },
    });
    
    // 5. 清理旧 (保留10个)
    const old = await prisma.snapshot.findMany({
      where: { tenantId, source: { in: ['jiajia_api', 'jiajia_auto'] } },
      orderBy: { createdAt: 'desc' },
      skip: 10,
      select: { id: true },
    });
    if (old.length > 0) {
      await prisma.snapshot.deleteMany({ where: { id: { in: old.map(x => x.id) } } });
    }
    
    log.info({ 
      tenantId, snapshotId: snap.id, 
      inventory: inventoryRows.length,
      selling: sellingRows.length,
      transfers: transferRows.length,
      fbaInventoryV2: fbaInvRows.length,
      salesAnalysis: salesAnalysisCount,
      ms: Date.now() - startTime 
    }, '[CRON] 同步完成');
    
    result = { 
      ok: true, 
      snapshotId: snap.id, 
      rowCount: inventoryRows.length,
      counts: {
        inventory: inventoryRows.length,
        selling: sellingRows.length,
        transfers: transferRows.length,
        fbaInventoryV2: fbaInvRows.length,
        salesAnalysis: salesAnalysisCount,
      },
    };
    return result;
  } catch (e) {
    log.error({ tenantId, error: e.message, stack: e.stack }, '[CRON] 同步失败');
    
    try {
      await prisma.auditLog.create({
        data: {
          tenantId, userId: null, action: 'cron_auto_sync_failed',
          metadata: JSON.stringify({ error: e.message }),
        },
      });
    } catch (auditErr) {}
    
    result = { ok: false, reason: 'error', error: e.message };
    return result;
  } finally {
    // 状态: 完成/失败 (不论结果)
    if (statusId != null) {
      try {
        await prisma.cronJobStatus.update({
          where: { id: statusId },
          data: {
            status: result.ok ? 'success' : 'failed',
            finishedAt: new Date(),
            durationMs: Date.now() - startTime,
            errorMessage: result.error || null,
            metadata: JSON.stringify(result),
          },
        });
      } catch (e) {
        log.warn('[CRON] 更新状态失败 ' + e.message);
      }
    }
  }
}

// 同步所有有 G+凭证的 租户
async function syncAllTenants(prisma, log, triggerType = 'scheduled') {
  const tenants = await prisma.tenant.findMany({
    where: {
      jiajiaAppId: { not: null },
      jiajiaAppKey: { not: null },
    },
    select: { id: true, name: true },
  });
  
  log.info({ count: tenants.length, triggerType }, '[CRON] 开始批量同步');
  
  const results = { success: 0, failed: 0, skipped: 0, details: [] };
  for (const t of tenants) {
    const r = await syncTenant(prisma, t.id, log);
    if (r.ok) results.success++;
    else if (r.reason === 'no_credentials') results.skipped++;
    else results.failed++;
    
    results.details.push({ tenantId: t.id, name: t.name, ...r });
    
    // 租户间隔1秒
    await new Promise(r => setTimeout(r, 1000));
  }
  
  log.info({ success: results.success, failed: results.failed, skipped: results.skipped }, '[CRON] 批量完成');
  
  // C: 失败告警 - 通过 webhook 通知 (钉钉/飞书/企业微信 都用)
  // 配置: ALERT_WEBHOOK_URL (环境变量)
  if (results.failed > 0 && process.env.ALERT_WEBHOOK_URL) {
    try {
      const failedTenants = results.details.filter(d => !d.ok && d.reason === 'error');
      const message = {
        msgtype: 'text',
        text: {
          content: `🚨 FBA-SaaS Cron 同步失败\n\n触发类型: ${triggerType}\n时间: ${new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}\n失败数: ${results.failed}\n\n详情:\n${failedTenants.map(d => `- 租户${d.tenantId}(${d.name}): ${d.error || '未知'}`).join('\n')}`,
        },
      };
      
      await axios.post(process.env.ALERT_WEBHOOK_URL, message, {
        timeout: 10000,
        headers: { 'Content-Type': 'application/json' },
      });
      log.info('[CRON] 告警 webhook 已发送');
    } catch (alertErr) {
      log.warn('[CRON] 告警 webhook 发送失败 (不影响主流程): ' + alertErr.message);
    }
  }
  
  return results;
}

// v0.7.0: 分布式锁 - 防止多实例部署时重复执行 cron
// 用 MySQL 表行锁实现 (不依赖 Redis)
async function acquireCronLock(prisma, log, taskName = 'daily_sync', ttlMinutes = 60) {
  const hostname = process.env.HOSTNAME || `pid-${process.pid}`;
  const now = new Date();
  const expireAt = new Date(now.getTime() + ttlMinutes * 60 * 1000);
  
  try {
    // 用 raw SQL 原子操作: 已过期的锁可被抢占
    const result = await prisma.$executeRaw`
      INSERT INTO cron_locks (task_name, locked_by, locked_at, expire_at)
      VALUES (${taskName}, ${hostname}, ${now}, ${expireAt})
      ON DUPLICATE KEY UPDATE
        locked_by = IF(expire_at < NOW(), VALUES(locked_by), locked_by),
        locked_at = IF(expire_at < NOW(), VALUES(locked_at), locked_at),
        expire_at = IF(expire_at < NOW(), VALUES(expire_at), expire_at)
    `;
    // 检查是不是自己拿到的
    const row = await prisma.cronLock.findUnique({ where: { taskName } });
    if (row && row.lockedBy === hostname) {
      log.info({ taskName, hostname, expireAt }, '[CRON] ✓ 获取分布式锁成功');
      return { acquired: true, hostname };
    }
    log.warn({ taskName, hostname, currentHolder: row?.lockedBy }, '[CRON] ⚠ 锁已被其他实例持有 - 跳过本次执行');
    return { acquired: false, currentHolder: row?.lockedBy };
  } catch (e) {
    log.error({ taskName, err: e.message }, '[CRON] 获取锁失败 - 跳过本次执行 (避免误重复)');
    return { acquired: false, error: e.message };
  }
}

async function releaseCronLock(prisma, log, taskName = 'daily_sync') {
  try {
    const hostname = process.env.HOSTNAME || `pid-${process.pid}`;
    // 只释放自己的锁
    await prisma.$executeRaw`
      DELETE FROM cron_locks WHERE task_name = ${taskName} AND locked_by = ${hostname}
    `;
    log.info({ taskName, hostname }, '[CRON] 已释放分布式锁');
  } catch (e) {
    log.warn({ taskName, err: e.message }, '[CRON] 释放锁失败 (不影响主流程)');
  }
}

// 启动 cron
export function startCronJobs(prisma, log) {
  const expr = '0 2 * * *';
  
  cron.schedule(expr, async () => {
    log.info('[CRON] 触发每日2点 自动同步G+');
    // v0.7.0: 拿锁后再执行 (多实例只一个能跑)
    const lock = await acquireCronLock(prisma, log);
    if (!lock.acquired) {
      log.info({ holder: lock.currentHolder }, '[CRON] 本实例不执行 (其他实例持锁)');
      return;
    }
    try {
      const results = await syncAllTenants(prisma, log, 'scheduled');
      log.info({ success: results.success, failed: results.failed }, '[CRON] 自动同步任务完成');
    } catch (e) {
      log.error(e, '[CRON] 自动同步任务异常');
    } finally {
      await releaseCronLock(prisma, log);
    }
  }, {
    timezone: 'Asia/Shanghai',
  });
  
  log.info({ schedule: expr, tz: 'Asia/Shanghai' }, '[CRON] 已注册定时任务: 每天凌晨2点同步G+');
  
  // v0.8.0: audit log 归档 - 每周日 3 点清理 90 天前的日志 (避免无限膨胀)
  cron.schedule('0 3 * * 0', async () => {
    log.info('[CRON] 触发每周日3点 audit log 清理');
    try {
      const cutoff = new Date();
      cutoff.setDate(cutoff.getDate() - 90);
      const r = await prisma.auditLog.deleteMany({
        where: { createdAt: { lt: cutoff } },
      });
      log.info({ deleted: r.count, cutoff: cutoff.toISOString() }, '[CRON] audit log 清理完成');
    } catch (e) {
      log.error(e, '[CRON] audit log 清理失败');
    }
  }, { timezone: 'Asia/Shanghai' });
  log.info({ schedule: '0 3 * * 0' }, '[CRON] 已注册定时任务: 每周日3点清理 audit log (>90天)');
  
  return {
    triggerNow: async (triggerType = 'manual') => {
      // 手动触发也走锁 (避免一边自动跑一边手动跑)
      const lock = await acquireCronLock(prisma, log);
      if (!lock.acquired) {
        return { error: '同步任务正在运行中', currentHolder: lock.currentHolder };
      }
      try {
        return await syncAllTenants(prisma, log, triggerType);
      } finally {
        await releaseCronLock(prisma, log);
      }
    },
  };
}
