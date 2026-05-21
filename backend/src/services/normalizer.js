// G+ raw API 数据 → baseRows[] 标准化转换
// 1:1 从 frontend/src/pages/Workspace.jsx 搬来 (line 755-1421)
// 重构后 cron 和 手动同步 都调这里 - 保证格式一致
//
// 输入:
//   apiRows         - G+ inventory 接口返回的 list (raw)
//   snapDateStr     - 快照日期 "YYYY-MM-DD"
//   whClassMap      - 仓库分类映射 (来自用户 Excel 上传, 一般空)
//   ownerNameToIdMap - G+ 负责人姓名 → 系统user.id 映射
//   transfers       - G+ 调拨单 (raw)
//   sellings        - G+ 销售接口 (raw)
//   salesAnalysis   - G+ 销量分析 (raw, 一般空)
//   fbaInventory    - G+ FBA库存V2 (raw)
//   shipments       - G+ 发货单 (raw, 一般空)
//   salesAnalysisByRange - v0.4.9: 5 时间段 salesAnalysis 数据
//     { last7d: [...rows], last14d: [...rows], last30d, lastWeek, thisMonth }
//     若提供, 销量主源切换到 salesAnalysis (V2 不再兜底)
//     每行输出 salesByRange: { last7d: {sum, ps, salesByCountry}, ... }
//
// 输出: rows[] - 完整 baseRows (含 itemCode/owner/fbaA/fbaT/whTot/ageBuckets/...)
//
// 副作用: 收集到的 transfer 异常会 console.warn (调用方可从日志看)
//
// ⚠ 本文件 不要随便改 - 必须跟前端 jiajiaToRows 输出一致

import { classifyTransfer, diagnoseTransfer, validateTransferQty, isDirectFbaMarket } from './transferClassifier.js';

// ============================================================
// v0.4.9: salesAnalysis 聚合工具 - 按 SKU 算销量 + 按市场拆
// 输入: salesAnalysis 接口的 rows (一个 SKU 可能多条 - 不同 marketName)
// 输出: { [sku]: { unitsOrdered, salesByCountry: { [marketKey]: count }, returns, fbmQuantity, ... } }
//
// marketKey 规则: countryName 优先(US/UK/DE/...),fallback marketName 末尾段
// EU 站点合并: BE/DE/FR/ES/IT/NL/SE/TR/PL/IE → 算 "EU" 合并(G+ 限制不再细拆)
// ============================================================
var EU_COUNTRIES_LIST_SA = ["EU", "BE", "DE", "FR", "ES", "IT", "NL", "SE", "TR", "PL", "IE", "GB"];

export function aggregateSalesAnalysisBySku(saRows) {
  var saAgg = {};
  if (!saRows || !Array.isArray(saRows)) return saAgg;
  
  saRows.forEach(function(sa) {
    if (!sa) return;
    var key = sa.sku;
    if (!key) return;
    
    if (!saAgg[key]) {
      saAgg[key] = {
        unitsOrdered: 0, orders: 0,
        fbaQuantity: 0, fbmQuantity: 0,
        adsSales: 0, adsOrders: 0,
        sessions: 0, pageViews: 0,
        returns: 0, refunds: 0,
        salesNetProfit: 0,
        // 销量按市场拆 - { [marketKey]: ordCount }
        // marketKey: US/UK/EU/SA/AE 等
        salesByCountry: {},
      };
    }
    
    var agg = saAgg[key];
    var units = sa.unitsOrdered || 0;
    
    agg.unitsOrdered += units;
    agg.orders += sa.orders || 0;
    agg.fbaQuantity += sa.fbaQuantity || 0;
    agg.fbmQuantity += sa.fbmQuantity || 0;
    agg.adsSales += sa.adsSales || 0;
    agg.adsOrders += sa.adsOrders || 0;
    agg.sessions += sa.sessions || 0;
    agg.pageViews += sa.pageViews || 0;
    agg.returns += sa.returns || 0;
    agg.refunds += sa.refunds || 0;
    agg.salesNetProfit += sa.salesNetProfit || 0;
    
    // 销量按市场拆
    // countryName 优先 (US/UK/DE/...) → fallback marketName 末尾段
    var marketKey = sa.countryName;
    if (!marketKey && sa.marketName) {
      // "AQUAZON:US" → "US"
      var parts = sa.marketName.split(":");
      marketKey = parts[parts.length - 1] || "";
    }
    // EU 合并: 10 国 → "EU"
    if (marketKey && EU_COUNTRIES_LIST_SA.indexOf(marketKey) >= 0 && marketKey !== "GB" && marketKey !== "UK") {
      marketKey = "EU";
    }
    if (!marketKey) marketKey = "OTHER";
    
    if (!agg.salesByCountry[marketKey]) {
      agg.salesByCountry[marketKey] = { ord: 0 };
    }
    agg.salesByCountry[marketKey].ord += units;
  });
  
  return saAgg;
}

export function normalizeRows(apiRows, snapDateStr, whClassMap, ownerNameToIdMap, transfers, sellings, salesAnalysis, fbaInventory, shipments, salesAnalysisByRange, skuBaseInfoMap) {
  whClassMap = whClassMap || {};
  ownerNameToIdMap = ownerNameToIdMap || {};
  transfers = transfers || [];
  sellings = sellings || [];
  salesAnalysis = salesAnalysis || [];
  fbaInventory = fbaInventory || [];
  shipments = shipments || []; // G+ /fulfillment/ship/delivery/page - 真实预计到货日
  salesAnalysisByRange = salesAnalysisByRange || null;
  skuBaseInfoMap = skuBaseInfoMap || {}; // v0.5.2: { sku: { boxQty, costPcs, boxVolume, ... } }
  
  // v0.4.9: 预聚合 5 时间段的 salesAnalysis (如有)
  // saByRange[range][sku] = { unitsOrdered, salesByCountry, ... }
  var saByRange = null;
  if (salesAnalysisByRange) {
    saByRange = {};
    Object.keys(salesAnalysisByRange).forEach(function(rangeKey) {
      saByRange[rangeKey] = aggregateSalesAnalysisBySku(salesAnalysisByRange[rangeKey] || []);
    });
  }
  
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
        // ⭐ v0.4.8: 销量按市场拆 (UK / EU / SA / AE / 其他)
        // EU = BE/DE/FR/ES/IT/NL/SE/TR/PL/IE/EU 所有泛欧国家合计 (G+ 把它们合并成 LEJING:EU_FBA)
        // UK = UK (Brexit 后独立)
        // SA = 沙特阿拉伯
        // AE = 阿联酋
        salesByCountry: {},
        invByCountry: {},  // 各市场库存 (available + inbound)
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
    // ⭐ v0.4.8: 按市场拆销量 (供"下跌预警按市场显示"用)
    // 把 country 映射到我们关心的 4 个市场分组
    var EU_COUNTRIES_LIST = ["EU","BE","DE","FR","ES","IT","NL","SE","TR","PL","IE","GB"];
    var fiCountry = (fi.warehouseCountry || "").toUpperCase();
    var marketKey = "";
    if (fiCountry === "UK") marketKey = "UK";
    else if (EU_COUNTRIES_LIST.indexOf(fiCountry) >= 0) marketKey = "EU";
    else if (fiCountry === "SA") marketKey = "SA";
    else if (fiCountry === "AE") marketKey = "AE";
    else marketKey = fiCountry || "OTHER";  // 其他市场 (US/CA/...) 保留 country code
    if (marketKey) {
      if (!agg.salesByCountry[marketKey]) {
        agg.salesByCountry[marketKey] = { ord7: 0, ord15: 0, ord30: 0, ord60: 0, ord90: 0 };
      }
      agg.salesByCountry[marketKey].ord7  += (fi.unitsOrdered7Days  || 0);
      agg.salesByCountry[marketKey].ord15 += (fi.unitsOrdered15Days || 0);
      agg.salesByCountry[marketKey].ord30 += (fi.unitsOrdered30Days || 0);
      agg.salesByCountry[marketKey].ord60 += (fi.unitsOrdered60Days || 0);
      agg.salesByCountry[marketKey].ord90 += (fi.unitsOrdered90Days || 0);
      // 同时把这个仓的库存 (available + inbound) 算进市场
      if (!agg.invByCountry[marketKey]) {
        agg.invByCountry[marketKey] = { available: 0, inbound: 0, inboundWorking: 0, inboundReceiving: 0 };
      }
      agg.invByCountry[marketKey].available += (fi.availableQty || 0);
      // v0.6.0 BUGFIX: inboundTotal 已含 receiving+working,这里要扣掉,只算"已发未到"
      // 否则 invByCountry[xx].inbound 会包含已经到亚马逊的部分 (跟 inboundReceiving + inboundWorking 重叠)
      var fiInboundOnRoad = Math.max(0, (fi.inboundTotal || 0) - (fi.receivingQuantity || 0) - (fi.workingQuantity || 0));
      agg.invByCountry[marketKey].inbound   += fiInboundOnRoad;
      agg.invByCountry[marketKey].inboundWorking   += (fi.workingQuantity || 0);
      agg.invByCountry[marketKey].inboundReceiving += (fi.receivingQuantity || 0);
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
  // 字段说明: 
  //   cnWarehouse: 调出仓是否中国
  //   fbaArrivalWarehouseFlag: 调入仓是否FBA
  //   detail[].product: SKU code
  //   detail[].quantity: 调拨总量  
  //   detail[].inboundQuantity: 已入库 (差额=在途量)
  //   status: on_the_way (在途) / approve (已批准未出库)
  // 拆分规则 (见 transferClassifier.js):
  //   cn=T, fba=T → dom2fba (国内直发FBA)
  //   cn=F, fba=T → ow2fba  (海外仓⇒FBA)
  //   cn=T, fba=F → dom2ow  (国内⇒海外仓)
  //   cn=F, fba=F → ow2ow   (海外仓⇒海外仓)
  var transferBySku = {}; // { sku: [{type, qty, fromWh, toWh, status, deliveryDate, transportName}, ...] }
  var transferAnomalies = []; // 收集 G+ 字段诊断 + qty 异常
  transfers.forEach(function(tf) {
    if (!tf || !tf.detail || !Array.isArray(tf.detail)) return;
    
    // 分类 (独立函数 - 可单测)
    var batchType = classifyTransfer(tf);
    
    // 诊断 G+ 字段是否自洽 (只记录, 不修正)
    var flagAnomalies = diagnoseTransfer(tf);
    flagAnomalies.forEach(function(a) { transferAnomalies.push(a); });
    
    tf.detail.forEach(function(d) {
      var sku = d.product;
      if (!sku) return;
      
      // 校验 qty - 捕获 inboundQuantity > quantity 这种异常
      var qtyResult = validateTransferQty(d, tf.code);
      if (qtyResult.anomaly) transferAnomalies.push(qtyResult.anomaly);
      var qty = qtyResult.qty;            // 在途数 (老逻辑: 覆盖天数)
      var arrivedQty = qtyResult.arrivedQty;  // 已到货数 (新: 发货指令 auto-fifo)
      var totalQty = qtyResult.totalQty;
      // v0.8.0 stageE-hotfix8: qty=0 但 arrivedQty>0 是 "已全部到货" - 不跳过, 让发货指令找合同号
      if (qty <= 0 && arrivedQty <= 0) return;
      
      if (!transferBySku[sku]) transferBySku[sku] = [];
      // ⭐ 关联发货单 - 拿真实到货日
      var realArrival = arrivalByCode[tf.code];  // 用调拨单号匹配
      transferBySku[sku].push({
        type: batchType,
        qty: qty,                    // 在途数 (老逻辑)
        arrivedQty: arrivedQty,      // ⭐ 已到货数 (发货指令 auto-fifo 用)
        totalQty: totalQty,          // ⭐ 调拨总数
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
  // 异常汇总日志 (调用方可看 cron 日志查问题)
  if (transferAnomalies.length > 0 && typeof console !== "undefined") {
    var byType = {};
    transferAnomalies.forEach(function(a) { byType[a.type] = (byType[a.type] || 0) + 1; });
    console.warn("[transfer anomalies] 共 " + transferAnomalies.length + " 条:", byType);
    // 详细打前 10 条 (避免日志爆炸)
    transferAnomalies.slice(0, 10).forEach(function(a) {
      console.warn("  - [" + a.type + "] " + a.transferCode + ": " + a.detail);
    });
    if (transferAnomalies.length > 10) {
      console.warn("  ... (省略 " + (transferAnomalies.length - 10) + " 条)");
    }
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
    // ⭐ v0.4.6: 国内直发FBA 中转仓库存 (业务规则: 算可用, 显示在工作台"国内直发FBA"列)
    // 跟 transit (报关清关用) 区分 - 后者不算可用
    var dom2fbaTransitByName = {};
    var dom2fbaTransitTotal = 0;
    var inProd = 0;
    // ⭐ EU FBA 按仓名拆分 - 业务需求: 区分 LEJING:EU_FBA / LEJING:UK_FBA 
    // G+ 实际命名:
    //   LEJING:EU_FBA (country="EU") - 欧盟统一仓 DE/FR/IT/ES 共享
    //   LEJING:UK_FBA (country="UK") - UK 单独 (Brexit后独立)
    // (无 DE_FBA / FR_FBA / IT_FBA / ES_FBA 单独仓)
    // US/CA 仍累加到 fbaA/T/I (汇总显示)
    // 格式: { "LEJING:EU_FBA": {a:500, t:100, i:20, country:"EU"}, "LEJING:UK_FBA": {a:300, ...} }
    var fbaByEuWh = {};
    var EU_COUNTRIES = ["EU","UK","GB","DE","FR","IT","ES"];
    var isEuCountry = function(c) { return c && EU_COUNTRIES.indexOf(c.toUpperCase()) >= 0; };
    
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
      
      // 改判定: 仓库分类优先级
      // 1) whClassMap 里有该仓库 → 用 type (settings 配置最准)
      // 2) 字符串兜底: FBA / 国内 / 海外仓
      //
      // ⚠ v0.4.5 曾加字符串兜底把"中转/RMA/虚拟"自动归 transit/rma, 已回退:
      //    业务规则: 中转仓库存 = 国内直发FBA 在途 (不是不算)
      //    见 v0.4.6 重设计
      var typeStr = (w.type || "").toString();
      var nameStr = (w.name || "").toString();
      var nameUpper = nameStr.toUpperCase();
      var classFromMap = whClassMap[nameStr];
      var stdType = "";
      if (classFromMap && classFromMap.type) {
        stdType = classFromMap.type;
      } else {
        // 兜底字符串规则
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
      
      // 用户业务规则:
      // - rma:             不可售, 完全跳过
      // - transit:         报关清关用, 不算可用 (灰色显示, 周转分母不算)
      // - transit_dom2fba: 国内直发FBA 在途, 算可用 (周转分母计入, 工作台"国内直发FBA"列显示)
      if (stdType === "rma") {
        // RMA / 虚拟仓 完全跳过 (售后/虚拟库存, 不可售)
      } else if (stdType === "transit") {
        // 中转仓 (报关清关用) - 灰色显示, 不算周转
        if (!owByName.__transit) owByName.__transit = {};
        var trAvailable = w.available || 0;
        var trInbound = w.inbound || 0;
        owByName.__transit[w.name] = (owByName.__transit[w.name] || 0) + trAvailable + trInbound;
        // ⚠ transit 不计入 owTotal - 周转算法不要把这部分当"可用"
      } else if (stdType === "transit_dom2fba") {
        // ⭐ v0.4.6: 国内直发FBA 中转仓 (BESTPURE-CA-中转仓 / BESTPURE-HK-中转仓)
        // 业务规则: "停留在中转仓没入库的"就是国内直发FBA 在途 - 算可用
        var d2fAvailable = w.available || 0;
        var d2fInbound = w.inbound || 0;  // 还在去中转仓途中的也算
        var d2fTotal = d2fAvailable + d2fInbound;
        dom2fbaTransitByName[w.name] = (dom2fbaTransitByName[w.name] || 0) + d2fTotal;
        dom2fbaTransitTotal += d2fTotal;
        // ⚠ dom2fbaTransit 不进 owTotal (它不是"海外仓"), 但 simulate 周转分母会单独加进去
      } else if (stdType === "fba") {
        // ⭐ FBA 可售 = available - defective (次品不可售, 业务规则)
        var fbaWAvail = Math.max(0, (w.available || 0) - (w.defective || 0));
        // ⭐ v0.6.0 BUGFIX: G+ inboundQuantity (货件在途量) 已含 receiving+working
        //   验证: G+ 后台 "货件在途量 239 = 货件已发货 228 + 货件正在接收 11 + 货件处理中 0"
        //   修复前: fbaT = inbound (含 receiving+working), fbaI = receiving+working → 重复算
        //   修复后: fbaT = inbound - receiving - working (真实"路上的"), fbaI = receiving+working
        //   两者互不重叠, 总管线 = fbaA + fbaT + fbaI 是准确的
        var fbaWReceiving = (w.inboundReceiving || 0) + (w.inboundWorking || 0);
        var fbaWInbound = Math.max(0, (w.inbound || 0) - fbaWReceiving);
        
        fbaA += fbaWAvail;
        fbaT += fbaWInbound;
        fbaI += fbaWReceiving;
        
        // ⭐ EU 国家 - 按仓名拆分 (业务需求)
        // 国家 UK/GB/DE/FR/IT/ES 单独显示
        if (isEuCountry(w.country)) {
          var whKey = w.name || ("Unknown_" + (w.country || "EU"));
          if (!fbaByEuWh[whKey]) {
            fbaByEuWh[whKey] = { a: 0, t: 0, i: 0, country: w.country || "" };
          }
          fbaByEuWh[whKey].a += fbaWAvail;
          fbaByEuWh[whKey].t += fbaWInbound;
          fbaByEuWh[whKey].i += fbaWReceiving;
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
    // 市场列表来自 transferClassifier.js (前后端共用一份定义)
    var isDirectMkt = isDirectFbaMarket(marketplace);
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
    
    // ⭐ 反向数据守卫: 非直发市场 (US) 不应出现 dom2fba 调拨批次
    // 美国走海外仓中转, 没有"国内直发到美国 FBA"的业务场景
    // 如果出现 - 标记可疑, 保留显示
    var dom2fbaAnomaly = null;
    if (!isDirectMkt) {
      var dom2fbaBatches_check = (transferBySku[sku] || []).filter(function(tb) {
        return tb.type === "dom2fba" && tb.qty > 0;
      });
      if (dom2fbaBatches_check.length > 0) {
        dom2fbaAnomaly = {
          marketplace: marketplace,
          batchCount: dom2fbaBatches_check.length,
          transferCodes: dom2fbaBatches_check.map(function(b){ return b.code; }),
          msg: marketplace + "\u5e02\u573a\u4e0d\u5e94\u6709\u56fd\u5185\u76f4\u53d1FBA\u8c03\u62e8 - \u68c0\u67e5 G+ \u8c03\u62e8\u5355\u4ed3\u5e93\u914d\u7f6e",
        };
        if (typeof console !== "undefined") {
          console.warn("[\u6570\u636e\u5b88\u536b] " + sku + " " + dom2fbaAnomaly.msg + " transfers=" + JSON.stringify(dom2fbaAnomaly.transferCodes));
        }
      }
    }
    
    // owArr 5槽: 暂时全部归到第1槽(用户Excel格式不同), 详细按owByName展示
    var owArr = [owTotal, 0, 0, 0, 0];
    
    // v0.6.1 BUGFIX: 销量主源覆盖必须在所有衍生计算(a7/d7/d15/d30/dailyM1/turnover/fc/ac)之前
    // 否则用 inventory 接口的早期低值, A7/周转/月度预测 全错
    // === 销量字段 - 数据源优先级 (v0.4.9: salesAnalysis > fbaInventoryV2 > selling) ===
    var fbaInvAgg = fbaInvBySku[sku];
    var salesAgg = salesBySku[sku];
    
    // v0.4.9: 如果有 salesAnalysisByRange 数据 - 用 last7d 作为主销量源
    var saMainAgg = null;
    if (saByRange && saByRange.last7d) {
      saMainAgg = saByRange.last7d[sku];
    }
    
    if (saMainAgg) {
      // ⭐ 主源: salesAnalysis (按业务方要求, 不再兜底 V2)
      // 即使 unitsOrdered=0, 也用 0 (不切到 V2 兜底)
      b.sum7ps = saMainAgg.unitsOrdered;
      b.ps = saMainAgg.unitsOrdered / 7;
      // 其他时间段保留 V2 数据 (15/30/60/90 没有 salesAnalysis 对应)
      if (fbaInvAgg) {
        b.sum15ps = fbaInvAgg.unitsOrdered15Days;
        b.sum30ps = fbaInvAgg.unitsOrdered30Days;
        b.sum60ps = fbaInvAgg.unitsOrdered60Days;
        b.sum90ps = fbaInvAgg.unitsOrdered90Days;
      }
    } else if (fbaInvAgg && (fbaInvAgg.unitsOrdered30Days > 0 || fbaInvAgg.unitsOrdered7Days > 0)) {
      // 兜底1: V2 (跟 v0.4.8 一致 - 没有 salesAnalysis 时仍走 V2)
      b.sum7ps = fbaInvAgg.unitsOrdered7Days;
      b.sum15ps = fbaInvAgg.unitsOrdered15Days;
      b.sum30ps = fbaInvAgg.unitsOrdered30Days;
      b.sum60ps = fbaInvAgg.unitsOrdered60Days;
      b.sum90ps = fbaInvAgg.unitsOrdered90Days;
      b.ps = fbaInvAgg.unitsOrdered7Days / 7;  // 估算单日销量
    } else if (salesAgg) {
      // 兜底2: selling 接口
      b.sum7ps = b.sum7ps || salesAgg.sevenPs;
      b.sum15ps = b.sum15ps || salesAgg.fifteenPs;
      b.sum30ps = b.sum30ps || salesAgg.thirtyPs;
      b.sum60ps = b.sum60ps || (salesAgg.thirtyPs * 2);
      b.sum90ps = b.sum90ps || (salesAgg.thirtyPs * 3);
      b.ps = b.ps || salesAgg.yesterdayPs || (salesAgg.sevenPs / 7);
    }
    
    // ⭐ 现在 b.sum7ps / b.ps / b.sum30ps 等都是最新值,可以算衍生指标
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
    
    // 销量主源覆盖已在 line 714-758 完成 (v0.6.1 修复了顺序 bug)
    
    // ⭐ FBA 数字 兜底 - inventory 接口 部分SKU 没返回 FBA仓行 (G+ API 限制)
    // 但 fbaInventory V2 接口 有完整 FBA 数据 - 用它来补充
    // 注: 仅在 inventory 接口 完全没返回 FBA 时 用 V2 (避免双重计算)
    if (fbaA === 0 && fbaT === 0 && fbaI === 0 && fbaInvAgg) {
      // inventory 没有FBA仓 - 用 V2 数据
      // ⭐ FBA 可售 = availableQty - defectiveQty (业务规则: 次品不可售)
      var v2A = Math.max(0, (fbaInvAgg.availableQty || 0) - (fbaInvAgg.defectiveQty || 0));
      // v0.6.0 BUGFIX: V2 接口 inboundTotal 已含 receiving+working, 同样要扣掉
      var v2Receiving = (fbaInvAgg.receivingQuantity || 0) + (fbaInvAgg.workingQuantity || 0);
      var v2T = Math.max(0, (fbaInvAgg.inboundTotal || 0) - v2Receiving);
      var v2I = v2Receiving;
      
      if (v2A > 0 || v2T > 0 || v2I > 0) {
        fbaA = v2A;
        fbaT = v2T;
        fbaI = v2I;
        // 标记 - 调试用
        b.fbaSource = 'fbaInventoryV2';
      }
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
    
    // v0.5.2: SKU 基础信息表覆盖 (业务方上传的优先) - boxQty / cost / 体积 / 重量等
    var sbi = skuBaseInfoMap[sku] || null;
    // 关键字段: 装量 优先用 SkuBaseInfo > G+ singleQuantity > 1
    var finalBoxQty = (sbi && sbi.boxQty && sbi.boxQty > 0) ? sbi.boxQty : (b.singleQuantity || 1);
    var finalCost = (sbi && sbi.costPcs && sbi.costPcs > 0) ? sbi.costPcs : 0;
    // 尺寸 / 重量 (优先 SkuBaseInfo)
    var finalLen = (sbi && sbi.outerLen) ? sbi.outerLen : 0;
    var finalWid = (sbi && sbi.outerWid) ? sbi.outerWid : 0;
    var finalHei = (sbi && sbi.outerHei) ? sbi.outerHei : 0;
    var finalWeight = (sbi && sbi.outerWeight) ? sbi.outerWeight : 0;
    
    rows.push({
      id: idx++, owner: ownerName, ownerId: ownerId, factory: "",
      prodClass: b.categoryName || "Pool",
      brand: b.brandName || "", itemCode: sku, pack: (sbi && sbi.packQty) || 1, boxQty: finalBoxQty,
      asin: resolvedAsin, fnsku: resolvedFnsku, msku: resolvedMsku, model: b.spuName || sku, cost: finalCost,
      len: finalLen, wid: finalWid, hei: finalHei, weight: finalWeight,
      mFcst: s30, fbaA: fbaA, fbaT: fbaT, fbaI: fbaI,
      // ⭐ 销量字段 - 前端 jiajiaToRows 之前漏了 - 这次补上
      sum7ps: b.sum7ps || 0, sum30ps: b.sum30ps || 0,
      sum60ps: b.sum60ps || 0, sum90ps: b.sum90ps || 0,
      sum15ps: b.sum15ps || 0,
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
      // ⭐ EU FBA 按仓名拆分 (业务需求 - UK/DE/FR/IT/ES 分开看)
      // 格式: { "AMZ:UK_FBA": {a:500, t:100, i:20, country:"UK"}, ... }
      fbaByEuWh: fbaByEuWh,
      // ⭐ 漏洞#1: 海外仓→海外仓 在途量 (按目标仓聚合)
      apiOw2owIncoming: ow2owIncoming,
      // ⭐ 漏洞#2: 中转/报关仓库存 (灰色显示, 不算周转)
      apiTransitByName: owByName.__transit || {},
      // ⭐ v0.4.8: 销量和库存按市场拆 (UK / EU / SA / AE / 其他)
      // 供工作台展开行"下跌预警"按市场显示
      // EU = G+ 泛欧仓 LEJING:EU_FBA (BE/DE/FR/ES/IT/NL/SE/TR/PL/IE 10国合计, G+不再细拆)
      // UK = G+ LEJING:UK_FBA (Brexit 后独立)
      // v0.4.9: 如有 salesAnalysis 数据,以 last7d 的 salesByCountry 覆盖 V2 来源
      salesByCountry: saMainAgg
        ? saMainAgg.salesByCountry
        : ((fbaInvAgg && fbaInvAgg.salesByCountry) || {}),
      invByCountry:   (fbaInvAgg && fbaInvAgg.invByCountry)   || {},
      // ⭐ v0.4.9: 按 5 个时间范围的销量数据 (用于工作台日期 Tabs 切换)
      // 每个 range 含 { sum, ps, salesByCountry }
      // 若 saByRange 为 null (向后兼容路径), 此字段为 null
      salesByRange: saByRange ? buildSalesByRange(saByRange, sku) : null,
      // ⭐ v0.4.6: 国内直发FBA 中转仓库存 (算可用 - 显示在"国内直发FBA"列)
      // 数据来源: warehouses 表中标为 transit_dom2fba 的仓 (业务方在 settings 里配)
      // 业务规则: BESTPURE-CA-中转仓 (CA市场) / BESTPURE-HK-中转仓 (LEJING等海外市场)
      // 仅这两个仓所属的库存属于国内直发FBA 在途
      dom2fbaTransitByName: dom2fbaTransitByName,
      dom2fbaTransitTotal: dom2fbaTransitTotal,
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
      // ⭐ 反向数据异常标记 - 非直发市场(US) 不应有 dom2fba 调拨批次
      // 如非null = 该SKU有"国内直发到 US FBA"的批次, 业务上不合常理
      dom2fbaAnomaly: dom2fbaAnomaly,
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
      // v0.5.2: SKU 基础信息 (业务方上传) - 包含完整字段, UI 展开行可显示
      baseInfo: sbi,
    });
  });
  return rows;
}

// ============================================================
// v0.4.9 工具: 给一个 SKU 构建 5 时间段销量数据
// 输入: saByRange (已聚合过的) - { last7d: { [sku]: {...} }, ... }
// 输出: { last7d: { sum, ps, salesByCountry }, last14d: ..., ... }
//   - sum: 该时段销量总数 (件)
//   - ps:  日均销量 (按时段天数算)
//   - salesByCountry: 按市场拆 { US: { ord: N }, UK: {...}, EU: {...} }
// ============================================================
function buildSalesByRange(saByRange, sku) {
  var rangeDays = {
    last7d: 7, last14d: 14, last30d: 30, lastWeek: 7, thisMonth: 30, // 粗略,前端可用实际日历天数算
  };
  var out = {};
  Object.keys(saByRange).forEach(function(rangeKey) {
    var agg = saByRange[rangeKey][sku];
    if (!agg) {
      out[rangeKey] = { sum: 0, ps: 0, salesByCountry: {} };
      return;
    }
    var days = rangeDays[rangeKey] || 7;
    out[rangeKey] = {
      sum: agg.unitsOrdered,
      ps: days > 0 ? agg.unitsOrdered / days : 0,
      salesByCountry: agg.salesByCountry || {},
    };
  });
  return out;
}
