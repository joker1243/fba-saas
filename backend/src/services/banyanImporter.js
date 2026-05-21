// v0.8.0 part2b: 大榕树库存 xlsx 导入器
//
// 数据流:
//   1. 业务方在大榕树系统导出 xlsx (export__XX.xlsx)
//   2. 上传到本系统 → parseBanyanExport() 解析
//   3. linkDispatchDates() 关联 G+ contractNo → 预计出运日期
//   4. importBanyanInventory() 覆盖式入库 (DELETE 旧 + INSERT 新)
//
// 大榕树导出 xlsx 字段 (13 列, 业务方确认):
//   1.仓库(USCA09) 2.装箱编号(B240679) 3.自定义编号(YP-...) 4.批次号(--, 忽略)
//   5.SKU("POL-X * N") 6.产品名称(空) 7.可用数量 8.锁定 9.不可售 10.销毁
//   11.重量(Kg) 12.尺寸(cm) 13.所属用户

import * as XLSX from 'xlsx';
import { randomUUID } from 'node:crypto';

/**
 * 解析大榕树导出 xlsx
 * @param {Buffer} xlsxBuffer
 * @returns {Array<{warehouseCode, batchNo, contractNo, orderCode, boxQtyPerCarton, remainingQty, weightKg, sizeCm}>}
 */
export function parseBanyanExport(xlsxBuffer) {
  const wb = XLSX.read(xlsxBuffer, { type: 'buffer' });
  const ws = wb.Sheets[wb.SheetNames[0]];
  if (!ws) throw new Error('大榕树 xlsx 没有工作表');
  
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
  if (rows.length < 2) throw new Error('大榕树 xlsx 数据不足 (期望 ≥ 2 行)');
  
  // 验证表头 (前 7 列必须含期望字段)
  const headers = (rows[0] || []).map(s => String(s).trim());
  const expectHeaders = ['仓库', '装箱编号', '自定义编号', '批次号', 'SKU'];
  for (let i = 0; i < expectHeaders.length; i++) {
    if (headers[i] !== expectHeaders[i]) {
      throw new Error(`大榕树 xlsx 表头不符: 列${i+1} 期望"${expectHeaders[i]}" 实际"${headers[i]}"`);
    }
  }
  
  const items = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i] || [];
    const batchNo = String(r[1] || '').trim();
    if (!batchNo) continue;  // 空行跳过
    
    const skuRaw = String(r[4] || '').trim();   // "POL-X * 1"
    const m = skuRaw.match(/^(.+?)\s*\*\s*(\d+)\s*$/);
    const orderCode = m ? m[1].trim() : skuRaw;
    const boxQtyPerCarton = m ? parseInt(m[2], 10) : null;
    
    const sizeStr = String(r[11] || '').trim();
    
    items.push({
      warehouseCode: String(r[0] || '').trim(),       // USCA09
      batchNo,                                          // B240679
      contractNo: String(r[2] || '').trim() || null,  // YP-2603052-2
      // 第 4 列"批次号"几乎全 -- 忽略
      orderCode,                                        // POL-X
      boxQtyPerCarton,                                  // 1
      remainingQty: parseInt(r[6] || 0, 10),           // 可用数量
      // 锁定/不可售/销毁 忽略 (Q2 答案: 只用可用数量)
      weightKg: parseFloat(r[10] || 0) || null,
      sizeCm: sizeStr || null,
    });
  }
  
  return items;
}

/**
 * 关联 G+ 调拨单的预计出运日期 (Q1 答案: FIFO 按出运日)
 *
 * @param {Array} items  parseBanyanExport 输出
 * @param {object} gerpClient  G+ 客户端 (按 contractNo 查 transfer)
 * @param {object} prisma  prisma 实例 (查 tenant 的 G+ 凭证)
 * @param {number} tenantId
 * @returns {Promise<Array>} 加了 arrivedAt + dispatchDateSource 字段
 */
export async function linkDispatchDates(items, { gerpClient, prisma, tenantId, log }) {
  // 收集所有 contractNo (去重)
  const contractNos = [...new Set(items.map(it => it.contractNo).filter(Boolean))];
  if (contractNos.length === 0) {
    items.forEach(it => {
      it.arrivedAt = null;
      it.dispatchDateSource = null;
    });
    return items;
  }
  
  // 调 G+ 查 transfers (批量, 减少 API 调用)
  // gerpClient.queryTransfersByContractNos 需要在 gerpClient 实现
  // 返回: { [contractNo]: { expectedDispatchDate: '2026-04-20', ... } }
  let dispatchMap = {};
  try {
    if (gerpClient && typeof gerpClient.queryTransfersByContractNos === 'function') {
      dispatchMap = await gerpClient.queryTransfersByContractNos(prisma, tenantId, contractNos, log);
    } else {
      log && log.warn && log.warn('[banyanImporter] gerpClient.queryTransfersByContractNos 未实现, 跳过出运日关联');
    }
  } catch (e) {
    log && log.error && log.error({ err: e.message }, '[banyanImporter] G+ 关联失败, 继续无日期导入');
  }
  
  for (const it of items) {
    if (!it.contractNo) {
      it.arrivedAt = null;
      it.dispatchDateSource = null;
      continue;
    }
    const t = dispatchMap[it.contractNo];
    if (t && t.expectedDispatchDate) {
      it.arrivedAt = new Date(t.expectedDispatchDate);
      it.dispatchDateSource = 'gerp';
    } else {
      it.arrivedAt = null;
      it.dispatchDateSource = null;
    }
  }
  
  return items;
}

/**
 * 覆盖式入库 (Q3 答案: 每次上传 = 新快照, DELETE 旧 + INSERT 新)
 *
 * @param {object} prisma
 * @param {number} tenantId
 * @param {string} warehouseName "大榕树"
 * @param {Array} items 来自 parseBanyanExport + linkDispatchDates
 * @param {number} userId 操作人
 * @returns {Promise<{importBatchId, rowCount, contractMatched, contractMissed}>}
 */
export async function importBanyanInventory(prisma, tenantId, warehouseName, items, userId) {
  const importBatchId = randomUUID();
  let contractMatched = 0;
  let contractMissed = 0;
  
  await prisma.$transaction(async (tx) => {
    // 1. 清掉该海外仓的旧快照
    await tx.banyanBatchInventory.deleteMany({
      where: { tenantId, warehouseName },
    });
    
    // 2. 批量插入新数据
    const data = items.map(it => {
      if (it.contractNo && it.arrivedAt) contractMatched++;
      else if (it.contractNo && !it.arrivedAt) contractMissed++;
      
      return {
        tenantId,
        warehouseName,
        warehouseCode: it.warehouseCode || null,
        orderCode: it.orderCode,
        batchNo: it.batchNo,
        contractNo: it.contractNo || null,
        boxQtyPerCarton: it.boxQtyPerCarton,
        remainingQty: it.remainingQty,
        arrivedAt: it.arrivedAt || null,
        dispatchDateSource: it.dispatchDateSource || null,
        weightKg: it.weightKg || null,
        sizeCm: it.sizeCm || null,
        importBatchId,
        createdBy: userId,
      };
    });
    
    // 批量插 (chunks of 100 to avoid prepared statement limit)
    for (let i = 0; i < data.length; i += 100) {
      const chunk = data.slice(i, i + 100);
      await tx.banyanBatchInventory.createMany({ data: chunk, skipDuplicates: true });
    }
  });
  
  return {
    importBatchId,
    rowCount: items.length,
    contractMatched,
    contractMissed,
  };
}
