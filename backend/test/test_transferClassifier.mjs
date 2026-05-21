// 单元测试: transferClassifier
// 验证: 4 象限分类 + qty 校验 + 字段诊断 + 市场判定
import { test } from 'node:test';
import assert from 'node:assert';
import {
  classifyTransfer,
  diagnoseTransfer,
  validateTransferQty,
  isDirectFbaMarket,
  DIRECT_FBA_MARKETS,
} from '../src/services/transferClassifier.js';

// =================== 4 象限固定测试 ===================

test('classifyTransfer - CN + FBA → dom2fba', () => {
  const tf = { cnWarehouse: true, fbaArrivalWarehouseFlag: true };
  assert.strictEqual(classifyTransfer(tf), 'dom2fba');
});

test('classifyTransfer - non-CN + FBA → ow2fba', () => {
  const tf = { cnWarehouse: false, fbaArrivalWarehouseFlag: true };
  assert.strictEqual(classifyTransfer(tf), 'ow2fba');
});

test('classifyTransfer - CN + non-FBA → dom2ow', () => {
  const tf = { cnWarehouse: true, fbaArrivalWarehouseFlag: false };
  assert.strictEqual(classifyTransfer(tf), 'dom2ow');
});

test('classifyTransfer - non-CN + non-FBA → ow2ow', () => {
  const tf = { cnWarehouse: false, fbaArrivalWarehouseFlag: false };
  assert.strictEqual(classifyTransfer(tf), 'ow2ow');
});

// =================== 字段缺失场景 (防御性 - undefined 视作 false) ===================

test('classifyTransfer - 字段缺失 视作 false → ow2ow', () => {
  assert.strictEqual(classifyTransfer({}), 'ow2ow');
});

test('classifyTransfer - cnWarehouse 非严格 true (字符串"true") 视作 false', () => {
  // 严格相等 === true, 防御字段类型不稳
  const tf = { cnWarehouse: 'true', fbaArrivalWarehouseFlag: true };
  assert.strictEqual(classifyTransfer(tf), 'ow2fba'); // cnWarehouse 'true' !== true, 所以视作 false
});

// =================== qty 校验测试 ===================

test('validateTransferQty - 正常 qty=quantity-inboundQty', () => {
  const r = validateTransferQty({ product: 'SKU1', quantity: 100, inboundQuantity: 30 }, 'TF001');
  assert.strictEqual(r.qty, 70);
  assert.strictEqual(r.anomaly, null);
});

test('validateTransferQty - 全部入库 qty=0 不报异常', () => {
  const r = validateTransferQty({ product: 'SKU1', quantity: 100, inboundQuantity: 100 }, 'TF001');
  assert.strictEqual(r.qty, 0);
  assert.strictEqual(r.anomaly, null);
});

test('validateTransferQty - inboundQty > quantity 报异常 + qty 归 0', () => {
  const r = validateTransferQty({ product: 'SKU1', quantity: 100, inboundQuantity: 150 }, 'TF001');
  assert.strictEqual(r.qty, 0);
  assert.ok(r.anomaly);
  assert.strictEqual(r.anomaly.type, 'transfer_qty_negative');
  assert.strictEqual(r.anomaly.transferCode, 'TF001');
  assert.ok(r.anomaly.detail.indexOf('150') >= 0);
  assert.ok(r.anomaly.detail.indexOf('SKU1') >= 0);
});

test('validateTransferQty - quantity 缺失 视作 0', () => {
  const r = validateTransferQty({ product: 'SKU1' }, 'TF001');
  assert.strictEqual(r.qty, 0);
  assert.strictEqual(r.anomaly, null);
});

// =================== 字段诊断测试 ===================

test('diagnoseTransfer - 一致字段 无 anomaly', () => {
  const tf = {
    code: 'TF001', cnWarehouse: true, warehouseCountry: 'CN', warehouseName: '工厂A',
    fbaArrivalWarehouseFlag: true, arrivalWarehouseName: 'AMZ:US_FBA',
  };
  const a = diagnoseTransfer(tf);
  assert.strictEqual(a.length, 0);
});

test('diagnoseTransfer - cnWarehouse=true 但 country!=CN 报 cn_flag_mismatch', () => {
  const tf = {
    code: 'TF002', cnWarehouse: true, warehouseCountry: 'US', warehouseName: 'BESTPURE',
    fbaArrivalWarehouseFlag: true, arrivalWarehouseName: 'AMZ:US_FBA',
  };
  const a = diagnoseTransfer(tf);
  assert.strictEqual(a.length, 1);
  assert.strictEqual(a[0].type, 'cn_flag_mismatch');
  assert.strictEqual(a[0].transferCode, 'TF002');
});

test('diagnoseTransfer - cnWarehouse=false 但 country=CN 报 cn_flag_mismatch', () => {
  const tf = {
    code: 'TF003', cnWarehouse: false, warehouseCountry: 'CN', warehouseName: '优品-EU',
    fbaArrivalWarehouseFlag: false, arrivalWarehouseName: 'BESTPURE',
  };
  const a = diagnoseTransfer(tf);
  assert.strictEqual(a.length, 1);
  assert.strictEqual(a[0].type, 'cn_flag_mismatch');
});

test('diagnoseTransfer - FBA flag=true 但仓名不含 _FBA 报 fba_flag_mismatch', () => {
  const tf = {
    code: 'TF004', cnWarehouse: true, warehouseCountry: 'CN', warehouseName: '工厂',
    fbaArrivalWarehouseFlag: true, arrivalWarehouseName: 'BESTPURE-HK', // 不像 FBA 仓
  };
  const a = diagnoseTransfer(tf);
  assert.strictEqual(a.length, 1);
  assert.strictEqual(a[0].type, 'fba_flag_mismatch');
});

test('diagnoseTransfer - FBA flag=false 但仓名含 _FBA 报 fba_flag_mismatch', () => {
  const tf = {
    code: 'TF005', cnWarehouse: false, warehouseCountry: 'US', warehouseName: '未半-AMZ',
    fbaArrivalWarehouseFlag: false, arrivalWarehouseName: 'AMZ:US_FBA', // 看起来是 FBA 但 flag 说不是
  };
  const a = diagnoseTransfer(tf);
  assert.strictEqual(a.length, 1);
  assert.strictEqual(a[0].type, 'fba_flag_mismatch');
});

test('diagnoseTransfer - 两个字段都有问题 报 2 个 anomaly', () => {
  const tf = {
    code: 'TF006', cnWarehouse: true, warehouseCountry: 'US', warehouseName: '混乱仓',
    fbaArrivalWarehouseFlag: true, arrivalWarehouseName: 'BESTPURE', // 也不像 FBA
  };
  const a = diagnoseTransfer(tf);
  assert.strictEqual(a.length, 2);
  const types = a.map(x => x.type).sort();
  assert.deepStrictEqual(types, ['cn_flag_mismatch', 'fba_flag_mismatch']);
});

test('diagnoseTransfer - country/仓名缺失 不报字段诊断 anomaly', () => {
  const tf = { code: 'TF007', cnWarehouse: true, fbaArrivalWarehouseFlag: true };
  const a = diagnoseTransfer(tf);
  assert.strictEqual(a.length, 0); // 字段缺失就不诊断 (避免误报)
});

// =================== 市场判定测试 ===================

test('isDirectFbaMarket - 直发市场 CA/MX/UK/DE/FR/IT/ES/AE/SA → true', () => {
  ['CA', 'MX', 'UK', 'GB', 'DE', 'FR', 'IT', 'ES', 'AE', 'SA'].forEach(m => {
    assert.strictEqual(isDirectFbaMarket(m), true, m + ' 应判为直发市场');
  });
});

test('isDirectFbaMarket - 美国 US 不算直发市场 (走海外仓)', () => {
  assert.strictEqual(isDirectFbaMarket('US'), false);
});

test('isDirectFbaMarket - 大小写不敏感', () => {
  assert.strictEqual(isDirectFbaMarket('ca'), true);
  assert.strictEqual(isDirectFbaMarket('us'), false);
});

test('isDirectFbaMarket - 空/null/undefined 不报错 返回 false', () => {
  assert.strictEqual(isDirectFbaMarket(''), false);
  assert.strictEqual(isDirectFbaMarket(null), false);
  assert.strictEqual(isDirectFbaMarket(undefined), false);
});

test('DIRECT_FBA_MARKETS - 暴露的常量包含全部 10 个市场', () => {
  assert.strictEqual(DIRECT_FBA_MARKETS.length, 10);
  assert.ok(DIRECT_FBA_MARKETS.indexOf('CA') >= 0);
  assert.ok(DIRECT_FBA_MARKETS.indexOf('US') < 0); // US 不在内
});
