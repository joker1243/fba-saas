// 单元测试: normalizer.normalizeRows
// 确保 G+ raw → baseRows 转换正确
import { test } from 'node:test';
import assert from 'node:assert';
import { normalizeRows } from '../src/services/normalizer.js';

// 默认 G+ 库存行 - 工厂
function makeFactoryRow(sku, available, country = 'CN') {
  return {
    sku, warehouseName: `优品-${country}`, warehouseCountry: country,
    warehouseType: 'SELF', availableQuantity: available || 0,
  };
}

// 默认 G+ 库存行 - FBA
function makeFbaRow(sku, available, inbound, country = 'US') {
  return {
    sku, warehouseName: `AQUAZON:${country}_FBA`, warehouseCountry: country,
    warehouseType: 'FBA', fbaWarehouse: true,
    availableQuantity: available || 0,
    inboundQuantity: inbound || 0,
  };
}

// 默认 G+ 库存行 - 海外仓
function makeOwRow(sku, whName, available, country = 'US') {
  return {
    sku, warehouseName: whName, warehouseCountry: country,
    warehouseType: 'SELF', availableQuantity: available || 0,
  };
}

// =================== 基础测试 ===================

test('normalizer - 单SKU 多仓 聚合', () => {
  const rows = normalizeRows([
    { ...makeFbaRow('SKU-1', 100, 20), brandName: 'TEST', productManagerAccountName: '张三' },
    makeOwRow('SKU-1', 'BESTPURE', 50),
    makeFactoryRow('SKU-1', 200),
  ], '2026-05-11', {}, {'张三': 1});
  
  assert.strictEqual(rows.length, 1, '聚合成1个 SKU');
  const r = rows[0];
  assert.strictEqual(r.itemCode, 'SKU-1');
  assert.strictEqual(r.owner, '张三');
  assert.strictEqual(r.ownerId, 1);
  assert.strictEqual(r.fbaA, 100);
  assert.strictEqual(r.fbaT, 20);
  assert.strictEqual(r.whTot, 50);
  assert.strictEqual(r.apiOwByName['BESTPURE'], 50);
});

test('normalizer - marketplace 推断 (从 warehouseCountry)', () => {
  const rows = normalizeRows([
    { ...makeFbaRow('SKU-CA', 30, 0, 'CA') },
    makeFactoryRow('SKU-CA', 100),
  ], '2026-05-11', {}, {});
  assert.strictEqual(rows[0].marketplace, 'CA');
});

test('normalizer - 数据守卫: CA SKU 出现海外仓 - owDataAnomaly 标记', () => {
  const rows = normalizeRows([
    { ...makeFbaRow('SKU-CA-ANO', 10, 0, 'CA') },
    makeOwRow('SKU-CA-ANO', 'BESTPURE', 50),  // 不该有
  ], '2026-05-11', {}, {});
  
  assert.ok(rows[0].owDataAnomaly, '应有 owDataAnomaly');
  assert.strictEqual(rows[0].owDataAnomaly.marketplace, 'CA');
  assert.strictEqual(rows[0].owDataAnomaly.whTot, 50);
  assert.deepStrictEqual(rows[0].owDataAnomaly.warehouses, ['BESTPURE']);
});

test('normalizer - 数据守卫: US SKU 有海外仓 - 正常 (无 anomaly)', () => {
  const rows = normalizeRows([
    { ...makeFbaRow('SKU-US', 100, 20, 'US') },
    makeOwRow('SKU-US', 'BESTPURE', 50),
  ], '2026-05-11', {}, {});
  assert.strictEqual(rows[0].owDataAnomaly, null);
});

test('normalizer - 直发FBA市场 (UK/DE/AE): 应识别', () => {
  const skus = ['UK', 'DE', 'FR', 'AE', 'SA', 'MX'];
  skus.forEach((mk) => {
    const rows = normalizeRows([
      { ...makeFbaRow(`SKU-${mk}`, 30, 0, mk) },
      makeOwRow(`SKU-${mk}`, 'BESTPURE', 50),  // 不该有 - 触发守卫
    ], '2026-05-11', {}, {});
    assert.ok(rows[0].owDataAnomaly, `${mk} 市场应该触发守卫`);
  });
});

test('normalizer - 负责人映射: jiajiaAccountName 优先', () => {
  // 已通过 owner 测试 在第1个 test 验证过
  const rows = normalizeRows([
    { ...makeFbaRow('SKU-X', 10, 0), productManagerAccountName: '王五' },
  ], '2026-05-11', {}, { '王五': 99 });
  assert.strictEqual(rows[0].ownerId, 99);
});

test('normalizer - 销量 max(各仓) 而非累加', () => {
  // G+ 同SKU 各FBA仓 销量应该一样 - 取 max 防止脏数据
  const rows = normalizeRows([
    { sku: 'S', warehouseName: 'FBA1', warehouseType: 'FBA', fbaWarehouse: true, availableQuantity: 10, sum30ps: 100 },
    { sku: 'S', warehouseName: 'FBA2', warehouseType: 'FBA', fbaWarehouse: true, availableQuantity: 5, sum30ps: 100 },
  ], '2026-05-11', {}, {});
  assert.strictEqual(rows[0].sum30ps, 100, '不应该累加成 200');
  assert.strictEqual(rows[0].fbaA, 15, '库存累加');
});

test('normalizer - 空 apiRows - 返回空数组', () => {
  const rows = normalizeRows([], '2026-05-11', {}, {});
  assert.strictEqual(rows.length, 0);
});

test('normalizer - SKU 无任何仓 - 跳过 (不在 rows)', () => {
  const rows = normalizeRows([
    { sku: '' },  // 没 sku
    { sku: null },
  ], '2026-05-11', {}, {});
  assert.strictEqual(rows.length, 0);
});

test('normalizer - 调拨在途 transferBatches 关联', () => {
  const rows = normalizeRows([
    { ...makeFbaRow('SKU-T', 10, 0) },
  ], '2026-05-11', {}, {}, [
    { 
      code: 'TF001', status: 'on_the_way', statusName: '运输中',
      warehouseName: '优品-CN', cnWarehouse: true,
      arrivalWarehouseName: 'AQUAZON:US_FBA', fbaArrivalWarehouseFlag: true,
      detail: [{ product: 'SKU-T', quantity: 100, inboundQuantity: 20, memo: 'HT-2024-001' }],
    },
  ], [], [], [], []);
  
  assert.strictEqual(rows[0].transferBatches.length, 1);
  const tb = rows[0].transferBatches[0];
  assert.strictEqual(tb.type, 'dom2fba');
  assert.strictEqual(tb.qty, 80);  // 100 - 20
  assert.strictEqual(tb.code, 'TF001');
  assert.strictEqual(tb.contractNo, 'HT-2024-001');  // memo
});

// =================== whClassMap 覆盖兜底测试 (修复 cron 严重 bug 的回归保护) ===================
// 背景: cron.js 之前写死 {} 给 normalizer, 导致 settings 配置的 transit/rma 永远不生效
// 这组测试保证: whClassMap 一旦传入, 必须覆盖字符串兜底规则

test('whClassMap - transit 类型仓被识别 - 不算 wh_tot, 进 apiTransitByName', () => {
  // 仓名"中转仓"会让兜底把它当 overseas, 但 whClassMap 强制 transit
  const whClassMap = {
    'AQUAZON-中转仓': { type: 'transit' },
  };
  const rows = normalizeRows([
    makeOwRow('SKU-T', 'AQUAZON-中转仓', 4740, 'US'),
    makeOwRow('SKU-T', '未半-AMZ', 1000, 'US'),
  ], '2026-05-12', whClassMap, {});
  
  const r = rows[0];
  assert.strictEqual(r.whTot, 1000, 'transit 仓不算 wh_tot');
  assert.strictEqual(r.apiOwByName['未半-AMZ'], 1000);
  assert.strictEqual(r.apiOwByName['AQUAZON-中转仓'], undefined, 'transit 仓不进 apiOwByName 主体');
  assert.strictEqual(r.apiTransitByName['AQUAZON-中转仓'], 4740, 'transit 仓进 apiTransitByName');
});

test('whClassMap - rma 类型仓被识别 - 完全跳过', () => {
  const whClassMap = {
    'BP-AQ-RMA仓': { type: 'rma' },
  };
  const rows = normalizeRows([
    makeOwRow('SKU-R', 'BP-AQ-RMA仓', 999, 'US'),
    makeOwRow('SKU-R', '九方-AMZ', 500, 'US'),
  ], '2026-05-12', whClassMap, {});
  
  const r = rows[0];
  assert.strictEqual(r.whTot, 500, 'rma 仓完全跳过 - 不算任何库存');
  assert.strictEqual(r.apiOwByName['BP-AQ-RMA仓'], undefined, 'rma 仓不出现在 apiOwByName');
  assert.strictEqual(r.apiTransitByName['BP-AQ-RMA仓'], undefined, 'rma 仓不出现在 apiTransitByName');
});

test('v0.4.5.1 回退: 字符串兜底已移除 - 中转仓没在 whClassMap 就被当海外仓', () => {
  // 业务规则: 中转仓库存 = 国内直发FBA 在途 (不是不算)
  // v0.4.5 曾把"中转"字样自动归 transit (不算 wh_tot), 已回退
  // 目前: 没在 whClassMap 配置的中转仓走 country 兜底
  const rows = normalizeRows([
    makeOwRow('SKU-OLD', 'AQUAZON-中转仓', 4740, 'US'),
  ], '2026-05-12', {}, {});  // 没 whClassMap
  
  const r = rows[0];
  assert.strictEqual(r.whTot, 4740, '没在 whClassMap → country=US → overseas → 算 wh_tot');
});

test('v0.4.5.1 回退: settings 配的 transit 仓仍按 transit 处理 (兼容旧逻辑)', () => {
  // 业务方在 settings 标了 transit, 暂时还按"不算可用"处理
  // v0.4.6 会把这部分改成 dom2fba 在途
  const whClassMap = {
    'BESTPURE-HK-中转仓': { type: 'transit' },
  };
  const rows = normalizeRows([
    makeOwRow('SKU-EDGE', 'BESTPURE-HK-中转仓', 100, 'HK'),
  ], '2026-05-12', whClassMap, {});
  
  const r = rows[0];
  assert.strictEqual(r.whTot, 0, 'settings transit 仍不算 wh_tot (v0.4.6 会改)');
  assert.strictEqual(r.apiTransitByName['BESTPURE-HK-中转仓'], 100, '进 apiTransitByName');
});

test('whClassMap 覆盖兜底 - 仓名含 _FBA 但配置成 overseas, 以配置为准', () => {
  // 边缘场景: 配置 vs 字符串兜底 矛盾时, 配置优先
  const whClassMap = {
    'AQUAZON:US_FBA': { type: 'overseas' },  // 故意配错(实际是 FBA), 测试覆盖优先级
  };
  const rows = normalizeRows([
    { sku: 'SKU-X', warehouseName: 'AQUAZON:US_FBA', warehouseCountry: 'US',
      warehouseType: 'FBA', fbaWarehouse: true, availableQuantity: 100 },
  ], '2026-05-12', whClassMap, {});
  
  const r = rows[0];
  assert.strictEqual(r.fbaA, 0, 'whClassMap 强制 overseas → 不进 fbaA');
  assert.strictEqual(r.whTot, 100, 'whClassMap 强制 overseas → 进 wh_tot');
});

test('whClassMap - supplier 类型仓被识别 - 进 facStock', () => {
  // 海外国家仓 但 whClassMap 强制 supplier (例: 某些自营仓在 G+ 标 country=US 但业务上算工厂)
  const whClassMap = {
    '优品-US': { type: 'supplier' },
  };
  const rows = normalizeRows([
    makeOwRow('SKU-S', '优品-US', 800, 'US'),
  ], '2026-05-12', whClassMap, {});
  
  const r = rows[0];
  assert.strictEqual(r.facRem, 800, 'whClassMap supplier → facRem');
  assert.strictEqual(r.whTot, 0, 'supplier 不算 wh_tot');
});


// =================== v0.4.6: transit_dom2fba 类型 (国内直发FBA 中转仓) ===================
// 业务规则: BESTPURE-HK-中转仓 (LEJING店铺欧洲市场) / BESTPURE-CA-中转仓 (CA市场)
// 这两个仓的库存是国内直发FBA 在途, 算可用
// 其他中转仓 (报关清关用) 保持 transit, 不算可用

test('v0.4.6 - transit_dom2fba 类型仓 库存进 dom2fbaTransit (算可用)', () => {
  const whClassMap = {
    'BESTPURE-HK-中转仓': { type: 'transit_dom2fba' },
    'BESTPURE-CA-中转仓': { type: 'transit_dom2fba' },
  };
  const rows = normalizeRows([
    makeOwRow('SKU-D2F', 'BESTPURE-HK-中转仓', 1000, 'HK'),
    makeOwRow('SKU-D2F', 'BESTPURE-CA-中转仓', 200, 'CA'),
  ], '2026-05-12', whClassMap, {});
  
  const r = rows[0];
  assert.strictEqual(r.dom2fbaTransitTotal, 1200, '两仓累加');
  assert.strictEqual(r.dom2fbaTransitByName['BESTPURE-HK-中转仓'], 1000);
  assert.strictEqual(r.dom2fbaTransitByName['BESTPURE-CA-中转仓'], 200);
  assert.strictEqual(r.whTot, 0, 'dom2fbaTransit 不算 wh_tot');
  assert.deepStrictEqual(r.apiTransitByName, {}, '不进 apiTransitByName (那是清关用 transit)');
});

test('v0.4.6 - transit_dom2fba 和 transit 同时存在 - 互不干扰', () => {
  const whClassMap = {
    'BESTPURE-HK-中转仓': { type: 'transit_dom2fba' },  // 算可用
    'AQUAZON-中转仓':     { type: 'transit' },           // 不算可用
  };
  const rows = normalizeRows([
    makeOwRow('SKU-MIX', 'BESTPURE-HK-中转仓', 500, 'HK'),
    makeOwRow('SKU-MIX', 'AQUAZON-中转仓', 1000, 'US'),
    makeOwRow('SKU-MIX', '未半-AMZ', 300, 'US'),  // 真海外仓
  ], '2026-05-12', whClassMap, {});
  
  const r = rows[0];
  assert.strictEqual(r.dom2fbaTransitTotal, 500, '只有 transit_dom2fba 进');
  assert.strictEqual(r.apiTransitByName['AQUAZON-中转仓'], 1000, 'transit 进 apiTransitByName');
  assert.strictEqual(r.whTot, 300, '只算真海外仓');
});

test('v0.4.6 - transit_dom2fba 同时有 available 和 inbound', () => {
  const whClassMap = { 'BESTPURE-HK-中转仓': { type: 'transit_dom2fba' } };
  const rows = normalizeRows([
    { sku: 'SKU-BOTH', warehouseName: 'BESTPURE-HK-中转仓',
      warehouseCountry: 'HK', warehouseType: 'SELF',
      availableQuantity: 800, inboundQuantity: 200 },  // 在中转仓800 + 还在去中转仓途中200
  ], '2026-05-12', whClassMap, {});
  
  const r = rows[0];
  assert.strictEqual(r.dom2fbaTransitTotal, 1000, 'available + inbound 都算');
});

test('v0.4.6 - 没在 whClassMap 配 transit_dom2fba - 仍走兜底 (不算 dom2fba 在途)', () => {
  // 业务方必须主动在 settings 标记, 否则走默认逻辑
  const rows = normalizeRows([
    makeOwRow('SKU-NOMAP', 'BESTPURE-HK-中转仓', 1000, 'HK'),  // 没在 whClassMap
  ], '2026-05-12', {}, {});  // 空 whClassMap
  
  const r = rows[0];
  // country=HK 不是 CN, 走 overseas 兜底
  assert.strictEqual(r.dom2fbaTransitTotal, 0, '没标记不会自动归 dom2fba 在途');
  assert.strictEqual(r.whTot, 1000, '兜底 overseas 算 wh_tot');
});

// =================== v0.4.8: 销量按市场拆 (UK / EU / SA / AE) ===================
// 业务规则: LEJING 店铺 SKU 在 4 个仓 (UK / EU 泛欧 / SA / AE) - 销量需分开看
// G+ 数据限制: EU 泛欧仓服务 BE/DE/FR/ES/IT/NL/SE/TR/PL/IE 10 国, 销量只返合计

test('v0.4.8 - 销量按市场分桶 (UK/EU/SA/AE)', () => {
  const sku = 'POL-PLF-INTA-6PACK';
  // 4 个 FBA 仓, 不同 country
  const fbaInv = [
    { sku, warehouseName: 'LEJING:UK_FBA', warehouseCountry: 'UK',
      availableQty: 548, inboundTotal: 192, unitsOrdered7Days: 30, unitsOrdered30Days: 130 },
    { sku, warehouseName: 'LEJING:EU_FBA', warehouseCountry: 'EU',
      availableQty: 1046, inboundTotal: 1324, unitsOrdered7Days: 60, unitsOrdered30Days: 270 },
    { sku, warehouseName: 'LEJING:SA_FBA', warehouseCountry: 'SA',
      availableQty: 233, inboundTotal: 234, unitsOrdered7Days: 8, unitsOrdered30Days: 35 },
    { sku, warehouseName: 'LEJING:AE_FBA', warehouseCountry: 'AE',
      availableQty: 233, inboundTotal: 234, unitsOrdered7Days: 2, unitsOrdered30Days: 15 },
  ];
  const rows = normalizeRows(
    [{ sku, warehouseName: 'LEJING:SA_FBA', warehouseCountry: 'SA', availableQty: 233, inbound: 234 }],
    '2026-05-13', {}, {}, [], [], [], fbaInv
  );
  const r = rows[0];
  // 验证: 4 个市场都进 salesByCountry
  assert.strictEqual(r.salesByCountry.UK.ord7, 30, 'UK 7日销量');
  assert.strictEqual(r.salesByCountry.EU.ord7, 60, 'EU 7日销量 (10国合计)');
  assert.strictEqual(r.salesByCountry.SA.ord7, 8, 'SA 7日销量');
  assert.strictEqual(r.salesByCountry.AE.ord7, 2, 'AE 7日销量');
  // 整体仍然累加正确
  assert.strictEqual(r.sum7ps, 100, '整体 sum7ps 不变 (30+60+8+2)');
});

test('v0.4.8 - DE/FR/IT/ES 等泛欧国家都归 EU 桶', () => {
  // G+ 实测: EU 泛欧仓 country 可能是 "EU", 但 listing 站点是 DE/FR/IT/ES 等
  // 假设某些 SKU G+ 直接返了 country=DE 的行 (理论上不应该但要兼容)
  const sku = 'TEST-EU-MULTI';
  const fbaInv = [
    { sku, warehouseName: 'LEJING:EU_FBA', warehouseCountry: 'DE',
      availableQty: 100, inboundTotal: 50, unitsOrdered7Days: 20, unitsOrdered30Days: 80 },
    { sku, warehouseName: 'LEJING:EU_FBA', warehouseCountry: 'FR',
      availableQty: 80, inboundTotal: 30, unitsOrdered7Days: 15, unitsOrdered30Days: 60 },
    { sku, warehouseName: 'LEJING:UK_FBA', warehouseCountry: 'UK',
      availableQty: 50, inboundTotal: 20, unitsOrdered7Days: 10, unitsOrdered30Days: 40 },
  ];
  const rows = normalizeRows(
    [{ sku, warehouseName: 'LEJING:EU_FBA', warehouseCountry: 'EU', availableQty: 100, inbound: 50 }],
    '2026-05-13', {}, {}, [], [], [], fbaInv
  );
  const r = rows[0];
  // DE + FR 都归 EU 桶
  assert.strictEqual(r.salesByCountry.EU.ord7, 35, 'EU 合并 DE+FR (20+15)');
  assert.strictEqual(r.salesByCountry.UK.ord7, 10, 'UK 独立');
});

test('v0.4.8 - 单市场 SKU 不影响 (US/CA)', () => {
  const sku = 'US-ONLY-SKU';
  const fbaInv = [
    { sku, warehouseName: 'AMZ:US_FBA', warehouseCountry: 'US',
      availableQty: 1000, inboundTotal: 500, unitsOrdered7Days: 100, unitsOrdered30Days: 400 },
  ];
  const rows = normalizeRows(
    [{ sku, warehouseName: 'AMZ:US_FBA', warehouseCountry: 'US', availableQty: 1000, inbound: 500 }],
    '2026-05-13', {}, {}, [], [], [], fbaInv
  );
  const r = rows[0];
  // US 单市场: 只有 1 个 country key
  assert.strictEqual(Object.keys(r.salesByCountry).length, 1);
  assert.strictEqual(r.salesByCountry.US.ord7, 100);
});

test('v0.4.8 - 库存按市场拆 invByCountry (v0.6.0 修复: inbound=路上, 不含 receiving+working)', () => {
  const sku = 'POL-INV-TEST';
  const fbaInv = [
    { sku, warehouseCountry: 'UK', availableQty: 548, inboundTotal: 192,
      workingQuantity: 50, receivingQuantity: 10, unitsOrdered7Days: 0, unitsOrdered30Days: 0 },
    { sku, warehouseCountry: 'EU', availableQty: 1046, inboundTotal: 1324,
      workingQuantity: 200, receivingQuantity: 30, unitsOrdered7Days: 0, unitsOrdered30Days: 0 },
  ];
  const rows = normalizeRows(
    [{ sku, warehouseName: 'LEJING:UK_FBA', warehouseCountry: 'UK', availableQty: 548, inbound: 192 }],
    '2026-05-13', {}, {}, [], [], [], fbaInv
  );
  const r = rows[0];
  assert.strictEqual(r.invByCountry.UK.available, 548);
  // v0.6.0 修复: inbound = inboundTotal - working - receiving = 192 - 50 - 10 = 132 (路上的)
  assert.strictEqual(r.invByCountry.UK.inbound, 132, 'inbound 只算路上的');
  assert.strictEqual(r.invByCountry.UK.inboundWorking, 50);
  assert.strictEqual(r.invByCountry.UK.inboundReceiving, 10);
  assert.strictEqual(r.invByCountry.EU.available, 1046);
  // EU: 1324 - 200 - 30 = 1094
  assert.strictEqual(r.invByCountry.EU.inbound, 1094, 'inbound 只算路上的');
});

// =================== v0.4.9: salesAnalysis 主源切换 + 5时段销量 ===================

test('v0.4.9 - salesByRange 输出 5 时段销量数据', () => {
  const sku = 'TEST-MULTI-MARKET';
  const fbaInv = [
    { sku, warehouseCountry: 'UK', unitsOrdered7Days: 50, unitsOrdered30Days: 200 },
  ];
  const saRows7d = [
    { sku, marketName: 'LEJING:UK', countryName: 'UK', unitsOrdered: 70, orders: 60 },
    { sku, marketName: 'LEJING:DE', countryName: 'DE', unitsOrdered: 40, orders: 35 }, // 应合并 EU
  ];
  const saRows30d = [
    { sku, marketName: 'LEJING:UK', countryName: 'UK', unitsOrdered: 300, orders: 250 },
  ];
  
  const rows = normalizeRows(
    [{ sku, warehouseName: 'LEJING:UK_FBA', warehouseCountry: 'UK', availableQty: 100 }],
    '2026-05-13', {}, {}, [], [], [], fbaInv, [],
    { last7d: saRows7d, last14d: [], last30d: saRows30d, lastWeek: [], thisMonth: [] }
  );
  const r = rows[0];
  
  // salesByRange 字段存在
  assert.ok(r.salesByRange, 'salesByRange 应该存在');
  assert.strictEqual(r.salesByRange.last7d.sum, 110, 'last7d sum = 70+40');
  assert.strictEqual(r.salesByRange.last7d.ps, 110/7, 'last7d ps = sum/7');
  assert.strictEqual(r.salesByRange.last30d.sum, 300, 'last30d sum = 300');
  assert.strictEqual(r.salesByRange.last30d.ps, 10, 'last30d ps = 300/30');
  assert.strictEqual(r.salesByRange.last14d.sum, 0, 'last14d 无数据 sum=0');
});

test('v0.4.9 - salesAnalysis 主源覆盖 sum7ps (即使 unitsOrdered=0 也覆盖)', () => {
  const sku = 'TEST-OVERRIDE';
  // V2 有销量数据
  const fbaInv = [
    { sku, warehouseCountry: 'US', unitsOrdered7Days: 100, unitsOrdered30Days: 400 },
  ];
  // salesAnalysis 返回 0 (业务方说不兜底 V2)
  const saRows = [
    { sku, marketName: 'AQUAZON:US', countryName: 'US', unitsOrdered: 0 },
  ];
  
  const rows = normalizeRows(
    [{ sku, warehouseName: 'AQUAZON:US_FBA', warehouseCountry: 'US', availableQty: 50 }],
    '2026-05-13', {}, {}, [], [], [], fbaInv, [],
    { last7d: saRows, last14d: [], last30d: [], lastWeek: [], thisMonth: [] }
  );
  const r = rows[0];
  
  // salesAnalysis 主源覆盖 (即使 0 也信)
  assert.strictEqual(r.sum7ps, 0, 'salesAnalysis 0 覆盖 V2 的 100');
  assert.strictEqual(r.salesByRange.last7d.sum, 0);
});

test('v0.4.9 - 无 salesAnalysisByRange 时仍走 V2 (向后兼容)', () => {
  const sku = 'TEST-FALLBACK';
  const fbaInv = [
    { sku, warehouseCountry: 'US', unitsOrdered7Days: 100, unitsOrdered30Days: 400 },
  ];
  
  // 第10个参数不传 - 旧行为
  const rows = normalizeRows(
    [{ sku, warehouseName: 'AQUAZON:US_FBA', warehouseCountry: 'US', availableQty: 50 }],
    '2026-05-13', {}, {}, [], [], [], fbaInv, []
    // 注意没传 salesAnalysisByRange
  );
  const r = rows[0];
  
  assert.strictEqual(r.sum7ps, 100, '走 V2 数据');
  assert.strictEqual(r.salesByRange, null, 'salesByRange 应该是 null (向后兼容)');
});

test('v0.4.9 - salesByRange EU 多国合并 (BE/DE/FR... → EU)', () => {
  const sku = 'TEST-EU-MERGE';
  const saRows = [
    { sku, marketName: 'LEJING:DE', countryName: 'DE', unitsOrdered: 20 },
    { sku, marketName: 'LEJING:FR', countryName: 'FR', unitsOrdered: 15 },
    { sku, marketName: 'LEJING:IT', countryName: 'IT', unitsOrdered: 10 },
    { sku, marketName: 'LEJING:UK', countryName: 'UK', unitsOrdered: 30 }, // UK 不合并
  ];
  
  const rows = normalizeRows(
    [{ sku, warehouseName: 'LEJING:EU_FBA', warehouseCountry: 'EU', availableQty: 100 }],
    '2026-05-13', {}, {}, [], [], [], [], [],
    { last7d: saRows, last14d: [], last30d: [], lastWeek: [], thisMonth: [] }
  );
  const r = rows[0];
  
  assert.strictEqual(r.salesByRange.last7d.salesByCountry.EU.ord, 45, 'EU 合并 = 20+15+10');
  assert.strictEqual(r.salesByRange.last7d.salesByCountry.UK.ord, 30, 'UK 独立');
  assert.strictEqual(r.salesByRange.last7d.sum, 75);
});
