// v0.8.0: 从亚马逊箱标 PDF 第 1 页解析 SHIP TO 地址
//
// v0.8.0 stageE-hotfix2:
//   pdfjs-dist v4 强制需要 workerSrc - 用 createRequire 指向同包 worker 文件

import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);

let _workerSrc = null;
function getWorkerSrc() {
  if (_workerSrc !== null) return _workerSrc;
  try {
    const p = require.resolve('pdfjs-dist/legacy/build/pdf.worker.mjs');
    _workerSrc = pathToFileURL(p).href;
  } catch {
    try {
      const p = require.resolve('pdfjs-dist/build/pdf.worker.mjs');
      _workerSrc = pathToFileURL(p).href;
    } catch {
      _workerSrc = '';
    }
  }
  return _workerSrc;
}

const STREET_SUFFIX = '(?:DR|DRIVE|ST|STREET|AVE|AVENUE|RD|ROAD|BLVD|BOULEVARD|WAY|HWY|HIGHWAY|PKWY|PARKWAY|LN|LANE|CT|COURT|CIR|CIRCLE|PL|PLACE|TER|TERRACE|TRL|TRAIL|LOOP|RUN|RAMP|EXPY|EXPRESSWAY)';
const STREET_RE = new RegExp(`^\\d{1,5}\\s+[A-Z0-9][A-Z0-9\\s'.\\-]+\\s+${STREET_SUFFIX}(?:\\s+[A-Z]+)?$`, 'i');
const CITY_STATE_ZIP_RE = /^([A-Z][A-Z\s\-.']{2,}?)\s*,\s*([A-Z]{2})\s+(\d{5}(?:-\d{4})?)\s*$/;
const ZIP_CITY_STATE_RE = /^(\d{5}(?:-\d{4})?)\s+([A-Z][A-Z\s\-.']{2,}?)\s*,\s*([A-Z]{2})\s*$/;
const FBA_CODE_RE = /^[A-Z]{3,4}\d{1,2}$/;

export async function parseShipToFromPdf(pdfBuffer) {
  if (!Buffer.isBuffer(pdfBuffer) && !(pdfBuffer instanceof Uint8Array)) {
    return null;
  }
  
  let pdfjsLib;
  try {
    pdfjsLib = await import('pdfjs-dist/legacy/build/pdf.mjs');
    if (pdfjsLib.GlobalWorkerOptions) {
      pdfjsLib.GlobalWorkerOptions.workerSrc = getWorkerSrc();
    }
  } catch (e) {
    console.warn('[amazonPdfParser] pdfjs-dist 导入失败:', e.message);
    return null;
  }
  
  try {
    const loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(pdfBuffer),
      disableFontFace: true,
      useSystemFonts: false,
      verbosity: 0,
    });
    const doc = await loadingTask.promise;
    if (doc.numPages === 0) return null;
    
    const page = await doc.getPage(1);
    const viewport = page.getViewport({ scale: 1 });
    const pageWidth = viewport.width;
    const textContent = await page.getTextContent();
    
    const itemsByLine = new Map();
    const yThreshold = 5;
    
    for (const it of textContent.items) {
      if (!it.transform || !it.str) continue;
      const x = it.transform[4];
      const y = it.transform[5];
      
      let foundY = null;
      for (const existingY of itemsByLine.keys()) {
        if (Math.abs(existingY - y) <= yThreshold) {
          foundY = existingY;
          break;
        }
      }
      const key = foundY !== null ? foundY : y;
      if (!itemsByLine.has(key)) itemsByLine.set(key, []);
      itemsByLine.get(key).push({ x, text: it.str });
    }
    
    const lines = [...itemsByLine.entries()]
      .sort((a, b) => b[0] - a[0])
      .map(([y, parts]) => {
        parts.sort((a, b) => a.x - b.x);
        return {
          y,
          left: parts.filter(p => p.x < pageWidth / 2).map(p => p.text).join(' ').trim(),
          right: parts.filter(p => p.x >= pageWidth / 2).map(p => p.text).join(' ').trim(),
          full: parts.map(p => p.text).join(' ').trim(),
        };
      });
    
    let shipToIdx = lines.findIndex(l => 
      /SHIP\s*TO|SHIP TO:|FBA:/.test(l.full) || /SHIP\s*TO/.test(l.right)
    );
    if (shipToIdx === -1) shipToIdx = 0;
    
    const candidate = lines.slice(shipToIdx, shipToIdx + 25);
    const texts = candidate.map(l => l.right || l.full).filter(Boolean);
    
    let fbaCode = null, street = null, zip = null, city = null, state = null;
    
    for (const t of texts) {
      const subLines = t.split(/\s{2,}|\n/).map(s => s.trim()).filter(Boolean);
      const segments = [t, ...subLines];
      
      for (const seg of segments) {
        if (!seg) continue;
        
        if (!fbaCode && FBA_CODE_RE.test(seg)) {
          fbaCode = seg;
          continue;
        }
        
        if (!zip) {
          let m = seg.match(CITY_STATE_ZIP_RE);
          if (m) { city = m[1].trim(); state = m[2]; zip = m[3]; continue; }
          m = seg.match(ZIP_CITY_STATE_RE);
          if (m) { zip = m[1]; city = m[2].trim(); state = m[3]; continue; }
          const zipOnly = seg.match(/^(\d{5}(?:-\d{4})?)$/);
          if (zipOnly) { zip = zipOnly[1]; continue; }
        }
        
        if (!street && STREET_RE.test(seg)) {
          street = seg.trim();
          continue;
        }
      }
    }
    
    if (!fbaCode && !street && !zip) return null;
    
    const parts = [];
    if (fbaCode) parts.push(fbaCode);
    const addrParts = [];
    if (street) addrParts.push(street);
    if (zip) addrParts.push(zip);
    if (addrParts.length > 0) parts.push(addrParts.join(' '));
    if (city && state) parts.push(`${city}, ${state}`);
    
    return { fbaCode, street, zip, city, state, fullAddress: parts.join(' - ') };
  } catch (e) {
    console.warn('[amazonPdfParser] 解析失败:', e.message);
    return null;
  }
}
