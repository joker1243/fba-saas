// v0.8.0: 亚马逊货件 CSV 解析
// 
// CSV 格式 (亚马逊后台导出):
//   第 1-7 行: header metadata
//     工作流程名称 / 货件编号 / 货件名称 / 配送地址 / 箱子数量 / SKU 数量 / 商品数量
//   第 8 行: 空
//   第 9 行: section 标题 "原厂包装发货(N 箱)"
//   第 10 行: 表头
//   第 11+ 行: 每个 SKU 一行
//     SKU / 商品名称 / ASIN / FNSKU / ... / 每箱件数 / 箱子总数 / 商品总数 / 箱号(逗号分隔)
//
// 输出:
//   {
//     shipmentId: "FBA19DKH7HPS",
//     shipmentName: "WB01-LTL-AMUS2026051114-1",
//     toFbaWarehouse: "IND9",
//     destAddress: "GREENWOOD, IN",
//     totalBoxes: 105, totalSkus: 11, totalItems: 1047,
//     items: [{ sku, asin, fnsku, boxQty, boxCount, itemCount, boxNumbers: [...] }, ...]
//   }

import Papa from 'papaparse';

/**
 * 解析亚马逊货件 CSV
 * @param {string|Buffer} csvContent CSV 内容 (utf-8 with BOM)
 * @returns {object} 解析结果
 */
export function parseAmazonShipmentCsv(csvContent) {
  // 去 BOM
  let text = csvContent.toString('utf-8');
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  
  const result = Papa.parse(text, { skipEmptyLines: false });
  if (result.errors && result.errors.length > 0) {
    // 不致命的错误 (如尾部空行) 忽略,严重错误才抛
    const fatal = result.errors.filter(e => e.type === 'Quotes' || e.type === 'FieldMismatch');
    if (fatal.length > 0) {
      throw new Error(`CSV 解析错误: ${fatal[0].message} (行 ${fatal[0].row})`);
    }
  }
  
  const rows = result.data;
  if (rows.length < 11) {
    throw new Error('CSV 行数不足 (期望至少 11 行): ' + rows.length);
  }
  
  // === 1. 提取 header metadata (前 7 行) ===
  const meta = {};
  for (let i = 0; i < 7; i++) {
    const r = rows[i] || [];
    if (r.length >= 2 && r[0]) {
      meta[r[0].trim()] = (r[1] || '').trim();
    }
  }
  
  const shipmentId = meta['货件编号'];
  const shipmentName = meta['货件名称'] || '';
  const destAddress = meta['配送地址'] || '';
  const totalBoxes = parseInt(meta['箱子数量'] || '0', 10);
  const totalSkus = parseInt(meta['SKU 数量'] || '0', 10);
  const totalItems = parseInt(meta['商品数量'] || '0', 10);
  
  if (!shipmentId) {
    throw new Error('CSV 缺少"货件编号" (第 2 行)');
  }
  
  // === 2. 从货件名称推 FBA 仓代码 ===
  // 例: "WB01-LTL-AMUS2026051114-1-IND9" → IND9
  // 例: "AMUS2026051114-4-SCK4" → SCK4
  let toFbaWarehouse = null;
  const fbaMatch = shipmentName.match(/-([A-Z]{3,4}\d{1,2})$/);
  if (fbaMatch) toFbaWarehouse = fbaMatch[1];
  
  // === 3. 提取 SKU 行 (从第 11 行开始, 0-indexed = 10) ===
  // 表头在第 10 行
  const headerRow = rows[9] || [];
  const colIndex = {};
  headerRow.forEach((h, i) => {
    if (h) colIndex[h.trim()] = i;
  });
  
  // 必需字段
  const required = ['SKU', 'ASIN', 'FNSKU', '每箱件数', '箱子总数', '商品总数', '箱号'];
  for (const f of required) {
    if (colIndex[f] === undefined) {
      throw new Error(`CSV 表头缺少必填列: "${f}"`);
    }
  }
  
  // 解析 SKU 行
  const items = [];
  for (let i = 10; i < rows.length; i++) {
    const r = rows[i] || [];
    if (!r[0] || r[0].startsWith('原厂') || r[0].startsWith('"')) continue;
    
    const sku = (r[colIndex['SKU']] || '').trim();
    if (!sku) continue;
    
    const boxField = (r[colIndex['箱号']] || '').trim();
    const boxNumbers = boxField.split(',').map(b => b.trim()).filter(Boolean);
    
    items.push({
      sku,
      productName: (r[colIndex['商品名称']] || '').trim().slice(0, 200),
      asin: (r[colIndex['ASIN']] || '').trim(),
      fnsku: (r[colIndex['FNSKU']] || '').trim(),
      boxQty: parseInt(r[colIndex['每箱件数']] || '0', 10),
      boxCount: parseInt(r[colIndex['箱子总数']] || '0', 10),
      itemCount: parseInt(r[colIndex['商品总数']] || '0', 10),
      // 包装尺寸 (可选)
      boxWeightLb: parseFloat(r[colIndex['包装箱重量(磅)']] || r[colIndex['包装箱重量(磅)']] || '0') || 0,
      boxLenIn: parseFloat(r[colIndex['箱子长度(英寸)']] || r[colIndex['箱子长度(英寸)']] || '0') || 0,
      boxWidIn: parseFloat(r[colIndex['箱子宽度(英寸)']] || r[colIndex['箱子宽度(英寸)']] || '0') || 0,
      boxHeiIn: parseFloat(r[colIndex['箱子高度(英寸)']] || r[colIndex['箱子高度(英寸)']] || '0') || 0,
      boxNumbers,
    });
  }
  
  // === 4. 校验 ===
  // 总箱数 = SUM(boxCount)
  const sumBoxes = items.reduce((a, x) => a + x.boxCount, 0);
  const sumItems = items.reduce((a, x) => a + x.itemCount, 0);
  if (sumBoxes !== totalBoxes) {
    // 警告但不抛 (亚马逊偶尔会有 1-2 箱差, 比如混合包装)
    console.warn(`[CSV ${shipmentId}] 箱数对账: header=${totalBoxes}, items 总和=${sumBoxes}`);
  }
  
  return {
    shipmentId,
    shipmentName,
    toFbaWarehouse,
    destAddress,
    totalBoxes,
    totalSkus,
    totalItems,
    items,
    // 校验信息
    _check: { sumBoxes, sumItems, headerTotalBoxes: totalBoxes, headerTotalItems: totalItems },
  };
}

/**
 * 校验箱号格式
 * 期望: {ShipmentID}U{6位数字}  例: FBA19DKH7HPSU000079
 */
export function validateBoxId(boxId, shipmentId) {
  const pattern = new RegExp(`^${shipmentId}U\\d{6}$`);
  return pattern.test(boxId);
}

/**
 * 提取所有箱号 → 货件号 索引
 * @param {Array} csvResults  parseAmazonShipmentCsv 结果数组
 * @returns {Map<boxId, shipmentId>}
 */
export function buildBoxIndex(csvResults) {
  const idx = new Map();
  for (const r of csvResults) {
    for (const item of r.items) {
      for (const b of item.boxNumbers) {
        if (idx.has(b)) {
          console.warn(`[buildBoxIndex] 重复箱号: ${b} (跨货件冲突)`);
        }
        idx.set(b, r.shipmentId);
      }
    }
  }
  return idx;
}
