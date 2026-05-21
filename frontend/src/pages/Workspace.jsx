import { useState, useMemo, useRef, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import * as XLSX from "xlsx";
import { forecastsApi, jiajiaApi, warehousesApi, usersApi, snapshotsApi, shipmentsApi, shipmentTemplatesApi, workspaceApi, inboundDateOverrideApi } from "../api/client";

var T = { pg: "#f8fafc", card: "#fff", sec: "#f1f5f9", bd: "#e2e8f0", tx: "#1e293b", tx2: "#475569", tx3: "#94a3b8" };
var CLS_C = { "A\u7c7b": "#dc2626", "B\u7c7b": "#d97706", "C\u7c7b": "#2563eb", "D\u7c7b": "#7c3aed", "E\u7c7b": "#64748b" };
// 时效常量 (天):
//   factoryLead: 工厂下单→交货到 国内仓 (天)
//   factoryLeadOW: 工厂→海外仓 (走美国海运 ~45天)
//   factoryLeadDirectFBA: 工厂→CA/EU/中东 直发FBA (海运 ~65天 路远)
//   dom2fbaDays: 国内→FBA 总链路时间(老字段, 含仓库准备)
var PIPE = { fbaDays: 62, domesticToOW: 35, factoryLead: 18, factoryLeadOW: 45, factoryLeadDirectFBA: 65, containerLoad: 7, dom2fbaDays: 65, freqOWtoFBA: 14, freqDomToOW: 21, safetyBase: 28, surgeThreshold: 15, upsWarn: 7, ltlWarn: 20, maxBoxBatch: 200, tailBoxMerge: 5, upsRate: 0.85, ltlRate: 180, palletLoadKg: 450, palletMaxBox: 48, urgentDays: 10, observeDays: 21, sufficientDays: 52, caDirectFBA: 65, salesAlertPct: 30 };
var URG = { critical: { l: "\u7d27\u6025", c: "#dc2626", i: "\ud83d\udd34" }, urgent: { l: "\u504f\u4f4e", c: "#d97706", i: "\ud83d\udfe1" }, watch: { l: "\u5173\u6ce8", c: "#2563eb", i: "\ud83d\udfe2" }, safe: { l: "\u5145\u8db3", c: "#059669", i: "\u2705" }, excess: { l: "\u5197\u4f59", c: "#64748b", i: "\u26aa" }, discontinued: { l: "\u505c\u552e", c: "#94a3b8", i: "\u23f8\ufe0f" } };
var AGE_B = [{ k: "under90", l: "<90", c: "#dc2626" }, { k: "r90_110", l: "90-110", c: "#d97706" }, { k: "r110_140", l: "110-140", c: "#059669" }, { k: "r140_180", l: "140-180", c: "#2563eb" }, { k: "r180_200", l: "180-200", c: "#7c3aed" }, { k: "over200", l: ">200", c: "#64748b" }];
var OW_NAMES = ["BESTPURE", "\u591a\u53d1\u8d27", "\u672a\u534a\u56fd\u9645", "\u4e5d\u65b9&\u60a6\u4fe1", "\u4e5d\u65b9\u4e2d\u8f6c"];
var OW_COLORS = ["#059669", "#d97706", "#2563eb", "#7c3aed", "#64748b"];
var COL = {
  owner: 0, factory: 1, prodClass: 2, brand: 3, itemCode: 4, pack: 5, boxQty: 6, asin: 7, fnsku: 8, model: 9, cost: 10, len: 11, wid: 12, hei: 13, weight: 14,
  actS: 15, // 15-20: 6 months actual
  fcstS: 21, // 21-26: 6 months forecast
  fbaA: 27, fbaT: 28, fbaI: 29,
  whBP: 30, whDuo: 31, whWB: 32, whJF: 33, whJFT: 34,
  hdOver65: 35, hdOver40: 36, hdOver5: 37, hdUnder5: 38, hdBooked: 39, trNH2: 40, aglPre: 41,
  facRem: 42, inPTot: 43, zyBk: 44,
  under90: 45, r90_110: 46, r110_140: 47, r140_180: 48, r180_200: 49, over200: 50,
  age100_160: 51, age100_160Amt: 52, age160_190: 53, age160_190Amt: 54, age190p: 55, age190pAmt: 56
};
var MLABELS = (function() { var d = new Date(); var o = []; for (var i = 0; i < 6; i++) { var m = new Date(d.getFullYear(), d.getMonth() + i, 1); o.push((m.getMonth() + 1) + "\u6708"); } return o; })();

function nn(v) { var x = Number(v); if (isNaN(x) || v === "" || v == null) return 0; return Math.max(0, Math.round(x)); }
function nnf(v) { var x = Number(v); return isNaN(x) || v === "" || v == null ? 0 : x; }
function ss(v) { return v == null ? "" : String(v).trim(); }

// === 业务市场判定 ===
// 美国市场 = 有海外仓(BESTPURE/未半/九方/大榕树)走 海外仓→FBA  且 工厂海发到海外仓
// CA/EU/中东 = 没海外仓 工厂直发FBA (海运 65天)
function isUSMarket(r) {
  if (!r) return false;
  // 1. 优先看 SKU 主市场
  var mk = (r.marketplace || "").toUpperCase();
  if (mk === "US") return true;
  if (mk === "CA" || mk === "MX" || mk === "UK" || mk === "GB" || mk === "DE" || mk === "FR" || mk === "IT" || mk === "ES" || mk === "JP" || mk === "AE" || mk === "SA") return false;
  // 2. 看 apiCountries (G+ 库存接口)
  var countries = r.apiCountries || [];
  if (countries.length === 1 && countries[0] === "US") return true;
  if (countries.indexOf("US") >= 0) return true;
  return false;
}
function isDirectFBAMarket(r) {
  if (!r) return false;
  var mk = (r.marketplace || "").toUpperCase();
  // 直发 FBA 市场 - 没有海外仓 工厂直接发往 FBA (65天海运)
  // 用户确认: CA/MX (北美) + UK/GB/DE/FR/IT/ES (欧洲) + AE/SA (中东)
  // JP/AU 暂不算 (用户未选 - 后续如确认 再加)
  if (mk === "CA" || mk === "MX") return true;
  if (mk === "UK" || mk === "GB" || mk === "DE" || mk === "FR" || mk === "IT" || mk === "ES") return true;
  if (mk === "AE" || mk === "SA") return true;
  return false;
}

function today() { var d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
function addD(b, d) { return new Date(new Date(b).getTime() + Math.round(d) * 86400000); }
function fmtD(d) { return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
function diffD(a, b) { return Math.round((new Date(b) - new Date(a)) / 86400000); }
// 稳定的日期比较器 - 空/非法日期排到末尾, 跟 backend/src/services/simulate.js 保持一致
function cmpArriveDate(a, b) {
  var da = a.arriveDate ? new Date(a.arriveDate).getTime() : Number.MAX_SAFE_INTEGER;
  var db = b.arriveDate ? new Date(b.arriveDate).getTime() : Number.MAX_SAFE_INTEGER;
  if (isNaN(da)) da = Number.MAX_SAFE_INTEGER;
  if (isNaN(db)) db = Number.MAX_SAFE_INTEGER;
  return da - db;
}

function Chip(p) { var c = p.color || "#64748b"; return <span style={{ display: "inline-flex", alignItems: "center", gap: 2, padding: "1px 7px", borderRadius: 99, fontSize: 9, fontWeight: 600, color: c, background: c + "10", border: "1px solid " + c + "22", whiteSpace: "nowrap" }}>{p.children}</span>; }
function NI(p) { return <input type="number" value={p.value} onChange={function(ev) { p.onChange(Number(ev.target.value) || 0); }} style={{ width: p.w || 50, padding: "2px 4px", borderRadius: 4, border: "1.5px solid " + (p.accent || T.bd), fontSize: 10, fontWeight: 700, textAlign: "right", background: "#fffff0", outline: "none", fontFamily: "inherit" }} />; }

/* 发货建议 完整决策依据 - 用于 SuggestNI tooltip 
   mode = "theory" | "actual"
   owDetail = 海外仓库存按仓数组 (用于按仓拆分)
   pipeRef = 阈值参数 {urgentDays, observeDays, sufficientDays} */
function buildShipReason(tl, mode, owDetail, pipeRef) {
  if (!tl) return "";
  mode = mode || "theory";
  pipeRef = pipeRef || { urgentDays: 10, observeDays: 21, sufficientDays: 52 };
  var uT = pipeRef.urgentDays || 10;
  var oT = pipeRef.observeDays || 21;
  var sT = pipeRef.sufficientDays || 52;
  var zone = tl.replZone === "urgent" ? "\u7d27\u6025\u533a FBA<" + uT + "\u5929 \u2192 UPS+LTL\u540c\u53d1" 
    : tl.replZone === "observe" ? "\u89c2\u5bdf\u533a FBA " + uT + "-" + oT + "\u5929 \u2192 \u53ea\u53d1LTL"
    : tl.replZone === "sufficient" ? "\u5145\u8db3\u533a FBA " + oT + "-" + sT + "\u5929 \u2192 \u50a8\u5907LTL"
    : tl.replZone === "excess" ? "\u5197\u4f59\u533a FBA>" + sT + "\u5929 \u2192 \u4e0d\u53d1"
    : "";
  var lines = ["\ud83d\udce6 \u8865\u8d27\u51b3\u7b56[" + zone + "]"];
  
  if (mode === "theory") {
    // 理论值 - 不受海外仓约束
    if ((tl.rec_ups37_box || 0) > 0) {
      lines.push("UPS\u8865\u5230" + oT + "\u5929: " + tl.rec_ups37_box + "\u4ef6 (\u7406\u8bba)");
    } else {
      lines.push("UPS\u8865\u5230" + oT + "\u5929: 0\u4ef6 (\u4e0d\u9700)");
    }
    if ((tl.rec_ltl68_box || 0) > 0) {
      lines.push("LTL\u8865\u5230" + sT + "\u5929: " + tl.rec_ltl68_box + "\u4ef6 (\u7406\u8bba)");
    }
    if ((tl.rec_ups37_box || 0) + (tl.rec_ltl68_box || 0) > 0) {
      lines.push("\u603b\u7406\u8bba\u53d1\u91cf: " + ((tl.rec_ups37_box || 0) + (tl.rec_ltl68_box || 0)) + "\u4ef6");
    }
  } else {
    // 实际值 - 受海外仓约束 + 按仓拆分
    var totalActual = (tl.rec_ups37_actual || 0) + (tl.rec_ltl68_actual || 0);
    lines.push("\u5b9e\u9645\u53ef\u53d1: UPS " + (tl.rec_ups37_actual || 0) + " + LTL " + (tl.rec_ltl68_actual || 0) + " = " + totalActual + "\u4ef6");
    
    // 按仓拆分(优先大仓多发)
    if (owDetail && owDetail.length > 0 && totalActual > 0) {
      // 只算"自营仓" (不算 transit 中转仓)
      var ows = owDetail.filter(function(o) { return o.kind !== "transit"; });
      var totalOWQty = ows.reduce(function(a, o) { return a + (o.qty || 0); }, 0);
      if (totalOWQty > 0) {
        lines.push("");
        lines.push("\u6309\u4ed3\u62c6\u5206 (\u5404\u4ed3\u53d1\u8d27\u6307\u4ee4):");
        // 按比例分配, 大仓多发
        var remaining = totalActual;
        ows.sort(function(a, b) { return (b.qty || 0) - (a.qty || 0); });
        ows.forEach(function(o, idx) {
          var portion;
          if (idx === ows.length - 1) {
            portion = remaining; // 最后一个 拿剩余
          } else {
            portion = Math.min(o.qty || 0, Math.round(totalActual * (o.qty / totalOWQty)));
          }
          remaining -= portion;
          if (portion > 0) {
            lines.push("  \u2022 " + o.name + ": " + portion + "\u4ef6 (\u5e93\u5b58" + o.qty + ")");
          }
        });
      }
    }
    
    // 缺口提醒
    var totalShort = (tl.ups_shortage || 0) + (tl.ltl_shortage || 0);
    if (totalShort > 0) {
      lines.push("");
      lines.push("\u26a0 \u6d77\u5916\u4ed3\u4e0d\u8db3, \u7f3a\u53e3\u5171" + totalShort + "\u4ef6");
      lines.push("  \u9700\u7b49 \u5de5\u5382\u6d77\u53d1 / \u5728\u5236 / \u6d77\u8fd0\u8865\u8d27");
    }
  }
  
  return lines.join("\n");
}

/* SuggestNI - 输入框 + 建议数显示 + 一键应用 */
/* p.value, p.onChange, p.suggest, p.suggestReason, p.accent, p.w */
function SuggestNI(p) {
  var hasSuggest = p.suggest > 0;
  var diff = hasSuggest ? p.value - p.suggest : 0;
  return <div style={{ display: "inline-flex", alignItems: "center", gap: 1, position: "relative" }}>
    <input type="number" 
      value={p.value} 
      placeholder={hasSuggest && !p.value ? String(p.suggest) : ""}
      onChange={function(ev) { p.onChange(Number(ev.target.value) || 0); }} 
      style={{ width: p.w || 44, padding: "2px 4px", borderRadius: 4, border: "1.5px solid " + (p.accent || "#94a3b8"), fontSize: 10, fontWeight: 700, textAlign: "right", background: "#fffff0", outline: "none", fontFamily: "inherit" }} 
    />
    {hasSuggest && (
      <span 
        title={"\u63a8\u8350\u586b: " + p.suggest + (p.suggestReason ? "\n\n" + p.suggestReason : "")}
        onClick={function() { p.onChange(p.suggest); }}
        style={{ 
          fontSize: 8, 
          color: !p.value ? "#0891b2" : (Math.abs(diff) < p.suggest * 0.1 ? "#059669" : "#d97706"),
          cursor: "pointer", 
          padding: "1px 3px", 
          borderRadius: 3, 
          background: !p.value ? "#cffafe" : "transparent",
          fontWeight: 600,
          whiteSpace: "nowrap",
          userSelect: "none"
        }}
      >
        {!p.value ? "\u2728" + p.suggest : (Math.abs(diff) < p.suggest * 0.1 ? "\u2713" : "\u26a0")}
      </span>
    )}
  </div>;
}
function AgeBar(p) { if (!p.t) return null; return <div style={{ display: "flex", height: 6, borderRadius: 3, overflow: "hidden", background: T.bd }}>{p.b.filter(function(x) { return x.v > 0; }).map(function(x, i) { return <div key={i} title={x.l + ":" + x.v} style={{ width: (x.v / p.t * 100) + "%", background: x.c, minWidth: 2 }} />; })}</div>; }

/* ====== HELPER: read sheet rows, auto-skip headers ====== */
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

async function fetchJiajiaInventory(accessToken, filters, onProgress) {
  var allRows = [];
  var page = 1;
  var pagesize = 100; // API最大100/页
  var total = 0;
  // 代理路径: 前端调用 /api/jiajia/inventory, 后端转发到 open.gerpgo.com
  // 同源请求, 避免CORS拦截
  // 如果直接调用积加API失败(CORS), 改成本地后端代理
  var apiUrl = "/api/jiajia/inventory"; // 本期默认走后端代理
  // 备用: 也支持直调(后端不可用时), 用环境变量切换
  if (window && window.JIAJIA_DIRECT) {
    apiUrl = "https://open.gerpgo.com/api/open/purchase/store/inventory/page";
  }
  filters = filters || {};
  while (true) {
    // 带JWT (本地登录token), 后端 /api/jiajia/inventory 需要认证
    var jwtToken = (typeof localStorage !== "undefined") ? localStorage.getItem("jwt_token") : "";
    var headers = { "Content-Type": "application/json" };
    // accessToken 可选: 如果填了用填的, 否则后端用租户保存的自动管理的token
    if (accessToken) headers["accessToken"] = accessToken;
    if (jwtToken && !window.JIAJIA_DIRECT) {
      headers["Authorization"] = "Bearer " + jwtToken;
    }
    // 构造请求体: 加上用户选择的过滤条件
    var reqBody = { page: page, pagesize: pagesize };
    // productState: 0正常, 1停用. 默认0
    if (filters.stateNorm !== false) reqBody.productState = 0;
    // state: 商品状态 0异常 1正常. 默认1正常(只看正常的)
    if (filters.stateNorm !== false) reqBody.state = 1;
    // productTypeList: 0成品 1包材 2组合 3半成品. 默认[0]成品
    if (filters.productTypeNorm !== false) reqBody.productTypeList = [0];
    // filterQuantity: 是否过滤库存全0
    if (filters.noZero) reqBody.filterQuantity = true;
    // 仓库ID列表
    if (filters.warehouseIds && filters.warehouseIds.length > 0) reqBody.warehouseIds = filters.warehouseIds;
    // 负责人ID列表
    if (filters.ownerIds && filters.ownerIds.length > 0) reqBody.productManagerAccountIdList = filters.ownerIds;
    // SKU列表
    if (filters.skuList && filters.skuList.length > 0) reqBody.skuList = filters.skuList.slice(0, 50); // API限制50个
    
    var resp = await fetch(apiUrl, { method: "POST", headers: headers, body: JSON.stringify(reqBody) });
    if (!resp.ok) throw new Error("API\u8bf7\u6c42\u5931\u8d25 (HTTP " + resp.status + ")");
    var json = await resp.json();
    if (json.code !== 200 && json.code !== 0) throw new Error("API\u8fd4\u56de\u9519\u8bef: " + (json.messages || []).join(", "));
    var rows = (json.data && json.data.rows) || [];
    allRows = allRows.concat(rows);
    total = (json.data && json.data.total) || allRows.length;
    if (onProgress) onProgress(allRows.length, total);
    if (rows.length < pagesize || allRows.length >= total) break;
    page++;
    if (page > 200) break; // 安全上限: 2万SKU
  }
  return allRows;
}

/* 把积加API的"按SKU+仓库"返回, 聚合成系统的"按SKU"行结构 */
/* 同SKU多仓库 → 合并成1行, owArr按仓库分类 */
function jiajiaToRows(apiRows, snapDateStr, whClassMap, ownerNameToIdMap, transfers, sellings, salesAnalysis, fbaInventory, shipments) {
  whClassMap = whClassMap || {};
  ownerNameToIdMap = ownerNameToIdMap || {};
  transfers = transfers || [];
  sellings = sellings || [];
  salesAnalysis = salesAnalysis || [];
  fbaInventory = fbaInventory || [];
  shipments = shipments || []; // G+ /fulfillment/ship/delivery/page - 真实预计到货日
  
  // === 预处理 shipments - 建关联单号 → 真实到货日 映射 ===
  // 一个发货单 可能 关联多个调拨单/交货单 (relevanceCodeList)
  // 关联key用 调拨单号 (TF前缀) - 跟我们的 transfer.code 对得上
  // 真实数据(实测): expectArrivalDate (yyyy-MM-dd) 是 G+ 算的真实预计到货日
  var arrivalByCode = {}; // { TF1234567: {expectArrival, actualShip, status, transport} }
  shipments.forEach(function(sp) {
    if (!sp || !sp.relevanceCodeList) return;
    var arrInfo = {
      expectArrival: sp.expectArrivalDate || sp.receivingAt || "",
      actualShip: sp.shipmentDate || sp.confirmShipmentDate || "",
      shipmentCode: sp.code,
      shipmentStatus: sp.status,
      shipmentStatusName: sp.statusName,
      transport: sp.transportName || "",
      country: sp.country || "",
    };
    // 把 relevanceCodeList 的每个code 都映射到这个发货单
    (sp.relevanceCodeList || []).forEach(function(rc) {
      if (rc && rc.code) {
        // 优先 (后来的覆盖前面的, 即"最新一个发货单")
        // 但若已有 expectArrival 比新的更晚, 保留更晚的(代表更迟到货)
        var existing = arrivalByCode[rc.code];
        if (!existing || (arrInfo.expectArrival && arrInfo.expectArrival > existing.expectArrival)) {
          arrivalByCode[rc.code] = arrInfo;
        }
      }
    });
  });
  
  // === ⭐ 预处理 fbaInventory - 按SKU聚合(跨FBA仓累加) ===
  // 一个SKU 多个FBA仓 (US_FBA / EU_FBA / JP_FBA等) 各一行 - 聚合策略:
  //   库存: 累加 (各FBA仓库存独立)
  //   销量: 累加 (各FBA仓产生销量加起来=全球总)
  //   周转: 用 总库存/总日均 重新算 (不能简单平均单仓周转)
  //   库龄: 累加
  //   健康度: 取最差 (Low stock > Excess > Healthy)
  //   listingState: 收集 (跨仓拼接)
  var fbaInvBySku = {};
  fbaInventory.forEach(function(fi) {
    if (!fi) return;
    var key = fi.sku;
    if (!key) return;
    if (!fbaInvBySku[key]) {
      fbaInvBySku[key] = {
        // 库存累加
        availableQty: 0, onHandQty: 0, totalQuantity: 0,
        afnFulfillableQuantity: 0, afnFulfillableQuantityLocal: 0, afnFulfillableQuantityRemote: 0,
        mfnFulfillableQuantity: 0,
        inboundTotal: 0, workingQuantity: 0, shippedQuantity: 0, receivingQuantity: 0,
        reservedTransfers: 0, reservedProcessing: 0, reservedCustomerorders: 0,
        unsellableQuantity: 0, defectiveQty: 0, obsoleteQty: 0,
        // 销量累加 (亚马逊订单 + 多渠道)
        unitsOrdered7Days: 0, unitsOrdered15Days: 0, unitsOrdered30Days: 0,
        unitsOrdered60Days: 0, unitsOrdered90Days: 0,
        // ⭐ v0.4.8: 销量+库存按市场拆 (跟 backend/src/services/normalizer.js 保持一致)
        salesByCountry: {},
        invByCountry: {},
        // 库龄累加
        invAge0To30Days: 0, invAge31To60Days: 0, invAge61To90Days: 0,
        invAge91To180Days: 0, invAge181To270Days: 0, invAge271To330Days: 0,
        invAge331To365Days: 0, invAge365PlusDays: 0,
        // 健康度收集
        healthStatuses: [],
        listingStates: [], listingLevels: [],
        // FBA最低库存(亚马逊建议) - 累加
        fbaMinimumInventoryLevel: 0,
        // 仓库列表
        warehouseNames: [],
        warehouseCountries: [],
      };
    }
    var agg = fbaInvBySku[key];
    // 库存累加
    agg.availableQty += fi.availableQty || 0;
    agg.onHandQty += fi.onHandQty || 0;
    agg.totalQuantity += fi.totalQuantity || 0;
    agg.afnFulfillableQuantity += fi.afnFulfillableQuantity || 0;
    agg.afnFulfillableQuantityLocal += fi.afnFulfillableQuantityLocal || 0;
    agg.afnFulfillableQuantityRemote += fi.afnFulfillableQuantityRemote || 0;
    agg.mfnFulfillableQuantity += fi.mfnFulfillableQuantity || 0;
    agg.inboundTotal += fi.inboundTotal || 0;
    agg.workingQuantity += fi.workingQuantity || 0;
    agg.shippedQuantity += fi.shippedQuantity || 0;
    agg.receivingQuantity += fi.receivingQuantity || 0;
    agg.reservedTransfers += fi.reservedTransfers || 0;
    agg.reservedProcessing += fi.reservedProcessing || 0;
    agg.reservedCustomerorders += fi.reservedCustomerorders || 0;
    agg.unsellableQuantity += fi.unsellableQuantity || 0;
    agg.defectiveQty += fi.defectiveQty || 0;
    agg.obsoleteQty += fi.obsoleteQty || 0;
    // 销量累加 (亚马逊+多渠道总和)
    agg.unitsOrdered7Days += (fi.unitsOrdered7Days || 0);
    agg.unitsOrdered15Days += (fi.unitsOrdered15Days || 0);
    agg.unitsOrdered30Days += (fi.unitsOrdered30Days || 0);
    agg.unitsOrdered60Days += (fi.unitsOrdered60Days || 0);
    agg.unitsOrdered90Days += (fi.unitsOrdered90Days || 0);
    // ⭐ v0.4.8: 按市场拆销量 (跟 backend/src/services/normalizer.js 保持一致)
    var EU_COUNTRIES_V48 = ["EU","BE","DE","FR","ES","IT","NL","SE","TR","PL","IE","GB"];
    var fiCt = (fi.warehouseCountry || "").toUpperCase();
    var mk = "";
    if (fiCt === "UK") mk = "UK";
    else if (EU_COUNTRIES_V48.indexOf(fiCt) >= 0) mk = "EU";
    else if (fiCt === "SA") mk = "SA";
    else if (fiCt === "AE") mk = "AE";
    else mk = fiCt || "OTHER";
    if (mk) {
      if (!agg.salesByCountry[mk]) agg.salesByCountry[mk] = { ord7: 0, ord15: 0, ord30: 0, ord60: 0, ord90: 0 };
      agg.salesByCountry[mk].ord7  += (fi.unitsOrdered7Days  || 0);
      agg.salesByCountry[mk].ord15 += (fi.unitsOrdered15Days || 0);
      agg.salesByCountry[mk].ord30 += (fi.unitsOrdered30Days || 0);
      agg.salesByCountry[mk].ord60 += (fi.unitsOrdered60Days || 0);
      agg.salesByCountry[mk].ord90 += (fi.unitsOrdered90Days || 0);
      if (!agg.invByCountry[mk]) agg.invByCountry[mk] = { available: 0, inbound: 0, inboundWorking: 0, inboundReceiving: 0 };
      agg.invByCountry[mk].available += (fi.availableQty || 0);
      agg.invByCountry[mk].inbound   += (fi.inboundTotal || 0);
      agg.invByCountry[mk].inboundWorking   += (fi.workingQuantity || 0);
      agg.invByCountry[mk].inboundReceiving += (fi.receivingQuantity || 0);
    }
    // 库龄
    agg.invAge0To30Days += fi.invAge0To30Days || 0;
    agg.invAge31To60Days += fi.invAge31To60Days || 0;
    agg.invAge61To90Days += fi.invAge61To90Days || 0;
    agg.invAge91To180Days += fi.invAge91To180Days || 0;
    agg.invAge181To270Days += fi.invAge181To270Days || 0;
    agg.invAge271To330Days += fi.invAge271To330Days || 0;
    agg.invAge331To365Days += fi.invAge331To365Days || 0;
    agg.invAge365PlusDays += fi.invAge365PlusDays || 0;
    // 健康度
    if (fi.fbaInventoryLevelHealthStatus && agg.healthStatuses.indexOf(fi.fbaInventoryLevelHealthStatus) < 0) {
      agg.healthStatuses.push(fi.fbaInventoryLevelHealthStatus);
    }
    // listingState/Level
    (fi.listingStateList || []).forEach(function(ls) {
      if (agg.listingStates.indexOf(ls) < 0) agg.listingStates.push(ls);
    });
    (fi.listingLevelList || []).forEach(function(ll) {
      if (agg.listingLevels.indexOf(ll) < 0) agg.listingLevels.push(ll);
    });
    // FBA最低库存
    agg.fbaMinimumInventoryLevel += fi.fbaMinimumInventoryLevel || 0;
    // 仓库
    if (fi.warehouseName && agg.warehouseNames.indexOf(fi.warehouseName) < 0) {
      agg.warehouseNames.push(fi.warehouseName);
    }
    if (fi.warehouseCountry && agg.warehouseCountries.indexOf(fi.warehouseCountry) < 0) {
      agg.warehouseCountries.push(fi.warehouseCountry);
    }
  });
  
  // === 预处理 salesAnalysis - 按SKU聚合(跨店铺/MSKU) ===
  // 一个 sku 可能多个 marketName/asin 行 - 聚合: 周转取最大(整体最不紧急), 库存累加, 日均累加
  var saBySku = {}; // { sku: { fbaTurnover, fbaQuantity, listingState, invAge, averageDailySales, ... } }
  salesAnalysis.forEach(function(sa) {
    if (!sa) return;
    var key = sa.sku || sa.product;
    if (!key) return;
    if (!saBySku[key]) {
      saBySku[key] = {
        // 周转: 取多店铺中的最小值(最紧急的一个) - 但若有0值要处理
        fbaTurnoverMin: null,
        libraryTurnoverMin: null,
        // 库存: 累加 (跨店铺/MSKU)
        fbaQuantity: 0, fbmQuantity: 0, mfnQuantity: 0,
        inboundQuantity: 0, shippedQuantity: 0, receivingQuantity: 0,
        reservedTransfers: 0, reservedProcessing: 0, reservedCustomerOrders: 0,
        // 日均: 累加 (跨店铺销量加起来)
        averageDailySales: 0,
        // listingState: 拼接 (多店铺各有状态)
        listingStates: [],
        // 库龄8段: 累加(只在第一次或合并 - 先累加)
        invAge: { "0to30": 0, "31to60": 0, "61to90": 0, "91to180": 0, "181to270": 0, "271to330": 0, "331to365": 0, "365up": 0 },
      };
    }
    var agg = saBySku[key];
    // 周转 取最小值 (最紧急)
    var ft = sa.fbaTurnover;
    if (ft != null && ft > 0) {
      if (agg.fbaTurnoverMin == null || ft < agg.fbaTurnoverMin) agg.fbaTurnoverMin = ft;
    }
    var lt = sa.libraryTurnover;
    if (lt != null && lt > 0) {
      if (agg.libraryTurnoverMin == null || lt < agg.libraryTurnoverMin) agg.libraryTurnoverMin = lt;
    }
    // 库存累加
    agg.fbaQuantity += sa.fbaQuantity || 0;
    agg.fbmQuantity += sa.fbmQuantity || 0;
    agg.mfnQuantity += sa.mfnQuantity || 0;
    agg.inboundQuantity += sa.inboundQuantity || 0;
    agg.shippedQuantity += sa.shippedQuantity || 0;
    agg.receivingQuantity += sa.receivingQuantity || 0;
    agg.reservedTransfers += sa.reservedTransfers || 0;
    agg.reservedProcessing += sa.reservedProcessing || 0;
    agg.reservedCustomerOrders += sa.reservedCustomerOrders || 0;
    agg.averageDailySales += sa.averageDailySales || 0;
    // listingState 收集
    if (sa.listingState && agg.listingStates.indexOf(sa.listingState) < 0) {
      agg.listingStates.push(sa.listingState);
    }
    // 库龄 - invAgeList 是数组形如 [{label:"库龄（0~30）", value:325}, ...]
    if (Array.isArray(sa.invAgeList)) {
      sa.invAgeList.forEach(function(ag) {
        var v = ag.value || 0;
        var lbl = ag.label || "";
        if (lbl.indexOf("0~30") >= 0) agg.invAge["0to30"] += v;
        else if (lbl.indexOf("31~60") >= 0) agg.invAge["31to60"] += v;
        else if (lbl.indexOf("61~90") >= 0) agg.invAge["61to90"] += v;
        else if (lbl.indexOf("91~180") >= 0) agg.invAge["91to180"] += v;
        else if (lbl.indexOf("181~270") >= 0) agg.invAge["181to270"] += v;
        else if (lbl.indexOf("271~330") >= 0) agg.invAge["271to330"] += v;
        else if (lbl.indexOf("331~365") >= 0) agg.invAge["331to365"] += v;
        else if (lbl.indexOf("365") >= 0) agg.invAge["365up"] += v;
      });
    }
  });
  
  // === 预处理 sellings - 按SKU聚合销量 ===
  // 一个SKU可能跨多个MSKU/店铺/站点 - 销量需累加
  // 关联键: selling.product (G+里的SKU) → 等于 inventory.sku
  var salesBySku = {}; // { sku: { d7, d15, d30, ps, fbaQuantity, fbmQuantity, mfnQuantity, asin, fnsku, msku } }
  sellings.forEach(function(s) {
    if (!s) return;
    var key = s.product || s.sku || s.sellerSku;
    if (!key) return;
    if (!salesBySku[key]) {
      salesBySku[key] = {
        sevenPs: 0, fifteenPs: 0, thirtyPs: 0,
        yesterdayPs: 0, todayPs: 0,
        fbaQuantity: 0, fbmQuantity: 0, mfnQuantity: 0,
        // ⭐ 商品标识字段 (从 selling 接口补 ASIN/FNSKU/MSKU)
        asin: "", fnsku: "", msku: "",
      };
    }
    var agg = salesBySku[key];
    // ASIN/FNSKU/MSKU 取第一个非空值 (跨店铺一致)
    if (!agg.asin && s.asin) agg.asin = s.asin;
    if (!agg.fnsku && s.fnsku) agg.fnsku = s.fnsku;
    if (!agg.msku && (s.sellerSku || s.msku)) agg.msku = s.sellerSku || s.msku;
    // 累加销量(跨店铺累加)
    agg.sevenPs    += s.sevenPs    || 0;
    agg.fifteenPs  += s.fifteenPs  || 0;
    agg.thirtyPs   += s.thirtyPs   || 0;
    agg.yesterdayPs += s.yesterdayPs || 0;
    agg.todayPs    += s.todayPs    || 0;
    // 库存数也累加(粗略, 准确数据用 inventory接口)
    agg.fbaQuantity += s.fbaQuantity || 0;
    agg.fbmQuantity += s.fbmQuantity || 0;
    agg.mfnQuantity += s.mfnQuantity || 0;
  });
  
  // === 预处理 transfers - 按 SKU 聚合到 dom2fba / ow2fba / dom2ow batches ===
  // ⚠ 分类逻辑跟 backend/src/services/transferClassifier.js 保持一致 - 改这里也要改那里
  // 字段说明: 
  //   cnWarehouse: 调出仓是否中国
  //   fbaArrivalWarehouseFlag: 调入仓是否FBA
  //   detail[].product: SKU code
  //   detail[].quantity: 调拨总量  
  //   detail[].inboundQuantity: 已入库 (差额=在途量)
  //   status: on_the_way (在途) / approve (已批准未出库)
  // 拆分规则:
  //   cn=T, fba=T → dom2fba (国内直发FBA)
  //   cn=F, fba=T → ow2fba  (海外仓⇒FBA)
  //   cn=T, fba=F → dom2ow  (国内⇒海外仓)
  //   cn=F, fba=F → ow2ow   (海外仓⇒海外仓)
  function classifyTransferFe(tf) {
    var fromCn = tf.cnWarehouse === true;
    var toFba = tf.fbaArrivalWarehouseFlag === true;
    if (fromCn && toFba) return "dom2fba";
    if (!fromCn && toFba) return "ow2fba";
    if (fromCn && !toFba) return "dom2ow";
    return "ow2ow";
  }
  var transferBySku = {}; // { sku: [{type, qty, fromWh, toWh, status, deliveryDate, transportName}, ...] }
  var transferAnomalies = []; // 收集异常 (qty 错乱 / 字段诊断不通过)
  transfers.forEach(function(tf) {
    if (!tf || !tf.detail || !Array.isArray(tf.detail)) return;
    var batchType = classifyTransferFe(tf);
    
    tf.detail.forEach(function(d) {
      var sku = d.product;
      if (!sku) return;
      var quantity = d.quantity || 0;
      var inboundQty = d.inboundQuantity || 0;
      var qty = quantity - inboundQty; // 在途量
      // 异常: 已入库超过总量 - 记录但按 0 处理
      if (qty < 0) {
        transferAnomalies.push({ type: "transfer_qty_negative", transferCode: tf.code || "(unknown)", detail: "inboundQuantity (" + inboundQty + ") > quantity (" + quantity + ") for SKU " + sku });
        return;
      }
      if (qty <= 0) return; // 已全部入库
      if (!transferBySku[sku]) transferBySku[sku] = [];
      // ⭐ 关联发货单 - 拿真实到货日
      var realArrival = arrivalByCode[tf.code];  // 用调拨单号匹配
      transferBySku[sku].push({
        type: batchType,
        qty: qty,
        from: tf.warehouseName || "",
        to: tf.arrivalWarehouseName || "",
        status: tf.status,
        statusName: tf.statusName,
        code: tf.code, // 调拨单号
        // ⭐ 合同号 (来自 G+ 调拨单详情 item->memo) - 发货指令需要
        contractNo: d.memo || "",
        deliveryDate: tf.deliveryDate || tf.expectShipmentDate || "",
        transportName: tf.transportName || "",
        // ⭐ 真实到货日 (来自G+ 发货单接口) - 优先用这个, 否则估算
        realExpectArrival: realArrival ? realArrival.expectArrival : "",
        realActualShip: realArrival ? realArrival.actualShip : "",
        shipmentStatusName: realArrival ? realArrival.shipmentStatusName : "",
      });
    });
  });
  if (transferAnomalies.length > 0 && typeof console !== "undefined") {
    console.warn("[transfer anomalies] " + transferAnomalies.length + " 条, 前 5 条:", transferAnomalies.slice(0, 5));
  }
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
    // ⭐ EU FBA 按仓名拆分 (LEJING:EU_FBA / LEJING:UK_FBA)
    var fbaByEuWh = {};
    // ⭐ v0.4.6: 国内直发FBA 中转仓库存 (算可用, 跟 backend/services/normalizer.js 保持一致)
    var dom2fbaTransitByName = {};
    var dom2fbaTransitTotal = 0;
    var EU_COUNTRIES_FE = ["EU","UK","GB","DE","FR","IT","ES"];
    var isEuCountryFe = function(c) { return c && EU_COUNTRIES_FE.indexOf(c.toUpperCase()) >= 0; };
    // 从 warehouseName 拆解 店铺/站点 - 格式 "AQUAZON:US_FBA"
    var skuStores = new Set();    // 该SKU涉及的所有店铺
    var skuStations = new Set();  // 该SKU涉及的所有站点 (US/CA/UK等)
    var skuCountries = new Set(); // 国家 (warehouseCountry)
    var primaryStore = "";        // 第1个非空店铺(用作主店铺)
    var primaryStation = "";
    b.warehouses.forEach(function(w) {
      // 拆解 warehouseName: "AQUAZON:US_FBA" → store="AQUAZON", station="US_FBA"
      var wname = w.name || "";
      var colonIdx = wname.indexOf(":");
      if (colonIdx > 0) {
        var st = wname.substring(0, colonIdx).trim();
        var stn = wname.substring(colonIdx + 1).trim();
        if (st) { skuStores.add(st); if (!primaryStore) primaryStore = st; }
        if (stn) { skuStations.add(stn); if (!primaryStation) primaryStation = stn; }
      }
      if (w.country) skuCountries.add(w.country);
      
      // 改判定: 仓库分类优先级 - ⚠ 跟 backend/src/services/normalizer.js 保持一致
      // 1) whClassMap 里有该仓库 → 用 type (settings 配置最准)
      // 2) 字符串兜底: FBA / 国内 / 海外仓
      // ⚠ v0.4.5 曾加 中转/RMA/虚拟 字符串兜底, 已回退 (业务规则不同, 见 v0.4.6)
      var typeStr = (w.type || "").toString();
      var nameStr = (w.name || "").toString();
      var nameUpper = nameStr.toUpperCase();
      var classFromMap = whClassMap[nameStr];
      var stdType = "";
      if (classFromMap && classFromMap.type) {
        stdType = classFromMap.type;
      } else {
        var isFbaWarehouse = w.isFba === true 
          || typeStr.toUpperCase() === "FBA"
          || typeStr.toUpperCase().indexOf("FBA") >= 0 
          || nameUpper.indexOf("_FBA") >= 0
          || nameUpper.indexOf(":FBA") >= 0;
        if (isFbaWarehouse) {
          stdType = "fba";
        } else if (w.country === "CN") {
          stdType = "supplier";
        } else {
          stdType = "overseas";
        }
      }
      
      // 用户业务规则: 跟后端 normalizer.js 保持一致
      // - rma:             不可售, 完全跳过
      // - transit:         报关清关用, 不算可用 (灰色显示)
      // - transit_dom2fba: 国内直发FBA 在途, 算可用 (工作台"国内直发FBA"列显示)
      if (stdType === "rma") {
        // RMA / 虚拟仓 完全跳过
      } else if (stdType === "transit") {
        // 中转仓 (报关清关用) - 灰色显示, 不算周转
        if (!owByName.__transit) owByName.__transit = {};
        var trAvailable = w.available || 0;
        var trInbound = w.inbound || 0;
        owByName.__transit[w.name] = (owByName.__transit[w.name] || 0) + trAvailable + trInbound;
      } else if (stdType === "transit_dom2fba") {
        // ⭐ v0.4.6: 国内直发FBA 中转仓 - 算可用
        var d2fAvailable = w.available || 0;
        var d2fInbound = w.inbound || 0;
        var d2fTotal = d2fAvailable + d2fInbound;
        dom2fbaTransitByName[w.name] = (dom2fbaTransitByName[w.name] || 0) + d2fTotal;
        dom2fbaTransitTotal += d2fTotal;
      } else if (stdType === "fba") {
        // ⭐ FBA 可售 = available - defective (次品不可售, 业务规则)
        // 跟后端 normalizer.js:443 对齐
        var fbaWAvail = Math.max(0, (w.available || 0) - (w.defective || 0));
        var fbaWInbound = w.inbound || 0;
        var fbaWReceiving = (w.inboundReceiving || 0) + (w.inboundWorking || 0);
        
        fbaA += fbaWAvail;
        fbaT += fbaWInbound;
        fbaI += fbaWReceiving;
        
        // ⭐ EU 国家按仓拆 (UK/DE/FR/IT/ES)
        if (isEuCountryFe(w.country)) {
          var whK = w.name || ("Unknown_" + (w.country || "EU"));
          if (!fbaByEuWh[whK]) {
            fbaByEuWh[whK] = { a: 0, t: 0, i: 0, country: w.country || "" };
          }
          fbaByEuWh[whK].a += fbaWAvail;
          fbaByEuWh[whK].t += fbaWInbound;
          fbaByEuWh[whK].i += fbaWReceiving;
        }
      } else if (stdType === "supplier") {
        // 工厂列: 包括 供应商仓 + 中国自营品牌仓 (品-/优品-)
        facStock += w.available || 0;
        // 修bug: 工厂仓也可能有在途(供应商发货中)
        // 但这跟 inProd(在制)概念不同, 暂不计入facStock
      } else {
        // overseas + thirdparty 都归 海外仓显示
        // 修bug #2: 海外仓也含在途数据(inboundQuantity), 之前完全漏算!
        // ⭐ 海外仓在库 = available - defective (次品不可售, 业务规则)
        //    在途 inbound 不扣 (在途货还没到, 次品判定要到货后才能确认)
        // 跟后端 normalizer.js:472 对齐
        var owAvailable = Math.max(0, (w.available || 0) - (w.defective || 0));
        var owInbound = w.inbound || 0;  // 海外仓的在途 (不扣次品)
        owTotal += owAvailable + owInbound;
        owByName[w.name] = (owByName[w.name] || 0) + owAvailable + owInbound;
      }
      // 在制 = 已下单 - 交货量
      inProd += Math.max(0, (w.purchaseQty || 0) - (w.lnQty || 0));
    });
    
    // ⭐ 漏洞#1 修复: 海外仓→海外仓 调拨在途
    // (报关→BESTPURE / BP-HK→LEJING)
    // 把这些"在路上的"加到 目标海外仓的"待入库" - 显示形如 BES40+50→
    var ow2owIncoming = {};  // { 仓库名: 在途到此仓的总量 }
    (transferBySku[sku] || []).forEach(function(tb) {
      if (tb.type === "ow2ow" && tb.qty > 0 && tb.to) {
        ow2owIncoming[tb.to] = (ow2owIncoming[tb.to] || 0) + tb.qty;
      }
    });
    
    // 推断 marketplace (US/CA/UK) - 取第1个国家
    var marketplace = "US";
    if (skuCountries.size > 0) {
      var firstCountry = Array.from(skuCountries)[0];
      if (firstCountry) marketplace = firstCountry.toUpperCase();
    }
    
    // ⭐ 数据守卫: 直发FBA市场 (CA/MX/EU/中东) - 业务上不应有海外仓库存
    // 如果出现 - 警告 + 标记 (但保留数据用于诊断)
    var directFBAMkts = ["CA","MX","UK","GB","DE","FR","IT","ES","AE","SA"];
    var isDirectMkt = directFBAMkts.indexOf(marketplace) >= 0;
    var owDataAnomaly = null;
    if (isDirectMkt && owTotal > 0) {
      // 收集异常仓
      var anomalyWh = Object.keys(owByName).filter(function(k){ return k !== "__transit" && (owByName[k] || 0) > 0; });
      owDataAnomaly = {
        marketplace: marketplace,
        whTot: owTotal,
        warehouses: anomalyWh,
        msg: marketplace + "\u5e02\u573a\u4e0d\u5e94\u6709\u6d77\u5916\u4ed3\u5e93\u5b58 - \u6570\u636e\u53ef\u80fd\u9519\u8bef",
      };
      if (typeof console !== "undefined") {
        console.warn("[\u6570\u636e\u5b88\u536b] " + sku + " " + owDataAnomaly.msg + ": " + JSON.stringify(anomalyWh) + " whTot=" + owTotal);
      }
    }
    
    // owArr 5槽: 暂时全部归到第1槽(用户Excel格式不同), 详细按owByName展示
    var owArr = [owTotal, 0, 0, 0, 0];
    
    var a7 = b.ps || (b.sum7ps / 7);
    
    // 月度预测 - 基于销量趋势(环比) 算法
    // G+ 返回 sum30/60/90 总销量, 可以推算近3个月各自的日均, 算环比趋势
    var s30 = b.sum30ps || 0;            // 近30天总销量
    var s60 = b.sum60ps || s30 * 2;      // 近60天 (兜底2倍)
    var s90 = b.sum90ps || s30 * 3;      // 近90天 (兜底3倍)
    var f30Daily = s30 / 30;             // 近30天日均 (供其他逻辑用)
    var dailyM1 = f30Daily;                          // 近30天日均
    var dailyM2 = Math.max(0, (s60 - s30) / 30);     // 31-60天日均
    var dailyM3 = Math.max(0, (s90 - s60) / 30);     // 61-90天日均
    
    // ===== 周转天数计算 (3 口径: 7d/15d/30d) =====
    // FBA 周转 = FBA可售 / 日均  (3口径销量数据来自 selling接口的 sevenPs/fifteenPs/thirtyPs)
    // 全链周转 = (FBA可售+FBA在途+FBA入库中+海外仓+工厂+在制+在途批次) / 日均
    var fbaTotal = (fbaA || 0) + (fbaT || 0) + (fbaI || 0); // FBA含在途
    // 在途批次量 (调拨单的在途量)
    var transferTotalQty = 0;
    (transferBySku[sku] || []).forEach(function(tb) { transferTotalQty += (tb.qty || 0); });
    var allChainTotal = fbaTotal + (owTotal || 0) + (facStock || 0) + (inProd || 0) + transferTotalQty;
    
    var d7 = (b.sum7ps || 0) / 7;       // 7天日均
    var d15 = (b.sum15ps || 0) / 15;    // 15天日均
    var d30 = (b.sum30ps || 0) / 30;    // 30天日均
    
    // 周转天数 - 我们自己算的 (3 口径 7/15/30)
    var turnover = {
      fba7:  d7 > 0  ? fbaA / d7  : (fbaA > 0 ? -1 : 0),
      fba15: d15 > 0 ? fbaA / d15 : (fbaA > 0 ? -1 : 0),
      fba30: d30 > 0 ? fbaA / d30 : (fbaA > 0 ? -1 : 0),
      all7:  d7 > 0  ? allChainTotal / d7  : (allChainTotal > 0 ? -1 : 0),
      all15: d15 > 0 ? allChainTotal / d15 : (allChainTotal > 0 ? -1 : 0),
      all30: d30 > 0 ? allChainTotal / d30 : (allChainTotal > 0 ? -1 : 0),
    };
    // -1 表示 "无销量但有库存" (周转无穷大)
    
    // === 用 salesAnalysis 的 fbaTurnover 作为权威 30d 周转 (覆盖我们算的) ===
    // G+ 算法可能比我们简单除法更准 (考虑了某些过滤/换算)
    var sa = saBySku[sku];
    if (sa) {
      // G+ 的 fbaTurnover 是基于30天的 - 用它替换我们的 fba30
      if (sa.fbaTurnoverMin != null && sa.fbaTurnoverMin > 0) {
        turnover.fba30 = sa.fbaTurnoverMin;
        // libraryTurnover 用于全链30d 兜底 (实际 G+的 libraryTurnover 是FBA+FBM库存周转)
      }
    }
    
    // 注: 补货建议算法在 tl(buildSkuTimeline) 里已实现, 不在这里重复
    // 真正的算法基于 4区决策(紧急/观察/充足/冗余) UPS37+LTL68 双标准
    // tl.rec_ups37_box / rec_ltl68_box / rec_ups37_actual / rec_ltl68_actual / ups_shortage / ltl_shortage
    
    // 环比增长率 (近30天 vs 上月). 极端值保护 0.5-2.0
    var ratio = (dailyM2 > 0) ? (dailyM1 / dailyM2) : 1;
    ratio = Math.max(0.5, Math.min(2.0, ratio));
    
    // 6个月预测: 趋势衰减 (近期受趋势影响大, 远期回归均值)
    // m1: 完全延续趋势; m2: 70%趋势+30%均值; ... m6: 完全均值
    var trendWeights = [1.0, 0.7, 0.4, 0.2, 0.1, 0.0]; // 趋势权重
    var fc = trendWeights.map(function(w) {
      var trendFactor = ratio * w + 1.0 * (1 - w);
      return Math.round(s30 * trendFactor);
    });
    // 历史6个月 actuals: 用 90天数据按月切, 不够的用估算
    var ac = [
      Math.round(dailyM3 * 30),  // 6个月前(估算, 不足90天数据)
      Math.round(dailyM3 * 30),  // 5个月前
      Math.round(dailyM3 * 30),  // 4个月前 (61-90天)
      Math.round(dailyM2 * 30),  // 3个月前 (31-60天)
      Math.round(dailyM2 * 30),  // 2个月前
      s30                        // 上个月 (近30天)
    ];
    
    // === 修 bug #1: 销量字段null - 数据源优先级 ===
    // 1) ⭐ fbaInventory V2 (最准 - 含真实7/15/30天销量)
    // 2) selling 接口 (兜底 - 跨店铺销量)
    // 3) 库存接口的 sum7ps/sum30ps (G+实测全是null)
    var fbaInvAgg = fbaInvBySku[sku];
    var salesAgg = salesBySku[sku];
    
    // 优先用 fbaInventory V2 数据
    if (fbaInvAgg && (fbaInvAgg.unitsOrdered30Days > 0 || fbaInvAgg.unitsOrdered7Days > 0)) {
      b.sum7ps = fbaInvAgg.unitsOrdered7Days;
      b.sum15ps = fbaInvAgg.unitsOrdered15Days;
      b.sum30ps = fbaInvAgg.unitsOrdered30Days;
      b.sum60ps = fbaInvAgg.unitsOrdered60Days;
      b.sum90ps = fbaInvAgg.unitsOrdered90Days;
      b.ps = fbaInvAgg.unitsOrdered7Days / 7;  // 估算单日销量
    } else if (salesAgg) {
      // 兜底: selling 接口
      b.sum7ps = b.sum7ps || salesAgg.sevenPs;
      b.sum15ps = b.sum15ps || salesAgg.fifteenPs;
      b.sum30ps = b.sum30ps || salesAgg.thirtyPs;
      b.sum60ps = b.sum60ps || (salesAgg.thirtyPs * 2);
      b.sum90ps = b.sum90ps || (salesAgg.thirtyPs * 3);
      b.ps = b.ps || salesAgg.yesterdayPs || (salesAgg.sevenPs / 7);
    }
    
    var ownerName = b.productManagerAccountName || "";
    var ownerId = ownerName ? (ownerNameToIdMap[ownerName.trim().toLowerCase()] || null) : null;
    
    // ⭐ ASIN/FNSKU/MSKU 优先级:
    //   1. inventory接口的 b.asin / b.fnsku / b.msku (主源)
    //   2. selling 接口的 salesAgg.asin / fnsku / msku (兜底 - selling 更全)
    //   3. fbaInventory 的字段 (再兜底)
    var resolvedAsin = b.asin || (salesAgg && salesAgg.asin) || "";
    var resolvedFnsku = b.fnsku || (salesAgg && salesAgg.fnsku) || "";
    var resolvedMsku = b.msku || (salesAgg && salesAgg.msku) || "";
    
    rows.push({
      id: idx++, owner: ownerName, ownerId: ownerId, factory: "",
      prodClass: b.categoryName || "Pool",
      brand: b.brandName || "", itemCode: sku, pack: 1, boxQty: b.singleQuantity || 1,
      asin: resolvedAsin, fnsku: resolvedFnsku, msku: resolvedMsku, model: b.spuName || sku, cost: 0,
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
      // 配送方式 + 站点/平台/店铺 (从warehouseName解析)
      marketplace: marketplace,    // US/CA/UK等 (从warehouseCountry推断)
      trendType: "stable",
      // 仓库明细(供详情区显示)
      apiWarehouses: b.warehouses,
      apiOwByName: owByName,
      // ⭐ EU FBA 按仓名拆分 (业务需求)
      fbaByEuWh: fbaByEuWh,
      // ⭐ 漏洞#1: 海外仓→海外仓 在途量 (按目标仓聚合)
      apiOw2owIncoming: ow2owIncoming,
      // ⭐ 漏洞#2: 中转/报关仓库存 (灰色显示, 不算周转)
      apiTransitByName: owByName.__transit || {},
      // ⭐ v0.4.6: 国内直发FBA 中转仓库存 (算可用 - 显示在"国内直发FBA"列)
      dom2fbaTransitByName: dom2fbaTransitByName,
      dom2fbaTransitTotal: dom2fbaTransitTotal,
      // ⭐ v0.4.8: 销量+库存按市场拆 (LEJING UK / EU / SA / AE 等多市场 SKU 用)
      salesByCountry: (fbaInvAgg && fbaInvAgg.salesByCountry) || {},
      invByCountry:   (fbaInvAgg && fbaInvAgg.invByCountry)   || {},
      // 给筛选用的原始API字段
      apiCategoryName: b.categoryName || "",
      apiBrandName: b.brandName || "",
      afn: b.afn || 0,
      apiAfnName: b.afnName || "",
      // 店铺/站点/MSKU (从warehouseName拆解)
      msku: b.msku || "",                              // 主要MSKU
      apiStore: primaryStore,                          // 主店铺名 (如 AQUAZON)
      apiStation: primaryStation,                      // 主站点 (如 US_FBA)
      apiStores: Array.from(skuStores),                // 所有店铺(数组)
      apiStations: Array.from(skuStations),            // 所有站点
      apiCountries: Array.from(skuCountries),           // 所有国家
      // ⭐ 数据异常标记 - 直发FBA市场不应有海外仓库存
      // 如非null = 该SKU的G+数据有问题 - 需查G+仓库分类
      owDataAnomaly: owDataAnomaly,
      // G+ 调拨单批次 (来自 /transfer/page) - 用于 dom2fba/ow2fba/dom2ow 列
      transferBatches: transferBySku[sku] || [],
      // 周转天数 (3口径x2维度: FBA / 全链, 7d/15d/30d)
      turnover: turnover,
      // 注: 补货建议 不在此存 - 在 tl(buildSkuTimeline) 里:
      //   tl.rec_ups37_box (UPS建议-理论)
      //   tl.rec_ltl68_box (LTL建议-理论)
      //   tl.rec_ups37_actual (UPS实际可发)
      //   tl.rec_ltl68_actual (LTL实际可发)
      //   tl.ups_shortage / ltl_shortage (海外仓不足缺口)
      //   tl.replZone (urgent/observe/sufficient/excess)
      //   tl.owDetail (按仓拆分库存 - 用于多仓发货指令)
      // ⭐ FBA 库存细分 (from fbaInventory V2) - 用于显示 可售/在库 + tooltip拆解
      fbaInvBreakdown: fbaInvAgg ? {
        availableQty: fbaInvAgg.availableQty,         // 可售(良品 - 备货决策核心)
        onHandQty: fbaInvAgg.onHandQty,               // 在库总(含预留)
        afnLocal: fbaInvAgg.afnFulfillableQuantityLocal,
        afnRemote: fbaInvAgg.afnFulfillableQuantityRemote,
        mfn: fbaInvAgg.mfnFulfillableQuantity,
        reservedTransfers: fbaInvAgg.reservedTransfers,        // 预留(运营中心转运)
        reservedProcessing: fbaInvAgg.reservedProcessing,      // 预留(处理中)
        reservedCustomerorders: fbaInvAgg.reservedCustomerorders,  // 预留(客户订单)
        unsellable: fbaInvAgg.unsellableQuantity,     // 不可售
        defective: fbaInvAgg.defectiveQty,            // 损坏
        obsolete: fbaInvAgg.obsoleteQty,              // 过期
        inboundTotal: fbaInvAgg.inboundTotal,
        workingQuantity: fbaInvAgg.workingQuantity,
        receivingQuantity: fbaInvAgg.receivingQuantity,
        // 健康度
        healthStatus: (fbaInvAgg.healthStatuses || []).join(", "),
        // FBA最低库存(亚马逊建议)
        fbaMinLevel: fbaInvAgg.fbaMinimumInventoryLevel,
        // listingState
        listingStates: fbaInvAgg.listingStates || [],
        listingLevels: fbaInvAgg.listingLevels || [],
      } : null,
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

function initFcst6(sku) {
  var actuals = sku.actuals || []; var last6 = [];
  for (var ai = actuals.length - 1; ai >= 0 && last6.length < 6; ai--) { if (actuals[ai] > 0) last6.unshift(actuals[ai]); }
  while (last6.length < 6) last6.unshift(sku.mFcst || 100);
  var trends = [];
  for (var ti = 1; ti < last6.length; ti++) { if (last6[ti - 1] > 0) trends.push(last6[ti] / last6[ti - 1]); }
  var avg = trends.length > 0 ? trends.reduce(function(a, b) { return a + b; }, 0) / trends.length : 0.95;
  if (avg > 1.3) avg = 1.3; if (avg < 0.7) avg = 0.7;
  var latest = last6[last6.length - 1] || 100;
  // Use ALL 6 uploaded forecast values; only auto-generate if value is 0/missing
  var uploaded = sku.forecasts || [];
  var f = [];
  for (var fi = 0; fi < 6; fi++) {
    if (uploaded[fi] && uploaded[fi] > 0) {
      f.push(uploaded[fi]);
    } else {
      // Auto-generate from previous value * trend
      var prev = fi > 0 ? f[fi - 1] : (latest || 100);
      f.push(Math.round(prev * avg));
    }
  }
  return { fcst6m: f, last6: last6, avgTrend: avg };
}

/* ====== BUILD DEFAULT TRANSIT BATCHES FROM EXCEL DATA ====== */
function buildDefaultBatches(sku, snap) {
  var batches = [];
  // OW → FBA batches (from head program inbound segments)
  if (sku.hdOver65) batches.push({ id: "h65", type: "ow2fba", qty: sku.hdOver65, arriveDate: fmtD(addD(snap, 30)), contractNo: "", from: "\u5934\u7a0b>65\u5929", status: "\u5728\u9014" });
  if (sku.hdOver40) batches.push({ id: "h40", type: "ow2fba", qty: sku.hdOver40, arriveDate: fmtD(addD(snap, 55)), contractNo: "", from: "\u5934\u7a0b>40\u5929", status: "\u5728\u9014" });
  if (sku.hdOver5) batches.push({ id: "h5", type: "ow2fba", qty: sku.hdOver5, arriveDate: fmtD(addD(snap, 90)), contractNo: "", from: "\u5934\u7a0b>5\u5929", status: "\u5728\u9014" });
  if (sku.hdUnder5) batches.push({ id: "hu5", type: "ow2fba", qty: sku.hdUnder5, arriveDate: fmtD(addD(snap, 95)), contractNo: "", from: "\u5934\u7a0b<5\u5929", status: "\u5728\u9014" });
  if (sku.hdBooked) batches.push({ id: "hbk", type: "ow2fba", qty: sku.hdBooked, arriveDate: fmtD(addD(snap, 100)), contractNo: "", from: "\u5df2\u9884\u7ea6", status: "\u6392\u671f" });
  if (sku.trNH2) batches.push({ id: "nh", type: "ow2fba", qty: sku.trNH2, arriveDate: fmtD(addD(snap, 40)), contractNo: "", from: "\u975e\u5934\u7a0b", status: "\u5728\u9014" });
  if (sku.aglPre) batches.push({ id: "agl", type: "dom2ow", qty: sku.aglPre, arriveDate: fmtD(addD(snap, 20)), contractNo: "", from: "AGL", status: "\u5728\u9014" });
  // Factory stock as a "ready" batch
  if (sku.facRem) batches.push({ id: "fac", type: "dom2ow", qty: sku.facRem, arriveDate: fmtD(addD(snap, 0)), contractNo: "", from: "\u5de5\u5382\u5e93\u5b58", status: "\u53ef\u53d1" });
  if (sku.inPTot) batches.push({ id: "prod", type: "dom2ow", qty: sku.inPTot, arriveDate: fmtD(addD(snap, 18)), contractNo: "", from: "\u5728\u5236", status: "\u751f\u4ea7\u4e2d" });
  return batches;
}

/* ====== SIMULATION (FIFO batch-based) ====== */
function simulate(sku, snapDate, e, pipe, replSemantic) {
  var mf = e.fcst6m.slice();
  var boost = e.boost || 0;
  if (boost !== 0) { for (var bmi = 1; bmi < 6; bmi++) { mf[bmi] = Math.max(0, Math.round(mf[bmi] * (1 + boost / 100))); } }
  var base = new Date(snapDate);
  // 按每月实际天数计算日销率(而非固定30天)
  // 第1个月从快照日到月底的剩余天数(避免把已过去的月份天数算进68天里)
  var monthDays = [];
  for (var mi = 0; mi < 6; mi++) {
    var mStart = new Date(base.getFullYear(), base.getMonth() + mi, 1);
    var mEnd = new Date(base.getFullYear(), base.getMonth() + mi + 1, 0);
    if (mi === 0) {
      // 第1个月: 从快照日到月底
      var remainDays = mEnd.getDate() - base.getDate() + 1;
      monthDays.push(Math.max(1, remainDays));
    } else {
      monthDays.push(mEnd.getDate());
    }
  }
  // dr的分母用完整月天数, 因为预测mf[i]是该月总预测
  // 但cumDays用剩余天数让仿真按真实时间轴推进
  var fullMonthDays = [];
  for (var fmi = 0; fmi < 6; fmi++) {
    var fStart = new Date(base.getFullYear(), base.getMonth() + fmi, 1);
    var fEnd = new Date(base.getFullYear(), base.getMonth() + fmi + 1, 0);
    fullMonthDays.push(fEnd.getDate());
  }
  var dr = mf.map(function(m, i) { 
    if (i === 0) {
      // 第1个月: 用剩余天数预测剩余销量
      // mf[0]是月总预测, 剩余销量 = mf[0] * (剩余天数/月总天数)
      return m / fullMonthDays[i]; // 日销率不变
    }
    return m / fullMonthDays[i]; 
  });
  // 检测停售场景: 所有6个月预测均为0(或很低)
  var totalFcst = mf.reduce(function(s, v) { return s + (Number(v) || 0); }, 0);
  var isDiscontinued = totalFcst <= 0 || (mf[0] === 0 && totalFcst < 10);
  // 累计天数数组: 用于按仿真day定位到哪个月
  var cumDays = [];
  var acc = 0;
  for (var cdi = 0; cdi < 6; cdi++) { acc += monthDays[cdi]; cumDays.push(acc); }
  var dayToMonthIdx = function(day) {
    for (var i = 0; i < 6; i++) { if (day < cumDays[i]) return i; }
    return 5;
  };
  var avgD = dr[0] || 0.01;
  var tgt = e.targetDays || pipe.fbaDays;
  // 物流链路参数:
  //   非US (CA/MX/EU/AE/SA/JP/AU): 国内直发FBA - 没海外仓中转
  //   US: 工厂(fl) + 装柜 + 海运→海外仓 + LTL→FBA 链路
  var isDirectFBA = isDirectFBAMarket(sku);  // 包含 CA/MX/EU/AE/SA/JP/AU
  var fl = pipe.factoryLead;
  // 直发FBA: 国内→FBA 45-65天, 没有海外仓中转和LTL段
  var seaD = isDirectFBA ? 0 : pipe.domesticToOW;     // 直发无国内→OW段
  var containerD = isDirectFBA ? 0 : pipe.containerLoad; // 直发合并到 caDirectFBA
  var ltlEff = isDirectFBA ? 0 : pipe.ltlWarn;         // 直发无LTL段(已含在直发天数)
  var upsEff = isDirectFBA ? 0 : pipe.upsWarn;         // 直发无UPS加急
  // 直发FBA天数: 工厂下单→交期fl天→直接发FBA caDirectFBA天
  var caDirect = pipe.caDirectFBA || 65;
  // 兼容老变量名 (其他代码可能在用)
  var isCa = isDirectFBA;
  // 辅助函数: 计算覆盖N天所需的总销量(逐月用各月日销率累加)
  // 这是核心改进: 不再用单一avgD推算,而是按月份消耗
  var qtyForDays = function(nDays) {
    if (nDays <= 0) return 0;
    var total = 0;
    for (var d = 0; d < nDays; d++) {
      var rate = dr[dayToMonthIdx(d)] || avgD;
      total += rate;
    }
    return Math.ceil(total);
  };
  var safetyDays = pipe.safetyBase - Math.ceil(pipe.freqOWtoFBA / 2);
  var safetyQty = qtyForDays(safetyDays);

  // Surge
  var last6 = e.last6 || [sku.mFcst]; var recent = last6[last6.length - 1] || sku.mFcst;
  var surgeDiff = mf[0] > 0 ? ((recent / mf[0] - 1) * 100) : 0;
  var surgeFlag = Math.abs(surgeDiff) > pipe.surgeThreshold; var surgePct = surgeDiff.toFixed(0);

  // ====== FBA LAYER (only real stockout) ======
  var fbaTotal = sku.fbaA + sku.fbaT + sku.fbaI;
  var fbaRem = fbaTotal; var fbaDaysExact = 0;
  while (fbaRem > 0 && fbaDaysExact < 365) { var r1 = dr[dayToMonthIdx(fbaDaysExact)] || avgD; if (r1 <= 0) break; if (fbaRem >= r1) { fbaRem -= r1; fbaDaysExact++; } else { fbaDaysExact += fbaRem / r1; fbaRem = 0; } }
  var fbaDays = Math.round(fbaDaysExact);
  var fbaOutDate = fmtD(addD(base, fbaDays));

  // ====== FIFO TIMELINE: merge all replenishment batches sorted by effective FBA arrival ======
  var ow2fbaBatches = (e.batches || []).filter(function(b) { return b.type === "ow2fba" && b.qty > 0; }).sort(cmpArriveDate);
  var dom2owBatches = (e.batches || []).filter(function(b) { return b.type === "dom2ow" && b.qty > 0; }).sort(cmpArriveDate);
  var dom2fbaBatches = (e.batches || []).filter(function(b) { return b.type === "dom2fba" && b.qty > 0; }).sort(cmpArriveDate);
  var owBatchList = (e.batches || []).filter(function(b) { return b.type === "ow_batch" && b.qty > 0; }).sort(function(a, b) { return (a.age || 0) > (b.age || 0) ? -1 : 1; }); // FIFO: oldest first

  // Build unified timeline: each entry = { qty, fbaArriveDay (days from snap), source }
  var timeline = [];
  // OW stock → shippable via LTL (US) or 直发(CA)
  // CA: 海外仓现货发到FBA时, 假设走最短路径到FBA(0天直接, 因CA无LTL段)
  if (owBatchList.length > 0) {
    owBatchList.forEach(function(b) {
      timeline.push({ qty: b.qty, fbaArriveDay: ltlEff, source: "OW-" + b.from + " " + b.contractNo + " (" + b.age + "\u5929)" });
    });
  } else if (sku.whTot > 0) {
    OW_NAMES.forEach(function(nm, idx) {
      var q = sku.owArr[idx] || 0;
      if (q > 0) timeline.push({ qty: q, fbaArriveDay: ltlEff, source: "\u6d77\u5916\u4ed3-" + nm });
    });
  }
  // OW→FBA in-transit batches (arrive at FBA on arriveDate)
  // ONLY include future batches — already-arrived ones are in FBA stock (fbaTotal) already
  ow2fbaBatches.forEach(function(b) {
    var d = diffD(snapDate, b.arriveDate);
    if (d <= 0) return; // already at FBA, counted in fbaTotal
    timeline.push({ qty: b.qty, fbaArriveDay: d, source: b.from + "(" + b.contractNo + ")" });
  });
  // Domestic→OW batches  (CA下: 直接到FBA,跳过OW中转)
  dom2owBatches.forEach(function(b) {
    var dToOW = Math.max(0, diffD(snapDate, b.arriveDate));
    var dToFBA;
    if (isCa) {
      // CA: 工厂库存/在制 直接发FBA, 不经海外仓; 时效=fl(交期)+caDirect(45)
      // 注意: 工厂库存(facRem)假设已就绪可发, 走caDirect天到FBA
      // 在制(inPTot)假设交期fl天后再走caDirect天到FBA
      if (b.from === "\u5de5\u5382\u5e93\u5b58") dToFBA = caDirect; // 直发
      else if (b.from === "\u5728\u5236") dToFBA = fl + caDirect;   // 交期后直发
      else if (b.from === "\u4e2d\u8fdc\u9884\u7ea6") dToFBA = caDirect;
      else if (b.from === "\u6d77\u8fd0\u5728\u9014" || b.from === "AGL") {
        // CA无海外仓中转, 这些批次理论上不该有, 兜底用arriveDate直接当FBA到货
        if (dToOW <= 0) return;
        dToFBA = dToOW;
      } else dToFBA = caDirect;
    } else {
      // US 原逻辑
      dToFBA = dToOW + ltlEff;
      if (b.from === "\u5de5\u5382\u5e93\u5b58" || b.from === "\u5728\u5236" || b.from === "\u4e2d\u8fdc\u9884\u7ea6") {
        var dUntilReady = Math.max(0, diffD(snapDate, b.arriveDate));
        dToFBA = dUntilReady + containerD + seaD + ltlEff;
      } else if (b.from === "\u6d77\u8fd0\u5728\u9014" || b.from === "AGL") {
        // Sea transit: if already arrived at OW, skip (already in OW stock/owBatchList)
        if (dToOW <= 0) return;
      }
    }
    timeline.push({ qty: b.qty, fbaArriveDay: dToFBA, source: b.from + "(" + b.contractNo + ")" });
  });
  // 国内直发FBA batches
  // Effective arrival = explicit arriveDate if exists, otherwise shipDate + pipe.dom2fbaDays
  dom2fbaBatches.forEach(function(b) {
    var effArrive = b.arriveDate;
    if (!effArrive && b.shipDate) effArrive = fmtD(addD(new Date(b.shipDate), pipe.dom2fbaDays));
    if (!effArrive) return;
    var d = diffD(snapDate, effArrive);
    if (d <= 0) return; // already at FBA
    timeline.push({ qty: b.qty, fbaArriveDay: d, source: "\u76f4\u53d1FBA(" + b.contractNo + ")" });
  });
  // Sort by FBA arrival (FIFO)
  timeline.sort(function(a, b) { return a.fbaArriveDay - b.fbaArriveDay; });

  // ====== SIMULATE DAY-BY-DAY with batch arrivals ======
  var dayStock = fbaTotal; // current FBA sellable stock
  var pendingBatches = timeline.slice(); // batches waiting to arrive
  var totalSold = 0;
  var totalSellingDays = 0; // actual days with stock to sell
  var totalStockoutDays = 0; // total days with zero stock
  var stockoutStart = -1; // day first stockout begins
  var stockoutEnd = -1;
  var allGaps = []; // [{start, end, days, qty}]
  var currentGapStart = -1;
  var maxDay = Math.max(tgt, 365);

  for (var day = 0; day < maxDay; day++) {
    // Check if any batches arrive today
    while (pendingBatches.length > 0 && pendingBatches[0].fbaArriveDay <= day) {
      var arrived = pendingBatches.shift();
      dayStock += arrived.qty;
      // Close current gap if we were in one
      if (currentGapStart >= 0) {
        var gLen = day - currentGapStart;
        var gQty2 = 0;
        for (var gi = currentGapStart; gi < day; gi++) { gQty2 += dr[dayToMonthIdx(gi)] || avgD; }
        allGaps.push({ start: currentGapStart, end: day, days: gLen, qty: Math.ceil(gQty2) });
        if (stockoutStart >= 0 && stockoutEnd < 0) stockoutEnd = day;
        currentGapStart = -1;
      }
    }
    // Sell
    var rate = dr[dayToMonthIdx(day)] || avgD;
    if (dayStock >= rate) {
      dayStock -= rate;
      totalSold += rate;
      totalSellingDays++;
    } else if (dayStock > 0) {
      totalSold += dayStock;
      dayStock = 0;
      totalSellingDays++;
    } else {
      // Stockout day
      totalStockoutDays++;
      if (stockoutStart < 0) stockoutStart = day;
      if (currentGapStart < 0) currentGapStart = day;
    }
    // Exit when all stock depleted and no more coming
    if (day >= tgt - 1 && dayStock <= 0 && pendingBatches.length === 0) break;
  }
  var lastDay = Math.min(day + 1, maxDay);
  // Close any open gap
  if (currentGapStart >= 0) {
    var gLen2 = lastDay - currentGapStart;
    var gQty3 = 0;
    for (var gi2 = currentGapStart; gi2 < lastDay; gi2++) { gQty3 += dr[dayToMonthIdx(gi2)] || avgD; }
    allGaps.push({ start: currentGapStart, end: lastDay, days: gLen2, qty: Math.ceil(gQty3) });
    if (stockoutStart >= 0 && stockoutEnd < 0) stockoutEnd = lastDay;
  }
  var firstGapDays = allGaps.length > 0 ? allGaps[0].days : 0;
  var firstGapQty = allGaps.length > 0 ? allGaps[0].qty : 0;

  // Total coverage = actual selling days (NOT totalSold/avgD which is wrong for declining rates)
  var totalCov = totalSellingDays;
  var allOutDate = fmtD(addD(base, totalSellingDays + totalStockoutDays));
  var gapDays = Math.max(0, tgt - totalCov);
  // Weighted gap qty (integer)
  var gapQty = 0;
  if (gapDays > 0) {
    var gR = gapDays; var gS = totalCov;
    while (gR > 0) {
      var gMi = dayToMonthIdx(gS);
      var gRt = dr[gMi] || avgD;
      // 当前月结束的天(累计)
      var monthEnd = cumDays[gMi];
      // 本月剩余还能覆盖多少天
      var remainInMonth = monthEnd - gS;
      var chk = Math.min(gR, remainInMonth);
      if (chk <= 0) chk = gR; // 越界保护
      gapQty += gRt * chk;
      gS += chk; gR -= chk;
    }
    gapQty = Math.ceil(gapQty);
  }

  // FBA real gap (first stockout window)
  var fbaGap = firstGapDays;
  var fbaGapQty = firstGapQty;

  // Breaks
  var breaks = [];
  // 物流路径时长(反推最迟下单日)
  // CA: 只有1条 - 工厂下单 → 交期fl + 直发caDirect
  // US: 3条 (UPS/LTL/直发)
  var pathDays_UPS, pathDays_LTL, pathDays_Direct;
  if (isCa) {
    pathDays_Direct = fl + caDirect;
    pathDays_UPS = pathDays_Direct;
    pathDays_LTL = pathDays_Direct;
  } else {
    pathDays_UPS = fl + containerD + seaD + pipe.upsWarn;
    pathDays_LTL = fl + containerD + seaD + pipe.ltlWarn;
    pathDays_Direct = fl + pipe.dom2fbaDays;
  }
  // 最迟下单日 = FBA耗尽日 - 路径时长
  var fbaOutFullDate = totalSellingDays + totalStockoutDays > 0 ? addD(base, totalSellingDays + totalStockoutDays) : addD(base, tgt);
  var lastOrderDates = {
    ups: fmtD(addD(fbaOutFullDate, -pathDays_UPS)),
    ltl: fmtD(addD(fbaOutFullDate, -pathDays_LTL)),
    direct: fmtD(addD(fbaOutFullDate, -pathDays_Direct)),
    recommended: null,
    recommendedPath: null
  };
  var today = new Date(snapDate);
  if (isCa) {
    lastOrderDates.recommended = lastOrderDates.direct;
    lastOrderDates.recommendedPath = new Date(lastOrderDates.direct) >= today ? "\u76f4\u53d1FBA" : "\u5df2\u8d85\u671f";
  } else if (new Date(lastOrderDates.ltl) >= today) {
    lastOrderDates.recommended = lastOrderDates.ltl;
    lastOrderDates.recommendedPath = "LTL";
  } else if (new Date(lastOrderDates.ups) >= today) {
    lastOrderDates.recommended = lastOrderDates.ups;
    lastOrderDates.recommendedPath = "UPS紧急";
  } else {
    lastOrderDates.recommended = lastOrderDates.ups;
    lastOrderDates.recommendedPath = "已超期";
  }

  if (fbaDays <= 0) breaks.push({ type: "fba_zero", title: "FBA\u5df2\u65ad\u8d27", detail: "FBA=0\uff0c\u5ba2\u6237\u65e0\u6cd5\u4e0b\u5355" + (timeline.length > 0 ? "\uff0c\u6700\u65e9\u8865\u8d27" + timeline[0].fbaArriveDay + "\u5929\u540e\u5230\u8fbe" : ""), gapDays: fbaGap, gapQty: fbaGapQty, color: "#dc2626" });
  else if (fbaGap > 0) breaks.push({ type: "fba_gap", title: "FBA\u65ad\u8d27\u7f3a\u53e3" + fbaGap + "\u5929/" + fbaGapQty + "\u4ef6", detail: "FBA " + fbaOutDate + " \u8017\u5c3d \u2192 \u4e0b\u4e00\u6279\u8865\u8d27" + (stockoutEnd >= 0 ? fmtD(addD(base, stockoutEnd)) : "?") + "\u624d\u5230", gapDays: fbaGap, gapQty: fbaGapQty, color: "#dc2626" });
  if (sku.whTot <= 0 && fbaDays < seaD && timeline.length === 0) breaks.push({ type: "ow_empty", title: "\u6d77\u5916\u4ed3\u65e0\u5e93\u5b58+\u65e0\u5728\u9014", detail: "\u6d77\u5916\u4ed3=0\u4e14\u65e0\u5728\u9014\u6279\u6b21\uff0c\u9700\u7b49\u56fd\u5185\u53d1\u8d27" + seaD + "\u5929", gapDays: seaD, gapQty: qtyForDays(seaD), color: "#d97706" });
  if (gapQty > 0) breaks.push({ type: "need_order", title: "\u5168\u94fe\u8def\u7f3a\u53e3" + gapDays.toFixed(0) + "\u5929/" + gapQty + "\u4ef6", detail: "\u6700\u8fdf\u4e0b\u5355: " + lastOrderDates.recommended + "(" + lastOrderDates.recommendedPath + ")\u2192" + fmtD(addD(base, fl)) + "\u4ea4\u8d27\u2192" + (isCa ? fmtD(addD(base, fl + caDirect)) : fmtD(addD(base, fl + containerD + seaD + pipe.ltlWarn))) + "\u5230FBA", gapDays: gapDays, gapQty: gapQty, color: gapDays > 30 ? "#dc2626" : "#d97706", lastOrderDates: lastOrderDates });

  var bottleneck = breaks.length > 0 ? { phase: breaks[0].type === "fba_gap" || breaks[0].type === "fba_zero" ? "FBA" : breaks[0].type === "ow_empty" ? "\u6d77\u5916\u4ed3" : "\u5de5\u5382", detail: breaks[0].detail } : null;

  // Shipping decision
  var upsMakesIt = pipe.upsWarn < fbaDays; var ltlMakesIt = pipe.ltlWarn < fbaDays; var seaMakesIt = seaD < fbaDays;
  var recShip = "sea";
  if (fbaDays <= 0 || (!upsMakesIt && !ltlMakesIt)) recShip = "ups";
  else if (!ltlMakesIt && upsMakesIt) recShip = "ups";
  else if (ltlMakesIt && !seaMakesIt) recShip = "ltl";

  // Actions
  var actions = [];
  var uA = fmtD(addD(base, pipe.upsWarn)); var lA = fmtD(addD(base, pipe.ltlWarn)); var sA = fmtD(addD(base, seaD)); var fA2 = fmtD(addD(base, fl + containerD + seaD));
  if (fbaDays <= 0) { actions.push({ pri: 1, c: "#dc2626", icon: "\ud83d\udea8", t: "\u5df2\u65ad\u8d27 FBA=0 \u7f3a" + gapQty + "\u4ef6", s: ["\u25b6 UPS " + qtyForDays(20) + "\u4ef6\u2192" + uA + "\u5230", sku.whTot > 0 ? "\u25b6 \u6d77\u5916\u4ed3LTL\u8c03" + Math.min(sku.whTot, qtyForDays(30)) + "\u4ef6\u2192" + lA + "\u5230" : null, "\u25b6 \u5de5\u5382\u4e0b\u5355\u2192" + fmtD(addD(base, fl)) + "\u4ea4\u8d27(\u53ef\u5206\u6279)\u2192" + fA2 + "\u5230FBA"].filter(Boolean) }); }
  else if (fbaDays < seaD && totalCov < tgt) { actions.push({ pri: fbaDays < pipe.upsWarn ? 1 : 2, c: fbaDays < pipe.upsWarn ? "#dc2626" : "#d97706", icon: "\u26a1", t: "FBA " + fbaOutDate + "(" + fbaDays.toFixed(0) + "\u5929)\u65ad\u8d27 | " + (recShip === "ups" ? "UPS" : "LTL") + "\u53ef\u907f\u514d", s: [!seaMakesIt ? "\u274c \u6d77\u8fd0" + seaD + "\u5929\u2192" + sA + "\uff0cFBA\u5148\u65ad\uff0c\u6765\u4e0d\u53ca" : "\u2705 \u6d77\u8fd0\u53ef\u8d76\u4e0a", ltlMakesIt ? "\u2705 LTL" + pipe.ltlWarn + "\u5929\u2192" + lA + "\u53ef\u907f\u514d\u65ad\u8d27" : "\u274c LTL\u6765\u4e0d\u53ca", "\u25b6 " + (recShip === "ups" ? "UPS" : "LTL") + "\u53d1" + qtyForDays(seaD - fbaDays + 10) + "\u4ef6\u6865\u63a5+\u6d77\u8fd0" + qtyForDays(tgt) + "\u4ef6", "\u25b6 \u5de5\u5382\u4e0b\u5355\u2192" + fmtD(addD(base, fl)) + "\u4ea4\u8d27\u2192" + fA2 + "\u5230FBA"] }); }
  else if (fbaDays >= seaD && totalCov < tgt) { actions.push({ pri: 4, c: "#2563eb", icon: "\ud83c\udfed", t: "FBA\u5145\u8db3(" + fbaDays.toFixed(0) + "\u5929) \u5168\u94fe\u8def\u5dee" + gapDays.toFixed(0) + "\u5929/" + gapQty + "\u4ef6 \u2192\u5de5\u5382\u4e0b\u5355", s: ["\u2705 \u65e0\u9700UPS/LTL\uff0c\u6d77\u8fd0\u5e38\u89c4\u8865\u8d27", "\u25b6 \u5de5\u5382\u4e0b\u5355" + gapQty + "\u4ef6\u2192" + fmtD(addD(base, fl)) + "\u4ea4\u8d27\u2192" + fA2 + "\u5230FBA"] }); }
  if (surgeFlag && parseFloat(surgePct) > 0) { actions.push({ pri: 2, c: "#f97316", icon: "\ud83d\udd25", t: "\u66b4\u6da8+" + surgePct + "%", s: ["\u586b\u5199\u589e\u51cf%\u8c03\u6574\u672a\u67e55\u4e2a\u6708"] }); }
  else if (surgeFlag && parseFloat(surgePct) < 0) {
    // 下滑场景: 看FBA可售天数决定建议
    var dropPct = Math.abs(parseFloat(surgePct));
    var dropSuggestion;
    if (fbaDays < (pipe.urgentDays || 10)) {
      // 紧急区: 必须补货, 但可适度减量
      dropSuggestion = ["FBA\u5373\u5c06\u65ad\u8d27, \u4ecd\u9700\u8865\u8d27", "\u53ef\u9002\u5f53\u51cf\u91cf, \u907f\u514d\u540e\u7eed\u5197\u4f59"];
    } else if (fbaDays < (pipe.observeDays || 21)) {
      // 观察区: 减少常规补货
      dropSuggestion = ["\u9002\u5f53\u51cf\u5c11\u5e38\u89c4LTL\u8865\u8d27"];
    } else {
      // 充足区/冗余区: 考虑减少甚至暂停
      dropSuggestion = ["\u8003\u8651\u51cf\u5c11\u8865\u8d27"];
    }
    actions.push({ pri: 3, c: "#2563eb", icon: "\ud83d\udcc9", t: "\u4e0b\u6ed1" + dropPct + "%", s: dropSuggestion });
  }
  if (totalCov > tgt * 2.5) { actions.push({ pri: 5, c: "#64748b", icon: "\u26a0\ufe0f", t: "\u5197\u4f59" + totalCov.toFixed(0) + "\u5929\u81f3" + allOutDate, s: ["\u6682\u505c\u8865\u8d27+\u4fc3\u9500\u53bb\u5e93\u5b58"] }); }
  if (sku.age160_190 + sku.age190p > 0) { actions.push({ pri: 3, c: "#7c3aed", icon: "\ud83e\uddd3", t: "\u9ad8\u9f84" + (sku.age160_190 + sku.age190p) + "\u4ef6", s: ["\u4fc3\u9500\u6e05\u4ed3"] }); }
  if (!actions.length) { actions.push({ pri: 5, c: "#059669", icon: "\u2705", t: "FBA\u81f3" + fbaOutDate + " \u5168\u94fe\u8def\u81f3" + allOutDate, s: ["\u5e38\u89c4\u6d77\u8fd0\u8865\u8d27"] }); }
  actions.sort(function(a, b) { return a.pri - b.pri; });

  // OW detail - 优先用 G+ API 真实仓库名 (apiOwByName), 兜底用 老Excel格式
  var owDetail = [];
  if (sku.apiOwByName && Object.keys(sku.apiOwByName).filter(function(k) { return k !== "__transit"; }).length > 0) {
    // ⭐ G+ API 真实仓库 - 海外仓自营 (橙色系)
    var owKeys = Object.keys(sku.apiOwByName).filter(function(k) { return k !== "__transit"; });
    var ow2owIn = sku.apiOw2owIncoming || {};
    owDetail = owKeys.map(function(name, i) {
      var color = OW_COLORS[i % OW_COLORS.length];
      var incoming = ow2owIn[name] || 0;  // 在途到达此仓的量(海外仓→海外仓调拨)
      return { name: name, qty: sku.apiOwByName[name] || 0, color: color, incoming: incoming, kind: "ow" };
    }).filter(function(x) { return x.qty > 0 || x.incoming > 0; });
    
    // ⭐ 加 transit 中转/报关仓 (灰色 - 不算周转)
    if (sku.apiTransitByName && Object.keys(sku.apiTransitByName).length > 0) {
      Object.keys(sku.apiTransitByName).forEach(function(tName) {
        var tQty = sku.apiTransitByName[tName] || 0;
        if (tQty > 0) {
          owDetail.push({ name: tName, qty: tQty, color: "#94a3b8", kind: "transit" });
        }
      });
    }
  } else {
    // 兜底: 老Excel格式
    owDetail = OW_NAMES.map(function(n, i) { return { name: n, qty: sku.owArr[i] || 0, color: OW_COLORS[i], kind: "ow" }; }).filter(function(x) { return x.qty > 0; });
  }

  // FBA segments
  var fbaSegs = [{ n: "\u53ef\u552e", q: sku.fbaA, c: "#059669" }, { n: "\u8f6c\u8fd0", q: sku.fbaT, c: "#10b981" }, { n: "Inbound", q: sku.fbaI, c: "#3b82f6" }].filter(function(x) { return x.q > 0; });

  // Attach computed effective arrival to dom2fba batches for UI
  var dom2fbaWithEff = dom2fbaBatches.map(function(b) {
    var effArrive = b.arriveDate;
    var isAutoEstimated = false;
    if (!effArrive && b.shipDate) { effArrive = fmtD(addD(new Date(b.shipDate), pipe.dom2fbaDays)); isAutoEstimated = true; }
    return Object.assign({}, b, { effArriveDate: effArrive, autoEstimated: isAutoEstimated });
  });
  // ====== 双补货标准 - 4区决策矩阵 ======
  // 按 FBA可售天数 (fbaDays) 决定UPS和LTL组合:
  //   紧急区 (<urgentDays):    UPS+LTL同时发 (UPS抢救21天 + LTL补到52天)
  //   观察区 (urgent~observe): 只发LTL补到52天, UPS=0 (时间充足, 省运费)
  //   充足区 (observe~sufficient): 储备LTL到52天, UPS=0
  //   冗余区 (>sufficient): 都不发
  // v0.5.1 业务方调整: 14/37/68 → 10/21/52 (整体压缩)
  var fbaAndPipeQty = sku.fbaA + sku.fbaT + sku.fbaI;
  var ups37Days, ltl68Days;
  var upsTargetDays = pipe.observeDays || 21;
  var ltlTargetDays = pipe.sufficientDays || 52;
  if (replSemantic === "C") {
    ups37Days = pipe.upsWarn + upsTargetDays;
    ltl68Days = pipe.ltlWarn + ltlTargetDays;
  } else {
    ups37Days = upsTargetDays;
    ltl68Days = ltlTargetDays;
  }
  var ups37Total = qtyForDays(ups37Days); // UPS目标累计
  var ltl68Total = qtyForDays(ltl68Days); // LTL目标累计
  var urgentT = pipe.urgentDays || 10;
  var observeT = pipe.observeDays || 21;
  var sufficientT = pipe.sufficientDays || 52;
  var rec_ups37 = 0, rec_ltl68 = 0, replZone = "";
  if (fbaDays < urgentT) {
    // 紧急区: UPS+LTL同时
    replZone = "urgent";
    rec_ups37 = Math.max(0, ups37Total - fbaAndPipeQty);
    // LTL = (LTL目标 - FBA管线) - UPS发的部分, 避免重复
    rec_ltl68 = Math.max(0, ltl68Total - fbaAndPipeQty - rec_ups37);
  } else if (fbaDays < observeT) {
    // 观察区: 只发LTL
    replZone = "observe";
    rec_ups37 = 0;
    rec_ltl68 = Math.max(0, ltl68Total - fbaAndPipeQty);
  } else if (fbaDays < sufficientT) {
    // 充足区: 储备LTL到52天
    replZone = "sufficient";
    rec_ups37 = 0;
    rec_ltl68 = Math.max(0, ltl68Total - fbaAndPipeQty);
  } else {
    // 冗余区: 都不发
    replZone = "excess";
    rec_ups37 = 0;
    rec_ltl68 = 0;
  }
  // 整箱化(向上取整)
  var boxQ = sku.boxQty || 1;
  var rec_ups37_box = boxQ > 0 ? Math.ceil(rec_ups37 / boxQ) * boxQ : rec_ups37;
  var rec_ltl68_box = boxQ > 0 ? Math.ceil(rec_ltl68 / boxQ) * boxQ : rec_ltl68;
  
  // ⭐ v0.5.1: 5 箱最小补货规则 (业务方决策)
  // 应补量 < 5 箱时, 设为 0 (运费/操作成本不划算)
  // 紧急区例外 (断货优先, 不卡 5 箱); 装箱量 ≤ 1 时跳过 (G+ 未配置)
  var MIN_BOX_COUNT = 5;
  if (replZone !== "urgent" && boxQ > 1) {
    if (rec_ups37_box > 0 && rec_ups37_box < MIN_BOX_COUNT * boxQ) rec_ups37_box = 0;
    if (rec_ltl68_box > 0 && rec_ltl68_box < MIN_BOX_COUNT * boxQ) rec_ltl68_box = 0;
  }
  
  // ====== 海外仓库存约束: UPS优先, LTL拿剩余 ======
  // 海外仓总库存 = sku.whTot (现有) + "本月末<7天"时本月入库的近似补充
  // 月底近似: 当本月剩余天数<7时, 把本月入库的全部计入7天内可发量
  // 适用UPS和LTL(用户业务规则: UPS补2周期间在途也可能到)
  var owFromArrival7d = 0;
  if (sku.monthlyInbound) {
    var snapD2 = new Date(snapDate);
    var thisMonth = snapD2.getMonth() + 1; // 1-12
    var lastDayOfMonth = new Date(snapD2.getFullYear(), thisMonth, 0).getDate();
    var daysLeftInMonth = lastDayOfMonth - snapD2.getDate();
    if (daysLeftInMonth < 7) {
      // 取本月入库 + 下月入库的部分(下月初也<7天)
      // 简化: 仅本月入库
      owFromArrival7d = sku.monthlyInbound[thisMonth] || 0;
    }
  }
  var owAvail = (sku.whTot || 0) + owFromArrival7d;
  // UPS优先足额(整箱)
  var rec_ups37_actual = Math.min(rec_ups37_box, owAvail);
  // 整箱处理: 取下整数箱避免超量
  if (boxQ > 0 && rec_ups37_actual < rec_ups37_box) {
    rec_ups37_actual = Math.floor(rec_ups37_actual / boxQ) * boxQ;
  }
  // LTL拿剩下的
  var owLeftAfterUps = owAvail - rec_ups37_actual;
  var rec_ltl68_actual = Math.min(rec_ltl68_box, owLeftAfterUps);
  if (boxQ > 0 && rec_ltl68_actual < rec_ltl68_box) {
    rec_ltl68_actual = Math.floor(rec_ltl68_actual / boxQ) * boxQ;
  }
  // 缺口(海外仓不够的部分)
  var ups_shortage = Math.max(0, rec_ups37_box - rec_ups37_actual);
  var ltl_shortage = Math.max(0, rec_ltl68_box - rec_ltl68_actual);
  
  // ====== 新增: 销量趋势检测 (基于A7 vs A14-21对比) ======
  var trend3State = "stable";
  if (sku.a7 && sku.a14_21) {
    var trendChange = (sku.a7 - sku.a14_21) / sku.a14_21;
    if (trendChange > 0.3) trend3State = "surge";
    else if (trendChange < -0.3) trend3State = "drop";
  } else if (sku.trendType) {
    trend3State = sku.trendType; // 来自Excel解析
  }
  
  return { mf: mf, fbaDays: fbaDays, fbaOutDate: fbaOutDate, totalCov: totalCov, allOutDate: allOutDate, gapDays: gapDays, gapQty: gapQty, fbaGap: fbaGap, fbaGapQty: fbaGapQty, allGaps: allGaps, stockoutStart: stockoutStart, breaks: breaks, bottleneck: bottleneck, actions: actions, recShip: recShip, safetyDays: safetyDays, safetyQty: safetyQty, surgeFlag: surgeFlag, surgePct: surgePct, avgD: avgD, avgTrend: e.avgTrend || 1, owDetail: owDetail, fbaSegs: fbaSegs, ow2fbaBatches: ow2fbaBatches, dom2owBatches: dom2owBatches, dom2fbaBatches: dom2fbaWithEff, timeline: timeline, isDiscontinued: isDiscontinued, lastOrderDates: lastOrderDates, rec_ups37: rec_ups37, rec_ltl68: rec_ltl68, rec_ups37_box: rec_ups37_box, rec_ltl68_box: rec_ltl68_box, rec_ups37_actual: rec_ups37_actual, rec_ltl68_actual: rec_ltl68_actual, ups_shortage: ups_shortage, ltl_shortage: ltl_shortage, owAvail: owAvail, owFromArrival7d: owFromArrival7d, replZone: replZone, trend3State: trend3State, qtyForTgt: qtyForDays(tgt), qtyForDaysFn: qtyForDays };
}

/* ====== MAIN ====== */
export default function App() {
  var navigate = useNavigate();
  var [baseRows, setBaseRows] = useState([]);
  // v0.5.0: 销量时间段 Tabs (G+ salesAnalysis 5 个预设档)
  // last7d: 默认 (跟之前一样); last14d / last30d / lastWeek / thisMonth: SA 提供
  var [salesRange, setSalesRange] = useState("last7d");
  var [fn, setFn] = useState(""); var [err, setErr] = useState("");
  var [role, setRole] = useState("dash"); var [fOwner, setFOwner] = useState("all"); var [fClass, setFC] = useState("all"); var [fSku, setFSku] = useState("");
  // 新增: 平台/站点/店铺/品类 等扩展筛选 (本地过滤)
  var [fBrand, setFBrand] = useState("all");
  var [fCountry, setFCountry] = useState("all"); // 仓库国家 (US/CA/UK等)
  var [fAfn, setFAfn] = useState("all"); // 配送方式: all / fba / self
  var [fCategory, setFCategory] = useState("all"); // 品类(API的categoryName)
  var [fStore, setFStore] = useState("all");       // 店铺 (从warehouseName拆)
  var [fStation, setFStation] = useState("all");   // 站点
  // v0.7.4: 运营 tab 排序 + 缺货快速筛选
  // sortBy: "urgency"(默认) / "fbaOut"(FBA最早断货) / "gapQty"(缺口最大) / "totalCov"(覆盖天数最少)
  // sortDir: "asc" / "desc"
  var [opSortBy, setOpSortBy] = useState("urgency");
  var [opSortDir, setOpSortDir] = useState("asc");
  var [opOnlyGap, setOpOnlyGap] = useState(false);  // 只看有缺口
  var [opGapMin, setOpGapMin] = useState(0);        // 缺口最小阈值
  // v0.7.6: 子区域折叠状态 { [sectionKey]: true=折叠 } - 默认全展开
  // sectionKey 格式: "rowId|section" 例如 "skuId|owBatches"
  var [collapsedSections, setCollapsedSections] = useState({});
  var toggleSection = function(rowId, section) {
    setCollapsedSections(function(p) {
      var key = rowId + "|" + section;
      var n = Object.assign({}, p);
      n[key] = !p[key];
      return n;
    });
  };
  // 分页 + 性能优化 (3000+SKU场景)
  var [pageIdx, setPageIdx] = useState(0);     // 当前页(0起)
  var [pageSize, setPageSize] = useState(100); // 每页SKU数
  // 积加API集成
  var [apiToken, setApiToken] = useState(""); // accessToken (兜底用, 当没保存凭证时)
  var [apiHasConfig, setApiHasConfig] = useState(false); // 后端是否已配置appId/appKey
  // DB同步状态 (异步 sync-to-db 写库进度) - 修 #4 时序问题
  var [dbSyncStatus, setDbSyncStatus] = useState(""); // "" | "syncing" | "done" | "error"
  var [dbSyncMsg, setDbSyncMsg] = useState("");
  // 最新快照信息 (用于"X小时前同步"提示)
  var [latestSnapshot, setLatestSnapshot] = useState(null);
  var [snapshotLoading, setSnapshotLoading] = useState(true);
  var [uploadedTemplates, setUploadedTemplates] = useState([]); // 用户上传的发货模板
  // v0.7.1: 入库日期手动覆盖 (持久化到后端 + 影响补货决策)
  // 数据结构: { "sku|batchKey": { overrideDate, originalDate, note, updatedAt, updatedBy } }
  var [inboundOverrides, setInboundOverrides] = useState({});
  var [inboundOverridesLoaded, setInboundOverridesLoaded] = useState(false);
  // 月度预测管理 (用户上传Excel覆盖算法计算)
  var [fcstShowDialog, setFcstShowDialog] = useState(false);
  var [fcstUploaded, setFcstUploaded] = useState({}); // { skuCode -> { yearMonth -> {qty, source, editedBy, editedAt} } }
  var [fcstLoading, setFcstLoading] = useState(false);
  var [fcstError, setFcstError] = useState("");
  var [fcstSuccess, setFcstSuccess] = useState("");
  var [apiLoading, setApiLoading] = useState(false);
  var [apiError, setApiError] = useState("");
  var [apiShowDialog, setApiShowDialog] = useState(false);
  var [apiMinimized, setApiMinimized] = useState(false); // 同步弹窗最小化
  // 积加API过滤条件 (加速同步)
  var [apiProgress, setApiProgress] = useState(""); // "拉取中 100/500..."
  var [apiFilterWarehouseIds, setApiFilterWarehouseIds] = useState(""); // 逗号分隔: "1,2,3"
  var [apiFilterOwnerIds, setApiFilterOwnerIds] = useState("");
  var [apiFilterSkuList, setApiFilterSkuList] = useState(""); // 换行或逗号分隔
  var [apiFilterProductTypeNorm, setApiFilterProductTypeNorm] = useState(true); // 仅成品(默认勾)
  var [apiFilterStateNorm, setApiFilterStateNorm] = useState(true); // 仅正常产品(默认勾)
  var [apiFilterNoZero, setApiFilterNoZero] = useState(true); // 过滤库存全0(默认勾)
  var [shipView, setShipView] = useState("sku"); // SKU视图 / 海外仓视图
  var [selAll, setSelAll] = useState(false); var [selected, setSelected] = useState(new Set());
  var [snapDate, setSnapDate] = useState(today());
  var [edits, setEdits] = useState({});
  var [pipe, setPipe] = useState(JSON.parse(JSON.stringify(PIPE)));
  var [expanded, setExpanded] = useState(null); var [showPipe, setShowPipe] = useState(false);
  var [globalTarget, setGlobalTarget] = useState(62);
  // 双补货语义: 'A'=从今天起累计N天 (跟Excel口径对齐), 'C'=货到FBA后供应N天 (业务严谨)
  var [replSemantic, setReplSemantic] = useState("A");
  var [shipModal, setShipModal] = useState(null); // { rows: [r,...], carrier: 'UPS'|'LTL', pallets: N }
  var [previewModal, setPreviewModal] = useState(null); // { row: r } - 货件预览弹窗
  var fileRef = useRef();
  var owFileRef = useRef();
  var [owBatches, setOwBatches] = useState({}); // { asin: [batch, ...] }
  var [owFn, setOwFn] = useState("");

  // Parse overseas warehouse batch detail file
  var parseOWFile = async function(f) {
    if (!f) return; setOwFn(f.name);
    try {
      var buf = await f.arrayBuffer();
      var wb = XLSX.read(new Uint8Array(buf), { type: "array" });
      var ws = wb.Sheets[wb.SheetNames[0]];
      var raw = XLSX.utils.sheet_to_json(ws, { header: 1, defval: "", raw: true });
      // Auto-detect header row (find "ASIN" column)
      var hdrRow = 0;
      for (var hi = 0; hi < Math.min(raw.length, 5); hi++) {
        var rowStr = (raw[hi] || []).join(",");
        if (rowStr.indexOf("ASIN") >= 0) { hdrRow = hi; break; }
      }
      var hdr = raw[hdrRow] || [];
      // Map column indices
      var ci = {};
      hdr.forEach(function(h, idx) {
        var ht = String(h).trim();
        if (ht === "ASIN") ci.asin = idx;
        else if (ht.indexOf("\u5b58\u8d27\u7f16\u7801") >= 0) ci.code = idx;
        else if (ht === "FNSKU") ci.fnsku = idx;
        else if (ht.indexOf("\u8d27\u67dc\u53f7") >= 0) ci.container = idx;
        else if (ht.indexOf("\u5408\u540c\u53f7") >= 0) ci.contractNo = idx;
        else if (ht.indexOf("\u88c5\u7bb1\u91cf") >= 0) ci.boxQty = idx;
        else if (ht.indexOf("\u4ed3\u5e93\u63a5\u6536\u65f6\u95f4") >= 0 || ht.indexOf("\u63a5\u6536") >= 0) ci.receiveDate = idx;
        else if (ht.indexOf("\u5e93\u9f84") >= 0 && ht.indexOf("\u5269") < 0) ci.age = idx;
        else if (ht.indexOf("\u5269\u4f59\u5e93\u5b58\u5957\u6570") >= 0 || ht.indexOf("\u5269\u4f59\u5e93\u5b58") >= 0) ci.remainQty = idx;
        else if (ht.indexOf("\u5269\u4f59\u7bb1\u6570") >= 0) ci.remainBox = idx;
        else if (ht.indexOf("\u5e93\u5b58\u4f4d\u7f6e") >= 0 || ht.indexOf("\u4f4d\u7f6e") >= 0) ci.warehouse = idx;
        else if (ht.indexOf("MSKU") >= 0 || ht.indexOf("\u4e9a\u9a6c\u900a") >= 0) ci.msku = idx;
      });
      // Parse rows
      var byAsin = {};
      for (var ri = hdrRow + 1; ri < raw.length; ri++) {
        var r = raw[ri]; if (!r) continue;
        var asin = ss(r[ci.asin]); var code = ss(r[ci.code]);
        var key = asin || code; if (!key) continue;
        var remainQty = nn(r[ci.remainQty]);
        if (remainQty <= 0) continue;
        var recvRaw = r[ci.receiveDate];
        var recvDate = "";
        if (recvRaw) {
          if (typeof recvRaw === "number") { var dt = new Date((recvRaw - 25569) * 86400000); recvDate = fmtD(dt); }
          else { recvDate = String(recvRaw).replace(/\//g, "-").trim(); }
        }
        var batch = {
          asin: asin, code: code, fnsku: ss(r[ci.fnsku]),
          container: ss(r[ci.container]), contractNo: ss(r[ci.contractNo]),
          boxQty: nn(r[ci.boxQty]), receiveDate: recvDate,
          age: recvDate ? diffD(recvDate, today()) : nn(r[ci.age]),
          remainQty: remainQty, remainBox: nn(r[ci.remainBox]),
          warehouse: ss(r[ci.warehouse]),
        };
        if (!byAsin[key]) byAsin[key] = [];
        byAsin[key].push(batch);
      }
      // Sort each SKU's batches by receiveDate (FIFO: oldest first)
      Object.keys(byAsin).forEach(function(k) {
        byAsin[k].sort(function(a, b) { return a.receiveDate < b.receiveDate ? -1 : a.receiveDate > b.receiveDate ? 1 : 0; });
      });
      setOwBatches(byAsin);
      // Rebuild edits batches for matched SKUs
      if (baseRows.length > 0) {
        setEdits(function(prev) {
          var n = Object.assign({}, prev);
          baseRows.forEach(function(r) {
            var key = r.asin || r.itemCode;
            var owb = byAsin[key] || byAsin[r.itemCode] || byAsin[r.asin] || [];
            if (owb.length > 0 && n[r.id]) {
              // Replace OW-related batches with real FIFO batches
              var existing = (n[r.id].batches || []).filter(function(b) { return b.type !== "ow_batch"; });
              var newBatches = owb.map(function(ob, idx) {
                return { id: "owb_" + idx, type: "ow_batch", qty: ob.remainQty, arriveDate: ob.receiveDate, contractNo: ob.contractNo, from: ob.warehouse, status: ob.age + "\u5929", container: ob.container, age: ob.age, boxQty: ob.boxQty, remainBox: ob.remainBox };
              });
              n[r.id] = Object.assign({}, n[r.id], { batches: existing.concat(newBatches) });
            }
          });
          return n;
        });
      }
    } catch (ex) { setErr("\u6d77\u5916\u4ed3\u660e\u7ec6\u89e3\u6790\u5931\u8d25: " + ex.message); }
  };

  var getE = function(id) { return edits[id] || { fcst6m: [0,0,0,0,0,0], shipOW: 0, shipOWActual: 0, shipFac: 0, shipFacAGL: 0, note: "", confirmed: false, targetDays: globalTarget, boost: 0, orderNo: "", last6: [], avgTrend: 1, batches: [], shippingLog: [] }; };
  // ⭐ 关键修复: setE 用 p[id] (最新state) 而不是 getE(id) (闭包内旧edits)
  // 否则 连续 setE 同一SKU 的多个字段 后写入会覆盖前写入
  var setE = function(id, f, v) { setEdits(function(p) { var e2 = p[id] || { fcst6m: [0,0,0,0,0,0], shipOW: 0, shipOWActual: 0, shipFac: 0, shipFacAGL: 0, note: "", confirmed: false, targetDays: globalTarget, boost: 0, orderNo: "", last6: [], avgTrend: 1, batches: [], shippingLog: [] }; var n = Object.assign({}, p); n[id] = Object.assign({}, e2); n[id][f] = v; return n; }); };
  var setFM = function(id, mi, v) { setEdits(function(p) { var e2 = p[id] || getE(id); var n = Object.assign({}, p); var a = (e2.fcst6m || []).slice(); a[mi] = v; n[id] = Object.assign({}, e2, { fcst6m: a }); return n; }); };
  // v0.7.1: arriveDate 改动 → 持久化到后端 (debounce)
  // 用 ref 存 timer + 待发数据,在最后一次输入完 500ms 后才 POST
  var inboundOverrideTimers = useRef({});
  var saveInboundOverride = function(sku, batchKey, newDate, originalDate) {
    if (!sku || !batchKey) return; // 没 batchKey 的批次(估算来的)不持久化
    var key = sku + "|" + batchKey;
    // 取消上次的 timer
    if (inboundOverrideTimers.current[key]) {
      clearTimeout(inboundOverrideTimers.current[key]);
    }
    // debounce 500ms (防止快速点击日历产生多次请求)
    inboundOverrideTimers.current[key] = setTimeout(function() {
      inboundDateOverrideApi.set(sku, batchKey, newDate, originalDate || "", null)
        .then(function() {
          // 更新本地 state
          setInboundOverrides(function(prev) {
            var n = Object.assign({}, prev);
            n[key] = { overrideDate: newDate, originalDate: originalDate || null, note: null, updatedAt: new Date().toISOString() };
            return n;
          });
        })
        .catch(function(e) {
          console.warn("\u4fdd\u5b58\u5165\u5e93\u65e5\u671f\u8986\u76d6\u5931\u8d25:", e.response && e.response.data && e.response.data.error || e.message);
          alert("\u4fdd\u5b58\u5165\u5e93\u65e5\u671f\u5931\u8d25: " + (e.response && e.response.data && e.response.data.error || e.message));
        });
    }, 500);
  };
  
  var setBatch = function(id, batchId, field, val) {
    setEdits(function(p) {
      var e2 = p[id] || getE(id);
      var n = Object.assign({}, p);
      var batches = (e2.batches || []).map(function(b) {
        if (b.id === batchId) {
          var nb = Object.assign({}, b);
          var oldDate = nb[field];
          nb[field] = val;
          // v0.7.1: arriveDate 改动 → 持久化 (如果批次有 transferCode 可识别)
          if (field === "arriveDate" && nb.code && val !== oldDate) {
            var sku = e2.itemCode || (n[id] && n[id].itemCode);
            // batchKey = transferCode|sku
            var bk = nb.code + "|" + sku;
            saveInboundOverride(sku, bk, val, oldDate);
          }
          return nb;
        }
        return b;
      });
      n[id] = Object.assign({}, e2, { batches: batches });
      return n;
    });
  };
  var applyGT = function(v) { setGlobalTarget(v); setEdits(function(p) { var n = {}; Object.keys(p).forEach(function(id) { n[id] = Object.assign({}, p[id], { targetDays: v }); }); return n; }); };

  var handleFile = async function(f) {
    if (!f) return; setErr(""); setFn(f.name);
    try {
      var buf = await f.arrayBuffer(); var wb = XLSX.read(new Uint8Array(buf), { type: "array" }); var p = parseWorkbook(wb, snapDate);
      if (!p.length) { setErr("\u672a\u627e\u5230\u6570\u636e"); return; }
      setBaseRows(p);
      // 异步: 把Excel原始文件传给后端写MySQL (静默失败,不影响前端展示)
      // 后端会用同样parser重新解析+upsert SKU+创建Snapshot
      (async function() {
        try {
          var token = localStorage.getItem('jwt_token');
          if (!token) return; // 未登录场景, 老代码兼容
          var b64 = btoa(String.fromCharCode.apply(null, new Uint8Array(buf)));
          var resp = await fetch('/api/inventory/upload', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
            body: JSON.stringify({ fileBase64: b64, snapDate: snapDate, source: 'excel' })
          });
          if (resp.ok) {
            var json = await resp.json();
            console.log('\u2713 Excel\u5df2\u540c\u6b65\u5230\u670d\u52a1\u5668:', json.snapshot && json.snapshot.id, '\u5171', json.rowCount, '\u4e2aSKU');
          } else {
            console.warn('\u540c\u6b65\u5931\u8d25(\u4e0d\u5f71\u54cd\u672c\u5730\u4f7f\u7528):', resp.status);
          }
        } catch (e) {
          console.warn('\u540c\u6b65\u540e\u7aef\u5f02\u5e38(\u4e0d\u5f71\u54cd\u672c\u5730\u4f7f\u7528):', e.message);
        }
      })();
      var init = {};
      p.forEach(function(r) {
        var info = initFcst6(r);
        var batches = [];
        var hasRealTransit = (r.transitBatchesRaw || []).length > 0 || (r.ow2fbaBatchesRaw || []).length > 0;
        var hasRealOW = (r.owBatchesRaw || []).length > 0;
        var hasRealFactory = (r.factoryBatchesRaw || []).length > 0;

        // Default batches only if no real data from multi-sheet
        if (!hasRealTransit && !hasRealOW && !hasRealFactory) {
          batches = buildDefaultBatches(r, snapDate);
        } else {
          // Only add head-program defaults if no real transit sheet
          if (!hasRealTransit) {
            if (r.hdOver65) batches.push({ id: "h65", type: "ow2fba", qty: r.hdOver65, arriveDate: fmtD(addD(snapDate, 30)), contractNo: "", from: "\u5934\u7a0b>65\u5929", status: "\u5728\u9014" });
            if (r.hdOver40) batches.push({ id: "h40", type: "ow2fba", qty: r.hdOver40, arriveDate: fmtD(addD(snapDate, 55)), contractNo: "", from: "\u5934\u7a0b>40\u5929", status: "\u5728\u9014" });
          }
        }

        // Real OW batch data (海外仓库存明细)
        (r.owBatchesRaw || []).forEach(function(ob, idx) {
          batches.push({ id: "owb_" + idx, type: "ow_batch", qty: ob.qty, arriveDate: ob.receiveDate, contractNo: ob.contractNo, from: ob.warehouse, status: ob.age + "\u5929", container: ob.container, age: ob.age, boxQty: ob.boxQty, remainBox: ob.remainBox });
        });
        
        // ⭐ G+同步 兜底: 如果没传明细Excel 就用 apiOwByName 生成 ow_batch
        // 这样 [按仓分配] 就有数据可用
        if ((!r.owBatchesRaw || r.owBatchesRaw.length === 0) && r.apiOwByName) {
          Object.keys(r.apiOwByName).forEach(function(whName, idx) {
            if (whName === "__transit") return; // 中转仓不算
            var qty = r.apiOwByName[whName] || 0;
            if (qty <= 0) return;
            batches.push({ 
              id: "owbapi_" + idx, 
              type: "ow_batch", 
              qty: qty, 
              arriveDate: snapDate, 
              contractNo: "", 
              from: whName, 
              status: "G+\u5e93\u5b58", 
              age: 0,  // G+ 没库龄信息 - 默认0
              source: "gerp_api"  // 标记是G+ API 来源
            });
          });
        }
        // Real OW→FBA shipments (海外仓发FBA sheet)
        (r.ow2fbaBatchesRaw || []).forEach(function(ob, idx) {
          batches.push({ id: "o2f_" + idx, type: "ow2fba", qty: ob.qty, arriveDate: ob.arriveDate, shipDate: ob.shipDate, method: ob.method, contractNo: ob.contractNo, from: ob.warehouse + " " + ob.method, status: "\u5728\u9014" });
        });
        // Real sea transit batches (海运在途 sheet) — these are domestic→OW (国内海运到海外仓)
        (r.transitBatchesRaw || []).forEach(function(ob, idx) {
          batches.push({ id: "sea_" + idx, type: "dom2ow", qty: ob.qty, arriveDate: ob.arriveDate, contractNo: ob.contractNo, from: "\u6d77\u8fd0\u5728\u9014", status: ob.status || "\u5728\u9014" });
        });
        // Real factory batches (工厂库存 sheet) — these are dom2ow type with delivery dates
        (r.factoryBatchesRaw || []).forEach(function(ob, idx) {
          batches.push({ id: "fac_" + idx, type: "dom2ow", qty: ob.qty, arriveDate: ob.arriveDate, contractNo: ob.contractNo, from: ob.from, status: ob.status });
        });
        // 国内直发FBA batches — type "dom2fba", arrives directly at FBA
        (r.dom2fbaBatchesRaw || []).forEach(function(ob, idx) {
          batches.push({ id: "d2f_" + idx, type: "dom2fba", qty: ob.qty, arriveDate: ob.arriveDate, shipDate: ob.shipDate, contractNo: ob.contractNo, container: ob.container, from: "\u56fd\u5185\u76f4\u53d1FBA", status: ob.status });
        });

        init[r.id] = { fcst6m: info.fcst6m, last6: info.last6, avgTrend: info.avgTrend, shipOW: 0, shipOWActual: 0, shipFac: 0, shipFacAGL: 0, note: "", confirmed: false, targetDays: globalTarget, boost: 0, orderNo: "", batches: batches };
      });
      // M1预测=0的SKU校验(避免停售SKU显示"充足")
      var m1ZeroSkus = p.filter(function(r) {
        var f6 = (init[r.id] || {}).fcst6m || [];
        return (f6[0] === 0 || f6[0] == null) && (r.fbaA + r.fbaT + r.fbaI + r.whTot > 0);
      });
      if (m1ZeroSkus.length > 0) {
        var skuList = m1ZeroSkus.slice(0, 5).map(function(r) { return r.sku + "(" + (r.asin || "") + ")"; }).join(", ");
        var moreHint = m1ZeroSkus.length > 5 ? " 等共" + m1ZeroSkus.length + "个SKU" : "";
        var msg = "发现以下SKU本月预测(M1)=0但仍有库存:\n\n" + skuList + moreHint + 
                  "\n\n请确认是停售SKU还是数据缺失?\n\n" +
                  "· 点'确定'→ 视为正常(M1=0将按停售处理,跳过仿真)\n" +
                  "· 点'取消'→ 请回Excel检查数据后重新上传";
        if (!window.confirm(msg)) {
          setErr("已取消导入,请检查上述SKU的M1预测数据");
          return;
        }
      }
      setEdits(init);
    } catch (ex) { setErr("\u89e3\u6790\u5931\u8d25: " + ex.message); }
  };

  // 启动时: 加载最新快照 (DB) - 避免每个人都要重新同步G+
  useEffect(function() {
    // 同时拉用户上传的发货模板 (供发货准备卡 显示模板状态)
    shipmentTemplatesApi.list().then(function(list) {
      setUploadedTemplates(list || []);
    }).catch(function(e) { console.warn("\u62c9\u53d6\u53d1\u8d27\u6a21\u677f\u5931\u8d25:", e.message); });
    
    // v0.7.1: 拉入库日期覆盖 (持久化的用户改动)
    inboundDateOverrideApi.list().then(function(resp) {
      var map = {};
      (resp.overrides || []).forEach(function(o) {
        map[o.sku + "|" + o.batchKey] = {
          overrideDate: o.overrideDate,
          originalDate: o.originalDate,
          note: o.note,
          updatedAt: o.updatedAt,
          updatedBy: o.updatedBy,
        };
      });
      setInboundOverrides(map);
      setInboundOverridesLoaded(true);
      console.log("\u3010v0.7.1\u3011\u52a0\u8f7d\u5165\u5e93\u65e5\u671f\u8986\u76d6:", Object.keys(map).length, "\u6761");
    }).catch(function(e) {
      console.warn("\u62c9\u53d6\u5165\u5e93\u65e5\u671f\u8986\u76d6\u5931\u8d25:", e.message);
      setInboundOverridesLoaded(true); // 仍标记 loaded, 不阻塞页面
    });
    
    (async function() {
      setSnapshotLoading(true);
      try {
        var latestResp = await snapshotsApi.latest();
        var snap = latestResp.data && latestResp.data.snapshot;
        setLatestSnapshot(snap);
        if (snap && snap.id) {
          console.log("\u3010\u542f\u52a8\u3011\u52a0\u8f7d\u6700\u65b0\u5feb\u7167:", snap.id, "rowCount=" + snap.rowCount, snap.ageMinutes + "\u5206\u949f\u524d");
          
          // ⭐⭐ 缓存机制 - sessionStorage 缓存 snapshot 数据
          // 用 snapshotId 作 key - 同 ID 直接用缓存 (页面切换 不再重新拉 8MB)
          // 不同 ID (新同步了) - 缓存失效 重新拉
          var cacheKey = "snapshot_cache_" + snap.id;
          var cached = null;
          try {
            var cachedStr = sessionStorage.getItem(cacheKey);
            if (cachedStr) {
              cached = JSON.parse(cachedStr);
              console.log("\u3010\u542f\u52a8\u3011\u4ece\u7f13\u5b58\u52a0\u8f7d snapshot id=" + snap.id + " (\u907f\u514d\u91cd\u590d\u62c9\u53d6)");
            }
          } catch(e) {
            // 缓存解析失败 - 清掉重拉
            try { sessionStorage.removeItem(cacheKey); } catch(e2) {}
            cached = null;
          }
          
          var snapRows, auxData;
          if (cached && cached.rows && cached.rows.length > 0) {
            // 缓存命中
            snapRows = cached.rows;
            auxData = cached.auxData;
          } else {
            // 缓存未命中 - 调 API
            var rowsResp = await snapshotsApi.rows(snap.id);
            snapRows = (rowsResp.data && rowsResp.data.rows) || [];
            auxData = (rowsResp.data && rowsResp.data.auxData) || null;
            
            // 写入缓存 (限制大小 - 避免超过 sessionStorage 5MB 限制)
            try {
              // 先清除老的快照缓存 (释放空间)
              for (var i = 0; i < sessionStorage.length; i++) {
                var k = sessionStorage.key(i);
                if (k && k.indexOf("snapshot_cache_") === 0 && k !== cacheKey) {
                  sessionStorage.removeItem(k);
                  i--; // 重新检查
                }
              }
              sessionStorage.setItem(cacheKey, JSON.stringify({ rows: snapRows, auxData: auxData }));
              console.log("\u3010\u542f\u52a8\u3011\u5feb\u7167\u5df2\u7f13\u5b58 " + cacheKey);
            } catch(e) {
              // 超出 5MB 限制 - 静默失败 (下次仍重拉 - 但不影响功能)
              console.warn("\u3010\u542f\u52a8\u3011\u7f13\u5b58\u5feb\u7167\u5931\u8d25 (\u53ef\u80fd\u8d85\u8fc7\u5b58\u50a8\u4e0a\u9650):", e.message);
            }
          }
          
          // ⭐⭐ 强制诊断 - 让 用户能看到 是否 slim rows 含 apiOwByName ⭐⭐
          if (snapRows.length > 0) {
            var diagFirst = snapRows[0];
            console.log("[\u8bca\u65ad] snapshot rows[0] \u5168\u5b57\u6bb5:", Object.keys(diagFirst).sort());
            console.log("[\u8bca\u65ad] snapshot rows[0] apiOwByName:", diagFirst.apiOwByName);
            console.log("[\u8bca\u65ad] snapshot rows[0] owArr:", JSON.stringify(diagFirst.owArr), "whTot=" + diagFirst.whTot, "fbaA=" + diagFirst.fbaA, "fbaT=" + diagFirst.fbaT, "fbaI=" + diagFirst.fbaI);
            console.log("[\u8bca\u65ad] snapshot rows[0] whTot:", diagFirst.whTot);
            // 看有多少SKU 含 apiOwByName
            var hasApiOwByName = snapRows.filter(function(r) { return r.apiOwByName && Object.keys(r.apiOwByName).length > 0; }).length;
            console.log("[\u8bca\u65ad] " + hasApiOwByName + " / " + snapRows.length + " SKUs \u542b apiOwByName");
          }
          
          if (snapRows.length > 0) {
            // snapshot存的是raw G+ rows (cron同步) 或 已转换的baseRows (手动同步)
            // 判断: 如果第一行有 itemCode 字段, 就是已转换; 否则是raw G+
            var firstRow = snapRows[0];
            var isConverted = firstRow && firstRow.itemCode !== undefined;
            
            if (isConverted) {
              // 已转换的baseRows, 直接用
              setBaseRows(snapRows);
              console.log("\u3010\u542f\u52a8\u3011\u4ece\u5feb\u7167\u52a0\u8f7d", snapRows.length, "\u4e2aSKU (\u5df2\u8f6c\u6362)");
              // ⭐ 跟 raw G+ 路径 一样 - 初始化 edits (否则月度预测 + 工作台 都没数据显示)
              try {
                var fcstResp2 = await forecastsApi.list();
                var userForecasts2 = (fcstResp2.data && fcstResp2.data.forecasts) || {};
                setFcstUploaded(userForecasts2);
                var nowD2 = new Date();
                var monthList2 = [];
                for (var mi3 = 0; mi3 < 6; mi3++) {
                  var d2 = new Date(nowD2.getFullYear(), nowD2.getMonth() + mi3 + 1, 1);
                  monthList2.push(d2.getFullYear() + "-" + String(d2.getMonth() + 1).padStart(2, "0"));
                }
                var initEdits2 = {};
                snapRows.forEach(function(r) {
                  var info = initFcst6(r);
                  var algoFcst = info.fcst6m.slice();
                  var skuOverrides = userForecasts2[r.itemCode] || {};
                  var fcstSrc = ["algo","algo","algo","algo","algo","algo"];
                  monthList2.forEach(function(ym, mi4) {
                    if (skuOverrides[ym] && typeof skuOverrides[ym].qty === "number") {
                      algoFcst[mi4] = skuOverrides[ym].qty;
                      fcstSrc[mi4] = "excel";
                    }
                  });
                  // ⭐ G+ 同步快照存的是 slim rows - 没保留 batches
                  // 兜底: 用 apiOwByName 生成 ow_batch (跟手动同步路径 line 3950 逻辑一致)
                  // 这样 [按仓分配] 就有数据可用
                  var batchesArr = [];
                  if (r.apiOwByName) {
                    Object.keys(r.apiOwByName).forEach(function(whName, idx) {
                      if (whName === "__transit") return;
                      var qty = r.apiOwByName[whName] || 0;
                      if (qty <= 0) return;
                      batchesArr.push({
                        id: "owbapi_" + idx,
                        type: "ow_batch",
                        qty: qty,
                        arriveDate: snapDate,
                        contractNo: "",
                        from: whName,
                        status: "G+\u5e93\u5b58",
                        age: 0,
                        source: "gerp_api"
                      });
                    });
                  }
                  // ⭐ 同时加 transferBatches (G+调拨单 - 含合同号 contractNo 来自 d.memo)
                  // 这样发货指令能用到 真实合同号
                  if (Array.isArray(r.transferBatches)) {
                    r.transferBatches.forEach(function(tb, tbi) {
                      var shipDate = tb.realActualShip || tb.deliveryDate || "";
                      var arriveDate = "";
                      if (tb.realExpectArrival) {
                        arriveDate = tb.realExpectArrival;
                      } else if (shipDate) {
                        try {
                          var sd = new Date(shipDate);
                          var addDays = (tb.transportName || "").indexOf("\u7a7a\u8fd0") >= 0 ? 7 : (tb.transportName || "").indexOf("\u6d77\u8fd0") >= 0 ? 30 : 14;
                          arriveDate = new Date(sd.getTime() + addDays * 86400000).toISOString().substring(0, 10);
                        } catch(e) {}
                      }
                      // v0.7.1: 应用入库日期 override (用户手动改过的)
                      var origArriveDate = arriveDate;
                      var overrideApplied = false;
                      if (tb.code && r.itemCode) {
                        var overrideKey = r.itemCode + "|" + tb.code + "|" + r.itemCode;
                        // batchKey format = transferCode|sku
                        var bkLocal = tb.code + "|" + r.itemCode;
                        var ov = inboundOverrides[r.itemCode + "|" + bkLocal];
                        if (ov && ov.overrideDate) {
                          arriveDate = ov.overrideDate;
                          overrideApplied = true;
                        }
                      }
                      batchesArr.push({
                        id: "tb_" + tbi,
                        type: tb.type,                                    // dom2fba / ow2fba / dom2ow
                        qty: tb.qty,
                        from: tb.from,
                        to: tb.to,
                        method: tb.transportName || "",
                        shipDate: shipDate,
                        arriveDate: arriveDate,
                        originalArriveDate: origArriveDate,                // v0.7.1: 原始日期(不变) - 用于"恢复原日期"
                        overrideApplied: overrideApplied,                  // v0.7.1: UI 标记
                        // ⭐ 合同号 (G+ 调拨单详情 item->memo)
                        contractNo: tb.contractNo || tb.code || "",
                        code: tb.code,                                    // v0.7.1: setBatch 用 nb.code 派生 batchKey
                        transferCode: tb.code,                            // 调拨单号
                        status: tb.shipmentStatusName || tb.statusName,
                      });
                    });
                  }
                  initEdits2[r.id] = {
                    fcst6m: algoFcst, fcst6mSrc: fcstSrc,
                    last6: info.last6, avgTrend: info.avgTrend,
                    shipOW: 0, shipOWActual: 0, shipFac: 0, shipFacAGL: 0, note: "", confirmed: false,
                    targetDays: globalTarget, boost: 0, orderNo: "",
                    batches: batchesArr
                  };
                });
                setEdits(initEdits2);
                // ⭐ 调试: 看第1个SKU的batches
                var firstIdC = Object.keys(initEdits2)[0];
                if (firstIdC) {
                  var owBatchesC = (initEdits2[firstIdC].batches || []).filter(function(b) { return b.type === "ow_batch"; });
                  console.log("[DEBUG initEdits-converted] \u7b2c1\u4e2aSKU id=" + firstIdC + " batches=" + initEdits2[firstIdC].batches.length + " ow_batch=" + owBatchesC.length, owBatchesC.slice(0, 3));
                }
                console.log("\u3010\u542f\u52a8\u3011\u521d\u59cb\u5316 edits", Object.keys(initEdits2).length, "\u4e2aSKU");
              } catch (fe) { console.warn("\u521d\u59cb\u5316edits\u5931\u8d25:", fe.message); }
            } else {
              // raw G+ rows, 需要转换
              // 加载分类映射 + 负责人映射
              var whClassMap = {};
              try {
                var clsResp = await warehousesApi.classification();
                whClassMap = (clsResp.data && clsResp.data.classification) || {};
              } catch (e) {}
              var ownerNameMap = {};
              try {
                var nameResp = await usersApi.jiajiaNameMap();
                ownerNameMap = (nameResp.data && nameResp.data.map) || {};
              } catch (e) {}
              // ⭐ v2 格式: 把 selling/transfers/fbaInventoryV2/salesAnalysis 一起喂给 jiajiaToRows
              // 跟手动同步路径完全一致
              var v2Selling = (auxData && auxData.selling) || [];
              var v2Transfers = (auxData && auxData.transfers) || [];
              var v2FbaInvV2 = (auxData && auxData.fbaInventoryV2) || [];
              var v2SalesAnalysis = (auxData && auxData.salesAnalysis) || [];
              var v2Shipments = []; // shipment 接口 cron 暂未拉
              if (auxData) {
                console.log("\u3010\u542f\u52a8\u3011v2 cron snapshot \u8f85\u52a9\u6570\u636e:",
                  "selling=" + v2Selling.length,
                  "transfers=" + v2Transfers.length,
                  "fbaInvV2=" + v2FbaInvV2.length,
                  "salesAnalysis=" + v2SalesAnalysis.length);
              }
              var converted = jiajiaToRows(snapRows, snapDate, whClassMap, ownerNameMap, v2Transfers, v2Selling, v2SalesAnalysis, v2FbaInvV2, v2Shipments);
              setBaseRows(converted);
              console.log("\u3010\u542f\u52a8\u3011\u4ece\u5feb\u7167\u52a0\u8f7d", converted.length, "\u4e2aSKU (\u8f6c\u6362\u540e)");
              // 同时初始化 edits 让月度预测工作
              try {
                var fcstResp = await forecastsApi.list();
                var userForecasts = (fcstResp.data && fcstResp.data.forecasts) || {};
                setFcstUploaded(userForecasts);
                var nowD = new Date(); 
                var monthList = [];
                for (var mi = 0; mi < 6; mi++) {
                  var d = new Date(nowD.getFullYear(), nowD.getMonth() + mi + 1, 1);
                  monthList.push(d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0"));
                }
                var initEdits = {};
                converted.forEach(function(r) {
                  var info = initFcst6(r);
                  var algoFcst = info.fcst6m.slice();
                  var skuOverrides = userForecasts[r.itemCode] || {};
                  var fcstSrc = ["algo","algo","algo","algo","algo","algo"];
                  monthList.forEach(function(ym, mi2) {
                    if (skuOverrides[ym] && typeof skuOverrides[ym].qty === "number") {
                      algoFcst[mi2] = skuOverrides[ym].qty;
                      fcstSrc[mi2] = "excel";
                    }
                  });
                  initEdits[r.id] = {
                    fcst6m: algoFcst, fcst6mSrc: fcstSrc,
                    last6: info.last6, avgTrend: info.avgTrend,
                    shipOW: 0, shipOWActual: 0, shipFac: 0, shipFacAGL: 0, note: "", confirmed: false,
                    targetDays: globalTarget, boost: 0, orderNo: "",
                    batches: []
                  };
                });
                setEdits(initEdits);
              } catch (fe) { console.warn("\u521d\u59cb\u5316edits\u5931\u8d25:", fe.message); }
            }
          }
        } else {
          console.log("\u3010\u542f\u52a8\u3011\u6ca1\u6709\u5feb\u7167, \u8bf7admin/supervisor \u70b9 [\u540c\u6b65] \u521b\u5efa");
        }
      } catch (e) {
        console.warn("\u3010\u542f\u52a8\u3011\u52a0\u8f7d\u5feb\u7167\u5931\u8d25:", e.message);
      } finally {
        setSnapshotLoading(false);
      }
    })();
  }, []); // 仅在组件挂载时运行一次

  var owners = useMemo(function() { return [...new Set(baseRows.map(function(r) { return r.owner; }).filter(Boolean))].sort(); }, [baseRows]);
  var classes = useMemo(function() { return [...new Set(baseRows.map(function(r) { return r.prodClass; }).filter(Boolean))].sort(); }, [baseRows]);

  // ⭐ v0.5.0: 销量时间段切换 - 根据 salesRange 派生 effectiveBaseRows
  // 数据源优先级:
  //   1) salesAnalysis (row.salesByRange[range].sum) - G+ 销售表现接口 (393 SKU 覆盖, 后续扩展到全量)
  //   2) V2 兜底 (row.sum15ps / sum30ps) - 仅 last14d / last30d 有 V2 对应档位
  //   3) lastWeek / thisMonth: 仅 SA 提供, SA 没数据 → 0
  var effectiveBaseRows = useMemo(function() {
    if (salesRange === "last7d") return baseRows; // 默认就是 last7d - 不动 baseRows
    var rangeDays = { last7d: 7, last14d: 14, last30d: 30, lastWeek: 7, thisMonth: 30 }[salesRange] || 7;
    return baseRows.map(function(r) {
      var sa = r.salesByRange && r.salesByRange[salesRange];
      if (!sa) return r; // 旧 snapshot 无 salesByRange (兼容 v0.4.8 之前数据)
      // V2 兜底 (仅 last14d / last30d)
      var fallbackSum = null;
      if (salesRange === "last14d") fallbackSum = r.sum15ps;
      else if (salesRange === "last30d") fallbackSum = r.sum30ps;
      var saSum = (sa.sum != null && sa.sum > 0) ? sa.sum : null;
      var effectiveSum = saSum != null ? saSum : (fallbackSum || 0);
      // salesByCountry: SA 有数据用 SA, 否则 V2 兜底 (V2 的 ord7/ord15/ord30 对应 last7/14/30)
      var effectiveSbc = (sa.salesByCountry && Object.keys(sa.salesByCountry).length > 0)
        ? sa.salesByCountry
        : (r.salesByCountry || {});
      return Object.assign({}, r, {
        sum7ps: effectiveSum,                  // 字段名保留 sum7ps (语义为"选中时段总销量")
        ps: rangeDays > 0 ? effectiveSum / rangeDays : 0,
        salesByCountry: effectiveSbc,
      });
    });
  }, [baseRows, salesRange]);

  var rows = useMemo(function() {
    return effectiveBaseRows.map(function(r) {
      var e = getE(r.id);
      var tl = simulate(r, snapDate, e, pipe, replSemantic);
      var ageBands = AGE_B.map(function(b) { return { l: b.l, c: b.c, v: r[b.k] || 0 }; });
      var ageT = ageBands.reduce(function(a, b) { return a + b.v; }, 0);
      // 长库龄警告: >200天 占比 > 10% 或数量 > 50件触发
      var longAgeQty = r.over200 || 0;
      var longAgeWarn = longAgeQty > 50 || (ageT > 0 && longAgeQty / ageT > 0.1);
      var safeD = tl.safetyDays; // 28-ceil(14/2)=21
      var urgency = "safe";
      // 停售SKU优先标记,不参与常规紧急度分级
      if (tl.isDiscontinued) urgency = "discontinued";
      else if (r.fbaA === 0 || r.isUrg) urgency = "critical";
      else if (tl.fbaDays < Math.ceil(safeD / 3)) urgency = "critical";   // <7天: 连安全库存1/3都不到
      else if (tl.fbaDays < safeD) urgency = "urgent";                     // <21天: 低于安全库存
      else if (tl.fbaDays < Math.ceil(safeD * 1.5) || tl.gapDays > 0 || tl.totalCov < (e.targetDays || pipe.fbaDays) * 0.8) urgency = "watch"; // <32天或有缺口
      else if (tl.totalCov > (e.targetDays || pipe.fbaDays) * 2.5) urgency = "excess";
      // Surge as overlay (not exclusive)
      var surgeAlert = tl.surgeFlag && (e.boost || 0) === 0;
      // 派生字段: 工厂总发 = 厂海发(shipFac) + 厂直发(shipFacAGL)
      var totalFac = (e.shipFac || 0) + (e.shipFacAGL || 0);
      return Object.assign({}, r, { 
        e: e, tl: tl, ageBands: ageBands, ageT: ageT, urgency: urgency, surgeAlert: surgeAlert, 
        longAgeWarn: longAgeWarn, longAgeQty: longAgeQty, 
        canShipFac: Math.min(totalFac, r.facRem), 
        needOrder: Math.max(0, totalFac - r.facRem), 
        boxCt: r.boxQty > 0 ? Math.ceil(totalFac / r.boxQty) : 0,
        // 派生 - 海发/直发 各自能发的量(受工厂库存约束, 优先满足直发紧急)
        canShipFacAGL: Math.min(e.shipFacAGL || 0, r.facRem),
        canShipFacSea: Math.min(e.shipFac || 0, Math.max(0, r.facRem - (e.shipFacAGL || 0))),
        // 派生 - 总箱数 (海发+直发 分别算)
        boxCtAGL: r.boxQty > 0 ? Math.ceil((e.shipFacAGL || 0) / r.boxQty) : 0,
        boxCtSea: r.boxQty > 0 ? Math.ceil((e.shipFac || 0) / r.boxQty) : 0,
      });
    });
  }, [effectiveBaseRows, edits, snapDate, pipe, globalTarget, replSemantic]);
  
  // ⭐ C-1 阶段: simulate 后端化 - 双跑比对 (前端主用 + 后端异步比对)
  // 不影响用户看到的数字 - 仅在 console 报差异
  // 1-2 天观察日志后 → 切换到 完全用后端
  // 业务方报问题 → 拉日志看 哪个 SKU 哪个字段 差多少
  var simCompareLastRun = useRef(0);
  useEffect(function() {
    if (!rows || rows.length === 0) return;
    // 节流 - 5秒内只跑1次 (避免每次输入都触发)
    var now = Date.now();
    if (now - simCompareLastRun.current < 5000) return;
    simCompareLastRun.current = now;
    
    // 仅 admin/superadmin 跑比对 (避免影响普通用户)
    var me = JSON.parse(localStorage.getItem("user") || "{}");
    if (me.role !== "admin" && me.role !== "superadmin") return;
    
    // 抽样 - 仅前 100 SKU (避免一次跑 4800 太大)
    var sampleSize = Math.min(100, rows.length);
    var sampleRows = rows.slice(0, sampleSize);
    
    var skus = sampleRows.map(function(r) {
      return { sku: r, edits: getE(r.id) };
    });
    
    // 异步比对 - 失败不影响用户
    var t0 = Date.now();
    workspaceApi.simulateBatch(skus, snapDate, pipe).then(function(resp) {
      var costMs = Date.now() - t0;
      var diffs = [];
      var keyFields = ['fbaDays', 'recShip', 'urgency', 'rec_ups37', 'rec_ltl68', 'gapDays', 'gapQty'];
      
      (resp.results || []).forEach(function(item, idx) {
        var feTl = sampleRows[idx].tl;
        var beTl = item.result;
        if (!feTl || !beTl) return;
        
        keyFields.forEach(function(f) {
          var fe = feTl[f];
          var be = beTl[f];
          // 数字: 容忍 ±1 误差 (浮点)
          if (typeof fe === 'number' && typeof be === 'number') {
            if (Math.abs(fe - be) > 1) {
              diffs.push({ sku: item.itemCode, field: f, fe: fe, be: be });
            }
          } else if (fe !== be) {
            // 字符串/对象 严格匹配
            diffs.push({ sku: item.itemCode, field: f, fe: fe, be: be });
          }
        });
      });
      
      // 上报
      var summary = {
        sampleSize: sampleSize,
        totalDiffs: diffs.length,
        costMs: costMs,
        backendMs: resp.totalMs,
        avgMs: resp.avgMs,
      };
      console.log("[C-1 simulate 双跑] 摘要", summary);
      if (diffs.length > 0) {
        console.warn("[C-1 simulate 双跑] 差异 (前10):", diffs.slice(0, 10));
        // 按字段统计
        var byField = {};
        diffs.forEach(function(d) { byField[d.field] = (byField[d.field] || 0) + 1; });
        console.warn("[C-1 simulate 双跑] 按字段差异分布:", byField);
      } else {
        console.log("[C-1 simulate 双跑] ✓ 前后端 100% 一致 -", sampleSize, "SKU 已比对");
      }
    }).catch(function(err) {
      console.warn("[C-1 simulate 双跑] 后端调用失败 (不影响主流程):", err.message || err);
    });
  }, [rows, snapDate, pipe]);

  var filtered = useMemo(function() { 
    var r = rows; 
    var me = JSON.parse(localStorage.getItem("user") || "{}");
    
    // ⭐ 部门过滤 (前端) - 数据从 G+ 同步时 还没进 SKU 表 - 必须前端过滤
    // me.deptIds: 由 /api/users/me 或登录时返回 (我们用 localStorage.user.deptIds)
    // me.deptCodes: 部门 code 列表 (用于按 brand 匹配)
    var myDeptIds = me.deptIds || [];
    var myDeptCodes = me.deptCodes || [];
    var myDeptNames = me.deptNames || []; // 名称匹配 brand
    var hasAllAccess = me.role === "admin" || me.role === "superadmin";
    
    if (!hasAllAccess && (myDeptIds.length > 0 || myDeptCodes.length > 0 || myDeptNames.length > 0)) {
      // 用 SKU.deptId (后端sku表已存) 或 brand 匹配部门名 兜底
      r = r.filter(function(x) {
        // 优先 deptId 字段 (从 /api/skus 返回的)
        if (x.deptId != null) return myDeptIds.indexOf(x.deptId) >= 0;
        // 兜底: brand 匹配部门名 (用于 G+ 同步未持久化的SKU)
        if (x.brand && myDeptNames.length > 0) {
          var b = String(x.brand).toLowerCase();
          return myDeptNames.some(function(n) { return b.indexOf(n.toLowerCase()) >= 0 || n.toLowerCase().indexOf(b) >= 0; });
        }
        // 都不匹配 - 看不到
        return false;
      });
    }
    
    // 修 #5: operator 仍按 ownerId 进一步过滤 (Q3 改: 但只在没有部门时才过滤)
    // 现 Q3 = C: operator 能看本部门所有 - 跟 supervisor 一致 - 不用 ownerId 过滤
    // 注释掉旧逻辑 - 改用部门过滤
    // if (me.role === "operator" && me.id) {
    //   r = r.filter(function(x) { return x.ownerId === me.id; });
    // }
    
    if (fOwner !== "all") r = r.filter(function(x) { return x.owner === fOwner; }); 
    if (fClass !== "all") r = r.filter(function(x) { return x.prodClass === fClass; }); 
    if (fBrand !== "all") r = r.filter(function(x) { return x.brand === fBrand; });
    if (fCountry !== "all") r = r.filter(function(x) { 
      if (x.apiWarehouses && x.apiWarehouses.length > 0) {
        return x.apiWarehouses.some(function(w) { return (w.country || "").indexOf(fCountry) >= 0; });
      }
      return (x.marketplace || "").toLowerCase() === fCountry.toLowerCase();
    });
    if (fAfn !== "all") r = r.filter(function(x) { 
      if (fAfn === "fba") return x.afn === 1 || (x.fbaA + x.fbaT + x.fbaI) > 0;
      if (fAfn === "self") return x.afn === 0;
      return true;
    });
    if (fCategory !== "all") r = r.filter(function(x) { return x.prodClass === fCategory || (x.apiCategoryName || "") === fCategory; });
    if (fStore !== "all") r = r.filter(function(x) { return (x.apiStores || []).indexOf(fStore) >= 0; });
    if (fStation !== "all") r = r.filter(function(x) { return (x.apiStations || []).indexOf(fStation) >= 0; });
    if (fSku && fSku.trim()) { var q = fSku.trim().toLowerCase(); r = r.filter(function(x) { return (x.itemCode || "").toLowerCase().indexOf(q) >= 0 || (x.asin || "").toLowerCase().indexOf(q) >= 0 || (x.model || "").toLowerCase().indexOf(q) >= 0 || (x.fnsku || "").toLowerCase().indexOf(q) >= 0 || (x.msku || "").toLowerCase().indexOf(q) >= 0; }); } 
    
    // v0.7.4: 运营 tab 缺货筛选
    if (opOnlyGap) {
      r = r.filter(function(x) { return x.tl && x.tl.gapQty > 0; });
    }
    if (opGapMin > 0) {
      r = r.filter(function(x) { return x.tl && x.tl.gapQty >= opGapMin; });
    }
    
    // v0.7.4: 运营 tab 排序
    // 默认 urgency 紧急度 (向后兼容)
    if (opSortBy === "urgency" || !opSortBy) {
      return r.sort(function(a, b) { var o = ["critical", "urgent", "watch", "safe", "excess", "discontinued"]; var d = o.indexOf(a.urgency) - o.indexOf(b.urgency); if (d !== 0) return d; return (b.surgeAlert ? 1 : 0) - (a.surgeAlert ? 1 : 0); });
    }
    // 其他排序: 按指定字段
    var dir = opSortDir === "asc" ? 1 : -1;
    return r.sort(function(a, b) {
      var av, bv;
      if (opSortBy === "fbaOut") {
        // FBA 断货日: 越早越严重 (升序排,断货早的在前)
        av = (a.tl && a.tl.fbaDays != null) ? a.tl.fbaDays : 9999;
        bv = (b.tl && b.tl.fbaDays != null) ? b.tl.fbaDays : 9999;
      } else if (opSortBy === "gapQty") {
        // 缺口件数: 越大越严重 (降序排,缺口大的在前)
        av = (a.tl && a.tl.gapQty) || 0;
        bv = (b.tl && b.tl.gapQty) || 0;
      } else if (opSortBy === "totalCov") {
        // 全链覆盖天数: 越少越严重 (升序排,覆盖少的在前)
        av = (a.tl && a.tl.totalCov != null) ? a.tl.totalCov : 9999;
        bv = (b.tl && b.tl.totalCov != null) ? b.tl.totalCov : 9999;
      } else {
        av = 0; bv = 0;
      }
      return (av - bv) * dir;
    });
  }, [rows, fOwner, fClass, fBrand, fCountry, fAfn, fCategory, fStore, fStation, fSku, opSortBy, opSortDir, opOnlyGap, opGapMin]);
  
  // 分页切片: 表格只渲染当前页, 大幅减少DOM节点(3000行→100行)
  var totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  var safePageIdx = Math.min(pageIdx, totalPages - 1);
  var paginated = useMemo(function() {
    var start = safePageIdx * pageSize;
    return filtered.slice(start, start + pageSize);
  }, [filtered, safePageIdx, pageSize]);
  // 筛选条件改变时重置到第一页
  useMemo(function() { setPageIdx(0); }, [fOwner, fClass, fBrand, fCountry, fAfn, fCategory, fStore, fStation, fSku, opSortBy, opSortDir, opOnlyGap, opGapMin]);

  var toggleSel = function(id) { setSelected(function(p) { var n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n; }); };
  var toggleAll = function() { if (selAll) setSelected(new Set()); else setSelected(new Set(filtered.map(function(r) { return r.id; }))); setSelAll(!selAll); };
  var batchConfirm = function() { setEdits(function(p) { var n = Object.assign({}, p); selected.forEach(function(id) { if (n[id]) n[id] = Object.assign({}, n[id], { confirmed: true }); }); return n; }); };

  // ====== EXPORT FUNCTIONS ======
  var exportOps = function() {
    var h = ["\u65e5\u671f", "\u7f16\u53f7", "ASIN", "\u8d1f\u8d23\u4eba", "\u5de5\u5382", "\u5206\u7c7b", "\u5408\u540c\u53f7", "\u9700\u6c42\u5929"].concat(MLABELS).concat(["\u589e\u51cf%", "FBA\u53ef\u552e", "FBA\u8f6c\u8fd0", "FBA Inbound"]).concat(OW_NAMES).concat(["\u6d77\u5916\u4ed3\u5408\u8ba1", "\u5728\u9014\u5408\u8ba1", "\u5de5\u5382\u4f59", "\u5728\u5236", "FBA\u65ad\u8d27\u65e5", "\u5168\u94fe\u8def\u81f3", "\u65ad\u5728", "\u7f3a\u53e3\u5929", "\u7f3a\u53e3\u91cf", "\u63a8\u8350\u8fd0\u8f93", "\u4ed3\u53d1", "\u5382\u53d1", "\u5382\u53ef\u53d1", "\u9700\u4e0b\u5355", "\u5907\u6ce8"]);
    var lines = [h.join(",")];
    filtered.forEach(function(r) {
      var e2 = r.e; var bn = r.tl.bottleneck ? r.tl.bottleneck.phase : "\u65e0";
      var row = [snapDate, r.itemCode, r.asin, r.owner, r.factory, r.prodClass, e2.orderNo, e2.targetDays || globalTarget];
      for (var mi = 0; mi < 6; mi++) row.push(e2.fcst6m[mi] || 0);
      row = row.concat([e2.boost || 0, r.fbaA, r.fbaT, r.fbaI]);
      for (var oi = 0; oi < 5; oi++) row.push(r.owArr[oi] || 0);
      row = row.concat([r.whTot, r.trT2, r.facRem, r.inPTot, r.tl.fbaOutDate, r.tl.allOutDate, bn, r.tl.gapDays.toFixed(0), r.tl.gapQty, r.tl.recShip === "ups" ? "UPS" : r.tl.recShip === "ltl" ? "LTL" : "\u6d77\u8fd0", e2.shipOW, e2.shipFac, r.canShipFac, r.needOrder, e2.note]);
      lines.push(row.join(","));
    });
    dlCSV("\u8fd0\u8425\u8ba1\u5212_" + snapDate + ".csv", lines);
  };

  var exportSC = function() {
    var conf = rows.filter(function(r2) { return r2.e.confirmed; });
    var h = ["\u65e5\u671f", "\u7f16\u53f7", "ASIN", "\u8d1f\u8d23\u4eba", "\u5de5\u5382", "\u5408\u540c\u53f7", "\u9700\u6c42\u5929", "\u4ed3\u53d1", "\u5382\u53d1", "\u7bb1\u6570", "\u5de5\u5382\u4f59", "\u5382\u53ef\u53d1", "\u9700\u4e0b\u5355", "\u4ea4\u671f\u9884\u8ba1", "FBA\u65ad\u8d27\u65e5", "\u63a8\u8350\u8fd0\u8f93", "\u5907\u6ce8"];
    // Also export batch details
    var h2 = ["\u7f16\u53f7", "\u6279\u6b21\u7c7b\u578b", "\u6765\u6e90", "\u6570\u91cf", "\u5230\u8d27\u65e5\u671f", "\u5408\u540c\u53f7", "\u72b6\u6001"];
    var lines = [h.join(",")];
    conf.forEach(function(r2) {
      var e2 = r2.e;
      lines.push([snapDate, r2.itemCode, r2.asin, r2.owner, r2.factory, e2.orderNo, e2.targetDays || globalTarget, e2.shipOW, e2.shipFac, r2.boxCt, r2.facRem, r2.canShipFac, r2.needOrder, fmtD(addD(new Date(snapDate), pipe.factoryLead)), r2.tl.fbaOutDate, r2.tl.recShip === "ups" ? "UPS" : r2.tl.recShip === "ltl" ? "LTL" : "\u6d77\u8fd0", e2.note].join(","));
    });
    lines.push(""); lines.push("\u6279\u6b21\u660e\u7ec6"); lines.push(h2.join(","));
    conf.forEach(function(r2) {
      (r2.e.batches || []).forEach(function(b) {
        lines.push([r2.itemCode, b.type === "ow2fba" ? "\u6d77\u8fd0\u21d2FBA" : b.type === "ow_batch" ? "\u6d77\u5916\u4ed3\u6279\u6b21" : "\u56fd\u5185\u21d2\u6d77\u5916\u4ed3", b.from, b.qty, b.arriveDate, b.contractNo, b.status || ""].join(","));
      });
    });
    dlCSV("\u91c7\u8d2d\u8ba1\u5212_" + snapDate + ".csv", lines);
  };

  var dlCSV = function(name, lines) {
    var blob = new Blob(["\ufeff" + lines.join("\n")], { type: "text/csv;charset=utf-8" });
    var url = URL.createObjectURL(blob); var link = document.createElement("a"); link.href = url; link.download = name; document.body.appendChild(link); link.click(); document.body.removeChild(link); URL.revokeObjectURL(url);
  };

  // ====== SHARED: compute shipment split for an SKU (same logic as detail panel) ======
  var splitShipments = function(r2, shipMode) {
    // shipMode = "actual" (默认 优先实际) | "theory" | undefined (auto)
    var e2 = r2.e; 
    var shipQty;
    if (shipMode === "theory") shipQty = e2.shipOW || 0;
    else if (shipMode === "actual") shipQty = e2.shipOWActual || 0;
    else shipQty = (e2.shipOWActual || 0) || (e2.shipOW || 0);
    if (shipQty <= 0) return { shipments: [], shortfall: 0 };
    var bxQty = r2.boxQty || 1;
    var maxBox = pipe.maxBoxBatch || 200;
    var tailBoxThreshold = pipe.tailBoxMerge || 5;
    var owBatches3 = (e2.batches || []).filter(function(b2) { return b2.type === "ow_batch" && b2.qty > 0; }).sort(function(a2, b2) { return (b2.age || 0) - (a2.age || 0); });
    
    // ⭐⭐⭐ 三层兜底确保 [按仓分配] 永不空白
    // 兜底2: e2.batches 没 ow_batch → 用 r2.apiOwByName
    if (owBatches3.length === 0 && r2.apiOwByName) {
      Object.keys(r2.apiOwByName).forEach(function(whName) {
        if (whName === "__transit") return;
        var qty = r2.apiOwByName[whName] || 0;
        if (qty > 0) {
          owBatches3.push({ from: whName, qty: qty, age: 0, type: "ow_batch" });
        }
      });
    }
    
    // 兜底3: apiOwByName 也没 → 用 owArr (5仓数组 - 始终保留)
    if (owBatches3.length === 0 && Array.isArray(r2.owArr) && r2.owArr.length === 5) {
      var OW_NAMES_LOCAL = ["BESTPURE", "\u591a\u53d1\u8d27", "\u672a\u534a\u56fd\u9645", "\u4e5d\u65b9&\u60a6\u4fe1", "\u4e5d\u65b9\u4e2d\u8f6c"];
      r2.owArr.forEach(function(qty, idx) {
        if (qty > 0 && idx !== 4) {  // 跳过"九方中转" (中转仓)
          owBatches3.push({ from: OW_NAMES_LOCAL[idx], qty: qty, age: 0, type: "ow_batch" });
        }
      });
    }
    
    // 兜底4: 都没 - 用 whTot (总海外仓库存) 创建一个 "海外仓" 占位
    //         这样 [按仓分配] 显示 1 行 用户能看到至少有库存
    if (owBatches3.length === 0 && (r2.whTot || 0) > 0) {
      owBatches3.push({ from: "\u6d77\u5916\u4ed3", qty: r2.whTot, age: 0, type: "ow_batch" });
    }
    
    // 兜底5: 都没 - shipQty 不变 (用户填的) 但仓名 = "未知海外仓"
    //         不过 拆出 = shipQty (保证 Manifest 至少有数据行)
    if (owBatches3.length === 0 && shipQty > 0) {
      owBatches3.push({ from: "\u672a\u77e5\u4ed3", qty: shipQty, age: 0, type: "ow_batch" });
      console.warn("[splitShipments] " + r2.itemCode + " \u4ed3\u4fe1\u606f\u4e22\u5931 - \u4f7f\u7528\u5360\u4f4d\u4ed3\u540d");
    }
    
    var whMap = {}; var whOrder = [];
    owBatches3.forEach(function(b2) { 
      if (!whMap[b2.from]) { 
        whMap[b2.from] = { warehouse: b2.from, totalQty: 0, oldestAge: b2.age || 0, contractNos: [] }; 
        whOrder.push(b2.from); 
      } 
      whMap[b2.from].totalQty += b2.qty; 
      // ⭐ 收集该仓所有 batch 的 contractNo (合同号 来自 G+ 调拨单 item->memo)
      if (b2.contractNo) {
        whMap[b2.from].contractNos.push(b2.contractNo);
      }
    });
    
    // ⭐ 用户自定义分配 (优先级最高) - 来自 e2.whAlloc = { "BESTPURE": 40, "未半": 30, ... }
    // 如果设置了 - 用户手动指定每仓发多少
    // 如果没设置 - 走默认"老的先发"逻辑
    var hasUserAlloc = e2.whAlloc && Object.keys(e2.whAlloc).filter(function(k) { return (e2.whAlloc[k] || 0) > 0; }).length > 0;
    
    var shipments = []; var remaining = shipQty; var mergeInfo = []; // 记录尾量合并的仓库
    whOrder.forEach(function(whName) {
      if (remaining <= 0 && !hasUserAlloc) return;
      var wh = whMap[whName];
      var needQty;
      if (hasUserAlloc) {
        // 用户指定 - 严格按用户值
        needQty = Math.min(e2.whAlloc[whName] || 0, wh.totalQty);
      } else {
        // 默认"按库龄老的先发"
        needQty = Math.min(remaining, wh.totalQty);
      }
      if (needQty <= 0) return;
      var actualQty = needQty;
      var leftoverQty = wh.totalQty - needQty;
      var leftoverBoxes = Math.ceil(leftoverQty / bxQty);
      var tailMerged = false;
      var origQty = needQty; // 合并前的原值
      if (!hasUserAlloc && leftoverQty > 0 && leftoverBoxes <= tailBoxThreshold && leftoverBoxes > 0) {
        // 尾量合并 仅在自动模式下生效
        actualQty = wh.totalQty;
        tailMerged = true;
        mergeInfo.push({ warehouse: whName, origQty: origQty, mergedQty: actualQty, addedQty: leftoverQty, addedBoxes: leftoverBoxes });
      }
      remaining -= needQty;
      var qtyLeft = actualQty; var bNum = 1;
      while (qtyLeft > 0) {
        var maxQtyThisShip = maxBox * bxQty;
        var shipQty2 = Math.min(qtyLeft, maxQtyThisShip);
        var shipBoxes = Math.ceil(shipQty2 / bxQty);
        var boxWgt = r2.weight || 0;
        var boxL = r2.len || 0; var boxW = r2.wid || 0; var boxH = r2.hei || 0;
        shipments.push({
          warehouse: whName, whBatchNo: bNum, boxes: shipBoxes, qty: shipQty2,
          wgtKg: Math.round(shipBoxes * boxWgt * 10) / 10,
          wgtLb: Math.round(shipBoxes * boxWgt * 2.20462 * 10) / 10,
          cbm: Math.round(shipBoxes * boxL * boxW * boxH * 1000) / 1000,
          boxL_in: Math.round(boxL * 39.3701 * 100) / 100,
          boxW_in: Math.round(boxW * 39.3701 * 100) / 100,
          boxH_in: Math.round(boxH * 39.3701 * 100) / 100,
          sku: r2.itemCode, asin: r2.asin, fnsku: r2.fnsku, productName: r2.model || r2.itemCode,
          boxQty: bxQty, sizeClass: r2.prodClass || "", brand: r2.brand || "",
          whZone: r2.whZone || "",
          // ⭐ 合同号 优先级:
          //   1. 该仓所有 batch 的 contractNo (来自 G+ 调拨单 d.memo)
          //   2. 用户填的 orderNo
          //   3. 空
          contractNo: (wh.contractNos && wh.contractNos.length > 0 ? wh.contractNos.join("/") : (e2.orderNo || "")),
          tailMerged: tailMerged,            // 是否触发尾量合并
          origQty: tailMerged && bNum === 1 ? origQty : null,    // 合并前数量(只第一批显示)
          addedQty: tailMerged && bNum === 1 ? leftoverQty : null // 多发的尾量
        });
        qtyLeft -= shipQty2; bNum++;
      }
    });
    // Assign global shipment index so export functions can reference carrier_N correctly
    shipments.forEach(function(sh, idx) { sh.si = idx; });
    return { shipments: shipments, shortfall: remaining, mergeInfo: mergeInfo, hasUserAlloc: hasUserAlloc };
  };

  // ====== EXPORT: Amazon Manifest template ======
  var exportManifest = function(rList, shipMode) {
    var wb2 = XLSX.utils.book_new();
    var rows = [
      ["Merchant SKU", "Quantity", "Expiration date (MM/DD/YYYY)", "Manufacturing lot code", "Units per box", "Number of boxes", "Box length (in)", "Box width (in)", "Box height (in)", "Box weight (lb)"]
    ];
    rList.forEach(function(r2) {
      var s = splitShipments(r2, shipMode);
      s.shipments.forEach(function(sh) {
        rows.push([sh.sku, sh.qty, "", "", sh.boxQty, sh.boxes, sh.boxL_in, sh.boxW_in, sh.boxH_in, sh.wgtLb]);
      });
    });
    var ws2 = XLSX.utils.aoa_to_sheet(rows);
    XLSX.utils.book_append_sheet(wb2, ws2, "Create workflow \u2013 template");
    XLSX.writeFile(wb2, "Amazon_Manifest_" + snapDate + ".xlsx");
  };

  // ====== EXPORT: 九方发货指令 ======
  var exportJiufang = function(rList, shipMode) {
    var wb2 = XLSX.utils.book_new();
    var rows = [
      ["\u51fa\u5e93\u5355\u53f7", "\u4e0b\u5355\u65f6\u95f4", "\u5ba2\u6237\u8ba2\u5355\u53f7", "\u8d27\u67dc\u53f7", "\u5e97\u94fa", "\u54c1\u724c", "\u4ea7\u54c1\u540d\u79f0", "\u7bb1\u5527", "\u65e7FNSKU", "\u65b0FNSKU", "\u4e0b\u5355\u4ef6\u6570PCS", "\u4e0b\u5355\u6570\u91cfCTN", "\u7269\u6d41\u6e20\u9053/\u51fa\u5e93\u65b9\u5f0f", "\u8d27\u4ef6\u7f16\u53f7shipment ID", "FBA\u4ed3\u7801", "\u64cd\u4f5c\u5185\u5bb9", "\u64cd\u4f5c\u8981\u6c42", "\u7bb1\u53f7", "\u8ffd\u8e2a\u53f7/\u5feb\u9012\u5355\u53f7", "\u6253\u677f\u6570", "\u5907\u6ce8", "", "", "\u8d27\u7269\u7f16\u53f7"]
    ];
    var orderBase = "AMUS" + snapDate.replace(/-/g, "").substring(2);
    var orderIdx = 1;
    rList.forEach(function(r2) {
      var s = splitShipments(r2, shipMode);
      var e2 = r2.e;
      s.shipments.filter(function(sh) { return sh.warehouse.indexOf("\u4e5d\u65b9") >= 0 && sh.warehouse.indexOf("\u4e2d\u8f6c") < 0; }).forEach(function(sh) {
        var orderNo = orderBase + "-" + orderIdx; orderIdx++;
        // UPS vs LTL话术 — use global sh.si to read correct carrier
        var carrier = e2["carrier_" + sh.si] || "LTL";
        var isUPS = carrier === "UPS";
        var channel = isUPS ? "UPS\u81ea\u63d0" : "\u5361\u8f66\u81ea\u63d0";
        var opContent = isUPS ? "\u8bf7\u8d34\u5927\u6807\u53d1\u8d70\uff0c\u5e76\u4e14\u53ea\u8d34\u4e00\u5f20FBA&UPS\u6807\u7b7e\uff0c\u65e0\u9700\u8d34\u4e24\u5f20" : "\u8bf7\u8d34\u5927\u6807\u548c\u6258\u62cd\u6807\u7b7e\u53d1\u8d70\uff0c\u5e76\u4e14\u53ea\u8d34\u4e00\u5f20FBA\u6807\u7b7e\uff0c\u65e0\u9700\u8d34\u4e24\u5f20";
        var opReq = isUPS ? "\u6309\u7bb1\u51fa\u5e93" : "\u6309\u6258\u62cd\u51fa\u5e93";
        rows.push([
          orderNo, snapDate, sh.contractNo, "", "AMZ", sh.brand || "", sh.productName, sh.productName, sh.fnsku, "\u65e0",
          sh.qty, sh.boxes, channel, e2["shipId_" + sh.warehouse] || "", e2["fbaCode_" + sh.warehouse] || "",
          opContent, opReq, e2["boxRange_" + sh.warehouse] || "", "", "", "", "", "", sh.sku
        ]);
      });
    });
    var ws2 = XLSX.utils.aoa_to_sheet(rows);
    XLSX.utils.book_append_sheet(wb2, ws2, "\u51fa\u5e93\u8ba2\u5355\u8868");
    XLSX.writeFile(wb2, "\u4e5d\u65b9\u53d1\u8d27\u6307\u4ee4_" + snapDate + ".xlsx");
  };

  // ====== EXPORT: 未半发货指令 ======
  var exportWeiban = function(rList, shipMode) {
    var wb2 = XLSX.utils.book_new();
    var rows = [
      ["\u65e5\u671f", "\u5165\u4ed3\u53f7", "\u5e97\u94fa", "\u54c1\u724c", "\u4ed3\u5e93", "\u4ea7\u54c1\u540d\u79f0", "\u7bb1\u5527", "\u65e7FNSKU", "\u7bb1\u6570", "\u6570\u91cf", "\u65b0FNSKU", "\u64cd\u4f5c\u5185\u5bb9", "\u88c5\u7bb1\u8981\u6c42", "\u53d1\u8d27\u6e20\u9053", "\u4ea7\u54c1\u56fe\u7247", "\u5907\u6ce8"]
    ];
    rList.forEach(function(r2) {
      var s = splitShipments(r2, shipMode);
      var e2 = r2.e;
      s.shipments.filter(function(sh) { return sh.warehouse.indexOf("\u672a\u534a") >= 0; }).forEach(function(sh) {
        var carrier = e2["carrier_" + sh.si] || "LTL";
        var isUPS = carrier === "UPS";
        var opContent = isUPS ? "\u6309\u7bb1\u51fa\u5e93" : "\u6309\u6258\u62cd\u51fa\u5e93";
        var packReq = isUPS ? "\u8bf7\u8d34\u5927\u6807\u53d1\u8d70\uff0c\u5e76\u4e14\u53ea\u8d34\u4e00\u5f20FBA&UPS\u6807\u7b7e\uff0c\u65e0\u9700\u8d34\u4e24\u5f20" : "\u8bf7\u8d34\u5927\u6807\u548c\u6258\u62cd\u6807\u7b7e\u53d1\u8d70\uff0c\u5e76\u4e14\u53ea\u8d34\u4e00\u5f20FBA\u6807\u7b7e\uff0c\u65e0\u9700\u8d34\u4e24\u5f20";
        var channel = isUPS ? "UPS\u81ea\u63d0" : "LTL\u81ea\u63d0";
        rows.push([
          snapDate, sh.contractNo, "AMZ", (sh.brand || "").toUpperCase(), sh.whZone || "WB01", sh.productName, sh.productName, sh.fnsku,
          sh.boxes, sh.qty, "\u65e0", opContent, packReq, channel,
          "AMZ put on FBA label and pallet label",
          (e2["shipId_" + sh.warehouse] || "") + (e2["fbaCode_" + sh.warehouse] ? " \u53d1\u5f80" + e2["fbaCode_" + sh.warehouse] : "")
        ]);
      });
    });
    var ws2 = XLSX.utils.aoa_to_sheet(rows);
    XLSX.utils.book_append_sheet(wb2, ws2, "\u5de5\u4f5c\u88681");
    XLSX.writeFile(wb2, "\u672a\u534a\u53d1\u8d27\u6307\u4ee4_" + snapDate + ".xlsx");
  };

  // ====== EXPORT: BESTPURE FBA_Operate_Document ======
  var exportBPOperate = function(rList, shipMode) {
    var wb2 = XLSX.utils.book_new();
    var bpShipments = [];
    rList.forEach(function(r2) {
      var s = splitShipments(r2, shipMode);
      s.shipments.filter(function(sh) { var w = (sh.warehouse || "").toUpperCase(); return /^BP\d+/i.test(w) || w.indexOf("BP") >= 0 || w.indexOf("BEST") >= 0; }).forEach(function(sh) {
        var e2 = r2.e;
        var carrier = e2["carrier_" + sh.si] || "LTL";
        var remark = carrier === "UPS" ? "UPS" : carrier === "BOTH" ? "BOTH LABELS" : "LTL";
        bpShipments.push({ sh: sh, carrier: carrier, remark: remark, shipId: e2["shipId_" + sh.warehouse] || "", fbaCode: e2["fbaCode_" + sh.warehouse] || "" });
      });
    });
    if (bpShipments.length === 0) return;
    var orderNo = "AMUS" + snapDate.replace(/-/g, "").substring(2) + "01";
    var rows = [
      ["AMZ       " + orderNo],
      ["Model No.", "Description", "Unites/Sets", "CTN", "Total", "Remark", "", ""]
    ];
    var totalCTN = 0; var totalUnits = 0;
    bpShipments.forEach(function(item) {
      var sh = item.sh;
      rows.push([sh.sku, sh.productName, sh.boxQty, sh.boxes, sh.qty, item.remark, "RMA", sh.fnsku]);
      totalCTN += sh.boxes; totalUnits += sh.qty;
    });
    rows.push(["SUBTOTAL", "", "", totalCTN, totalUnits, "", "", ""]);
    rows.push(["", "", "", "", "", "\u5907\u6ce8\u6307\u4ee4"]);
    rows.push(["", "", "", "", "", "UPS   \u53ea\u53d1UPS\u7684\u8ba2\u5355\u5199UPS LABEL"]);
    rows.push(["", "", "", "", "", "BOTH LABELS \u9700\u8981\u8d34\u5c0f\u6807\u7b7e\u7684\u5199 BOTH LABELS \u5e76\u4e14\u8bb0\u5f97\u63d0\u4f9b\u5c0f\u6807\u7b7e"]);
    rows.push(["", "", "", "", "", "LTL   \u53ea\u662f\u53d1\u62d6\u4e0d\u8d34\u5c0f\u6807\u7684\u5199LTL \u5373\u53ef"]);
    var ws2 = XLSX.utils.aoa_to_sheet(rows);
    XLSX.utils.book_append_sheet(wb2, ws2, "Sheet1");
    XLSX.writeFile(wb2, "FBA_Operate_Document-" + orderNo + ".xlsx");
  };

  // ====== EXPORT: BESTPURE FBA_INVOICE ======
  var exportBPInvoice = function(rList, shipMode) {
    var wb2 = XLSX.utils.book_new();
    var bpShipments = [];
    rList.forEach(function(r2) {
      var s = splitShipments(r2, shipMode);
      s.shipments.filter(function(sh) { var w = (sh.warehouse || "").toUpperCase(); return /^BP\d+/i.test(w) || w.indexOf("BP") >= 0 || w.indexOf("BEST") >= 0; }).forEach(function(sh) {
        bpShipments.push({ sh: sh });
      });
    });
    if (bpShipments.length === 0) return;
    var orderNo = "AMUS" + snapDate.replace(/-/g, "").substring(2) + "01";
    var rows = [
      ["", "", "INVOICE"],
      ["", "BEST PURE USA INC."],
      ["", "3717 San Gabriel River Prkwy, Apt A"],
      ["", "Pico Rivera, CA 90660", "No. \u5355\u53f7", orderNo + "BP"],
      ["", "562-273-8356", "Date \u65e5\u671f", snapDate],
      ["", "bestpureinfo@gmail.com"],
      [""],
      ["Bill To", "", "Ship To"],
      ["AMZ", "", "AMZ"],
      [""],
      ["Item No.\n\u5916\u7bb1\u8d27\u53f7", "Description-SKU\nSKU\u578b\u53f7", "Unit/ Set \nPer Case\n\u5355\u7bb1\u88c5\u91cf", "Case (s)\n\u51fa\u5e93\u7bb1\u6570", "Total \nUnit/ Set\n\u603b\u652f/\u5957\u6570", "", "Pallet Info\n\u6258\u76d8\u4fe1\u606f"]
    ];
    var totalCTN = 0; var totalUnits = 0;
    bpShipments.forEach(function(item) {
      var sh = item.sh;
      rows.push([sh.sku, sh.productName, sh.boxQty, sh.boxes, sh.qty, "", sh.fnsku]);
      totalCTN += sh.boxes; totalUnits += sh.qty;
    });
    rows.push(["", "SUBTOTAL", "", totalCTN, totalUnits]);
    var ws2 = XLSX.utils.aoa_to_sheet(rows);
    XLSX.utils.book_append_sheet(wb2, ws2, "Sheet2");
    XLSX.writeFile(wb2, "FBA_INVOICE-" + orderNo + ".xlsx");
  };

  // ====== EXPORT: 大榕树 LTL manifest ======
  var exportDarongshu = function(rList, shipMode) {
    var wb2 = XLSX.utils.book_new();
    var rows = [
      ["SKU", "\u8d27\u67dc\u53f7", "\u88c5\u7bb1\u91cf", "\u7bb1\u6570", "\u5957\u6570", "\u7bb1\u53f7", "\u8d27\u7269\u7f16\u53f7"]
    ];
    rList.forEach(function(r2) {
      var s = splitShipments(r2, shipMode);
      s.shipments.forEach(function(sh) {
        var e2 = r2.e;
        rows.push([
          sh.sku, sh.contractNo, sh.boxQty, sh.boxes, sh.qty,
          e2["boxRange_" + sh.warehouse] || "", sh.productName
        ]);
      });
    });
    var ws2 = XLSX.utils.aoa_to_sheet(rows);
    XLSX.utils.book_append_sheet(wb2, ws2, "Sheet1");
    var fn = "AMUS" + snapDate.replace(/-/g, "").substring(2) + "-\u5927\u69d5\u6811_LTL.xlsx";
    XLSX.writeFile(wb2, fn);
  };

  // ====== EXPORT: All templates at once (auto-select by warehouse) ======
  var exportAllTemplates = async function(rList) {
    // 用户先选 理论or实际
    var hasTheory = rList.some(function(r2) { return (r2.e.shipOW || 0) > 0; });
    var hasActual = rList.some(function(r2) { return (r2.e.shipOWActual || 0) > 0; });
    
    if (!hasTheory && !hasActual) {
      alert("\u6ca1\u6709\u9700\u53d1\u8d27\u7684SKU\uff08\u9700\u586b\u5199\u201c\u270f\u4ed3\u53d1\u7406\u8bba\u201d\u6216\u201c\u270f\u4ed3\u53d1\u5b9e\u9645\u201d\u5217\uff09");
      return;
    }
    
    var shipMode;
    if (hasTheory && hasActual) {
      var choice = prompt("\u8bf7\u9009\u62e9\u53d1\u8d27\u91cf\u6765\u6e90:\n\n1 = \u4ed3\u53d1\u7406\u8bba (\u5907\u8d27\u51b3\u7b56\u91cf, \u4e0d\u53d7\u5e93\u5b58\u7ea6\u675f)\n2 = \u4ed3\u53d1\u5b9e\u9645 (\u53d7\u6d77\u5916\u4ed3\u5e93\u5b58\u7ea6\u675f)\n\n\u8f93\u5165 1 \u6216 2:", "2");
      if (choice === null) return; // 用户取消
      shipMode = choice === "1" ? "theory" : "actual";
    } else if (hasTheory) {
      shipMode = "theory";
    } else {
      shipMode = "actual";
    }
    
    var validList = rList.filter(function(r2) { 
      var qty = shipMode === "theory" ? (r2.e.shipOW || 0) : (r2.e.shipOWActual || 0);
      return qty > 0; 
    });
    if (validList.length === 0) { alert("\u6ca1\u6709SKU\u7b26\u5408\u6240\u9009\u53d1\u8d27\u91cf"); return; }
    
    // 检测每个仓 是否有发货量 - 用 splitShipments 后的真实拆分(含用户的 whAlloc + shipMode)
    var whHasGoods = {};  // { 仓名: 总发货量 }
    validList.forEach(function(r2) {
      var s = splitShipments(r2, shipMode);
      s.shipments.forEach(function(sh) {
        whHasGoods[sh.warehouse] = (whHasGoods[sh.warehouse] || 0) + sh.qty;
      });
    });
    
    // 按仓名 → 模板函数 映射
    // ⭐ 优先用 用户上传的模板 (从后端拉) - fallback 到 hardcoded 内置模板
    var templateMap = [
      { match: function(n) { return n.indexOf("\u4e5d\u65b9") >= 0 && n.indexOf("\u4e2d\u8f6c") < 0; }, name: "\u4e5d\u65b9", fn: function(l) { exportJiufang(l, shipMode); } },
      { match: function(n) { return n.indexOf("\u672a\u534a") >= 0; }, name: "\u672a\u534a", fn: function(l) { exportWeiban(l, shipMode); } },
      { match: function(n) { return n.indexOf("BP") >= 0 || n.indexOf("BEST") >= 0; }, name: "BESTPURE", fn: function(l) { exportBPOperate(l, shipMode); exportBPInvoice(l, shipMode); } },
      { match: function(n) { return n.indexOf("\u5927\u69d5\u6811") >= 0 || n.indexOf("\u60a6\u4fe1") >= 0; }, name: "\u5927\u69d5\u6811/\u60a6\u4fe1", fn: function(l) { exportDarongshu(l, shipMode); } },
    ];
    
    // 从后端拉用户上传的模板列表 (异步)
    var userTemplates = [];
    try {
      userTemplates = await shipmentTemplatesApi.list();
      userTemplates = (userTemplates || []).filter(function(t) { return t.isActive; });
    } catch (e) {
      console.warn("[\u53d1\u8d27\u6307\u4ee4] \u62c9\u53d6\u7528\u6237\u6a21\u677f\u5931\u8d25:", e.message);
    }
    
    // 找匹配的仓 - 准备下载列表
    // ⭐ 优先级: 1. hardcoded 内置模板 (九方/未半/BP/大榕树) 2. 用户上传的模板 3. 跳过
    var willDownload = [];
    var unmatched = [];
    var willUseUserTemplate = []; // [{ whName, template }]
    Object.keys(whHasGoods).forEach(function(whName) {
      if (whHasGoods[whName] <= 0) return;
      // 1. 内置模板优先
      var matched = templateMap.find(function(t) { return t.match(whName); });
      if (matched) {
        if (willDownload.indexOf(matched.name) < 0) willDownload.push(matched.name);
        return;
      }
      // 2. 用户上传的模板 - 包含匹配
      var userTpl = userTemplates.find(function(t) {
        return whName.indexOf(t.warehouseMatch) >= 0 || t.warehouseMatch.indexOf(whName) >= 0;
      });
      if (userTpl) {
        willUseUserTemplate.push({ whName: whName, template: userTpl });
        return;
      }
      // 3. 都没匹配
      unmatched.push(whName);
    });
    
    var modeLabel = shipMode === "theory" ? "\u7406\u8bba\u53d1\u8d27\u91cf" : "\u5b9e\u9645\u53d1\u8d27\u91cf";
    var msg = "\u4f7f\u7528 [" + modeLabel + "] \u4e0b\u8f7d\u4ee5\u4e0b\u4ed3\u7684\u53d1\u8d27\u6307\u4ee4:\n\n";
    var idx = 0;
    willDownload.forEach(function(wn) {
      idx++;
      msg += "\u2713 " + idx + ". " + wn + " \u53d1\u8d27\u6307\u4ee4 (\u5185\u7f6e)\n";
    });
    willUseUserTemplate.forEach(function(item) {
      idx++;
      msg += "\u2713 " + idx + ". " + item.whName + " \u53d1\u8d27\u6307\u4ee4 (\u7528\u6237\u4e0a\u4f20\u6a21\u677f: " + item.template.templateName + ")\n";
    });
    if (unmatched.length > 0) {
      msg += "\n\u26a0 \u4ee5\u4e0b\u4ed3\u672a\u5339\u914d\u5230\u6a21\u677f \u5c06\u88ab\u8df3\u8fc7:\n  " + unmatched.join(", ");
      msg += "\n\n(\u5982\u9700\u4e3a\u8fd9\u4e9b\u4ed3\u751f\u6210\u53d1\u8d27\u6307\u4ee4 \u8bf7admin\u5230 [\ud83d\udcc4\u6a21\u677f] \u4e0a\u4f20\u5bf9\u5e94\u6a21\u677f)";
    }
    msg += "\n\n\u540c\u65f6\u4e5f\u4f1a\u4e0b\u8f7d Amazon Manifest";
    msg += "\n\u70b9 \u786e\u8ba4 \u5f00\u59cb\u4e0b\u8f7d";
    
    if (!confirm(msg)) return;
    
    exportManifest(validList, shipMode);
    
    // ⭐ 自动创建货件追踪记录 (按SKU)
    try {
      var shipmentRecords = [];
      validList.forEach(function(r2) {
        var s = splitShipments(r2, shipMode);
        // 按目标仓 分组生成货件 (一个仓 一条记录)
        var byWh = {};
        s.shipments.forEach(function(sh) {
          if (!byWh[sh.warehouse]) byWh[sh.warehouse] = { qty: 0, boxes: 0, wgtKg: 0, cbm: 0 };
          byWh[sh.warehouse].qty += sh.qty || 0;
          byWh[sh.warehouse].boxes += sh.boxes || 0;
          byWh[sh.warehouse].wgtKg += sh.wgtKg || 0;
          byWh[sh.warehouse].cbm += sh.cbm || 0;
        });
        Object.keys(byWh).forEach(function(whName) {
          var grp = byWh[whName];
          var estPallets = Math.ceil(grp.boxes / (pipe.palletMaxBox || 48));
          shipmentRecords.push({
            fromWarehouse: whName,
            marketplace: r2.marketplace || null,
            carrier: r2.tl && r2.tl.replZone === "urgent" ? "UPS" : "LTL",
            skuList: [{ sku: r2.itemCode, qty: grp.qty, boxes: grp.boxes }],
            estPallets: estPallets,
            estWeightKg: Math.round(grp.wgtKg * 10) / 10,
            estCBM: Math.round(grp.cbm * 1000) / 1000,
            estBoxes: grp.boxes,
            status: "pending_pallet",
            contractNo: r2.e.orderNo || null,
          });
        });
      });
      if (shipmentRecords.length > 0) {
        shipmentsApi.createBatch(shipmentRecords).then(function(res) {
          var msg = "\u2713 \u521b\u5efa " + res.count + " \u4e2a\u8d27\u4ef6\u8ffd\u8e2a\u8bb0\u5f55";
          if (res.skipped > 0) msg += " (\u8df3\u8fc7 " + res.skipped + " \u4e2a\u91cd\u590d)";
          console.log(msg);
        }).catch(function(e) {
          console.warn("\u8d27\u4ef6\u8ffd\u8e2a\u521b\u5efa\u5931\u8d25 (\u4e0d\u5f71\u54cd\u4e0b\u8f7d):", e);
        });
      }
    } catch (e) { console.warn("\u8d27\u4ef6\u8ffd\u8e2a\u521b\u5efa\u5931\u8d25:", e); }
    
    // 按仓 调用对应模板函数
    templateMap.forEach(function(t) {
      var hasIt = Object.keys(whHasGoods).some(function(wn) { return whHasGoods[wn] > 0 && t.match(wn); });
      if (hasIt) t.fn(validList);
    });
    
    // ⭐ 处理 用户上传模板 (调后端 render API)
    for (var ui = 0; ui < willUseUserTemplate.length; ui++) {
      var item = willUseUserTemplate[ui];
      try {
        // 收集这个仓 要发的 SKU 数据 (调splitShipments 看哪些SKU走这仓)
        var rowsForWh = [];
        validList.forEach(function(r2) {
          var s = splitShipments(r2, shipMode);
          s.shipments.forEach(function(sh) {
            if (sh.warehouse !== item.whName) return;
            rowsForWh.push({
              SKU: r2.itemCode,
              ASIN: r2.asin || "",
              FNSKU: r2.fnsku || "",
              MSKU: r2.msku || "",
              MODEL: r2.model || "",
              QTY: sh.qty,
              BOXES: sh.boxes,
              BOX_QTY: sh.boxQty || r2.boxQty || 1,
              BOX_L: sh.boxL_in || "",
              BOX_W: sh.boxW_in || "",
              BOX_H: sh.boxH_in || "",
              BOX_WGT: sh.wgtLb || "",
              WAREHOUSE: item.whName,
              SHIP_DATE: snapDate,
              ORDER_NO: r2.e.orderNo || "",
              // ⭐ 合同号 (G+ 调拨单 item->memo 来源)
              // 优先用 splitShipments 给出的 contractNo (取自该仓所有 batch 的合同号)
              CONTRACT_NO: sh.contractNo || r2.e.orderNo || "",
              BRAND: r2.brand || "",
              MARKET: r2.marketplace || "",
            });
          });
        });
        if (rowsForWh.length === 0) continue;
        
        var blob = await shipmentTemplatesApi.render(item.whName, rowsForWh);
        var url = URL.createObjectURL(blob);
        var a = document.createElement("a");
        a.href = url;
        a.download = item.template.templateName + "_" + item.whName + "_" + snapDate + ".xlsx";
        a.click();
        URL.revokeObjectURL(url);
      } catch (e) {
        console.error("[\u53d1\u8d27\u6307\u4ee4] \u6e32\u67d3\u6a21\u677f\u5931\u8d25 " + item.whName + ":", e.message);
        alert("\u751f\u6210 [" + item.whName + "] \u53d1\u8d27\u6307\u4ee4\u5931\u8d25: " + (e.response && e.response.data && e.response.data.error || e.message));
      }
    }
  };

  // ====== SC UPLOAD: Import edited batch data back ======
  var scFileRef = useRef();
  var handleSCUpload = async function(f) {
    if (!f) return;
    try {
      var text = await f.text();
      var lines = text.split("\n").map(function(l) { return l.split(","); });
      // Find batch section
      var batchStart = -1;
      for (var li = 0; li < lines.length; li++) { if (lines[li][0] && lines[li][0].trim() === "\u6279\u6b21\u660e\u7ec6") { batchStart = li + 2; break; } }
      if (batchStart < 0) {
        // Try to read main section: update shipOW, shipFac, orderNo, note
        for (var li2 = 1; li2 < lines.length; li2++) {
          var cols = lines[li2]; if (!cols || cols.length < 10) continue;
          var code = (cols[1] || "").trim();
          var matched = rows.find(function(r2) { return r2.itemCode === code; });
          if (matched) {
            var eid = matched.id;
            if (cols[5]) setE(eid, "orderNo", cols[5].trim());
            if (cols[7]) setE(eid, "shipOW", Number(cols[7]) || 0);
            if (cols[8]) setE(eid, "shipFac", Number(cols[8]) || 0);
            if (cols[16]) setE(eid, "note", cols[16].trim());
          }
        }
      } else {
        // Read batch updates: itemCode, type, from, qty, arriveDate, contractNo
        for (var li3 = batchStart; li3 < lines.length; li3++) {
          var bc = lines[li3]; if (!bc || bc.length < 5 || !bc[0].trim()) continue;
          var bCode = bc[0].trim();
          var bMatch = rows.find(function(r2) { return r2.itemCode === bCode; });
          if (bMatch) {
            var beid = bMatch.id;
            var bFrom = (bc[2] || "").trim();
            var bArr = (bc[4] || "").trim();
            var bCon = (bc[5] || "").trim();
            // Find matching batch by from name
            var curBatches = (getE(beid).batches || []).map(function(b) {
              if (b.from === bFrom || b.from.indexOf(bFrom) >= 0) {
                return Object.assign({}, b, { arriveDate: bArr || b.arriveDate, contractNo: bCon || b.contractNo, qty: Number(bc[3]) || b.qty });
              }
              return b;
            });
            setE(beid, "batches", curBatches);
          }
        }
      }
    } catch (ex) { setErr("\u4e0a\u4f20\u5931\u8d25: " + ex.message); }
  };
  var bs = function(a, c) { return { padding: "3px 10px", borderRadius: 6, cursor: "pointer", fontSize: 10, fontWeight: 700, border: "2px solid " + (a ? c : T.bd), background: a ? c + "08" : "#fff", color: a ? c : T.tx3 }; };
  var fb = function(a, c) { return { padding: "1px 7px", borderRadius: 4, cursor: "pointer", fontSize: 9, fontWeight: 600, border: "1.5px solid " + (a ? c : T.bd), background: a ? c + "08" : "#fff", color: a ? c : T.tx3 }; };

  // 构建发货准备卡数据
  var buildShipPrep = function(rList) {
    var items = [];
    var totalWgtKg = 0, totalCBM = 0, totalQty = 0, totalBoxes = 0;
    rList.forEach(function(r2) {
      if (!r2) return;
      var s = splitShipments(r2);
      var rWgt = 0, rCBM = 0, rBoxes = 0, rQty = 0;
      s.shipments.forEach(function(sh) { rWgt += sh.wgtKg || 0; rCBM += sh.cbm || 0; rBoxes += sh.boxes || 0; rQty += sh.qty || 0; });
      items.push({ r: r2, shipments: s.shipments, shortfall: s.shortfall, tailMerges: s.tailMerges, wgtKg: rWgt, cbm: rCBM, boxes: rBoxes, qty: rQty });
      totalWgtKg += rWgt; totalCBM += rCBM; totalQty += rQty; totalBoxes += rBoxes;
    });
    var wgtLb = totalWgtKg * 2.20462;
    // 价格估算
    var upsCost = totalWgtKg * (pipe.upsRate || 0.85);
    var ltlCost = totalCBM * (pipe.ltlRate || 180);
    // 打托 (LTL必打托)
    var palletMax = pipe.palletMaxBox || 48;
    var palletCount = totalBoxes > 0 ? Math.ceil(totalBoxes / palletMax) : 0;
    // 推荐
    var anyUrgent = rList.some(function(r2) { return r2 && r2.tl && r2.tl.fbaDays < pipe.upsWarn; });
    var recommended = anyUrgent ? "UPS" : (upsCost < ltlCost ? "UPS" : "LTL");
    return { items: items, totalWgtKg: totalWgtKg, totalCBM: totalCBM, totalQty: totalQty, totalBoxes: totalBoxes, wgtLb: wgtLb, upsCost: upsCost, ltlCost: ltlCost, palletCount: palletCount, recommended: recommended, anyUrgent: anyUrgent };
  };

  return (
    <div style={{ minHeight: "100vh", background: T.pg, fontFamily: "'Noto Sans SC','DM Sans',system-ui,sans-serif", color: T.tx }}>
      <style>{`@import url('https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;700;800&family=Noto+Sans+SC:wght@400;500;700;900&display=swap');*{box-sizing:border-box}::-webkit-scrollbar{width:5px}::-webkit-scrollbar-thumb{background:#cbd5e1;border-radius:3px}table th,table td{padding:4px 5px;font-size:10px}input[type=number]::-webkit-inner-spin-button{opacity:.3}`}</style>

      {/* 发货准备卡 */}
      {shipModal && (function() {
        var prep = buildShipPrep(shipModal.rows);
        var carrier = shipModal.carrier || prep.recommended;
        
        // ⭐ 预先扫描 - 哪些仓有模板/没模板 (只看 内置 - 用户上传模板异步拉)
        var whTouched = {}; // { 仓名: 总量 }
        shipModal.rows.forEach(function(r2) {
          var s = splitShipments(r2);
          s.shipments.forEach(function(sh) {
            whTouched[sh.warehouse] = (whTouched[sh.warehouse] || 0) + sh.qty;
          });
        });
        var builtInRules = [
          { match: function(n) { return n.indexOf("\u4e5d\u65b9") >= 0 && n.indexOf("\u4e2d\u8f6c") < 0; }, name: "\u4e5d\u65b9" },
          { match: function(n) { return n.indexOf("\u672a\u534a") >= 0; }, name: "\u672a\u534a" },
          { match: function(n) { return n.indexOf("BP") >= 0 || n.indexOf("BEST") >= 0; }, name: "BESTPURE" },
          { match: function(n) { return n.indexOf("\u5927\u69d5\u6811") >= 0 || n.indexOf("\u60a6\u4fe1") >= 0; }, name: "\u5927\u69d5\u6811/\u60a6\u4fe1" },
        ];
        var matchedWh = [];
        var unmatchedWh = [];
        var userTplWh = [];
        Object.keys(whTouched).forEach(function(wn) {
          if (whTouched[wn] <= 0) return;
          var found = builtInRules.find(function(r) { return r.match(wn); });
          if (found) {
            matchedWh.push({ wh: wn, qty: whTouched[wn], tplName: found.name + " (\u5185\u7f6e)" });
          } else {
            // 看用户上传模板里有没有
            var ut = uploadedTemplates && uploadedTemplates.find(function(t) {
              return t.isActive && (wn.indexOf(t.warehouseMatch) >= 0 || t.warehouseMatch.indexOf(wn) >= 0);
            });
            if (ut) {
              userTplWh.push({ wh: wn, qty: whTouched[wn], tplName: ut.templateName });
            } else {
              unmatchedWh.push({ wh: wn, qty: whTouched[wn] });
            }
          }
        });
        
        return <div onClick={function() { setShipModal(null); }} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
          <div onClick={function(ev) { ev.stopPropagation(); }} style={{ width: "90%", maxWidth: 900, maxHeight: "90vh", overflow: "auto", background: "#fff", borderRadius: 12, padding: 20 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
              <h2 style={{ margin: 0, fontSize: 14, fontWeight: 700 }}>{"\ud83d\udce6 \u53d1\u8d27\u51c6\u5907\u5361 (" + shipModal.rows.length + "\u4e2aSKU)"}</h2>
              <button onClick={function() { setShipModal(null); }} style={{ padding: "4px 10px", background: "#f1f5f9", border: "none", borderRadius: 4, cursor: "pointer", fontSize: 11 }}>关闭</button>
            </div>

            {/* 总计 */}
            <div style={{ padding: 10, background: "#f8fafc", borderRadius: 6, marginBottom: 10, display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 8 }}>
              <div><div style={{ fontSize: 9, color: T.tx3 }}>总件数</div><div style={{ fontSize: 14, fontWeight: 700 }}>{prep.totalQty}</div></div>
              <div><div style={{ fontSize: 9, color: T.tx3 }}>总箱数</div><div style={{ fontSize: 14, fontWeight: 700 }}>{prep.totalBoxes}</div></div>
              <div><div style={{ fontSize: 9, color: T.tx3 }}>总重量</div><div style={{ fontSize: 14, fontWeight: 700 }}>{prep.totalWgtKg.toFixed(1)}kg / {prep.wgtLb.toFixed(1)}lb</div></div>
              <div><div style={{ fontSize: 9, color: T.tx3 }}>总体积</div><div style={{ fontSize: 14, fontWeight: 700 }}>{prep.totalCBM.toFixed(3)}CBM</div></div>
            </div>
            
            {/* ⭐ 发货模板匹配状态 (预览 - 不用点[一键下载] 也能看到) */}
            {Object.keys(whTouched).length > 0 && (
              <div style={{ padding: 10, background: "#fafafa", borderRadius: 6, marginBottom: 10, border: "1px solid " + T.bd }}>
                <div style={{ fontSize: 11, fontWeight: 700, marginBottom: 6 }}>{"\ud83d\udcc4 \u53d1\u8d27\u6307\u4ee4\u6a21\u677f\u5339\u914d ("+ Object.keys(whTouched).length +"\u4e2a\u4ed3)"}</div>
                {matchedWh.length > 0 && (
                  <div style={{ marginBottom: 4, fontSize: 10 }}>
                    <span style={{ color: "#059669", fontWeight: 700 }}>{"\u2713 \u5185\u7f6e\u6a21\u677f ("+matchedWh.length+"\u4e2a):"}</span>
                    <span style={{ color: T.tx2, marginLeft: 6 }}>
                      {matchedWh.map(function(w) { return w.wh + "(" + w.qty + ")"; }).join(", ")}
                    </span>
                  </div>
                )}
                {userTplWh.length > 0 && (
                  <div style={{ marginBottom: 4, fontSize: 10 }}>
                    <span style={{ color: "#0369a1", fontWeight: 700 }}>{"\u2713 \u7528\u6237\u4e0a\u4f20\u6a21\u677f ("+userTplWh.length+"\u4e2a):"}</span>
                    <span style={{ color: T.tx2, marginLeft: 6 }}>
                      {userTplWh.map(function(w) { return w.wh + "(" + w.qty + " \u2192 " + w.tplName + ")"; }).join(", ")}
                    </span>
                  </div>
                )}
                {unmatchedWh.length > 0 && (
                  <div style={{ fontSize: 10, padding: 6, background: "#fef3c7", borderRadius: 4, color: "#92400e", marginTop: 4 }}>
                    <div style={{ fontWeight: 700, marginBottom: 2 }}>{"\u26a0 \u4ee5\u4e0b "+unmatchedWh.length+" \u4e2a\u4ed3\u672a\u914d\u6a21\u677f \u5c06\u88ab\u8df3\u8fc7:"}</div>
                    <div style={{ lineHeight: 1.5 }}>
                      {unmatchedWh.map(function(w) { return w.wh + "(" + w.qty + ")"; }).join(", ")}
                    </div>
                    <div style={{ fontSize: 9, marginTop: 4, color: "#78350f" }}>
                      {"\u2192 admin \u53ef\u5230 \u9876\u90e8 [\ud83d\udcc4\u6a21\u677f] \u4e3a\u8fd9\u4e9b\u4ed3\u4e0a\u4f20 .xlsx \u53d1\u8d27\u6307\u4ee4\u6a21\u677f"}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* 运输方式选择 */}
            <div style={{ padding: 10, background: "#f0f9ff", borderRadius: 6, marginBottom: 10, border: "1px solid #0369a130" }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: "#0369a1", marginBottom: 6 }}>{"\u8fd0\u8f93\u65b9\u5f0f\u9884\u4f30 (\u5b9e\u9645\u4ee5\u4e9a\u9a6c\u900a\u540e\u53f0\u62a5\u4ef7\u4e3a\u51c6)"}</div>
              <div style={{ display: "flex", gap: 10, marginBottom: 8 }}>
                <label style={{ flex: 1, padding: 8, borderRadius: 6, border: "2px solid " + (carrier === "UPS" ? "#0369a1" : T.bd), background: carrier === "UPS" ? "#0369a108" : "#fff", cursor: "pointer" }}>
                  <input type="radio" name="carrier" checked={carrier === "UPS"} onChange={function() { setShipModal(Object.assign({}, shipModal, { carrier: "UPS" })); }} />
                  <span style={{ fontSize: 12, fontWeight: 700, marginLeft: 6 }}>{"UPS \u7ea6$" + prep.upsCost.toFixed(0) + " (7\u5929, \u4e0d\u6253\u6258)"}</span>
                </label>
                <label style={{ flex: 1, padding: 8, borderRadius: 6, border: "2px solid " + (carrier === "LTL" ? "#059669" : T.bd), background: carrier === "LTL" ? "#05966908" : "#fff", cursor: "pointer" }}>
                  <input type="radio" name="carrier" checked={carrier === "LTL"} onChange={function() { setShipModal(Object.assign({}, shipModal, { carrier: "LTL" })); }} />
                  <span style={{ fontSize: 12, fontWeight: 700, marginLeft: 6 }}>{"LTL \u7ea6$" + prep.ltlCost.toFixed(0) + " (20\u5929, \u5fc5\u6253" + prep.palletCount + "\u6258)"}</span>
                </label>
              </div>
              <div style={{ fontSize: 10, color: prep.anyUrgent ? "#dc2626" : "#059669", fontWeight: 700 }}>
                {prep.anyUrgent ? "\u26a0 FBA<" + pipe.upsWarn + "\u5929, \u5fc5\u987b\u9009UPS" : "\u2713 \u63a8\u8350: " + prep.recommended + (prep.recommended === "LTL" ? " (\u4fbf\u5b9c$" + (prep.upsCost - prep.ltlCost).toFixed(0) + ")" : " (\u65f6\u6548\u66f4\u5feb)")}
              </div>
            </div>

            {/* 打托信息(仅LTL) */}
            {carrier === "LTL" && <div style={{ padding: 10, background: "#f0fdf4", borderRadius: 6, marginBottom: 10, border: "1px solid #05966930" }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: "#059669", marginBottom: 4 }}>{"\ud83d\ude9a LTL\u6253\u6258\u4fe1\u606f"}</div>
              <div style={{ fontSize: 10, color: T.tx2, lineHeight: 1.6 }}>
                <div>{"\u6258\u6570: " + prep.palletCount + "\u6258 (" + prep.totalBoxes + "\u7bb1 \u00f7 " + pipe.palletMaxBox + "\u7bb1/\u6258)"}</div>
                <div>{"\u5355\u6258\u91cd\u91cf: \u7ea6" + (prep.totalWgtKg / (prep.palletCount || 1)).toFixed(0) + "kg (\u5b89\u5168\u4e0a\u9650" + pipe.palletLoadKg + "kg)"}</div>
                <div>{"\u6808\u677f\u5c3a\u5bf8: 1.2m \u00d7 1.0m (\u6807\u51c6)"}</div>
              </div>
            </div>}

            {/* SKU明细 + ⭐按仓分配编辑器 */}
            <div style={{ marginBottom: 10 }}>
              <div style={{ fontSize: 11, fontWeight: 700, marginBottom: 4, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span>{"SKU\u660e\u7ec6 (\u70b9\u4ed3\u540d\u53ef\u624b\u52a8\u8c03\u6574\u53d1\u8d27\u91cf):"}</span>
                <button onClick={function() {
                  // 清除所有 whAlloc 恢复自动
                  shipModal.rows.forEach(function(rr) { setE(rr.id, "whAlloc", null); });
                }} style={{ padding: "2px 8px", borderRadius: 4, border: "1px solid #94a3b8", background: "#fff", color: "#64748b", fontSize: 9, fontWeight: 600, cursor: "pointer" }}>
                  {"\u21bb \u91cd\u7f6e\u4e3a\u81ea\u52a8\u5206\u914d"}
                </button>
              </div>
              <table style={{ width: "100%", fontSize: 9 }}>
                <thead><tr style={{ background: "#f1f5f9" }}>
                  <th style={{ padding: 4, textAlign: "left" }}>SKU</th>
                  <th style={{ padding: 4 }}>仓发量</th>
                  <th style={{ padding: 4, minWidth: 240 }}>{"\u6309\u4ed3\u5206\u914d (\u53ef\u624b\u6539)"}</th>
                  <th style={{ padding: 4 }}>分配中</th>
                  <th style={{ padding: 4 }}>箱数</th>
                </tr></thead>
                <tbody>{prep.items.map(function(it, i) {
                  var r2 = it.r;
                  var e2 = r2.e;
                  var owBatches4 = (e2.batches || []).filter(function(b2) { return b2.type === "ow_batch" && b2.qty > 0; });
                  
                  // ⭐⭐⭐ 三层兜底: 跟 splitShipments 同样的兜底
                  // 1. e2.batches 没 ow_batch → 用 r2.apiOwByName
                  if (owBatches4.length === 0 && r2.apiOwByName) {
                    Object.keys(r2.apiOwByName).forEach(function(whName) {
                      if (whName === "__transit") return;
                      var qty = r2.apiOwByName[whName] || 0;
                      if (qty > 0) {
                        owBatches4.push({ from: whName, qty: qty, age: 0, type: "ow_batch" });
                      }
                    });
                  }
                  // 2. apiOwByName 也没 → 用 owArr (5仓数组)
                  if (owBatches4.length === 0 && Array.isArray(r2.owArr) && r2.owArr.length === 5) {
                    var OW_NAMES_LOCAL2 = ["BESTPURE", "\u591a\u53d1\u8d27", "\u672a\u534a\u56fd\u9645", "\u4e5d\u65b9&\u60a6\u4fe1", "\u4e5d\u65b9\u4e2d\u8f6c"];
                    r2.owArr.forEach(function(qty, idx) {
                      if (qty > 0 && idx !== 4) {
                        owBatches4.push({ from: OW_NAMES_LOCAL2[idx], qty: qty, age: 0, type: "ow_batch" });
                      }
                    });
                  }
                  // 3. owArr 也都0 - 用 whTot 占位 (用户能看到至少有总量)
                  if (owBatches4.length === 0 && (r2.whTot || 0) > 0) {
                    owBatches4.push({ from: "\u6d77\u5916\u4ed3", qty: r2.whTot, age: 0, type: "ow_batch" });
                  }
                  
                  if (i === 0) console.log("[DEBUG shipModal] SKU=" + r2.itemCode + " e2.batches\u957f\u5ea6=" + ((e2.batches || []).length) + " ow_batch\u517c\u5151\u5e95\u540e=" + owBatches4.length, "apiOwByName=", r2.apiOwByName, "owArr=", r2.owArr, "whTot=", r2.whTot);
                  var whTotalMap = {};
                  owBatches4.forEach(function(b2) { whTotalMap[b2.from] = (whTotalMap[b2.from] || 0) + b2.qty; });
                  var whList = Object.keys(whTotalMap);
                  var alloc = e2.whAlloc || {};
                  var allocSum = whList.reduce(function(s, wn) { return s + (alloc[wn] != null ? (alloc[wn] || 0) : 0); }, 0);
                  var hasUserAlloc = Object.keys(alloc).filter(function(k) { return (alloc[k] || 0) > 0; }).length > 0;
                  // 自动模式 - 计算自动分配建议(仅显示用)
                  var autoAlloc = {};
                  if (!hasUserAlloc) {
                    var rem = (e2.shipOWActual || 0) || (e2.shipOW || 0);
                    var sortedWh = whList.sort(function(a, b) {
                      var aBatches = owBatches4.filter(function(x) { return x.from === a; });
                      var bBatches = owBatches4.filter(function(x) { return x.from === b; });
                      var aMaxAge = Math.max.apply(null, aBatches.map(function(x) { return x.age || 0; }));
                      var bMaxAge = Math.max.apply(null, bBatches.map(function(x) { return x.age || 0; }));
                      return bMaxAge - aMaxAge;
                    });
                    sortedWh.forEach(function(wn) {
                      if (rem <= 0) { autoAlloc[wn] = 0; return; }
                      var take = Math.min(rem, whTotalMap[wn]);
                      autoAlloc[wn] = take;
                      rem -= take;
                    });
                  }
                  return <tr key={i} style={{ borderTop: "1px solid #e2e8f0" }}>
                    <td style={{ padding: 4 }}>{r2.itemCode}</td>
                    <td style={{ padding: 4, textAlign: "center", fontWeight: 700 }}>{(e2.shipOWActual || 0) || (e2.shipOW || 0)}</td>
                    <td style={{ padding: 4 }}>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                        {whList.map(function(wn, wi) {
                          var displayVal = hasUserAlloc ? (alloc[wn] != null ? alloc[wn] : 0) : (autoAlloc[wn] || 0);
                          var maxVal = whTotalMap[wn];
                          return <div key={wi} style={{ display: "inline-flex", alignItems: "center", gap: 2, padding: "1px 4px", borderRadius: 3, background: hasUserAlloc ? "#fef3c7" : "#f1f5f9", border: "1px solid " + (hasUserAlloc ? "#d97706" : "#cbd5e1") }}>
                            <span style={{ fontSize: 8, color: "#475569", fontWeight: 600 }}>{wn.substring(0, 4) + ":"}</span>
                            <input type="number" value={displayVal} min={0} max={maxVal}
                              onChange={function(ev) {
                                var v = Math.max(0, Math.min(Number(ev.target.value) || 0, maxVal));
                                var newAlloc = Object.assign({}, alloc);
                                // 切换到手动 - 把现有自动建议初始化进去
                                if (!hasUserAlloc) {
                                  whList.forEach(function(wn2) { newAlloc[wn2] = autoAlloc[wn2] || 0; });
                                }
                                newAlloc[wn] = v;
                                setE(r2.id, "whAlloc", newAlloc);
                              }}
                              style={{ width: 40, padding: "1px 3px", fontSize: 9, border: "1px solid " + (hasUserAlloc ? "#d97706" : "#cbd5e1"), borderRadius: 2, textAlign: "right", fontWeight: 700 }}
                              title={"\u4ed3\u5e93: " + wn + "\n\u5e93\u5b58: " + maxVal + "\n\u8865\u8d27\u8fd9\u4e2a\u4ed3\u53d1\u591a\u5c11"}
                            />
                            <span style={{ fontSize: 7, color: "#94a3b8" }}>{"/" + maxVal}</span>
                          </div>;
                        })}
                      </div>
                    </td>
                    <td style={{ padding: 4, textAlign: "center", fontWeight: 700, color: allocSum === ((e2.shipOWActual || 0) || (e2.shipOW || 0)) ? "#059669" : (allocSum > ((e2.shipOWActual || 0) || (e2.shipOW || 0)) ? "#dc2626" : "#d97706") }} title={hasUserAlloc ? "\u624b\u52a8\u5206\u914d (\u8c03\u6574\u4e2d)" : "\u81ea\u52a8\u5206\u914d (\u6309\u5e93\u9f84\u8001\u7684\u5148\u53d1)"}>
                      {hasUserAlloc ? allocSum : ((e2.shipOWActual || 0) || (e2.shipOW || 0))}
                      {hasUserAlloc && allocSum !== ((e2.shipOWActual || 0) || (e2.shipOW || 0)) && <span style={{ fontSize: 7, marginLeft: 2 }}>{allocSum > ((e2.shipOWActual || 0) || (e2.shipOW || 0)) ? "\u2191\u8d85" : "\u2193\u4e0d\u8db3"}</span>}
                    </td>
                    <td style={{ padding: 4, textAlign: "center" }}>{it.boxes}</td>
                  </tr>;
                })}</tbody>
              </table>
              <div style={{ fontSize: 9, color: "#94a3b8", marginTop: 4, lineHeight: 1.5 }}>
                {"\u26a0 \u9ed8\u8ba4 \u5e93\u9f84\u8001\u7684\u5148\u53d1 (\u81ea\u52a8\u5206\u914d) - \u70b9\u8f93\u5165\u6846\u53ef\u624b\u52a8\u6539\u3002\u5404\u4ed3\u4e0b\u8f7d\u4f1a\u7528\u4e0b\u9762\u7684\u5206\u914d\u91cf\u3002"}
              </div>
            </div>

            {/* 下一步 */}
            <div style={{ padding: 10, background: "#fef3c7", borderRadius: 6, border: "1px solid #d9770630", marginBottom: 10 }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: "#92400e", marginBottom: 4 }}>{"\ud83d\udccb \u4e0b\u4e00\u6b65\u64cd\u4f5c:"}</div>
              <div style={{ fontSize: 10, color: "#92400e", lineHeight: 1.7 }}>
                <div>{"1. \u4e0b\u8f7d Amazon Manifest \u2192 \u4e9a\u9a6c\u900a\u540e\u53f0 Send to Amazon \u2192 Upload file"}</div>
                <div>{"2. \u540e\u53f0\u81ea\u52a8\u8bc6\u522b\u6240\u6709SKU\u548c\u7bb1\u6570 \u2192 \u9009\u62e9 " + carrier + " \u2192 \u83b7\u5f97 Shipment ID"}</div>
                <div>{"3. \u4e0b\u8f7d " + carrier + "\u6807\u7b7e + FBA\u6807\u7b7e \u2192 \u53d1\u9001\u7ed9\u6d77\u5916\u4ed3\u6253\u5370"}</div>
                <div>{"4. \u4e0b\u8f7d\u6d77\u5916\u4ed3\u6307\u4ee4 (\u60a6\u4fe1/\u672a\u534a/BP) \u2192 \u90ae\u4ef6\u53d1\u9001"}</div>
              </div>
            </div>

            {/* 操作按钮 */}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <button onClick={function() { exportManifest(shipModal.rows); }} style={{ padding: "8px 16px", borderRadius: 6, border: "1px solid #0369a1", background: "#0369a108", color: "#0369a1", fontSize: 12, fontWeight: 700, cursor: "pointer" }}>{"\u2b07 \u4e0b\u8f7d Amazon Manifest"}</button>
              <button onClick={function() { exportAllTemplates(shipModal.rows); setShipModal(null); }} style={{ padding: "8px 16px", borderRadius: 6, border: "none", background: "#dc2626", color: "#fff", fontSize: 12, fontWeight: 700, cursor: "pointer" }}>{"\u2b07 \u4e00\u952e\u4e0b\u8f7d\u5168\u90e8\u6307\u4ee4"}</button>
            </div>
          </div>
        </div>;
      })()}

      {/* ============== 发货指令预览 Modal ============== */}
      {/* 积加API 同步对话框 */}
      {/* 月度预测管理弹窗 */}
      {fcstShowDialog && <div style={{ position: "fixed", top: 0, left: 0, width: "100%", height: "100%", background: "rgba(0,0,0,0.5)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 9999 }}>
        <div style={{ background: "#fff", padding: 20, borderRadius: 8, width: 560, maxWidth: "92%", maxHeight: "85%", overflowY: "auto" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 14 }}>
            <div style={{ fontSize: 14, fontWeight: 700, color: "#2563eb" }}>{"\ud83d\udcca \u6708\u5ea6\u9884\u6d4b\u7ba1\u7406"}</div>
            <button onClick={function() { setFcstShowDialog(false); setFcstError(""); setFcstSuccess(""); }} disabled={fcstLoading} style={{ padding: "4px 10px", borderRadius: 4, border: "1px solid " + T.bd, background: "#fff", fontSize: 11, cursor: fcstLoading ? "not-allowed" : "pointer" }}>{"\u5173\u95ed"}</button>
          </div>
          
          <div style={{ padding: 10, background: "#f0f9ff", borderRadius: 4, fontSize: 11, color: "#0369a1", marginBottom: 14 }}>
            {"\ud83d\udca1 \u6df7\u5408\u6a21\u5f0f: \u4e0a\u4f20\u54ea\u4e2a\u6708\u8986\u76d6\u54ea\u4e2a\u6708, \u672a\u4e0a\u4f20\u4ecd\u7528\u7b97\u6cd5\u9884\u6d4b"}<br/>
            {"\ud83d\udcc5 \u8868\u683c\u4e2d\u8721\u9ec4\u5e95\u8272 = \u7528\u6237\u4e0a\u4f20, \u767d\u5e95 = \u7b97\u6cd5\u9884\u6d4b"}
          </div>

          {/* 流程引导: 提示用户先同步G+ */}
          {baseRows.length === 0 && (
            <div style={{ padding: 10, background: "#fef3c7", borderRadius: 4, fontSize: 11, color: "#92400e", marginBottom: 14, border: "1px solid #fcd34d" }}>
              <div style={{ fontWeight: 700, marginBottom: 4 }}>{"\u26a0 \u5efa\u8bae\u5148\u540c\u6b65 G+ ERP"}</div>
              <div>{"\u8fd8\u6ca1\u540c\u6b65\u8fc7G+\u6570\u636e, \u4e0b\u8f7d\u7684\u6a21\u677fSKU\u53ef\u80fd\u4e0d\u5b8c\u6574. \u5efa\u8bae\u5173\u95ed\u672c\u7a97\u53e3 \u2192 \u70b9 [\u540c\u6b65] \u62c9\u53d6 G+ \u6570\u636e \u2192 \u518d\u56de\u6765\u4e0b\u8f7d\u6a21\u677f"}</div>
            </div>
          )}

          {/* 当前状态 */}
          <div style={{ marginBottom: 14, padding: 10, border: "1px solid " + T.bd, borderRadius: 4 }}>
            <div style={{ fontSize: 11, color: T.tx2, marginBottom: 4 }}>{"\u5f53\u524d\u72b6\u6001"}</div>
            <div style={{ fontSize: 12 }}>
              {"\u8868\u683c\u91cc\u7684 SKU: "}<b style={{ color: baseRows.length > 0 ? "#059669" : "#dc2626" }}>{baseRows.length}</b>{" \u4e2a"}
              <span style={{ marginLeft: 14 }}>{"\u5df2\u4e0a\u4f20\u9884\u6d4b\u7684 SKU: "}<b style={{ color: "#2563eb" }}>{Object.keys(fcstUploaded).length}</b>{" \u4e2a"}</span>
            </div>
          </div>

          {/* 步骤1: 下载模板 */}
          <div style={{ marginBottom: 14, padding: 10, border: "1px solid " + T.bd, borderRadius: 4 }}>
            <div style={{ fontSize: 11, fontWeight: 700, marginBottom: 6 }}>{"\u6b65\u9aa41: \u4e0b\u8f7d\u6a21\u677f"}</div>
            <div style={{ fontSize: 10, color: T.tx3, marginBottom: 8 }}>{"\u5305\u542b\u6240\u6709SKU + \u672a\u67656\u4e2a\u6708\u7684\u7a7a\u6a21\u677f, \u4f7f\u7528Excel\u586b\u5165\u6570\u91cf\u540e\u4e0a\u4f20"}</div>
            <button onClick={async function() {
              setFcstLoading(true); setFcstError("");
              try {
                var nowD = new Date();
                var months = [];
                for (var mi = 0; mi < 6; mi++) {
                  var d = new Date(nowD.getFullYear(), nowD.getMonth() + mi + 1, 1);
                  months.push(d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0"));
                }
                var resp = await forecastsApi.template(months);
                var blob = new Blob([resp.data], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
                var url = window.URL.createObjectURL(blob);
                var a = document.createElement("a"); a.href = url; a.download = "monthly_forecast_template.xlsx"; a.click();
                window.URL.revokeObjectURL(url);
                setFcstSuccess("\u2713 \u6a21\u677f\u5df2\u4e0b\u8f7d");
              } catch (e) {
                setFcstError("\u4e0b\u8f7d\u5931\u8d25: " + (e.response && e.response.data && e.response.data.error || e.message));
              } finally { setFcstLoading(false); }
            }} disabled={fcstLoading} style={{ padding: "5px 12px", borderRadius: 4, border: "1px solid #2563eb", background: "#fff", color: "#2563eb", fontSize: 11, cursor: fcstLoading ? "not-allowed" : "pointer", fontWeight: 600 }}>{"\u2b07 \u4e0b\u8f7d\u6a21\u677f"}</button>
          </div>

          {/* 步骤2: 上传Excel */}
          <div style={{ marginBottom: 14, padding: 10, border: "1px solid " + T.bd, borderRadius: 4 }}>
            <div style={{ fontSize: 11, fontWeight: 700, marginBottom: 6 }}>{"\u6b65\u9aa42: \u4e0a\u4f20\u586b\u597d\u7684 Excel"}</div>
            <div style={{ fontSize: 10, color: T.tx3, marginBottom: 8 }}>{"\u7559\u7a7a\u7684\u5355\u5143\u683c = \u4f7f\u7528\u7b97\u6cd5\u9884\u6d4b. \u53ea\u8986\u76d6\u586b\u5199\u4e86\u7684."}</div>
            <input type="file" accept=".xlsx,.xls" onChange={async function(ev) {
              var f = ev.target.files && ev.target.files[0]; if (!f) return;
              setFcstLoading(true); setFcstError(""); setFcstSuccess("");
              try {
                var b64 = await new Promise(function(res, rej) {
                  var r = new FileReader(); r.onload = function() { res(r.result.split(",")[1]); }; r.onerror = function() { rej(new Error("\u8bfb\u6587\u4ef6\u5931\u8d25")); }; r.readAsDataURL(f);
                });
                var resp = await forecastsApi.upload(b64);
                var d = resp.data || {};
                if (d.totalErrors > 0) {
                  setFcstError("\u4e0a\u4f20\u5b8c\u6210\u4f46\u6709 " + d.totalErrors + " \u4e2a\u9519\u8bef:\n" + (d.errors || []).slice(0, 5).join("\n"));
                }
                if (d.updated > 0) {
                  setFcstSuccess("\u2713 \u5df2\u4e0a\u4f20 " + d.updated + " \u4e2a\u9884\u6d4b\u6570\u636e \u2014 \u5df2\u7acb\u5373\u751f\u6548!");
                  // 重新加载已上传列表
                  try { 
                    var lr = await forecastsApi.list(); 
                    var newForecasts = lr.data && lr.data.forecasts || {};
                    setFcstUploaded(newForecasts); 
                    // 立即合并到 edits, 让表格立即显示新预测 (不需要重新同步G+)
                    var nowD = new Date();
                    var monthList = [];
                    for (var mi = 0; mi < 6; mi++) {
                      var d2 = new Date(nowD.getFullYear(), nowD.getMonth() + mi + 1, 1);
                      monthList.push(d2.getFullYear() + "-" + String(d2.getMonth() + 1).padStart(2, "0"));
                    }
                    setEdits(function(prev) {
                      var next = Object.assign({}, prev);
                      baseRows.forEach(function(r) {
                        var skuOverrides = newForecasts[r.itemCode];
                        if (!skuOverrides) return;
                        var existing = next[r.id] || {};
                        var fcst6m = (existing.fcst6m || [0,0,0,0,0,0]).slice();
                        var fcst6mSrc = (existing.fcst6mSrc || ["algo","algo","algo","algo","algo","algo"]).slice();
                        monthList.forEach(function(ym, mi) {
                          if (skuOverrides[ym] && typeof skuOverrides[ym].qty === "number") {
                            fcst6m[mi] = skuOverrides[ym].qty;
                            fcst6mSrc[mi] = "excel";
                          }
                        });
                        next[r.id] = Object.assign({}, existing, { fcst6m: fcst6m, fcst6mSrc: fcst6mSrc });
                      });
                      return next;
                    });
                  } catch (e) { console.warn("\u91cd\u65b0\u52a0\u8f7d\u5931\u8d25:", e.message); }
                } else if (!d.totalErrors) {
                  setFcstError("\u672a\u8bfb\u53d6\u5230\u6570\u636e, \u8bf7\u68c0\u67e5\u683c\u5f0f");
                }
              } catch (e) {
                setFcstError("\u4e0a\u4f20\u5931\u8d25: " + (e.response && e.response.data && e.response.data.error || e.message));
              } finally { setFcstLoading(false); ev.target.value = ""; }
            }} disabled={fcstLoading} style={{ fontSize: 10 }} />
          </div>

          {/* 步骤3: 清空(回到算法) */}
          <div style={{ marginBottom: 14, padding: 10, border: "1px solid #fee2e2", background: "#fef2f2", borderRadius: 4 }}>
            <div style={{ fontSize: 11, fontWeight: 700, marginBottom: 6, color: "#dc2626" }}>{"\u5371\u9669\u533a: \u6e05\u7a7a\u624b\u586b\u9884\u6d4b"}</div>
            <div style={{ fontSize: 10, color: "#991b1b", marginBottom: 8 }}>{"\u5168\u90e8\u624b\u586b\u9884\u6d4b\u88ab\u5220\u9664, \u56de\u5230\u7b97\u6cd5\u9884\u6d4b. \u4e0d\u53ef\u6062\u590d."}</div>
            <button onClick={async function() {
              if (!confirm("\u786e\u8ba4\u6e05\u7a7a\u6240\u6709\u624b\u586b\u9884\u6d4b? \u4e0d\u53ef\u6062\u590d!")) return;
              setFcstLoading(true); setFcstError(""); setFcstSuccess("");
              try {
                var resp = await forecastsApi.clearAll();
                setFcstSuccess("\u2713 \u5df2\u6e05\u7a7a " + (resp.data && resp.data.deleted || 0) + " \u6761\u9884\u6d4b. \u8bf7\u91cd\u65b0\u540c\u6b65G+\u540e\u751f\u6548.");
                setFcstUploaded({});
              } catch (e) {
                setFcstError("\u6e05\u7a7a\u5931\u8d25: " + (e.response && e.response.data && e.response.data.error || e.message));
              } finally { setFcstLoading(false); }
            }} disabled={fcstLoading} style={{ padding: "5px 12px", borderRadius: 4, border: "1px solid #dc2626", background: "#fff", color: "#dc2626", fontSize: 11, cursor: fcstLoading ? "not-allowed" : "pointer" }}>{"\u6e05\u7a7a\u6240\u6709\u624b\u586b"}</button>
          </div>

          {fcstError && <div style={{ padding: 8, background: "#fef2f2", color: "#dc2626", borderRadius: 4, fontSize: 11, marginBottom: 8, whiteSpace: "pre-wrap" }}>{fcstError}</div>}
          {fcstSuccess && <div style={{ padding: 8, background: "#f0fdf4", color: "#059669", borderRadius: 4, fontSize: 11, marginBottom: 8 }}>{fcstSuccess}</div>}
          {fcstLoading && <div style={{ padding: 8, background: "#eff6ff", color: "#2563eb", borderRadius: 4, fontSize: 11, textAlign: "center" }}>{"\u5904\u7406\u4e2d..."}</div>}
        </div>
      </div>}
      
      {apiShowDialog && !apiMinimized && <div style={{ position: "fixed", top: 0, left: 0, width: "100%", height: "100%", background: "rgba(0,0,0,0.5)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 9999 }}>
        <div style={{ background: "#fff", borderRadius: 8, width: 480, padding: 20 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
            <div style={{ fontSize: 14, fontWeight: 700, color: "#7c3aed" }}>{"\ud83d\udd17 \u4ece\u79ef\u52a0ERP\u540c\u6b65\u5e93\u5b58"}</div>
            {apiLoading && (
              <button 
                onClick={function() { setApiMinimized(true); }}
                title="\u6700\u5c0f\u5316 - \u540e\u53f0\u7ee7\u7eed\u540c\u6b65\uff0c\u53ef\u540c\u65f6\u6d4f\u89c8\u6570\u636e"
                style={{ padding: "4px 10px", borderRadius: 4, border: "1px solid #7c3aed", background: "#fff", color: "#7c3aed", fontSize: 11, fontWeight: 600, cursor: "pointer" }}
              >
                {"\u2014 \u6700\u5c0f\u5316"}
              </button>
            )}
          </div>
          <div style={{ fontSize: 10, color: T.tx3, marginBottom: 12 }}>{"\u8c03\u7528 https://open.gerpgo.com \u67e5\u8be2\u4ea7\u54c1\u5e93\u5b58\u63a5\u53e3, \u4f1a\u62c9\u53d6\u8d26\u53f7\u4e0b\u6240\u6709SKU\u5e93\u5b58/\u9500\u91cf/\u5e93\u9f84\u6570\u636e"}</div>
          {/* 凭证状态 */}
          {apiHasConfig ? (
            <div style={{ marginBottom: 12, padding: "8px 10px", background: "#f0fdf4", borderRadius: 4, fontSize: 11, color: "#059669", display: "flex", alignItems: "center", gap: 8 }}>
              <span style={{ fontSize: 14 }}>{"\u2705"}</span>
              <span>{"\u7ba1\u7406\u5458\u5df2\u4fdd\u5b58 G+ \u51ed\u8bc1, accessToken \u81ea\u52a8\u7ba1\u7406, \u4e0b\u9762\u4e0d\u9700\u8981\u586b"}</span>
            </div>
          ) : (
            <div style={{ marginBottom: 12, padding: "8px 10px", background: "#fef3c7", borderRadius: 4, fontSize: 11, color: "#92400e" }}>
              {"\u26a0 \u672a\u4fdd\u5b58 G+ \u51ed\u8bc1, \u4e0b\u9762\u624b\u52a8\u586b accessToken (\u4e0d\u63a8\u8350) \u6216 \u8bf7\u7ba1\u7406\u5458\u5230 [\ud83d\udd17 G+\u8bbe\u7f6e] \u9875\u9762\u4fdd\u5b58 appId+appKey"}
            </div>
          )}
          <div style={{ marginBottom: 12 }}>
            <div style={{ fontSize: 10, fontWeight: 700, marginBottom: 4 }}>{apiHasConfig ? "accessToken (\u53ef\u9009\u8986\u76d6, \u7559\u7a7a\u5219\u7528\u540e\u7aef\u81ea\u52a8\u7ba1\u7406\u7684)" : "accessToken (\u624b\u52a8\u586b)"}</div>
            <input type="text" value={apiToken} onChange={function(ev) { setApiToken(ev.target.value); }} placeholder={apiHasConfig ? "\u7559\u7a7a\u5373\u53ef" : "\u8d34\u4e0a accessToken"} style={{ width: "100%", boxSizing: "border-box", padding: "6px 10px", borderRadius: 5, border: "1px solid " + T.bd, fontSize: 10, fontFamily: "monospace", outline: "none" }} />
          </div>
          {/* 过滤条件 - 加速同步 */}
          <div style={{ marginBottom: 12, padding: "10px 12px", background: "#f8fafc", borderRadius: 5, border: "1px solid " + T.bd }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: "#059669", marginBottom: 8 }}>{"\u26a1 \u8fc7\u6ee4\u6761\u4ef6 (\u53ef\u52a0\u901f\u540c\u6b65)"}</div>
            
            {/* 复选项: 仅成品 + 仅正常 + 过滤库存=0 */}
            <div style={{ display: "flex", flexWrap: "wrap", gap: 12, marginBottom: 8, fontSize: 10 }}>
              <label style={{ display: "flex", alignItems: "center", gap: 4, cursor: "pointer" }}>
                <input type="checkbox" checked={apiFilterProductTypeNorm} onChange={function(ev) { setApiFilterProductTypeNorm(ev.target.checked); }} />
                <span>{"\u4ec5\u6210\u54c1 (\u6392\u9664\u5305\u6750/\u7ec4\u5408)"}</span>
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: 4, cursor: "pointer" }}>
                <input type="checkbox" checked={apiFilterStateNorm} onChange={function(ev) { setApiFilterStateNorm(ev.target.checked); }} />
                <span>{"\u4ec5\u6b63\u5e38\u4ea7\u54c1 (\u6392\u9664\u505c\u7528)"}</span>
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: 4, cursor: "pointer" }}>
                <input type="checkbox" checked={apiFilterNoZero} onChange={function(ev) { setApiFilterNoZero(ev.target.checked); }} />
                <span>{"\u8fc7\u6ee4\u5e93\u5b58\u5168=0"}</span>
              </label>
            </div>
            
            {/* 仓库ID */}
            <div style={{ marginBottom: 6 }}>
              <div style={{ fontSize: 9, color: T.tx3, marginBottom: 2 }}>{"\u4ed3\u5e93ID (\u9017\u53f7\u5206\u9694, \u7559\u7a7a=\u5168\u90e8)"}</div>
              <input type="text" value={apiFilterWarehouseIds} onChange={function(ev) { setApiFilterWarehouseIds(ev.target.value); }} placeholder="\u4f8b: 1001,1002,1003" style={{ width: "100%", boxSizing: "border-box", padding: "4px 8px", borderRadius: 4, border: "1px solid " + T.bd, fontSize: 10, outline: "none" }} />
            </div>
            
            {/* 负责人ID */}
            <div style={{ marginBottom: 6 }}>
              <div style={{ fontSize: 9, color: T.tx3, marginBottom: 2 }}>{"\u8d1f\u8d23\u4ebaID (\u9017\u53f7\u5206\u9694, \u7559\u7a7a=\u5168\u90e8)"}</div>
              <input type="text" value={apiFilterOwnerIds} onChange={function(ev) { setApiFilterOwnerIds(ev.target.value); }} placeholder="\u4f8b: 100,101" style={{ width: "100%", boxSizing: "border-box", padding: "4px 8px", borderRadius: 4, border: "1px solid " + T.bd, fontSize: 10, outline: "none" }} />
            </div>
            
            {/* SKU列表 */}
            <div>
              <div style={{ fontSize: 9, color: T.tx3, marginBottom: 2 }}>{"SKU\u5217\u8868 (\u9017\u53f7/\u6362\u884c\u5206\u9694, \u6700\u591a50\u4e2a, \u7559\u7a7a=\u5168\u90e8)"}</div>
              <textarea value={apiFilterSkuList} onChange={function(ev) { setApiFilterSkuList(ev.target.value); }} placeholder="\u4f8b: SKU001,SKU002 \u6216\u4e00\u884c\u4e00\u4e2a" rows={2} style={{ width: "100%", boxSizing: "border-box", padding: "4px 8px", borderRadius: 4, border: "1px solid " + T.bd, fontSize: 10, outline: "none", fontFamily: "monospace", resize: "vertical" }} />
            </div>
            
            <div style={{ fontSize: 9, color: T.tx3, marginTop: 6, fontStyle: "italic" }}>{"\ud83d\udca1 \u63d0\u793a: \u52a0\u4e0a\u4ed3\u5e93ID\u6216SKU\u5217\u8868\u6700\u80fd\u52a0\u901f, \u53ef\u51cf\u5c11 50%-90% \u7684\u540c\u6b65\u65f6\u95f4"}</div>
          </div>
          {/* 模式切换 */}
          <div style={{ marginBottom: 12, padding: "6px 10px", background: "#f0f9ff", borderRadius: 4, fontSize: 10 }}>
            <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
              <input type="checkbox" checked={!!(typeof window !== "undefined" && window.JIAJIA_DIRECT)} onChange={function(ev) { 
                if (typeof window !== "undefined") window.JIAJIA_DIRECT = ev.target.checked; 
                setApiError(""); // 清空错误
                // 强制重渲染
                setApiToken(apiToken);
              }} />
              <span style={{ color: "#0369a1", fontWeight: 600 }}>{"\u76f4\u8c03\u6a21\u5f0f (\u6ca1\u90e8\u7f72\u540e\u7aef\u4ee3\u7406\u65f6\u52fe\u9009)"}</span>
              <span style={{ fontSize: 8, color: T.tx3 }}>{"\u52fe\u9009\u540e\u6d4f\u89c8\u5668\u76f4\u63a5\u8c03 open.gerpgo.com (\u53ef\u80fdCORS\u62e6\u622a)"}</span>
            </label>
          </div>
          {apiError && <div style={{ padding: "6px 10px", background: "#fef2f2", border: "1px solid #dc262630", borderRadius: 4, color: "#dc2626", fontSize: 10, marginBottom: 10 }}>{apiError}</div>}
          {apiLoading && <div style={{ padding: "10px", background: "#7c3aed10", borderRadius: 5, color: "#7c3aed", fontSize: 11, marginBottom: 10, textAlign: "center", fontWeight: 700 }}>{apiProgress || "\u6b63\u5728\u540c\u6b65... \u8bf7\u52ff\u5173\u95ed\u7a97\u53e3"}</div>}
          <div style={{ background: "#fef3c7", padding: "8px 10px", borderRadius: 4, fontSize: 9, color: "#92400e", marginBottom: 12 }}>
            <div style={{ fontWeight: 700, marginBottom: 2 }}>{"\u26a0 \u6ce8\u610f"}</div>
            <div>{"1. \u672c\u671f\u901a\u8fc7\u540e\u7aef\u4ee3\u7406 (/api/jiajia/inventory) \u907f\u514dCORS\u62e6\u622a"}</div>
            <div>{"2. accessToken \u53ea\u8d70\u4e00\u6b21\u8bf7\u6c42, \u4e0d\u5b58\u5728\u670d\u52a1\u5668\u4e0a"}</div>
            <div>{"3. \u4ec5\u540c\u6b65\u5e93\u5b58/\u9500\u91cf/\u5e93\u9f84, \u6708\u5ea6\u9884\u6d4b\u9700\u624b\u586b"}</div>
            <div>{"4. \u5728\u9014\u6279\u6b21\u8be6\u60c5(\u6709\u5230\u8d27\u65e5)\u9700\u8c03\u7528\u5176\u4ed6\u63a5\u53e3, \u4e0b\u4e00\u671f\u5b9e\u73b0"}</div>
            <div>{"5. \u5982\u670d\u52a1\u5668\u6ca1\u90e8\u7f72\u540e\u7aef, \u8bf7\u8bbf\u95ee window.JIAJIA_DIRECT=true \u5207\u6362\u4e3a\u76f4\u8c03"}</div>
          </div>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <button onClick={function() { setApiShowDialog(false); setApiError(""); }} disabled={apiLoading} style={{ padding: "6px 14px", borderRadius: 5, border: "1px solid " + T.bd, background: "#fff", fontSize: 11, cursor: apiLoading ? "not-allowed" : "pointer" }}>{"\u53d6\u6d88"}</button>
            <button onClick={async function() {
              // 已配置凭证 → 不需要填token; 否则必须填
              if (!apiHasConfig && !apiToken.trim()) { setApiError("\u8bf7\u8f93\u5165 accessToken \u6216 \u8bf7\u7ba1\u7406\u5458\u4fdd\u5b58 G+ \u51ed\u8bc1"); return; }
              
              // ⭐ 部门权限检查: operator/supervisor 必须有部门归属
              var meCheck = JSON.parse(localStorage.getItem("user") || "{}");
              if (meCheck.role !== "admin" && meCheck.role !== "superadmin") {
                if (!meCheck.deptIds || meCheck.deptIds.length === 0) {
                  setApiError("\u60a8\u5c1a\u672a\u88ab\u5206\u914d\u90e8\u95e8 - \u8bf7\u8054\u7cfb admin \u7ed9\u60a8\u5206\u914d\u90e8\u95e8\u540e\u518d\u540c\u6b65\u6570\u636e");
                  return;
                }
              }
              
              setApiLoading(true); setApiError(""); setApiProgress("\u51c6\u5907\u4e2d...");
              try {
                // 解析过滤条件
                var filters = {
                  productTypeNorm: apiFilterProductTypeNorm,
                  stateNorm: apiFilterStateNorm,
                  noZero: apiFilterNoZero,
                  warehouseIds: apiFilterWarehouseIds.split(/[\s,，]+/).filter(Boolean).map(Number).filter(function(n) { return !isNaN(n); }),
                  ownerIds: apiFilterOwnerIds.split(/[\s,，]+/).filter(Boolean).map(Number).filter(function(n) { return !isNaN(n); }),
                  skuList: apiFilterSkuList.split(/[\s,，\n]+/).map(function(s) { return s.trim(); }).filter(Boolean),
                };
                console.log("\u540c\u6b65\u8fc7\u6ee4\u6761\u4ef6:", filters);
                var startTime = Date.now();
                var apiData = await fetchJiajiaInventory(apiToken.trim(), filters, function(loaded, total) {
                  setApiProgress("\u62c9\u53d6\u4e2d: " + loaded + " / " + total + " \u6761");
                  console.log("\u540c\u6b65\u4e2d:", loaded, "/", total);
                });
                if (!apiData || apiData.length === 0) { setApiError("API\u8fd4\u56de\u4e3a\u7a7a, \u8bf7\u68c0\u67e5\u8fc7\u6ee4\u6761\u4ef6\u662f\u5426\u592a\u4e25"); setApiLoading(false); setApiProgress(""); return; }
                setApiProgress("\u5904\u7406\u6570\u636e\u4e2d... " + apiData.length + " \u6761");
                
                // 先拿仓库分类映射 (admin 可能上传过仓库资料Excel)
                var whClassMap = {};
                try {
                  var clsResp = await warehousesApi.classification();
                  whClassMap = (clsResp.data && clsResp.data.classification) || {};
                  console.log("\u3010\u4ed3\u5e93\u5206\u7c7b\u3011\u52a0\u8f7d:", Object.keys(whClassMap).length, "\u4e2a\u4ed3\u5e93\u6709\u5206\u7c7b");
                } catch (cle) {
                  console.warn("\u3010\u4ed3\u5e93\u5206\u7c7b\u3011\u52a0\u8f7d\u5931\u8d25 (\u4f7f\u7528\u9ed8\u8ba4\u89c4\u5219):", cle.message);
                }
                
                // 拿 G+负责人姓名 → user.id 映射 (用于过滤运营员只看自己负责的SKU)
                var ownerNameToIdMap = {};
                try {
                  var nameResp = await usersApi.jiajiaNameMap();
                  ownerNameToIdMap = (nameResp.data && nameResp.data.map) || {};
                  console.log("\u3010\u8d1f\u8d23\u4eba\u3011\u6620\u5c04:", Object.keys(ownerNameToIdMap).length, "\u4e2a");
                } catch (ne) {
                  console.warn("\u3010\u8d1f\u8d23\u4eba\u6620\u5c04\u3011\u52a0\u8f7d\u5931\u8d25:", ne.message);
                }
                
                // 拉调拨单(transfer) - 用于"国内直发FBA/海外仓⇒FBA/国内⇒海外仓"列
                // 默认拉 on_the_way + approve 状态 (在途 + 已批准)
                var allTransfers = [];
                try {
                  setApiProgress("\u62c9\u53d6\u8c03\u62e8\u5355...");
                  var trPage = 1;
                  while (true) {
                    var trResp = await jiajiaApi.transfers({
                      page: trPage, pagesize: 100,
                      statusList: ["on_the_way", "approve"],
                    });
                    var trData = trResp.data && trResp.data.data;
                    if (!trData || !trData.rows || trData.rows.length === 0) break;
                    allTransfers = allTransfers.concat(trData.rows);
                    setApiProgress("\u8c03\u62e8\u5355: " + allTransfers.length + " / " + (trData.total || "?"));
                    if (trData.rows.length < 100 || allTransfers.length >= (trData.total || 0)) break;
                    trPage++;
                    if (trPage > 100) break; // 防爆
                  }
                  console.log("\u3010\u8c03\u62e8\u5355\u3011\u62c9\u53d6:", allTransfers.length, "\u6761");
                } catch (te) {
                  console.warn("\u3010\u8c03\u62e8\u5355\u3011\u62c9\u53d6\u5931\u8d25 (\u8df3\u8fc7):", te.message);
                  allTransfers = [];
                }
                
                // 拉商品信息列表 - 含 ASIN/FNSKU/MSKU + 销量
                // /operation/sale/selling/page (店铺×SKU 维度)
                var allSellings = [];
                try {
                  setApiProgress("\u62c9\u53d6\u5546\u54c1\u4fe1\u606f (ASIN/FNSKU/\u9500\u91cf)...");
                  var slPage = 1;
                  while (true) {
                    var slResp = await jiajiaApi.selling({
                      page: slPage, pagesize: 100,
                      state: 0,  // 仅在售
                    });
                    var slData = slResp.data && slResp.data.data;
                    if (!slData || !slData.rows || slData.rows.length === 0) break;
                    allSellings = allSellings.concat(slData.rows);
                    setApiProgress("\u5546\u54c1\u4fe1\u606f: " + allSellings.length + " / " + (slData.total || "?"));
                    if (slData.rows.length < 100 || allSellings.length >= (slData.total || 0)) break;
                    slPage++;
                    if (slPage > 200) break;
                  }
                  console.log("\u3010\u5546\u54c1\u4fe1\u606f\u3011\u62c9\u53d6:", allSellings.length, "\u6761 (\u542bASIN/FNSKU/\u9500\u91cf)");
                } catch (se) {
                  console.warn("\u3010\u5546\u54c1\u4fe1\u606f\u3011\u62c9\u53d6\u5931\u8d25 (\u8df3\u8fc7):", se.message);
                  allSellings = [];
                }
                
                // ⭐ 拉FBA库存V2 - 主力销量+周转+库龄数据源
                // /purchase/store/fbaInventory/page/V2 - 限流2/秒
                // 含 unitsOrdered7Days/15Days/30Days, inventoryTurnoverDays, invAge8段, listingState, 健康度
                var allFbaInventory = [];
                try {
                  setApiProgress("\u62c9\u53d6FBA\u5e93\u5b58V2 (\u9650\u6d412\u9875/\u79d2)...");
                  var fiPage = 1;
                  while (true) {
                    var fiResp = await jiajiaApi.fbaInventory({
                      page: fiPage, pagesize: 100,
                    });
                    var fiData = fiResp.data && fiResp.data.data;
                    if (!fiData || !fiData.rows || fiData.rows.length === 0) break;
                    allFbaInventory = allFbaInventory.concat(fiData.rows);
                    setApiProgress("FBA\u5e93\u5b58V2: " + allFbaInventory.length + " / " + (fiData.total || "?"));
                    if (fiData.rows.length < 100 || allFbaInventory.length >= (fiData.total || 0)) break;
                    fiPage++;
                    if (fiPage > 500) break;
                    // 限流: 间隔 600ms (留余量)
                    await new Promise(function(resolve) { setTimeout(resolve, 600); });
                  }
                  console.log("\u3010FBA\u5e93\u5b58V2\u3011\u62c9\u53d6:", allFbaInventory.length, "\u6761");
                } catch (fie) {
                  console.warn("\u3010FBA\u5e93\u5b58V2\u3011\u62c9\u53d6\u5931\u8d25 (\u8df3\u8fc7):", fie.message);
                  allFbaInventory = [];
                }
                
                // 拉发货单 - 含真实预计到货日(expectArrivalDate) - 替代估算
                // /fulfillment/ship/delivery/page - 限流2/秒
                // 默认拉 shipped(已出运) + receiving(入库中) + in_delivery(提货中) 状态
                var allShipments = [];
                try {
                  setApiProgress("\u62c9\u53d6\u53d1\u8d27\u5355 (\u771f\u5b9e\u5230\u8d27\u65e5)...");
                  var spPage = 1;
                  while (true) {
                    var spResp = await jiajiaApi.shipment({
                      page: spPage, pagesize: 100,
                      statusList: ["shipped", "receiving", "in_delivery"],
                    });
                    var spData = spResp.data && spResp.data.data;
                    if (!spData || !spData.rows || spData.rows.length === 0) break;
                    allShipments = allShipments.concat(spData.rows);
                    setApiProgress("\u53d1\u8d27\u5355: " + allShipments.length + " / " + (spData.total || "?"));
                    if (spData.rows.length < 100 || allShipments.length >= (spData.total || 0)) break;
                    spPage++;
                    if (spPage > 100) break;
                    // 限流: 间隔 600ms
                    await new Promise(function(resolve) { setTimeout(resolve, 600); });
                  }
                  console.log("\u3010\u53d1\u8d27\u5355\u3011\u62c9\u53d6:", allShipments.length, "\u6761");
                } catch (spe) {
                  console.warn("\u3010\u53d1\u8d27\u5355\u3011\u62c9\u53d6\u5931\u8d25 (\u8df3\u8fc7):", spe.message);
                  allShipments = [];
                }
                
                // salesAnalysis 已不需要 - fbaInventory V2 已经覆盖了它的全部功能
                var allSalesAnalysis = [];
                
                var newRows = jiajiaToRows(apiData, snapDate, whClassMap, ownerNameToIdMap, allTransfers, allSellings, allSalesAnalysis, allFbaInventory, allShipments);
                // [DEBUG] 打印第1个SKU的关键字段, 排查FBA/海外仓/月度数据问题
                if (newRows.length > 0) {
                  var dbg = newRows[0];
                  console.log("\u3010DEBUG\u3011\u540c\u6b65\u540e\u7b2c1\u4e2aSKU\u539f\u59cb\u6570\u636e:", apiData[0]);
                  console.log("\u3010DEBUG\u3011\u540c\u6b65\u540e\u7b2c1\u4e2aSKU\u8f6c\u6362\u540e:", {
                    itemCode: dbg.itemCode, brand: dbg.brand,
                    fbaA: dbg.fbaA, fbaT: dbg.fbaT, fbaI: dbg.fbaI,
                    whTot: dbg.whTot, owArr: dbg.owArr,
                    facRem: dbg.facRem, inPTot: dbg.inPTot,
                    forecasts: dbg.forecasts, mFcst: dbg.mFcst,
                    a7: dbg.a7, marketplace: dbg.marketplace,
                    apiStore: dbg.apiStore, apiStation: dbg.apiStation,
                    apiOwByName: dbg.apiOwByName,  // ⭐ 加诊断 - 看G+同步是否生成了仓名分布
                    apiWarehouses: dbg.apiWarehouses && dbg.apiWarehouses.map(function(w) { return { name: w.name, type: w.type, isFba: w.isFba, available: w.available }; })
                  });
                  // ⭐⭐ 找一个 海外仓有库存的 SKU 作样本
                  var sampleWithOw = newRows.find(function(r) { 
                    return r.apiOwByName && Object.keys(r.apiOwByName).filter(function(k) { return k !== "__transit"; }).length > 0;
                  });
                  if (sampleWithOw) {
                    console.log("\u3010DEBUG\u3011\u6709\u6d77\u5916\u4ed3\u5e93\u5b58\u7684\u6837\u672cSKU:", {
                      itemCode: sampleWithOw.itemCode,
                      apiOwByName: sampleWithOw.apiOwByName,
                      owArr: sampleWithOw.owArr,
                      whTot: sampleWithOw.whTot
                    });
                  } else {
                    console.warn("\u3010DEBUG\u3011\u26a0 \u6240\u6709 SKU \u90fd\u6ca1 apiOwByName \u6570\u636e (\u5168\u90e8\u4e3a\u7a7a)");
                    // 看 apiData 第一个SKU 的 detail 字段 - G+ 仓库分布在这里
                    if (apiData[0] && apiData[0].detail) {
                      console.log("\u3010DEBUG\u3011apiData[0].detail (\u6240\u6709\u4ed3\u5e93\u8bb0\u5f55):", apiData[0].detail.map(function(d) { 
                        return { name: d.warehouseName, type: d.warehouseType, country: d.warehouseCountry, available: d.availableQuantity, inbound: d.inboundQuantity }; 
                      }));
                    }
                  }
                }
                setBaseRows(newRows);
                
                // 异步: 把SKU列表写入 skus 表 - 修 #4 加状态显示
                // 仅 supervisor+ 调sync-to-db (修 #7), operator 跳过这步
                var meRole = (JSON.parse(localStorage.getItem("user") || "{}").role) || "";
                if (meRole === "supervisor" || meRole === "admin" || meRole === "superadmin") {
                  setDbSyncStatus("syncing");
                  setDbSyncMsg("\u5199\u5165\u6570\u636e\u5e93\u4e2d... " + newRows.length + " \u4e2aSKU");
                  (async function() {
                    try {
                      var skuList = newRows.map(function(r) {
                        return {
                          skuCode: r.itemCode,
                          asin: r.asin || null,
                          fnsku: r.fnsku || null,
                          model: r.model || null,
                          brand: r.apiBrandName || r.brand || null,
                          category: r.apiCategoryName || null,
                          boxQty: r.boxQty || 1,
                          marketplace: r.marketplace || "US",
                          ownerName: r.owner || null
                        };
                      });
                      var dbResp = await jiajiaApi.syncToDb(skuList);
                      var dbData = dbResp.data || {};
                      console.log("\u3010DB\u540c\u6b65\u3011\u5199\u5165 skus \u8868:", dbData);
                      
                      // 同时存 snapshot 让其他人登录直接读 (不用每个人都同步)
                      // 优化: 只存关键字段, 避免JSON过大
                      try {
                        // 提取前端必需字段 - 减小JSON 50% 以上
                        var slimRows = newRows.map(function(r) {
                          return {
                            id: r.id, itemCode: r.itemCode, owner: r.owner, ownerId: r.ownerId,
                            factory: r.factory, prodClass: r.prodClass, brand: r.brand,
                            asin: r.asin, fnsku: r.fnsku, msku: r.msku, model: r.model,
                            cost: r.cost, boxQty: r.boxQty, marketplace: r.marketplace,
                            // 库存数字
                            mFcst: r.mFcst, fbaA: r.fbaA, fbaT: r.fbaT, fbaI: r.fbaI,
                            owArr: r.owArr, whTot: r.whTot, facRem: r.facRem, inPTot: r.inPTot,
                            // 销量
                            sum7ps: r.sum7ps, sum30ps: r.sum30ps, sum60ps: r.sum60ps, sum90ps: r.sum90ps,
                            // 库龄
                            ageBuckets: r.ageBuckets,
                            // 月度入库
                            monthlyInbound: r.monthlyInbound,
                            // 仓库详情(用于"海外仓多仓"列)
                            apiWarehouses: r.apiWarehouses,
                            apiBatches: r.apiBatches, // ow2fba/dom2ow/dom2fba batches
                            apiCountry: r.apiCountry, apiStores: r.apiStores, apiStations: r.apiStations,
                            apiBrandName: r.apiBrandName, apiCategoryName: r.apiCategoryName,
                            apiAfn: r.apiAfn, afn: r.afn,
                            // ⭐ 关键: apiOwByName - 用于 [按仓分配] 列 + 批量发货拆分
                            apiOwByName: r.apiOwByName,
                            apiCountries: r.apiCountries,
                            // FBA库存细节
                            fbaInvBreakdown: r.fbaInvBreakdown,
                            // 工厂库存
                            facStock: r.facStock, inProd: r.inProd,
                            // 在途批次 (从 apiBatches 拆出 但前端方便用)
                            ow2fbaBatchesRaw: r.ow2fbaBatchesRaw, dom2owBatchesRaw: r.dom2owBatchesRaw,
                            dom2fbaBatchesRaw: r.dom2fbaBatchesRaw, factoryBatchesRaw: r.factoryBatchesRaw,
                            owBatchesRaw: r.owBatchesRaw,
                            // 历史数据 (用于预测)
                            forecasts: r.forecasts, actuals: r.actuals,
                            // 包装信息
                            pack: r.pack,
                            // 调拨在途
                            transferBatches: r.transferBatches,
                          };
                        });
                        await snapshotsApi.save(slimRows, "jiajia_api");
                        
                        // ⭐ 清除所有 snapshot 缓存 (新快照生效)
                        try {
                          for (var ki = sessionStorage.length - 1; ki >= 0; ki--) {
                            var kk = sessionStorage.key(ki);
                            if (kk && kk.indexOf("snapshot_cache_") === 0) {
                              sessionStorage.removeItem(kk);
                            }
                          }
                        } catch(e) {}
                        // ⭐⭐ 诊断: 看 实际存的 slim rows 含 apiOwByName 吗
                        if (slimRows.length > 0) {
                          var diagSlim = slimRows[0];
                          console.log("[\u8bca\u65ad\u5b58\u5165] slim rows[0] \u5b57\u6bb5:", Object.keys(diagSlim).sort());
                          console.log("[\u8bca\u65ad\u5b58\u5165] apiOwByName:", diagSlim.apiOwByName);
                          var withOwBn = slimRows.filter(function(s) { return s.apiOwByName && Object.keys(s.apiOwByName).length > 0; }).length;
                          console.log("[\u8bca\u65ad\u5b58\u5165] " + withOwBn + " / " + slimRows.length + " SKUs \u542b apiOwByName");
                          // 总数据大小
                          var totalSize = JSON.stringify(slimRows).length;
                          console.log("[\u8bca\u65ad\u5b58\u5165] total JSON size: " + (totalSize / 1024 / 1024).toFixed(2) + " MB");
                        }
                        console.log("\u3010\u5feb\u7167\u3011\u5df2\u4fdd\u5b58 - \u5176\u4ed6\u4eba\u767b\u5f55\u53ef\u76f4\u63a5\u8bfb (\u7cbe\u7b80\u5b57\u6bb5)");
                        // 重新拿latest用于UI显示
                        var newLatest = await snapshotsApi.latest();
                        setLatestSnapshot(newLatest.data && newLatest.data.snapshot);
                      } catch (snapErr) {
                        console.warn("\u3010\u5feb\u7167\u3011\u4fdd\u5b58\u5931\u8d25:", snapErr.message);
                      }
                      
                      setDbSyncStatus("done");
                      setDbSyncMsg("\u2713 \u540c\u6b65\u5b8c\u6210: " + dbData.upserted + " \u4e2aSKU \u00b7 \u81ea\u52a8\u7ed1\u5b9a " + (dbData.ownerBoundCount || 0) + " \u4e2a \u00b7 \u5176\u4ed6\u4eba\u767b\u5f55\u4e0d\u9700\u91cd\u65b0\u540c\u6b65");
                      setTimeout(function() { setDbSyncStatus(""); setDbSyncMsg(""); }, 10000);
                      
                      // 未绑定提示
                      if (dbData.ownerNotFoundCount > 0) {
                        var notFound = (dbData.ownerNotFound || []).slice(0, 5).join(", ");
                        var msg = "\u26a0 \u4ee5\u4e0bG+\u8d1f\u8d23\u4eba \u672a\u627e\u5230\u7cfb\u7edf\u8d26\u53f7\u5bf9\u5e94: " + notFound 
                                + (dbData.ownerNotFoundCount > 5 ? " \u7b49 " + dbData.ownerNotFoundCount + " \u4e2a" : "")
                                + "\n\u8bf7admin\u5230 [\u7528\u6237\u7ba1\u7406] \u8bbe\u7f6e\u8fd9\u4e9b\u8d26\u53f7\u7684 \"G+\u8d1f\u8d23\u4eba\u59d3\u540d\"";
                        console.warn(msg);
                        if (meRole === "admin" || meRole === "superadmin") {
                          setTimeout(function() { alert(msg); }, 1500);
                        }
                      }
                    } catch (e) {
                      console.warn("\u3010DB\u540c\u6b65\u3011\u5931\u8d25:", e.message);
                      setDbSyncStatus("error");
                      setDbSyncMsg("\u2717 \u6570\u636e\u5e93\u540c\u6b65\u5931\u8d25: " + e.message);
                      setTimeout(function() { setDbSyncStatus(""); setDbSyncMsg(""); }, 10000);
                    }
                  })();
                } else {
                  console.log("\u3010DB\u540c\u6b65\u3011\u8df3\u8fc7 - \u5f53\u524d\u89d2\u8272\u4e0d\u662fsupervisor+");
                }
                // 同步完成后初始化 edits, 让月度预测从 forecasts 字段读取(否则全是0)
                // 同时加载用户上传的预测, 覆盖算法计算的对应月份
                var userForecasts = {};
                try {
                  var fcstResp = await forecastsApi.list();
                  userForecasts = (fcstResp.data && fcstResp.data.forecasts) || {};
                  console.log("\u52a0\u8f7d\u7528\u6237\u4e0a\u4f20\u9884\u6d4b:", Object.keys(userForecasts).length, "\u4e2aSKU");
                } catch (fe) { console.warn("\u52a0\u8f7d\u7528\u6237\u9884\u6d4b\u5931\u8d25:", fe.message); }
                setFcstUploaded(userForecasts);
                
                // 当前6个月的 yearMonth 列表 (今天起第1-6个完整月)
                var nowDate = new Date();
                var monthList = [];
                for (var mi = 0; mi < 6; mi++) {
                  var d = new Date(nowDate.getFullYear(), nowDate.getMonth() + mi + 1, 1);
                  var ym = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
                  monthList.push(ym);
                }
                
                var initEdits = {};
                // ⭐ 调试: 检查第1个SKU的apiOwByName
                if (newRows.length > 0) {
                  var dbgR = newRows[0];
                  console.log("[DEBUG initEdits] 第1个SKU:", dbgR.itemCode, "apiOwByName:", dbgR.apiOwByName, "transferBatches长度:", (dbgR.transferBatches || []).length);
                }
                newRows.forEach(function(r) {
                  var info = initFcst6(r);
                  // 算法预测 fcst6m, 用户上传覆盖对应月份
                  var algoFcst = info.fcst6m.slice();
                  var skuOverrides = userForecasts[r.itemCode] || {};
                  var fcstSrc = ["algo", "algo", "algo", "algo", "algo", "algo"]; // 来源标记
                  monthList.forEach(function(ym, mi) {
                    if (skuOverrides[ym] && typeof skuOverrides[ym].qty === "number") {
                      algoFcst[mi] = skuOverrides[ym].qty;
                      fcstSrc[mi] = "excel";
                    }
                  });
                  initEdits[r.id] = {
                    fcst6m: algoFcst,
                    fcst6mSrc: fcstSrc, // 来源标记数组
                    last6: info.last6,
                    avgTrend: info.avgTrend,
                    shipOW: 0, shipOWActual: 0, shipFac: 0, shipFacAGL: 0, note: "", confirmed: false,
                    targetDays: globalTarget, boost: 0, orderNo: "",
                    // 从调拨单(G+ /transfer/page)拿 batches
                    // 含 dom2fba/ow2fba/dom2ow 三种类型
                    batches: (r.transferBatches || []).map(function(tb) {
                      // ⭐ 优先用 G+发货单接口 的真实预计到货日 (realExpectArrival)
                      // 如没有 → 用我们估算: 出库日+空运7天/海运30天/默认14天
                      var shipDate = tb.realActualShip || tb.deliveryDate || "";
                      var arriveDate = "";
                      var arriveSource = "";  // 标记来源 ("real" / "est")
                      
                      if (tb.realExpectArrival) {
                        // ⭐ G+ 真实到货日
                        arriveDate = tb.realExpectArrival;
                        arriveSource = "real";
                      } else if (shipDate) {
                        // 估算
                        try {
                          var sd = new Date(shipDate);
                          var addDays = (tb.transportName || "").indexOf("\u7a7a\u8fd0") >= 0 ? 7 : (tb.transportName || "").indexOf("\u6d77\u8fd0") >= 0 ? 30 : 14;
                          var ad = new Date(sd.getTime() + addDays * 86400000);
                          arriveDate = ad.toISOString().substring(0, 10);
                          arriveSource = "est";
                        } catch (e) {}
                      }
                      
                      return {
                        type: tb.type,         // dom2fba | ow2fba | dom2ow
                        qty: tb.qty,
                        from: tb.from,
                        to: tb.to,
                        method: tb.transportName || "",
                        shipDate: shipDate,
                        arriveDate: arriveDate,
                        arriveSource: arriveSource,  // "real"=G+ / "est"=估算
                        // ⭐ 合同号 (G+调拨单详情 item->memo) - 发货指令必填字段
                        // 兜底: 如没memo - 用调拨单号 (旧行为)
                        contractNo: tb.contractNo || tb.code || "",
                        transferCode: tb.code, // 调拨单号 单独存(便于追溯)
                        // 状态: 优先用发货单状态(更新), 否则调拨单状态
                        status: tb.shipmentStatusName || tb.statusName,
                      };
                    }).concat(
                      // ⭐ 补 ow_batch (按仓分配/拆分发货 用)
                      // 来源: G+ apiOwByName (海外仓库存按仓拆分)
                      r.apiOwByName ? Object.keys(r.apiOwByName)
                        .filter(function(whName) { return whName !== "__transit"; })
                        .map(function(whName, idx) {
                          var qty = r.apiOwByName[whName] || 0;
                          if (qty <= 0) return null;
                          return {
                            id: "owbapi_" + idx,
                            type: "ow_batch",
                            qty: qty,
                            arriveDate: snapDate,
                            contractNo: "",
                            from: whName,
                            status: "G+\u5e93\u5b58",
                            age: 0,
                            source: "gerp_api"
                          };
                        }).filter(Boolean) : []
                    )
                  };
                });
                // ⭐ 调试: 检查第1个initEdits的batches
                var firstId = Object.keys(initEdits)[0];
                if (firstId && initEdits[firstId].batches) {
                  var owBatches = initEdits[firstId].batches.filter(function(b) { return b.type === "ow_batch"; });
                  console.log("[DEBUG initEdits] 第1个SKU id=" + firstId + " 全部batches=" + initEdits[firstId].batches.length + " 其中ow_batch=" + owBatches.length, owBatches.slice(0, 3));
                }
                setEdits(initEdits);
                var elapsed = Math.round((Date.now() - startTime) / 1000);
                console.log("\u540c\u6b65\u5b8c\u6210, \u8017\u65f6 " + elapsed + "s, \u5171 " + newRows.length + " \u4e2aSKU");
                setApiShowDialog(false);
                setApiMinimized(false);  // 完成时 重置最小化状态
                setApiLoading(false);
                setApiProgress("");
              } catch (e) {
                setApiError("\u540c\u6b65\u5931\u8d25: " + e.message);
                setApiMinimized(false);  // 失败时 自动展开 让用户看到错误
                setApiLoading(false);
                setApiProgress("");
              }
            }} disabled={apiLoading || (!apiHasConfig && !apiToken.trim())} style={{ padding: "6px 18px", borderRadius: 5, border: "1px solid #7c3aed", background: apiLoading || (!apiHasConfig && !apiToken.trim()) ? "#7c3aed60" : "#7c3aed", color: "#fff", fontSize: 11, fontWeight: 700, cursor: apiLoading || (!apiHasConfig && !apiToken.trim()) ? "not-allowed" : "pointer" }}>{apiLoading ? "\u540c\u6b65\u4e2d..." : "\u5f00\u59cb\u540c\u6b65"}</button>
          </div>
        </div>
      </div>}
      
      {/* ⭐ 浮动迷你进度条 (最小化后显示) - 用户可同时浏览数据 */}
      {apiShowDialog && apiMinimized && apiLoading && (
        <div 
          style={{ 
            position: "fixed", 
            bottom: 16, 
            right: 16, 
            background: "#fff", 
            border: "2px solid #7c3aed", 
            borderRadius: 8, 
            padding: "10px 14px", 
            boxShadow: "0 4px 12px rgba(124, 58, 237, 0.25)", 
            zIndex: 9998,
            minWidth: 280,
            maxWidth: 360,
            cursor: "pointer"
          }}
          onClick={function() { setApiMinimized(false); }}
          title="\u70b9\u51fb\u5c55\u5f00 \u67e5\u770b\u8be6\u7ec6\u540c\u6b65\u8fdb\u5ea6"
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            {/* 旋转加载图标 */}
            <div style={{ 
              width: 18, height: 18, 
              border: "3px solid #7c3aed20", 
              borderTopColor: "#7c3aed", 
              borderRadius: "50%", 
              animation: "spin 1s linear infinite", 
              flexShrink: 0 
            }} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: "#7c3aed", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                {"\ud83d\udd17 G+\u540c\u6b65\u4e2d (\u540e\u53f0\u8fd0\u884c)"}
              </div>
              <div style={{ fontSize: 10, color: T.tx2, marginTop: 2, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }} title={apiProgress}>
                {apiProgress || "\u6b63\u5728\u540c\u6b65..."}
              </div>
            </div>
            <span style={{ fontSize: 9, color: "#7c3aed", fontWeight: 600, padding: "2px 6px", background: "#7c3aed10", borderRadius: 3, flexShrink: 0 }}>
              {"\u70b9\u51fb\u5c55\u5f00"}
            </span>
          </div>
          <style>{"@keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }"}</style>
        </div>
      )}
      {previewModal && (function() {
        var r = previewModal.row;
        var split = splitShipments(r);
        var shipments = split.shipments;
        var totalQty = shipments.reduce(function(s, sh) { return s + sh.qty; }, 0);
        var totalBoxes = shipments.reduce(function(s, sh) { return s + sh.boxes; }, 0);
        var totalKg = shipments.reduce(function(s, sh) { return s + sh.wgtKg; }, 0);
        var totalCbm = shipments.reduce(function(s, sh) { return s + sh.cbm; }, 0);
        var e = r.e;
        var fbaDays = r.tl ? r.tl.fbaDays : 0;
        var urgInfo = URG[r.urgency] || {};
        return <div onClick={function() { setPreviewModal(null); }} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 1001, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
          <div onClick={function(ev) { ev.stopPropagation(); }} style={{ background: "#fff", borderRadius: 8, maxWidth: 900, width: "100%", maxHeight: "90vh", overflowY: "auto", padding: 0, boxShadow: "0 20px 50px rgba(0,0,0,0.3)" }}>
            {/* 标题栏 */}
            <div style={{ padding: "14px 20px", borderBottom: "1px solid #e5e7eb", background: "#1e3a8a", color: "#fff", borderRadius: "8px 8px 0 0", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <div>
                <div style={{ fontSize: 16, fontWeight: 700 }}>{"\ud83d\udc41 \u53d1\u8d27\u6307\u4ee4\u9884\u89c8"}</div>
                <div style={{ fontSize: 11, color: "#cbd5e1", marginTop: 2 }}>{r.itemCode + " | " + (r.asin || "") + " | " + (r.fnsku || "")}</div>
              </div>
              <button onClick={function() { setPreviewModal(null); }} style={{ padding: "5px 12px", background: "#fff", border: "none", borderRadius: 4, cursor: "pointer", fontSize: 12, fontWeight: 700, color: "#1e3a8a" }}>{"\u2715 \u5173\u95ed"}</button>
            </div>

            {/* SKU 上下文信息 */}
            <div style={{ padding: "12px 20px", background: "#f8fafc", borderBottom: "1px solid #e5e7eb", display: "flex", gap: 12, flexWrap: "wrap", fontSize: 11 }}>
              <div><span style={{ color: T.tx3 }}>状态:</span> <span style={{ color: urgInfo.c, fontWeight: 700 }}>{urgInfo.i + " " + urgInfo.l}</span></div>
              <div><span style={{ color: T.tx3 }}>FBA可售天数:</span> <span style={{ fontWeight: 700, color: fbaDays < 21 ? "#dc2626" : "#059669" }}>{fbaDays + "\u5929"}</span></div>
              {r.tl && r.tl.fbaOutDate && <div><span style={{ color: T.tx3 }}>FBA耗尽日:</span> <span style={{ fontWeight: 700 }}>{r.tl.fbaOutDate}</span></div>}
              <div><span style={{ color: T.tx3 }}>负责人:</span> <span>{r.owner || "-"}</span></div>
              <div><span style={{ color: T.tx3 }}>装箱量:</span> <span>{(r.boxQty || 0) + "\u4ef6/\u7bb1"}</span></div>
              <div><span style={{ color: T.tx3 }}>单箱重:</span> <span>{(r.weight || 0) + "kg"}</span></div>
              {r.surgeAlert && <div style={{ color: "#dc2626", fontWeight: 700 }}>{"\ud83d\udd25 \u66b4\u6da8+" + (r.tl ? r.tl.surgePct : 0) + "%"}</div>}
              {r.longAgeWarn && <div style={{ color: "#d97706", fontWeight: 700 }}>{"\ud83d\udea7 \u957f\u9f84>200\u5929 " + r.longAgeQty + "\u4ef6"}</div>}
            </div>

            {/* 总览统计 */}
            <div style={{ padding: "16px 20px", display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 12, borderBottom: "1px solid #e5e7eb" }}>
              <div style={{ background: "#dbeafe", padding: "10px 14px", borderRadius: 6, border: "1px solid #93c5fd" }}>
                <div style={{ fontSize: 10, color: "#1e40af", fontWeight: 700 }}>货件总数</div>
                <div style={{ fontSize: 24, fontWeight: 800, color: "#1e3a8a" }}>{shipments.length}</div>
              </div>
              <div style={{ background: "#d1fae5", padding: "10px 14px", borderRadius: 6, border: "1px solid #6ee7b7" }}>
                <div style={{ fontSize: 10, color: "#065f46", fontWeight: 700 }}>总件数</div>
                <div style={{ fontSize: 24, fontWeight: 800, color: "#065f46" }}>{totalQty}</div>
              </div>
              <div style={{ background: "#fef3c7", padding: "10px 14px", borderRadius: 6, border: "1px solid #fcd34d" }}>
                <div style={{ fontSize: 10, color: "#92400e", fontWeight: 700 }}>总箱数</div>
                <div style={{ fontSize: 24, fontWeight: 800, color: "#92400e" }}>{totalBoxes}</div>
              </div>
              <div style={{ background: "#fce7f3", padding: "10px 14px", borderRadius: 6, border: "1px solid #f9a8d4" }}>
                <div style={{ fontSize: 10, color: "#9d174d", fontWeight: 700 }}>总重/总体积</div>
                <div style={{ fontSize: 14, fontWeight: 800, color: "#9d174d" }}>{Math.round(totalKg) + "kg / " + (Math.round(totalCbm * 100) / 100) + "m\u00b3"}</div>
              </div>
            </div>

            {/* 尾量合并提示 */}
            {split.mergeInfo && split.mergeInfo.length > 0 && <div style={{ margin: "0 20px 12px", padding: "10px 14px", background: "#fef3c7", borderRadius: 6, border: "1.5px solid #f59e0b" }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: "#92400e", marginBottom: 6 }}>{"\ud83d\udce6 \u5c3e\u91cf\u5408\u5e76\u89e6\u53d1 (\u907f\u514d\u4ed3\u91cc\u7559\u96f6\u788e\u5e93\u5b58)"}</div>
              {split.mergeInfo.map(function(mi, mii) {
                return <div key={mii} style={{ fontSize: 10, color: "#78350f", marginBottom: 3, display: "flex", alignItems: "center", gap: 6 }}>
                  <span style={{ fontWeight: 700, color: "#92400e", minWidth: 60 }}>{mi.warehouse + ":"}</span>
                  <span>{"\u539f\u672c\u53d1 " + mi.origQty + " \u4ef6"}</span>
                  <span style={{ color: "#92400e", fontWeight: 700 }}>{"\u2192"}</span>
                  <span style={{ fontWeight: 700, color: "#dc2626" }}>{"\u5408\u5e76\u540e\u53d1 " + mi.mergedQty + " \u4ef6"}</span>
                  <span style={{ color: "#78350f99" }}>{"(+" + mi.addedQty + "\u4ef6 / " + mi.addedBoxes + "\u7bb1)"}</span>
                </div>;
              })}
              <div style={{ fontSize: 9, color: "#92400e99", marginTop: 4, fontStyle: "italic" }}>{"\u89c4\u5219: \u5982\u67d0\u4ed3\u53d1\u8d27\u540e\u5269\u4f59 \u2264 " + (pipe.tailBoxMerge || 5) + " \u7bb1, \u5219\u5168\u90e8\u5e26\u8d70\u907f\u514d\u96f6\u788e"}</div>
            </div>}

            {/* 货件详情卡片 */}
            <div style={{ padding: "16px 20px" }}>
              {shipments.length === 0 ? (
                <div style={{ padding: 30, textAlign: "center", color: T.tx3, fontSize: 13 }}>{"\u5c1a\u672a\u586b\u5199\u53d1\u8d27\u6570\u91cf\uff08\u00b7 \u201c\u2702\u4ed3\u53d1\u201d\u5904\uff09\uff0c\u8bf7\u5148\u586b\u5165\u540e\u518d\u9884\u89c8"}</div>
              ) : shipments.map(function(sh, si) {
                var carrier = e["carrier_" + si] || "LTL";
                var carrierColor = carrier === "UPS" ? "#dc2626" : carrier === "BOTH" ? "#7c3aed" : "#0369a1";
                var carrierLabel = carrier === "UPS" ? "UPS\u81ea\u63d0" : carrier === "BOTH" ? "BOTH(\u53cc\u6807\u7b7e)" : "LTL\u5361\u8f66\u81ea\u63d0";
                var shipId = e["shipId_" + sh.warehouse] || "";
                var fbaCode = e["fbaCode_" + sh.warehouse] || "";
                var boxRange = e["boxRange_" + sh.warehouse] || "";
                return <div key={si} style={{ marginBottom: 12, padding: "12px 14px", border: "1px solid #e5e7eb", borderRadius: 6, background: "#fff", borderLeft: "4px solid " + carrierColor }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                    <div style={{ fontSize: 13, fontWeight: 700 }}>
                      <span style={{ color: "#1e3a8a" }}>{"\u8d27\u4ef6 #" + (si + 1)}</span>
                      <span style={{ marginLeft: 8, color: T.tx3, fontWeight: 500, fontSize: 11 }}>{sh.warehouse}{sh.whBatchNo > 1 ? "(\u62c6\u62791#" + sh.whBatchNo + ")" : ""}</span>
                      {sh.tailMerged && <span style={{ marginLeft: 6, padding: "1px 6px", borderRadius: 3, background: "#f59e0b", color: "#fff", fontSize: 9, fontWeight: 700 }}>{"\u5c3e\u91cf\u5408\u5e76"}</span>}
                    </div>
                    <div style={{ padding: "3px 10px", borderRadius: 4, background: carrierColor + "20", color: carrierColor, fontSize: 11, fontWeight: 700 }}>{carrierLabel}</div>
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 8, fontSize: 11 }}>
                    <div><span style={{ color: T.tx3 }}>件数:</span> <span style={{ fontWeight: 700 }}>{sh.qty}</span>{sh.tailMerged && sh.origQty !== null && sh.origQty !== sh.qty && <span style={{ marginLeft: 4, fontSize: 9, color: "#92400e" }}>{"(\u539f " + sh.origQty + " +" + sh.addedQty + ")"}</span>}</div>
                    <div><span style={{ color: T.tx3 }}>箱数:</span> <span style={{ fontWeight: 700 }}>{sh.boxes}</span></div>
                    <div><span style={{ color: T.tx3 }}>重量:</span> <span style={{ fontWeight: 700 }}>{sh.wgtKg + "kg"}</span></div>
                    <div><span style={{ color: T.tx3 }}>体积:</span> <span style={{ fontWeight: 700 }}>{sh.cbm + "m\u00b3"}</span></div>
                    <div><span style={{ color: T.tx3 }}>装箱量:</span> <span>{sh.boxQty + "\u4ef6"}</span></div>
                    <div style={{ gridColumn: "span 3" }}><span style={{ color: T.tx3 }}>箱尺寸(in):</span> <span>{sh.boxL_in + " \u00d7 " + sh.boxW_in + " \u00d7 " + sh.boxH_in}</span></div>
                  </div>
                  {(shipId || fbaCode || boxRange) && <div style={{ marginTop: 8, padding: "6px 10px", background: "#faf5ff", borderRadius: 4, border: "1px solid #e9d5ff", fontSize: 10 }}>
                    <div style={{ color: "#7c3aed", fontWeight: 700, marginBottom: 3 }}>{"\ud83c\udd94 \u4e9a\u9a6c\u900a\u540e\u53f0\u4fe1\u606f"}</div>
                    {fbaCode && <div><span style={{ color: T.tx3 }}>FBA\u4ed3\u7801:</span> <span style={{ fontFamily: "monospace", fontWeight: 700, color: "#7c3aed" }}>{fbaCode}</span></div>}
                    {shipId && <div><span style={{ color: T.tx3 }}>SHIPPING ID:</span> <span style={{ fontFamily: "monospace", fontWeight: 700 }}>{shipId}</span></div>}
                    {boxRange && <div><span style={{ color: T.tx3 }}>箱号范围:</span> <span style={{ fontFamily: "monospace", fontSize: 9 }}>{boxRange}</span></div>}
                  </div>}
                </div>;
              })}
            </div>

            {/* 备注信息 */}
            {shipments.length > 0 && <div style={{ padding: "12px 20px", background: "#fffbeb", borderTop: "1px solid #fcd34d", fontSize: 10, color: "#92400e" }}>
              <div style={{ fontWeight: 700, marginBottom: 4 }}>{"\ud83d\udca1 \u9884\u89c8\u8bf4\u660e"}</div>
              <div>{"\u3011 \u62c6\u5355\u4ec5\u5230\u6d77\u5916\u4ed3\u7ef4\u5ea6\uff0c\u4e9a\u9a6c\u900a\u540e\u53f0\u4f1a\u81ea\u52a8\u5206\u914d\u5230\u591a\u4e2aFBA\u4ed3"}</div>
              <div>{"\u3011 \u5982\u679c\u4e9a\u9a6c\u900a\u5b9e\u9645\u5206\u4e86N\u4e2aFBA\u4ed3, \u4ee3\u8868\u8be5\u6d77\u5916\u4ed3\u4f1a\u62c6\u4e3aN\u4e2a\u5b50\u8d27\u4ef6"}</div>
              <div>{"\u3011 \u586b\u5165SHIPPING ID\u540e\u70b9 \u201c\u786e\u8ba4\u53d1\u8d27\u5165\u8d26\u201d \u4f1a\u5199\u5165\u53d1\u8d27\u53f0\u5e10"}</div>
            </div>}

            {/* 底部操作 */}
            <div style={{ padding: "12px 20px", borderTop: "1px solid #e5e7eb", display: "flex", justifyContent: "space-between", alignItems: "center", background: "#f8fafc" }}>
              <div style={{ fontSize: 10, color: T.tx3 }}>{"\u63d0\u793a: \u70b9\u4efb\u610f\u5904\u70b9\u5916\u53ef\u5173\u95ed"}</div>
              <div style={{ display: "flex", gap: 8 }}>
                {shipments.length > 0 && <button onClick={function() { exportManifest([r]); }} style={{ padding: "6px 14px", borderRadius: 4, border: "1px solid #0369a1", background: "#0369a108", color: "#0369a1", fontSize: 11, fontWeight: 700, cursor: "pointer" }}>{"\u2b07 \u4e0b\u8f7dManifest"}</button>}
                {shipments.length > 0 && <button onClick={function() { exportAllTemplates([r]); setPreviewModal(null); }} style={{ padding: "6px 14px", borderRadius: 4, border: "none", background: "#dc2626", color: "#fff", fontSize: 11, fontWeight: 700, cursor: "pointer" }}>{"\u2b07 \u4e00\u952e\u5bfc\u51fa\u5168\u90e8\u6307\u4ee4"}</button>}
              </div>
            </div>
          </div>
        </div>;
      })()}

      <div style={{ background: "#fff", borderBottom: "2px solid " + T.bd, padding: "8px 16px" }}>
        <div style={{ maxWidth: 1900, margin: "0 auto", display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
          <div>
            <h1 style={{ margin: 0, fontSize: 13, fontWeight: 800 }}>{"\ud83d\udce6 Amazon\u5168\u94fe\u8def\u667a\u80fd\u5907\u8d27\u534f\u540c\u5de5\u4f5c\u53f0"}</h1>
            <p style={{ margin: 0, fontSize: 8, color: T.tx3 }}>{"\u6d41\u7a0b" + (pipe.fbaDays + pipe.domesticToOW + pipe.factoryLead + pipe.containerLoad) + "\u5929 | \u4ed3\u21d2FBA " + pipe.freqOWtoFBA + "\u5929 | \u56fd\u5185\u21d2\u4ed3 " + pipe.freqDomToOW + "\u5929 | \u5b89\u5168" + (pipe.safetyBase - Math.ceil(pipe.freqOWtoFBA / 2)) + "\u5929"}</p>
            {/* 快照状态横幅 - 让用户知道当前数据是哪一次同步的 */}
            {latestSnapshot && (function() {
              var ageMin = latestSnapshot.ageMinutes || 0;
              var ageStr = ageMin < 60 ? ageMin + "\u5206\u949f\u524d" 
                         : ageMin < 1440 ? Math.floor(ageMin/60) + "\u5c0f\u65f6\u524d"
                         : Math.floor(ageMin/1440) + "\u5929\u524d";
              var isOld = ageMin > 360; // 6小时未同步算"过期"
              var srcLabel = latestSnapshot.source === "jiajia_auto" ? "\u81ea\u52a8\u540c\u6b65" : "\u624b\u52a8\u540c\u6b65";
              return (
                <p style={{ margin: "2px 0 0 0", fontSize: 9, color: isOld ? "#dc2626" : "#059669" }}>
                  {isOld ? "\u26a0 " : "\u2713 "}{"\u6570\u636e\u6765\u6e90: " + srcLabel + " \u4e8e " + ageStr}
                  {latestSnapshot.uploaderName && " (\u7531 " + latestSnapshot.uploaderName + ")"}
                  {" \u00b7 " + latestSnapshot.rowCount + " \u4e2aSKU"}
                  {isOld && " \u00b7 \u5efa\u8bae\u540c\u6b65"}
                </p>
              );
            })()}
            {!latestSnapshot && !snapshotLoading && baseRows.length === 0 && (
              <p style={{ margin: "2px 0 0 0", fontSize: 9, color: "#d97706" }}>{"\u26a0 \u8fd8\u6ca1\u6709\u540c\u6b65\u8fc7G+, \u8bf7admin/supervisor \u70b9 [\u540c\u6b65] \u521b\u5efa\u9996\u4efd\u6570\u636e"}</p>
            )}
            {snapshotLoading && (
              <p style={{ margin: "2px 0 0 0", fontSize: 9, color: T.tx3 }}>{"\u52a0\u8f7d\u4e2d..."}</p>
            )}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
            {baseRows.length > 0 && <><input type="date" value={snapDate} onChange={function(ev) { setSnapDate(ev.target.value); }} style={{ padding: "2px 6px", borderRadius: 4, border: "1px solid " + T.bd, fontSize: 10, fontFamily: "inherit" }} /><span style={{ color: T.bd }}>|</span></>}
            {/* ⭐ v0.5.0: 销量时间段切换 - 从 G+ salesAnalysis 5 个预设档读取 */}
            {baseRows.length > 0 && (function() {
              var ranges = [
                { key: "last7d",    label: "\u8fd17\u5929" },
                { key: "last14d",   label: "\u8fd114\u5929" },
                { key: "last30d",   label: "\u8fd130\u5929" },
                { key: "lastWeek",  label: "\u4e0a\u5468" },
                { key: "thisMonth", label: "\u672c\u6708" },
              ];
              var sliderBg = "#f3f4f6", activeBg = "#7c3aed", activeTx = "#fff", inactiveTx = "#4b5563";
              return (
                <>
                  <span style={{ fontSize: 9, color: T.tx3, marginLeft: 4 }}>{"\u9500\u91cf:"}</span>
                  <div style={{ display: "inline-flex", background: sliderBg, borderRadius: 4, padding: 1, border: "1px solid " + T.bd }}>
                    {ranges.map(function(r) {
                      var active = salesRange === r.key;
                      return (
                        <button key={r.key} onClick={function() { setSalesRange(r.key); }}
                          style={{ padding: "2px 8px", border: 0, borderRadius: 3, fontSize: 10, fontWeight: active ? 700 : 500,
                            background: active ? activeBg : "transparent", color: active ? activeTx : inactiveTx, cursor: "pointer", fontFamily: "inherit" }}>
                          {r.label}
                        </button>
                      );
                    })}
                  </div>
                  <span style={{ color: T.bd }}>|</span>
                </>
              );
            })()}
            <button onClick={function() { setRole("dash"); }} style={bs(role === "dash", "#7c3aed")}>{"\ud83d\udcca \u4eea\u8868\u76d8"}</button>
            <button onClick={function() { setRole("ops"); }} style={bs(role === "ops", "#2563eb")}>{"\u8fd0\u8425"}</button>
            <button onClick={function() { setRole("sc"); }} style={bs(role === "sc", "#059669")}>{"\u4f9b\u5e94\u94fe"}</button>
            <button onClick={function() { setRole("ship"); }} style={bs(role === "ship", "#dc2626")}>{"\ud83d\udce6 \u4eca\u65e5\u5f85\u53d1"}</button>
            {baseRows.length > 0 && <span style={{ color: T.bd }}>|</span>}
            <button 
              onClick={function() { 
                if (dbSyncStatus === "syncing") {
                  if (!confirm("\u26a0 \u6570\u636e\u5e93\u8fd8\u5728\u540c\u6b65SKU\u5217\u8868, \u73b0\u5728\u4e0b\u8f7d\u6a21\u677f\u53ef\u80fdSKU\u4e0d\u5168.\n\u5efa\u8bae\u7b49\u5f85\u540c\u6b65\u5b8c\u6210(\u51e0\u79d2\u540e). \u662f\u5426\u7ee7\u7eed?")) return;
                }
                setFcstShowDialog(true); setFcstError(""); setFcstSuccess(""); 
              }} 
              style={{ padding: "4px 10px", borderRadius: 5, border: "1px solid #2563eb", background: "#fff", color: "#2563eb", fontSize: 10, fontWeight: 700, cursor: "pointer" }} 
              title="\u4e0a\u4f20\u6708\u5ea6\u9884\u6d4bExcel \u8986\u76d6\u7b97\u6cd5\u9884\u6d4b">
              {"\ud83d\udcca \u9884\u6d4b\u7ba1\u7406"}
              {dbSyncStatus === "syncing" && <span style={{ marginLeft: 4, color: "#d97706", fontSize: 9 }}>{"(DB\u540c\u6b65\u4e2d)"}</span>}
            </button>
            {/* DB同步状态条 */}
            {dbSyncStatus && (
              <span style={{ 
                marginLeft: 8, padding: "2px 8px", borderRadius: 3, fontSize: 9, fontWeight: 600,
                background: dbSyncStatus === "syncing" ? "#fef3c7" : dbSyncStatus === "done" ? "#dcfce7" : "#fee2e2",
                color: dbSyncStatus === "syncing" ? "#92400e" : dbSyncStatus === "done" ? "#166534" : "#991b1b"
              }}>{dbSyncMsg}</span>
            )}
          </div>
        </div>
      </div>

      <div style={{ maxWidth: 1900, margin: "0 auto", padding: "8px 16px 50px" }}>
        {!baseRows.length && <div>
          <div onDragOver={function(ev) { ev.preventDefault(); }} onDrop={function(ev) { ev.preventDefault(); handleFile(ev.dataTransfer.files[0]); }} onClick={function() { fileRef.current && fileRef.current.click(); }} style={{ padding: "30px 20px", borderRadius: 10, border: "2px dashed #2563eb40", background: "#fff", cursor: "pointer", textAlign: "center" }}>
            <input ref={fileRef} type="file" accept=".xlsx,.xlsm,.csv" hidden onChange={function(ev) { handleFile(ev.target.files[0]); }} />
            <div style={{ fontSize: 28 }}>{"\ud83d\udcc2"}</div>
            <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 6 }}>{"\u4e0a\u4f20\u5907\u8d27\u6570\u636e"}</div>
            <div style={{ display: "flex", justifyContent: "center", gap: 16, flexWrap: "wrap" }}>
              <div style={{ textAlign: "left", fontSize: 9, color: T.tx3 }}>
                <div style={{ fontWeight: 700, color: "#2563eb", marginBottom: 2 }}>{"\u65b9\u5f0f\u4e00: \u591aSheet\u6574\u5408(\u63a8\u8350)"}</div>
                <div>{"\u2460\u4ea7\u54c1\u57fa\u7840\u4fe1\u606f \u2461\u9500\u91cf\u6570\u636e \u2462FBA\u5e93\u5b58"}</div>
                <div>{"\u2463\u6d77\u5916\u4ed3\u5e93\u5b58 \u2464\u6d77\u5916\u4ed3\u53d1FBA \u2465\u6d77\u8fd0\u5728\u9014"}</div>
                <div>{"\u2466\u5de5\u5382\u5e93\u5b58 \u2467\u5e93\u9f84\u5206\u5e03"}</div>
              </div>
              <div style={{ textAlign: "left", fontSize: 9, color: T.tx3 }}>
                <div style={{ fontWeight: 700, color: "#059669", marginBottom: 2 }}>{"\u65b9\u5f0f\u4e8c: \u5355Sheet 57\u5217"}</div>
                <div>{"\u6240\u6709\u6570\u636e\u5728\u540c\u4e00\u4e2aSheet"}</div>
                <div>{"\u7cfb\u7edf\u81ea\u52a8\u8bc6\u522b\u683c\u5f0f"}</div>
              </div>
            </div>
          </div>
          {/* G+ 数据同步已切到后端 - 工作台不再手动同步 */}
          <div style={{ marginTop: 10, padding: "12px 16px", borderRadius: 10, border: "1px solid #2563eb30", background: "#2563eb05" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <div>
                <div style={{ fontSize: 12, fontWeight: 700, color: "#2563eb" }}>{"\u2699 G+ \u6570\u636e\u540c\u6b65 = \u540e\u7aef\u81ea\u52a8"}</div>
                <div style={{ fontSize: 9, color: T.tx3, marginTop: 2 }}>{"\u6bcf\u5929 \u51cc\u6668 02:00 \u81ea\u52a8\u540c\u6b65 \u00b7 admin \u53ef\u5728 [\u23f0\u5b9a\u65f6] \u9875 \u624b\u52a8\u89e6\u53d1"}</div>
              </div>
              <div style={{ display: "flex", gap: 6 }}>
                {(function() {
                  try {
                    var u = JSON.parse(localStorage.getItem("user") || "{}");
                    return u.role === "admin" || u.role === "superadmin";
                  } catch (e) { return false; }
                })() && (
                  <button onClick={function() { window.location.href = "/settings/cron"; }} style={{ padding: "6px 14px", borderRadius: 5, border: "1px solid #2563eb", background: "#2563eb", color: "#fff", fontSize: 11, fontWeight: 700, cursor: "pointer" }}>{"\u23f0 \u53bb\u5b9a\u65f6\u9875"}</button>
                )}
                <button onClick={function() { setFcstShowDialog(true); setFcstError(""); setFcstSuccess(""); }} style={{ padding: "6px 14px", borderRadius: 5, border: "1px solid #2563eb", background: "#fff", color: "#2563eb", fontSize: 11, fontWeight: 700, cursor: "pointer" }}>{"\ud83d\udcca \u6708\u5ea6\u9884\u6d4b\u7ba1\u7406"}</button>
              </div>
            </div>
          </div>
        </div>}
        {err && <div style={{ marginTop: 6, padding: "6px", background: "#fef2f2", borderRadius: 5, color: "#dc2626", fontSize: 11 }}>{err}</div>}

        {/* ====== DASHBOARD ====== */}
        {baseRows.length > 0 && role === "dash" && (function() {
          // Aggregate stats
          var totalSKU = rows.length;
          var urgCounts = {}; Object.keys(URG).forEach(function(k) { urgCounts[k] = 0; });
          var totalFBA = 0, totalOW = 0, totalTransit = 0, totalFactory = 0, totalInProd = 0, totalOW2FBA = 0, totalD2FBA = 0;
          var totalFBAValue = 0, totalOWValue = 0, totalHighAge = 0, totalHighAgeAmt = 0;
          var owMaxAge = 0, facMaxAge = 0, owHighAgeBatches = 0, facHighAgeBatches = 0;
          var byOwner = {}, byFactory = {}, byClass = {};
          var owByWarehouse = OW_NAMES.map(function() { return 0; });
          var monthTotals = [0,0,0,0,0,0]; // 6-month forecast totals
          var actTotals = [0,0,0,0,0,0];
          var surgeList = [], criticalList = [], excessList = [];

          rows.forEach(function(r) {
            urgCounts[r.urgency] = (urgCounts[r.urgency] || 0) + 1;
            totalFBA += r.fbaA + r.fbaT + r.fbaI;
            totalOW += r.whTot;
            totalTransit += r.trT2;
            totalOW2FBA += r.tl.ow2fbaBatches.reduce(function(a2, b2) { return a2 + b2.qty; }, 0);
            totalD2FBA += r.tl.dom2fbaBatches.reduce(function(a2, b2) { return a2 + b2.qty; }, 0);
            totalFactory += r.facRem;
            totalInProd += r.inPTot;
            totalFBAValue += (r.fbaA + r.fbaT + r.fbaI) * r.cost;
            totalOWValue += r.whTot * r.cost;
            totalHighAge += (r.age160_190 || 0) + (r.age190p || 0);
            totalHighAgeAmt += (r.age160_190Amt || 0) + (r.age190pAmt || 0);
            // OW batch ages
            (r.e.batches || []).filter(function(b2) { return b2.type === "ow_batch"; }).forEach(function(b2) {
              if ((b2.age || 0) > owMaxAge) owMaxAge = b2.age;
              if ((b2.age || 0) > 300) owHighAgeBatches++;
            });
            // Factory stock ages
            (r.e.batches || []).filter(function(b2) { return b2.from === "\u5de5\u5382\u5e93\u5b58" && b2.qty > 0; }).forEach(function(b2) {
              var fAge = Math.max(0, diffD(b2.arriveDate, today()));
              if (fAge > facMaxAge) facMaxAge = fAge;
              if (fAge > 30) facHighAgeBatches++;
            });
            // By owner
            var own = r.owner || "\u672a\u5206\u914d";
            if (!byOwner[own]) byOwner[own] = { total: 0, critical: 0, fba: 0, gap: 0 };
            byOwner[own].total++;
            if (r.urgency === "critical") byOwner[own].critical++;
            byOwner[own].fba += r.fbaA;
            byOwner[own].gap += r.tl.gapQty;
            // By factory
            var fac = r.factory || "\u672a\u77e5";
            if (!byFactory[fac]) byFactory[fac] = { total: 0, stock: 0, inProd: 0, needOrder: 0 };
            byFactory[fac].total++;
            byFactory[fac].stock += r.facRem;
            byFactory[fac].inProd += r.inPTot;
            byFactory[fac].needOrder += r.needOrder;
            // By class
            var cls = r.prodClass || "\u672a\u5206\u7c7b";
            if (!byClass[cls]) byClass[cls] = { total: 0, fba: 0, value: 0 };
            byClass[cls].total++;
            byClass[cls].fba += r.fbaA;
            byClass[cls].value += r.fbaA * r.cost;
            // OW by warehouse
            (r.owArr || []).forEach(function(q, i) { owByWarehouse[i] += q; });
            // Monthly totals
            (r.e.fcst6m || []).forEach(function(v, i) { monthTotals[i] += v; });
            (r.actuals || []).forEach(function(v, i) { if (i < 6) actTotals[i] += v; });
            // Lists
            if (r.urgency === "critical") criticalList.push(r);
            if (r.urgency === "excess") excessList.push(r);
            if (r.surgeAlert) surgeList.push(r);
          });

          var KPI = function(p) { return <div style={{ flex: "1 1 140px", padding: "10px 14px", background: "#fff", borderRadius: 8, border: "1.5px solid " + (p.bc || T.bd) }}>
            <div style={{ fontSize: 8, color: T.tx3, marginBottom: 2 }}>{p.label}</div>
            <div style={{ fontSize: 20, fontWeight: 800, color: p.color || T.tx }}>{p.value}</div>
            {p.sub && <div style={{ fontSize: 9, color: T.tx3, marginTop: 1 }}>{p.sub}</div>}
          </div>; };

          var Bar = function(p) {
            var total = p.items.reduce(function(a, b) { return a + b.v; }, 0) || 1;
            return <div style={{ display: "flex", height: 22, borderRadius: 6, overflow: "hidden", background: T.sec }}>{p.items.map(function(it, i) { return it.v > 0 ? <div key={i} title={it.l + ": " + it.v} style={{ width: (it.v / total * 100) + "%", background: it.c, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 8, color: "#fff", fontWeight: 700, minWidth: it.v > 0 ? 20 : 0 }}>{it.v}</div> : null; })}</div>;
          };

          var owTotal = owByWarehouse.reduce(function(a, b) { return a + b; }, 0);

          return <div>
            {/* KPI Row */}
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 8 }}>
              <KPI label={"\u603b SKU"} value={totalSKU} color="#1e293b" />
              <KPI label={"\ud83d\udd34 \u7d27\u6025\u65ad\u8d27"} value={urgCounts.critical || 0} color="#dc2626" bc="#dc262630" sub={(urgCounts.critical / totalSKU * 100).toFixed(0) + "% SKU"} />
              <KPI label={"\ud83d\udfe1 \u504f\u4f4e\u9884\u8b66"} value={urgCounts.urgent || 0} color="#d97706" bc="#d9770630" />
              <KPI label={"\ud83d\udd25 \u66b4\u6da8\u672a\u5904\u7406"} value={surgeList.length} color="#f97316" bc="#f9731630" />
              <KPI label={"\u26aa \u5197\u4f59\u79ef\u538b"} value={urgCounts.excess || 0} color="#64748b" bc="#64748b30" />
              <KPI label={"FBA\u603b\u5e93\u5b58"} value={totalFBA.toLocaleString()} color="#059669" sub={"\u00a5" + (totalFBAValue / 10000).toFixed(1) + "\u4e07"} />
              <KPI label={"\u6d77\u5916\u4ed3\u603b\u5e93\u5b58"} value={totalOW.toLocaleString()} color="#d97706" sub={"\u00a5" + (totalOWValue / 10000).toFixed(1) + "\u4e07"} />
              <KPI label={"\u5728\u9014\u603b\u91cf"} value={(totalTransit + totalOW2FBA + totalD2FBA).toLocaleString()} color="#7c3aed" sub={"\u6d77\u8fd0" + totalTransit + " OW\u21d2FBA" + totalOW2FBA + (totalD2FBA > 0 ? " \u76f4\u53d1" + totalD2FBA : "")} />
              <KPI label={"\u5de5\u5382\u5e93\u5b58"} value={totalFactory.toLocaleString()} color="#dc2626" sub={"\u5728\u5236" + totalInProd.toLocaleString()} />
            </div>

            {/* Row 2: Urgency bar + Age risk */}
            <div style={{ display: "flex", gap: 6, marginBottom: 8 }}>
              <div style={{ flex: 2, background: "#fff", borderRadius: 8, border: "1px solid " + T.bd, padding: "10px 14px" }}>
                <div style={{ fontSize: 10, fontWeight: 700, color: T.tx2, marginBottom: 6 }}>{"\ud83d\udcca \u7d27\u6025\u5ea6\u5206\u5e03"}</div>
                <Bar items={Object.keys(URG).map(function(k) { return { l: URG[k].l, v: urgCounts[k] || 0, c: URG[k].c }; })} />
                <div style={{ display: "flex", gap: 6, marginTop: 6, flexWrap: "wrap" }}>{Object.keys(URG).map(function(k) { return <span key={k} style={{ fontSize: 9, color: URG[k].c, fontWeight: 600 }}>{URG[k].i + " " + URG[k].l + " " + (urgCounts[k] || 0)}</span>; })}</div>
              </div>
              <div style={{ flex: 1, background: "#fff", borderRadius: 8, border: "1px solid " + T.bd, padding: "10px 14px" }}>
                <div style={{ fontSize: 10, fontWeight: 700, color: "#7c3aed", marginBottom: 6 }}>{"\ud83e\uddd3 \u4e09\u6bb5\u5e93\u9f84\u98ce\u9669"}</div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <div><div style={{ fontSize: 7, color: "#dc2626" }}>{"FBA>160\u5929"}</div><div style={{ fontSize: 14, fontWeight: 800, color: totalHighAge > 0 ? "#dc2626" : "#059669" }}>{totalHighAge + "\u4ef6"}</div>{totalHighAgeAmt > 0 && <div style={{ fontSize: 7, color: T.tx3 }}>{"\u00a5" + (totalHighAgeAmt / 10000).toFixed(1) + "\u4e07"}</div>}</div>
                  <div><div style={{ fontSize: 7, color: "#d97706" }}>{"\u6d77\u5916\u4ed3\u6700\u957f"}</div><div style={{ fontSize: 14, fontWeight: 800, color: owMaxAge > 300 ? "#dc2626" : owMaxAge > 180 ? "#d97706" : "#059669" }}>{owMaxAge + "\u5929"}</div>{owHighAgeBatches > 0 && <div style={{ fontSize: 7, color: "#dc2626" }}>{owHighAgeBatches + "\u6279>300\u5929"}</div>}</div>
                  <div><div style={{ fontSize: 7, color: "#059669" }}>{"\u5de5\u5382\u6700\u957f"}</div><div style={{ fontSize: 14, fontWeight: 800, color: facMaxAge > 30 ? "#d97706" : "#059669" }}>{facMaxAge + "\u5929"}</div>{facHighAgeBatches > 0 && <div style={{ fontSize: 7, color: "#d97706" }}>{facHighAgeBatches + "\u6279>30\u5929"}</div>}</div>
                </div>
              </div>
            </div>

            {/* Row 3: By Owner + By Factory */}
            <div style={{ display: "flex", gap: 6, marginBottom: 8 }}>
              <div style={{ flex: 1, background: "#fff", borderRadius: 8, border: "1px solid " + T.bd, padding: "10px 14px" }}>
                <div style={{ fontSize: 10, fontWeight: 700, color: T.tx2, marginBottom: 6 }}>{"\ud83d\udc65 \u8d1f\u8d23\u4eba\u7edf\u8ba1"}</div>
                <table style={{ width: "100%", borderCollapse: "collapse" }}>
                  <thead><tr style={{ background: T.sec }}>{["\u8d1f\u8d23\u4eba", "SKU\u6570", "\ud83d\udd34\u7d27\u6025", "FBA\u5408\u8ba1", "\u7f3a\u53e3\u5408\u8ba1"].map(function(h, i) { return <th key={i} style={{ textAlign: i > 0 ? "right" : "left", fontSize: 9, color: T.tx2, padding: "4px 6px", borderBottom: "1px solid " + T.bd }}>{h}</th>; })}</tr></thead>
                  <tbody>{Object.entries(byOwner).map(function(e2) { var k = e2[0], v = e2[1]; return <tr key={k} style={{ borderBottom: "1px solid " + T.bd }}>
                    <td style={{ fontWeight: 600, fontSize: 10 }}>{k}</td>
                    <td style={{ textAlign: "right" }}>{v.total}</td>
                    <td style={{ textAlign: "right", color: v.critical > 0 ? "#dc2626" : "#059669", fontWeight: 700 }}>{v.critical > 0 ? v.critical : "\u2713"}</td>
                    <td style={{ textAlign: "right", color: "#059669" }}>{v.fba.toLocaleString()}</td>
                    <td style={{ textAlign: "right", color: v.gap > 0 ? "#dc2626" : "#059669", fontWeight: 600 }}>{v.gap > 0 ? "-" + v.gap.toLocaleString() : "\u2714"}</td>
                  </tr>; })}</tbody>
                </table>
              </div>
              <div style={{ flex: 1, background: "#fff", borderRadius: 8, border: "1px solid " + T.bd, padding: "10px 14px" }}>
                <div style={{ fontSize: 10, fontWeight: 700, color: T.tx2, marginBottom: 6 }}>{"\ud83c\udfed \u5de5\u5382\u7edf\u8ba1"}</div>
                <table style={{ width: "100%", borderCollapse: "collapse" }}>
                  <thead><tr style={{ background: T.sec }}>{["\u5de5\u5382", "SKU", "\u5de5\u5382\u5e93\u5b58", "\u5728\u5236", "\u9700\u4e0b\u5355"].map(function(h, i) { return <th key={i} style={{ textAlign: i > 0 ? "right" : "left", fontSize: 9, color: T.tx2, padding: "4px 6px", borderBottom: "1px solid " + T.bd }}>{h}</th>; })}</tr></thead>
                  <tbody>{Object.entries(byFactory).map(function(e2) { var k = e2[0], v = e2[1]; return <tr key={k} style={{ borderBottom: "1px solid " + T.bd }}>
                    <td style={{ fontWeight: 600, fontSize: 10 }}>{k}</td>
                    <td style={{ textAlign: "right" }}>{v.total}</td>
                    <td style={{ textAlign: "right", color: "#d97706" }}>{v.stock.toLocaleString()}</td>
                    <td style={{ textAlign: "right", color: "#7c3aed" }}>{v.inProd.toLocaleString()}</td>
                    <td style={{ textAlign: "right", color: v.needOrder > 0 ? "#dc2626" : "#059669", fontWeight: 700 }}>{v.needOrder > 0 ? v.needOrder.toLocaleString() : "\u2713"}</td>
                  </tr>; })}</tbody>
                </table>
              </div>
            </div>

            {/* Row 4: OW distribution + Product class */}
            <div style={{ display: "flex", gap: 6, marginBottom: 8 }}>
              <div style={{ flex: 1, background: "#fff", borderRadius: 8, border: "1px solid " + T.bd, padding: "10px 14px" }}>
                <div style={{ fontSize: 10, fontWeight: 700, color: "#d97706", marginBottom: 6 }}>{"\ud83c\udf0d \u6d77\u5916\u4ed3\u5206\u5e03 (\u603b" + owTotal.toLocaleString() + "\u4ef6)"}</div>
                <Bar items={OW_NAMES.map(function(n, i) { return { l: n, v: owByWarehouse[i], c: OW_COLORS[i] }; })} />
                <div style={{ display: "flex", gap: 8, marginTop: 6, flexWrap: "wrap" }}>{OW_NAMES.map(function(n, i) { return owByWarehouse[i] > 0 ? <div key={i} style={{ display: "flex", alignItems: "center", gap: 3 }}><div style={{ width: 8, height: 8, borderRadius: 2, background: OW_COLORS[i] }} /><span style={{ fontSize: 9, color: T.tx2 }}>{n}</span><span style={{ fontSize: 10, fontWeight: 700, color: OW_COLORS[i] }}>{owByWarehouse[i].toLocaleString()}</span></div> : null; })}</div>
              </div>
              <div style={{ flex: 1, background: "#fff", borderRadius: 8, border: "1px solid " + T.bd, padding: "10px 14px" }}>
                <div style={{ fontSize: 10, fontWeight: 700, color: T.tx2, marginBottom: 6 }}>{"\ud83d\udce6 \u4ea7\u54c1\u5206\u7c7b"}</div>
                <table style={{ width: "100%", borderCollapse: "collapse" }}>
                  <thead><tr style={{ background: T.sec }}>{["\u5206\u7c7b", "SKU", "FBA\u5408\u8ba1", "FBA\u8d27\u503c"].map(function(h, i) { return <th key={i} style={{ textAlign: i > 0 ? "right" : "left", fontSize: 9, color: T.tx2, padding: "4px 6px", borderBottom: "1px solid " + T.bd }}>{h}</th>; })}</tr></thead>
                  <tbody>{Object.entries(byClass).sort(function(a, b) { return b[1].value - a[1].value; }).map(function(e2) { var k = e2[0], v = e2[1]; return <tr key={k} style={{ borderBottom: "1px solid " + T.bd }}>
                    <td><Chip color={CLS_C[k] || "#64748b"}>{k}</Chip></td>
                    <td style={{ textAlign: "right" }}>{v.total}</td>
                    <td style={{ textAlign: "right", color: "#059669" }}>{v.fba.toLocaleString()}</td>
                    <td style={{ textAlign: "right", color: T.tx2 }}>{"\u00a5" + (v.value / 10000).toFixed(1) + "\u4e07"}</td>
                  </tr>; })}</tbody>
                </table>
              </div>
            </div>

            {/* Row 5: 6-month forecast trend */}
            <div style={{ background: "#fff", borderRadius: 8, border: "1px solid " + T.bd, padding: "10px 14px", marginBottom: 8 }}>
              <div style={{ fontSize: 10, fontWeight: 700, color: T.tx2, marginBottom: 8 }}>{"\ud83d\udcc8 \u672a\u67e56\u4e2a\u6708\u603b\u9884\u6d4b\u8d8b\u52bf (\u5168\u90e8SKU\u6c47\u603b)"}</div>
              <div style={{ display: "flex", gap: 4, alignItems: "flex-end", height: 80 }}>
                {MLABELS.map(function(ml, mi) {
                  var maxV = Math.max.apply(null, monthTotals) || 1;
                  var pct = monthTotals[mi] / maxV * 100;
                  var trend = mi > 0 && monthTotals[mi - 1] > 0 ? ((monthTotals[mi] / monthTotals[mi - 1] - 1) * 100).toFixed(0) : null;
                  return <div key={mi} style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", gap: 2 }}>
                    <span style={{ fontSize: 8, color: trend && parseFloat(trend) < 0 ? "#dc2626" : "#059669", fontWeight: 600 }}>{trend ? (parseFloat(trend) > 0 ? "+" : "") + trend + "%" : ""}</span>
                    <div style={{ width: "100%", background: "#2563eb", borderRadius: "4px 4px 0 0", height: pct + "%", minHeight: 4, display: "flex", alignItems: "center", justifyContent: "center" }}><span style={{ fontSize: 8, color: "#fff", fontWeight: 700 }}>{(monthTotals[mi] / 1000).toFixed(0) + "k"}</span></div>
                    <span style={{ fontSize: 9, fontWeight: 600, color: T.tx2 }}>{ml}</span>
                  </div>;
                })}
              </div>
            </div>

            {/* Row 6: Critical SKUs + Excess SKUs side by side */}
            <div style={{ display: "flex", gap: 6, marginBottom: 8 }}>
              <div style={{ flex: 1, background: "#fff", borderRadius: 8, border: "1.5px solid #dc262620", padding: "10px 14px" }}>
                <div style={{ fontSize: 10, fontWeight: 700, color: "#dc2626", marginBottom: 6 }}>{"\ud83d\udd34 \u7d27\u6025\u65ad\u8d27 TOP" + Math.min(criticalList.length, 10)}</div>
                {criticalList.slice(0, 10).map(function(r) { return <div key={r.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "3px 0", borderBottom: "1px solid " + T.bd, fontSize: 9 }}>
                  <div><span style={{ fontWeight: 700 }}>{r.itemCode}</span> <span style={{ color: T.tx3 }}>{r.owner}</span>{r.surgeAlert && <span style={{ color: "#f97316", fontWeight: 700, marginLeft: 4 }}>{"\ud83d\udd25+" + r.tl.surgePct + "%"}</span>}</div>
                  <div style={{ display: "flex", gap: 6 }}>
                    <span style={{ color: "#059669" }}>{"FBA " + r.fbaA}</span>
                    <span style={{ color: "#dc2626", fontWeight: 700 }}>{"FBA\u65ad " + r.tl.fbaOutDate}</span>
                    <span style={{ color: "#dc2626" }}>{"\u7f3a" + r.tl.gapQty + "\u4ef6"}</span>
                    {r.tl.recShip === "ups" ? <Chip color="#7c3aed">{"\u2708UPS"}</Chip> : r.tl.recShip === "ltl" ? <Chip color="#d97706">{"\ud83d\ude9bLTL"}</Chip> : <Chip color="#0369a1">{"\ud83d\udea2\u6d77\u8fd0"}</Chip>}
                  </div>
                </div>; })}
                {criticalList.length === 0 && <div style={{ padding: 10, textAlign: "center", color: "#059669", fontSize: 11 }}>{"\u2705 \u65e0\u7d27\u6025\u65ad\u8d27"}</div>}
              </div>
              <div style={{ flex: 1, background: "#fff", borderRadius: 8, border: "1.5px solid #64748b20", padding: "10px 14px" }}>
                <div style={{ fontSize: 10, fontWeight: 700, color: "#64748b", marginBottom: 6 }}>{"\u26aa \u5197\u4f59\u79ef\u538b TOP" + Math.min(excessList.length, 10)}</div>
                {excessList.slice(0, 10).map(function(r) { return <div key={r.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "3px 0", borderBottom: "1px solid " + T.bd, fontSize: 9 }}>
                  <div><span style={{ fontWeight: 700 }}>{r.itemCode}</span> <span style={{ color: T.tx3 }}>{r.owner}</span></div>
                  <div style={{ display: "flex", gap: 6 }}>
                    <span style={{ color: "#059669" }}>{"FBA " + r.fbaA}</span>
                    <span style={{ color: "#64748b" }}>{r.tl.totalCov.toFixed(0) + "\u5929\u8986\u76d6"}</span>
                    <span style={{ color: "#7c3aed" }}>{"\u00a5" + (r.fbaA * r.cost / 10000).toFixed(1) + "\u4e07"}</span>
                  </div>
                </div>; })}
                {excessList.length === 0 && <div style={{ padding: 10, textAlign: "center", color: "#059669", fontSize: 11 }}>{"\u2705 \u65e0\u5197\u4f59"}</div>}
              </div>
            </div>

            {/* Row 7: Surge alerts */}
            {surgeList.length > 0 && <div style={{ background: "#fff", borderRadius: 8, border: "1.5px solid #f9731620", padding: "10px 14px", marginBottom: 8 }}>
              <div style={{ fontSize: 10, fontWeight: 700, color: "#f97316", marginBottom: 6 }}>{"\ud83d\udd25 \u9500\u91cf\u66b4\u6da8\u672a\u5904\u7406 " + surgeList.length + " SKU \u2014 \u8fd0\u8425\u9700\u5728\u300c\u589e\u51cf%\u300d\u5217\u586b\u5199\u8c03\u6574\u6bd4\u4f8b"}</div>
              {surgeList.slice(0, 8).map(function(r) { return <div key={r.id} style={{ display: "flex", justifyContent: "space-between", padding: "3px 0", borderBottom: "1px solid " + T.bd, fontSize: 9 }}>
                <div><span style={{ fontWeight: 700 }}>{r.itemCode}</span> <span style={{ color: T.tx3 }}>{r.owner}</span></div>
                <span style={{ color: "#f97316", fontWeight: 700 }}>{"\u8fd1\u671f\u5b9e\u9645\u6bd4\u9884\u4f30\u9ad8" + r.tl.surgePct + "%"}</span>
              </div>; })}
            </div>}
          </div>;
        })()}

        {baseRows.length > 0 && role === "ops" && <div>
          {/* Toolbar */}
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "4px 8px", background: "#fff", borderRadius: 6, border: "1px solid " + T.bd, marginBottom: 5, flexWrap: "wrap", gap: 4 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 5 }}><span style={{ color: "#059669", fontSize: 11 }}>{"\u2713"}</span><span style={{ fontSize: 10, fontWeight: 700, color: "#059669" }}>{fn}</span>{owFn && <span style={{ fontSize: 9, color: "#d97706" }}>{"\u00b7 \ud83c\udf0d" + owFn}</span>}<span style={{ fontSize: 8, color: T.tx3 }}>{filtered.length + "SKU"}</span></div>
            <div style={{ display: "flex", gap: 3, alignItems: "center" }}>
              <span style={{ fontSize: 8 }}>{"\ud83c\udfaf"}</span><NI value={globalTarget} onChange={function(v) { applyGT(v); }} w={38} accent="#d9770640" /><span style={{ fontSize: 7, color: T.tx3 }}>{"\u5929"}</span>
              {/* 双补货语义开关 */}
              <button onClick={function() { setReplSemantic(replSemantic === "A" ? "C" : "A"); }} style={{ padding: "2px 7px", borderRadius: 4, border: "1px solid " + (replSemantic === "C" ? "#0369a160" : "#64748b40"), background: replSemantic === "C" ? "#0369a108" : "#64748b08", color: replSemantic === "C" ? "#0369a1" : "#64748b", fontSize: 9, fontWeight: 700, cursor: "pointer" }} title={replSemantic === "A" ? "\u5f53\u524d\u8bed\u4e49A: \u4ece\u4eca\u5929\u8d77\u7d2f\u8ba1N\u5929 (\u8ddfExcel\u5bf9\u9f50, \u70b9\u51fb\u5207\u6362)" : "\u5f53\u524d\u8bed\u4e49C: \u8d27\u5230FBA\u540e\u4f9bN\u5929 (\u4e1a\u52a1\u4e25\u8c28, \u70b9\u51fb\u5207\u6362)"}>{replSemantic === "A" ? "\u8865\u8d27 A\u5f0f" : "\u8865\u8d27 C\u5f0f"}</button>
              {selected.size > 0 && <button onClick={batchConfirm} style={{ padding: "2px 8px", borderRadius: 4, border: "1px solid #05966930", background: "#05966908", color: "#059669", fontSize: 9, fontWeight: 700, cursor: "pointer" }}>{"\u2713(" + selected.size + ")"}</button>}
              <button onClick={function() { setShowPipe(!showPipe); }} style={fb(showPipe, "#d97706")}>{"\u2699\ufe0f"}</button>
              <button onClick={exportOps} style={{ padding: "2px 8px", borderRadius: 4, border: "1px solid #2563eb30", background: "#2563eb08", color: "#2563eb", fontSize: 9, fontWeight: 700, cursor: "pointer" }}>{"\u2193 CSV"}</button>
              <button onClick={function() {
                // 一键填入所有 ✏仓发理论 (rec_ups37_box + rec_ltl68_box)
                if (!confirm("\u5c06\u4e3a\u5f53\u524d\u7b5b\u9009\u4e0b\u7684\u6240\u6709\u7f8e\u56fdSKU \u586b\u5165\u7406\u8bba\u5efa\u8bae\u53d1\u8d27\u91cf?\n\u4f1a\u8986\u76d6\u73b0\u6709\u586b\u5199")) return;
                var count = 0;
                filtered.forEach(function(r2) {
                  if (!isUSMarket(r2) || !r2.tl) return;
                  var v = (r2.tl.rec_ups37_box || 0) + (r2.tl.rec_ltl68_box || 0);
                  if (v > 0) { setE(r2.id, "shipOW", v); count++; }
                });
                alert("\u5df2\u586b\u5165 " + count + " \u4e2aSKU \u7684\u7406\u8bba\u8865\u8d27\u91cf");
              }} style={{ padding: "2px 8px", borderRadius: 4, border: "1px solid #d9770680", background: "#d9770608", color: "#d97706", fontSize: 9, fontWeight: 700, cursor: "pointer", marginRight: 4 }} title="\u6279\u91cf\u586b\u5165 \u270f\u4ed3\u53d1\u7406\u8bba (\u6240\u6709\u7b5b\u9009\u540e\u7684\u7f8e\u56fdSKU)">{"\u2728 \u4e00\u952e\u586b\u5165\u7406\u8bba"}</button>
              <button onClick={function() {
                // 一键填入所有 ✏仓发实际
                if (!confirm("\u5c06\u4e3a\u5f53\u524d\u7b5b\u9009\u4e0b\u7684\u6240\u6709\u7f8e\u56fdSKU \u586b\u5165\u5b9e\u9645\u53d1\u8d27\u91cf?\n\u4f1a\u8986\u76d6\u73b0\u6709\u586b\u5199")) return;
                var count = 0;
                filtered.forEach(function(r2) {
                  if (!isUSMarket(r2) || !r2.tl) return;
                  var v = (r2.tl.rec_ups37_actual || 0) + (r2.tl.rec_ltl68_actual || 0);
                  if (v > 0) { setE(r2.id, "shipOWActual", v); count++; }
                });
                alert("\u5df2\u586b\u5165 " + count + " \u4e2aSKU \u7684\u5b9e\u9645\u8865\u8d27\u91cf");
              }} style={{ padding: "2px 8px", borderRadius: 4, border: "1px solid #b4530980", background: "#b4530908", color: "#b45309", fontSize: 9, fontWeight: 700, cursor: "pointer", marginRight: 4 }} title="\u6279\u91cf\u586b\u5165 \u270f\u4ed3\u53d1\u5b9e\u9645 (\u6240\u6709\u7b5b\u9009\u540e\u7684\u7f8e\u56fdSKU)">{"\u2728 \u4e00\u952e\u586b\u5165\u5b9e\u9645"}</button>
              <button onClick={function() { var list = filtered.filter(function(r2) { return (r2.e.shipOW || 0) > 0 || (r2.e.shipOWActual || 0) > 0; }); if (list.length === 0) { alert("\u6ca1\u6709\u586b\u5199\u4ed3\u53d1\u6570\u91cf\u7684SKU (\u9700\u270f\u4ed3\u53d1\u7406\u8bba\u6216\u5b9e\u9645>0)"); return; } setShipModal({ rows: list }); }} style={{ padding: "2px 8px", borderRadius: 4, border: "none", background: "#dc2626", color: "#fff", fontSize: 9, fontWeight: 700, cursor: "pointer", marginRight: 4 }} title="\u6279\u91cf\u6253\u5f00\u53d1\u8d27\u51c6\u5907\u5361 (\u270f\u4ed3\u53d1\u7406\u8bba\u6216\u5b9e\u9645\u6709\u503c\u5373\u53ef)">{"\ud83d\udce6 \u6279\u91cf\u53d1\u8d27"}</button>
              <button onClick={function() { navigate("/shipments"); }} style={{ padding: "2px 8px", borderRadius: 4, border: "1px solid #2563eb", background: "#fff", color: "#2563eb", fontSize: 9, fontWeight: 700, cursor: "pointer", marginRight: 4 }} title="\u67e5\u770b FBA \u8d27\u4ef6\u8ffd\u8e2a\u8868 (\u8865\u5f55\u6258\u6570/\u72b6\u6001\u6d41\u8f6c)">{"\ud83d\udce6 \u8d27\u4ef6\u8ffd\u8e2a"}</button>
              <button onClick={function() { exportAllTemplates(filtered); }} style={{ padding: "2px 8px", borderRadius: 4, border: "1px solid #dc262630", background: "#dc262608", color: "#dc2626", fontSize: 9, fontWeight: 700, cursor: "pointer" }} title="\u6279\u91cf\u5bfc\u51fa\u6240\u6709\u9700\u53d1\u8d27SKU\u7684\u53d1\u8d27\u6307\u4ee4">{"\ud83d\udce6 \u6279\u91cf\u5bfc\u51fa\u6307\u4ee4"}</button>
              <button onClick={function() { owFileRef.current && owFileRef.current.click(); }} style={{ padding: "2px 8px", borderRadius: 4, border: "1px solid #d9770630", background: "#d9770608", color: "#d97706", fontSize: 9, fontWeight: 700, cursor: "pointer" }}>{"\ud83c\udf0d \u6d77\u5916\u4ed3\u660e\u7ec6"}</button>
              <input ref={owFileRef} type="file" accept=".xlsx,.xlsm,.csv" hidden onChange={function(ev) { parseOWFile(ev.target.files[0]); ev.target.value = ""; }} />
            </div>
          </div>
          {showPipe && <div style={{ background: "#fff", borderRadius: 6, border: "1px solid " + T.bd, marginBottom: 5, padding: "5px 8px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 5, paddingBottom: 4, borderBottom: "1px solid " + T.bd }}>
              <span style={{ fontSize: 10, fontWeight: 700, color: "#475569" }}>{"\u2699 \u8fd0\u8425\u53c2\u6570 (\u6539\u52a8\u5b9e\u65f6\u751f\u6548 \u5168\u5c40\u91cd\u7b97)"}</span>
              <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                <button onClick={function() { setPipe(JSON.parse(JSON.stringify(PIPE))); }} style={{ padding: "2px 6px", borderRadius: 3, border: "1px solid #94a3b8", background: "#fff", color: "#64748b", fontSize: 8, fontWeight: 600, cursor: "pointer" }} title="\u6062\u590d\u9ed8\u8ba4\u503c">{"\u21bb \u91cd\u7f6e\u9ed8\u8ba4"}</button>
                <span style={{ fontSize: 8, color: "#059669", fontWeight: 600 }}>{"\u2713 \u5b9e\u65f6\u751f\u6548"}</span>
              </div>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
            {[{ d: "FBA\u53d1\u5230", k: "fbaDays" }, { d: "\u56fd\u5185\u21d2\u4ed3", k: "domesticToOW" }, { d: "\u4ea4\u671f", k: "factoryLead" }, { d: "\u88c5\u67dc", k: "containerLoad" }, { d: "\u76f4\u53d1FBA", k: "dom2fbaDays" }, { d: "\u6bcf\u6279\u4e0a\u9650", k: "maxBoxBatch" }, { d: "\u5c3e\u91cf\u9608\u503c", k: "tailBoxMerge" }, { d: "\u4ed3\u21d2FBA\u9891\u7387", k: "freqOWtoFBA" }, { d: "\u56fd\u5185\u21d2\u4ed3\u9891\u7387", k: "freqDomToOW" }, { d: "\u5b89\u5168\u57fa", k: "safetyBase" }, { d: "\u66b4\u6da8%", k: "surgeThreshold" }, { d: "UPS\u5929", k: "upsWarn" }, { d: "LTL\u5929", k: "ltlWarn" }, { d: "UPS$/kg", k: "upsRate", step: "0.01" }, { d: "LTL$/CBM", k: "ltlRate" }, { d: "\u6258kg", k: "palletLoadKg" }, { d: "\u6258\u7bb1\u6570", k: "palletMaxBox" }, { d: "\ud83d\udd34\u7d27\u6025\u9608", k: "urgentDays", hint: "FBA<\u8be5\u5929\u53d1UPS+LTL\u23f1 \u52a8\u6001\u9608\u503c \u7acb\u5373\u5e94\u7528\u5230\u6240\u6709SKU" }, { d: "\ud83d\udfe1\u89c2\u5bdf\u9608", k: "observeDays", hint: "<\u8be5\u5929\u53ea\u53d1LTL\u23f1 \u52a8\u6001\u9608\u503c" }, { d: "\ud83d\udfe2\u5145\u8db3\u9608", k: "sufficientDays", hint: ">\u8be5\u5929\u4e0d\u9700\u53d1\u23f1 \u52a8\u6001\u9608\u503c" }, { d: "\u76f4\u53d1FBA\u5929", k: "caDirectFBA", hint: "CA\u002fEU\u002f\u4e2d\u4e1c \u56fd\u5185\u76f4\u53d1FBA\u5929\u6570 (\u9ed8\u8ba465)" }, { d: "\u9500\u91cf\u9884\u8b66%", k: "salesAlertPct", hint: "A7\u4e0e\u9884\u6d4b\u504f\u5dee\u8d85\u8fc7\u8be5%\u89e6\u53d1\u9884\u8b66" }].map(function(it) {
              var defaultVal = PIPE[it.k];
              var changed = pipe[it.k] !== defaultVal;
              return <div key={it.k} style={{ display: "flex", alignItems: "center", gap: 2, padding: "1px 3px", borderRadius: 3, background: changed ? "#fef3c740" : "transparent" }} title={(it.hint || "") + (changed ? "\n\u9ed8\u8ba4\u503c: " + defaultVal + " (\u5df2\u4fee\u6539)" : "")}>
                <span style={{ fontSize: 8, color: changed ? "#d97706" : T.tx2, fontWeight: changed ? 700 : 400 }}>{it.d + (changed ? "*" : "")}</span>
                <input type="number" step={it.step || "1"} value={pipe[it.k]} onChange={function(ev) { setPipe(function(p2) { var n = Object.assign({}, p2); n[it.k] = Number(ev.target.value) || 0; return n; }); }} style={{ width: 38, padding: "2px", borderRadius: 3, border: "1px solid " + (changed ? "#d97706" : T.bd), fontSize: 10, fontWeight: 700, textAlign: "center", outline: "none", background: changed ? "#fef3c7" : "#fff" }} />
              </div>;
            })}
            </div>
          </div>}
          {/* Filters */}
          <div style={{ display: "flex", gap: 2, marginBottom: 5, flexWrap: "wrap", alignItems: "center" }}>
            <div style={{ position: "relative", display: "inline-flex", alignItems: "center" }}>
              <span style={{ position: "absolute", left: 6, fontSize: 10, color: T.tx3, pointerEvents: "none" }}>{"\ud83d\udd0d"}</span>
              <input type="text" value={fSku} onChange={function(ev) { setFSku(ev.target.value); }} placeholder="SKU/MSKU/ASIN/\u578b\u53f7" style={{ width: 180, padding: "3px 22px 3px 22px", borderRadius: 4, border: "1px solid " + (fSku ? "#2563eb" : T.bd), fontSize: 10, fontFamily: "monospace", outline: "none", background: fSku ? "#eff6ff" : "#fff" }} />
              {fSku && <button onClick={function() { setFSku(""); }} style={{ position: "absolute", right: 4, padding: "0 4px", background: "transparent", border: "none", color: T.tx3, fontSize: 12, cursor: "pointer", lineHeight: 1 }} title="\u6e05\u9664\u641c\u7d22">{"\u2715"}</button>}
            </div>
            <span style={{ color: T.bd }}>|</span>
            <span style={{ fontSize: 9, color: T.tx2 }}>{"\u8d1f\u8d23\u4eba:"}</span>
            <select value={fOwner} onChange={function(ev) { setFOwner(ev.target.value); }} style={{ padding: "2px 4px", borderRadius: 3, border: "1px solid " + (fOwner !== "all" ? "#2563eb" : T.bd), fontSize: 9, background: fOwner !== "all" ? "#eff6ff" : "#fff", outline: "none", maxWidth: 110 }}>
              <option value="all">{"\u5168\u90e8(" + owners.length + ")"}</option>
              {owners.map(function(o) { return <option key={o} value={o}>{o}</option>; })}
            </select>
            {(function() {
              // 动态从 rows 提取 brand / country / category / store / station 列表
              var brands = Array.from(new Set(rows.map(function(r) { return r.apiBrandName || r.brand; }).filter(Boolean))).sort();
              var countries = Array.from(new Set(rows.flatMap(function(r) { return (r.apiWarehouses || []).map(function(w) { return w.country; }); }).filter(Boolean))).sort();
              var categories = Array.from(new Set(rows.map(function(r) { return r.apiCategoryName; }).filter(Boolean))).sort();
              var stores = Array.from(new Set(rows.flatMap(function(r) { return r.apiStores || []; }).filter(Boolean))).sort();
              var stations = Array.from(new Set(rows.flatMap(function(r) { return r.apiStations || []; }).filter(Boolean))).sort();
              return <>
                {stores.length > 1 && <>
                  <span style={{ color: T.bd }}>|</span>
                  <span style={{ fontSize: 9, color: T.tx2 }}>{"\u5e97\u94fa:"}</span>
                  <select value={fStore} onChange={function(ev) { setFStore(ev.target.value); }} style={{ padding: "2px 4px", borderRadius: 3, border: "1px solid " + (fStore !== "all" ? "#2563eb" : T.bd), fontSize: 9, background: fStore !== "all" ? "#eff6ff" : "#fff", outline: "none", maxWidth: 110 }}>
                    <option value="all">{"\u5168\u90e8(" + stores.length + ")"}</option>
                    {stores.map(function(s) { return <option key={s} value={s}>{s}</option>; })}
                  </select>
                </>}
                {stations.length > 1 && <>
                  <span style={{ fontSize: 9, color: T.tx2 }}>{"\u7ad9\u70b9:"}</span>
                  <select value={fStation} onChange={function(ev) { setFStation(ev.target.value); }} style={{ padding: "2px 4px", borderRadius: 3, border: "1px solid " + (fStation !== "all" ? "#2563eb" : T.bd), fontSize: 9, background: fStation !== "all" ? "#eff6ff" : "#fff", outline: "none", maxWidth: 100 }}>
                    <option value="all">{"\u5168\u90e8(" + stations.length + ")"}</option>
                    {stations.map(function(s) { return <option key={s} value={s}>{s}</option>; })}
                  </select>
                </>}
                {brands.length > 1 && <>
                  <span style={{ color: T.bd }}>|</span>
                  <span style={{ fontSize: 9, color: T.tx2 }}>{"\u54c1\u724c:"}</span>
                  <select value={fBrand} onChange={function(ev) { setFBrand(ev.target.value); }} style={{ padding: "2px 4px", borderRadius: 3, border: "1px solid " + (fBrand !== "all" ? "#2563eb" : T.bd), fontSize: 9, background: fBrand !== "all" ? "#eff6ff" : "#fff", outline: "none", maxWidth: 100 }}>
                    <option value="all">{"\u5168\u90e8(" + brands.length + ")"}</option>
                    {brands.map(function(b) { return <option key={b} value={b}>{b}</option>; })}
                  </select>
                </>}
                {countries.length > 1 && <>
                  <span style={{ fontSize: 9, color: T.tx2 }}>{"\u56fd\u5bb6:"}</span>
                  <select value={fCountry} onChange={function(ev) { setFCountry(ev.target.value); }} style={{ padding: "2px 4px", borderRadius: 3, border: "1px solid " + (fCountry !== "all" ? "#2563eb" : T.bd), fontSize: 9, background: fCountry !== "all" ? "#eff6ff" : "#fff", outline: "none" }}>
                    <option value="all">{"\u5168\u90e8(" + countries.length + ")"}</option>
                    {countries.map(function(c) { return <option key={c} value={c}>{c}</option>; })}
                  </select>
                </>}
                {categories.length > 1 && <>
                  <span style={{ fontSize: 9, color: T.tx2 }}>{"\u54c1\u7c7b:"}</span>
                  <select value={fCategory} onChange={function(ev) { setFCategory(ev.target.value); }} style={{ padding: "2px 4px", borderRadius: 3, border: "1px solid " + (fCategory !== "all" ? "#2563eb" : T.bd), fontSize: 9, background: fCategory !== "all" ? "#eff6ff" : "#fff", outline: "none", maxWidth: 120 }}>
                    <option value="all">{"\u5168\u90e8(" + categories.length + ")"}</option>
                    {categories.map(function(c) { return <option key={c} value={c}>{c}</option>; })}
                  </select>
                </>}
                <span style={{ fontSize: 9, color: T.tx2 }}>{"\u914d\u9001:"}</span>
                <select value={fAfn} onChange={function(ev) { setFAfn(ev.target.value); }} style={{ padding: "2px 4px", borderRadius: 3, border: "1px solid " + (fAfn !== "all" ? "#2563eb" : T.bd), fontSize: 9, background: fAfn !== "all" ? "#eff6ff" : "#fff", outline: "none" }}>
                  <option value="all">{"\u5168\u90e8"}</option>
                  <option value="fba">{"FBA"}</option>
                  <option value="self">{"\u81ea\u914d\u9001"}</option>
                </select>
              </>;
            })()}
            {(fSku || fOwner !== "all" || fClass !== "all" || fBrand !== "all" || fCountry !== "all" || fCategory !== "all" || fAfn !== "all" || fStore !== "all" || fStation !== "all") && <span style={{ marginLeft: 6, fontSize: 9, color: "#2563eb", fontWeight: 700 }}>{"\u2192 " + filtered.length + "\u4e2aSKU"}</span>}
            {(fSku || fOwner !== "all" || fClass !== "all" || fBrand !== "all" || fCountry !== "all" || fCategory !== "all" || fAfn !== "all" || fStore !== "all" || fStation !== "all") && <button onClick={function() { setFSku(""); setFOwner("all"); setFC("all"); setFBrand("all"); setFCountry("all"); setFCategory("all"); setFAfn("all"); setFStore("all"); setFStation("all"); }} style={{ padding: "2px 6px", borderRadius: 3, border: "1px solid #dc262630", background: "#dc262608", color: "#dc2626", fontSize: 9, cursor: "pointer", fontWeight: 600 }}>{"\u91cd\u7f6e"}</button>}
          </div>
          
          {/* v0.7.4: 缺货快速筛选 + 排序工具栏 */}
          <div style={{ display: "flex", alignItems: "center", gap: 6, padding: "6px 10px", background: "#fef3c7", borderRadius: 5, border: "1px solid #fbbf24", marginBottom: 6, fontSize: 11, flexWrap: "wrap" }}>
            <span style={{ fontSize: 10, fontWeight: 700, color: "#92400e" }}>{"\u26a0 \u7f3a\u8d27\u7b5b\u9009:"}</span>
            <label style={{ display: "flex", alignItems: "center", gap: 3, fontSize: 10, color: "#92400e", cursor: "pointer" }}>
              <input type="checkbox" checked={opOnlyGap} onChange={function(ev) { setOpOnlyGap(ev.target.checked); }} />
              {"\u53ea\u770b\u6709\u7f3a\u53e3\u7684SKU"}
            </label>
            <span style={{ color: "#fbbf24" }}>|</span>
            <span style={{ fontSize: 10, color: "#92400e" }}>{"\u7f3a\u53e3\u2265"}</span>
            <input
              type="number"
              value={opGapMin}
              onChange={function(ev) { setOpGapMin(Math.max(0, Number(ev.target.value) || 0)); }}
              style={{ width: 60, padding: "1px 4px", borderRadius: 3, border: "1px solid " + (opGapMin > 0 ? "#dc2626" : T.bd), fontSize: 10, textAlign: "right" }}
              placeholder="0"
              title={"\u53ea\u663e\u793a \u7f3a\u53e3\u4ef6\u6570 \u2265 \u8be5\u503c \u7684 SKU"}
            />
            <span style={{ fontSize: 10, color: "#92400e" }}>{"\u4ef6"}</span>
            <span style={{ color: "#fbbf24" }}>|</span>
            <span style={{ fontSize: 10, fontWeight: 700, color: "#92400e" }}>{"\ud83d\udd00 \u6392\u5e8f:"}</span>
            <button
              onClick={function() { setOpSortBy("urgency"); setOpSortDir("asc"); }}
              style={{ padding: "2px 6px", borderRadius: 3, border: "1px solid " + (opSortBy === "urgency" ? "#2563eb" : T.bd), background: opSortBy === "urgency" ? "#dbeafe" : "#fff", color: opSortBy === "urgency" ? "#2563eb" : T.tx2, fontSize: 10, cursor: "pointer", fontWeight: opSortBy === "urgency" ? 700 : 400 }}
              title={"\u9ed8\u8ba4: \u6309\u7d27\u6025\u5ea6 (\u7d2b\u6025/\u8bb0\u67e5/\u5145\u8db3/\u5197\u4f59)"}
            >{"\ud83d\udea8\u7d27\u6025\u5ea6"}</button>
            <button
              onClick={function() { if (opSortBy === "fbaOut") { setOpSortDir(opSortDir === "asc" ? "desc" : "asc"); } else { setOpSortBy("fbaOut"); setOpSortDir("asc"); } }}
              style={{ padding: "2px 6px", borderRadius: 3, border: "1px solid " + (opSortBy === "fbaOut" ? "#dc2626" : T.bd), background: opSortBy === "fbaOut" ? "#fee2e2" : "#fff", color: opSortBy === "fbaOut" ? "#dc2626" : T.tx2, fontSize: 10, cursor: "pointer", fontWeight: opSortBy === "fbaOut" ? 700 : 400 }}
              title={"FBA \u65ad\u8d27\u65e5 (\u8d8a\u65e9\u8d8a\u4e25\u91cd)"}
            >{"\u23f0 FBA\u65ad\u8d27\u65e5" + (opSortBy === "fbaOut" ? (opSortDir === "asc" ? " \u25b2\u65e9" : " \u25bc\u665a") : "")}</button>
            <button
              onClick={function() { if (opSortBy === "gapQty") { setOpSortDir(opSortDir === "asc" ? "desc" : "asc"); } else { setOpSortBy("gapQty"); setOpSortDir("desc"); } }}
              style={{ padding: "2px 6px", borderRadius: 3, border: "1px solid " + (opSortBy === "gapQty" ? "#dc2626" : T.bd), background: opSortBy === "gapQty" ? "#fee2e2" : "#fff", color: opSortBy === "gapQty" ? "#dc2626" : T.tx2, fontSize: 10, cursor: "pointer", fontWeight: opSortBy === "gapQty" ? 700 : 400 }}
              title={"\u7f3a\u53e3\u4ef6\u6570 (\u8d8a\u5927\u8d8a\u4e25\u91cd)"}
            >{"\ud83d\udce6 \u7f3a\u53e3\u4ef6\u6570" + (opSortBy === "gapQty" ? (opSortDir === "asc" ? " \u25b2\u5c0f" : " \u25bc\u5927") : "")}</button>
            <button
              onClick={function() { if (opSortBy === "totalCov") { setOpSortDir(opSortDir === "asc" ? "desc" : "asc"); } else { setOpSortBy("totalCov"); setOpSortDir("asc"); } }}
              style={{ padding: "2px 6px", borderRadius: 3, border: "1px solid " + (opSortBy === "totalCov" ? "#d97706" : T.bd), background: opSortBy === "totalCov" ? "#fef3c7" : "#fff", color: opSortBy === "totalCov" ? "#d97706" : T.tx2, fontSize: 10, cursor: "pointer", fontWeight: opSortBy === "totalCov" ? 700 : 400 }}
              title={"\u5168\u94fe\u8def\u8986\u76d6\u5929\u6570 (\u8d8a\u5c11\u8d8a\u4e25\u91cd)"}
            >{"\ud83d\udcca \u5168\u94fe\u8986\u76d6\u5929" + (opSortBy === "totalCov" ? (opSortDir === "asc" ? " \u25b2\u5c11" : " \u25bc\u591a") : "")}</button>
            {(opOnlyGap || opGapMin > 0 || opSortBy !== "urgency") && (
              <button
                onClick={function() { setOpOnlyGap(false); setOpGapMin(0); setOpSortBy("urgency"); setOpSortDir("asc"); }}
                style={{ padding: "2px 6px", borderRadius: 3, border: "1px solid #dc262630", background: "#fff", color: "#dc2626", fontSize: 10, cursor: "pointer", fontWeight: 600, marginLeft: 4 }}
              >{"\u91cd\u7f6e\u7b5b\u9009"}</button>
            )}
            {(opOnlyGap || opGapMin > 0) && (
              <span style={{ marginLeft: 6, fontSize: 10, color: "#dc2626", fontWeight: 700 }}>{"\u2192 " + filtered.length + " \u4e2a\u7f3a\u8d27SKU"}</span>
            )}
          </div>
          
          {/* 分页控件 - 3000+ SKU 性能优化 */}
          {filtered.length > pageSize && (
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "6px 10px", background: "#f8fafc", borderRadius: 5, border: "1px solid " + T.bd, marginBottom: 6, fontSize: 11 }}>
              <div style={{ color: T.tx2 }}>
                {"\u5171 "}<b style={{ color: "#2563eb" }}>{filtered.length}</b>{" \u4e2aSKU \u00b7 \u7b2c "}<b style={{ color: "#2563eb" }}>{safePageIdx + 1}</b>{" / " + totalPages + " \u9875 \u00b7 \u672c\u9875 "}<b>{paginated.length}</b>{" \u4e2a"}
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <span style={{ fontSize: 10, color: T.tx3 }}>{"\u6bcf\u9875:"}</span>
                <select value={pageSize} onChange={function(ev) { setPageSize(Number(ev.target.value) || 100); setPageIdx(0); }} style={{ padding: "2px 6px", borderRadius: 3, border: "1px solid " + T.bd, fontSize: 10 }}>
                  <option value={50}>50</option>
                  <option value={100}>100</option>
                  <option value={200}>200</option>
                  <option value={500}>500</option>
                </select>
                <button onClick={function() { setPageIdx(0); }} disabled={safePageIdx === 0} style={{ padding: "3px 8px", borderRadius: 3, border: "1px solid " + T.bd, background: safePageIdx === 0 ? "#f1f5f9" : "#fff", cursor: safePageIdx === 0 ? "not-allowed" : "pointer", fontSize: 10 }}>{"\u9996\u9875"}</button>
                <button onClick={function() { setPageIdx(Math.max(0, safePageIdx - 1)); }} disabled={safePageIdx === 0} style={{ padding: "3px 8px", borderRadius: 3, border: "1px solid " + T.bd, background: safePageIdx === 0 ? "#f1f5f9" : "#fff", cursor: safePageIdx === 0 ? "not-allowed" : "pointer", fontSize: 10 }}>{"\u2190 \u4e0a\u4e00\u9875"}</button>
                <input type="number" value={safePageIdx + 1} onChange={function(ev) { var p = Number(ev.target.value) || 1; setPageIdx(Math.max(0, Math.min(totalPages - 1, p - 1))); }} style={{ width: 50, padding: "2px 6px", borderRadius: 3, border: "1px solid " + T.bd, fontSize: 10, textAlign: "center" }} />
                <button onClick={function() { setPageIdx(Math.min(totalPages - 1, safePageIdx + 1)); }} disabled={safePageIdx >= totalPages - 1} style={{ padding: "3px 8px", borderRadius: 3, border: "1px solid " + T.bd, background: safePageIdx >= totalPages - 1 ? "#f1f5f9" : "#fff", cursor: safePageIdx >= totalPages - 1 ? "not-allowed" : "pointer", fontSize: 10 }}>{"\u4e0b\u4e00\u9875 \u2192"}</button>
                <button onClick={function() { setPageIdx(totalPages - 1); }} disabled={safePageIdx >= totalPages - 1} style={{ padding: "3px 8px", borderRadius: 3, border: "1px solid " + T.bd, background: safePageIdx >= totalPages - 1 ? "#f1f5f9" : "#fff", cursor: safePageIdx >= totalPages - 1 ? "not-allowed" : "pointer", fontSize: 10 }}>{"\u672b\u9875"}</button>
              </div>
            </div>
          )}
          {/* TABLE */}
          <div style={{ background: "#fff", borderRadius: 7, border: "1px solid " + T.bd, overflow: "hidden" }}>
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 1900 }}>
                <thead><tr style={{ background: T.sec }}>
                  <th style={{ width: 22 }}><input type="checkbox" checked={selAll} onChange={toggleAll} /></th>
                  <th>{"\u72b6\u6001"}</th><th>{"\u786e\u8ba4"}</th><th>{"\u7c7b"}</th><th style={{ textAlign: "left" }}>{"G+SKU"}</th><th>{"\u4eba"}</th>
                  <th style={{ color: "#d97706" }}>{"\ud83c\udfaf\u5929"}</th>
                  {/* === 月度预测 + 增减% (放在前) === */}
                  {MLABELS.map(function(ml, mi) { return <th key={mi} style={{ color: "#2563eb", fontSize: 9 }}>{"\u270f" + ml}</th>; })}
                  <th style={{ color: "#f97316" }}>{"\u270f\u589e\u51cf%"}</th>
                  {/* === 库存现状 7列 (v0.4.7: EU/UK 合并进 FBA 列) === */}
                  <th style={{ color: "#059669" }} title={"FBA\u5728\u5e93/\u5728\u9014 - 3\u6bb5\u663e\u793a\n\u2500\u2500\u2500\u2500\n\u53ef\u552e: \u4e9a\u9a6c\u900aFBA\u4ed3\u80fd\u7acb\u5373\u53d1\u8d27\u7684 (G+ available)\n\u8f6c\u8fd0: \u4e9a\u9a6c\u900a\u5185\u90e8\u4ed3\u95f4\u8c03\u62e8\u4e2d\u7684 (G+ inbound)\nInbound: \u6211\u4eec\u53d1\u7684\u8d27 \u5728FBA\u4ed3\u6536\u8d27/\u4e0a\u67b6\u4e2d (G+ inboundReceiving + inboundWorking)\n\n\u26a0 EU/UK SKU: \u5e93\u5b58\u5408\u8ba1\u5728\u603b\u6570\u91cc, \u4e0b\u9762\u989d\u5916\u62c6\u5206 EU/UK \u4e24\u4e2a\u7ad9\u70b9\n\n\u9f20\u6807\u60ac\u505c\u67d0\u6bb5 \u53ef\u770b\u8be6\u7ec6\u53d6\u6570\u903b\u8f91"}>{"FBA\u5728\u5e93/\u5728\u9014"}</th>
                  <th style={{ color: "#7c3aed" }}>{"\u6d77\u5916\u4ed3\u21d2FBA"}</th>
                  <th style={{ color: "#d97706" }}>{"\u6d77\u5916\u4ed3(\u591a\u4ed3)"}</th>
                  {/* ⭐ 中转仓 - 报关收货人/转运仓库存, 灰色斜体, 不计入周转 */}
                  <th style={{ color: "#94a3b8", minWidth: 90 }} title={"\u4e2d\u8f6c\u4ed3 (\u62a5\u5173\u6536\u8d27\u4eba/\u8f6c\u8fd0\u4ed3)\n\u2500\u2500\u2500\u2500\n\u5728 settings/warehouses \u9875\u9762 \u88ab\u6807\u4e3a [\u4e2d\u8f6c\u4ed3] \u7684\u4ed3\u5e93\n\u5e93\u5b58 = available + inbound\n\n\u26a0 \u4e0d\u8ba1\u5165\u5468\u8f6c\u5206\u6bcd (\u4e0d\u662f\u53ef\u552e\u5e93\u5b58)\n\u9f20\u6807\u60ac\u505c \u770b\u4ed3\u540d\u660e\u7ec6"}>{"\u4e2d\u8f6c\u4ed3"}</th>
                  <th style={{ color: "#0891b2" }}>{"\u56fd\u5185\u76f4\u53d1FBA"}</th>
                  <th style={{ color: "#ea580c" }}>{"\u56fd\u5185\u21d2\u6d77\u5916\u4ed3"}</th>
                  <th style={{ color: "#dc2626" }}>{"\u5de5\u5382"}</th>
                  {/* === 周转天数 (3口径堆叠) === */}
                  <th style={{ color: "#0d9488", fontSize: 9 }} title={"FBA\u5468\u8f6c\u5929\u6570 (FBA\u53ef\u552e/\u65e5\u5747\u9500\u91cf), \u4e09\u4e2a\u53e3\u5f84: 7\u65e5/30\u65e5/60\u65e5"}>{"FBA\u5468\u8f6c"}</th>
                  <th style={{ color: "#0d9488", fontSize: 9 }} title={"\u5168\u94fe\u5468\u8f6c (FBA+\u6d77\u5916\u4ed3+\u5728\u9014+\u5de5\u5382)/\u65e5\u5747"}>{"\u5168\u94fe\u5468\u8f6c"}</th>
                  {/* === 决策结果 === */}
                  {/* v0.7.4: 4 个决策字段加详细 tooltip + 点击排序 */}
                  <th 
                    style={{ color: "#dc2626", cursor: "pointer", userSelect: "none" }}
                    title={"\u3010FBA\u65ad\u3011= FBA \u9884\u8ba1\u8017\u5c3d\u65e5\u671f\n\u516c\u5f0f: \u5feb\u7167\u65e5 + (FBA\u603b\u91cf / \u672a\u6765\u65e5\u5747\u9500\u91cf)\nFBA\u603b\u91cf = \u53ef\u552e + \u8f6c\u8fd0 + Inbound (\u4e0d\u542b\u6d77\u5916\u4ed3/\u5728\u9014/\u5de5\u5382)\n\u7d2f\u8ba1\u9010\u6708\u9884\u6d4b\u9500\u91cf, \u76f4\u5230 FBA \u5e93\u5b58 = 0 \u4e3a\u6b62\n\n\u26a0 \u53ea\u770b FBA \u5355\u5c42, \u4e0d\u8003\u8651\u6d77\u5916\u4ed3\u8865\u8d27\n\n\ud83d\udd00 \u70b9\u51fb\u53ef\u6309 \u65ad\u8d27\u65e5 \u6392\u5e8f (\u8d8a\u65e9\u8d8a\u4e25\u91cd)"}
                    onClick={function() { if (opSortBy === "fbaOut") { setOpSortDir(opSortDir === "asc" ? "desc" : "asc"); } else { setOpSortBy("fbaOut"); setOpSortDir("asc"); } }}
                  >{"FBA\u65ad"}{opSortBy === "fbaOut" ? (opSortDir === "asc" ? " \u25b2" : " \u25bc") : ""}</th>
                  <th 
                    style={{ cursor: "pointer", userSelect: "none" }}
                    title={"\u3010\u5168\u94fe\u3011= \u5168\u94fe\u8def\u4eff\u771f\u5b8c\u6210\u65e5\u671f\n\u516c\u5f0f: \u5feb\u7167\u65e5 + (\u603b\u53ef\u552e\u5929\u6570 + \u603b\u65ad\u8d27\u5929\u6570)\n\u9010\u65e5\u4eff\u771f \u8003\u8651\u672a\u6765\u6240\u6709\u8865\u8d27 (\u6d77\u5916\u4ed3\u8c03\u62e8/\u5de5\u5382\u51fa\u8d27/\u5728\u9014\u5230\u8fbe)\n\u76f4\u5230\u5168\u94fe\u5e93\u5b58\u90fd\u7528\u5b8c\u6216\u8fbe\u5230\u76ee\u6807\u5929\u6570\n\n\u2714 \u5982\u679c\u8fd9\u4e2a\u65e5\u671f \u8d85\u8fc7 \u76ee\u6807\u5929\u6570(120\u5929+\u5feb\u7167\u65e5), \u8bf4\u660e\u5907\u8d27\u5145\u8db3\n\n\ud83d\udd00 \u70b9\u51fb\u53ef\u6309 \u5168\u94fe\u8986\u76d6\u5929\u6570 \u6392\u5e8f (\u8d8a\u5c11\u8d8a\u4e25\u91cd)"}
                    onClick={function() { if (opSortBy === "totalCov") { setOpSortDir(opSortDir === "asc" ? "desc" : "asc"); } else { setOpSortBy("totalCov"); setOpSortDir("asc"); } }}
                  >{"\u5168\u94fe"}{opSortBy === "totalCov" ? (opSortDir === "asc" ? " \u25b2" : " \u25bc") : ""}</th>
                  <th 
                    style={{ color: "#7c3aed" }}
                    title={"\u3010\u65ad\u5728\u3011= \u4eff\u771f\u53d1\u73b0\u7684\u7b2c\u4e00\u4e2a\u74f6\u9888\u4f4d\u7f6e\nFBA  \u2192 FBA \u5e93\u5b58\u4e0d\u8db3\n\u6d77\u5916\u4ed3 \u2192 \u6d77\u5916\u4ed3=0 \u4e14\u65e0\u5728\u9014\n\u5de5\u5382  \u2192 \u5168\u94fe\u8def\u4ecd\u4e0d\u8db3\u76ee\u6807, \u9700\u4e0b\u65b0\u5355\n\u65e0   \u2192 \u4e00\u5207\u6b63\u5e38"}
                  >{"\u65ad\u5728"}</th>
                  <th 
                    style={{ color: "#dc2626", cursor: "pointer", userSelect: "none" }}
                    title={"\u3010\u7f3a\u53e3\u3011= \u8fbe\u5230\u76ee\u6807\u5929\u6570(120\u5929)\u8fd8\u7f3a\u591a\u5c11\u4ef6\n\u516c\u5f0f: \u4ee5(\u76ee\u6807\u5929\u6570 - \u5168\u94fe\u8986\u76d6\u5929\u6570) \u4f5c\u4e3a\u7f3a\u53e3\u5929\u6570\n\u4e58\u4ee5\u8be5\u9636\u6bb5\u7684\u65e5\u5747\u9500\u91cf, \u52a0\u603b\u5f97\u51fa\u4ef6\u6570\n\u53ea\u8003\u8651\u73b0\u6709\u7ba1\u9053, \u4e0d\u542b\u5de5\u5382\u672a\u4e0b\u5355\u90e8\u5206\n\n\u8d1f\u6570 = \u9700\u8865\u591a\u5c11\u4ef6 (\u8d8a\u5927\u8d8a\u4e25\u91cd)\n\u2714 = \u5907\u8d27\u5145\u8db3, \u65e0\u9700\u8865\u8d27\n\n\ud83d\udd00 \u70b9\u51fb\u53ef\u6309 \u7f3a\u53e3 \u6392\u5e8f (\u8d8a\u5927\u8d8a\u4e25\u91cd)"}
                    onClick={function() { if (opSortBy === "gapQty") { setOpSortDir(opSortDir === "asc" ? "desc" : "asc"); } else { setOpSortBy("gapQty"); setOpSortDir("desc"); } }}
                  >{"\u7f3a\u53e3"}{opSortBy === "gapQty" ? (opSortDir === "asc" ? " \u25b2" : " \u25bc") : ""}</th>
                  <th style={{ color: "#0369a1" }}>{"\u8fd0\u8f93"}</th>
                  <th>{"\u9f84"}</th>
                  <th style={{ color: "#d97706" }} title={"\u6d77\u5916\u4ed3\u2192FBA \u53d1\u8d27 (\u7406\u8bba)\n\u4e0d\u53d7\u5e93\u5b58\u7ea6\u675f\u7684\u5907\u8d27\u51b3\u7b56\u91cf (UPS+LTL\u603b)\n\n\u2728\u6570\u5b57=\u7cfb\u7edf\u63a8\u8350 \u70b9\u51fb\u5e94\u7528\n\u7b97\u6cd5: \u53cc\u8865\u8d27\u6807\u51c6 (UPS\u8865\u5230" + (pipe.observeDays || 21) + "\u5929 + LTL\u8865\u5230" + (pipe.sufficientDays || 52) + "\u5929)\n\u4ec5\u9002\u7528\u4e8e \u7f8e\u56fd\u5e02\u573a SKU"}>{"\u270f\u4ed3\u53d1\u7406\u8bba"}</th>
                  <th style={{ color: "#b45309" }} title={"\u6d77\u5916\u4ed3 \u5b9e\u9645\u53ef\u53d1\u91cf (\u53d7\u5e93\u5b58\u7ea6\u675f)\n\u9f20\u6807\u60ac\u505c \u770b\u6309\u4ed3\u62c6\u5206 (BESTPURE\u4e3b/\u672a\u534a/\u4e5d\u65b9\u7b49)\n\n\u5982\u5b9e\u9645 < \u7406\u8bba \u8868\u793a \u6d77\u5916\u4ed3\u4e0d\u8db3 \u9700\u5de5\u5382\u6d77\u53d1\u8865\u8d27"}>{"\u270f\u4ed3\u53d1\u5b9e\u9645"}</th>
                  <th style={{ color: "#0369a1" }} title={"\u5de5\u5382\u2192\u6d77\u5916\u4ed3 (\u6d77\u8fd0 ~45\u5929)\n\u4ec5\u9002\u7528\u4e8e \u7f8e\u56fd\u5e02\u573a SKU\n\u573a\u666f: \u6d77\u5916\u4ed3\u4e0d\u8db3 \u9700\u4ece\u5de5\u5382\u6d77\u53d1\u8865\u8d27\n\u7b97\u6cd5: MIN(\u4ed3\u53d1\u7406\u8bba\u7f3a\u53e3, \u5de5\u5382\u53ef\u7528)"}>{"\u270f\u5382\u6d77\u53d1(\u4ed3)"}</th>
                  <th style={{ color: "#7c3aed" }} title={"\u5de5\u5382\u2192FBA \u76f4\u53d1 (\u6d77\u8fd0 ~65\u5929)\n\u4ec5\u9002\u7528\u4e8e \u52a0\u62ff\u5927/\u6b27\u6d32/\u4e2d\u4e1c \u65e0\u6d77\u5916\u4ed3SKU\n\u573a\u666f: \u8def\u8fdc \u987b\u63d0\u524d2\u4e2a\u6708\u53d1\u8d27\n\u7b97\u6cd5: \u76f4\u63a5\u6309 FBA\u7406\u8bba\u9700\u91cf - \u5728\u9014"}>{"\u270f\u5382\u76f4\u53d1FBA"}</th>
                  <th style={{ color: "#dc2626" }}>{"\u9700\u4e0b\u5355"}</th>
                  <th>{"\u270f\u5408\u540c\u53f7"}</th>
                  <th>{"\u270f\u5907\u6ce8"}</th>
                  <th>{"\u25bc"}</th>
                </tr></thead>
                <tbody>{paginated.map(function(r, i) {
                  var e = r.e; var uc = (URG[r.urgency] || {}).c || "#64748b"; var isOpen = expanded === r.id;
                  return [
                    <tr key={r.id} style={{ borderBottom: isOpen ? "none" : "1px solid " + T.bd, background: e.confirmed ? "#f0fdf4" : i % 2 === 0 ? "#fff" : T.sec }}>
                      <td><input type="checkbox" checked={selected.has(r.id)} onChange={function() { toggleSel(r.id); }} /></td>
                      <td>
                        <Chip color={uc}>{(URG[r.urgency] || {}).i}{(URG[r.urgency] || {}).l}</Chip>
                        {r.surgeAlert && <span style={{ display: "inline-block", marginLeft: 2 }}>
                          <Chip color="#dc2626">{"\ud83d\udd25\u66b4\u6da8+" + r.tl.surgePct + "%"}</Chip>
                          {(r.e.boost || 0) === 0 && <span style={{ fontSize: 8, color: "#dc2626", fontWeight: 700, marginLeft: 2 }}>{"\u26a0\u8bf7\u586bboost%"}</span>}
                        </span>}
                        {r.longAgeWarn && <Chip color="#d97706">{"\ud83d\udea7\u957f\u9f84>200\u5929 " + r.longAgeQty + "\u4ef6"}</Chip>}
                      </td>
                      <td>{e.confirmed ? <button onClick={function() { setE(r.id, "confirmed", false); }} style={{ padding: "1px 5px", borderRadius: 8, border: "1px solid #05966930", background: "#05966910", color: "#059669", fontSize: 8, fontWeight: 600, cursor: "pointer" }}>{"\u2713\u5df2\u786e\u8ba4"}</button> : <button onClick={function() { setE(r.id, "confirmed", true); }} style={{ padding: "1px 4px", borderRadius: 3, border: "1px solid " + T.bd, background: "#fff", color: T.tx3, fontSize: 8, cursor: "pointer" }}>{"\u786e\u8ba4"}</button>}</td>
                      <td><Chip color={CLS_C[r.prodClass] || "#64748b"}>{r.prodClass}</Chip></td>
                      <td style={{ fontWeight: 600, fontSize: 10, fontFamily: "monospace", whiteSpace: "nowrap" }}>{r.itemCode}</td>
                      <td style={{ fontSize: 9, color: T.tx2 }}>{r.owner}</td>
                      <td><NI value={e.targetDays || globalTarget} onChange={function(v) { setE(r.id, "targetDays", v); }} w={36} accent="#d9770640" /></td>
                      {/* === 月度6列 + 增减% === */}
                      {[0,1,2,3,4,5].map(function(mi) { 
                        var isExcel = e.fcst6mSrc && e.fcst6mSrc[mi] === "excel";
                        return <td key={mi} title={isExcel ? "\u7528\u6237\u4e0a\u4f20\u9884\u6d4b" : "\u7b97\u6cd5\u9884\u6d4b"}><NI value={e.fcst6m[mi] || 0} onChange={function(v) { setFM(r.id, mi, v); }} w={46} accent={isExcel ? "#f59e0b50" : "#2563eb30"} /></td>; 
                      })}
                      <td><input type="number" value={e.boost || 0} onChange={function(ev) { setE(r.id, "boost", Number(ev.target.value) || 0); }} style={{ width: 38, padding: "2px", borderRadius: 3, border: "1px solid " + (e.boost ? (e.boost > 0 ? "#f97316" : "#2563eb") : T.bd), fontSize: 10, fontWeight: 700, textAlign: "right", color: e.boost > 0 ? "#f97316" : e.boost < 0 ? "#2563eb" : T.tx3, background: "#fff", outline: "none" }} />{r.tl.surgeFlag && !e.boost && <div style={{ fontSize: 7, color: "#f97316" }}>{"\ud83d\udd25" + r.tl.surgePct + "%"}</div>}</td>
                      {/* === 库存现状 7列 (v0.4.7: EU/UK 合并进 FBA 列) === */}
                      {/* FBA 在库/在途 - 显示 "可售/转运/Inbound" 三段 + 详细取数逻辑tooltip */}
                      <td style={{ minWidth: 100 }}>
                        <div style={{ display: "flex", gap: 2, flexWrap: "wrap", alignItems: "center" }}>
                          {r.tl.fbaSegs.map(function(s, si) { 
                            // ⭐ 各段的取数说明 (鼠标悬停看)
                            var tipText = "";
                            if (s.n === "\u53ef\u552e") {
                              tipText = "\u53ef\u552e " + s.q + " \u4ef6\n\u2500\u2500\u2500\u2500\n\u5b9a\u4e49: \u4e9a\u9a6c\u900aFBA\u4ed3\u91cc \u5df2\u5165\u5e93+\u5df2\u4e0a\u67b6 \u80fd\u7acb\u5373\u53d1\u8d27\u7ed9\u4e70\u5bb6\u7684\u5e93\u5b58\n\nG+ API\u5b57\u6bb5: availableQuantity (warehouseType=FBA)\n\u6c47\u603b\u903b\u8f91: \u540c\u4e00SKU \u5728\u591a\u4e2aFBA\u4ed3 (US: ABE8/IND9/...) \u7684 available \u7d2f\u52a0\n\n= G+ \u770b\u677f \u300cFBA\u5728\u5e93\u300d \u6216 \u4e9a\u9a6c\u900a\u540e\u53f0 'AFN Fulfillable Quantity'";
                            } else if (s.n === "\u8f6c\u8fd0") {
                              tipText = "\u8f6c\u8fd0 " + s.q + " \u4ef6\n\u2500\u2500\u2500\u2500\n\u5b9a\u4e49: \u4e9a\u9a6c\u900a\u5185\u90e8\u4ed3\u95f4\u8c03\u62e8\u4e2d\u7684\u5e93\u5b58 (\u4ece\u4ed3A\u8f6c\u5230\u4ed3B \u8def\u4e0a)\n\nG+ API\u5b57\u6bb5: inboundQuantity (warehouseType=FBA)\n\u6c47\u603b\u903b\u8f91: \u540c\u4e00SKU \u5728\u591a\u4e2aFBA\u4ed3 \u7684 inbound \u7d2f\u52a0\n\n= G+ \u770b\u677f \u300cFBA\u8f6c\u8fd0\u300d \u6216 \u4e9a\u9a6c\u900a 'AFN Reserved Transfer'\n\u6ce8: \u662f\u4e9a\u9a6c\u900a\u4e3b\u52a8\u8c03\u62e8 \u4e0d\u662f\u6211\u4eec\u53d1\u7684\u8d27";
                            } else if (s.n === "Inbound") {
                              tipText = "Inbound " + s.q + " \u4ef6\n\u2500\u2500\u2500\u2500\n\u5b9a\u4e49: \u6211\u4eec\u53d1\u7684\u8d27\u5728 \u4e9a\u9a6c\u900a\u4ed3\u6536\u8d27\u6216\u4e0a\u67b6\u5904\u7406\u4e2d\n\nG+ API\u5b57\u6bb5: inboundReceiving + inboundWorking (warehouseType=FBA)\n  \u00b7 inboundReceiving: \u4e9a\u9a6c\u900a\u6536\u8d27\u4e2d (\u8d27\u5230FBA\u4ed3\u4f46\u8fd8\u672a\u626b\u7801)\n  \u00b7 inboundWorking: \u626b\u7801\u4e2d / \u4e0a\u67b6\u4e2d\n\u6c47\u603b\u903b\u8f91: \u540c\u4e00SKU \u5728\u591a\u4e2aFBA\u4ed3 \u4e24\u8005\u7d2f\u52a0\n\n= G+ \u770b\u677f \u300cFBA Inbound\u300d \u6216 \u4e9a\u9a6c\u900a 'AFN Inbound Working/Receiving'";
                            }
                            return <span key={si} title={tipText} style={{ padding: "1px 3px", borderRadius: 3, background: s.c + "10", fontSize: 8, fontWeight: 600, color: s.c, cursor: "help" }}>{s.n + s.q}</span>; 
                          })}
                          {/* 在库总 (含预留) - 仅当跟可售不同时显示 */}
                          {(function() {
                            var bd = r.fbaInvBreakdown;
                            if (!bd || bd.onHandQty == null) return null;
                            var diff = (bd.onHandQty || 0) - (bd.availableQty || 0);
                            if (diff <= 0) return null;  // 没有预留差异 不显示
                            var tip = "\u53ef\u552e: " + bd.availableQty +
                              "\n\u9884\u7559\u8f6c\u8fd0: " + (bd.reservedTransfers || 0) +
                              "\n\u9884\u7559\u5904\u7406: " + (bd.reservedProcessing || 0) +
                              "\n\u9884\u7559\u5ba2\u6237\u8ba2\u5355: " + (bd.reservedCustomerorders || 0) +
                              "\n\u4e0d\u53ef\u552e: " + (bd.unsellable || 0) +
                              "\n\u2500\u2500\u2500" +
                              "\n\u5728\u5e93\u603b: " + bd.onHandQty;
                            return <span title={tip} style={{ fontSize: 7, color: "#94a3b8", fontWeight: 500, whiteSpace: "nowrap" }}>{"/" + bd.onHandQty}</span>;
                          })()}
                        </div>
                        {/* 健康度标签(右下角小字) */}
                        {r.fbaInvBreakdown && r.fbaInvBreakdown.healthStatus && (function() {
                          var hs = r.fbaInvBreakdown.healthStatus;
                          var hc = hs.indexOf("Low") >= 0 ? "#dc2626" : hs.indexOf("Excess") >= 0 ? "#d97706" : hs.indexOf("Healthy") >= 0 ? "#059669" : "#94a3b8";
                          var ht = hs.indexOf("Low") >= 0 ? "\u4f4e" : hs.indexOf("Excess") >= 0 ? "\u8d85" : hs.indexOf("Healthy") >= 0 ? "\u5065" : "?";
                          return <div title={"\u4e9a\u9a6c\u900a\u5065\u5eb7\u5ea6: " + hs + " (\u5efa\u8bae\u6700\u4f4e\u5e93\u5b58: " + (r.fbaInvBreakdown.fbaMinLevel || 0) + ")"} style={{ fontSize: 7, color: hc, fontWeight: 600 }}>{ht}</div>;
                        })()}
                        {/* ⭐ v0.4.7: EU/UK 拆分子行 (仅 EU 站 SKU 显示, 在 FBA 列内) */}
                        {(function() {
                          var euWh = r.fbaByEuWh || {};
                          var keys = Object.keys(euWh).filter(function(k) {
                            var v = euWh[k] || {};
                            return (v.a || 0) + (v.t || 0) + (v.i || 0) > 0;
                          });
                          if (keys.length === 0) return null;  // 非 EU SKU 不显示
                          // 排序: EU(欧盟泛仓), UK
                          var COUNTRY_ORDER = { "EU": 0, "UK": 1, "GB": 1, "DE": 2, "FR": 3, "IT": 4, "ES": 5 };
                          keys.sort(function(a, b) {
                            var ca = (euWh[a].country || "").toUpperCase();
                            var cb = (euWh[b].country || "").toUpperCase();
                            return (COUNTRY_ORDER[ca] || 99) - (COUNTRY_ORDER[cb] || 99);
                          });
                          var COUNTRY_COLOR = { "EU": "#7c3aed", "UK": "#dc2626", "GB": "#dc2626", "DE": "#000000", "FR": "#1e40af", "IT": "#059669", "ES": "#d97706" };
                          return (
                            <div style={{ marginTop: 2, paddingTop: 2, borderTop: "1px dashed " + T.bd, display: "flex", flexDirection: "column", gap: 1 }}>
                              {keys.map(function(k) {
                                var v = euWh[k];
                                var ct = (v.country || "").toUpperCase();
                                var color = COUNTRY_COLOR[ct] || "#0284c7";
                                var shortLabel = ct || k.split(":").pop().split("_")[0];
                                var tip = k + "\n\u53ef\u552e: " + (v.a || 0) + "\n\u8f6c\u8fd0: " + (v.t || 0) + "\n\u5165\u5e93\u4e2d: " + (v.i || 0);
                                return (
                                  <span key={k} title={tip} style={{ fontSize: 8, color: color, fontWeight: 500, whiteSpace: "nowrap" }}>
                                    {"\u2514 " + shortLabel + " \u53ef\u552e" + (v.a || 0) + " \u8f6c\u8fd0" + (v.t || 0) + " \u5165" + (v.i || 0)}
                                  </span>
                                );
                              })}
                            </div>
                          );
                        })()}
                      </td>
                      {/* 海外仓⇒FBA */}
                      <td style={{ minWidth: 120 }}><div style={{ display: "flex", gap: 2, flexWrap: "wrap" }}>{r.tl.ow2fbaBatches.map(function(b, bi) {
                        var daysLeft = diffD(snapDate, b.arriveDate);
                        var isArr = daysLeft <= 0;
                        var method = (b.method || b.from || "").indexOf("UPS") >= 0 ? "\u2708" : (b.method || b.from || "").indexOf("LTL") >= 0 ? "\ud83d\ude9b" : "\ud83d\udea2";
                        var bgC = isArr ? "#64748b10" : daysLeft < 14 ? "#05966910" : daysLeft < 40 ? "#3b82f610" : "#d9770610";
                        var txC = isArr ? "#64748b" : daysLeft < 14 ? "#059669" : daysLeft < 40 ? "#3b82f6" : "#d97706";
                        // 状态短标 (G+ 调拨单 statusName: 已发货/在途/审核通过/入库中)
                        var stShort = "";
                        if (b.status) {
                          if (b.status.indexOf("\u5728\u9014") >= 0) stShort = "\u9014"; // 在途→途
                          else if (b.status.indexOf("\u5df2\u53d1") >= 0 || b.status.indexOf("\u51fa\u8fd0") >= 0) stShort = "\u53d1"; // 已发→发
                          else if (b.status.indexOf("\u5165\u5e93") >= 0) stShort = "\u5165"; // 入库中→入
                          else if (b.status.indexOf("\u5ba1\u6838") >= 0 || b.status.indexOf("approve") >= 0 || b.status.indexOf("\u901a\u8fc7") >= 0) stShort = "\u6279"; // 已批准→批
                          else if (b.status.indexOf("\u5230\u8fbe") >= 0 || b.status.indexOf("\u5b8c\u6210") >= 0) stShort = "\u5230"; // 已到达→到
                        }
                        return <span key={bi} title={(b.status || "") + " " + (b.contractNo || "") + (b.arriveSource === "real" ? " [G+\u771f\u5b9e\u5230\u8d27\u65e5]" : " [\u4f30\u7b97]")} style={{ padding: "1px 3px", borderRadius: 3, background: bgC, fontSize: 7, color: txC, border: b.arriveSource === "real" ? "1px solid " + txC + "60" : "none" }}>{method + b.qty + (stShort ? " " + stShort : "") + (isArr ? "\u2713" : "~" + daysLeft + "\u5929") + (b.arriveSource === "real" ? "*" : "")}</span>;
                      })}{r.tl.ow2fbaBatches.length === 0 && <span style={{ fontSize: 8, color: T.tx3 }}>{"\u2014"}</span>}</div></td>
                      {/* 海外仓(多仓) - 只显示 kind="ow", transit 单独成列 */}
                      <td style={{ minWidth: 110 }}><div style={{ display: "flex", gap: 2, flexWrap: "wrap" }}>{r.tl.owDetail.filter(function(w) { return w.kind !== "transit"; }).map(function(w, wi) { 
                        var label = w.name.substring(0, 3) + w.qty;
                        if (w.incoming && w.incoming > 0) label += "+" + w.incoming + "\u2192"; // +50→ 表示有50在途到达此仓
                        var tip = w.name + " \u5e93\u5b58: " + w.qty + (w.incoming ? " | \u5728\u9014\u5230\u8fbe: " + w.incoming : "");
                        return <span key={wi} title={tip} style={{ padding: "1px 3px", borderRadius: 3, background: w.color + "10", fontSize: 7, color: w.color, fontWeight: 600 }}>{label}</span>; 
                      })}{r.tl.owDetail.filter(function(w) { return w.kind !== "transit"; }).length === 0 && <span style={{ fontSize: 8, color: T.tx3 }}>{"\u2014"}</span>}</div></td>
                      {/* ⭐ 中转仓 (报关收货人/转运仓) - 灰色斜体, 不计入周转 */}
                      <td style={{ minWidth: 90 }}><div style={{ display: "flex", gap: 2, flexWrap: "wrap" }}>{r.tl.owDetail.filter(function(w) { return w.kind === "transit"; }).map(function(w, wi) { 
                        var label = w.name.substring(0, 3) + w.qty;
                        var tip = "[\u4e2d\u8f6c\u4ed3] " + w.name + " \u5e93\u5b58: " + w.qty + " (\u4e0d\u8ba1\u5165\u5468\u8f6c\u5206\u6bcd)";
                        return <span key={wi} title={tip} style={{ padding: "1px 3px", borderRadius: 3, background: "#94a3b810", fontSize: 7, color: "#94a3b8", fontWeight: 400, fontStyle: "italic", border: "1px dashed #94a3b840" }}>{label}</span>; 
                      })}{r.tl.owDetail.filter(function(w) { return w.kind === "transit"; }).length === 0 && <span style={{ fontSize: 8, color: T.tx3 }}>{"\u2014"}</span>}</div></td>
                      {/* 国内直发FBA - dom2fba 调拨批次 + dom2fbaTransit 中转仓库存 */}
                      <td style={{ minWidth: 100 }}><div style={{ display: "flex", gap: 2, flexWrap: "wrap" }}>
                        {/* ⭐ v0.4.6: 中转仓库存 (transit_dom2fba 类型仓 - 国内直发FBA 在途) */}
                        {r.dom2fbaTransitByName && Object.keys(r.dom2fbaTransitByName).filter(function(k) { return r.dom2fbaTransitByName[k] > 0; }).map(function(whName, wi) {
                          var qty = r.dom2fbaTransitByName[whName];
                          var shortLabel = whName.indexOf("HK") >= 0 ? "HK\u4e2d\u8f6c" : whName.indexOf("CA") >= 0 ? "CA\u4e2d\u8f6c" : whName.substring(0, 4);
                          return <span key={"d2ft-" + wi} title={whName + " \u56fd\u5185\u76f4\u53d1FBA \u4e2d\u8f6c\u4ed3\u5e93\u5b58: " + qty} style={{ padding: "1px 3px", borderRadius: 3, background: "#0891b215", fontSize: 7, color: "#0891b2", fontWeight: 600 }}>{"\ud83d\udce6" + shortLabel + qty}</span>;
                        })}
                        {/* dom2fba 调拨批次 (G+ transfer 接口) */}
                        {r.tl.dom2fbaBatches.map(function(b, bi) {
                        var eff = b.effArriveDate || b.arriveDate;
                        var dLeft = eff ? diffD(snapDate, eff) : 999;
                        var isArr = dLeft <= 0;
                        var bgC = isArr ? "#64748b10" : dLeft < 30 ? "#0891b210" : "#d9770610";
                        var txC = isArr ? "#64748b" : dLeft < 30 ? "#0891b2" : "#d97706";
                        var stShort = "";
                        if (b.status) {
                          if (b.status.indexOf("\u5728\u9014") >= 0) stShort = "\u9014";
                          else if (b.status.indexOf("\u5df2\u53d1") >= 0 || b.status.indexOf("\u51fa\u8fd0") >= 0) stShort = "\u53d1";
                          else if (b.status.indexOf("\u5165\u5e93") >= 0) stShort = "\u5165";
                          else if (b.status.indexOf("\u5ba1\u6838") >= 0 || b.status.indexOf("\u901a\u8fc7") >= 0) stShort = "\u6279";
                          else if (b.status.indexOf("\u5230\u8fbe") >= 0 || b.status.indexOf("\u5b8c\u6210") >= 0) stShort = "\u5230";
                        }
                        return <span key={bi} title={(b.status || "") + " " + (b.contractNo || "") + (b.arriveSource === "real" ? " [G+\u771f\u5b9e\u5230\u8d27\u65e5]" : " [\u4f30\u7b97]")} style={{ padding: "1px 3px", borderRadius: 3, background: bgC, fontSize: 7, color: txC, border: b.arriveSource === "real" ? "1px solid " + txC + "60" : "none" }}>{"\ud83d\udea2" + b.qty + (stShort ? " " + stShort : "") + (isArr ? "\u2713" : "~" + dLeft + "\u5929") + (b.arriveSource === "real" ? "*" : "")}</span>;
                      })}
                        {/* 两源都为空才显示 "—" */}
                        {r.tl.dom2fbaBatches.length === 0 && (!r.dom2fbaTransitByName || Object.keys(r.dom2fbaTransitByName).filter(function(k) { return r.dom2fbaTransitByName[k] > 0; }).length === 0) && <span style={{ fontSize: 8, color: T.tx3 }}>{"\u2014"}</span>}
                      </div></td>
                      {/* 国内⇒海外仓在途 */}
                      <td style={{ minWidth: 120 }}><div style={{ display: "flex", gap: 2, flexWrap: "wrap" }}>{r.tl.dom2owBatches.map(function(b, bi) {
                        var dLeft = diffD(snapDate, b.arriveDate);
                        var isFac = b.from === "\u5de5\u5382\u5e93\u5b58" || b.from === "\u5728\u5236" || b.from === "\u4e2d\u8fdc\u9884\u7ea6";
                        var label = isFac ? b.from.substring(0, 2) : b.from.substring(0, 3);
                        var bgC = dLeft <= 0 ? "#05966910" : dLeft < 20 ? "#d9770610" : "#dc262610";
                        var txC = dLeft <= 0 ? "#059669" : dLeft < 20 ? "#d97706" : "#dc2626";
                        var stShort = "";
                        if (b.status) {
                          if (b.status.indexOf("\u5728\u9014") >= 0) stShort = "\u9014";
                          else if (b.status.indexOf("\u5df2\u53d1") >= 0 || b.status.indexOf("\u51fa\u8fd0") >= 0) stShort = "\u53d1";
                          else if (b.status.indexOf("\u5165\u5e93") >= 0) stShort = "\u5165";
                          else if (b.status.indexOf("\u5ba1\u6838") >= 0 || b.status.indexOf("\u901a\u8fc7") >= 0) stShort = "\u6279";
                        }
                        return <span key={bi} title={(b.status || "") + " " + (b.contractNo || "") + (b.arriveSource === "real" ? " [G+\u771f\u5b9e\u5230\u8d27\u65e5]" : " [\u4f30\u7b97]")} style={{ padding: "1px 3px", borderRadius: 3, background: bgC, fontSize: 7, color: txC, border: b.arriveSource === "real" ? "1px solid " + txC + "60" : "none" }}>{label + b.qty + (stShort ? " " + stShort : "") + (dLeft <= 0 ? "\u53ef\u53d1" : "~" + dLeft + "\u5929") + (b.arriveSource === "real" ? "*" : "")}</span>;
                      })}{r.tl.dom2owBatches.length === 0 && <span style={{ fontSize: 8, color: T.tx3 }}>{"\u2014"}</span>}</div></td>
                      {/* 工厂(facRem) */}
                      <td style={{ textAlign: "right", color: "#dc2626", fontWeight: 600 }}>{r.facRem.toLocaleString()}</td>
                      {/* === 周转天数 2列 (3口径堆叠 7/15/30) === */}
                      {/* FBA周转: 7d/15d/30d */}
                      <td style={{ fontSize: 8, lineHeight: 1.15, padding: "1px 3px", minWidth: 52 }}>
                        {[["7", r.turnover && r.turnover.fba7], ["15", r.turnover && r.turnover.fba15], ["30", r.turnover && r.turnover.fba30]].map(function(pair, pi) {
                          var lbl = pair[0]; var v = pair[1];
                          // 显示规则: -1=∞ / 0=- / <1取一位小数 / >999转K
                          var disp;
                          if (v == null) disp = "-";
                          else if (v < 0) disp = "\u221e";
                          else if (v === 0) disp = "0";
                          else if (v < 1) disp = (Math.round(v * 10) / 10).toString();
                          else if (v >= 999) disp = (v / 1000).toFixed(1) + "K";
                          else disp = Math.round(v).toString();
                          // 颜色: <30红 / 30-60黄 / 60-120绿 / >120灰(过剩)
                          var color;
                          if (v == null || v < 0) color = "#94a3b8";
                          else if (v < 30) color = "#dc2626";
                          else if (v < 60) color = "#d97706";
                          else if (v < 120) color = "#059669";
                          else color = "#94a3b8";
                          return <div key={pi} style={{ color: color, fontWeight: 600, display: "flex", justifyContent: "space-between", gap: 4 }}>
                            <span style={{ color: "#94a3b8", fontSize: 7 }}>{lbl}d</span>
                            <span>{disp}</span>
                          </div>;
                        })}
                      </td>
                      {/* 全链周转: 7d/15d/30d */}
                      <td style={{ fontSize: 8, lineHeight: 1.15, padding: "1px 3px", minWidth: 52 }}>
                        {[["7", r.turnover && r.turnover.all7], ["15", r.turnover && r.turnover.all15], ["30", r.turnover && r.turnover.all30]].map(function(pair, pi) {
                          var lbl = pair[0]; var v = pair[1];
                          var disp;
                          if (v == null) disp = "-";
                          else if (v < 0) disp = "\u221e";
                          else if (v === 0) disp = "0";
                          else if (v < 1) disp = (Math.round(v * 10) / 10).toString();
                          else if (v >= 999) disp = (v / 1000).toFixed(1) + "K";
                          else disp = Math.round(v).toString();
                          // 全链阈值不同: <60红 / 60-120黄 / 120-300绿 / >300灰
                          var color;
                          if (v == null || v < 0) color = "#94a3b8";
                          else if (v < 60) color = "#dc2626";
                          else if (v < 120) color = "#d97706";
                          else if (v < 300) color = "#059669";
                          else color = "#94a3b8";
                          return <div key={pi} style={{ color: color, fontWeight: 600, display: "flex", justifyContent: "space-between", gap: 4 }}>
                            <span style={{ color: "#94a3b8", fontSize: 7 }}>{lbl}d</span>
                            <span>{disp}</span>
                          </div>;
                        })}
                      </td>
                      {/* === 决策结果 === */}
                      <td style={{ textAlign: "center", fontWeight: 700, fontSize: 9, color: r.tl.fbaDays < pipe.ltlWarn ? "#dc2626" : T.tx2 }}>{r.tl.fbaOutDate}</td>
                      <td style={{ textAlign: "center", fontSize: 9, color: T.tx3 }}>{r.tl.allOutDate}</td>
                      <td><Chip color={r.tl.bottleneck ? "#dc2626" : "#059669"}>{r.tl.bottleneck ? r.tl.bottleneck.phase : "\u65e0"}</Chip></td>
                      <td style={{ textAlign: "right", fontWeight: 700, color: r.tl.gapQty > 0 ? "#dc2626" : "#059669", fontSize: 10 }}>{r.tl.gapQty > 0 ? "-" + r.tl.gapQty : "\u2714"}</td>
                      <td>{r.tl.recShip === "ups" ? <Chip color="#7c3aed">{"\u2708UPS"}</Chip> : r.tl.recShip === "ltl" ? <Chip color="#d97706">{"\ud83d\ude9bLTL"}</Chip> : <Chip color="#0369a1">{"\ud83d\udea2\u6d77\u8fd0"}</Chip>}</td>
                      <td style={{ width: 36 }}><AgeBar b={r.ageBands} t={r.ageT} /></td>
                      {/* ✏仓发理论 - 海外仓→FBA UPS+LTL 不受库存约束 */}
                      <td>
                        {isUSMarket(r) ? (
                          <SuggestNI 
                            value={e.shipOW} 
                            suggest={(r.tl && (r.tl.rec_ups37_box || 0) + (r.tl.rec_ltl68_box || 0)) || 0}
                            suggestReason={r.tl ? buildShipReason(r.tl, "theory", null, pipe) : ""}
                            onChange={function(v) { setE(r.id, "shipOW", v); }} 
                            w={44} 
                            accent="#d9770640" 
                          />
                        ) : <span style={{ fontSize: 8, color: "#94a3b8" }} title="\u975e\u7f8e\u56fd\u5e02\u573a SKU \u65e0\u6d77\u5916\u4ed3 \u4e0d\u9002\u7528">{"\u2014"}</span>}
                        {r.tl && r.tl.replZone && isUSMarket(r) && (
                          <div style={{ fontSize: 7, marginTop: 1, color: r.tl.replZone === "urgent" ? "#dc2626" : r.tl.replZone === "observe" ? "#d97706" : r.tl.replZone === "sufficient" ? "#059669" : "#94a3b8", fontWeight: 600 }} title={r.tl.replZone === "urgent" ? "\u7d27\u6025\u533a (FBA<" + (pipe.urgentDays || 14) + "\u5929) - UPS+LTL\u540c\u53d1" : r.tl.replZone === "observe" ? "\u89c2\u5bdf\u533a (" + (pipe.urgentDays || 14) + "-" + (pipe.observeDays || 37) + "\u5929) - \u53ea\u53d1LTL" : r.tl.replZone === "sufficient" ? "\u5145\u8db3\u533a (" + (pipe.observeDays || 37) + "-" + (pipe.sufficientDays || 68) + "\u5929) - \u50a8\u5907LTL" : "\u5197\u4f59\u533a (>" + (pipe.sufficientDays || 68) + "\u5929) - \u4e0d\u53d1"}>
                            {r.tl.replZone === "urgent" ? "\ud83d\udd34\u7d27" : r.tl.replZone === "observe" ? "\ud83d\udfe1\u89c2" : r.tl.replZone === "sufficient" ? "\ud83d\udfe2\u5145" : "\u26aa\u5197"}
                          </div>
                        )}
                      </td>
                      {/* ✏仓发实际 - 海外仓→FBA 受库存约束 + 按仓拆分 tooltip - 用户可编辑 */}
                      <td>
                        {isUSMarket(r) ? (
                          <SuggestNI 
                            value={e.shipOWActual || 0}
                            suggest={r.tl ? ((r.tl.rec_ups37_actual || 0) + (r.tl.rec_ltl68_actual || 0)) : 0}
                            suggestReason={r.tl ? buildShipReason(r.tl, "actual", r.tl.owDetail || [], pipe) : ""}
                            onChange={function(v) { setE(r.id, "shipOWActual", v); }} 
                            w={44} 
                            accent="#b4530940" 
                          />
                        ) : <span style={{ fontSize: 8, color: "#94a3b8" }}>{"\u2014"}</span>}
                        {r.tl && (r.tl.ups_shortage > 0 || r.tl.ltl_shortage > 0) && isUSMarket(r) && (
                          <div style={{ fontSize: 7, color: "#dc2626", fontWeight: 600 }} title={"\u6d77\u5916\u4ed3\u4e0d\u8db3 \u7f3a\u53e3\u5171" + (r.tl.ups_shortage + r.tl.ltl_shortage) + "\u4ef6\n\u9700\u7b49\u5728\u5236/\u5de5\u5382/\u6d77\u8fd0\u8865\u8d27"}>
                            {"\u26a0" + (r.tl.ups_shortage + r.tl.ltl_shortage)}
                          </div>
                        )}
                      </td>
                      {/* ✏厂海发(仓) - 工厂→海外仓 海运 ~45天 仅美国 */}
                      <td>
                        {isUSMarket(r) ? (
                          <SuggestNI 
                            value={e.shipFac} 
                            suggest={r.tl ? Math.min((r.tl.ups_shortage || 0) + (r.tl.ltl_shortage || 0), (r.facRem || 0) + (r.inPTot || 0)) : 0}
                            suggestReason={r.tl ? ("\ud83d\udea2 \u5de5\u5382\u6d77\u53d1\u6d77\u5916\u4ed3 (\u6d77\u8fd0 ~45\u5929)\n\u573a\u666f: \u7f8e\u56fd\u5e02\u573a \u6d77\u5916\u4ed3\u4e0d\u8db3 \u9700\u4ece\u5de5\u5382\u8865\u8d27\n\n\u4ed3\u53d1\u7406\u8bba = " + ((r.tl.rec_ups37_box || 0) + (r.tl.rec_ltl68_box || 0)) + "\n\u4ed3\u53d1\u5b9e\u9645 = " + ((r.tl.rec_ups37_actual || 0) + (r.tl.rec_ltl68_actual || 0)) + "\n\u7f3a\u53e3(=\u9700\u5382\u53d1\u8865) = " + ((r.tl.ups_shortage || 0) + (r.tl.ltl_shortage || 0)) + "\u4ef6\n\u5de5\u5382\u53ef\u7528 = " + (r.facRem || 0) + " (\u5e93\u5b58) + " + (r.inPTot || 0) + " (\u5728\u5236)\n\u5efa\u8bae = MIN(\u7f3a\u53e3, \u5de5\u5382\u53ef\u7528)") : ""}
                            onChange={function(v) { setE(r.id, "shipFac", v); }} 
                            w={44} 
                            accent="#0369a140" 
                          />
                        ) : <span style={{ fontSize: 8, color: "#94a3b8" }} title="\u975e\u7f8e\u56fd\u5e02\u573a \u4e0d\u9700\u5382\u53d1\u4ed3">{"\u2014"}</span>}
                      </td>
                      {/* ✏厂直发FBA - 工厂→FBA 海运 ~65天 仅 CA/EU/中东 等无海外仓市场 */}
                      <td>
                        {isDirectFBAMarket(r) ? (
                          <SuggestNI 
                            value={e.shipFacAGL || 0} 
                            suggest={(function() {
                              // 直发FBA: 没海外仓 - 直接看 FBA 60天理论需要量 - 现库存 - 在途
                              if (!r.tl) return 0;
                              var d30 = r.tl.avgD || 0;
                              if (d30 <= 0) return 0;
                              var fbaTarget = 90 * d30; // 给3个月备货 (因为65天到货 必须提前)
                              var fbaNow = (r.fbaA || 0) + (r.fbaT || 0) + (r.fbaI || 0);
                              var dom2fbaInTransit = ((r.tl.dom2fbaBatches || []).reduce(function(a, b) { return a + b.qty; }, 0));
                              var gap = Math.max(0, fbaTarget - fbaNow - dom2fbaInTransit);
                              var facAvail = (r.facRem || 0) + (r.inPTot || 0);
                              var sug = Math.min(gap, facAvail);
                              var bq = r.boxQty || 1;
                              return bq > 1 ? Math.ceil(sug / bq) * bq : sug;
                            })()}
                            suggestReason={(function() {
                              if (!r.tl) return "";
                              var d30 = r.tl.avgD || 0;
                              var fbaTarget = 90 * d30;
                              var fbaNow = (r.fbaA || 0) + (r.fbaT || 0) + (r.fbaI || 0);
                              var dom2fbaInTransit = ((r.tl.dom2fbaBatches || []).reduce(function(a, b) { return a + b.qty; }, 0));
                              var gap = Math.max(0, fbaTarget - fbaNow - dom2fbaInTransit);
                              return "\ud83d\udea2 \u5de5\u5382\u76f4\u53d1FBA (\u6d77\u8fd0 ~65\u5929)\n\u9002\u7528: " + (r.marketplace || "?") + " \u65e0\u6d77\u5916\u4ed3 \u8def\u8fdc\n\u9700\u63d0\u524d2\u4e2a\u6708\u5907\u8d27\n\nFBA\u76ee\u6807 90\u5929 = " + Math.round(fbaTarget) + "\u4ef6\nFBA\u73b0\u6709 = " + fbaNow + "\u4ef6\n\u56fd\u5185\u53d1FBA\u5728\u9014 = " + Math.round(dom2fbaInTransit) + "\u4ef6\n\u7f3a\u53e3 = " + Math.round(gap) + "\u4ef6\n\u5de5\u5382\u53ef\u7528 = " + (r.facRem || 0) + "+" + (r.inPTot || 0) + "\n\u5efa\u8bae = MIN(\u7f3a\u53e3, \u5de5\u5382\u53ef\u7528) \u4e0a\u53d6\u6574\u7bb1";
                            })()}
                            onChange={function(v) { setE(r.id, "shipFacAGL", v); }} 
                            w={44} 
                            accent="#7c3aed40" 
                          />
                        ) : <span style={{ fontSize: 8, color: "#94a3b8" }} title="\u7f8e\u56fd\u5e02\u573a\u8d70\u6d77\u5916\u4ed3 \u4e0d\u76f4\u53d1FBA">{"\u2014"}</span>}
                      </td>
                      <td style={{ textAlign: "right", fontWeight: 700, color: r.needOrder > 0 ? "#dc2626" : "#059669" }}>{r.needOrder > 0 ? r.needOrder.toLocaleString() : "\u2014"}</td>
                      <td><input type="text" value={e.orderNo || ""} onChange={function(ev) { setE(r.id, "orderNo", ev.target.value); }} placeholder="G+..." style={{ width: 55, padding: "2px 3px", borderRadius: 3, border: "1px solid " + T.bd, fontSize: 9, outline: "none" }} /></td>
                      <td><input type="text" value={e.note || ""} onChange={function(ev) { setE(r.id, "note", ev.target.value); }} placeholder="\u5907\u6ce8" style={{ width: 60, padding: "2px 3px", borderRadius: 3, border: "1px solid " + T.bd, fontSize: 9, outline: "none" }} /></td>
                      <td><button onClick={function() { setExpanded(isOpen ? null : r.id); }} style={{ padding: "1px 4px", borderRadius: 3, border: "1px solid " + T.bd, background: isOpen ? T.sec : "#fff", color: T.tx3, fontSize: 9, cursor: "pointer" }}>{isOpen ? "\u25b2" : "\u25bc"}</button></td>
                    </tr>,
                    isOpen && <tr key={r.id + "_d"}><td colSpan={99} style={{ padding: "0 6px 10px", background: T.sec }}>
                      {/* v0.7.5: Sticky 顶栏 - 展开行始终能看到当前 SKU 标识 */}
                      {/* v0.7.6: 改为面包屑导航 + SKU 编码点击复制 */}
                      <div style={{
                        position: "sticky",
                        top: 0,
                        zIndex: 10,
                        padding: "6px 10px",
                        background: "linear-gradient(to right, #1e40af, #2563eb)",
                        borderRadius: "6px 6px 0 0",
                        marginTop: 3,
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        boxShadow: "0 2px 4px rgba(0,0,0,0.1)",
                        flexWrap: "wrap"
                      }}>
                        {/* 面包屑路径: 运营 → SKU */}
                        <span style={{ fontSize: 10, color: "#bfdbfe" }}>{"\ud83d\udcca \u8fd0\u8425"}</span>
                        <span style={{ fontSize: 10, color: "#93c5fd" }}>{"\u203a"}</span>
                        <span style={{ fontSize: 10, color: "#bfdbfe" }}>{r.prodClass}</span>
                        <span style={{ fontSize: 10, color: "#93c5fd" }}>{"\u203a"}</span>
                        <span style={{
                          fontSize: 9,
                          fontWeight: 700,
                          padding: "2px 6px",
                          borderRadius: 3,
                          background: (URG[r.urgency] || {}).c || "#64748b",
                          color: "#fff"
                        }}>
                          {(URG[r.urgency] || {}).i}{(URG[r.urgency] || {}).l}
                        </span>
                        {/* SKU 编码 - 点击复制 */}
                        <span 
                          style={{ 
                            fontSize: 13, 
                            fontWeight: 700, 
                            color: "#fff", 
                            fontFamily: "monospace", 
                            letterSpacing: 0.5,
                            cursor: "pointer",
                            padding: "2px 6px",
                            borderRadius: 3,
                            background: "rgba(255,255,255,0.1)",
                            userSelect: "all"
                          }}
                          title={"\u70b9\u51fb\u590d\u5236 SKU \u7f16\u7801\u5230\u526a\u8d34\u677f"}
                          onClick={function() {
                            navigator.clipboard.writeText(r.itemCode).then(function() {
                              // 临时显示复制成功 - 用 alert 避免引入额外 state
                              var el = document.createElement("div");
                              el.style.cssText = "position:fixed;top:60px;right:20px;background:#059669;color:#fff;padding:8px 16px;border-radius:6px;font-size:13px;font-weight:600;z-index:99999;box-shadow:0 4px 12px rgba(0,0,0,0.15)";
                              el.textContent = "\u2713 \u5df2\u590d\u5236: " + r.itemCode;
                              document.body.appendChild(el);
                              setTimeout(function() { el.remove(); }, 1500);
                            }).catch(function() {});
                          }}
                        >
                          {r.itemCode}
                          <span style={{ fontSize: 10, marginLeft: 4, opacity: 0.7 }}>{"\ud83d\udccb"}</span>
                        </span>
                        {r.asin && <span style={{ fontSize: 10, color: "#dbeafe", fontFamily: "monospace" }}>
                          {"ASIN: " + r.asin}
                        </span>}
                        <span style={{ fontSize: 10, color: "#dbeafe" }}>
                          {"\u4eba: " + r.owner}
                        </span>
                        <span style={{ flex: 1 }}></span>
                        {/* 关键指标 - 一目了然 */}
                        <span style={{ fontSize: 10, color: "#fff", fontWeight: 600 }} title={"FBA \u9884\u8ba1\u8017\u5c3d\u65e5"}>
                          {"FBA\u65ad: "}<span style={{ color: r.tl.fbaDays < pipe.ltlWarn ? "#fecaca" : "#bbf7d0" }}>{r.tl.fbaOutDate}</span>
                        </span>
                        <span style={{ color: "#3b82f6" }}>|</span>
                        <span style={{ fontSize: 10, color: "#fff", fontWeight: 600 }} title={"\u5168\u94fe\u4eff\u771f\u8986\u76d6\u5929\u6570 vs \u76ee\u6807"}>
                          {"\u8986\u76d6: "}
                          <span style={{ color: r.tl.totalCov >= (e.targetDays || globalTarget) ? "#bbf7d0" : "#fecaca" }}>
                            {r.tl.totalCov + "/" + (e.targetDays || globalTarget) + "\u5929"}
                          </span>
                        </span>
                        <span style={{ color: "#3b82f6" }}>|</span>
                        <span style={{ fontSize: 10, color: "#fff", fontWeight: 600 }} title={"\u5168\u94fe\u8def\u7f3a\u53e3\u4ef6\u6570"}>
                          {"\u7f3a\u53e3: "}
                          <span style={{ color: r.tl.gapQty > 0 ? "#fecaca" : "#bbf7d0", fontWeight: 700 }}>
                            {r.tl.gapQty > 0 ? "-" + r.tl.gapQty + "\u4ef6" : "\u2714 \u8db3"}
                          </span>
                        </span>
                        <button
                          onClick={function() {
                            // v0.7.6: 一键折叠/展开所有子区域
                            var keys = ["owBatches", "ow2fba", "dom2fba", "dom2ow"];
                            var allCollapsed = keys.every(function(k) { return collapsedSections[r.id + "|" + k]; });
                            setCollapsedSections(function(p) {
                              var n = Object.assign({}, p);
                              keys.forEach(function(k) { n[r.id + "|" + k] = !allCollapsed; });
                              return n;
                            });
                          }}
                          style={{
                            padding: "2px 8px",
                            borderRadius: 4,
                            border: "1px solid rgba(255,255,255,0.3)",
                            background: "rgba(255,255,255,0.1)",
                            color: "#fff",
                            fontSize: 10,
                            cursor: "pointer",
                            fontWeight: 600
                          }}
                          title={"\u4e00\u952e\u6298\u53e0/\u5c55\u5f00\u6240\u6709\u5b50\u533a\u57df (\u6279\u6b21/\u884c\u52a8\u5efa\u8bae)"}
                        >{"\u29c9 \u6298\u53e0\u6240\u6709"}</button>
                        <button
                          onClick={function() { setExpanded(null); }}
                          style={{
                            padding: "2px 8px",
                            borderRadius: 4,
                            border: "1px solid rgba(255,255,255,0.3)",
                            background: "rgba(255,255,255,0.1)",
                            color: "#fff",
                            fontSize: 10,
                            cursor: "pointer",
                            fontWeight: 600
                          }}
                          title={"\u6536\u8d77\u8be6\u60c5"}
                        >{"\u2715 \u6536\u8d77"}</button>
                      </div>
                      {/* Timeline info */}
                      <div style={{ padding: "6px 8px", background: "#fff", borderRadius: 6, border: "1px solid " + T.bd, marginTop: 3, marginBottom: 5 }}>
                        <div style={{ fontSize: 9, fontWeight: 700, color: T.tx2, marginBottom: 3 }}>
                          <span style={{ background: "#d9770620", color: "#92400e", padding: "1px 5px", borderRadius: 3, marginRight: 4 }}>{"\ud83c\udfaf\u76ee\u6807" + (e.targetDays || globalTarget) + "\u5929"}</span>
                          {"\u8fd1\u534a\u5e74: " + (e.last6 || []).map(function(v) { return v.toFixed(0); }).join("\u2192") + " | \u8d8b\u52bf" + ((e.avgTrend - 1) * 100).toFixed(0) + "%/\u6708 | \u672a\u67e56\u6708: " + r.tl.mf.map(function(v) { return v.toFixed(0); }).join("\u2192") + " | \u5b89\u5168" + r.tl.safetyQty + "\u4ef6(" + r.tl.safetyDays + "\u5929) | \u4eff\u771f\u8986\u76d6" + r.tl.totalCov + "\u5929"}
                          {r.tl.totalCov < (e.targetDays || globalTarget) && <span style={{ color: "#dc2626", marginLeft: 4 }}>{"\u26a0\u4e0d\u8db3\u76ee\u6807" + ((e.targetDays || globalTarget) - r.tl.totalCov) + "\u5929"}</span>}
                          {r.tl.totalCov > (e.targetDays || globalTarget) && <span style={{ color: "#059669", marginLeft: 4 }}>{"\u2705\u8d85\u8fbe\u76ee\u6807+" + (r.tl.totalCov - (e.targetDays || globalTarget)) + "\u5929"}</span>}
                        </div>
                        {/* A7 vs 月预测对比预警 - 实际销量与预测脱节时提醒运营关注 */}
                        {(function() {
                          var a7 = r.a7 || 0;
                          if (a7 <= 0) return null;
                          // 加权平均: 本月剩余天数权重高, 已过天数权重转给下月
                          // 4月29号上传, 4月剩2天: 权重 = 本月预测×(2/30) + 下月预测×(28/30)/30 ?
                          // 简化: 用 (本月日均×剩余天数 + 下月日均×(7-剩余天数if>0))/(剩余天数+max(0,7-剩余天数))
                          // 思路: A7是过去7天, 应该跟未来7天预测对比
                          // 未来7天日均 = 取本月剩余天数和下月起始天数的加权
                          var snapD2 = new Date(snapDate);
                          var lastDayThisMonth = new Date(snapD2.getFullYear(), snapD2.getMonth() + 1, 0).getDate();
                          var daysLeftThisMonth = Math.max(0, lastDayThisMonth - snapD2.getDate());
                          var thisMonthDaily = (r.tl.mf[0] || 0) / 30;
                          var nextMonthDaily = (r.tl.mf[1] || r.tl.mf[0] || 0) / 30;
                          var lookAheadDays = 7;
                          var thisMonthWeight = Math.min(daysLeftThisMonth, lookAheadDays);
                          var nextMonthWeight = lookAheadDays - thisMonthWeight;
                          var fcstDaily;
                          if (lookAheadDays > 0) {
                            fcstDaily = (thisMonthDaily * thisMonthWeight + nextMonthDaily * nextMonthWeight) / lookAheadDays;
                          } else {
                            fcstDaily = thisMonthDaily;
                          }
                          if (fcstDaily <= 0) return null;
                          var ratio = a7 / fcstDaily;
                          var pctDiff = ((ratio - 1) * 100).toFixed(0);
                          var thresholdHigh = 1 + (pipe.salesAlertPct || 30) / 100;
                          var thresholdLow = 1 - (pipe.salesAlertPct || 30) / 100;
                          var weightHint = thisMonthWeight === lookAheadDays ? "" :
                            "(\u672c\u6708\u5269" + daysLeftThisMonth + "\u5929+\u4e0b\u6708\u52a0\u6743)";
                          if (ratio >= thresholdHigh) {
                            return <div style={{ padding: "3px 6px", background: "#dc262610", border: "1px solid #dc262640", borderRadius: 4, marginBottom: 4, fontSize: 9, color: "#dc2626", fontWeight: 700 }}>{"\ud83d\udd25 \u66b4\u6da8\u9884\u8b66: \u8fd17\u5929\u65e5\u5747" + a7.toFixed(1) + "\u4ef6 \u6bd4\u672a\u67657\u5929\u9884\u6d4b\u65e5\u5747" + fcstDaily.toFixed(1) + "\u4ef6\u9ad8" + pctDiff + "%" + weightHint + " \u2192 \u9884\u6d4b\u53ef\u80fd\u504f\u4f4e, \u5efa\u8bae\u5546\u91cf\u4e0a\u8c03\u8865\u8d27\u907f\u514d\u65ad\u8d27"}</div>;
                          } else if (ratio <= thresholdLow) {
                            return <div style={{ padding: "3px 6px", background: "#d9770610", border: "1px solid #d9770640", borderRadius: 4, marginBottom: 4, fontSize: 9, color: "#d97706", fontWeight: 700 }}>{"\ud83d\udcc9 \u4e0b\u8dcc\u9884\u8b66: \u8fd17\u5929\u65e5\u5747" + a7.toFixed(1) + "\u4ef6 \u6bd4\u672a\u67657\u5929\u9884\u6d4b\u65e5\u5747" + fcstDaily.toFixed(1) + "\u4ef6\u4f4e" + Math.abs(pctDiff) + "%" + weightHint + " \u2192 \u9884\u6d4b\u53ef\u80fd\u504f\u9ad8, \u5efa\u8bae\u5546\u91cf\u4e0b\u8c03\u9884\u6d4b\u907f\u514d\u5197\u4f59"}</div>;
                          }
                          return null;
                        })()}
                        {/* ⭐ v0.4.8 + v0.5.3 + v0.5.9: 按市场拆销量 - 7/15/30 天三时段对比预测
                            LEJING UK/EU/SA/AE 多市场, 显示销量趋势 (加速/放缓) + 跟预测偏差 */}
                        {(function() {
                          var sbc = r.salesByCountry || {};
                          var ibc = r.invByCountry || {};
                          var keySet = {};
                          Object.keys(sbc).forEach(function(k) {
                            if ((sbc[k].ord7 || 0) + (sbc[k].ord30 || 0) > 0) keySet[k] = true;
                          });
                          Object.keys(ibc).forEach(function(k) {
                            if ((ibc[k].available || 0) + (ibc[k].inbound || 0) > 0) keySet[k] = true;
                          });
                          var keys = Object.keys(keySet);
                          if (keys.length < 2) return null;
                          // 按 7 天销量降序
                          keys.sort(function(a, b) {
                            var saleDiff = ((sbc[b] && sbc[b].ord7) || 0) - ((sbc[a] && sbc[a].ord7) || 0);
                            if (saleDiff !== 0) return saleDiff;
                            return ((ibc[b] && ibc[b].available) || 0) - ((ibc[a] && ibc[a].available) || 0);
                          });
                          var MK_LABEL = { UK: "UK", EU: "EU(10\u56fd)", SA: "SA", AE: "AE", US: "US", CA: "CA", JP: "JP", AU: "AU" };
                          var MK_COLOR = { UK: "#dc2626", EU: "#7c3aed", SA: "#0891b2", AE: "#d97706", US: "#059669", CA: "#2563eb" };
                          // ⚠ FIX v0.7.3: fcstDaily was scoped to the A7-warning IIFE above;
                          //   re-compute it here so the market-breakdown rows can reference it.
                          var _snapD = new Date(snapDate);
                          var _lastDay = new Date(_snapD.getFullYear(), _snapD.getMonth() + 1, 0).getDate();
                          var _daysLeft = Math.max(0, _lastDay - _snapD.getDate());
                          var _thisMonthDaily = (r.tl && r.tl.mf ? (r.tl.mf[0] || 0) : 0) / 30;
                          var _nextMonthDaily = (r.tl && r.tl.mf ? (r.tl.mf[1] || r.tl.mf[0] || 0) : 0) / 30;
                          var _lookAhead = 7;
                          var _twt = Math.min(_daysLeft, _lookAhead);
                          var fcstDaily = _lookAhead > 0
                            ? (_thisMonthDaily * _twt + _nextMonthDaily * (_lookAhead - _twt)) / _lookAhead
                            : _thisMonthDaily;
                          // 用 30 天销量占比反推每个市场的预测 (30 天最稳定)
                          var totalOrd30 = keys.reduce(function(s, k) { return s + ((sbc[k] && sbc[k].ord30) || 0); }, 0);
                          return (
                            <div style={{ padding: "4px 6px", background: "#f8fafc", border: "1px solid #cbd5e1", borderRadius: 4, marginBottom: 4, fontSize: 9 }}>
                              <div style={{ fontWeight: 700, color: "#475569", marginBottom: 3 }}>
                                {"\ud83d\udccd \u6309\u5e02\u573a \u00d7 \u591a\u65f6\u6bb5\u5bf9\u6bd4\u9884\u6d4b (\u65e5\u5747)"}
                              </div>
                              {/* 表头 */}
                              <div style={{ display: "flex", gap: 6, fontWeight: 700, color: "#94a3b8", fontSize: 8, paddingBottom: 2, borderBottom: "1px solid #e2e8f0" }}>
                                <span style={{ minWidth: 50 }}>{"\u5e02\u573a"}</span>
                                <span style={{ minWidth: 44, textAlign: "right" }}>{"\u8fd17\u5929"}</span>
                                <span style={{ minWidth: 44, textAlign: "right" }}>{"\u8fd115\u5929"}</span>
                                <span style={{ minWidth: 44, textAlign: "right" }}>{"\u8fd130\u5929"}</span>
                                <span style={{ minWidth: 44, textAlign: "right" }}>{"\u9884\u6d4b"}</span>
                                <span style={{ minWidth: 40 }}>{"\u8d8b\u52bf"}</span>
                                <span style={{ minWidth: 30 }}>{"\u5360\u6bd4"}</span>
                              </div>
                              {keys.map(function(k) {
                                var ord7  = (sbc[k] && sbc[k].ord7)  || 0;
                                var ord15 = (sbc[k] && sbc[k].ord15) || 0;
                                var ord30 = (sbc[k] && sbc[k].ord30) || 0;
                                var inv = ibc[k] || {};
                                var invAvail = (inv.available || 0) + (inv.inbound || 0);
                                var pct  = totalOrd30 > 0 ? (ord30 / totalOrd30 * 100) : 0;
                                var marketFcstDaily = fcstDaily * (pct / 100);
                                var d7  = ord7  / 7;
                                var d15 = ord15 / 15;
                                var d30 = ord30 / 30;
                                // 跟预测对比 (用 7 天 vs 预测)
                                var ratioVsFcst = marketFcstDaily > 0 ? (d7 / marketFcstDaily) : 1;
                                var pctVsFcst = ((ratioVsFcst - 1) * 100).toFixed(0);
                                // 趋势判断: 7天 vs 30天
                                var trendRatio = d30 > 0 ? (d7 / d30) : 1;
                                var trendIcon, trendText, trendColor;
                                if (d30 === 0 && d7 > 0) {
                                  trendIcon = "\ud83d\udd25"; trendText = "\u65b0\u8d77"; trendColor = "#dc2626";
                                } else if (trendRatio >= 1.3) {
                                  trendIcon = "\ud83d\udcc8"; trendText = "+" + ((trendRatio - 1) * 100).toFixed(0) + "%"; trendColor = "#059669";
                                } else if (trendRatio <= 0.7) {
                                  trendIcon = "\ud83d\udcc9"; trendText = ((trendRatio - 1) * 100).toFixed(0) + "%"; trendColor = "#dc2626";
                                } else {
                                  trendIcon = "\u2192"; trendText = "\u7a33"; trendColor = "#64748b";
                                }
                                // 滞销
                                var hasNoSale = ord7 === 0 && ord30 === 0 && invAvail > 0;
                                if (hasNoSale) { trendIcon = "\u26a0"; trendText = "\u6ede\u9500"; trendColor = "#dc2626"; }
                                
                                return (
                                  <div key={k} style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 1, flexWrap: "wrap" }}>
                                    <span style={{ display: "inline-block", minWidth: 50, color: MK_COLOR[k] || "#475569", fontWeight: 700 }}>{MK_LABEL[k] || k}</span>
                                    <span style={{ minWidth: 44, textAlign: "right" }}>{d7.toFixed(1)}</span>
                                    <span style={{ minWidth: 44, textAlign: "right", color: "#64748b" }}>{d15.toFixed(1)}</span>
                                    <span style={{ minWidth: 44, textAlign: "right", color: "#64748b" }}>{d30.toFixed(1)}</span>
                                    <span style={{ minWidth: 44, textAlign: "right", color: marketFcstDaily > 0 ? (ratioVsFcst >= 1.15 ? "#dc2626" : ratioVsFcst <= 0.85 ? "#d97706" : "#059669") : "#94a3b8" }}>
                                      {marketFcstDaily > 0 ? marketFcstDaily.toFixed(1) : "-"}
                                    </span>
                                    <span style={{ minWidth: 40, color: trendColor, fontWeight: 700 }}>{trendIcon + " " + trendText}</span>
                                    <span style={{ minWidth: 30, color: "#94a3b8" }}>{pct.toFixed(0) + "%"}</span>
                                    {hasNoSale && <span style={{ fontSize: 8, fontWeight: 700, color: "#dc2626" }}>{"\u5e93\u5b58" + invAvail + "\u4ef6"}</span>}
                                    {!hasNoSale && marketFcstDaily > 0 && (ratioVsFcst >= 1.15 || ratioVsFcst <= 0.85) && (
                                      <span style={{ fontSize: 8, fontWeight: 700, color: ratioVsFcst >= 1 ? "#dc2626" : "#d97706" }}>{"vs\u9884\u6d4b" + (ratioVsFcst >= 1 ? "+" : "") + pctVsFcst + "%"}</span>
                                    )}
                                  </div>
                                );
                              })}
                              <div style={{ fontSize: 8, color: "#94a3b8", marginTop: 3, lineHeight: 1.4 }}>
                                {"\u26a0 \u9884\u6d4b\u6309\u8fd1 30 \u5929\u5b9e\u9500\u5360\u6bd4\u53cd\u63a8 (G+ \u4e0d\u62c6\u5355\u56fd\u9884\u6d4b) \u00b7 \u8d8b\u52bf=\u8fd17\u5929 vs \u8fd130\u5929\u65e5\u5747"}<br/>
                                {"\ud83d\udcc8 \u52a0\u901f\u00b1\u9700\u8865\u8d27 \u00b7 \ud83d\udcc9 \u653e\u7f13\u00b1\u51cf\u8865\u8d27 \u00b7 \u2192\u7a33 \u00b7 \u26a0\u6ede\u9500=\u8fd130\u5929\u96f6\u9500\u552e+\u6709\u5e93\u5b58"}
                              </div>
                            </div>
                          );
                        })()}
                        {/* OW multi-warehouse detail - 海外仓汇总 (不含中转仓) */}
                        {(function() {
                          var ows = r.tl.owDetail.filter(function(w) { return w.kind !== "transit"; });
                          if (ows.length === 0) return null;
                          return <div style={{ marginBottom: 4 }}><span style={{ fontSize: 8, fontWeight: 700, color: "#d97706" }}>{"\ud83c\udf0d \u6d77\u5916\u4ed3\u6c47\u603b: "}</span>{ows.map(function(w, wi) { return <span key={wi} style={{ marginLeft: 4, padding: "1px 5px", borderRadius: 3, background: w.color + "08", border: "1px solid " + w.color + "18", fontSize: 8, color: w.color, fontWeight: 600 }}>{w.name + " " + w.qty}</span>; })}</div>;
                        })()}
                        {/* 中转仓汇总 (灰色斜体, 不算周转) */}
                        {(function() {
                          var ts = r.tl.owDetail.filter(function(w) { return w.kind === "transit"; });
                          if (ts.length === 0) return null;
                          return <div style={{ marginBottom: 4 }}><span style={{ fontSize: 8, fontWeight: 700, color: "#94a3b8" }}>{"\ud83d\udce6 \u4e2d\u8f6c\u4ed3 (\u4e0d\u8ba1\u5468\u8f6c): "}</span>{ts.map(function(w, wi) { return <span key={wi} style={{ marginLeft: 4, padding: "1px 5px", borderRadius: 3, background: "#94a3b808", border: "1px dashed #94a3b840", fontSize: 8, color: "#94a3b8", fontWeight: 500, fontStyle: "italic" }}>{w.name + " " + w.qty}</span>; })}</div>;
                        })()}
                        {/* OW batch FIFO detail (from uploaded file) */}
                        {(function() {
                          var owb = (e.batches || []).filter(function(b) { return b.type === "ow_batch"; });
                          if (owb.length === 0) return null;
                          var secKey = r.id + "|owBatches";
                          var collapsed = collapsedSections[secKey];
                          return <div style={{ marginBottom: 5, padding: "6px 8px", background: "#d9770606", borderRadius: 6, border: "1px solid #d9770618" }}>
                            {/* v0.7.6: 标题行加 SKU 标签 + 折叠按钮 */}
                            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: collapsed ? 0 : 3, gap: 6 }}>
                              <div style={{ fontSize: 8, fontWeight: 700, color: "#d97706", display: "flex", alignItems: "center", gap: 6 }}>
                                <span>{"\ud83c\udf0d \u6d77\u5916\u4ed3\u6279\u6b21\u660e\u7ec6 (FIFO\u5148\u8fdb\u5148\u51fa\uff0c\u6309\u5165\u5e93\u65f6\u95f4\u6392\u5e8f) " + owb.length + "\u6279"}</span>
                                <span style={{ padding: "1px 5px", borderRadius: 3, background: "#d9770620", color: "#92400e", fontFamily: "monospace", fontWeight: 600 }}>{r.itemCode}</span>
                              </div>
                              <button onClick={function() { toggleSection(r.id, "owBatches"); }} style={{ padding: "1px 6px", borderRadius: 3, border: "1px solid #d9770640", background: "#fff", color: "#d97706", fontSize: 9, cursor: "pointer", fontWeight: 600 }} title={collapsed ? "\u5c55\u5f00" : "\u6536\u8d77"}>{collapsed ? "\u25bc \u5c55\u5f00" : "\u25b2 \u6536\u8d77"}</button>
                            </div>
                            {!collapsed && <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 8 }}>
                              <thead><tr style={{ background: "#d9770608" }}>{["\u5e93\u9f84", "\u5269\u4f59", "\u7bb1\u6570", "\u4ed3\u5e93", "\u5408\u540c\u53f7", "\u8d27\u67dc\u53f7", "\u5165\u5e93\u65e5\u671f"].map(function(h, i) { return <th key={i} style={{ textAlign: i < 2 ? "right" : "left", color: "#92400e", padding: "2px 4px", borderBottom: "1px solid #d9770620", fontWeight: 600 }}>{h}</th>; })}</tr></thead>
                              <tbody>{owb.map(function(b, bi) {
                                var ageColor = b.age > 500 ? "#dc2626" : b.age > 300 ? "#d97706" : b.age > 180 ? "#2563eb" : "#059669";
                                return <tr key={bi} style={{ borderBottom: "1px solid #d9770610" }}>
                                  <td style={{ textAlign: "right", color: ageColor, fontWeight: 700 }}>{b.age + "\u5929"}</td>
                                  <td style={{ textAlign: "right", fontWeight: 700, color: T.tx }}>{b.qty}</td>
                                  <td style={{ color: T.tx2 }}>{b.remainBox || "-"}</td>
                                  <td><Chip color={b.from === "\u591a\u53d1\u8d27" ? "#d97706" : b.from.indexOf("BP") >= 0 ? "#059669" : b.from.indexOf("\u672a\u534a") >= 0 ? "#2563eb" : "#7c3aed"}>{b.from}</Chip></td>
                                  <td style={{ color: "#7c3aed", fontWeight: 600 }}>{b.contractNo || "\u2014"}</td>
                                  <td style={{ color: T.tx3 }}>{b.container || "\u2014"}</td>
                                  <td style={{ color: T.tx2 }}>{b.arriveDate}</td>
                                </tr>;
                              })}</tbody>
                            </table>}
                          </div>;
                        })()}
                        {/* OW→FBA batches (editable arrival dates, FIFO, contract#) */}
                        {r.tl.ow2fbaBatches.length > 0 && (function() {
                          var allBatches = r.tl.ow2fbaBatches;
                          var arrivedTotal = allBatches.filter(function(b) { return diffD(snapDate, b.arriveDate) <= 0; }).reduce(function(a2, b2) { return a2 + b2.qty; }, 0);
                          var futureTotal = allBatches.filter(function(b) { return diffD(snapDate, b.arriveDate) > 0; }).reduce(function(a2, b2) { return a2 + b2.qty; }, 0);
                          var secKey = r.id + "|ow2fba";
                          var collapsed = collapsedSections[secKey];
                          return <div style={{ marginBottom: 5, padding: "6px 8px", background: "#7c3aed06", borderRadius: 6, border: "1px solid #7c3aed18" }}>
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: collapsed ? 0 : 4, gap: 6 }}>
                            <div style={{ fontSize: 8, fontWeight: 700, color: "#7c3aed", display: "flex", alignItems: "center", gap: 6 }}>
                              <span>{"\ud83d\ude9b \u6d77\u5916\u4ed3\u21d2FBA " + allBatches.length + "\u6279" + (arrivedTotal > 0 ? " (\u5df2\u5230" + arrivedTotal + "\u4ef6" + (futureTotal > 0 ? " \u5728\u9014" + futureTotal + "\u4ef6" : "") + ")" : "") + " | \u6539\u5230\u8d27\u65e5\u671f\u21d2\u65ad\u8d27\u5b9e\u65f6\u53d8\u5316"}</span>
                              <span style={{ padding: "1px 5px", borderRadius: 3, background: "#7c3aed20", color: "#6d28d9", fontFamily: "monospace", fontWeight: 600 }}>{r.itemCode}</span>
                            </div>
                            <div style={{ display: "flex", gap: 8, fontSize: 9, alignItems: "center" }}>
                              <span style={{ color: "#dc2626", fontWeight: 700 }}>{"FBA\u65ad\u8d27: " + r.tl.fbaOutDate}</span>
                              <span style={{ color: r.tl.fbaGap > 0 ? "#dc2626" : "#059669", fontWeight: 700 }}>{r.tl.fbaGap > 0 ? "\u7f3a\u53e3" + r.tl.fbaGap + "\u5929/" + r.tl.fbaGapQty + "\u4ef6" : "\u65e0\u7f3a\u53e3"}</span>
                              <button onClick={function() { toggleSection(r.id, "ow2fba"); }} style={{ padding: "1px 6px", borderRadius: 3, border: "1px solid #7c3aed40", background: "#fff", color: "#7c3aed", fontSize: 9, cursor: "pointer", fontWeight: 600 }} title={collapsed ? "\u5c55\u5f00" : "\u6536\u8d77"}>{collapsed ? "\u25bc \u5c55\u5f00" : "\u25b2 \u6536\u8d77"}</button>
                            </div>
                          </div>
                          {!collapsed && allBatches.map(function(b, bi) {
                            var dLeft = diffD(snapDate, b.arriveDate);
                            var isArrived = dLeft <= 0;
                            var effectiveStockoutDay = r.tl.stockoutStart >= 0 ? r.tl.stockoutStart : 9999;
                            var arriveBeforeFBA = dLeft <= effectiveStockoutDay;
                            var impactLabel = isArrived ? "\u2705 \u5df2\u5230\u8fbe" : arriveBeforeFBA
                              ? "\u2705 \u65ad\u8d27\u524d\u5230\u8fbe(\u7b2c" + dLeft + "\u5929)\uff0c\u53ef\u7eed\u547d" + Math.round(b.qty / r.tl.avgD) + "\u5929"
                              : "\u274c \u65ad\u8d27\u540e" + Math.max(0, Math.round(dLeft - effectiveStockoutDay)) + "\u5929\u624d\u5230\uff0c\u635f\u5931\u7ea6" + Math.round(r.tl.avgD * Math.max(0, dLeft - effectiveStockoutDay)) + "\u4ef6";
                            var impactColor = isArrived ? "#64748b" : arriveBeforeFBA ? "#059669" : "#dc2626";
                            var methodIcon = (b.method || b.from || "").indexOf("UPS") >= 0 ? "\u2708" : (b.method || b.from || "").indexOf("LTL") >= 0 ? "\ud83d\ude9b" : "\ud83d\udea2";
                            return <div key={bi} style={{ padding: "4px 8px", borderRadius: 5, background: isArrived ? T.sec : "#fff", border: "1.5px solid " + impactColor + "20", marginBottom: 3, opacity: isArrived ? 0.7 : 1 }}>
                              <div style={{ display: "flex", gap: 4, alignItems: "center", flexWrap: "wrap" }}>
                                <span style={{ fontWeight: 800, color: isArrived ? T.tx3 : "#7c3aed", fontSize: 11 }}>{b.qty + "\u4ef6"}</span>
                                <Chip color={isArrived ? "#64748b" : "#7c3aed"}>{methodIcon + (b.method || b.from || "")}</Chip>
                                {b.shipDate && <span style={{ color: T.tx3, fontSize: 8 }}>{"\u53d1\u8d27:" + b.shipDate}</span>}
                                <span style={{ color: T.tx2, fontSize: 8 }}>{isArrived ? "\u5230\u8fbe:" : "\u9884\u8ba1\u5230FBA:"}</span>
                                <input type="date" value={b.arriveDate} onChange={function(ev) { setBatch(r.id, b.id, "arriveDate", ev.target.value); }} style={{ padding: "2px 6px", borderRadius: 4, border: "2px solid " + impactColor + "40", fontSize: 10, fontFamily: "inherit", color: impactColor, fontWeight: 700, background: isArrived ? T.sec : impactColor + "06" }} />
                                <span style={{ color: isArrived ? "#059669" : dLeft < 14 ? "#059669" : dLeft < 40 ? "#d97706" : "#dc2626", fontWeight: 700, fontSize: 10 }}>{isArrived ? "\u5df2\u5230" + Math.abs(dLeft) + "\u5929" : dLeft + "\u5929\u540e"}</span>
                                {b.contractNo && <span style={{ color: "#7c3aed", fontSize: 8, fontWeight: 600 }}>{b.contractNo}</span>}
                              </div>
                              <div style={{ marginTop: 2, fontSize: 8, color: impactColor, fontWeight: 600, paddingLeft: 2 }}>{impactLabel}</div>
                            </div>;
                          })}
                          {!collapsed && allBatches.length > 0 && <div style={{ marginTop: 4, padding: "4px 8px", borderRadius: 4, background: "#eff6ff", border: "1px solid #bfdbfe", fontSize: 8, color: "#1d4ed8" }}>{"\ud83d\udca1 \u5230\u8d27\u65e5\u671f\u4e3a\u9884\u4f30(\u53d1\u8d27\u65e5+" + pipe.ltlWarn + "\u5929LTL)\uff0c\u53ef\u7f16\u8f91\u4e3a\u5b9e\u9645\u5230\u8d27\u65e5\u671f\u21d2\u5168\u94fe\u8def\u5b9e\u65f6\u91cd\u7b97"}</div>}
                        </div>;
                        })()}
                        {/* 国内直发FBA panel */}
                        {r.tl.dom2fbaBatches.length > 0 && (function() {
                          var secKey = r.id + "|dom2fba";
                          var collapsed = collapsedSections[secKey];
                          return <div style={{ marginBottom: 5, padding: "6px 8px", background: "#0891b206", borderRadius: 6, border: "1px solid #0891b218" }}>
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: collapsed ? 0 : 4, gap: 6 }}>
                            <div style={{ fontSize: 8, fontWeight: 700, color: "#0891b2", display: "flex", alignItems: "center", gap: 6 }}>
                              <span>{"\ud83d\udea2 \u56fd\u5185\u76f4\u53d1FBA " + r.tl.dom2fbaBatches.length + "\u6279 | \u6d77\u8fd0\u7ea6" + pipe.dom2fbaDays + "\u5929\u76f4\u8fbe FBA\u4ed3 (\u53ef\u5728\u2699\u53c2\u6570\u4e2d\u8c03\u6574)"}</span>
                              <span style={{ padding: "1px 5px", borderRadius: 3, background: "#0891b220", color: "#0e7490", fontFamily: "monospace", fontWeight: 600 }}>{r.itemCode}</span>
                            </div>
                            <button onClick={function() { toggleSection(r.id, "dom2fba"); }} style={{ padding: "1px 6px", borderRadius: 3, border: "1px solid #0891b240", background: "#fff", color: "#0891b2", fontSize: 9, cursor: "pointer", fontWeight: 600 }} title={collapsed ? "\u5c55\u5f00" : "\u6536\u8d77"}>{collapsed ? "\u25bc \u5c55\u5f00" : "\u25b2 \u6536\u8d77"}</button>
                          </div>
                          {!collapsed && r.tl.dom2fbaBatches.map(function(b, bi) {
                            var eff = b.effArriveDate || b.arriveDate;
                            var dLeft = eff ? diffD(snapDate, eff) : 999;
                            var isArr = dLeft <= 0;
                            var effectiveSO = r.tl.stockoutStart >= 0 ? r.tl.stockoutStart : 9999;
                            var ok = isArr || dLeft <= effectiveSO;
                            var impactColor = isArr ? "#64748b" : ok ? "#059669" : "#dc2626";
                            return <div key={bi} style={{ padding: "4px 8px", borderRadius: 5, background: isArr ? T.sec : "#fff", border: "1.5px solid " + impactColor + "20", marginBottom: 3, opacity: isArr ? 0.7 : 1 }}>
                              <div style={{ display: "flex", gap: 4, alignItems: "center", flexWrap: "wrap" }}>
                                <span style={{ fontWeight: 800, color: isArr ? T.tx3 : "#0891b2", fontSize: 11 }}>{b.qty + "\u4ef6"}</span>
                                <Chip color="#0891b2">{"\ud83d\udea2\u76f4\u53d1FBA"}</Chip>
                                {b.shipDate && <span style={{ color: T.tx3, fontSize: 8 }}>{"\u53d1\u8d27:" + b.shipDate}</span>}
                                <span style={{ color: T.tx2, fontSize: 8 }}>{isArr ? "\u5230\u8fbe:" : b.autoEstimated ? ("\u9884\u8ba1\u5230FBA(\u53d1\u8d27+" + pipe.dom2fbaDays + "\u5929):") : "\u9884\u8ba1\u5230FBA:"}</span>
                                <input type="date" value={eff || ""} onChange={function(ev) { setBatch(r.id, b.id, "arriveDate", ev.target.value); }} style={{ padding: "2px 6px", borderRadius: 4, border: "2px solid " + impactColor + "40", fontSize: 10, fontFamily: "inherit", color: impactColor, fontWeight: 700, background: isArr ? T.sec : impactColor + "06" }} />
                                {b.autoEstimated && <span style={{ fontSize: 7, color: "#0891b2", background: "#0891b210", padding: "1px 3px", borderRadius: 2 }}>{"\u81ea\u52a8"}</span>}
                                <span style={{ color: isArr ? "#059669" : dLeft < 30 ? "#059669" : "#d97706", fontWeight: 700, fontSize: 10 }}>{isArr ? "\u5df2\u5230" + Math.abs(dLeft) + "\u5929" : dLeft + "\u5929\u540e"}</span>
                                {b.contractNo && <span style={{ color: "#7c3aed", fontSize: 8, fontWeight: 600 }}>{b.contractNo}</span>}
                                {b.container && <span style={{ color: T.tx3, fontSize: 8 }}>{b.container}</span>}
                              </div>
                              <div style={{ marginTop: 2, fontSize: 8, color: impactColor, fontWeight: 600, paddingLeft: 2 }}>{isArr ? "\u2705 \u5df2\u5230\u8fbe" : ok ? "\u2705 \u65ad\u8d27\u524d\u5230\u8fbe\uff0c\u7eed\u547d" + Math.round(b.qty / r.tl.avgD) + "\u5929" : "\u274c \u65ad\u8d27\u540e" + Math.max(0, Math.round(dLeft - effectiveSO)) + "\u5929\u624d\u5230"}</div>
                            </div>;
                          })}
                        </div>;
                        })()}
                        {/* 国内⇒海外仓 + 发货/下单建议 */}
                        {(function() {
                          // #3: Sort by business flow: 海运在途→中远预约→工厂库存→在制, then by FBA arrival
                          var PRIO = { "\u6d77\u8fd0\u5728\u9014": 1, "AGL": 1, "\u4e2d\u8fdc\u9884\u7ea6": 2, "\u5de5\u5382\u5e93\u5b58": 3, "\u5728\u5236": 4 };
                          var domBatches = r.tl.dom2owBatches.slice().sort(function(a2, b2) {
                            var pa = PRIO[a2.from] != null ? PRIO[a2.from] : 5;
                            var pb = PRIO[b2.from] != null ? PRIO[b2.from] : 5;
                            if (pa !== pb) return pa - pb;
                            var isFacA = pa >= 2; var isFacB = pb >= 2;
                            var da = Math.max(0, diffD(snapDate, a2.arriveDate)); var db = Math.max(0, diffD(snapDate, b2.arriveDate));
                            var toA = isFacA ? da + pipe.containerLoad + pipe.domesticToOW + pipe.ltlWarn : da + pipe.ltlWarn;
                            var toB = isFacB ? db + pipe.containerLoad + pipe.domesticToOW + pipe.ltlWarn : db + pipe.ltlWarn;
                            return toA - toB;
                          });
                          var tgtDays = e.targetDays || globalTarget;
                          var totalNeed = r.tl.qtyForTgt || Math.ceil(r.tl.avgD * tgtDays);
                          // Use SIMULATION results as source of truth (considers batch timing)
                          var simGapQty = r.tl.gapQty; // precise shortfall from day-by-day FIFO sim
                          var simTotalCov = r.tl.totalCov;
                          var fbaHave = r.fbaA + r.fbaT + r.fbaI;
                          var owHave = r.whTot;
                          var owTransitHave = r.tl.ow2fbaBatches.filter(function(b2) { return diffD(snapDate, b2.arriveDate) > 0; }).reduce(function(a2, b2) { return a2 + b2.qty; }, 0);
                          var dom2fbaHave = r.tl.dom2fbaBatches.filter(function(b2) { var eff2 = b2.effArriveDate || b2.arriveDate; return eff2 && diffD(snapDate, eff2) > 0; }).reduce(function(a2, b2) { return a2 + b2.qty; }, 0);
                          var seaHave = domBatches.filter(function(b2) { return (b2.from === "\u6d77\u8fd0\u5728\u9014" || b2.from === "AGL") && diffD(snapDate, b2.arriveDate) > 0; }).reduce(function(a2, b2) { return a2 + b2.qty; }, 0);
                          var zyHave = domBatches.filter(function(b2) { return b2.from === "\u4e2d\u8fdc\u9884\u7ea6"; }).reduce(function(a2, b2) { return a2 + b2.qty; }, 0);
                          var facStockBatches = domBatches.filter(function(b2) { return b2.from === "\u5de5\u5382\u5e93\u5b58"; });
                          var facStockTotal = facStockBatches.reduce(function(a2, b2) { return a2 + b2.qty; }, 0);
                          var facProdBatches = domBatches.filter(function(b2) { return b2.from === "\u5728\u5236"; });
                          var facProdTotal = facProdBatches.reduce(function(a2, b2) { return a2 + b2.qty; }, 0);
                          var inTransitPipe = fbaHave + owHave + owTransitHave + dom2fbaHave + seaHave + zyHave;
                          var allPipe = inTransitPipe + facStockTotal + facProdTotal;
                          // 仿真覆盖 > 目标 → 有冗余，算出冗余量(用逐月销量精确算)
                          var excessDays = Math.max(0, simTotalCov - tgtDays);
                          // 优先用 qtyForDaysFn (跟仿真一致), 兜底用 avgD 简单算
                          var excessQty = r.tl.qtyForDaysFn 
                            ? Math.max(0, r.tl.qtyForDaysFn(simTotalCov) - r.tl.qtyForDaysFn(tgtDays))
                            : Math.round(excessDays * r.tl.avgD);
                          // 工厂实际需发 = 工厂总量 - 冗余量 (不超过工厂库存，不低于0)
                          var facAllTotal = facStockTotal + facProdTotal;
                          var facExcess = Math.min(excessQty, facAllTotal); // 工厂中可以暂不发的量
                          var facNeeded = Math.max(0, facAllTotal - facExcess); // 工厂实际要发的量
                          var shouldShipNow = Math.min(facNeeded, facStockTotal); // 工厂库存中需发的
                          var waitForProd = Math.max(0, Math.min(facNeeded - shouldShipNow, facProdTotal)); // 在制中需等的
                          // 需下单 = 仿真缺口(已含所有管线)
                          var needNewOrder = simGapQty;
                          var fullChain = pipe.factoryLead + pipe.containerLoad + pipe.domesticToOW + pipe.ltlWarn;
                          var newOrderFbaDate = fmtD(addD(new Date(snapDate), fullChain));
                          var orderDeadline = r.tl.fbaDays > 0 ? Math.max(0, r.tl.fbaDays - fullChain) : 0;

                          var secKey_dom2ow = r.id + "|dom2ow";
                          var collapsed_dom2ow = collapsedSections[secKey_dom2ow];
                          return <div style={{ marginBottom: 5, padding: "6px 8px", background: "#ea580c06", borderRadius: 6, border: "1px solid #ea580c18" }}>
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: collapsed_dom2ow ? 0 : 4, flexWrap: "wrap", gap: 4 }}>
                              <div style={{ fontSize: 8, fontWeight: 700, color: "#ea580c", display: "flex", alignItems: "center", gap: 6 }}>
                                <span>{"\ud83c\udfed " + (isDirectFBAMarket(r) ? "\u56fd\u5185\u21d2FBA(\u76f4\u53d1" + (pipe.caDirectFBA||45) + "\u5929)" : "\u56fd\u5185\u21d2\u6d77\u5916\u4ed3") + " " + domBatches.length + "\u6279 | \u6309\u4e1a\u52a1\u6d41\u7a0b\u6392\u5e8f"}</span>
                                <span style={{ padding: "1px 5px", borderRadius: 3, background: "#ea580c20", color: "#9a3412", fontFamily: "monospace", fontWeight: 600 }}>{r.itemCode}</span>
                              </div>
                              <div style={{ display: "flex", gap: 4, fontSize: 8, flexWrap: "wrap", alignItems: "center" }}>
                                <span style={{ color: "#059669", background: "#05966908", padding: "1px 4px", borderRadius: 3 }}>{"\u4eff\u771f\u8986\u76d6" + simTotalCov + "\u5929/\u76ee\u6807" + tgtDays + "\u5929"}</span>
                                {/* 国内仓状态徽章 */}
                                {(function() {
                                  var domesticStock = facStockTotal + facProdTotal;
                                  if (domesticStock === 0 && needNewOrder > 0) {
                                    return <span style={{ color: "#dc2626", background: "#dc262615", padding: "1px 5px", borderRadius: 3, fontWeight: 700, border: "1px solid #dc262640" }}>{"\u26a0 \u56fd\u5185\u4ed3=0 \u5fc5\u987b\u4e0b\u65b0\u5355"}</span>;
                                  } else if (domesticStock > 0 && needNewOrder > 0) {
                                    return <span style={{ color: "#d97706", background: "#d9770615", padding: "1px 5px", borderRadius: 3, fontWeight: 700, border: "1px solid #d9770640" }}>{"\ud83d\udce6 \u56fd\u5185\u4ed3" + domesticStock + "\u4ef6(\u4e0d\u8db3)+\u4e0b\u65b0\u5355"}</span>;
                                  } else if (domesticStock > 0) {
                                    return <span style={{ color: "#059669", background: "#05966915", padding: "1px 5px", borderRadius: 3, fontWeight: 700, border: "1px solid #05966940" }}>{"\u2705 \u56fd\u5185\u4ed3" + domesticStock + "\u4ef6 \u5145\u8db3"}</span>;
                                  } else {
                                    return null;
                                  }
                                })()}
                                <span style={{ color: "#2563eb", background: "#2563eb08", padding: "1px 4px", borderRadius: 3 }}>{"\u7ba1\u7ebf" + allPipe + " \u5de5\u5382" + facStockTotal + "+" + facProdTotal}</span>
                                {shouldShipNow > 0 && <span style={{ color: "#d97706", background: "#d9770608", padding: "1px 4px", borderRadius: 3, fontWeight: 700 }}>{"\u9700\u53d1" + shouldShipNow + "/" + facStockTotal}</span>}
                                {facExcess > 0 && <span style={{ color: "#64748b", background: "#64748b08", padding: "1px 4px", borderRadius: 3 }}>{"\u53ef\u6682\u4e0d\u53d1" + facExcess}</span>}
                                {needNewOrder > 0 && <span style={{ color: "#dc2626", background: "#dc262608", padding: "1px 4px", borderRadius: 3, fontWeight: 700 }}>{"\u9700\u4e0b\u5355" + needNewOrder + "(\u5de5\u5382\u4ea4\u671f" + pipe.factoryLead + "\u5929)"}</span>}
                                {facNeeded <= 0 && needNewOrder <= 0 && <span style={{ color: "#059669", fontWeight: 700 }}>{"\u2705\u5145\u8db3"}</span>}
                                <button onClick={function() { toggleSection(r.id, "dom2ow"); }} style={{ padding: "1px 6px", borderRadius: 3, border: "1px solid #ea580c40", background: "#fff", color: "#ea580c", fontSize: 9, cursor: "pointer", fontWeight: 600 }} title={collapsed_dom2ow ? "\u5c55\u5f00" : "\u6536\u8d77"}>{collapsed_dom2ow ? "\u25bc \u5c55\u5f00" : "\u25b2 \u6536\u8d77"}</button>
                              </div>
                            </div>
                            {/* #3: Batch list sorted by business flow + FBA arrival */}
                            {!collapsed_dom2ow && domBatches.map(function(b, bi) {
                              var dLeft = diffD(snapDate, b.arriveDate);
                              var isFac = b.from === "\u5de5\u5382\u5e93\u5b58" || b.from === "\u5728\u5236" || b.from === "\u4e2d\u8fdc\u9884\u7ea6";
                              var toFBA = isFac ? Math.max(0, dLeft) + pipe.containerLoad + pipe.domesticToOW + pipe.ltlWarn : Math.max(0, dLeft) + pipe.ltlWarn;
                              var fbaArr = fmtD(addD(new Date(snapDate), toFBA));
                              var effectiveSO = r.tl.stockoutStart >= 0 ? r.tl.stockoutStart : 9999;
                              var ok = toFBA <= effectiveSO;
                              var lbl = b.from === "\u5de5\u5382\u5e93\u5b58" ? "\u53ef\u53d1\u8d27" : b.from === "\u5728\u5236" ? "\u4ea4\u8d27" : b.from === "\u4e2d\u8fdc\u9884\u7ea6" ? "\u88c5\u67dc" : "\u5230OW";
                              var pc = b.from === "\u6d77\u8fd0\u5728\u9014" ? "#2563eb" : b.from === "\u4e2d\u8fdc\u9884\u7ea6" ? "#d97706" : b.from === "\u5de5\u5382\u5e93\u5b58" ? "#059669" : b.from === "\u5728\u5236" ? "#7c3aed" : "#ea580c";
                              return <div key={bi} style={{ padding: "4px 8px", borderRadius: 5, background: "#fff", border: "1.5px solid " + (ok ? "#059669" : "#d97706") + "20", marginBottom: 3 }}>
                                <div style={{ display: "flex", gap: 4, alignItems: "center", flexWrap: "wrap" }}>
                                  <span style={{ fontWeight: 800, color: pc, fontSize: 11 }}>{b.qty + "\u4ef6"}</span>
                                  <Chip color={pc}>{b.from}</Chip>
                                  <span style={{ color: T.tx2, fontSize: 8 }}>{lbl + ":"}</span>
                                  <input type="date" value={b.arriveDate} onChange={function(ev) { setBatch(r.id, b.id, "arriveDate", ev.target.value); }} style={{ padding: "2px 6px", borderRadius: 4, border: "2px solid " + pc + "40", fontSize: 10, fontFamily: "inherit", color: pc, fontWeight: 700, background: pc + "06" }} />
                                  <span style={{ color: dLeft <= 0 ? "#059669" : "#d97706", fontWeight: 700, fontSize: 9 }}>{dLeft <= 0 ? "\u5df2\u5c31\u7eea" : dLeft + "\u5929\u540e"}</span>
                                  <span style={{ fontSize: 8, color: ok ? "#059669" : "#dc2626", fontWeight: 600 }}>{"\u2192" + fbaArr + "\u5230FBA(" + toFBA + "\u5929)"}</span>
                                  {b.contractNo && <span style={{ color: "#7c3aed", fontSize: 8, fontWeight: 600 }}>{b.contractNo}</span>}
                                </div>
                                <div style={{ marginTop: 2, fontSize: 8, color: ok ? "#059669" : "#d97706", fontWeight: 600, paddingLeft: 2 }}>{ok ? "\u2705 \u65ad\u8d27\u524d\u8865\u8fbe\uff0c\u7eed\u547d" + Math.round(b.qty / r.tl.avgD) + "\u5929" : "\u26a0\ufe0f \u65ad\u8d27\u540e" + Math.max(0, Math.round(toFBA - effectiveSO)) + "\u5929\u624d\u5230"}</div>
                              </div>;
                            })}
                            {/* #4+#5: Action panel: 发货 vs 下单 separated */}
                            {!collapsed_dom2ow && <div style={{ marginTop: 5, padding: "6px 8px", borderRadius: 5, background: "#fff", border: "1.5px solid " + T.bd }}>
                              <div style={{ fontSize: 9, fontWeight: 700, color: T.tx, marginBottom: 4, display: "flex", alignItems: "center", gap: 6 }}>
                                <span>{"\ud83d\udcdd \u884c\u52a8\u5efa\u8bae"}</span>
                                <span style={{ padding: "1px 5px", borderRadius: 3, background: "#1e3a8a15", color: "#1e3a8a", fontFamily: "monospace", fontWeight: 600, fontSize: 9 }}>{r.itemCode}</span>
                              </div>
                              {/* #5: 需发货 — 工厂库存可发，显示每批何时发 */}
                              {shouldShipNow > 0 && <div style={{ padding: "3px 6px", borderRadius: 4, background: "#d9770608", border: "1px solid #d9770618", marginBottom: 3 }}>
                                <div style={{ fontSize: 9, color: "#d97706", fontWeight: 700 }}>{"\ud83d\udce6 \u9700\u53d1\u8d27: " + shouldShipNow + "\u4ef6" + (shouldShipNow < facStockTotal ? " (\u5de5\u5382\u5e93\u5b58" + facStockTotal + "\u4ef6\uff0c\u53ea\u53d1" + shouldShipNow + "\u4ef6\u5373\u53ef)" : " (\u5de5\u5382\u5e93\u5b58" + facStockTotal + "\u4ef6\u5168\u53d1)")}</div>
                                {facStockBatches.map(function(fb, fi) {
                                  var dd = Math.max(0, diffD(snapDate, fb.arriveDate));
                                  var toF = dd + pipe.containerLoad + pipe.domesticToOW + pipe.ltlWarn;
                                  return <div key={fi} style={{ fontSize: 8, color: "#92400e", marginTop: 1 }}>{"\u25b6 " + fb.qty + "\u4ef6 " + (fb.contractNo || "") + (dd <= 0 ? " \u2192\u7acb\u5373\u88c5\u67dc\u53d1\u8d27" : " \u2192" + fb.arriveDate + "\u4ea4\u8d27\u540e\u88c5\u67dc") + " \u2192 " + fmtD(addD(new Date(snapDate), toF)) + "\u5230FBA"}</div>;
                                })}
                              </div>}
                              {/* #5: 在制待交 */}
                              {waitForProd > 0 && <div style={{ padding: "3px 6px", borderRadius: 4, background: "#7c3aed08", border: "1px solid #7c3aed18", marginBottom: 3 }}>
                                <div style={{ fontSize: 9, color: "#7c3aed", fontWeight: 700 }}>{"\ud83d\udd27 \u5f85\u5728\u5236\u4ea4\u8d27\u540e\u53d1: " + waitForProd + "\u4ef6"}</div>
                                <div style={{ fontSize: 8, color: "#7c3aed99", marginTop: 1 }}>{"= \u5de5\u5382\u603b" + facAllTotal + " - \u53ef\u6682\u4e0d\u53d1" + facExcess + " - \u73b0\u8d27\u53ef\u53d1" + shouldShipNow}</div>
                                {facProdBatches.map(function(fb, fi) {
                                  var dd2 = Math.max(0, diffD(snapDate, fb.arriveDate));
                                  var toF2 = dd2 + pipe.containerLoad + pipe.domesticToOW + pipe.ltlWarn;
                                  return <div key={fi} style={{ fontSize: 8, color: "#5b21b6", marginTop: 1 }}>{"\u25b6 " + fb.qty + "\u4ef6 " + (fb.contractNo || "") + " \u2192" + fb.arriveDate + "\u4ea4\u8d27(" + dd2 + "\u5929) \u2192\u88c5\u67dc\u53d1\u8d27 \u2192 " + fmtD(addD(new Date(snapDate), toF2)) + "\u5230FBA"}</div>;
                                })}
                              </div>}
                              {/* #4: 需下单 - 按三条路径分别算最迟下单日 */}
                              {needNewOrder > 0 && <div style={{ padding: "3px 6px", borderRadius: 4, background: "#dc262608", border: "1px solid #dc262618", marginBottom: 3 }}>
                                <div style={{ fontSize: 9, color: "#dc2626", fontWeight: 700 }}>{"\ud83d\udea8 \u5168\u94fe\u8def\u4eff\u771f\u7f3a\u53e3" + needNewOrder + "\u4ef6(\u5de5\u5382\u5168\u53d1\u4ecd\u4e0d\u8db3)\uff0c\u9700\u65b0\u4e0b\u5355"}</div>
                                {(function() {
                                  var lod = r.tl.lastOrderDates;
                                  if (!lod) return null;
                                  var today = new Date(snapDate);
                                  var overdue = function(d) { return new Date(d) < today; };
                                  return <div style={{ marginTop: 2 }}>
                                    <div style={{ fontSize: 8, color: "#dc2626", marginTop: 1 }}>{"\u23f0 \u6700\u8fdf\u4e0b\u5355\u65e5(\u6309\u8def\u5f84):"}</div>
                                    <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginTop: 1 }}>
                                      <span style={{ fontSize: 8, padding: "1px 5px", borderRadius: 3, background: overdue(lod.direct) ? "#64748b15" : "#059669" + "15", color: overdue(lod.direct) ? "#64748b" : "#059669", fontWeight: 600 }}>{"\u76f4\u53d1FBA: " + lod.direct + (overdue(lod.direct) ? "\u2717" : "")}</span>
                                      <span style={{ fontSize: 8, padding: "1px 5px", borderRadius: 3, background: lod.recommendedPath === "LTL" ? "#2563eb20" : (overdue(lod.ltl) ? "#64748b15" : "#05966915"), color: lod.recommendedPath === "LTL" ? "#2563eb" : (overdue(lod.ltl) ? "#64748b" : "#059669"), fontWeight: 700 }}>{"LTL\u8def\u5f84: " + lod.ltl + (overdue(lod.ltl) ? "\u2717" : (lod.recommendedPath === "LTL" ? "\u2b50" : ""))}</span>
                                      <span style={{ fontSize: 8, padding: "1px 5px", borderRadius: 3, background: lod.recommendedPath === "UPS\u7d27\u6025" ? "#dc262620" : (overdue(lod.ups) ? "#64748b15" : "#d9770615"), color: lod.recommendedPath === "UPS\u7d27\u6025" ? "#dc2626" : (overdue(lod.ups) ? "#64748b" : "#d97706"), fontWeight: 600 }}>{"UPS\u8def\u5f84: " + lod.ups + (overdue(lod.ups) ? "\u2717" : (lod.recommendedPath === "UPS\u7d27\u6025" ? "\u2b50" : ""))}</span>
                                    </div>
                                    <div style={{ fontSize: 8, color: lod.recommendedPath === "\u5df2\u8d85\u671f" ? "#dc2626" : "#2563eb", fontWeight: 700, marginTop: 2 }}>{"\u2b50 \u63a8\u8350: " + lod.recommendedPath + " (\u4e0b\u5355\u0247" + lod.recommended + ")"}</div>
                                  </div>;
                                })()}
                              </div>}
                              {/* 充足时也提示工厂库存状况 */}
                              {facNeeded <= 0 && needNewOrder <= 0 && <div style={{ fontSize: 9, color: "#059669", fontWeight: 600 }}>{"\u2705 \u5168\u94fe\u8def\u8986\u76d6" + simTotalCov + "\u5929\u2265\u76ee\u6807" + tgtDays + "\u5929\uff0c\u5de5\u5382\u65e0\u9700\u53d1\u8d27\u6216\u4e0b\u5355"}</div>}
                              {/* 双补货标准 - 4区决策矩阵 */}
                              {(r.tl.rec_ups37 > 0 || r.tl.rec_ltl68 > 0 || (r.tl.owAvail || 0) > 0) && <div style={{ marginTop: 4, padding: "4px 8px", background: "#f0f9ff", border: "1px solid #0ea5e930", borderRadius: 4 }}>
                                <div style={{ fontSize: 8, fontWeight: 700, color: "#0369a1", marginBottom: 2 }}>{
                                  "\ud83d\udce6 \u8865\u8d27\u51b3\u7b56" +
                                  (r.tl.replZone === "urgent" ? "[\ud83d\udd34\u7d27\u6025\u533a FBA<" + (pipe.urgentDays||14) + "\u5929 UPS+LTL\u540c\u53d1]" :
                                   r.tl.replZone === "observe" ? "[\ud83d\udfe1\u89c2\u5bdf\u533a FBA " + (pipe.urgentDays||14) + "-" + (pipe.observeDays||37) + "\u5929 \u53ea\u53d1LTL]" :
                                   r.tl.replZone === "sufficient" ? "[\ud83d\udfe2\u5145\u8db3\u533a FBA " + (pipe.observeDays||37) + "-" + (pipe.sufficientDays||68) + "\u5929 \u50a8\u5907LTL]" :
                                   "[\u26ab\u51d7\u4f59\u533a FBA>" + (pipe.sufficientDays||68) + "\u5929 \u4e0d\u9700\u53d1]") +
                                  "[\u8bed\u4e49" + replSemantic + "]" +
                                  "(" + (isDirectFBAMarket(r) ? "\u73b0\u8d27\u53ef\u53d1=" : "\u6d77\u5916\u4ed3\u53ef\u53d1=") + (r.tl.owAvail || 0) + "\u4ef6" +
                                  (r.tl.owFromArrival7d > 0 ? ", \u542b\u672c\u6708\u5165\u5e93" + r.tl.owFromArrival7d + "\u4ef6" : "") +
                                  ")"
                                }</div>
                                <div style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 9 }}>
                                  {/* 紧急/UPS行: 始终显示 */}
                                  <div style={{ color: "#dc2626", display: "flex", alignItems: "baseline", gap: 4, flexWrap: "wrap" }}>
                                    <span>{(isDirectFBAMarket(r) ? "\u7d27\u6025\u8865\u8d27" : "UPS\u8865\u5230") + (pipe.observeDays || 21) + "\u5929:"}</span>
                                    <b>{r.tl.rec_ups37_actual + "\u4ef6"}</b>
                                    {r.tl.rec_ups37 === 0 && <span style={{ fontSize: 8, color: "#059669" }}>{
                                      r.tl.replZone === "urgent" ? (isDirectFBAMarket(r) ? "(\u4ec5\u7d27\u6025\u533a\u9700\u53d1, \u4f46\u672c\u6b21\u53ef\u4e0d\u53d1)" : "(\u4ec5\u7d27\u6025\u533a\u9700\u53d1UPS, \u4f46\u672c\u6b21\u53ef\u4e0d\u53d1)") :
                                      r.tl.replZone === "observe" ? "(\u89c2\u5bdf\u533a\u65e0\u9700\u7d27\u6025\u8865\u8d27, FBA\u8fd8\u80fd\u6491" + (pipe.urgentDays || 14) + "-" + (pipe.observeDays || 37) + "\u5929)" :
                                      r.tl.replZone === "sufficient" ? "(\u5145\u8db3\u533a\u65e0\u9700\u7d27\u6025\u8865\u8d27, FBA\u8fd8\u80fd\u6491" + (pipe.observeDays || 37) + "-" + (pipe.sufficientDays || 68) + "\u5929)" :
                                      "(\u51d7\u4f59\u533a\u65e0\u9700\u53d1)"
                                    }</span>}
                                    {r.tl.rec_ups37 > 0 && r.tl.ups_shortage > 0 && <span style={{ color: "#dc2626aa", fontSize: 8 }}>{"(\u7406\u8bba" + r.tl.rec_ups37_box + ", " + (isDirectFBAMarket(r) ? "\u73b0\u8d27\u7f3a" : "\u6d77\u5916\u4ed3\u7f3a") + r.tl.ups_shortage + ")"}</span>}
                                    {r.tl.rec_ups37 > 0 && r.tl.ups_shortage === 0 && r.tl.rec_ups37_actual > 0 && <span style={{ color: "#dc262699", fontSize: 8 }}>{"(" + Math.ceil(r.tl.rec_ups37_actual / (r.boxQty || 1)) + "\u7bb1\u00d7" + (r.boxQty || 1) + "\u4ef6/\u7bb1)"}</span>}
                                  </div>
                                  {/* 常规/LTL行: 始终显示 */}
                                  <div style={{ color: "#0369a1", display: "flex", alignItems: "baseline", gap: 4, flexWrap: "wrap" }}>
                                    <span>{(isDirectFBAMarket(r) ? "\u5e38\u89c4\u8865\u8d27" : "LTL\u8865\u5230") + (pipe.sufficientDays || 52) + "\u5929:"}</span>
                                    <b>{r.tl.rec_ltl68_actual + "\u4ef6"}</b>
                                    {r.tl.rec_ltl68 === 0 && <span style={{ fontSize: 8, color: "#059669" }}>{
                                      r.tl.replZone === "excess" ? "(\u51d7\u4f59\u533a, \u4e0d\u9700\u53d1)" :
                                      "(FBA\u53ca\u7ba1\u7ebf\u5df2\u591f" + (pipe.sufficientDays || 68) + "\u5929, \u65e0\u9700\u8865)"
                                    }</span>}
                                    {r.tl.rec_ltl68 > 0 && r.tl.ltl_shortage > 0 && <span style={{ color: "#0369a1aa", fontSize: 8 }}>{"(\u7406\u8bba" + r.tl.rec_ltl68_box + ", " + (isDirectFBAMarket(r) ? "\u73b0\u8d27\u7f3a" : "\u6d77\u5916\u4ed3\u7f3a") + r.tl.ltl_shortage + ")"}</span>}
                                    {r.tl.rec_ltl68 > 0 && r.tl.ltl_shortage === 0 && r.tl.rec_ltl68_actual > 0 && <span style={{ color: "#0369a199", fontSize: 8 }}>{"(" + Math.ceil(r.tl.rec_ltl68_actual / (r.boxQty || 1)) + "\u7bb1\u00d7" + (r.boxQty || 1) + "\u4ef6/\u7bb1)"}</span>}
                                  </div>
                                </div>
                                {(r.tl.ups_shortage > 0 || r.tl.ltl_shortage > 0) && <div style={{ fontSize: 8, color: "#d97706", marginTop: 2, fontWeight: 600 }}>{"\u26a0 " + (isDirectFBAMarket(r) ? "\u73b0\u8d27\u4e0d\u8db3" : "\u6d77\u5916\u4ed3\u4e0d\u8db3") + ", \u7f3a\u53e3\u5171" + (r.tl.ups_shortage + r.tl.ltl_shortage) + "\u4ef6 \u9700\u7b49\u5728\u5236/\u5de5\u5382/" + (isDirectFBAMarket(r) ? "\u4e0b\u65b0\u5355" : "\u6d77\u8fd0") + "\u8865\u8d27"}</div>}
                                {r.tl.owAvail === 0 && (r.tl.rec_ups37 > 0 || r.tl.rec_ltl68 > 0) && <div style={{ fontSize: 8, color: "#dc2626", marginTop: 2, fontWeight: 700 }}>{isDirectFBAMarket(r) ? "\ud83d\udeab \u73b0\u8d27\u4e3a\u96f6, \u9700\u4e0b\u5355\u6216\u7b49\u5728\u5236\u4ea4\u8d27" : "\ud83d\udeab \u6d77\u5916\u4ed3\u65e0\u5e93\u5b58, \u65e0\u6cd5\u53d1\u8d27"}</div>}
                                {r.recQtyFromExcel > 0 && <div style={{ fontSize: 8, color: "#7c3aed", marginTop: 2 }}>{"\u539fExcel\"\u5efa\u8bae\u53d1\u8d27\u6570\u91cf\": " + r.recQtyFromExcel + "\u4ef6"}</div>}
                                {(!r.boxQty || r.boxQty <= 1) && <div style={{ fontSize: 8, color: "#dc2626", marginTop: 2 }}>{"\u26a0 \u672a\u586b\u5199\u88c5\u7bb1\u91cf, \u5efa\u8bae\u4e3a\u9006\u63a8\u503c, \u5efa\u8bae\u8865\u586b\u88c5\u7bb1\u91cf\u540e\u91cd\u65b0\u8ba1\u7b97"}</div>}
                              </div>}
                              {/* 新增: 销量趋势(暴增/平稳/下跌) */}
                              {r.tl.trend3State && r.tl.trend3State !== "stable" && <div style={{ marginTop: 3, fontSize: 9, fontWeight: 700, color: r.tl.trend3State === "surge" ? "#dc2626" : "#7c3aed" }}>
                                {r.tl.trend3State === "surge" ? "\ud83d\udcc8 \u9500\u91cf\u8d8b\u52bf: \u66b4\u589e (A7\u6bd4A14-21\u9ad8\u8d8530%)" : "\ud83d\udcc9 \u9500\u91cf\u8d8b\u52bf: \u4e0b\u8dcc (A7\u6bd4A14-21\u4f4e\u8d8530%)"}
                              </div>}
                              {/* 新增: A7/F30 滚动周期显示 */}
                              {(r.a7 > 0 || r.f30Daily > 0) && <div style={{ marginTop: 3, padding: "2px 6px", background: "#f5f5f5", borderRadius: 3, fontSize: 8, color: T.tx3, display: "flex", gap: 8, flexWrap: "wrap" }}>
                                {r.a7 > 0 && <span>{"A7(\u8fc77\u5929\u65e5\u5747): "}<b>{r.a7.toFixed(1)}</b></span>}
                                {r.a7_14 > 0 && <span>{"A7-14: "}<b>{r.a7_14.toFixed(1)}</b></span>}
                                {r.a14_21 > 0 && <span>{"A14-21: "}<b>{r.a14_21.toFixed(1)}</b></span>}
                                {r.f30Daily > 0 && <span>{"F30\u65e5\u5747: "}<b>{r.f30Daily.toFixed(1)}</b></span>}
                                {r.avaDays > 0 && <span style={{ color: r.avaDays < 10 ? "#dc2626" : T.tx3 }}>{"Ava\u5929\u6570: "}<b>{r.avaDays.toFixed(0)}</b></span>}
                              </div>}
                              {facExcess > 0 && facStockTotal > 0 && <div style={{ fontSize: 8, color: T.tx3, marginTop: 2 }}>{"\u5de5\u5382\u5e93\u5b58" + facStockTotal + "\u4ef6\u53ef\u6682\u4e0d\u53d1\uff0c\u5f53\u524d\u5197\u4f59\u7ea6" + excessQty + "\u4ef6(" + excessDays + "\u5929)\uff0c\u7b49\u6d77\u5916\u4ed3\u6d88\u8017\u540e\u518d\u8865"}</div>}
                              {facExcess > 0 && facProdTotal > 0 && <div style={{ fontSize: 8, color: T.tx3, marginTop: 1 }}>{"\u5728\u5236" + facProdTotal + "\u4ef6\u5f85\u4ea4\u8d27\uff0c\u4f5c\u4e3a\u540e\u7eed\u50a8\u5907"}</div>}
                              {shouldShipNow > 0 && shouldShipNow < facStockTotal && <div style={{ fontSize: 8, color: "#d97706", marginTop: 2 }}>{"\ud83d\udca1 \u5de5\u5382\u5e93\u5b58\u5171" + facStockTotal + "\u4ef6\uff0c\u53ea\u9700\u53d1" + shouldShipNow + "\u4ef6\u5373\u53ef\u8fbe\u6807\uff0c\u5269\u4f59" + (facStockTotal - shouldShipNow) + "\u4ef6\u53ef\u6682\u5b58"}</div>}
                            </div>}
                          </div>;
                        })()}
                        {/* Breaks */}
                        {r.tl.breaks.length > 0 && <div style={{ marginTop: 3 }}>{r.tl.breaks.map(function(brk, bi) { return <div key={bi} style={{ padding: "3px 6px", borderRadius: 4, background: brk.color + "08", border: "1px solid " + brk.color + "18", marginBottom: 2, fontSize: 9, color: brk.color, fontWeight: 600 }}>{"\u26a0\ufe0f " + brk.title + " \u2014 " + brk.detail}</div>; })}</div>}
                        {r.tl.allGaps && r.tl.allGaps.length > 0 && <div style={{ marginTop: 3, padding: "4px 8px", background: "#fef2f2", borderRadius: 5, border: "1px solid #fecaca" }}>
                          <div style={{ fontSize: 8, fontWeight: 700, color: "#dc2626", marginBottom: 2 }}>{"\ud83d\udcc5 \u65ad\u8d27\u7a97\u53e3\u660e\u7ec6 (" + r.tl.allGaps.length + "\u6bb5\u65ad\u8d27)"}</div>
                          {r.tl.allGaps.map(function(g, gi) { return <div key={gi} style={{ fontSize: 8, color: "#dc2626", marginBottom: 1 }}>{"\u274c \u7b2c" + g.start + "\u5929(" + fmtD(addD(new Date(snapDate), g.start)) + ") \u2192 \u7b2c" + g.end + "\u5929(" + fmtD(addD(new Date(snapDate), g.end)) + ") \u65ad\u8d27" + g.days + "\u5929\uff0c\u635f\u5931\u7ea6" + g.qty + "\u4ef6"}</div>; })}
                        </div>}
                        {/* 三段库龄总览: FBA + 海外仓 + 工厂 */}
                        {(function() {
                          // FBA age from Sheet⑧
                          var fbaAgeData = AGE_B.map(function(b2) { return { l: b2.l, c: b2.c, v: r[b2.k] || 0 }; });
                          var fbaAgeTotal = fbaAgeData.reduce(function(a2, b2) { return a2 + b2.v; }, 0);
                          var fbaHighAge = (r.age160_190 || 0) + (r.age190p || 0);
                          var fbaHighAmt = (r.age160_190Amt || 0) + (r.age190pAmt || 0);
                          // OW age from batches
                          var owBatches2 = (e.batches || []).filter(function(b2) { return b2.type === "ow_batch"; });
                          var owAgeMax = owBatches2.length > 0 ? Math.max.apply(null, owBatches2.map(function(b2) { return b2.age || 0; })) : 0;
                          var owAgeAvg = owBatches2.length > 0 ? Math.round(owBatches2.reduce(function(a2, b2) { return a2 + (b2.age || 0) * b2.qty; }, 0) / Math.max(1, owBatches2.reduce(function(a2, b2) { return a2 + b2.qty; }, 0))) : 0;
                          // Factory age: today - deliveryDate (for stock already delivered)
                          var facBatches2 = (e.batches || []).filter(function(b2) { return b2.from === "\u5de5\u5382\u5e93\u5b58" && b2.qty > 0; });
                          var facAges = facBatches2.map(function(fb) { var d = diffD(fb.arriveDate, today()); return { qty: fb.qty, age: Math.max(0, d), contractNo: fb.contractNo || "" }; });
                          var facAgeMax = facAges.length > 0 ? Math.max.apply(null, facAges.map(function(a2) { return a2.age; })) : 0;
                          var hasAgeData = fbaAgeTotal > 0 || owBatches2.length > 0 || facAges.length > 0;
                          if (!hasAgeData) return null;
                          return <div style={{ marginTop: 4, padding: "6px 8px", background: "#fff", borderRadius: 6, border: "1px solid " + T.bd }}>
                            <div style={{ fontSize: 9, fontWeight: 700, color: T.tx, marginBottom: 4 }}>{"\ud83e\uddd3 \u4e09\u6bb5\u5e93\u9f84"}</div>
                            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                              {/* FBA库龄 */}
                              <div style={{ flex: "1 1 180px", padding: "4px 6px", borderRadius: 5, background: fbaHighAge > 0 ? "#fef2f2" : "#f0fdf4", border: "1px solid " + (fbaHighAge > 0 ? "#fecaca" : "#bbf7d0") }}>
                                <div style={{ fontSize: 8, fontWeight: 700, color: "#dc2626", marginBottom: 3 }}>{"FBA\u4ed3\u5e93\u9f84" + (fbaAgeTotal > 0 ? " (" + fbaAgeTotal + "\u4ef6)" : "")}</div>
                                {fbaAgeTotal > 0 && <div style={{ display: "flex", height: 8, borderRadius: 4, overflow: "hidden", background: T.bd, marginBottom: 3 }}>{fbaAgeData.filter(function(x) { return x.v > 0; }).map(function(x, i) { return <div key={i} title={x.l + ":" + x.v} style={{ width: (x.v / fbaAgeTotal * 100) + "%", background: x.c, minWidth: 3 }} />; })}</div>}
                                {fbaAgeTotal > 0 && <div style={{ display: "flex", gap: 3, flexWrap: "wrap" }}>{fbaAgeData.filter(function(x) { return x.v > 0; }).map(function(x, i) { return <span key={i} style={{ fontSize: 7, color: x.c, fontWeight: 600 }}>{x.v + " " + x.l}</span>; })}</div>}
                                {fbaHighAge > 0 && <div style={{ marginTop: 2, fontSize: 8, color: "#dc2626", fontWeight: 700 }}>{"\u26a0\ufe0f >160\u5929: " + fbaHighAge + "\u4ef6 \u00a5" + (fbaHighAmt / 10000).toFixed(2) + "\u4e07 \u2192 \u957f\u671f\u4ed3\u50a8\u8d39\u98ce\u9669"}</div>}
                                {r.age190p > 0 && <div style={{ fontSize: 7, color: "#dc2626" }}>{"\ud83d\udea8 >190\u5929: " + r.age190p + "\u4ef6 \u00a5" + (r.age190pAmt / 10000).toFixed(2) + "\u4e07 \u2192 \u5efa\u8bae\u7acb\u5373\u4fc3\u9500\u6e05\u4ed3"}</div>}
                                {fbaAgeTotal === 0 && <div style={{ fontSize: 8, color: T.tx3 }}>{"\u65e0\u6570\u636e"}</div>}
                              </div>
                              {/* 海外仓库龄 */}
                              <div style={{ flex: "1 1 140px", padding: "4px 6px", borderRadius: 5, background: owAgeMax > 300 ? "#fef2f2" : "#f0fdf4", border: "1px solid " + (owAgeMax > 300 ? "#fecaca" : "#bbf7d0") }}>
                                <div style={{ fontSize: 8, fontWeight: 700, color: "#d97706", marginBottom: 3 }}>{"\u6d77\u5916\u4ed3\u5e93\u9f84" + (owBatches2.length > 0 ? " (" + owBatches2.length + "\u6279)" : "")}</div>
                                {owBatches2.length > 0 && <div style={{ fontSize: 9 }}><span style={{ fontWeight: 700, color: owAgeMax > 300 ? "#dc2626" : owAgeMax > 180 ? "#d97706" : "#059669" }}>{"\u6700\u957f" + owAgeMax + "\u5929"}</span><span style={{ color: T.tx3, marginLeft: 4 }}>{"\u52a0\u6743\u5747" + owAgeAvg + "\u5929"}</span></div>}
                                {owAgeMax > 300 && <div style={{ marginTop: 2, fontSize: 7, color: "#dc2626" }}>{"\u26a0\ufe0f \u6709\u6279\u6b21\u8d85300\u5929\uff0c\u5efa\u8bae\u4f18\u5148\u53d1\u8d27\u6216\u4fc3\u9500"}</div>}
                                {owBatches2.length === 0 && <div style={{ fontSize: 8, color: T.tx3 }}>{"\u65e0\u5e93\u5b58"}</div>}
                              </div>
                              {/* 工厂库龄 */}
                              <div style={{ flex: "1 1 140px", padding: "4px 6px", borderRadius: 5, background: facAgeMax > 30 ? "#fffbeb" : "#f0fdf4", border: "1px solid " + (facAgeMax > 30 ? "#fef3c7" : "#bbf7d0") }}>
                                <div style={{ fontSize: 8, fontWeight: 700, color: "#059669", marginBottom: 3 }}>{"\u5de5\u5382\u5e93\u9f84" + (facAges.length > 0 ? " (" + facAges.length + "\u6279)" : "")}</div>
                                {facAges.map(function(fa, fi) { return <div key={fi} style={{ fontSize: 8, color: fa.age > 30 ? "#d97706" : "#059669" }}>{fa.qty + "\u4ef6 " + (fa.contractNo ? fa.contractNo + " " : "") + (fa.age > 0 ? "\u5df2\u5728\u5382" + fa.age + "\u5929" : "\u5f85\u4ea4\u8d27")}</div>; })}
                                {facAgeMax > 30 && <div style={{ marginTop: 2, fontSize: 7, color: "#d97706" }}>{"\u26a0\ufe0f \u5de5\u5382\u5e93\u5b58\u8d85" + facAgeMax + "\u5929\uff0c\u5360\u7528\u8d44\u91d1+\u5e93\u4f4d"}</div>}
                                {facAges.length === 0 && <div style={{ fontSize: 8, color: T.tx3 }}>{"\u65e0\u5e93\u5b58"}</div>}
                              </div>
                            </div>
                          </div>;
                        })()}
                      </div>
                      {/* Actions */}
                      <div style={{ padding: "6px 8px", background: "#fffbeb", borderRadius: 6, border: "1px solid #fef3c7" }}>
                        {r.tl.actions.map(function(act, ai) { return <div key={ai} style={{ padding: "4px 6px", borderRadius: 4, background: "#fff", border: "1.5px solid " + act.c + "20", marginBottom: 3 }}><div style={{ fontSize: 10, fontWeight: 700, color: act.c }}>{act.icon + " " + act.t}</div>{act.s.map(function(st, si) { return <div key={si} style={{ fontSize: 9, color: T.tx, paddingLeft: 14 }}>{"\u2022 " + st}</div>; })}</div>; })}
                      </div>
                      {/* 📦 发货拆单执行 */}
                      {(function() {
                        var shipQty = e.shipOW || 0;
                        if (shipQty <= 0) return null;
                        var bxQty = r.boxQty || 1;
                        var totalBoxes = Math.ceil(shipQty / bxQty);
                        var boxWgt = r.weight || 0;
                        var boxL = r.len || 0; var boxW = r.wid || 0; var boxH = r.hei || 0;
                        var cbmPerBox = boxL * boxW * boxH;
                        var sizeClass = r.prodClass || "\u672a\u5206\u7c7b";
                        var maxBox = pipe.maxBoxBatch || 200;
                        var tailBoxThreshold = pipe.tailBoxMerge || 5; // 尾量≤5箱全发走

                        // ===== FIFO: sort batches by age DESC (oldest first) =====
                        var owBatches3 = (e.batches || []).filter(function(b2) { return b2.type === "ow_batch" && b2.qty > 0; }).sort(function(a2, b2) { return (b2.age || 0) - (a2.age || 0); });

                        var whMap = {};
                        var whOrder = [];
                        owBatches3.forEach(function(b2) {
                          if (!whMap[b2.from]) { whMap[b2.from] = { warehouse: b2.from, totalQty: 0, oldestAge: b2.age || 0 }; whOrder.push(b2.from); }
                          whMap[b2.from].totalQty += b2.qty;
                        });

                        // Allocate FIFO with tail-merging rule
                        var shipments = [];
                        var tailMerges = []; // track which warehouses had tail merged
                        var remaining = shipQty;
                        whOrder.forEach(function(whName) {
                          if (remaining <= 0) return;
                          var wh = whMap[whName];
                          var needQty = Math.min(remaining, wh.totalQty);
                          var actualQty = needQty;
                          // Tail rule: if we'd leave ≤threshold boxes, take all
                          var leftoverQty = wh.totalQty - needQty;
                          var leftoverBoxes = Math.ceil(leftoverQty / bxQty);
                          if (leftoverQty > 0 && leftoverBoxes <= tailBoxThreshold && leftoverBoxes > 0) {
                            actualQty = wh.totalQty;
                            tailMerges.push({ warehouse: whName, extraQty: leftoverQty, extraBoxes: leftoverBoxes });
                          }
                          remaining -= needQty; // shortfall calc based on original need, not tail bonus

                          // Split this warehouse's allocation into shipments of ≤maxBox boxes
                          var qtyLeft = actualQty;
                          var bNum = 1;
                          while (qtyLeft > 0) {
                            var maxQtyThisShip = maxBox * bxQty;
                            var shipQty2 = Math.min(qtyLeft, maxQtyThisShip);
                            var shipBoxes = Math.ceil(shipQty2 / bxQty);
                            var shipWgt = Math.round(shipBoxes * boxWgt * 10) / 10;
                            var shipCBM = Math.round(shipBoxes * cbmPerBox * 1000) / 1000;
                            shipments.push({
                              warehouse: whName,
                              whBatchNo: bNum,
                              oldestAge: wh.oldestAge,
                              boxes: shipBoxes,
                              qty: shipQty2,
                              wgtKg: shipWgt,
                              wgtLb: Math.round(shipWgt * 2.20462 * 10) / 10,
                              cbm: shipCBM,
                              sizeClass: sizeClass
                            });
                            qtyLeft -= shipQty2;
                            bNum++;
                          }
                        });
                        shipments.forEach(function(sh, idx) { sh.batchNo = idx + 1; });

                        var shortfall = remaining;
                        var totalWgtKg = Math.round(totalBoxes * boxWgt * 10) / 10;
                        var totalCBM = Math.round(totalBoxes * cbmPerBox * 1000) / 1000;
                        var actualTotalQty = shipments.reduce(function(a2, b2) { return a2 + b2.qty; }, 0);

                        return <div style={{ marginTop: 5, padding: "6px 8px", background: "#f0f9ff", borderRadius: 6, border: "1px solid #bae6fd" }}>
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 5, flexWrap: "wrap", gap: 4 }}>
                            <div style={{ fontSize: 9, fontWeight: 700, color: "#0369a1" }}>{"\ud83d\udce6 \u53d1\u8d27\u62c6\u5355 | " + sizeClass + " | \u6bcf\u6279\u2264" + maxBox + "\u7bb1 | \u5c3e\u91cf\u2264" + tailBoxThreshold + "\u7bb1\u5168\u53d1 | FIFO"}</div>
                            <div style={{ fontSize: 8, color: T.tx3 }}>{"\u8ba1\u5212" + shipQty + "\u4ef6\u2192\u5b9e\u53d1" + actualTotalQty + "\u4ef6=" + shipments.reduce(function(a2,b2){return a2+b2.boxes;},0) + "\u7bb1"}</div>
                          </div>
                          {/* Tail merge notifications */}
                          {tailMerges.length > 0 && <div style={{ marginBottom: 4, padding: "3px 6px", borderRadius: 4, background: "#fef3c7", border: "1px solid #fde68a", fontSize: 8, color: "#92400e" }}>
                            <span style={{ fontWeight: 700 }}>{"\ud83d\udcdd \u5c3e\u91cf\u5408\u5e76: "}</span>
                            {tailMerges.map(function(tm, tmi) { return (tmi > 0 ? " | " : "") + tm.warehouse + "\u5269\u4f59" + tm.extraBoxes + "\u7bb1(" + tm.extraQty + "\u4ef6)\u4e00\u5e76\u53d1\u8d70"; }).join("")}
                          </div>}
                          {/* Shipment table */}
                          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 8, marginBottom: 4 }}>
                            <thead><tr style={{ background: "#e0f2fe" }}>
                              {["\u8d27\u4ef6#", "\u6d77\u5916\u4ed3", "\u5206\u7c7b", "\u7bb1\u6570", "\u6570\u91cf", "\u91cd\u91cf(kg)", "\u91cd\u91cf(lb)", "\u4f53\u79ef(CBM)", "SPD$/kg", "LTL$/CBM", "\u63a8\u8350", "\u53d1\u8d27\u65b9\u5f0f"].map(function(h, hi) {
                                return <th key={hi} style={{ padding: "3px 4px", textAlign: hi > 2 ? "right" : "left", color: "#0c4a6e", fontWeight: 600, borderBottom: "1px solid #bae6fd" }}>{h}</th>;
                              })}
                            </tr></thead>
                            <tbody>{shipments.map(function(sh, si) {
                              var spdP = e["spd_" + si] || 0;
                              var ltlP = e["ltl_" + si] || 0;
                              var spdT = Math.round(spdP * sh.wgtKg * 100) / 100;
                              var ltlT = Math.round(ltlP * sh.cbm * 100) / 100;
                              var rec = spdT > 0 && ltlT > 0 ? (spdT <= ltlT ? "SPD" : "LTL") : "";
                              var recC = rec === "SPD" ? "#7c3aed" : rec === "LTL" ? "#d97706" : T.tx3;
                              var carrier = e["carrier_" + si] || (rec === "SPD" ? "UPS" : "LTL"); // default follow rec
                              return <tr key={si} style={{ borderBottom: "1px solid #e0f2fe", background: si % 2 === 0 ? "#fff" : "#f8fafc" }}>
                                <td style={{ fontWeight: 700, color: "#0369a1" }}>{"\u8d27\u4ef6" + sh.batchNo}</td>
                                <td><Chip color={sh.warehouse.indexOf("\u591a\u53d1") >= 0 ? "#d97706" : (sh.warehouse.indexOf("BP") >= 0 || sh.warehouse.indexOf("BEST") >= 0) ? "#059669" : sh.warehouse.indexOf("\u672a\u534a") >= 0 ? "#2563eb" : "#7c3aed"}>{sh.warehouse}</Chip></td>
                                <td><Chip color="#64748b">{sh.sizeClass}</Chip></td>
                                <td style={{ textAlign: "right", fontWeight: 700 }}>{sh.boxes}</td>
                                <td style={{ textAlign: "right" }}>{sh.qty}</td>
                                <td style={{ textAlign: "right" }}>{sh.wgtKg}</td>
                                <td style={{ textAlign: "right" }}>{sh.wgtLb}</td>
                                <td style={{ textAlign: "right" }}>{sh.cbm}</td>
                                <td style={{ textAlign: "right" }}><input type="number" step="0.01" value={spdP || ""} placeholder="0" onChange={function(ev) { setE(r.id, "spd_" + si, Number(ev.target.value) || 0); }} style={{ width: 45, padding: "1px 2px", borderRadius: 3, border: "1px solid #7c3aed30", fontSize: 9, color: "#7c3aed", textAlign: "right", outline: "none" }} /></td>
                                <td style={{ textAlign: "right" }}><input type="number" step="0.01" value={ltlP || ""} placeholder="0" onChange={function(ev) { setE(r.id, "ltl_" + si, Number(ev.target.value) || 0); }} style={{ width: 45, padding: "1px 2px", borderRadius: 3, border: "1px solid #d9770630", fontSize: 9, color: "#d97706", textAlign: "right", outline: "none" }} /></td>
                                <td style={{ textAlign: "center" }}>{rec ? <span style={{ fontWeight: 700, color: recC }}>{rec + " $" + (rec === "SPD" ? spdT.toFixed(0) : ltlT.toFixed(0))}</span> : <span style={{ color: T.tx3 }}>{"\u2014"}</span>}</td>
                                <td style={{ textAlign: "center" }}>
                                  <select value={carrier} onChange={function(ev) { setE(r.id, "carrier_" + si, ev.target.value); }} style={{ padding: "1px 3px", borderRadius: 3, border: "1px solid " + (carrier === "UPS" ? "#7c3aed40" : carrier === "BOTH" ? "#059669" + "40" : "#d9770640"), fontSize: 9, fontWeight: 700, color: carrier === "UPS" ? "#7c3aed" : carrier === "BOTH" ? "#059669" : "#d97706", background: "#fff", cursor: "pointer" }}>
                                    <option value="UPS">UPS</option>
                                    <option value="LTL">LTL</option>
                                    {(sh.warehouse.indexOf("BP") >= 0 || sh.warehouse.indexOf("BEST") >= 0) && <option value="BOTH">BOTH LABELS</option>}
                                  </select>
                                </td>
                              </tr>;
                            })}</tbody>
                          </table>
                          {shortfall > 0 && <div style={{ padding: "3px 6px", borderRadius: 4, background: "#fef2f2", border: "1px solid #fecaca", marginBottom: 4, fontSize: 8, color: "#dc2626", fontWeight: 600 }}>{"\u26a0\ufe0f \u6d77\u5916\u4ed3\u5e93\u5b58\u4e0d\u8db3\uff0c\u8fd8\u5dee" + shortfall + "\u4ef6\u65e0\u6cd5\u5206\u914d\u4ed3\u5e93\uff0c\u9700\u7b49\u56fd\u5185\u5230\u8d27"}</div>}
                          {/* 亚马逊后台回填: SHIPPING ID / FBA仓码 / 箱号范围 (每个海外仓一组) */}
                          {whOrder.length > 0 && <div style={{ padding: "5px 8px", borderRadius: 5, background: "#faf5ff", border: "1px solid #e9d5ff", marginBottom: 4 }}>
                            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 3 }}>
                              <div style={{ fontSize: 8, fontWeight: 700, color: "#7c3aed" }}>{"\ud83c\udd94 \u4e9a\u9a6c\u900a\u521b\u5efa\u8d27\u4ef6\u540e\u56de\u586b\uff08\u6bcf\u4ed3\u4e00\u7ec4\uff09"}</div>
                              {(e.shippingLog || []).length > 0 && <div style={{ fontSize: 8, color: "#7c3aed", fontWeight: 600 }}>{"\ud83d\udccb \u53f0\u5e10\u5df2\u8bb0" + (e.shippingLog || []).length + "\u6761"}</div>}
                            </div>
                            {whOrder.map(function(whName) {
                              var logList = e.shippingLog || [];
                              var whHistory = logList.filter(function(l) { return l.fromWh === whName; });
                              var fbaOptions = [...new Set(whHistory.map(function(l) { return l.fbaCode; }).filter(Boolean))];
                              var whTotal = whMap[whName] ? whMap[whName].totalQty : 0;
                              return <div key={whName} style={{ display: "flex", gap: 4, alignItems: "center", marginBottom: 2, flexWrap: "wrap" }}>
                                <Chip color="#7c3aed">{whName + " " + whTotal + "\u4ef6"}</Chip>
                                <span style={{ fontSize: 8, color: T.tx3 }}>{"SHIPPING ID:"}</span>
                                <input type="text" value={e["shipId_" + whName] || ""} placeholder="FBA19..." onChange={function(ev) { setE(r.id, "shipId_" + whName, ev.target.value); }} style={{ width: 110, padding: "2px 4px", borderRadius: 3, border: "1px solid #7c3aed30", fontSize: 9, outline: "none", fontFamily: "monospace" }} />
                                <span style={{ fontSize: 8, color: T.tx3 }}>{"FBA\u4ed3\u7801:"}</span>
                                {fbaOptions.length > 0 ? (
                                  <select value={e["fbaCode_" + whName] || ""} onChange={function(ev) { setE(r.id, "fbaCode_" + whName, ev.target.value); }} style={{ width: 80, padding: "2px 4px", borderRadius: 3, border: "1px solid #7c3aed60", fontSize: 9, outline: "none", fontFamily: "monospace", background: "#faf5ff" }}>
                                    <option value="">{"-\u65b0\u586b-"}</option>
                                    {fbaOptions.map(function(fb) {
                                      var cnt = whHistory.filter(function(l) { return l.fbaCode === fb; }).length;
                                      return <option key={fb} value={fb}>{fb + " (" + cnt + "\u6b21)"}</option>;
                                    })}
                                  </select>
                                ) : (
                                  <input type="text" value={e["fbaCode_" + whName] || ""} placeholder="MDT4" onChange={function(ev) { setE(r.id, "fbaCode_" + whName, ev.target.value); }} style={{ width: 60, padding: "2px 4px", borderRadius: 3, border: "1px solid #7c3aed30", fontSize: 9, outline: "none", fontFamily: "monospace" }} />
                                )}
                                {(e["fbaCode_" + whName] === "" || !fbaOptions.includes(e["fbaCode_" + whName])) && fbaOptions.length > 0 && (
                                  <input type="text" value={e["fbaCodeNew_" + whName] || ""} placeholder="\u6216\u8f93\u5165\u65b0\u4ed3" onChange={function(ev) { setE(r.id, "fbaCodeNew_" + whName, ev.target.value); setE(r.id, "fbaCode_" + whName, ev.target.value); }} style={{ width: 70, padding: "2px 4px", borderRadius: 3, border: "1px dashed #7c3aed30", fontSize: 9, outline: "none", fontFamily: "monospace" }} />
                                )}
                                <span style={{ fontSize: 8, color: T.tx3 }}>{"\u7bb1\u53f7:"}</span>
                                <input type="text" value={e["boxRange_" + whName] || ""} placeholder="FBA19...-FBA19..." onChange={function(ev) { setE(r.id, "boxRange_" + whName, ev.target.value); }} style={{ flex: "1 1 140px", padding: "2px 4px", borderRadius: 3, border: "1px solid #7c3aed30", fontSize: 9, outline: "none", fontFamily: "monospace" }} />
                              </div>;
                            })}
                            {/* 确认发货入账按钮 */}
                            <div style={{ marginTop: 5, display: "flex", gap: 6, alignItems: "center" }}>
                              <button onClick={function() {
                                var today2 = new Date().toISOString().slice(0, 10);
                                var newEntries = [];
                                whOrder.forEach(function(whName) {
                                  var shipId = e["shipId_" + whName];
                                  var fbaCode = e["fbaCode_" + whName];
                                  var qty = whMap[whName] ? whMap[whName].totalQty : 0;
                                  if (shipId && fbaCode && qty > 0) {
                                    newEntries.push({ date: today2, fromWh: whName, fbaCode: fbaCode, qty: qty, shipId: shipId, boxRange: e["boxRange_" + whName] || "" });
                                  }
                                });
                                if (newEntries.length === 0) {
                                  alert("\u8bf7\u81f3\u5c11\u586b\u5165\u4e00\u4e2a\u6d77\u5916\u4ed3\u7684SHIPPING ID\u548cFBA\u4ed3\u7801");
                                  return;
                                }
                                var curLog = (e.shippingLog || []).slice();
                                var merged = curLog.concat(newEntries);
                                setE(r.id, "shippingLog", merged);
                                // 清空回填区,准备下次
                                whOrder.forEach(function(whName) {
                                  setE(r.id, "shipId_" + whName, "");
                                  setE(r.id, "boxRange_" + whName, "");
                                });
                                alert("\u2705 \u5df2\u5199\u5165\u53d1\u8d27\u53f0\u5e10: " + newEntries.length + "\u6761\u8bb0\u5f55");
                              }} style={{ padding: "3px 10px", borderRadius: 4, border: "none", background: "#059669", color: "#fff", fontSize: 9, fontWeight: 700, cursor: "pointer" }}>{"\u2705 \u786e\u8ba4\u53d1\u8d27\u5165\u8d26"}</button>
                              {(e.shippingLog || []).length > 0 && <button onClick={function() { setE(r.id, "_showLog", !e._showLog); }} style={{ padding: "3px 10px", borderRadius: 4, border: "1px solid #7c3aed30", background: "#7c3aed08", color: "#7c3aed", fontSize: 9, fontWeight: 600, cursor: "pointer" }}>{(e._showLog ? "\u2303 \u9690\u85cf" : "\u2304 \u663e\u793a") + "\u53d1\u8d27\u53f0\u5e10(" + (e.shippingLog || []).length + ")"}</button>}
                            </div>
                            {/* 台帐展开显示 */}
                            {e._showLog && (e.shippingLog || []).length > 0 && <div style={{ marginTop: 6, padding: "6px 8px", background: "#fff", border: "1px dashed #7c3aed40", borderRadius: 4 }}>
                              <div style={{ fontSize: 9, fontWeight: 700, color: "#7c3aed", marginBottom: 4 }}>{"\ud83d\udccb \u53d1\u8d27\u53f0\u5e10 \u5171" + (e.shippingLog || []).length + "\u6761"}</div>
                              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 9 }}>
                                <thead>
                                  <tr style={{ background: "#faf5ff" }}>
                                    <th style={{ padding: 3, textAlign: "left", fontSize: 8, color: T.tx3 }}>日期</th>
                                    <th style={{ padding: 3, textAlign: "left", fontSize: 8, color: T.tx3 }}>海外仓</th>
                                    <th style={{ padding: 3, textAlign: "left", fontSize: 8, color: T.tx3 }}>FBA仓</th>
                                    <th style={{ padding: 3, textAlign: "right", fontSize: 8, color: T.tx3 }}>件数</th>
                                    <th style={{ padding: 3, textAlign: "left", fontSize: 8, color: T.tx3 }}>SHIPPING ID</th>
                                    <th style={{ padding: 3, textAlign: "center", fontSize: 8, color: T.tx3 }}>操作</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {(e.shippingLog || []).slice().reverse().map(function(log, li) {
                                    var origIdx = (e.shippingLog || []).length - 1 - li;
                                    return <tr key={li} style={{ borderBottom: "1px solid #f1f5f9" }}>
                                      <td style={{ padding: 3, fontSize: 8 }}>{log.date}</td>
                                      <td style={{ padding: 3, fontSize: 8 }}>{log.fromWh}</td>
                                      <td style={{ padding: 3, fontSize: 8, fontWeight: 700, color: "#7c3aed" }}>{log.fbaCode}</td>
                                      <td style={{ padding: 3, fontSize: 8, textAlign: "right" }}>{log.qty}</td>
                                      <td style={{ padding: 3, fontSize: 8, fontFamily: "monospace" }}>{log.shipId}</td>
                                      <td style={{ padding: 3, fontSize: 8, textAlign: "center" }}>
                                        <button onClick={function() {
                                          if (!confirm("\u5220\u9664\u8fd9\u6761\u8bb0\u5f55?")) return;
                                          var newLog = (e.shippingLog || []).slice();
                                          newLog.splice(origIdx, 1);
                                          setE(r.id, "shippingLog", newLog);
                                        }} style={{ padding: "1px 5px", borderRadius: 2, border: "1px solid #dc262640", background: "#dc262608", color: "#dc2626", fontSize: 8, cursor: "pointer" }}>{"\u5220\u9664"}</button>
                                      </td>
                                    </tr>;
                                  })}
                                </tbody>
                              </table>
                              {/* 统计摘要 */}
                              {(function() {
                                var log = e.shippingLog || [];
                                var byFba = {};
                                log.forEach(function(l) { byFba[l.fbaCode] = (byFba[l.fbaCode] || 0) + 1; });
                                var summary = Object.entries(byFba).sort(function(a, b) { return b[1] - a[1]; }).map(function(p) { return p[0] + "(" + p[1] + "\u6b21)"; }).join("  ");
                                var totalQty = log.reduce(function(s, l) { return s + (l.qty || 0); }, 0);
                                return <div style={{ marginTop: 5, padding: "4px 6px", background: "#faf5ff", borderRadius: 3, fontSize: 8, color: "#7c3aed" }}>
                                  {"\u603b\u8ba1: " + log.length + "\u6b21\u53d1\u8d27 | \u5171" + totalQty + "\u4ef6 | \u76ee\u7684\u5730: " + summary}
                                </div>;
                              })()}
                            </div>}
                          </div>}
                          {/* 单SKU导出 */}
                          <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginBottom: 4 }}>
                            <button onClick={function() { setPreviewModal({ row: r }); }} style={{ padding: "3px 8px", borderRadius: 4, border: "none", background: "#1e3a8a", color: "#fff", fontSize: 9, fontWeight: 700, cursor: "pointer" }}>{"\ud83d\udc41 \u9884\u89c8\u53d1\u8d27\u6307\u4ee4"}</button>
                            <button onClick={function() { setShipModal({ rows: [r] }); }} style={{ padding: "3px 8px", borderRadius: 4, border: "none", background: "#dc2626", color: "#fff", fontSize: 9, fontWeight: 700, cursor: "pointer" }}>{"\ud83d\udce6 \u53d1\u8d27\u51c6\u5907\u5361"}</button>
                            <button onClick={function() { exportManifest([r]); }} style={{ padding: "3px 8px", borderRadius: 4, border: "1px solid #0369a140", background: "#0369a108", color: "#0369a1", fontSize: 9, fontWeight: 700, cursor: "pointer" }}>{"\u2193 \u4e9a\u9a6c\u900aManifest"}</button>
                            {whOrder.some(function(w) { return w.indexOf("\u4e5d\u65b9") >= 0 && w.indexOf("\u4e2d\u8f6c") < 0; }) && <button onClick={function() { exportJiufang([r]); }} style={{ padding: "3px 8px", borderRadius: 4, border: "1px solid #d9770640", background: "#d9770608", color: "#d97706", fontSize: 9, fontWeight: 700, cursor: "pointer" }}>{"\u2193 \u4e5d\u65b9\u53d1\u8d27\u6307\u4ee4"}</button>}
                            {whOrder.some(function(w) { return w.indexOf("\u672a\u534a") >= 0; }) && <button onClick={function() { exportWeiban([r]); }} style={{ padding: "3px 8px", borderRadius: 4, border: "1px solid #2563eb40", background: "#2563eb08", color: "#2563eb", fontSize: 9, fontWeight: 700, cursor: "pointer" }}>{"\u2193 \u672a\u534a\u53d1\u8d27\u6307\u4ee4"}</button>}
                            {whOrder.some(function(w) { return w.indexOf("BP") >= 0 || w.indexOf("BEST") >= 0; }) && <button onClick={function() { exportBPOperate([r]); exportBPInvoice([r]); }} style={{ padding: "3px 8px", borderRadius: 4, border: "1px solid #05966940", background: "#05966908", color: "#059669", fontSize: 9, fontWeight: 700, cursor: "pointer" }}>{"\u2193 BP(Operate+Invoice)"}</button>}
                            <button onClick={function() { exportDarongshu([r]); }} style={{ padding: "3px 8px", borderRadius: 4, border: "1px solid #05966940", background: "#05966908", color: "#059669", fontSize: 9, fontWeight: 700, cursor: "pointer" }}>{"\u2193 \u5927\u69d5\u6811LTL"}</button>
                            <button onClick={function() { exportAllTemplates([r]); }} style={{ padding: "3px 8px", borderRadius: 4, border: "1px solid #dc262640", background: "#dc262608", color: "#dc2626", fontSize: 9, fontWeight: 700, cursor: "pointer" }}>{"\u2b07 \u4e00\u952e\u5bfc\u51fa\u5168\u90e8"}</button>
                          </div>
                          {/* Summary per warehouse */}
                          <div style={{ padding: "4px 8px", borderRadius: 4, background: "#f0fdf4", border: "1px solid #bbf7d0", fontSize: 8, color: "#166534" }}>
                            <div style={{ fontWeight: 700, marginBottom: 2 }}>{"\ud83d\udcdd \u53d1\u8d27\u6307\u4ee4\u6458\u8981 (" + shipments.length + "\u4e2a\u8d27\u4ef6)"}</div>
                            <div>{"SKU: " + r.itemCode + " | ASIN: " + r.asin + " | " + sizeClass}</div>
                            {shipments.map(function(sh, si) {
                              return <div key={si} style={{ marginTop: 2, padding: "2px 4px", background: "#fff", borderRadius: 3, border: "1px solid #bbf7d0" }}>
                                {"\u8d27\u4ef6" + sh.batchNo + ": " + sh.warehouse + " \u53d1 " + sh.qty + "\u4ef6=" + sh.boxes + "\u7bb1 | " + sh.wgtKg + "kg/" + sh.wgtLb + "lb | " + sh.cbm + "CBM" + (e["spd_" + si] || e["ltl_" + si] ? " | " + (e["spd_" + si] && e["ltl_" + si] ? ((e["spd_" + si] * sh.wgtKg <= e["ltl_" + si] * sh.cbm) ? "SPD" : "LTL") : (e["spd_" + si] ? "SPD" : "LTL")) : "")}
                              </div>;
                            })}
                            {e.orderNo && <div style={{ marginTop: 2 }}>{"\u5408\u540c\u53f7: " + e.orderNo}</div>}
                          </div>
                        </div>;
                      })()}
                    </td></tr>
                  ];
                })}</tbody>
              </table>
            </div>
          </div>
        </div>}

        {/* SC VIEW */}
        {baseRows.length > 0 && role === "sc" && <div>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "5px 10px", background: "#fff", borderRadius: 6, border: "1px solid " + T.bd, marginBottom: 6, flexWrap: "wrap", gap: 4 }}>
            <span style={{ fontSize: 9, color: T.tx3 }}>{"\u5df2\u786e\u8ba4 " + rows.filter(function(r2) { return r2.e.confirmed; }).length + " SKU"}</span>
            <div style={{ display: "flex", gap: 3, alignItems: "center" }}>
              <button onClick={exportSC} style={{ padding: "3px 10px", borderRadius: 5, border: "1px solid #05966930", background: "#05966908", color: "#059669", fontSize: 9, fontWeight: 700, cursor: "pointer" }}>{"\u2193 \u91c7\u8d2d\u8ba1\u5212CSV"}</button>
              <button onClick={function() { scFileRef.current && scFileRef.current.click(); }} style={{ padding: "3px 10px", borderRadius: 5, border: "1px solid #7c3aed30", background: "#7c3aed08", color: "#7c3aed", fontSize: 9, fontWeight: 700, cursor: "pointer" }}>{"\u2191 \u4e0a\u4f20\u56de\u4f20\u6570\u636e"}</button>
              <input ref={scFileRef} type="file" accept=".csv" hidden onChange={function(ev) { handleSCUpload(ev.target.files[0]); ev.target.value = ""; }} />
            </div>
          </div>
          {(function() {
            var conf = rows.filter(function(r) { return r.e.confirmed; });
            var bf = {};
            conf.forEach(function(r) { var f = r.factory || "?"; if (!bf[f]) bf[f] = { ow: 0, fac: 0, need: 0, items: [] }; bf[f].ow += r.e.shipOW; bf[f].fac += r.e.shipFac; bf[f].need += r.needOrder; bf[f].items.push(r); });
            return Object.entries(bf).map(function(entry) {
              var fac = entry[0], d = entry[1];
              return <div key={fac} style={{ background: "#fff", borderRadius: 7, border: "1px solid " + T.bd, marginBottom: 8, overflow: "hidden" }}>
                <div style={{ padding: "8px 12px", background: T.sec, borderBottom: "1px solid " + T.bd, display: "flex", justifyContent: "space-between" }}>
                  <span style={{ fontSize: 12, fontWeight: 800 }}>{"\ud83c\udfed" + fac + " " + d.items.length + "SKU"}</span>
                  <div style={{ display: "flex", gap: 8 }}>
                    <div><div style={{ fontSize: 7, color: T.tx3 }}>{"\u4ed3\u53d1"}</div><div style={{ fontSize: 14, fontWeight: 800, color: "#d97706" }}>{d.ow.toLocaleString()}</div></div>
                    <div><div style={{ fontSize: 7, color: T.tx3 }}>{"\u5382\u53d1"}</div><div style={{ fontSize: 14, fontWeight: 800, color: "#2563eb" }}>{d.fac.toLocaleString()}</div></div>
                    <div><div style={{ fontSize: 7, color: T.tx3 }}>{"\u4e0b\u5355"}</div><div style={{ fontSize: 14, fontWeight: 800, color: d.need > 0 ? "#dc2626" : "#059669" }}>{d.need > 0 ? d.need.toLocaleString() : "\u2713"}</div></div>
                  </div>
                </div>
                <table style={{ width: "100%", borderCollapse: "collapse" }}>
                  <thead><tr style={{ background: "#fafbfc" }}>{["\u7f16\u53f7", "\u4eba", "\u5408\u540c\u53f7", "\u5929", "\u4ed3\u53d1", "\u5382\u53d1", "\u5382\u4f59", "\u4e0b\u5355", "\u4ea4\u671f", "FBA\u65ad", "\u5907\u6ce8"].map(function(h, hi) { return <th key={hi} style={{ textAlign: hi > 2 ? "right" : "left", color: T.tx2, borderBottom: "1px solid " + T.bd }}>{h}</th>; })}</tr></thead>
                  <tbody>{d.items.map(function(r) { return <tr key={r.id} style={{ borderBottom: "1px solid " + T.bd }}>
                    <td style={{ fontWeight: 600 }}>{r.itemCode}</td><td style={{ color: T.tx2 }}>{r.owner}</td>
                    <td style={{ color: "#7c3aed" }}>{r.e.orderNo || "\u2014"}</td>
                    <td style={{ textAlign: "right", color: "#d97706" }}>{r.e.targetDays || globalTarget}</td>
                    <td style={{ textAlign: "right", color: "#d97706", fontWeight: 700 }}>{r.e.shipOW > 0 ? r.e.shipOW : "\u2014"}</td>
                    <td style={{ textAlign: "right", color: "#2563eb", fontWeight: 700 }}>{r.e.shipFac > 0 ? r.e.shipFac : "\u2014"}</td>
                    <td style={{ textAlign: "right", color: "#d97706" }}>{r.facRem}</td>
                    <td style={{ textAlign: "right", fontWeight: 700, color: r.needOrder > 0 ? "#dc2626" : "#059669" }}>{r.needOrder > 0 ? r.needOrder : "\u2713"}</td>
                    <td style={{ textAlign: "right", color: T.tx2 }}>{fmtD(addD(new Date(snapDate), pipe.factoryLead))}</td>
                    <td style={{ textAlign: "right", fontWeight: 700, color: r.tl.fbaDays < pipe.ltlWarn ? "#dc2626" : T.tx2 }}>{r.tl.fbaOutDate}</td>
                    <td style={{ color: "#7c3aed", fontSize: 9 }}>{r.e.note}</td>
                  </tr>; })}</tbody>
                </table>
              </div>;
            });
          })()}
          {rows.filter(function(r) { return r.e.confirmed; }).length === 0 && <div style={{ padding: 30, textAlign: "center", color: T.tx3 }}>{"\u8fd0\u8425\u5c1a\u672a\u786e\u8ba4"}</div>}
        </div>}

        {/* ============== "今日待发" 视图 ============== */}
        {baseRows.length > 0 && role === "ship" && (function() {
          // 收集所有有发货数量的SKU
          var shipRows = rows.filter(function(r) { return (r.e.shipOW || 0) > 0; });
          // 计算所有货件
          var allShipments = [];
          shipRows.forEach(function(r) {
            var split = splitShipments(r);
            split.shipments.forEach(function(sh) {
              allShipments.push(Object.assign({}, sh, {
                rowId: r.id, rowRef: r,
                selected: r.e["shipSel_" + sh.si] !== false,  // 默认选中
                carrier: r.e["carrier_" + sh.si] || "LTL",
                shipId: r.e["shipId_" + sh.warehouse] || "",
                fbaCode: r.e["fbaCode_" + sh.warehouse] || ""
              }));
            });
          });
          var selectedShipments = allShipments.filter(function(sh) { return sh.selected; });
          var totalQty = selectedShipments.reduce(function(s, sh) { return s + sh.qty; }, 0);
          var totalBoxes = selectedShipments.reduce(function(s, sh) { return s + sh.boxes; }, 0);
          var totalKg = selectedShipments.reduce(function(s, sh) { return s + sh.wgtKg; }, 0);
          var totalCbm = selectedShipments.reduce(function(s, sh) { return s + sh.cbm; }, 0);

          return <div>
            {/* 顶部统计与控制 */}
            <div style={{ background: "#fff", padding: "10px 14px", borderRadius: 6, border: "1px solid " + T.bd, marginBottom: 8, display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
              <div style={{ display: "flex", gap: 16, alignItems: "center" }}>
                <div>
                  <div style={{ fontSize: 9, color: T.tx3 }}>{"\u5df2\u9009\u8d27\u4ef6"}</div>
                  <div style={{ fontSize: 18, fontWeight: 800, color: "#1e3a8a" }}>{selectedShipments.length + "/" + allShipments.length}</div>
                </div>
                <div>
                  <div style={{ fontSize: 9, color: T.tx3 }}>{"\u603b\u4ef6\u6570"}</div>
                  <div style={{ fontSize: 18, fontWeight: 800, color: "#059669" }}>{totalQty}</div>
                </div>
                <div>
                  <div style={{ fontSize: 9, color: T.tx3 }}>{"\u603b\u7bb1\u6570"}</div>
                  <div style={{ fontSize: 18, fontWeight: 800, color: "#d97706" }}>{totalBoxes}</div>
                </div>
                <div>
                  <div style={{ fontSize: 9, color: T.tx3 }}>{"\u603b\u91cd"}</div>
                  <div style={{ fontSize: 14, fontWeight: 700 }}>{Math.round(totalKg) + " kg"}</div>
                </div>
                <div>
                  <div style={{ fontSize: 9, color: T.tx3 }}>{"\u603b\u4f53\u79ef"}</div>
                  <div style={{ fontSize: 14, fontWeight: 700 }}>{(Math.round(totalCbm * 100) / 100) + " m\u00b3"}</div>
                </div>
              </div>
              <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
                {/* 视图切换 */}
                <span style={{ fontSize: 9, color: T.tx3, marginRight: 4 }}>{"\u89c6\u56fe:"}</span>
                <button onClick={function() { setShipView("sku"); }} style={{ padding: "4px 12px", borderRadius: 4, border: "1px solid " + (shipView === "sku" ? "#2563eb" : T.bd), background: shipView === "sku" ? "#2563eb" : "#fff", color: shipView === "sku" ? "#fff" : T.tx3, fontSize: 10, fontWeight: 700, cursor: "pointer" }}>{"\ud83d\udce6 SKU"}</button>
                <button onClick={function() { setShipView("warehouse"); }} style={{ padding: "4px 12px", borderRadius: 4, border: "1px solid " + (shipView === "warehouse" ? "#7c3aed" : T.bd), background: shipView === "warehouse" ? "#7c3aed" : "#fff", color: shipView === "warehouse" ? "#fff" : T.tx3, fontSize: 10, fontWeight: 700, cursor: "pointer" }}>{"\ud83c\udfe2 \u6d77\u5916\u4ed3"}</button>
              </div>
            </div>

            {/* 提示行 */}
            {allShipments.length === 0 && <div style={{ padding: 30, textAlign: "center", color: T.tx3, background: "#fff", borderRadius: 6 }}>
              {"\u5c1a\u65e0\u5f85\u53d1\u8d27\u4ef6\u3002\u8bf7\u5148\u5728\u8fd0\u8425\u89c6\u56fe\u7684 \"\u2702\u4ed3\u53d1\" \u586b\u5165\u53d1\u8d27\u6570\u91cf\u3002"}
            </div>}

            {/* SKU视图 */}
            {allShipments.length > 0 && shipView === "sku" && (function() {
              var bySku = {};
              allShipments.forEach(function(sh) {
                if (!bySku[sh.rowId]) bySku[sh.rowId] = { row: sh.rowRef, ships: [] };
                bySku[sh.rowId].ships.push(sh);
              });
              return <div style={{ display: "grid", gap: 6 }}>
                {Object.values(bySku).map(function(grp) {
                  var r = grp.row;
                  var ships = grp.ships;
                  var skuTotalQty = ships.filter(function(s) { return s.selected; }).reduce(function(s, sh) { return s + sh.qty; }, 0);
                  var urgInfo = URG[r.urgency] || {};
                  return <div key={r.id} style={{ background: "#fff", border: "1px solid " + T.bd, borderRadius: 6, overflow: "hidden" }}>
                    <div style={{ padding: "8px 12px", background: "#f8fafc", borderBottom: "1px solid " + T.bd, display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <Chip color={urgInfo.c}>{urgInfo.i + " " + urgInfo.l}</Chip>
                        <span style={{ fontWeight: 700, fontSize: 12 }}>{r.itemCode}</span>
                        <span style={{ fontSize: 10, color: T.tx3, fontFamily: "monospace" }}>{r.asin}</span>
                        <span style={{ fontSize: 10, color: T.tx3 }}>{r.owner || ""}</span>
                      </div>
                      <div style={{ fontSize: 10 }}>
                        <span style={{ color: T.tx3 }}>{"\u672c\u6b21\u53d1\u8d27: "}</span>
                        <span style={{ fontWeight: 700, color: "#059669" }}>{skuTotalQty + " \u4ef6"}</span>
                        <span style={{ color: T.tx3, marginLeft: 8 }}>{"FBA\u53ef\u552e: " + (r.tl ? r.tl.fbaDays : 0) + "\u5929"}</span>
                      </div>
                    </div>
                    <table style={{ width: "100%", fontSize: 10, borderCollapse: "collapse" }}>
                      <thead>
                        <tr style={{ background: "#fafafa", borderBottom: "1px solid " + T.bd }}>
                          <th style={{ padding: 5, width: 30, textAlign: "center" }}>{"\u9009"}</th>
                          <th style={{ padding: 5, textAlign: "left" }}>{"\u6d77\u5916\u4ed3"}</th>
                          <th style={{ padding: 5, textAlign: "right" }}>{"\u4ef6\u6570"}</th>
                          <th style={{ padding: 5, textAlign: "right" }}>{"\u7bb1\u6570"}</th>
                          <th style={{ padding: 5, textAlign: "right" }}>{"\u91cd\u91cf"}</th>
                          <th style={{ padding: 5, textAlign: "center" }}>{"\u8fd0\u8f93"}</th>
                          <th style={{ padding: 5, textAlign: "left" }}>{"FBA\u4ed3\u7801"}</th>
                          <th style={{ padding: 5, textAlign: "left" }}>{"SHIPPING ID"}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {ships.map(function(sh, si) {
                          return <tr key={si} style={{ borderBottom: "1px solid " + T.bd, opacity: sh.selected ? 1 : 0.45 }}>
                            <td style={{ padding: 5, textAlign: "center" }}>
                              <input type="checkbox" checked={sh.selected} onChange={function(ev) { setE(sh.rowId, "shipSel_" + sh.si, ev.target.checked); }} />
                            </td>
                            <td style={{ padding: 5, fontWeight: 600 }}>{sh.warehouse}{sh.whBatchNo > 1 ? "(\u62c6" + sh.whBatchNo + ")" : ""}</td>
                            <td style={{ padding: 5, textAlign: "right", fontWeight: 700 }}>{sh.qty}</td>
                            <td style={{ padding: 5, textAlign: "right" }}>{sh.boxes}</td>
                            <td style={{ padding: 5, textAlign: "right" }}>{sh.wgtKg + "kg"}</td>
                            <td style={{ padding: 5, textAlign: "center" }}>
                              <select value={sh.carrier} onChange={function(ev) { setE(sh.rowId, "carrier_" + sh.si, ev.target.value); }} style={{ padding: "1px 4px", fontSize: 9, border: "1px solid " + T.bd, borderRadius: 3 }}>
                                <option value="LTL">{"LTL"}</option>
                                <option value="UPS">{"UPS"}</option>
                                <option value="BOTH">{"BOTH"}</option>
                              </select>
                            </td>
                            <td style={{ padding: 5 }}>
                              <input type="text" value={sh.fbaCode} placeholder="MDT4" onChange={function(ev) { setE(sh.rowId, "fbaCode_" + sh.warehouse, ev.target.value); }} style={{ width: 60, padding: "1px 4px", fontSize: 9, border: "1px solid " + T.bd, borderRadius: 3, fontFamily: "monospace" }} />
                            </td>
                            <td style={{ padding: 5 }}>
                              <input type="text" value={sh.shipId} placeholder="FBA19..." onChange={function(ev) { setE(sh.rowId, "shipId_" + sh.warehouse, ev.target.value); }} style={{ width: 100, padding: "1px 4px", fontSize: 9, border: "1px solid " + T.bd, borderRadius: 3, fontFamily: "monospace" }} />
                            </td>
                          </tr>;
                        })}
                      </tbody>
                    </table>
                  </div>;
                })}
              </div>;
            })()}

            {/* 海外仓视图 */}
            {allShipments.length > 0 && shipView === "warehouse" && (function() {
              var byWh = {};
              allShipments.forEach(function(sh) {
                if (!byWh[sh.warehouse]) byWh[sh.warehouse] = { warehouse: sh.warehouse, ships: [], totalQty: 0, totalBoxes: 0, totalKg: 0 };
                byWh[sh.warehouse].ships.push(sh);
                if (sh.selected) {
                  byWh[sh.warehouse].totalQty += sh.qty;
                  byWh[sh.warehouse].totalBoxes += sh.boxes;
                  byWh[sh.warehouse].totalKg += sh.wgtKg;
                }
              });
              return <div style={{ display: "grid", gap: 8 }}>
                {Object.values(byWh).map(function(grp) {
                  return <div key={grp.warehouse} style={{ background: "#fff", border: "1px solid " + T.bd, borderRadius: 6, overflow: "hidden" }}>
                    <div style={{ padding: "10px 14px", background: "#7c3aed", color: "#fff", display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <span style={{ fontSize: 14, fontWeight: 800 }}>{"\ud83c\udfe2 " + grp.warehouse}</span>
                        <span style={{ fontSize: 10, color: "#e0e7ff" }}>{grp.ships.length + " \u4e2a\u8d27\u4ef6"}</span>
                      </div>
                      <div style={{ fontSize: 11, color: "#e0e7ff" }}>
                        <span>{"\u53d1\u8d27\u603b\u8ba1: "}</span>
                        <span style={{ fontWeight: 800, color: "#fff" }}>{grp.totalQty + "\u4ef6 / " + grp.totalBoxes + "\u7bb1 / " + Math.round(grp.totalKg) + "kg"}</span>
                      </div>
                    </div>
                    <table style={{ width: "100%", fontSize: 10, borderCollapse: "collapse" }}>
                      <thead>
                        <tr style={{ background: "#faf5ff", borderBottom: "1px solid #e9d5ff" }}>
                          <th style={{ padding: 5, width: 30, textAlign: "center" }}>{"\u9009"}</th>
                          <th style={{ padding: 5, textAlign: "left" }}>{"SKU"}</th>
                          <th style={{ padding: 5, textAlign: "left" }}>{"ASIN"}</th>
                          <th style={{ padding: 5, textAlign: "right" }}>{"\u4ef6\u6570"}</th>
                          <th style={{ padding: 5, textAlign: "right" }}>{"\u7bb1\u6570"}</th>
                          <th style={{ padding: 5, textAlign: "center" }}>{"\u8fd0\u8f93"}</th>
                          <th style={{ padding: 5, textAlign: "left" }}>{"FBA\u4ed3\u7801"}</th>
                          <th style={{ padding: 5, textAlign: "left" }}>{"SHIPPING ID"}</th>
                          <th style={{ padding: 5, textAlign: "center" }}>{"\u72b6\u6001"}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {grp.ships.map(function(sh, si) {
                          var urgInfo = URG[sh.rowRef.urgency] || {};
                          return <tr key={si} style={{ borderBottom: "1px solid #f1f5f9", opacity: sh.selected ? 1 : 0.45 }}>
                            <td style={{ padding: 5, textAlign: "center" }}>
                              <input type="checkbox" checked={sh.selected} onChange={function(ev) { setE(sh.rowId, "shipSel_" + sh.si, ev.target.checked); }} />
                            </td>
                            <td style={{ padding: 5, fontWeight: 700 }}>{sh.sku}</td>
                            <td style={{ padding: 5, fontFamily: "monospace", color: T.tx3, fontSize: 9 }}>{sh.asin}</td>
                            <td style={{ padding: 5, textAlign: "right", fontWeight: 700 }}>{sh.qty}</td>
                            <td style={{ padding: 5, textAlign: "right" }}>{sh.boxes}</td>
                            <td style={{ padding: 5, textAlign: "center" }}>
                              <select value={sh.carrier} onChange={function(ev) { setE(sh.rowId, "carrier_" + sh.si, ev.target.value); }} style={{ padding: "1px 4px", fontSize: 9, border: "1px solid " + T.bd, borderRadius: 3 }}>
                                <option value="LTL">{"LTL"}</option>
                                <option value="UPS">{"UPS"}</option>
                                <option value="BOTH">{"BOTH"}</option>
                              </select>
                            </td>
                            <td style={{ padding: 5 }}>
                              <input type="text" value={sh.fbaCode} placeholder="MDT4" onChange={function(ev) { setE(sh.rowId, "fbaCode_" + sh.warehouse, ev.target.value); }} style={{ width: 60, padding: "1px 4px", fontSize: 9, border: "1px solid " + T.bd, borderRadius: 3, fontFamily: "monospace" }} />
                            </td>
                            <td style={{ padding: 5 }}>
                              <input type="text" value={sh.shipId} placeholder="FBA19..." onChange={function(ev) { setE(sh.rowId, "shipId_" + sh.warehouse, ev.target.value); }} style={{ width: 100, padding: "1px 4px", fontSize: 9, border: "1px solid " + T.bd, borderRadius: 3, fontFamily: "monospace" }} />
                            </td>
                            <td style={{ padding: 5, textAlign: "center" }}>
                              <Chip color={urgInfo.c}>{urgInfo.l}</Chip>
                            </td>
                          </tr>;
                        })}
                      </tbody>
                    </table>
                  </div>;
                })}
              </div>;
            })()}

            {/* 底部操作栏 */}
            {allShipments.length > 0 && <div style={{ marginTop: 8, padding: "10px 14px", background: "#fff", border: "1px solid " + T.bd, borderRadius: 6, display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
              <div style={{ fontSize: 10, color: T.tx3 }}>
                {"\u9884\u89c8\u4e2d\u4fee\u6539\u53cd\u6620\u5230\u6240\u6709\u89c6\u56fe\u3002\u6240\u6709SKU\u4ef6\u6570\u4ec5\u53ef\u5728\u8fd0\u8425\u89c6\u56fe \"\u2702\u4ed3\u53d1\" \u8c03\u6574\u3002"}
              </div>
              <div style={{ display: "flex", gap: 6 }}>
                <button onClick={function() {
                  shipRows.forEach(function(r) {
                    var split = splitShipments(r);
                    split.shipments.forEach(function(sh) { setE(r.id, "shipSel_" + sh.si, true); });
                  });
                }} style={{ padding: "5px 12px", borderRadius: 4, border: "1px solid " + T.bd, background: "#fff", color: T.tx3, fontSize: 10, fontWeight: 700, cursor: "pointer" }}>{"\u5168\u9009"}</button>
                <button onClick={function() {
                  shipRows.forEach(function(r) {
                    var split = splitShipments(r);
                    split.shipments.forEach(function(sh) { setE(r.id, "shipSel_" + sh.si, false); });
                  });
                }} style={{ padding: "5px 12px", borderRadius: 4, border: "1px solid " + T.bd, background: "#fff", color: T.tx3, fontSize: 10, fontWeight: 700, cursor: "pointer" }}>{"\u5168\u4e0d\u9009"}</button>
                <button onClick={function() {
                  var selectedRows = shipRows.filter(function(r) {
                    var split = splitShipments(r);
                    return split.shipments.some(function(sh) { return r.e["shipSel_" + sh.si] !== false; });
                  });
                  if (selectedRows.length === 0) { alert("\u8bf7\u81f3\u5c11\u9009\u62e9\u4e00\u4e2a\u8d27\u4ef6"); return; }
                  exportManifest(selectedRows);
                }} style={{ padding: "5px 14px", borderRadius: 4, border: "1px solid #0369a1", background: "#0369a108", color: "#0369a1", fontSize: 11, fontWeight: 700, cursor: "pointer" }}>{"\u2b07 Manifest(\u9009\u4e2d)"}</button>
                <button onClick={function() {
                  var selectedRows = shipRows.filter(function(r) {
                    var split = splitShipments(r);
                    return split.shipments.some(function(sh) { return r.e["shipSel_" + sh.si] !== false; });
                  });
                  if (selectedRows.length === 0) { alert("\u8bf7\u81f3\u5c11\u9009\u62e9\u4e00\u4e2a\u8d27\u4ef6"); return; }
                  exportAllTemplates(selectedRows);
                }} style={{ padding: "5px 14px", borderRadius: 4, border: "none", background: "#dc2626", color: "#fff", fontSize: 11, fontWeight: 700, cursor: "pointer" }}>{"\u2b07 \u4e00\u952e\u5bfc\u51fa\u5168\u90e8(\u9009\u4e2d)"}</button>
              </div>
            </div>}
          </div>;
        })()}
      </div>
    </div>
  );
}
