// v0.8.0 part C: 发货指令 xlsx 渲染器 - 6 个渲染器
import * as XLSX from 'xlsx';

export function fmtDate(d) {
  if (!d) return '';
  if (typeof d === 'string') return d.substring(0, 10);
  if (d instanceof Date) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${dd}`;
  }
  return String(d).substring(0, 10);
}

/** 压缩箱号: 连续时 "A-B", 不连续时逗号分隔 */
export function compressBoxNumbers(boxNumbers) {
  if (!Array.isArray(boxNumbers) || boxNumbers.length === 0) return '';
  if (boxNumbers.length === 1) return boxNumbers[0];
  const nums = boxNumbers.map(b => {
    const m = b.match(/U(\d+)$/);
    return m ? parseInt(m[1], 10) : null;
  });
  if (nums.some(n => n === null)) return boxNumbers.join(',');
  let allConsecutive = true;
  for (let i = 1; i < nums.length; i++) {
    if (nums[i] !== nums[i-1] + 1) { allConsecutive = false; break; }
  }
  return allConsecutive 
    ? `${boxNumbers[0]}-${boxNumbers[boxNumbers.length - 1]}`
    : boxNumbers.join(',');
}

function buildPlaceholderValue(key, row, ctx) {
  switch (key) {
    case 'SHIP_DATE':       return fmtDate(ctx.shipDate);
    case 'CONTRACT_NO':     return row.contractNo || '';
    case 'CONTAINER_NO':    return row.containerNo || '';
    case 'BATCH_NO':        return row.batchNo || '';
    case 'SHOP':            return row.shopCode || 'AMZ';
    case 'BRAND':           return row.brand || '';
    case 'WAREHOUSE_CODE':  return row.warehouseCode || '';
    case 'PRODUCT_NAME':    return row.orderCode || row.internalSku || '';
    case 'BOX_MARK':        return row.orderCode || row.internalSku || '';
    case 'INTERNAL_SKU':    return row.internalSku || '';
    case 'FNSKU':           return row.fnsku || '';
    case 'NEW_FNSKU':       return row.newFnsku || '无';
    case 'BOXES':           return row.boxCount ?? 0;
    case 'QTY':             return row.itemCount ?? 0;
    case 'BOX_QTY':         return row.boxQtyPerCarton ?? '';
    case 'OPERATION':       return row.operationDesc || '按托拍出库';
    case 'PACKING':         return row.packingReq || '';
    case 'CHANNEL':         return row.shipChannel || 'LTL自提';
    case 'REMARK':          return row.remark || '';
    case 'SHIPMENT_ID':     return row.amazonShipmentId || '';
    case 'TO_FBA_CODE':     return row.toFbaWarehouse || '';
    case 'TO_FBA_ADDR':     return row.toFbaAddress || '';
    case 'WAYBILL_NO':      return ctx.isFirstOfShipment ? (row.waybillNo || '') : '';
    case 'SEGMENT_TAG':     return ctx.isFirstOfShipment 
                              ? `${row.amazonShipmentId}发往${row.toFbaWarehouse || ''}` 
                              : '';
    case 'SHIPMENT_LIST':   return ctx.shipmentList ? ctx.shipmentList.join('\n') : '';
    case 'BOX_LIST':        return Array.isArray(row.boxNumbers) ? row.boxNumbers.join(',') : '';
    case 'BOX_RANGE':       return Array.isArray(row.boxNumbers) ? compressBoxNumbers(row.boxNumbers) : '';
    case 'PALLET_COUNT':    return row.palletCount ?? '';
    default:                return '';
  }
}

/** 渲染器 1: 占位符替换 (未半 LTL/UPS, 九方 LTL/UPS, 大榕树 LTL指令) */
export function renderXlsxWithTemplate(templateBuffer, items, ctx) {
  const wb = XLSX.read(templateBuffer, { type: 'buffer', cellStyles: true });
  const sheetName = wb.SheetNames[0];
  const ws = wb.Sheets[sheetName];
  if (!ws || !ws['!ref']) return renderXlsxFromScratch(items, ctx);
  
  const range = XLSX.utils.decode_range(ws['!ref']);
  let templateRowIdx = -1;
  const templateRowCells = {};
  
  for (let r = range.s.r; r <= range.e.r; r++) {
    let found = false;
    for (let c = range.s.c; c <= range.e.c; c++) {
      const addr = XLSX.utils.encode_cell({ r, c });
      const cell = ws[addr];
      if (cell && typeof cell.v === 'string' && /\$\{[A-Z_]+\}/.test(cell.v)) {
        found = true;
        break;
      }
    }
    if (found) {
      templateRowIdx = r;
      for (let c = range.s.c; c <= range.e.c; c++) {
        const addr = XLSX.utils.encode_cell({ r, c });
        if (ws[addr]) templateRowCells[c] = { ...ws[addr] };
      }
      break;
    }
  }
  
  if (templateRowIdx === -1) return renderXlsxFromScratch(items, ctx);
  
  for (let c = range.s.c; c <= range.e.c; c++) {
    const addr = XLSX.utils.encode_cell({ r: templateRowIdx, c });
    delete ws[addr];
  }
  
  const seenShipments = new Set();
  
  items.forEach((row, ri) => {
    const isFirst = !seenShipments.has(row.amazonShipmentId);
    if (isFirst) seenShipments.add(row.amazonShipmentId);
    const rowCtx = { ...ctx, isFirstOfShipment: isFirst };
    
    const targetRow = templateRowIdx + ri;
    Object.entries(templateRowCells).forEach(([col, tplCell]) => {
      const c = Number(col);
      const addr = XLSX.utils.encode_cell({ r: targetRow, c });
      let v = tplCell.v;
      
      if (typeof v === 'string') {
        v = v.replace(/\$\{([A-Z_]+)\}/g, (m, key) => {
          const r = buildPlaceholderValue(key, row, rowCtx);
          return r === null || r === undefined ? '' : String(r);
        });
        if (/^-?\d+(\.\d+)?$/.test(v) && v !== '') v = Number(v);
      }
      
      ws[addr] = { ...tplCell, v, t: typeof v === 'number' ? 'n' : 's' };
      if (ws[addr].f) delete ws[addr].f;
    });
  });
  
  const newLastRow = templateRowIdx + items.length - 1;
  ws['!ref'] = XLSX.utils.encode_range({
    s: range.s,
    e: { r: Math.max(range.e.r, newLastRow), c: range.e.c }
  });
  
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

/** 大榕树导入模板的固定列定义 (1-indexed) */
const BANYAN_IMPORT_COLUMNS = {
  externalOrderNo: 1, logisticsType: 3, warehouseCode: 7, inventoryType: 10,
  refNo: 12, recipient: 13, phone: 14, company: 15, email: 16,
  country: 17, zip: 18, state: 19, city: 20, street1: 21,
  skuCodeOrBox: 23, count: 24, bol: 27,
};

/** 渲染器 2: 大榕树 LTL/UPS 导入模板 (固定列硬填) */
export function renderBanyanImportTemplate(templateBuffer, items, ctx) {
  const wb = XLSX.read(templateBuffer, { type: 'buffer', cellStyles: true });
  const sheetName = wb.SheetNames[0];
  const ws = wb.Sheets[sheetName];
  if (!ws || !ws['!ref']) throw new Error('大榕树导入模板没有数据');
  
  const range = XLSX.utils.decode_range(ws['!ref']);
  
  // 清掉旧数据行 (第 2 行起)
  for (let r = 1; r <= range.e.r; r++) {
    for (let c = range.s.c; c <= range.e.c; c++) {
      const addr = XLSX.utils.encode_cell({ r, c });
      delete ws[addr];
    }
  }
  
  const isUps = (ctx.shipMode || 'LTL').toUpperCase() === 'UPS';
  const suffix = isUps ? 'UPS' : 'LTL';
  const logisticsType = isUps ? 4 : 3;
  
  items.forEach((row, ri) => {
    const targetRow = ri + 1;
    const externalOrderNo = `${row.waybillNo || ctx.waybillPrefix || ''}AMZ${suffix}`;
    
    const values = {
      [BANYAN_IMPORT_COLUMNS.externalOrderNo]: externalOrderNo,
      [BANYAN_IMPORT_COLUMNS.logisticsType]: logisticsType,
      [BANYAN_IMPORT_COLUMNS.warehouseCode]: row.warehouseCode || 'USCA09',
      [BANYAN_IMPORT_COLUMNS.inventoryType]: 2,
      [BANYAN_IMPORT_COLUMNS.refNo]: row.amazonShipmentId || '',
      [BANYAN_IMPORT_COLUMNS.recipient]: row.toFbaWarehouse || '',
      [BANYAN_IMPORT_COLUMNS.phone]: '000000',
      [BANYAN_IMPORT_COLUMNS.company]: '000000',
      [BANYAN_IMPORT_COLUMNS.email]: '000000',
      [BANYAN_IMPORT_COLUMNS.country]: 'US',
      ...parseToFbaAddressForBanyan(row.toFbaAddress),
      [BANYAN_IMPORT_COLUMNS.skuCodeOrBox]: row.batchNo || '',
      [BANYAN_IMPORT_COLUMNS.count]: isUps ? row.itemCount : row.boxCount,
      [BANYAN_IMPORT_COLUMNS.bol]: isUps ? '' : (row.amazonShipmentId || ''),
    };
    
    for (const [col, v] of Object.entries(values)) {
      const c = Number(col) - 1;
      const addr = XLSX.utils.encode_cell({ r: targetRow, c });
      if (v !== undefined && v !== null && v !== '') {
        ws[addr] = { v, t: typeof v === 'number' ? 'n' : 's' };
      }
    }
  });
  
  ws['!ref'] = XLSX.utils.encode_range({
    s: range.s,
    e: { r: items.length, c: 28 }
  });
  
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

function parseToFbaAddressForBanyan(fullAddress) {
  if (!fullAddress) return {};
  const parts = fullAddress.split(' - ').map(s => s.trim());
  const result = {};
  if (parts[1]) {
    const m = parts[1].match(/^(.+?)\s+(\d{5}(?:-\d{4})?)\s*$/);
    if (m) {
      result[BANYAN_IMPORT_COLUMNS.street1] = m[1].trim();
      result[BANYAN_IMPORT_COLUMNS.zip] = m[2];
    } else {
      result[BANYAN_IMPORT_COLUMNS.street1] = parts[1];
    }
  }
  if (parts[2]) {
    const m = parts[2].match(/^(.+?)\s*,\s*([A-Z]{2})\s*$/);
    if (m) {
      result[BANYAN_IMPORT_COLUMNS.city] = m[1].trim();
      result[BANYAN_IMPORT_COLUMNS.state] = m[2];
    }
  }
  return result;
}

/** 兜底: 无模板时按真实样本生成 */
const SCRATCH_HEADERS = [
  '日期', '入仓号', '店铺', '品牌', '产品名称', '箱唛', '旧FNSKU',
  '箱数', '数量', '装箱量', '新FNSKU', '操作内容', '装箱要求', '发货渠道', '备注',
  '货件分段', '运单号', '内部SKU', '箱号区间', '箱号列表', '批次号', '货柜号', 'FBA仓码', 'FBA地址', '打板数'
];

export function renderXlsxFromScratch(items, ctx) {
  const wb = XLSX.utils.book_new();
  const data = [SCRATCH_HEADERS];
  
  const seenShipments = new Set();
  
  for (const row of items) {
    const isFirst = !seenShipments.has(row.amazonShipmentId);
    if (isFirst) seenShipments.add(row.amazonShipmentId);
    
    data.push([
      fmtDate(ctx.shipDate),
      row.contractNo || '',
      row.shopCode || 'AMZ',
      row.brand || '',
      row.orderCode || row.internalSku || '',
      row.orderCode || row.internalSku || '',
      row.fnsku || '',
      row.boxCount || 0,
      row.itemCount || 0,
      row.boxQtyPerCarton || '',
      row.newFnsku || '无',
      row.operationDesc || '按托拍出库',
      row.packingReq || '',
      row.shipChannel || 'LTL自提',
      row.remark || '',
      isFirst ? `${row.amazonShipmentId}发往${row.toFbaWarehouse || ''}` : '',
      isFirst ? (row.waybillNo || '') : '',
      row.internalSku || '',
      Array.isArray(row.boxNumbers) ? compressBoxNumbers(row.boxNumbers) : '',
      Array.isArray(row.boxNumbers) ? row.boxNumbers.join(',') : '',
      row.batchNo || '',
      row.containerNo || '',
      row.toFbaWarehouse || '',
      row.toFbaAddress || '',
      row.palletCount ?? '',
    ]);
  }
  
  const ws = XLSX.utils.aoa_to_sheet(data);
  ws['!cols'] = SCRATCH_HEADERS.map(() => ({ wch: 16 }));
  XLSX.utils.book_append_sheet(wb, ws, '工作表1');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}
