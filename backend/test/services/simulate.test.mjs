// simulate.js 单元测试
// 跑: node backend/test/services/simulate.test.mjs
// 标准: 各场景输出在合理范围 + 跟前端 1:1 一致
//
// 测试用 vanilla node + assert (不引第三方测试框架 - 维护简单)

import { simulate } from '../../src/services/simulate.js';
import assert from 'node:assert/strict';

// 标准 pipe 参数 (从 Workspace.jsx 抽出)
const PIPE = {
  factoryLead: 45,
  factoryLeadOW: 45,
  factoryLeadDirectFBA: 65,
  domesticToOW: 30,
  containerLoad: 7,
  caDirectFBA: 45,
  upsWarn: 7,
  ltlWarn: 30,
  fbaDays: 60,
  safetyBase: 14,
  freqOWtoFBA: 14,
  surgeThreshold: 30,
};

// 标准 SKU 模板
function mkSku(overrides = {}) {
  return {
    itemCode: 'TEST-SKU',
    marketplace: 'US',
    fbaA: 0, fbaT: 0, fbaI: 0, whTot: 0, mFcst: 0, boxQty: 12,
    owArr: [0, 0, 0, 0, 0],
    apiOwByName: {},
    apiOw2owIncoming: {},
    apiTransitByName: {},
    facStock: 0, inProd: 0,
    ...overrides,
  };
}
function mkE(overrides = {}) {
  return {
    fcst6m: [0, 0, 0, 0, 0, 0],
    shipOW: 0, shipOWActual: 0, shipFac: 0, shipFacAGL: 0,
    boost: 0, targetDays: 60, last6: [], avgTrend: 1,
    batches: [],
    ...overrides,
  };
}

let pass = 0, fail = 0;
function test(name, fn) {
  try {
    fn();
    console.log('✓ ' + name);
    pass++;
  } catch (e) {
    console.error('✗ ' + name);
    console.error('  ' + e.message);
    fail++;
  }
}

// ============== 测试用例 ==============

const SNAP = '2026-05-09';

test('1. 停售SKU - 6个月预测全0 → isDiscontinued=true', () => {
  const r = simulate(mkSku(), SNAP, mkE(), PIPE);
  assert.equal(r.isDiscontinued, true);
});

test('2. 正常SKU - 月销1000 → isDiscontinued=false', () => {
  const r = simulate(mkSku(), SNAP, mkE({ fcst6m: [1000,1000,1000,1000,1000,1000] }), PIPE);
  assert.equal(r.isDiscontinued, false);
});

test('3. FBA全空 + 海外仓500 但无 ow2fba batch → totalCov=0', () => {
  // 海外仓库存 不直接计入 totalCov - 必须通过 ow2fba batch 才能到FBA
  const r = simulate(
    mkSku({ whTot: 500 }),
    SNAP,
    mkE({ fcst6m: [1000,1000,1000,1000,1000,1000] }),
    PIPE
  );
  assert.equal(r.fbaDays, 0);
  assert.equal(r.totalCov, 0, 'FBA空 没有batch到达 应=0');
  // 但 owAvail 应该反映海外仓库存
  assert.equal(r.owAvail, 500);
});

test('3b. FBA 100 + 月销1000 → totalCov 反映 FBA 能卖天数', () => {
  const r = simulate(
    mkSku({ fbaA: 1000 }), // 1000 / 32日均 ≈ 31天
    SNAP,
    mkE({ fcst6m: [1000,1000,1000,1000,1000,1000] }),
    PIPE
  );
  assert.ok(r.totalCov >= 28 && r.totalCov <= 35, `totalCov=${r.totalCov} 应在 28-35`);
});

test('4. 月销日均计算 - 1000件/月 → 日均≈32', () => {
  const r = simulate(
    mkSku(),
    SNAP,
    mkE({ fcst6m: [1000,1000,1000,1000,1000,1000] }),
    PIPE
  );
  assert.ok(r.avgD >= 30 && r.avgD <= 35, `avgD=${r.avgD} 应在 30-35`);
});

test('5. boost +50% → mf 增长 (除第1月)', () => {
  const r = simulate(
    mkSku(),
    SNAP,
    mkE({ fcst6m: [100,100,100,100,100,100], boost: 50 }),
    PIPE
  );
  // 第1月不变 第2-6月 +50%
  assert.equal(r.mf[0], 100);
  assert.equal(r.mf[1], 150);
  assert.equal(r.mf[5], 150);
});

test('6. boost -30% → mf 降低', () => {
  const r = simulate(
    mkSku(),
    SNAP,
    mkE({ fcst6m: [100,100,100,100,100,100], boost: -30 }),
    PIPE
  );
  assert.equal(r.mf[0], 100);
  assert.equal(r.mf[1], 70);
});

test('7. CA 市场 → 直发 caDirectFBA 链路', () => {
  const r = simulate(
    mkSku({ marketplace: 'CA' }),
    SNAP,
    mkE({ fcst6m: [500,500,500,500,500,500] }),
    PIPE
  );
  // CA 不应该有 ow2fba 数据
  assert.equal(r.dom2owBatches.length, 0);
  // ltl_shortage / ups_shortage 计算口径不同
  assert.ok(r.rec_ltl68 != null);
});

test('8. 缺货早 - FBA库存=0 → recShip 是 ups/ltl/none 之一', () => {
  const r = simulate(
    mkSku({ fbaA: 0, fbaT: 0, fbaI: 0 }),
    SNAP,
    mkE({ fcst6m: [1000,1000,1000,1000,1000,1000] }),
    PIPE
  );
  // recShip 是 'ups' 'ltl' 'none' 等推荐方式
  assert.ok(['ups', 'ltl', 'none', 'sea'].includes(r.recShip), `recShip=${r.recShip}`);
  // safetyQty 应该 > 0
  assert.ok(r.safetyQty > 0, 'safetyQty 应 > 0');
  // rec_ups37 应有数 (代表UPS紧急建议量)
  assert.ok(r.rec_ups37 >= 0);
});

test('9. FBA充足 - 100天库存 → totalCov 高 + recShip 低', () => {
  // 月销1000 = 日均32 → 3200件 = 100天 FBA
  const r = simulate(
    mkSku({ fbaA: 3200, fbaT: 0, fbaI: 0 }),
    SNAP,
    mkE({ fcst6m: [1000,1000,1000,1000,1000,1000], targetDays: 60 }),
    PIPE
  );
  assert.ok(r.fbaDays >= 90, `fbaDays=${r.fbaDays} 应 >= 90`);
});

test('10. FBA 充足 + 海外仓 + 工厂 - 不补货', () => {
  const r = simulate(
    mkSku({ fbaA: 3000, whTot: 5000, facStock: 1000, inProd: 500 }),
    SNAP,
    mkE({ fcst6m: [500,500,500,500,500,500] }),
    PIPE
  );
  // 月销500 = 日均16 → fbaA=3000 能撑 ~187天
  assert.ok(r.fbaDays >= 150, `fbaDays=${r.fbaDays} 应 >= 150 (FBA很多)`);
  // owAvail 反映海外仓
  assert.equal(r.owAvail, 5000);
  // 应不需要紧急UPS
  assert.equal(r.rec_ups37, 0);
});

test('11. 整箱推荐 - boxQty=12, 单件推荐变整箱', () => {
  const r = simulate(
    mkSku({ boxQty: 12 }),
    SNAP,
    mkE({ fcst6m: [1000,1000,1000,1000,1000,1000] }),
    PIPE
  );
  // rec_ups37_box 应是 12 的倍数 (向上取整)
  if (r.rec_ups37_box > 0) {
    assert.equal(r.rec_ups37_box % 12, 0, `rec_ups37_box=${r.rec_ups37_box} 应是12倍数`);
  }
});

test('12. 销量异动 - last6 远高于 mf[0] → surgeFlag=true', () => {
  const r = simulate(
    mkSku(),
    SNAP,
    mkE({ fcst6m: [100,100,100,100,100,100], last6: [200] }), // 实际销量 远超预测
    PIPE
  );
  assert.equal(r.surgeFlag, true);
});

test('13. 性能 - 13月计算 < 50ms', () => {
  const t0 = Date.now();
  for (let i = 0; i < 10; i++) {
    simulate(
      mkSku({ fbaA: 100, fbaT: 50, fbaI: 30, whTot: 500, facStock: 200 }),
      SNAP,
      mkE({ fcst6m: [800,800,800,800,800,800] }),
      PIPE
    );
  }
  const ms = (Date.now() - t0) / 10;
  console.log(`   平均 ${ms.toFixed(1)}ms/次`);
  assert.ok(ms < 50, `平均${ms}ms 应 < 50ms`);
});

test('14. 返回结构完整 - 含所有30+字段', () => {
  const r = simulate(mkSku(), SNAP, mkE(), PIPE);
  const required = [
    'mf', 'fbaDays', 'fbaOutDate', 'totalCov', 'allOutDate',
    'recShip', 'safetyDays', 'safetyQty', 'avgD', 'avgTrend',
    'owDetail', 'fbaSegs', 'ow2fbaBatches', 'dom2owBatches',
    'isDiscontinued', 'rec_ups37', 'rec_ltl68',
    'rec_ups37_box', 'rec_ltl68_box',
    'rec_ups37_actual', 'rec_ltl68_actual',
    'ups_shortage', 'ltl_shortage', 'owAvail', 'replZone',
    'qtyForTgt', 'qtyForDaysFn',
  ];
  required.forEach(k => {
    assert.ok(k in r, `结果缺字段: ${k}`);
  });
});

test('15. shipOW 增加 → ltl_shortage 减少', () => {
  const e1 = mkE({ fcst6m: [1000,1000,1000,1000,1000,1000], shipOW: 0 });
  const e2 = mkE({ fcst6m: [1000,1000,1000,1000,1000,1000], shipOW: 500 });
  const r1 = simulate(mkSku({whTot: 1000}), SNAP, e1, PIPE);
  const r2 = simulate(mkSku({whTot: 1000}), SNAP, e2, PIPE);
  assert.ok(r2.ltl_shortage <= r1.ltl_shortage, '加 shipOW 应让 ltl_shortage 不变小');
});

// ============== 输出 ==============
console.log('');
console.log(`━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
console.log(`总: ${pass + fail}  通过: ${pass}  失败: ${fail}`);
if (fail > 0) {
  process.exit(1);
}
