// v0.8.0 单测: FIFO 分配算法

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allocateFifo, allocateFifoLtl, allocateFifoUps } from '../src/services/fifoAllocator.js';

test('allocateFifo: 库存充足, 单批次发完', () => {
  const demand = {
    sku: 'POL-X',
    totalBoxes: 30,
    totalItems: 60,
    totalBoxNumbers: Array.from({length: 30}, (_, i) => `FBA1AU${String(i+1).padStart(6, '0')}`),
    boxQtyPerCarton: 2,
  };
  const batches = [
    { batchNo: 'B001', contractNo: 'YP-1', remainingQty: 100, arrivedAt: '2026-04-01' },
  ];
  const r = allocateFifo(demand, batches);
  assert.equal(r.length, 1);
  assert.equal(r[0].batchNo, 'B001');
  assert.equal(r[0].boxCount, 30);
  assert.equal(r[0].itemCount, 60);
  assert.equal(r[0].boxNumbers.length, 30);
});

test('allocateFifo: 单批次不够, 跨批次 FIFO', () => {
  const demand = {
    sku: 'POL-X',
    totalBoxes: 50,
    totalItems: 100,
    totalBoxNumbers: Array.from({length: 50}, (_, i) => `FBA1AU${String(i+1).padStart(6, '0')}`),
    boxQtyPerCarton: 2,
  };
  // 老批 30 箱, 新批 100 箱 (FIFO 应该用完老批再用新批)
  const batches = [
    { batchNo: 'B001', contractNo: 'YP-1', remainingQty: 30, arrivedAt: '2026-04-01' },
    { batchNo: 'B002', contractNo: 'YP-2', remainingQty: 100, arrivedAt: '2026-04-15' },
  ];
  const r = allocateFifo(demand, batches);
  assert.equal(r.length, 2);
  assert.equal(r[0].batchNo, 'B001');
  assert.equal(r[0].boxCount, 30);
  assert.equal(r[1].batchNo, 'B002');
  assert.equal(r[1].boxCount, 20);
  // 箱号正确切片
  assert.equal(r[0].boxNumbers[0], 'FBA1AU000001');
  assert.equal(r[0].boxNumbers[29], 'FBA1AU000030');
  assert.equal(r[1].boxNumbers[0], 'FBA1AU000031');
  assert.equal(r[1].boxNumbers[19], 'FBA1AU000050');
});

test('allocateFifo: 库存不足, strictRemaining=false 允许超发', () => {
  const demand = {
    sku: 'POL-X',
    totalBoxes: 50,
    totalItems: 100,
    totalBoxNumbers: Array.from({length: 50}, (_, i) => `B${i}`),
    boxQtyPerCarton: 2,
  };
  const batches = [
    { batchNo: 'B001', contractNo: 'YP-1', remainingQty: 30, arrivedAt: '2026-04-01' },
  ];
  const r = allocateFifo(demand, batches, { strictRemaining: false });
  assert.equal(r.length, 1);
  assert.equal(r[0].boxCount, 50, '超发把不足部分挂到最后批次');
  assert.equal(r[0]._overflow, true);
});

test('allocateFifo: 库存不足, strictRemaining=true 抛错', () => {
  const demand = {
    sku: 'POL-X',
    totalBoxes: 50,
    totalItems: 100,
    totalBoxNumbers: Array.from({length: 50}, (_, i) => `B${i}`),
    boxQtyPerCarton: 2,
  };
  const batches = [
    { batchNo: 'B001', contractNo: 'YP-1', remainingQty: 30, arrivedAt: '2026-04-01' },
  ];
  assert.throws(() => allocateFifo(demand, batches, { strictRemaining: true }), /库存不足/);
});

test('allocateFifo: 件数模式 (UPS 大榕树)', () => {
  // 大榕树 UPS: count 是件数, batches.remainingQty 也是件数
  const demand = {
    sku: 'POL-X',
    totalBoxes: 5,
    totalItems: 100,
    totalBoxNumbers: ['B1','B2','B3','B4','B5'],
    boxQtyPerCarton: 20,  // 单箱 20 件
  };
  const batches = [
    { batchNo: 'B001', remainingQty: 60, arrivedAt: '2026-04-01' },  // 60 件 = 3 箱
    { batchNo: 'B002', remainingQty: 200, arrivedAt: '2026-04-15' }, // 200 件 = 10 箱
  ];
  const r = allocateFifo(demand, batches, { unit: 'piece' });
  assert.equal(r.length, 2);
  assert.equal(r[0].boxCount, 3);   // 3 箱
  assert.equal(r[0].itemCount, 60); // 60 件
  assert.equal(r[1].boxCount, 2);   // 还差 2 箱
  assert.equal(r[1].itemCount, 40); // 40 件
});

test('allocateFifoLtl: 多货件 + FIFO 跨货件共享库存', () => {
  const demand = {
    sku: 'POL-X',
    boxQtyPerCarton: 2,
    byShipment: {
      'FBA1A': { 
        boxes: 30, items: 60, 
        boxNumbers: Array.from({length: 30}, (_, i) => `FBA1AU${String(i+1).padStart(6,'0')}`),
        toFbaWarehouse: 'ABE2',
      },
      'FBA1B': { 
        boxes: 30, items: 60,
        boxNumbers: Array.from({length: 30}, (_, i) => `FBA1BU${String(i+1).padStart(6,'0')}`),
        toFbaWarehouse: 'LAS1',
      },
    },
  };
  // 老批 40 箱, 新批 100 箱
  // FBA1A 用 40 (其中 40 来自 B001) → 不对, FBA1A 只要 30 箱, 都用 B001
  // FBA1B 剩 10 从 B001 + 20 从 B002
  const batches = [
    { batchNo: 'B001', contractNo: 'YP-1', remainingQty: 40, arrivedAt: '2026-04-01' },
    { batchNo: 'B002', contractNo: 'YP-2', remainingQty: 100, arrivedAt: '2026-04-15' },
  ];
  const r = allocateFifoLtl(demand, batches);
  // FBA1A: 30 箱全用 B001
  const fbaA = r.filter(x => x.shipmentId === 'FBA1A');
  assert.equal(fbaA.length, 1);
  assert.equal(fbaA[0].batchNo, 'B001');
  assert.equal(fbaA[0].boxCount, 30);
  // FBA1B: 10 箱 B001 + 20 箱 B002
  const fbaB = r.filter(x => x.shipmentId === 'FBA1B');
  assert.equal(fbaB.length, 2);
  assert.equal(fbaB[0].batchNo, 'B001');
  assert.equal(fbaB[0].boxCount, 10);
  assert.equal(fbaB[1].batchNo, 'B002');
  assert.equal(fbaB[1].boxCount, 20);
});

test('allocateFifoUps: 跨货件合并按批次拆分 + 自动反查 shipmentIds', () => {
  const demand = {
    sku: 'POL-X',
    boxQtyPerCarton: 2,
    byShipment: {
      'FBA1A': { 
        boxes: 30, items: 60,
        boxNumbers: Array.from({length: 30}, (_, i) => `FBA1AU${String(i+1).padStart(6,'0')}`),
      },
      'FBA1B': { 
        boxes: 30, items: 60,
        boxNumbers: Array.from({length: 30}, (_, i) => `FBA1BU${String(i+1).padStart(6,'0')}`),
      },
    },
  };
  const batches = [
    { batchNo: 'B001', contractNo: 'YP-1', remainingQty: 40, arrivedAt: '2026-04-01' },
    { batchNo: 'B002', contractNo: 'YP-2', remainingQty: 100, arrivedAt: '2026-04-15' },
  ];
  const r = allocateFifoUps(demand, batches);
  // 总 60 箱, 老批 40 + 新批 20
  assert.equal(r.length, 2);
  assert.equal(r[0].batchNo, 'B001');
  assert.equal(r[0].boxCount, 40);
  assert.equal(r[1].batchNo, 'B002');
  assert.equal(r[1].boxCount, 20);
  // shipmentIds 自动反查
  // B001 含 FBA1A 30 箱 + FBA1B 10 箱 → 涉及 2 个货件
  assert.deepEqual(r[0].shipmentIds.sort(), ['FBA1A', 'FBA1B']);
  // B002 含 FBA1B 后 20 箱 → 涉及 1 个货件
  assert.deepEqual(r[1].shipmentIds, ['FBA1B']);
});

test('allocateFifo: 没有批次抛错', () => {
  assert.throws(() => allocateFifo({sku:'X', totalBoxes:1, totalItems:1, totalBoxNumbers:['B'], boxQtyPerCarton:1}, []), /没有可用批次/);
});

test('allocateFifo: 0 箱跳过', () => {
  const r = allocateFifo({sku:'X', totalBoxes:0, totalItems:0, totalBoxNumbers:[], boxQtyPerCarton:1}, [{batchNo:'B',remainingQty:10,arrivedAt:'2026-01-01'}]);
  assert.equal(r.length, 0);
});
