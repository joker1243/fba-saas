// v0.8.0: FIFO 批次号分配算法
//
// 核心: 给定要发的 (SKU, 总箱数, 总件数, 箱号列表) + 海外仓批次库存,
//       按入库日期 FIFO (老货先发) 分配到多个批次号
//
// 输入:
//   {
//     sku, totalBoxes, totalItems, totalBoxNumbers: [...],
//     boxQtyPerCarton  // 单箱件数 (用于按件→按箱换算)
//   }
//   batches: [
//     { batchNo, contractNo, remainingQty, arrivedAt },  // 按 arrivedAt asc 排好
//     ...
//   ]
//
// 输出 (按 batchNo 拆分的多个发货行):
//   [
//     { batchNo, contractNo, boxCount, itemCount, boxNumbers: [...] },
//     ...
//   ]
//
// 算法规则:
// 1. 按 batches[0..N] 顺序消耗 (FIFO)
// 2. 单个 batch 不够时, 用部分库存 + 转下一个 batch
// 3. 单位换算:
//    - 大榕树 LTL: 箱数 (业务方按箱发)
//    - 大榕树 UPS: 件数 (业务方按件发, count 字段是件数)
//    - 未半/九方: 都用箱数
// 4. 箱号列表 按 FIFO 顺序切片分给各批次
//
// 用法:
//   - 未半/九方: 直接用 owBatches (contractNo=YP-...) 作为 batches 输入
//   - 大榕树: 用 banyan_batch_inventory (batchNo=B-..., contractNo=YP-...) 作为 batches 输入

/**
 * 标准 FIFO 排序: 按 arrivedAt asc (G+ 出运日), tie 时按 batchNo 字典序
 *
 * 调用者在传 batches 给 allocateFifo 之前用这个排序
 *
 * @param {Array} batches
 * @returns {Array} 新数组 (不修改原数组)
 */
export function sortBatchesFifo(batches) {
  return [...batches].sort((a, b) => {
    const da = a.arrivedAt ? new Date(a.arrivedAt).getTime() : Number.MAX_SAFE_INTEGER;
    const db = b.arrivedAt ? new Date(b.arrivedAt).getTime() : Number.MAX_SAFE_INTEGER;
    if (da !== db) return da - db;
    // tie: batchNo 字典序 (大榕树批次号 B240673 < B240679 自然单调)
    return String(a.batchNo || '').localeCompare(String(b.batchNo || ''));
  });
}

/**
 * FIFO 分配
 * 
 * @param {object} demand 要发货的量
 *   { sku, totalBoxes, totalItems, totalBoxNumbers: string[], boxQtyPerCarton: number }
 * @param {Array} batches  批次库存 (调用方负责 sort by arrivedAt asc)
 *   [ { batchNo, contractNo, remainingQty, arrivedAt } ]
 * @param {object} options
 *   { unit: 'box' | 'piece', strictRemaining: bool }  
 *   - unit: FIFO 拆分按 box 还是 piece (件数模式: remainingQty 是件数; box 模式: remainingQty 是箱数 = inboundQty/boxQtyPerCarton)
 *   - strictRemaining: true=库存不够直接抛错; false=允许超发(警告但成功)
 * 
 * @returns {Array}
 *   [ { batchNo, contractNo, boxCount, itemCount, boxNumbers: string[], arrivedAt } ]
 *   每个元素 = xlsx 表格的一行
 */
export function allocateFifo(demand, batches, options = {}) {
  const { sku, totalBoxes, totalItems, totalBoxNumbers, boxQtyPerCarton } = demand;
  const { unit = 'box', strictRemaining = false } = options;
  
  if (!batches || batches.length === 0) {
    throw new Error(`FIFO 分配失败 [SKU=${sku}]: 海外仓没有可用批次库存`);
  }
  if (totalBoxes <= 0) {
    return [];
  }
  
  const boxQty = boxQtyPerCarton || 1;
  const expectedItems = totalBoxes * boxQty;
  // 件数校验 (允许 ±5 的容差, 亚马逊偶尔有混装)
  if (Math.abs(expectedItems - totalItems) > 5) {
    console.warn(`[FIFO ${sku}] 件数对账偏差: 箱数*单箱件数=${expectedItems}, totalItems=${totalItems}`);
  }
  
  const result = [];
  let remainingBoxes = totalBoxes;
  let remainingItems = totalItems;
  let boxIdx = 0;  // 已分配的箱号索引
  const boxList = Array.isArray(totalBoxNumbers) ? [...totalBoxNumbers] : [];
  
  for (const batch of batches) {
    if (remainingBoxes <= 0) break;
    
    // 把 batch.remainingQty 转换成 "本批可发箱数"
    let batchAvailableBoxes;
    if (unit === 'box') {
      batchAvailableBoxes = batch.remainingQty;
    } else { // piece
      batchAvailableBoxes = Math.floor(batch.remainingQty / boxQty);
    }
    
    if (batchAvailableBoxes <= 0) continue;
    
    const useBoxes = Math.min(batchAvailableBoxes, remainingBoxes);
    const useItems = Math.min(useBoxes * boxQty, remainingItems);
    const useBoxNumbers = boxList.slice(boxIdx, boxIdx + useBoxes);
    
    result.push({
      batchNo: batch.batchNo,
      contractNo: batch.contractNo,
      arrivedAt: batch.arrivedAt,
      boxCount: useBoxes,
      itemCount: useItems,
      boxNumbers: useBoxNumbers,
    });
    
    remainingBoxes -= useBoxes;
    remainingItems -= useItems;
    boxIdx += useBoxes;
  }
  
  if (remainingBoxes > 0) {
    const msg = `FIFO 分配 [SKU=${sku}] 库存不足: 还差 ${remainingBoxes} 箱 (${remainingItems} 件)`;
    if (strictRemaining) {
      throw new Error(msg);
    } else {
      console.warn(msg + ' (allowed by strictRemaining=false)');
      // 把不足部分挂到最后一个批次的最后一行 (允许超发)
      if (result.length > 0) {
        const last = result[result.length - 1];
        last.boxCount += remainingBoxes;
        last.itemCount += remainingItems;
        last.boxNumbers = last.boxNumbers.concat(boxList.slice(boxIdx));
        last._overflow = true;  // 标记: 这行超发了
      }
    }
  }
  
  return result;
}

/**
 * 跨货件 UPS 模式: 把多个货件的同 SKU 合并成"按批次号"分配
 * 
 * UPS 业务规则: 不分货件号, 按批次号合并发
 * 
 * @param {object} demand
 *   { sku, byShipment: { [shipmentId]: { boxes, items, boxNumbers } } }
 * @param {Array} batches  
 * @param {object} options
 * @returns {Array}
 *   [ { batchNo, contractNo, boxCount, itemCount, boxNumbers, shipmentIds: [...] } ]
 *   注意: 输出多了 shipmentIds 字段 (这个批次涉及的所有货件号)
 */
export function allocateFifoUps(demand, batches, options = {}) {
  // 把多货件合并成单 demand
  const totalBoxes = Object.values(demand.byShipment).reduce((a, x) => a + x.boxes, 0);
  const totalItems = Object.values(demand.byShipment).reduce((a, x) => a + x.items, 0);
  const totalBoxNumbers = Object.values(demand.byShipment).flatMap(x => x.boxNumbers || []);
  
  const flat = {
    sku: demand.sku,
    totalBoxes,
    totalItems,
    totalBoxNumbers,
    boxQtyPerCarton: demand.boxQtyPerCarton,
  };
  
  const allocs = allocateFifo(flat, batches, options);
  
  // 给每个分配结果标记涉及的货件号 (通过箱号反查)
  // 箱号格式 FBA19XXXX...UNNNNNN → 前缀就是 shipmentId
  for (const a of allocs) {
    const shipIds = new Set();
    for (const b of (a.boxNumbers || [])) {
      const m = b.match(/^(FBA\w+?)U\d{6}$/);
      if (m) shipIds.add(m[1]);
    }
    a.shipmentIds = [...shipIds];
  }
  
  return allocs;
}

/**
 * LTL 模式: 按 (货件号 × 批次) 二维拆
 * 
 * 业务规则:
 *   - 一个 SKU 在多个货件 → 每个货件内部 FIFO 拆批次号
 *   - 假设各货件按 CSV 顺序消耗库存 (亚马逊货件编号 / 入库时间)
 * 
 * @param {object} demand 
 *   { sku, byShipment: { [shipmentId]: { boxes, items, boxNumbers, toFbaWarehouse } } }
 * @param {Array} batches 
 * @returns {Array}
 *   [ { batchNo, contractNo, boxCount, itemCount, boxNumbers, shipmentId, toFbaWarehouse } ]
 */
export function allocateFifoLtl(demand, batches, options = {}) {
  // 货件按 ID 升序处理 (一个货件用完批次再切下一个)
  const shipmentEntries = Object.entries(demand.byShipment)
    .sort(([a], [b]) => a.localeCompare(b));
  
  const result = [];
  // 复制 batches (FIFO 状态在所有货件间共享)
  const batchesMut = batches.map(b => ({ ...b }));
  
  for (const [shipmentId, ship] of shipmentEntries) {
    const flat = {
      sku: demand.sku,
      totalBoxes: ship.boxes,
      totalItems: ship.items,
      totalBoxNumbers: ship.boxNumbers || [],
      boxQtyPerCarton: demand.boxQtyPerCarton,
    };
    const allocs = allocateFifo(flat, batchesMut, options);
    
    // 扣减 batchesMut 的库存
    for (const a of allocs) {
      const batch = batchesMut.find(b => b.batchNo === a.batchNo);
      if (batch) {
        batch.remainingQty -= (options.unit === 'piece' 
          ? a.itemCount 
          : a.boxCount);
      }
      result.push({
        ...a,
        shipmentId,
        toFbaWarehouse: ship.toFbaWarehouse,
      });
    }
  }
  
  return result;
}
