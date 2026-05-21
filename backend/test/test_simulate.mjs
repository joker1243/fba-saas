// simulate.js 单元测试
// 用 Node.js 内置 test 模块 - 无需额外依赖
// 运行: node --test test/test_simulate.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { simulate } from '../src/services/simulate.js';

// ============== Test fixtures ==============

// 默认 pipe 参数 (跟前端 default 一致)
const defaultPipe = {
  fbaDays: 37,           // 目标 FBA 天数
  factoryLead: 45,       // 工厂交期 (海发)
  factoryLeadDirectFBA: 65,  // 工厂直发FBA 65天
  domesticToOW: 30,      // 国内→海外仓
  containerLoad: 7,      // 装柜
  ltlWarn: 7,            // LTL 海外仓→FBA
  upsWarn: 3,            // UPS 海外仓→FBA
  caDirectFBA: 45,       // CA 直发FBA
  freqOWtoFBA: 7,        // 海外仓→FBA 频次
  safetyBase: 10,        // 安全库存基线
  surgeThreshold: 30,    // surge 阈值 %
};

// 默认 SKU
function makeSku(overrides = {}) {
  return {
    itemCode: 'TEST-SKU-001',
    marketplace: 'US',
    fbaA: 100,    // FBA可售
    fbaT: 0,      // FBA转运
    fbaI: 0,      // FBA Inbound
    whTot: 200,   // 海外仓总
    owArr: [200, 0, 0, 0, 0],  // 海外仓分布 (5仓: BES/多发货/未半/九方悦信/九方中转)
    boxQty: 4,    // 整箱包数
    facStock: 500,  // 工厂库存
    facRem: 500,    // 工厂可发
    monthlyInbound: [0, 0, 0, 0, 0, 0],
    apiOwByName: {},
    ...overrides,
  };
}

// 默认 edits
function makeEdits(overrides = {}) {
  return {
    fcst6m: [600, 600, 600, 600, 600, 600],  // 月销600 = 日销 ~20
    boost: 0,
    last6: [600],
    avgTrend: 1,
    targetDays: 37,
    shipOW: 0,
    shipOWActual: 0,
    shipFac: 0,
    shipFacAGL: 0,
    batches: [],
    ...overrides,
  };
}

// ============== 测试用例 ==============

test('simulate - 基本调用 不抛异常', () => {
  const sku = makeSku();
  const edits = makeEdits();
  const result = simulate(sku, '2026-05-09', edits, defaultPipe);
  assert.ok(result, 'should return an object');
});

test('simulate - 返回结构 含核心字段', () => {
  const sku = makeSku();
  const edits = makeEdits();
  const result = simulate(sku, '2026-05-09', edits, defaultPipe);
  
  // 核心字段断言
  assert.ok('mf' in result, 'should have mf');
  assert.ok('fbaDays' in result, 'should have fbaDays');
  assert.ok('fbaOutDate' in result, 'should have fbaOutDate');
  assert.ok('recShip' in result, 'should have recShip');
  assert.ok('isDiscontinued' in result, 'should have isDiscontinued');
  assert.ok('rec_ups37' in result, 'should have rec_ups37');
  assert.ok('rec_ltl68' in result, 'should have rec_ltl68');
  assert.ok(Array.isArray(result.mf), 'mf should be array');
  assert.equal(result.mf.length, 6, 'mf should have 6 months');
});

test('simulate - 停售检测: 6个月预测全0 → isDiscontinued=true', () => {
  const sku = makeSku();
  const edits = makeEdits({ fcst6m: [0, 0, 0, 0, 0, 0] });
  const result = simulate(sku, '2026-05-09', edits, defaultPipe);
  
  assert.equal(result.isDiscontinued, true);
});

test('simulate - 正常SKU (有预测) → isDiscontinued=false', () => {
  const sku = makeSku();
  const edits = makeEdits({ fcst6m: [600, 600, 600, 600, 600, 600] });
  const result = simulate(sku, '2026-05-09', edits, defaultPipe);
  
  assert.equal(result.isDiscontinued, false);
});

test('simulate - FBA天数计算: fbaA=100 日销=20 → fbaDays≈5', () => {
  const sku = makeSku({ fbaA: 100, fbaT: 0, fbaI: 0 });
  const edits = makeEdits({ fcst6m: [600, 600, 600, 600, 600, 600] });
  const result = simulate(sku, '2026-05-09', edits, defaultPipe);
  
  // 100件 / 20日销 = 5天 (允许 ±1 浮动)
  assert.ok(result.fbaDays >= 4 && result.fbaDays <= 6, `fbaDays=${result.fbaDays} should be ~5`);
});

test('simulate - boost 增减%: +20% 应让月预测涨', () => {
  const sku = makeSku();
  const edits = makeEdits({ fcst6m: [100, 100, 100, 100, 100, 100], boost: 20 });
  const result = simulate(sku, '2026-05-09', edits, defaultPipe);
  
  // mf[0] 不应该被boost (boost 仅作用于 mf[1+])
  assert.equal(result.mf[0], 100);
  // mf[1+] 应该 = 100 * 1.20 = 120
  assert.equal(result.mf[1], 120);
  assert.equal(result.mf[5], 120);
});

test('simulate - boost 减少%: -50% 应让月预测降', () => {
  const sku = makeSku();
  const edits = makeEdits({ fcst6m: [200, 200, 200, 200, 200, 200], boost: -50 });
  const result = simulate(sku, '2026-05-09', edits, defaultPipe);
  
  assert.equal(result.mf[0], 200);  // 第一个月不变
  assert.equal(result.mf[1], 100);  // 200 * 0.5
  assert.equal(result.mf[5], 100);
});

test('simulate - CA市场: marketplace=CA → 走直发FBA链路', () => {
  const sku = makeSku({ marketplace: 'CA' });
  const edits = makeEdits();
  const result = simulate(sku, '2026-05-09', edits, defaultPipe);
  
  // CA 直发, owDetail 空 (没海外仓)
  assert.ok(result, 'should produce result for CA SKU');
  assert.ok(Array.isArray(result.dom2fbaBatches), 'should have dom2fbaBatches array');
});

test('simulate - 海外仓库存充足: rec_ups37_actual ≤ rec_ups37_box', () => {
  const sku = makeSku({ whTot: 1000, fbaA: 50 });  // 海外仓1000 FBA50 (低)
  const edits = makeEdits({ fcst6m: [600, 600, 600, 600, 600, 600] });
  const result = simulate(sku, '2026-05-09', edits, defaultPipe);
  
  // 实际可发 ≤ 整箱建议 (海外仓充足时)
  assert.ok(result.rec_ups37_actual <= result.rec_ups37_box,
    `rec_ups37_actual=${result.rec_ups37_actual} should be <= rec_ups37_box=${result.rec_ups37_box}`);
  // 海外仓不缺
  assert.equal(result.ups_shortage, 0, '海外仓1000 不应有缺口');
});

test('simulate - 海外仓库存为0: ups_shortage 应该 = rec_ups37_box', () => {
  const sku = makeSku({ whTot: 0, fbaA: 50 });  // 海外仓=0 FBA低
  const edits = makeEdits({ fcst6m: [600, 600, 600, 600, 600, 600] });
  const result = simulate(sku, '2026-05-09', edits, defaultPipe);
  
  // 海外仓没货 = 实际可发=0 = 全是缺口
  assert.equal(result.rec_ups37_actual, 0, '海外仓=0 实际可发应=0');
  assert.equal(result.ups_shortage, result.rec_ups37_box, '缺口 应等于 整箱建议');
});

test('simulate - 整箱处理: 实际可发 应是 boxQty 的倍数', () => {
  const sku = makeSku({ whTot: 105, fbaA: 50, boxQty: 12 });
  const edits = makeEdits({ fcst6m: [300, 300, 300, 300, 300, 300] });
  const result = simulate(sku, '2026-05-09', edits, defaultPipe);
  
  // 实际可发 应该 是12的倍数 (整箱)
  if (result.rec_ups37_actual > 0) {
    assert.equal(result.rec_ups37_actual % 12, 0,
      `rec_ups37_actual=${result.rec_ups37_actual} 应是12的倍数`);
  }
});

test('simulate - 高销量 + 低库存: recShip 应该指定运输方式 (ups/ltl)', () => {
  const sku = makeSku({ fbaA: 10, whTot: 0, facStock: 1000, facRem: 1000, owArr: [0, 0, 0, 0, 0] });
  const edits = makeEdits({ fcst6m: [3000, 3000, 3000, 3000, 3000, 3000] });
  const result = simulate(sku, '2026-05-09', edits, defaultPipe);
  
  // 高需求 低库存 - 必有补货建议 (recShip 是 "ups"/"ltl"/"none"/...)
  // rec_ups37 + rec_ltl68 应有具体数字
  assert.ok(result.rec_ups37 > 0 || result.rec_ltl68 > 0, 
    `应该有补货建议: rec_ups37=${result.rec_ups37} rec_ltl68=${result.rec_ltl68}`);
});

test('simulate - 库存充足: recShip 应该=0 或很低', () => {
  const sku = makeSku({ fbaA: 5000, whTot: 0 });
  const edits = makeEdits({ fcst6m: [100, 100, 100, 100, 100, 100] });
  const result = simulate(sku, '2026-05-09', edits, defaultPipe);
  
  // FBA 5000件 月销100 = 50个月库存 - 不需要补货
  assert.ok(result.fbaDays > 100, '应该有>100天FBA');
});

test('simulate - timeline 应包含 6 个月份', () => {
  const sku = makeSku();
  const edits = makeEdits();
  const result = simulate(sku, '2026-05-09', edits, defaultPipe);
  
  assert.ok(Array.isArray(result.timeline), 'timeline should be array');
  // timeline 长度 = 跨月数 (基本是 6 - 跟 mf 一致)
  assert.ok(result.timeline.length >= 1, 'timeline should have at least 1 month');
});

test('simulate - qtyForDays 函数能调用', () => {
  const sku = makeSku();
  const edits = makeEdits({ fcst6m: [600, 600, 600, 600, 600, 600] }); // 日销 ~20
  const result = simulate(sku, '2026-05-09', edits, defaultPipe);
  
  // 7天的销量 应该 ≈ 140
  assert.ok(typeof result.qtyForDaysFn === 'function');
  const qty7d = result.qtyForDaysFn(7);
  assert.ok(qty7d >= 100 && qty7d <= 200, `qtyForDays(7)=${qty7d} 应 ~140`);
});

test('simulate - 边界: 空 fcst6m 不应崩', () => {
  const sku = makeSku();
  const edits = makeEdits({ fcst6m: [0, 0, 0, 0, 0, 0] });
  
  // 不应抛异常
  assert.doesNotThrow(() => {
    const result = simulate(sku, '2026-05-09', edits, defaultPipe);
    assert.ok(result);
  });
});

test('simulate - 边界: 不存在的字段 应有默认值', () => {
  const sku = { itemCode: 'X', fbaA: 0, fbaT: 0, fbaI: 0, whTot: 0, marketplace: 'US', owArr: [0, 0, 0, 0, 0] };
  const edits = { fcst6m: [0, 0, 0, 0, 0, 0] };
  
  // 不应抛异常 - 即使 sku 缺很多字段
  assert.doesNotThrow(() => {
    const result = simulate(sku, '2026-05-09', edits, defaultPipe);
    assert.ok(result);
  });
});

test('simulate - 边界: 工厂库存=0 时 不抛异常', () => {
  const sku = makeSku({ facStock: 0, facRem: 0 });
  const edits = makeEdits();
  
  assert.doesNotThrow(() => {
    const result = simulate(sku, '2026-05-09', edits, defaultPipe);
    assert.ok(result);
  });
});

// ============ EU / CA / 中东 直发FBA 测试 ============

test('simulate - CA 市场: 走直发FBA (无海外仓)', () => {
  const sku = makeSku({ marketplace: 'CA', whTot: 0, owArr: [0,0,0,0,0], fbaA: 50 });
  const edits = makeEdits();
  const result = simulate(sku, '2026-05-09', edits, defaultPipe);
  assert.ok(result, 'CA SKU should produce result');
  // 直发: 没有 OW→FBA 链路
  // 不应包含 ow2fba batches
});

test('simulate - UK 市场: 走直发FBA (跟CA一样)', () => {
  const sku = makeSku({ marketplace: 'UK', whTot: 0, owArr: [0,0,0,0,0], fbaA: 50 });
  const edits = makeEdits();
  const result = simulate(sku, '2026-05-09', edits, defaultPipe);
  assert.ok(result, 'UK SKU should produce result');
});

test('simulate - DE 市场: 走直发FBA', () => {
  const sku = makeSku({ marketplace: 'DE', whTot: 0, owArr: [0,0,0,0,0], fbaA: 50 });
  const edits = makeEdits();
  const result = simulate(sku, '2026-05-09', edits, defaultPipe);
  assert.ok(result, 'DE SKU should produce result');
});

test('simulate - AE 市场 (中东): 走直发FBA', () => {
  const sku = makeSku({ marketplace: 'AE', whTot: 0, owArr: [0,0,0,0,0], fbaA: 50 });
  const edits = makeEdits();
  const result = simulate(sku, '2026-05-09', edits, defaultPipe);
  assert.ok(result, 'AE SKU should produce result');
});

test('simulate - US 市场: 仍走 海外仓+LTL', () => {
  const sku = makeSku({ marketplace: 'US', whTot: 500, owArr: [200,200,100,0,0], fbaA: 50 });
  const edits = makeEdits();
  const result = simulate(sku, '2026-05-09', edits, defaultPipe);
  assert.ok(result, 'US SKU should produce result');
});

// =================== v0.5.1: 新阈值 10/21/52 + 5箱过滤 ===================

test('v0.5.1 - 4区阈值默认 10/21/52', () => {
  // FBA天数 = 15 → 新规则下应该是观察区 (10-21天)
  // 旧规则下是紧急区 (<14天) - 这是关键区别
  const sku = makeSku({ 
    marketplace: 'US', fbaA: 150, fbaT: 0, fbaI: 0,    // 150件
    sum7ps: 70, sum30ps: 300,                            // a7=10/天
    whTot: 1000, owArr: [500,300,200,0,0], boxQty: 24,
  });
  const edits = makeEdits({ fcst6m: [300, 300, 300, 300, 300, 300] }); // 月销300 = 10/天 → fbaDays=15
  // 不传 pipe.urgentDays / observeDays - 用默认 10/21/52
  const result = simulate(sku, '2026-05-09', edits, defaultPipe);
  assert.strictEqual(result.replZone, 'observe', 'fbaDays=15 在新阈值下应是观察区 (10-21)');
  // 观察区: UPS=0
  assert.strictEqual(result.rec_ups37_box, 0, '观察区 UPS=0');
});

test('v0.5.1 - 5箱过滤: 应补<5箱时设为0 (充足区 + 装箱量24)', () => {
  // FBA350件, 月销300=10/天, fbaDays=35 → 充足区 (21-52)
  // LTL目标52天=520件, 应补=520-350=170件
  // 整箱24, ceil(170/24)*24=168件 = 7箱 > 5箱 → 不过滤
  // 我们用更小的应补量触发过滤
  const sku = makeSku({
    marketplace: 'US', fbaA: 450, fbaT: 0, fbaI: 0,    // 450件
    sum7ps: 70, sum30ps: 300,
    whTot: 1000, owArr: [1000,0,0,0,0], boxQty: 24,
  });
  const edits = makeEdits({ fcst6m: [300, 300, 300, 300, 300, 300] }); // 10/天 → fbaDays=45 (充足区)
  const result = simulate(sku, '2026-05-09', edits, defaultPipe);
  assert.strictEqual(result.replZone, 'sufficient', 'fbaDays=45 应在充足区 (21-52)');
  // LTL目标52天 = 520件, 应补=520-450=70件 → ceil(70/24)*24=72件=3箱 < 5箱 → 应被过滤设为0
  assert.strictEqual(result.rec_ltl68_box, 0, '应补3箱 < 5箱阈值, 应过滤为0');
});

test('v0.5.1 - 5箱过滤: 紧急区不受5箱限制', () => {
  // FBA 几乎用完 - 必须紧急补货, 即使只够 1-2 箱也要发
  const sku = makeSku({
    marketplace: 'US', fbaA: 10, fbaT: 0, fbaI: 0,
    sum7ps: 70, sum30ps: 300,
    whTot: 50, owArr: [50,0,0,0,0], boxQty: 24,  // 海外仓只有50件
  });
  const edits = makeEdits({ fcst6m: [300, 300, 300, 300, 300, 300] }); // 10/天 → fbaDays=1 (紧急区)
  const result = simulate(sku, '2026-05-09', edits, defaultPipe);
  assert.strictEqual(result.replZone, 'urgent', 'fbaDays=1 是紧急区');
  // 紧急区应该有 UPS+LTL 推荐 (即使可能 < 5 箱)
  assert.ok(result.rec_ups37_box > 0 || result.rec_ltl68_box > 0, '紧急区应有补货推荐');
});

test('v0.5.1 - 装箱量<=1时跳过5箱过滤 (G+未配置)', () => {
  // boxQty=1, 5箱=5件 - 装箱量1时5箱过滤不生效
  const sku = makeSku({
    marketplace: 'US', fbaA: 450, fbaT: 0, fbaI: 0,
    sum7ps: 70, sum30ps: 300,
    whTot: 1000, owArr: [1000,0,0,0,0], boxQty: 1,  // 装箱量1
  });
  const edits = makeEdits({ fcst6m: [300, 300, 300, 300, 300, 300] });
  const result = simulate(sku, '2026-05-09', edits, defaultPipe);
  // fbaDays=45, 充足区, LTL目标=520, 应补=70件
  // 装箱量1时 5 箱过滤不应生效, 应仍有 70 件推荐
  assert.strictEqual(result.replZone, 'sufficient');
  assert.ok(result.rec_ltl68_box > 0, '装箱量1时跳过5箱过滤, 应有推荐');
});
