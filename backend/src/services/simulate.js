// 补货决策模拟器 - 核心业务算法
// 从 frontend/src/pages/Workspace.jsx 1:1 迁移
// 不带任何 React 依赖 - 纯函数 - 易测试 + 可在后端跑
//
// 输入:
//   sku       - SKU 对象 (含 fbaA/fbaT/fbaI/whTot/marketplace 等)
//   snapDate  - 快照日期字符串 'YYYY-MM-DD'
//   e         - edits 对象 (含 fcst6m/shipOW/shipFac/batches 等用户编辑值)
//   pipe      - 物流参数对象 (factoryLead/domesticToOW/safetyBase 等)
//   replSemantic - 兼容字段 (旧 Excel 解析用) 默认 null
//
// 输出: { mf, fbaDays, fbaOutDate, recShip, urgency, isDiscontinued, ...30+ 字段 }
//
// ⭐ 重构后行为应跟前端 100% 一致 - 已加单元测试验证

// ============== 工具函数 (从前端搬) ==============
function addD(b, d) { return new Date(new Date(b).getTime() + Math.round(d) * 86400000); }
function fmtD(d) { return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
function diffD(a, b) { return Math.round((new Date(b) - new Date(a)) / 86400000); }

// 稳定的日期比较器 - 空/非法日期排到末尾, 保证排序确定性
function cmpArriveDate(a, b) {
  var da = a.arriveDate ? new Date(a.arriveDate).getTime() : Number.MAX_SAFE_INTEGER;
  var db = b.arriveDate ? new Date(b.arriveDate).getTime() : Number.MAX_SAFE_INTEGER;
  if (isNaN(da)) da = Number.MAX_SAFE_INTEGER;
  if (isNaN(db)) db = Number.MAX_SAFE_INTEGER;
  return da - db;
}

function isDirectFBAMarket(r) {
  if (!r) return false;
  var mk = (r.marketplace || "").toUpperCase();
  // 直发 FBA 市场 - 没有海外仓 工厂直接发往 FBA (65天海运)
  // 北美: CA/MX
  // 欧洲: UK/GB/DE/FR/IT/ES
  // 中东: AE/SA
  if (mk === "CA" || mk === "MX") return true;
  if (mk === "UK" || mk === "GB" || mk === "DE" || mk === "FR" || mk === "IT" || mk === "ES") return true;
  if (mk === "AE" || mk === "SA") return true;
  return false;
}

// ============== 常量 (从前端搬) ==============
// 老版海外仓固定列表 (Excel旧路径用 - G+API路径 用 apiOwByName 代替)
var OW_NAMES = ["BESTPURE", "\u591a\u53d1\u8d27", "\u672a\u534a\u56fd\u9645", "\u4e5d\u65b9&\u60a6\u4fe1", "\u4e5d\u65b9\u4e2d\u8f6c"];
var OW_COLORS = ["#059669", "#d97706", "#2563eb", "#7c3aed", "#64748b"];

// ============== 核心算法 ==============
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
  var isDirectFBA = isDirectFBAMarket(sku);
  var fl = pipe.factoryLead;
  // 直发FBA: 国内→FBA 45-65天, 没有海外仓中转和LTL段
  var seaD = isDirectFBA ? 0 : pipe.domesticToOW;       // 直发无国内→OW段
  var containerD = isDirectFBA ? 0 : pipe.containerLoad; // 直发合并到 caDirectFBA
  var ltlEff = isDirectFBA ? 0 : pipe.ltlWarn;         // 直发无LTL段
  var upsEff = isDirectFBA ? 0 : pipe.upsWarn;         // 直发无UPS加急
  // 直发FBA天数: 工厂下单→交期fl天→直接发FBA caDirectFBA天
  var caDirect = pipe.caDirectFBA || 65;
  // 兼容老变量名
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
  // v0.5.1 业务方调整: 14/37/68 → 10/21/52 (整体压缩, 缩短在外资金占用)
  // 阈值可在配置面板调整
  var fbaAndPipeQty = sku.fbaA + sku.fbaT + sku.fbaI;
  var ups37Days, ltl68Days;
  var upsTargetDays = pipe.observeDays || 21;   // UPS 目标 (跟观察区上限一致)
  var ltlTargetDays = pipe.sufficientDays || 52; // LTL 目标 (跟充足区上限一致)
  if (replSemantic === "C") {
    ups37Days = pipe.upsWarn + upsTargetDays;
    ltl68Days = pipe.ltlWarn + ltlTargetDays;
  } else {
    ups37Days = upsTargetDays;
    ltl68Days = ltlTargetDays;
  }
  var ups37Total = qtyForDays(ups37Days); // UPS目标累计
  var ltl68Total = qtyForDays(ltl68Days); // LTL目标累计
  var urgentT = pipe.urgentDays || 10;     // <10天=紧急 (原14)
  var observeT = pipe.observeDays || 21;   // 10-21=观察 (原14-37)
  var sufficientT = pipe.sufficientDays || 52; // 21-52=充足 (原37-68); >52=冗余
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
    // 充足区: 储备LTL到68天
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
  // 应补量 < 5 箱时, 设为 0 (运费/操作成本不划算, 小量补货性价比低)
  // 紧急区例外 (断货风险优先, 不卡 5 箱)
  // 装箱量 ≤ 1 时跳过 (G+ 未配置装箱量的 SKU, 5箱无业务含义)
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

// ============== 导出 ==============
export { simulate, addD, fmtD, diffD };
