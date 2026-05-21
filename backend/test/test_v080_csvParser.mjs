// v0.8.0 单测: csvParser + xlsxRenderer
// 用真实 5 份样本验证

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseAmazonShipmentCsv, buildBoxIndex } from '../src/services/csvParser.js';
import { renderXlsxFromScratch } from '../src/services/xlsxRenderer.js';

// 测试用 fixtures (业务方上传的 5 个货件)
// 注意: 实际部署后 fixtures 放在 /mnt/user-data/uploads 里, 这里用相对路径
const FIXTURES = [
  { id: 'FBA19DKFRKB9', csv: '1779240777043_FBA19DKFRKB9.csv', expBoxes: 109, expSkus: 11, expItems: 863, expFba: 'SCK4' },
  { id: 'FBA19DKFVKY7', csv: '1779240777043_FBA19DKFVKY7.csv', expBoxes: 193, expSkus: 11, expItems: 1742, expFba: 'FWA4' },
  { id: 'FBA19DKG5RC9', csv: '1779240777043_FBA19DKG5RC9.csv', expBoxes: 108, expSkus: 11, expItems: 967, expFba: 'GYR3' },
  { id: 'FBA19DKH7HPS', csv: '1779240777043_FBA19DKH7HPS.csv', expBoxes: 105, expSkus: 11, expItems: 1047, expFba: 'IND9' },
  { id: 'FBA19DKKD0DP', csv: '1779240777044_FBA19DKKD0DP.csv', expBoxes: 131, expSkus: 11, expItems: 1327, expFba: 'AVP1' },
];

const FIXTURE_DIR = process.env.FIXTURE_DIR || '/mnt/user-data/uploads';

function loadFixture(fileName) {
  const p = path.join(FIXTURE_DIR, fileName);
  if (!fs.existsSync(p)) return null;
  return fs.readFileSync(p);
}

test('csvParser: 解析 5 份真实样本', () => {
  for (const fx of FIXTURES) {
    const data = loadFixture(fx.csv);
    if (!data) {
      console.warn(`  跳过 ${fx.id} (fixture 不存在)`);
      continue;
    }
    const r = parseAmazonShipmentCsv(data);
    assert.equal(r.shipmentId, fx.id, `${fx.id}: shipmentId`);
    assert.equal(r.totalBoxes, fx.expBoxes, `${fx.id}: totalBoxes`);
    assert.equal(r.totalSkus, fx.expSkus, `${fx.id}: totalSkus`);
    assert.equal(r.totalItems, fx.expItems, `${fx.id}: totalItems`);
    assert.equal(r.toFbaWarehouse, fx.expFba, `${fx.id}: FBA 仓代码`);
    assert.equal(r.items.length, fx.expSkus, `${fx.id}: items.length`);
    
    // 校验箱号总数
    const totalBoxIds = r.items.reduce((a, x) => a + x.boxNumbers.length, 0);
    assert.equal(totalBoxIds, fx.expBoxes, `${fx.id}: 箱号总数`);
    
    // 校验箱号格式
    for (const item of r.items) {
      for (const b of item.boxNumbers) {
        assert.match(b, new RegExp(`^${fx.id}U\\d{6}$`), `${fx.id}: 箱号格式 ${b}`);
      }
    }
  }
});

test('csvParser: buildBoxIndex 跨货件索引', () => {
  const all = [];
  for (const fx of FIXTURES) {
    const data = loadFixture(fx.csv);
    if (!data) continue;
    all.push(parseAmazonShipmentCsv(data));
  }
  if (all.length === 0) return;
  
  const idx = buildBoxIndex(all);
  const expected = all.reduce((a, r) => a + r.totalBoxes, 0);
  assert.equal(idx.size, expected, '总箱号数');
  
  // 每个箱号都能反查 shipmentId
  for (const r of all) {
    for (const item of r.items) {
      for (const b of item.boxNumbers) {
        assert.equal(idx.get(b), r.shipmentId, `箱号 ${b}`);
      }
    }
  }
});

test('xlsxRenderer: 按业务方样本生成 xlsx', () => {
  const data = loadFixture(FIXTURES[3].csv);  // FBA19DKH7HPS
  if (!data) return;
  const csv = parseAmazonShipmentCsv(data);
  
  // 构造 InstructionItem 模拟数据
  const items = csv.items.map((it, i) => ({
    id: i + 1,
    rowOrder: i,
    amazonShipmentId: csv.shipmentId,
    toFbaWarehouse: csv.toFbaWarehouse,
    waybillNo: i === 0 ? 'AMUS2026051114-1' : '',
    warehouseName: '未半海外仓',
    internalSku: it.sku,
    orderCode: it.sku.replace('-3OZ-', '-'),
    brand: it.sku.startsWith('TOD') ? 'toread' : 'poolpure',
    fnsku: it.fnsku,
    asin: it.asin,
    contractNo: 'YP-2604007-2',
    boxCount: it.boxCount,
    itemCount: it.itemCount,
    boxNumbers: it.boxNumbers,
    shopCode: 'AMZ',
    operationDesc: '按托拍出库',
    packingReq: '请贴大标和托拍标签发走,并且只贴一张FBA标签,无需贴两张',
    shipChannel: 'LTL自提',
    remark: 'AMZ put on FBA label and pallet label',
    newFnsku: '无',
  }));
  
  const buf = renderXlsxFromScratch(items, { shipDate: '2026-05-19' });
  assert.ok(buf.length > 1000, 'xlsx 大小 > 1KB');
  
  // 简单解析回去验证内容
  // (避免引入 XLSX read 的复杂度, 仅检查 magic number)
  // .xlsx 是 zip, 前 2 字节 PK
  assert.equal(buf[0], 0x50);  // 'P'
  assert.equal(buf[1], 0x4B);  // 'K'
});
