// Excel 解析器 - 从前端 amazon-workflow.jsx 移植
// 支持4种格式: US店铺 / CA店铺 / 多Sheet / 单Sheet 57列
import XLSX from 'xlsx';
import { nn, nnf, ss, fmtD, diffD, addD, OW_NAMES } from './utils.js';

// 删除原始代码里重复的 nn/nnf/ss/parseDate (已在utils.js)
// 保留: readRows / findCol / cellVal / parseWorkbook / 4种parser

function readRows(ws) {
  var raw = XLSX.utils.sheet_to_json(ws, { header: 1, defval: "", raw: true });
  // Find header row (first row with >3 non-empty cells)
  var hdrRow = 0;
  for (var i = 0; i < Math.min(raw.length, 5); i++) {
    var filled = (raw[i] || []).filter(function(v) { return v !== "" && v != null; }).length;
    if (filled >= 3) { hdrRow = i; break; }
  }
  var hdr = (raw[hdrRow] || []).map(function(h) { return String(h || "").trim(); });
  var dataRows = [];
  for (var ri = hdrRow + 1; ri < raw.length; ri++) {
    if (raw[ri] && raw[ri].some(function(v) { return v !== "" && v != null; })) dataRows.push(raw[ri]);
  }
  return { hdr: hdr, rows: dataRows };
}
function findCol(hdr, keywords) {
  for (var i = 0; i < hdr.length; i++) {
    for (var ki = 0; ki < keywords.length; ki++) { if (hdr[i].indexOf(keywords[ki]) >= 0) return i; }
  }
  return -1;
}
function cellVal(row, idx) { return idx >= 0 && row ? row[idx] : ""; }
function parseDate(v) {
  if (!v) return "";
  if (typeof v === "number") { var dt = new Date((v - 25569) * 86400000); return fmtD(dt); }
  return String(v).replace(/\//g, "-").trim();
}

/* ====== MULTI-SHEET PARSER ====== */
function parseWorkbook(wb, snapDateStr) {
  var snapD = snapDateStr ? new Date(snapDateStr) : new Date();
  var names = wb.SheetNames.map(function(n) { return n.trim(); });
  
  // 检测4种格式:
  // 1. AMZ店铺库存销量表 (US店铺格式) - 有"库存总表"+"FBA补货表"
  // 2. CA店铺备货分析表 (CA店铺格式) - Sheet2 + 集成单表
  // 3. 多Sheet模板格式 - 有"产品"或"基础"
  // 4. 单Sheet 57列格式
  var isStoreFormat = names.some(function(n) { return n === "\u5e93\u5b58\u603b\u8868"; }) && names.some(function(n) { return n.indexOf("FBA\u8865\u8d27\u8868") >= 0 || n === "FBA\u8865\u8d27\u8868"; });
  if (isStoreFormat) {
    return parseStoreFormat(wb);
  }
  
  // CA格式: Sheet2存在, 且第2行有"FBA库存"+"海外仓库存"+"补货数量"特征列
  var isCaFormat = false;
  if (names.indexOf("Sheet2") >= 0) {
    var caWs = wb.Sheets["Sheet2"];
    if (caWs) {
      var caRaw = XLSX.utils.sheet_to_json(caWs, { header: 1, defval: "", raw: true });
      if (caRaw.length >= 2) {
        var caHdr2 = caRaw[1] || [];
        var hasFbaInv = caHdr2.some(function(v) { return ss(v) === "FBA\u5e93\u5b58"; });
        var hasOwInv = caHdr2.some(function(v) { return ss(v).indexOf("\u6d77\u5916\u4ed3") >= 0; });
        var hasReplQty = caHdr2.some(function(v) { return ss(v) === "\u8865\u8d27\u6570\u91cf"; });
        if (hasFbaInv && hasOwInv && hasReplQty) {
          isCaFormat = true;
        }
      }
    }
  }
  if (isCaFormat) {
    return parseStoreFormatCA(wb, snapD);
  }
  
  var isMulti = names.some(function(n) { return n.indexOf("\u4ea7\u54c1") >= 0 || n.indexOf("\u57fa\u7840") >= 0; });

  if (!isMulti) {
    // Fall back to single-sheet 57-col format
    return parseSingleSheet(wb);
  }

  // ====== Multi-sheet parsing ======
  var findSheet = function(keywords) {
    for (var ni = 0; ni < names.length; ni++) {
      for (var ki = 0; ki < keywords.length; ki++) { if (names[ni].indexOf(keywords[ki]) >= 0) return wb.Sheets[wb.SheetNames[ni]]; }
    }
    return null;
  };

  // Sheet 1: Product master
  var prodWs = findSheet(["\u4ea7\u54c1", "\u57fa\u7840"]);
  if (!prodWs) return [];
  var prod = readRows(prodWs);
  var pC = { owner: findCol(prod.hdr, ["\u8d1f\u8d23\u4eba"]), factory: findCol(prod.hdr, ["\u5de5\u5382"]), prodClass: findCol(prod.hdr, ["\u5206\u7c7b"]), brand: findCol(prod.hdr, ["\u54c1\u724c"]), itemCode: findCol(prod.hdr, ["SKU", "\u7f16\u53f7", "\u5b58\u8d27"]), pack: findCol(prod.hdr, ["PACK"]), boxQty: findCol(prod.hdr, ["\u88c5\u7bb1\u91cf"]), asin: findCol(prod.hdr, ["ASIN"]), fnsku: findCol(prod.hdr, ["FNSKU"]), model: findCol(prod.hdr, ["model"]), cost: findCol(prod.hdr, ["\u6210\u672c"]), len: findCol(prod.hdr, ["\u957f"]), wid: findCol(prod.hdr, ["\u5bbd"]), hei: findCol(prod.hdr, ["\u9ad8"]), weight: findCol(prod.hdr, ["\u91cd"]), whZone: findCol(prod.hdr, ["\u4ed3\u5e93\u5206\u533a", "\u5206\u533a"]) };

  // Build base rows from product sheet
  var skuMap = {};
  // Helper: find SKU by ASIN, code, or FNSKU
  var findSKU = function(row, asinCol, skuCol) {
    var a = ss(cellVal(row, asinCol));
    if (a && skuMap[a]) return skuMap[a];
    if (skuCol >= 0) { var c = ss(cellVal(row, skuCol)); if (c && skuMap[c]) return skuMap[c]; }
    return null;
  };
  var rows = [];
  prod.rows.forEach(function(r, idx) {
    var asin = ss(cellVal(r, pC.asin));
    var code = ss(cellVal(r, pC.itemCode));
    if (!asin && !code) return;
    var key = asin || code;
    var row = {
      id: idx, owner: ss(cellVal(r, pC.owner)), factory: ss(cellVal(r, pC.factory)), prodClass: ss(cellVal(r, pC.prodClass)),
      brand: ss(cellVal(r, pC.brand)), itemCode: code, pack: nn(cellVal(r, pC.pack)), boxQty: nn(cellVal(r, pC.boxQty)),
      asin: asin, fnsku: ss(cellVal(r, pC.fnsku)), model: ss(cellVal(r, pC.model)), cost: nnf(cellVal(r, pC.cost)),
      len: nnf(cellVal(r, pC.len)), wid: nnf(cellVal(r, pC.wid)), hei: nnf(cellVal(r, pC.hei)), weight: nnf(cellVal(r, pC.weight)), whZone: ss(cellVal(r, pC.whZone)),
      mFcst: 0, fbaA: 0, fbaT: 0, fbaI: 0, owArr: [0,0,0,0,0], whTot: 0,
      hdOver65: 0, hdOver40: 0, hdOver5: 0, hdUnder5: 0, hdBooked: 0, trNH2: 0, trT2: 0,
      aglPre: 0, facRem: 0, inPTot: 0, zyBk: 0,
      under90: 0, r90_110: 0, r110_140: 0, r140_180: 0, r180_200: 0, over200: 0,
      age100_160: 0, age100_160Amt: 0, age160_190: 0, age160_190Amt: 0, age190p: 0, age190pAmt: 0,
      isUrg: false, fcst4: 0, fcst5: 0, fcst6: 0, forecasts: [0,0,0,0,0,0], actuals: [0,0,0,0,0,0],
      owBatchesRaw: [], transitBatchesRaw: [], ow2fbaBatchesRaw: [], factoryBatchesRaw: [], dom2fbaBatchesRaw: [],
    };
    skuMap[key] = row;
    if (asin && asin !== key) skuMap[asin] = row;
    if (code && code !== key) skuMap[code] = row;
    rows.push(row);
  });

  // Sheet 2: Sales
  var salesWs = findSheet(["\u9500\u91cf", "\u9500\u552e"]);
  if (salesWs) {
    var sales = readRows(salesWs);
    var sAsin = findCol(sales.hdr, ["ASIN"]);
    var sSKU = findCol(sales.hdr, ["SKU", "\u7f16\u53f7"]);
    sales.rows.forEach(function(r) {
      var sku = findSKU(r, sAsin, sSKU); if (!sku) return;
      var ac = [], fc = [];
      for (var m = 0; m < 6; m++) { ac.push(nn(r[sAsin + 1 + m])); fc.push(nn(r[sAsin + 7 + m])); }
      sku.actuals = ac; sku.forecasts = fc;
      sku.mFcst = fc[0]; sku.fcst4 = fc[0]; sku.fcst5 = fc[1]; sku.fcst6 = fc[2];
    });
  }

  // Sheet 3: FBA
  var fbaWs = findSheet(["FBA"]);
  if (fbaWs) {
    var fba = readRows(fbaWs);
    var fAsin = findCol(fba.hdr, ["ASIN"]);
    var fSell = findCol(fba.hdr, ["\u53ef\u552e"]);
    var fTran = findCol(fba.hdr, ["\u8f6c\u8fd0"]);
    var fInb = findCol(fba.hdr, ["Inbound"]);
    fba.rows.forEach(function(r) {
      var sku = findSKU(r, fAsin, -1); if (!sku) return;
      sku.fbaA = nn(cellVal(r, fSell)); sku.fbaT = nn(cellVal(r, fTran)); sku.fbaI = nn(cellVal(r, fInb));
    });
  }

  // Sheet 4: OW inventory (batch level)
  var owWs = findSheet(["\u6d77\u5916\u4ed3\u5e93\u5b58", "\u6d77\u5916\u4ed3\u660e\u7ec6"]);
  if (owWs) {
    var ow = readRows(owWs);
    var oAsin = findCol(ow.hdr, ["ASIN"]);
    var oCode = findCol(ow.hdr, ["SKU", "\u5b58\u8d27\u7f16\u7801", "\u7f16\u53f7"]);
    var oQty = findCol(ow.hdr, ["\u5269\u4f59\u5e93\u5b58", "\u5269\u4f59"]);
    var oBox = findCol(ow.hdr, ["\u5269\u4f59\u7bb1"]);
    var oAge = findCol(ow.hdr, ["\u5e93\u9f84"]);
    var oWh = findCol(ow.hdr, ["\u5e93\u5b58\u4f4d\u7f6e", "\u4f4d\u7f6e"]);
    var oCon = findCol(ow.hdr, ["\u5408\u540c"]);
    var oContainer = findCol(ow.hdr, ["\u8d27\u67dc"]);
    var oDate = findCol(ow.hdr, ["\u63a5\u6536\u65f6\u95f4", "\u63a5\u6536"]);
    var oBxQ = findCol(ow.hdr, ["\u88c5\u7bb1\u91cf"]);
    ow.rows.forEach(function(r) {
      var sku = findSKU(r, oAsin, oCode); if (!sku) return;
      var qty = nn(cellVal(r, oQty)); if (qty <= 0) return;
      var wh = ss(cellVal(r, oWh));
      sku.whTot += qty;
      // 仓库分类: 支持ERP编码(WB01/JF01/BP01/JFZZ01/DFH01/TB01) 和 中文全称
      var whUp = (wh || "").toUpperCase();
      if (/^BP\d+/i.test(whUp) || whUp.indexOf("BP") >= 0 || whUp.indexOf("BEST") >= 0) sku.owArr[0] += qty;
      else if (/^(DFH|TB)\d+/i.test(whUp) || wh.indexOf("\u591a\u53d1") >= 0 || wh.indexOf("\u7279\u535a") >= 0) sku.owArr[1] += qty;
      else if (/^WB\d+/i.test(whUp) || wh.indexOf("\u672a\u534a") >= 0) sku.owArr[2] += qty;
      else if (/^JFZZ\d+/i.test(whUp) || wh.indexOf("\u4e2d\u8f6c") >= 0) sku.owArr[4] += qty;
      else if (/^JF\d+/i.test(whUp) || (wh.indexOf("\u4e5d\u65b9") >= 0 && wh.indexOf("\u4e2d\u8f6c") < 0) || wh.indexOf("\u60a6\u4fe1") >= 0) sku.owArr[3] += qty;
      else sku.owArr[1] += qty; // default to 多发货
      var recvD = parseDate(cellVal(r, oDate));
      var dynAge = recvD ? diffD(recvD, today()) : nn(cellVal(r, oAge));
      sku.owBatchesRaw.push({ qty: qty, age: dynAge, warehouse: wh, contractNo: ss(cellVal(r, oCon)), container: ss(cellVal(r, oContainer)), receiveDate: recvD, remainBox: nn(cellVal(r, oBox)), boxQty: nn(cellVal(r, oBxQ)) });
    });
  }

  // Sheet 5: OW→FBA shipments
  var ow2fbaWs = findSheet(["\u6d77\u5916\u4ed3\u53d1FBA", "\u6d77\u5916\u4ed3\u21d2FBA", "OW2FBA"]);
  if (ow2fbaWs) {
    var o2f = readRows(ow2fbaWs);
    var o2fAsin = findCol(o2f.hdr, ["ASIN"]);
    var o2fSKU = findCol(o2f.hdr, ["SKU", "\u7f16\u53f7"]);
    var o2fQty = findCol(o2f.hdr, ["\u603b\u5957\u6570", "\u5165\u5e93\u6570\u91cf", "\u603b\u6570\u91cf"]);
    var o2fDate = findCol(o2f.hdr, ["\u53d1\u8d27\u65f6\u95f4"]);
    var o2fWh = findCol(o2f.hdr, ["\u6d77\u5916\u4ed3"]);
    var o2fShip = findCol(o2f.hdr, ["\u8fd0\u8f93\u65b9\u5f0f"]);
    var o2fShipId = findCol(o2f.hdr, ["SHIPPING"]);
    var o2fCon = findCol(o2f.hdr, ["\u5408\u540c"]);
    o2f.rows.forEach(function(r) {
      var sku = findSKU(r, o2fAsin, o2fSKU); if (!sku) return;
      var qty = nn(cellVal(r, o2fQty)); if (qty <= 0) return;
      var method = ss(cellVal(r, o2fShip));
      var days = method.indexOf("UPS") >= 0 ? 7 : method.indexOf("LTL") >= 0 ? 20 : 35;
      var shipDate = parseDate(cellVal(r, o2fDate));
      var arriveDate = shipDate ? fmtD(addD(shipDate, days)) : "";
      sku.ow2fbaBatchesRaw.push({ qty: qty, shipDate: shipDate, arriveDate: arriveDate, method: method, warehouse: ss(cellVal(r, o2fWh)), shippingId: ss(cellVal(r, o2fShipId)), contractNo: ss(cellVal(r, o2fCon)) });
    });
  }

  // Sheet 6: Sea transit
  var seaWs = findSheet(["\u6d77\u8fd0", "\u5728\u9014"]);
  if (seaWs) {
    var sea = readRows(seaWs);
    var seaAsin = findCol(sea.hdr, ["ASIN"]);
    var seaSKU = findCol(sea.hdr, ["SKU", "\u7f16\u53f7"]);
    var seaQty = findCol(sea.hdr, ["\u6570\u91cf"]);
    var seaCon = findCol(sea.hdr, ["\u5408\u540c"]);
    var seaArr = findCol(sea.hdr, ["\u9884\u8ba1\u5230\u8fbe", "\u5230\u8fbe"]);
    var seaStat = findCol(sea.hdr, ["\u72b6\u6001"]);
    sea.rows.forEach(function(r) {
      var sku = findSKU(r, seaAsin, seaSKU); if (!sku) return;
      var qty = nn(cellVal(r, seaQty)); if (qty <= 0) return;
      sku.trT2 += qty;
      sku.transitBatchesRaw.push({ qty: qty, contractNo: ss(cellVal(r, seaCon)), arriveDate: parseDate(cellVal(r, seaArr)), status: ss(cellVal(r, seaStat)) });
    });
  }

  // Sheet 7: Factory
  var facWs = findSheet(["\u5de5\u5382"]);
  if (facWs) {
    var fac = readRows(facWs);
    var facAsin = findCol(fac.hdr, ["ASIN"]);
    var facSKU = findCol(fac.hdr, ["SKU", "\u5b58\u8d27\u7f16\u7801", "\u7f16\u53f7"]);
    var facFactory = findCol(fac.hdr, ["\u5de5\u5382"]);
    var facRemCol = findCol(fac.hdr, ["\u5de5\u5382\u5269\u4f59", "\u5269\u4f59"]);
    var facInP = findCol(fac.hdr, ["\u5728\u5236"]);
    var facZy = findCol(fac.hdr, ["\u4e2d\u8fdc"]);
    var facCon = findCol(fac.hdr, ["\u5408\u540c"]);
    var facDate = findCol(fac.hdr, ["\u9884\u8ba1\u4ea4\u8d27", "\u4ea4\u8d27\u65e5\u671f", "\u4ea4\u671f"]);
    var facNote = findCol(fac.hdr, ["\u5907\u6ce8"]);
    fac.rows.forEach(function(r) {
      var sku = findSKU(r, facAsin, facSKU); if (!sku) return;
      // Set factory name (first non-empty wins)
      var fn2 = ss(cellVal(r, facFactory));
      if (fn2 && !sku.factory) sku.factory = fn2;
      // Accumulate quantities
      var remQty = nn(cellVal(r, facRemCol));
      var inpQty = nn(cellVal(r, facInP));
      var zyQty = nn(cellVal(r, facZy));
      sku.facRem += remQty;
      sku.inPTot += inpQty;
      sku.zyBk += zyQty;
      // Build batch for each row with contract + date
      var conNo = ss(cellVal(r, facCon));
      var delDate = parseDate(cellVal(r, facDate));
      if (remQty > 0) {
        sku.factoryBatchesRaw.push({ qty: remQty, contractNo: conNo, arriveDate: delDate || fmtD(addD(snapD, 0)), status: "\u5de5\u5382\u5e93\u5b58", from: "\u5de5\u5382\u5e93\u5b58" });
      }
      if (inpQty > 0) {
        sku.factoryBatchesRaw.push({ qty: inpQty, contractNo: conNo, arriveDate: delDate || fmtD(addD(snapD, 18)), status: "\u5728\u5236", from: "\u5728\u5236" });
      }
      if (zyQty > 0) {
        sku.factoryBatchesRaw.push({ qty: zyQty, contractNo: conNo, arriveDate: delDate || fmtD(addD(snapD, 18)), status: "\u4e2d\u8fdc\u9884\u7ea6", from: "\u4e2d\u8fdc\u9884\u7ea6" });
      }
    });
  }

  // Sheet 8: Age
  var ageWs = findSheet(["\u5e93\u9f84"]);
  if (ageWs) {
    var age = readRows(ageWs);
    var ageAsin = findCol(age.hdr, ["ASIN"]);
    age.rows.forEach(function(r) {
      var sku = findSKU(r, ageAsin, -1); if (!sku) return;
      sku.under90 = nn(r[ageAsin + 1]); sku.r90_110 = nn(r[ageAsin + 2]); sku.r110_140 = nn(r[ageAsin + 3]);
      sku.r140_180 = nn(r[ageAsin + 4]); sku.r180_200 = nn(r[ageAsin + 5]); sku.over200 = nn(r[ageAsin + 6]);
      sku.age100_160 = nn(r[ageAsin + 7]); sku.age100_160Amt = nnf(r[ageAsin + 8]);
      sku.age160_190 = nn(r[ageAsin + 9]); sku.age160_190Amt = nnf(r[ageAsin + 10]);
      sku.age190p = nn(r[ageAsin + 11]); sku.age190pAmt = nnf(r[ageAsin + 12]);
    });
  }

  // Sheet 9/10: 国内直发FBA
  var d2fWs = findSheet(["\u56fd\u5185\u76f4\u53d1", "\u76f4\u53d1FBA", "\u56fd\u5185\u21d2FBA"]);
  if (d2fWs) {
    var d2f = readRows(d2fWs);
    var d2fAsin = findCol(d2f.hdr, ["ASIN"]);
    var d2fSKU = findCol(d2f.hdr, ["SKU", "\u7f16\u53f7"]);
    var d2fQty = findCol(d2f.hdr, ["\u6570\u91cf", "\u603b\u5957\u6570", "\u603b\u6570\u91cf"]);
    var d2fCon = findCol(d2f.hdr, ["\u5408\u540c"]);
    var d2fContainer = findCol(d2f.hdr, ["\u8d27\u67dc"]);
    var d2fShipDate = findCol(d2f.hdr, ["\u53d1\u8d27\u65e5\u671f", "\u53d1\u8d27"]);
    var d2fArrDate = findCol(d2f.hdr, ["\u9884\u8ba1\u5230\u8fbe", "\u5230\u8fbe\u65e5\u671f", "\u5230\u8fbe"]);
    var d2fStatus = findCol(d2f.hdr, ["\u72b6\u6001"]);
    d2f.rows.forEach(function(r) {
      var sku = findSKU(r, d2fAsin, d2fSKU); if (!sku) return;
      var qty = nn(cellVal(r, d2fQty)); if (qty <= 0) return;
      var shipDate = parseDate(cellVal(r, d2fShipDate));
      var arrDate = parseDate(cellVal(r, d2fArrDate));
      // Don't fallback here — simulate() dynamically computes from shipDate + pipe.dom2fbaDays
      sku.dom2fbaBatchesRaw.push({ qty: qty, contractNo: ss(cellVal(r, d2fCon)), container: ss(cellVal(r, d2fContainer)), shipDate: shipDate, arriveDate: arrDate, status: ss(cellVal(r, d2fStatus)) || "\u5728\u9014" });
    });
  }

  return rows;
}

/* ====== AMZ STORE FORMAT PARSER (用户实际店铺格式) ====== */
/* 适配"AMZ店铺库存销量表"格式: 库存总表+FBA补货表+销量预测表+其他Sheet */
/* 列序(库存总表): 0=负责人 1=SKU 2=ASIN 3=型号 4=类型 5=采购成本 */
/* 6=F30(月销) 7=A7(过去7天日均) 8=S30 9=S31-60 10=S61-90 */
/* 11=FBA库存 12=其中在途 13=海外仓合计 */
/* 14=Best pure 15=BP退货 16=猩猩 17=未半 18=大榕树 19=大榕树美东 */
/* 20=悦信 21=九方 22=多发货仓 */
/* 23=在途合计 24-27=4-7月入库 28=其中头程 29=工厂库存 */
function parseStoreFormat(wb) {
  var ws = wb.Sheets["\u5e93\u5b58\u603b\u8868"];
  if (!ws) return [];
  var raw = XLSX.utils.sheet_to_json(ws, { header: 1, defval: "", raw: true });
  if (raw.length < 3) return [];
  
  // 跳过2行表头, 从第3行开始读
  var rows = [];
  var startRow = 2;
  
  // 同时读取FBA补货表(可能含建议发货数量等用户已计算字段)
  var fbaSupplyMap = {};
  var fbaSupplyWs = wb.Sheets["FBA\u8865\u8d27\u8868"];
  if (fbaSupplyWs) {
    var supplyRaw = XLSX.utils.sheet_to_json(fbaSupplyWs, { header: 1, defval: "", raw: true });
    // 解析FBA补货表 - 假设双层表头, 第3行起是数据
    // 列序约: 0=负责人 1=FBA(SKU) 2=ASIN ...
    // 关键字段: 建议发货数量, FBA可售天数, UPS理论补货-整箱, LTL理论补货-整箱
    var supplyHdr1 = supplyRaw[0] || [];
    var supplyHdr2 = supplyRaw[1] || [];
    // 合并一级和二级表头 - 一级有则用一级,否则用二级
    var supplyHdrMerged = [];
    var maxLen = Math.max(supplyHdr1.length, supplyHdr2.length);
    for (var hi = 0; hi < maxLen; hi++) {
      var h1 = ss(supplyHdr1[hi]);
      var h2x = ss(supplyHdr2[hi]);
      supplyHdrMerged.push(h1 || h2x);
    }
    
    // 找几个关键列 (扫合并表头)
    var supColSku = -1, supColRecQty = -1, supColAva = -1, supColAvaTotal = -1, supColUps37 = -1, supColLtl68 = -1, supColTrend = -1, supColA7 = -1, supColA714 = -1, supColA1421 = -1, supColF30 = -1, supColBoxQty = -1, supColSegment = -1;
    for (var ci = 0; ci < supplyHdrMerged.length; ci++) {
      var h2 = supplyHdrMerged[ci];
      if (h2 === "FBA" && supColSku < 0) supColSku = ci; // 一级表头FBA = SKU列
      else if (h2.indexOf("SKU") >= 0 && supColSku < 0) supColSku = ci;
      if (h2.indexOf("\u5efa\u8bae\u53d1\u8d27\u6570\u91cf") >= 0) supColRecQty = ci;
      if (h2.indexOf("Ava\u5929\u6570") >= 0 && supColAva < 0) supColAva = ci;
      if (h2.indexOf("ava+tra+pro") >= 0) supColAvaTotal = ci;
      if (h2.indexOf("\u8865\u523037") >= 0 || h2.indexOf("UPS\u7406\u8bba\u8865\u8d27") >= 0) supColUps37 = ci;
      if (h2.indexOf("\u8865\u523068") >= 0 || h2.indexOf("LTL\u7406\u8bba\u8865\u8d27") >= 0) supColLtl68 = ci;
      if (h2 === "A7") supColA7 = ci;
      if (h2 === "A7-14") supColA714 = ci;
      if (h2 === "A14-21") supColA1421 = ci;
      if (h2 === "F30" && supColF30 < 0) supColF30 = ci;
      if (h2 === "\u88c5\u91cf" || h2 === "\u88c5\u7bb1\u91cf") supColBoxQty = ci; // 装量 或 装箱量
      if (h2 === "\u65b0\u5206\u6bb5" || h2.indexOf("\u5206\u6bb5") >= 0) supColSegment = ci; // 新分段
    }
    // 索引按SKU(=ASIN字段)
    for (var sri = 2; sri < supplyRaw.length; sri++) {
      var srow = supplyRaw[sri];
      if (!srow) continue;
      var sk = ss(srow[supColSku]);
      if (!sk) continue;
      fbaSupplyMap[sk] = {
        recQty: nn(srow[supColRecQty]),
        avaDays: nnf(srow[supColAva]),
        avaTotalDays: nnf(srow[supColAvaTotal]),
        ups37: nn(srow[supColUps37]),
        ltl68: nn(srow[supColLtl68]),
        a7: nnf(srow[supColA7]),
        a7_14: nnf(srow[supColA714]),
        a14_21: nnf(srow[supColA1421]),
        f30Daily: nnf(srow[supColF30]) / 30, // F30在用户表里是月销, 除30得日均
        boxQty: nn(srow[supColBoxQty]),    // 装量 (件/箱)
        segment: ss(srow[supColSegment])   // 新分段 (Standard-Size/Oversize/LargeBulky等)
      };
    }
  }
  
  // 同时读取销量预测表(获取月度预测)
  var fcstMap = {};
  var fcstWs = wb.Sheets["\u9500\u91cf\u9884\u6d4b\u8868"];
  if (fcstWs) {
    var fr = XLSX.utils.sheet_to_json(fcstWs, { header: 1, defval: "", raw: true });
    // 解析: 列1=SKU, 找"4月预测"~"8月预测"列
    var fcstColSku = 1;
    var fcstHdr2 = fr[1] || [];
    var fcstCols = [];
    for (var fi = 0; fi < fcstHdr2.length; fi++) {
      var h = ss(fcstHdr2[fi]);
      // 找"X月预测"
      if (/^\d+\u6708\u9884\u6d4b$/.test(h)) fcstCols.push({ idx: fi, name: h });
    }
    for (var fri = 2; fri < fr.length; fri++) {
      var fRow = fr[fri];
      if (!fRow) continue;
      var sku2 = ss(fRow[fcstColSku]);
      if (!sku2) continue;
      var monthlyFcst = fcstCols.map(function(c) { return nn(fRow[c.idx]); });
      fcstMap[sku2] = monthlyFcst;
    }
  }
  
  // 主循环: 读取库存总表
  for (var i = startRow; i < raw.length; i++) {
    var r = raw[i]; if (!r) continue;
    var sku = ss(r[1]); if (!sku || sku.indexOf("---") === 0) continue;
    
    var owner = ss(r[0]);
    var asin = ss(r[2]);
    var model = ss(r[3]);
    var prodClass = ss(r[4]) || "Pool";
    var cost = nnf(r[5]);
    var f30 = nn(r[6]);
    var a7 = nnf(r[7]);
    var s30 = nn(r[8]);
    var s31_60 = nn(r[9]);
    var s61_90 = nn(r[10]);
    var fbaTotal = nn(r[11]);
    var fbaInTransit = nn(r[12]);
    var fbaA = Math.max(0, fbaTotal - fbaInTransit);
    
    // 9个海外仓 (映射到5仓: BP, 多发货, 未半, 九方, 九方中转)
    var bp = nn(r[14]) + nn(r[15]); // BP + BP退货
    var duo = nn(r[22]) + nn(r[16]) + nn(r[18]) + nn(r[19]); // 多发货+猩猩+大榕树+大榕树美东
    var weiban = nn(r[17]); // 未半
    var jiufang = nn(r[21]) + nn(r[20]); // 九方+悦信
    var jfzz = 0; // 九方中转(原表无对应,默认0)
    var owArr = [bp, duo, weiban, jiufang, jfzz];
    
    var inTransitTotal = nn(r[23]);
    var inb_apr = nn(r[24]); // 4月入库
    var inb_may = nn(r[25]); // 5月入库
    var inb_jun = nn(r[26]); // 6月入库
    var inb_jul = nn(r[27]); // 7月入库
    var headProgram = nn(r[28]);
    var facRem = nn(r[29]);
    
    // FBA补货表的额外字段
    var supply = fbaSupplyMap[sku] || {};
    
    // 月度预测: 优先用销量预测表的数据,没有则用F30+S30/60/90推断
    // 用户Excel "销量预测表" 含 4-8月预测(5个月), 系统需要6个月
    // 按快照月对齐: snapDate月→fc[0], snapDate月+1→fc[1], ...
    // 销量预测表fcstMap[sku] = [4月预测, 5月预测, 6月预测, 7月预测, 8月预测]
    var fc;
    var monthlyFcst = fcstMap[sku];
    if (monthlyFcst && monthlyFcst.length > 0) {
      // 当前快照月(动态判断, 假设Excel最早是4月)
      // monthlyFcst[0] 对应 4月, [1]=5月, ...
      var excelStartMonth = 4; // Excel数据起点(用户表是4月开始的)
      // 按snapDate月份对齐: 取 fc[i] = monthlyFcst[snapMonth - excelStartMonth + i]
      var snapMonth = (new Date()).getMonth() + 1; // 1-12
      // 但snapDate可能是用户指定的日期, 这里简化: 直接用 [0..5] 切片, 不够6个则用最后值延伸
      fc = [];
      for (var ffi = 0; ffi < 6; ffi++) {
        if (ffi < monthlyFcst.length) {
          fc.push(monthlyFcst[ffi]);
        } else {
          // 不够6个月, 用最后已知值延伸
          fc.push(monthlyFcst[monthlyFcst.length - 1]);
        }
      }
    } else {
      var avgMonthly = (s30 + s31_60 + s61_90) / 3 || f30;
      fc = [f30, Math.round(avgMonthly), Math.round(avgMonthly), Math.round(avgMonthly), Math.round(avgMonthly), Math.round(avgMonthly)];
    }
    
    // 历史6月: 前3月用S数据, 后3月填0
    var ac = [0, 0, 0, s61_90, s31_60, s30];
    
    rows.push({
      id: i, owner: owner, factory: "", prodClass: supply.segment || prodClass,
      brand: "", itemCode: sku, pack: 1, boxQty: supply.boxQty || 1,
      asin: asin, fnsku: "", model: model, cost: cost,
      len: 0, wid: 0, hei: 0, weight: 0,
      mFcst: fc[0], fbaA: fbaA, fbaT: fbaInTransit, fbaI: 0,
      owArr: owArr, whTot: owArr.reduce(function(a, b) { return a + b; }, 0),
      hdOver65: 0, hdOver40: 0, hdOver5: 0, hdUnder5: 0, hdBooked: 0, trNH2: 0,
      trT2: inTransitTotal,
      aglPre: 0, facRem: facRem, inPTot: inTransitTotal, zyBk: 0,
      under90: 0, r90_110: 0, r110_140: 0, r140_180: 0, r180_200: 0, over200: 0,
      age100_160: 0, age100_160Amt: 0, age160_190: 0, age160_190Amt: 0, age190p: 0, age190pAmt: 0,
      isUrg: false, fcst4: fc[0], fcst5: fc[1], fcst6: fc[2],
      forecasts: fc, actuals: ac,
      owBatchesRaw: [], transitBatchesRaw: [], ow2fbaBatchesRaw: [], factoryBatchesRaw: [], dom2fbaBatchesRaw: [],
      // ====== 新增: 用户Excel里已有的字段(Step 3 滚动周期+双补货标准) ======
      a7: a7,                      // 过去7天日均
      a7_14: supply.a7_14 || 0,    // 8-14天日均  
      a14_21: supply.a14_21 || 0,  // 15-21天日均
      f30Daily: supply.f30Daily || (f30 / 30), // 未来30天日均
      ups37: supply.ups37 || 0,    // 用户Excel计算的"UPS补到37天"建议发货量
      ltl68: supply.ltl68 || 0,    // 用户Excel计算的"LTL补到68天"建议发货量
      recQtyFromExcel: supply.recQty || 0, // 用户Excel "建议发货数量"
      avaDays: supply.avaDays || 0, // FBA Ava天数
      avaTotalDays: supply.avaTotalDays || 0,
      // 月度入库数据(用于"月底近似"判断未来7天到货)
      monthlyInbound: { 4: inb_apr, 5: inb_may, 6: inb_jun, 7: inb_jul },
      marketplace: "US", // US标识(默认)
      // 销量趋势(基于A7 vs A7-14对比)
      trendType: (function() {
        var prev = supply.a7_14 || s30 / 30;
        var curr = a7;
        if (prev <= 0) return "stable";
        var change = (curr - prev) / prev;
        if (change > 0.3) return "surge"; // 暴增
        if (change < -0.3) return "drop"; // 下跌
        return "stable";
      })()
    });
  }
  return rows;
}

/* ====== 积加API 集成 ====== */
/* fetchJiajiaInventory: 分页拉取所有库存数据 */
/* jiajiaToRows: 把API返回转成系统的row结构 */

async function fetchJiajiaInventory(accessToken, onProgress) {
  // 后端版本: 直接调 open.gerpgo.com (服务器到服务器, 无CORS问题)
  var allRows = [];
  var page = 1;
  var pagesize = 100;
  var total = 0;
  var apiUrl = "https://open.gerpgo.com/api/open/purchase/store/inventory/page";
  while (true) {
    var resp = await fetch(apiUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", "accessToken": accessToken },
      body: JSON.stringify({ page: page, pagesize: pagesize, productState: 0, filterQuantity: false })
    });
    if (!resp.ok) throw new Error("API\u8bf7\u6c42\u5931\u8d25 (HTTP " + resp.status + ")");
    var json = await resp.json();
    if (json.code !== 200 && json.code !== 0) throw new Error("API\u8fd4\u56de\u9519\u8bef: " + (json.messages || []).join(", "));
    var rows = (json.data && json.data.rows) || [];
    allRows = allRows.concat(rows);
    total = (json.data && json.data.total) || allRows.length;
    if (onProgress) onProgress(allRows.length, total);
    if (rows.length < pagesize || allRows.length >= total) break;
    page++;
    if (page > 200) break;
  }
  return allRows;
}

/* 把积加API的"按SKU+仓库"返回, 聚合成系统的"按SKU"行结构 */
/* 同SKU多仓库 → 合并成1行, owArr按仓库分类 */
function jiajiaToRows(apiRows, snapDateStr) {
  // 按SKU聚合
  var bySku = {};
  apiRows.forEach(function(r) {
    var sku = r.sku;
    if (!sku) return;
    if (!bySku[sku]) {
      bySku[sku] = {
        sku: sku, asin: r.asin, msku: r.msku, fnsku: r.fnsku,
        spuName: r.spuName, brandName: r.brandName, categoryName: r.categoryName,
        productManagerAccountName: r.productManagerAccountName,
        singleQuantity: r.singleQuantity || 1,
        productDeliveryDays: r.productDeliveryDays || 0,
        ps: r.ps || 0,
        sum7ps: 0, sum30ps: 0, sum60ps: 0, sum90ps: 0,
        // 库龄分8段(全SKU合并)
        ageBuckets: [0, 0, 0, 0, 0, 0, 0, 0],
        warehouses: [], // 各仓库明细 [{name, type, qty, ...}]
        // 配送方式: afn=1是FBA配送
        afn: r.afn || 0
      };
    }
    var bucket = bySku[sku];
    // 销量取max(各仓库间应该一致)
    bucket.sum7ps = Math.max(bucket.sum7ps, r.sum7ps || 0);
    bucket.sum30ps = Math.max(bucket.sum30ps, r.sum30ps || 0);
    bucket.sum60ps = Math.max(bucket.sum60ps, r.sum60ps || 0);
    bucket.sum90ps = Math.max(bucket.sum90ps, r.sum90ps || 0);
    // 库龄累加各仓
    bucket.ageBuckets[0] += r.inventoryAge0to1Month || 0;
    bucket.ageBuckets[1] += r.inventoryAge1to2Month || 0;
    bucket.ageBuckets[2] += r.inventoryAge2to3Month || 0;
    bucket.ageBuckets[3] += r.inventoryAge3to6Month || 0;
    bucket.ageBuckets[4] += r.inventoryAge6to9Month || 0;
    bucket.ageBuckets[5] += r.inventoryAge9to11Month || 0;
    bucket.ageBuckets[6] += r.inventoryAge11to12Month || 0;
    bucket.ageBuckets[7] += r.inventoryAge12MonthUp || 0;
    // 仓库明细
    bucket.warehouses.push({
      name: r.warehouseName || ("Wh" + r.warehouseId),
      type: r.warehouseType || "",
      isFba: r.fbaWarehouse === true,
      country: r.warehouseCountry || "",
      available: r.availableQuantity || 0,
      good: r.goodAvailableQuantity || 0,
      defective: r.defectiveQuantity || 0,
      reserved: r.reservedQuantity || 0,
      inbound: r.inboundQuantity || 0, // 在途
      overseas: r.overseasQuantity || 0, // 海外仓在途
      fbaInbound: r.fbaInboundQuantity || 0,
      inboundReceiving: r.inboundReceiving || 0,
      inboundShipped: r.inboundShipped || 0,
      inboundWorking: r.inboundWorking || 0,
      purchaseQty: r.purchaseQuantity || 0, // 已下单
      lnQty: r.lnQuantity || 0, // 交货量
      plQty: r.plQuantity || 0,
      purchaseCost: r.purchaseCost || 0
    });
  });
  
  // 转成系统row结构
  var rows = [];
  var idx = 0;
  Object.keys(bySku).forEach(function(sku) {
    var b = bySku[sku];
    // 区分: FBA仓 / 海外仓 / 工厂仓
    var fbaA = 0, fbaT = 0, fbaI = 0;
    var owTotal = 0;
    var owByName = {};
    var facStock = 0;
    var inProd = 0;
    b.warehouses.forEach(function(w) {
      if (w.isFba) {
        fbaA += w.available;
        fbaT += w.inbound;
        fbaI += w.inboundReceiving + w.inboundWorking;
      } else if (w.type && w.type.indexOf("\u5de5\u5382") >= 0) {
        facStock += w.available;
      } else {
        // 海外仓/中转仓
        owTotal += w.available;
        owByName[w.name] = (owByName[w.name] || 0) + w.available;
      }
      // 在制 = 已下单 - 交货量
      inProd += Math.max(0, w.purchaseQty - w.lnQty);
    });
    
    // owArr 5槽: 暂时全部归到第1槽(用户Excel格式不同), 详细按owByName展示
    var owArr = [owTotal, 0, 0, 0, 0];
    
    var s30 = b.sum30ps;
    var f30Daily = s30 / 30;
    var a7 = b.ps || (b.sum7ps / 7);
    
    // 月度预测: API无, 用sum30ps延伸6个月 (后续用户可手填覆盖)
    var fc = [s30, s30, s30, s30, s30, s30];
    var ac = [0, b.sum90ps / 3, b.sum60ps / 2, b.sum30ps, b.sum30ps, 0]; // 粗略历史
    
    rows.push({
      id: idx++, owner: b.productManagerAccountName || "", factory: "",
      prodClass: b.categoryName || "Pool",
      brand: b.brandName || "", itemCode: sku, pack: 1, boxQty: b.singleQuantity || 1,
      asin: b.asin || "", fnsku: b.fnsku || b.msku || "", model: b.spuName || sku, cost: 0,
      len: 0, wid: 0, hei: 0, weight: 0,
      mFcst: s30, fbaA: fbaA, fbaT: fbaT, fbaI: fbaI,
      owArr: owArr, whTot: owTotal,
      hdOver65: 0, hdOver40: 0, hdOver5: 0, hdUnder5: 0, hdBooked: 0, trNH2: 0, trT2: 0,
      aglPre: 0, facRem: facStock, inPTot: inProd, zyBk: 0,
      under90: b.ageBuckets[0] + b.ageBuckets[1] + b.ageBuckets[2],
      r90_110: b.ageBuckets[3] / 3, r110_140: b.ageBuckets[3] / 3, r140_180: b.ageBuckets[3] / 3,
      r180_200: b.ageBuckets[4], over200: b.ageBuckets[4] + b.ageBuckets[5] + b.ageBuckets[6] + b.ageBuckets[7],
      age100_160: b.ageBuckets[3], age100_160Amt: 0,
      age160_190: b.ageBuckets[4] + b.ageBuckets[5], age160_190Amt: 0,
      age190p: b.ageBuckets[6] + b.ageBuckets[7], age190pAmt: 0,
      isUrg: false, fcst4: s30, fcst5: s30, fcst6: s30,
      forecasts: fc, actuals: ac,
      owBatchesRaw: [], transitBatchesRaw: [], ow2fbaBatchesRaw: [],
      factoryBatchesRaw: [], dom2fbaBatchesRaw: [],
      a7: a7, a7_14: 0, a14_21: 0, f30Daily: f30Daily,
      ups37: 0, ltl68: 0, recQtyFromExcel: 0,
      avaDays: a7 > 0 ? fbaA / a7 : 0, avaTotalDays: 0,
      monthlyInbound: {},
      // 配送方式: afn=1是FBA → 视为US默认; 后续可加CA/UK等区分
      marketplace: "US",
      trendType: "stable",
      // 仓库明细(供详情区显示)
      apiWarehouses: b.warehouses,
      apiOwByName: owByName
    });
  });
  return rows;
}

/* ====== CA STORE FORMAT PARSER (CA店铺备货分析表格式) ====== */
/* 适配"发货分析表-CA"格式: Sheet2 是单一集成主表 (40列) */
/* 列序定位 (按二级表头识别, 不写死列号): */
/*   SKU列(列2 一般), FBA库存, 海外仓库存, 总库存, 5/6/7月入库, */
/*   近7天/15天日均/近30天, 25.4-8月实际, 26.4-8月预测, 补货数量 */
function parseStoreFormatCA(wb, snapD) {
  var ws = wb.Sheets["Sheet2"];
  if (!ws) return [];
  var raw = XLSX.utils.sheet_to_json(ws, { header: 1, defval: "", raw: true });
  if (raw.length < 3) return [];
  
  // 一级表头 raw[0], 二级表头 raw[1]
  var hdr1 = raw[0] || [];
  var hdr2 = raw[1] || [];
  var hdrMerged = [];
  var maxLen = Math.max(hdr1.length, hdr2.length);
  for (var hi = 0; hi < maxLen; hi++) {
    var h1 = ss(hdr1[hi]);
    var h2x = ss(hdr2[hi]);
    hdrMerged.push(h2x || h1); // 优先二级
  }
  
  // 找列(动态识别)
  var col = {};
  for (var ci = 0; ci < hdrMerged.length; ci++) {
    var h = hdrMerged[ci];
    if (h === "SKU" && col.sku === undefined) col.sku = ci;
    else if (h === "MSKU" && col.msku === undefined) col.msku = ci;
    else if (h === "ASIN" && col.asin === undefined) col.asin = ci;
    else if (h === "\u578b\u53f7" && col.model === undefined) col.model = ci;
    else if (h === "\u5de5\u5382" && col.factory === undefined) col.factory = ci;
    else if (h === "\u7c7b\u578b" && col.prodClass === undefined) col.prodClass = ci;
    else if (h === "\u88c5\u91cf" && col.boxQty === undefined) col.boxQty = ci;
    else if (h === "PACK" && col.pack === undefined) col.pack = ci;
    else if (h === "FBA\u5e93\u5b58" && col.fba === undefined) col.fba = ci;
    else if (h === "\u6d77\u5916\u4ed3\u5e93\u5b58" && col.ow === undefined) col.ow = ci;
    else if (h === "\u603b\u5e93\u5b58" && col.totalInv === undefined) col.totalInv = ci;
    else if (h === "5\u6708\u5165\u5e93" && col.may === undefined) col.may = ci;
    else if (h === "6\u6708\u5165\u5e93" && col.jun === undefined) col.jun = ci;
    else if (h === "7\u6708\u5165\u5e93" && col.jul === undefined) col.jul = ci;
    else if (h === "\u8fd17\u5929\u9500\u91cf" && col.s7 === undefined) col.s7 = ci;
    else if (h === "15\u5929\u65e5\u5747" && col.d15 === undefined) col.d15 = ci;
    else if (h === "\u8fd130\u5929\u9500\u91cf" && col.s30 === undefined) col.s30 = ci;
    else if (h === "26.4\u6708\u9884\u6d4b" && col.f4 === undefined) col.f4 = ci;
    else if (h === "26.5\u6708\u9884\u6d4b" && col.f5 === undefined) col.f5 = ci;
    else if (h === "26.6\u6708\u9884\u6d4b" && col.f6 === undefined) col.f6 = ci;
    else if (h === "26.7\u6708\u9884\u6d4b" && col.f7 === undefined) col.f7 = ci;
    else if (h === "26.8\u6708\u9884\u6d4b" && col.f8 === undefined) col.f8 = ci;
    else if (h === "25.4\u6708" && col.a4 === undefined) col.a4 = ci;
    else if (h === "25.5\u6708" && col.a5 === undefined) col.a5 = ci;
    else if (h === "25.6\u6708" && col.a6 === undefined) col.a6 = ci;
    else if (h === "25.7\u6708" && col.a7 === undefined) col.a7 = ci;
    else if (h === "25.8\u6708" && col.a8 === undefined) col.a8 = ci;
    else if (h === "\u8865\u8d27\u6570\u91cf" && col.replQty === undefined) col.replQty = ci;
  }
  
  if (col.sku === undefined) return [];
  
  var rows = [];
  for (var i = 2; i < raw.length; i++) {
    var r = raw[i]; if (!r) continue;
    var sku = ss(r[col.sku]); if (!sku || sku.indexOf("---") === 0) continue;
    
    var owner = ss(r[col.factory]) || "";
    var asin = ss(r[col.asin]);
    var model = ss(r[col.model]);
    var prodClass = ss(r[col.prodClass]) || "Pool";
    var bq = nn(r[col.boxQty]) || 1;
    var fba = nn(r[col.fba]);
    var ow = nn(r[col.ow]);
    var s7 = nn(r[col.s7]);
    var s30 = nn(r[col.s30]);
    var d15 = nnf(r[col.d15]);
    var inb_may = nn(r[col.may]);
    var inb_jun = nn(r[col.jun]);
    var inb_jul = nn(r[col.jul]);
    var f4 = nnf(r[col.f4]);
    var f5 = nnf(r[col.f5]);
    var f6 = nnf(r[col.f6]);
    var f7 = nnf(r[col.f7]);
    var f8 = nnf(r[col.f8]);
    var a4 = nnf(r[col.a4]);
    var a5 = nnf(r[col.a5]);
    var a6 = nnf(r[col.a6]);
    var a7 = nnf(r[col.a7]);
    var a8 = nnf(r[col.a8]);
    var replQty = nn(r[col.replQty]);
    
    // 6月预测 (CA表只有5月即26.4-26.8, 第6月用最后值延伸)
    var fc = [f4, f5, f6, f7, f8, f8];
    if (fc.every(function(x) { return x === 0; })) {
      // 没预测, 用近30天填
      fc = [s30, s30, s30, s30, s30, s30];
    }
    // 历史6月: 用25.4-25.8 (5个月) + 0
    var ac = [0, a4, a5, a6, a7, a8];
    
    // 海外仓: CA表只有总数, 全部归到"BP"槽位
    var owArr = [ow, 0, 0, 0, 0];
    
    rows.push({
      id: i, owner: owner, factory: ss(r[col.factory]) || "", prodClass: prodClass,
      brand: "", itemCode: sku, pack: nn(r[col.pack]) || 1, boxQty: bq,
      asin: asin, fnsku: ss(r[col.msku]), model: model, cost: 0,
      len: 0, wid: 0, hei: 0, weight: 0,
      mFcst: fc[0], fbaA: fba, fbaT: 0, fbaI: 0,
      owArr: owArr, whTot: ow,
      hdOver65: 0, hdOver40: 0, hdOver5: 0, hdUnder5: 0, hdBooked: 0, trNH2: 0,
      trT2: inb_may + inb_jun + inb_jul,
      aglPre: 0, facRem: 0, inPTot: inb_may + inb_jun + inb_jul, zyBk: 0,
      under90: 0, r90_110: 0, r110_140: 0, r140_180: 0, r180_200: 0, over200: 0,
      age100_160: 0, age100_160Amt: 0, age160_190: 0, age160_190Amt: 0, age190p: 0, age190pAmt: 0,
      isUrg: false, fcst4: f4, fcst5: f5, fcst6: f6,
      forecasts: fc, actuals: ac,
      owBatchesRaw: [], transitBatchesRaw: [], ow2fbaBatchesRaw: [], factoryBatchesRaw: [], dom2fbaBatchesRaw: [],
      // CA特有的字段(简化, 没有滚动周期A7/A14-21)
      a7: d15 || (s7 / 7) || 0, // 用15天日均近似A7
      a7_14: 0, a14_21: 0,
      f30Daily: f5 ? f5 / 30 : (s30 / 30),
      ups37: 0, ltl68: 0, // CA表没有用户算的UPS37/LTL68
      recQtyFromExcel: replQty, // 用户已算的"补货数量"
      avaDays: d15 > 0 ? fba / d15 : 0,
      avaTotalDays: 0,
      monthlyInbound: { 5: inb_may, 6: inb_jun, 7: inb_jul }, // 5/6/7月入库(无4月)
      marketplace: "CA", // CA标识 - 影响补货链路(直发FBA 45天)
      trendType: "stable" // CA表无法直接判断趋势
    });
  }
  return rows;
}

/* ====== SINGLE-SHEET 57-COL PARSER (fallback) ====== */
function parseSingleSheet(wb) {
  var ws = wb.Sheets[wb.SheetNames[0]];
  var raw = XLSX.utils.sheet_to_json(ws, { header: 1, defval: "", raw: true });
  if (raw.length < 3) return [];
  var rows = [];
  var startRow = 2;
  for (var sr = 0; sr < Math.min(raw.length, 10); sr++) {
    var testVal = ss(raw[sr] && raw[sr][COL.itemCode]);
    if (testVal && testVal !== "SKU" && testVal !== "SKU(\u8d27\u7269\u7f16\u53f7)" && testVal.length > 3) { startRow = sr; break; }
  }
  for (var i = startRow; i < raw.length; i++) {
    var r = raw[i]; if (!r || !r[COL.itemCode]) continue;
    var fA = nn(r[COL.fbaA]), fT = nn(r[COL.fbaT]), fI = nn(r[COL.fbaI]);
    var ac = [], fc = [];
    for (var m = 0; m < 6; m++) { ac.push(nn(r[COL.actS + m])); fc.push(nn(r[COL.fcstS + m])); }
    var owArr = [nn(r[COL.whBP]), nn(r[COL.whDuo]), nn(r[COL.whWB]), nn(r[COL.whJF]), nn(r[COL.whJFT])];
    rows.push({
      id: i, owner: ss(r[COL.owner]), factory: ss(r[COL.factory]), prodClass: ss(r[COL.prodClass]),
      brand: ss(r[COL.brand]), itemCode: ss(r[COL.itemCode]), pack: nn(r[COL.pack]), boxQty: nn(r[COL.boxQty]),
      asin: ss(r[COL.asin]), fnsku: ss(r[COL.fnsku]), model: ss(r[COL.model]), cost: nnf(r[COL.cost]),
      len: nnf(r[COL.len]), wid: nnf(r[COL.wid]), hei: nnf(r[COL.hei]), weight: nnf(r[COL.weight]),
      mFcst: fc[0], fbaA: fA, fbaT: fT, fbaI: fI,
      owArr: owArr, whTot: owArr.reduce(function(a, b) { return a + b; }, 0),
      hdOver65: nn(r[COL.hdOver65]), hdOver40: nn(r[COL.hdOver40]), hdOver5: nn(r[COL.hdOver5]),
      hdUnder5: nn(r[COL.hdUnder5]), hdBooked: nn(r[COL.hdBooked]), trNH2: nn(r[COL.trNH2]),
      trT2: nn(r[COL.hdOver65]) + nn(r[COL.hdOver40]) + nn(r[COL.hdOver5]) + nn(r[COL.hdUnder5]) + nn(r[COL.hdBooked]) + nn(r[COL.trNH2]),
      aglPre: nn(r[COL.aglPre]), facRem: nn(r[COL.facRem]), inPTot: nn(r[COL.inPTot]), zyBk: nn(r[COL.zyBk]),
      under90: nn(r[COL.under90]), r90_110: nn(r[COL.r90_110]), r110_140: nn(r[COL.r110_140]),
      r140_180: nn(r[COL.r140_180]), r180_200: nn(r[COL.r180_200]), over200: nn(r[COL.over200]),
      age100_160: nn(r[COL.age100_160]), age100_160Amt: nnf(r[COL.age100_160Amt]),
      age160_190: nn(r[COL.age160_190]), age160_190Amt: nnf(r[COL.age160_190Amt]),
      age190p: nn(r[COL.age190p]), age190pAmt: nnf(r[COL.age190pAmt]),
      isUrg: false, fcst4: fc[0], fcst5: fc[1], fcst6: fc[2],
      forecasts: fc, actuals: ac, owBatchesRaw: [], transitBatchesRaw: [], ow2fbaBatchesRaw: [], factoryBatchesRaw: [], dom2fbaBatchesRaw: [],
    });
  }
  return rows;
}


export { parseWorkbook, parseStoreFormat, parseStoreFormatCA, parseSingleSheet, jiajiaToRows, fetchJiajiaInventory };
