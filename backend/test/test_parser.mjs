// 运行: node test/test_parser.mjs <Excel文件路径> <快照日期>
// 例: node test/test_parser.mjs ./AMZ店铺库存销量表.xlsx 2026-04-29
import { parseWorkbook } from '../src/services/parser.js';
import XLSX from 'xlsx';

const file = process.argv[2];
const snapDate = process.argv[3] || '2026-04-29';
if (!file) { console.error('用法: node test/test_parser.mjs <Excel> [snapDate]'); process.exit(1); }

console.log(`📂 读取 ${file}`);
const wb = XLSX.readFile(file);
console.log(`📋 Sheets: ${wb.SheetNames.length}个`);

const rows = parseWorkbook(wb, snapDate);
console.log(`✅ 解析成功: ${rows.length}个SKU`);

if (rows.length > 0) {
  const r = rows[0];
  console.log(`\n第一个SKU示例:`);
  console.log(`  itemCode: ${r.itemCode}`);
  console.log(`  marketplace: ${r.marketplace}`);
  console.log(`  asin: ${r.asin}`);
  console.log(`  boxQty: ${r.boxQty}`);
  console.log(`  fbaA(可售): ${r.fbaA}`);
  console.log(`  whTot(海外仓): ${r.whTot}`);
  console.log(`  facRem(工厂): ${r.facRem}`);
  console.log(`  inPTot(在制): ${r.inPTot}`);
  console.log(`  a7: ${r.a7}`);
  console.log(`  6月预测: ${r.forecasts}`);
}

// 按marketplace分类
const byMp = {};
rows.forEach(r => { byMp[r.marketplace] = (byMp[r.marketplace] || 0) + 1; });
console.log(`\n按marketplace分类:`, byMp);
