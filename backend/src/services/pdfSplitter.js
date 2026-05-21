// v0.8.0: PDF 索引 + 按 SKU/海外仓 拆分
//
// 算法:
// 1. 索引: 用 pdfjs-dist 提文本, 找箱号 (FBA{XX}U{NNNNNN}), 建 boxId → pageIdx
// 2. 拆分: 用 pdf-lib 按页 copy 到新 PDF
// 3. LTL: 一箱一页;  UPS: 一箱两页 (匹配后 + 下一页)
//
// v0.8.0 stageE-hotfix2:
//   pdfjs-dist v4 强制需要 workerSrc - 用 createRequire 指向同包 worker 文件

import { PDFDocument } from 'pdf-lib';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);

// 解析 worker 文件绝对路径 (v4 的 legacy build 仍需 worker)
let _workerSrc = null;
function getWorkerSrc() {
  if (_workerSrc !== null) return _workerSrc;
  // pdfjs v4 legacy 路径
  try {
    const p = require.resolve('pdfjs-dist/legacy/build/pdf.worker.mjs');
    _workerSrc = pathToFileURL(p).href;
    return _workerSrc;
  } catch (e1) {
    try {
      const p = require.resolve('pdfjs-dist/build/pdf.worker.mjs');
      _workerSrc = pathToFileURL(p).href;
      return _workerSrc;
    } catch (e2) {
      console.warn('[pdfSplitter] 找不到 pdf.worker.mjs:', e1.message);
      _workerSrc = '';
      return _workerSrc;
    }
  }
}

async function loadPdfjs() {
  const pdfjsLib = await import('pdfjs-dist/legacy/build/pdf.mjs');
  if (pdfjsLib.GlobalWorkerOptions) {
    pdfjsLib.GlobalWorkerOptions.workerSrc = getWorkerSrc();
  }
  return pdfjsLib;
}

/**
 * 索引一份 PDF: 每页找箱号
 * @param {Buffer} pdfBuffer
 * @param {string} shipmentId  e.g. "FBA19DKH7HPS"
 * @returns {Promise<{ index: Map<string, number>, numPages: number }>}
 */
export async function indexPdfBoxes(pdfBuffer, shipmentId) {
  const pdfjsLib = await loadPdfjs();
  
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(pdfBuffer),
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
  });
  const doc = await loadingTask.promise;
  
  const boxRegex = new RegExp(`(${shipmentId}U\\d{6})`);
  const index = new Map();
  
  for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
    const page = await doc.getPage(pageNum);
    const textContent = await page.getTextContent();
    const text = textContent.items.map(it => it.str || '').join(' ');
    const m = text.match(boxRegex);
    if (m) {
      const boxId = m[1];
      if (index.has(boxId)) {
        console.warn(`[indexPdfBoxes] ${shipmentId}: 箱号 ${boxId} 在多页出现, 用第 ${index.get(boxId) + 1} 页`);
      } else {
        index.set(boxId, pageNum - 1);  // 0-indexed
      }
    }
  }
  
  return { index, numPages: doc.numPages };
}

/**
 * 老式拆分: 按 [{sku, warehouseName, boxNumbers}] 把多个货件合并成单 PDF
 * (保留兼容老路径; 新路径用 splitPdfBySkuAndShipment)
 * 
 * @param {Array<{pdfBuffer, shipmentId, pageIndex}>} sources
 * @param {Array<{sku, warehouseName, boxNumbers}>} groups
 * @returns {Promise<Map<warehouseName, Map<sku, Buffer>>>}
 */
export async function splitPdfByGroups(sources, groups) {
  const sourceMap = new Map();
  for (const s of sources) {
    const srcDoc = await PDFDocument.load(s.pdfBuffer);
    sourceMap.set(s.shipmentId, { srcDoc, pageIndex: s.pageIndex });
  }
  
  const result = new Map();  // wh → Map(sku, PDFDocument)
  
  for (const g of groups) {
    const { sku, warehouseName, boxNumbers, shipMode = 'LTL' } = g;
    if (!boxNumbers || boxNumbers.length === 0) continue;
    
    if (!result.has(warehouseName)) result.set(warehouseName, new Map());
    const whMap = result.get(warehouseName);
    if (!whMap.has(sku)) {
      const newDoc = await PDFDocument.create();
      whMap.set(sku, newDoc);
    }
    const dstDoc = whMap.get(sku);
    
    for (const boxId of boxNumbers) {
      // 找哪份 source 含此 boxId
      let found = null;
      for (const [shipId, src] of sourceMap) {
        if (src.pageIndex.has(boxId)) {
          found = { ...src, shipmentId: shipId };
          break;
        }
      }
      if (!found) {
        console.warn(`[splitPdfByGroups] 箱号 ${boxId} 没找到对应 PDF 页`);
        continue;
      }
      
      const pageIdx = found.pageIndex.get(boxId);
      const pageNums = [pageIdx];
      if (shipMode === 'UPS' && pageIdx + 1 < found.srcDoc.getPageCount()) {
        pageNums.push(pageIdx + 1);
      }
      
      const copied = await dstDoc.copyPages(found.srcDoc, pageNums);
      copied.forEach(p => dstDoc.addPage(p));
    }
  }
  
  const final = new Map();
  for (const [wh, skuMap] of result) {
    const whBuffers = new Map();
    for (const [sku, doc] of skuMap) {
      const bytes = await doc.save();
      whBuffers.set(sku, Buffer.from(bytes));
    }
    final.set(wh, whBuffers);
  }
  return final;
}

/**
 * v0.8.0: 按业务方实际流程拆分 PDF
 *   输出目录结构 (业务方 Python 脚本风格):
 *     {SKU}_{该SKU总箱数}箱/
 *       └─ {SKU}_{货件箱数}箱_{货件ID}.pdf  (每 (SKU, 货件) 一份)
 */
export async function splitPdfBySkuAndShipment(sources, demands) {
  const sourceMap = new Map();
  for (const s of sources) {
    const srcDoc = await PDFDocument.load(s.pdfBuffer);
    sourceMap.set(s.shipmentId, { srcDoc, pageIndex: s.pageIndex });
  }
  
  const skuTotalBoxes = new Map();
  for (const d of demands) {
    const cur = skuTotalBoxes.get(d.sku) || 0;
    skuTotalBoxes.set(d.sku, cur + (d.boxNumbers || []).length);
  }
  
  const result = [];
  
  for (const d of demands) {
    const { sku, shipmentId, boxNumbers, shipMode = 'LTL' } = d;
    if (!boxNumbers || boxNumbers.length === 0) continue;
    
    const src = sourceMap.get(shipmentId);
    if (!src) {
      console.warn(`[splitPdfBySkuAndShipment] 找不到源 PDF: ${shipmentId} (SKU: ${sku})`);
      continue;
    }
    
    const pageIdxs = [];
    for (const boxId of boxNumbers) {
      const idx = src.pageIndex.get(boxId);
      if (idx === undefined) {
        console.warn(`[splitPdfBySkuAndShipment] 箱号 ${boxId} 没找到对应 PDF 页 (SKU: ${sku})`);
        continue;
      }
      pageIdxs.push(idx);
      if (shipMode === 'UPS' && idx + 1 < src.srcDoc.getPageCount()) {
        pageIdxs.push(idx + 1);
      }
    }
    
    if (pageIdxs.length === 0) continue;
    
    const sortedUnique = [...new Set(pageIdxs)].sort((a, b) => a - b);
    
    const subDoc = await PDFDocument.create();
    const copied = await subDoc.copyPages(src.srcDoc, sortedUnique);
    copied.forEach(p => subDoc.addPage(p));
    
    const bytes = await subDoc.save();
    
    const skuTotal = skuTotalBoxes.get(sku);
    const safeSku = sanitizeFilename(sku);
    const safeShip = sanitizeFilename(shipmentId);
    
    result.push({
      folderName: `${safeSku}_${skuTotal}箱`,
      fileName: `${safeSku}_${boxNumbers.length}箱_${safeShip}.pdf`,
      sku,
      shipmentId,
      boxCount: boxNumbers.length,
      pdfBuffer: Buffer.from(bytes),
    });
  }
  
  return result;
}

export function sanitizeFilename(s) {
  if (!s) return 'unknown';
  return String(s).replace(/[\\/*?:"<>|\n\r]/g, '').trim();
}
