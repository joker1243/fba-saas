// =============================================================
// 调拨单分类器 - 把 G+ /transfer/page 的批次分到 4 个象限
// 
// 设计原则:
//   1. 分类逻辑独立 - 便于单元测试 + 前后端共用同一份逻辑
//   2. 不修正 G+ 字段 - 只诊断/记录, 业务方查 G+ 后台改源头
//   3. 异常通过 anomalies[] 返回 - 主调方决定怎么处理(日志/UI 标记/丢弃)
//
// 同步规则:
//   ⚠ 前端 frontend/src/pages/Workspace.jsx jiajiaToRows 里有同款分类
//     如果改这里, 也要改前端 (或者前端最终改成 import 这个文件)
// =============================================================

/**
 * 把一张调拨单(transfer)分到 4 个象限
 * 
 * @param {object} tf - G+ /transfer/page 返回的单条调拨单
 * @returns {'dom2fba'|'ow2fba'|'dom2ow'|'ow2ow'}
 */
export function classifyTransfer(tf) {
  var fromCn = tf.cnWarehouse === true;
  var toFba = tf.fbaArrivalWarehouseFlag === true;
  
  if (fromCn && toFba) return 'dom2fba';   // 国内→FBA
  if (!fromCn && toFba) return 'ow2fba';   // 海外仓→FBA
  if (fromCn && !toFba) return 'dom2ow';   // 国内→海外仓
  return 'ow2ow';                           // 海外仓→海外仓 (报关收货人→BESTPURE / BP-HK→LEJING)
}

/**
 * 诊断 G+ 字段是否跟其他属性自洽
 * 发现不一致时返回 anomaly 描述, 但 **不修正分类** - 主调方决定怎么处理
 * 
 * @param {object} tf
 * @returns {Array<{type:string, transferCode:string, detail:string}>} anomalies
 */
export function diagnoseTransfer(tf) {
  var anomalies = [];
  var code = tf.code || '(unknown)';
  
  // 诊断 1: cnWarehouse 跟 warehouseCountry 自洽?
  //   - cnWarehouse=true 但 warehouseCountry!='CN' → G+ 字段可能错配
  //   - cnWarehouse=false 但 warehouseCountry='CN' → 同上
  if (tf.warehouseCountry) {
    var ctyIsCn = (tf.warehouseCountry || '').toUpperCase() === 'CN';
    if (tf.cnWarehouse === true && !ctyIsCn) {
      anomalies.push({
        type: 'cn_flag_mismatch',
        transferCode: code,
        detail: 'cnWarehouse=true 但 warehouseCountry=' + tf.warehouseCountry + ' (调出仓: ' + (tf.warehouseName || '') + ')',
      });
    } else if (tf.cnWarehouse === false && ctyIsCn) {
      anomalies.push({
        type: 'cn_flag_mismatch',
        transferCode: code,
        detail: 'cnWarehouse=false 但 warehouseCountry=CN (调出仓: ' + (tf.warehouseName || '') + ')',
      });
    }
  }
  
  // 诊断 2: fbaArrivalWarehouseFlag 跟仓名自洽?
  //   - flag=true 但仓名不含 _FBA / :FBA → 可疑
  //   - flag=false 但仓名含 _FBA / :FBA → 可疑
  var arrName = (tf.arrivalWarehouseName || '').toUpperCase();
  var nameSaysFba = arrName.indexOf('_FBA') >= 0 || arrName.indexOf(':FBA') >= 0;
  if (tf.fbaArrivalWarehouseFlag === true && arrName && !nameSaysFba) {
    anomalies.push({
      type: 'fba_flag_mismatch',
      transferCode: code,
      detail: 'fbaArrivalWarehouseFlag=true 但 arrivalWarehouseName=' + tf.arrivalWarehouseName + ' (仓名不含 _FBA/:FBA)',
    });
  } else if (tf.fbaArrivalWarehouseFlag === false && nameSaysFba) {
    anomalies.push({
      type: 'fba_flag_mismatch',
      transferCode: code,
      detail: 'fbaArrivalWarehouseFlag=false 但 arrivalWarehouseName=' + tf.arrivalWarehouseName + ' (仓名含 _FBA/:FBA)',
    });
  }
  
  return anomalies;
}

/**
 * 校验单条 detail 行的数量是否合理
 * inboundQuantity > quantity 是异常 (已入库超过总量)
 * 
 * @param {object} d  - tf.detail[i]
 * @param {string} transferCode - 给 anomaly 标记用
 * @returns {{qty:number, anomaly:object|null}}
 */
export function validateTransferQty(d, transferCode) {
  var quantity = d.quantity || 0;
  var inboundQty = d.inboundQuantity || 0;
  var qty = quantity - inboundQty;
  
  // 异常 1: 已入库超过总量 - G+ 数据错乱
  if (qty < 0) {
    return {
      qty: 0,  // 防御性 - 异常情况按 0 处理(等价于已全部入库)
      arrivedQty: inboundQty,  // v0.8.0 stageE-hotfix8: 保留已到货数, 给发货指令找合同号
      totalQty: quantity,
      anomaly: {
        type: 'transfer_qty_negative',
        transferCode: transferCode || '(unknown)',
        detail: 'inboundQuantity (' + inboundQty + ') > quantity (' + quantity + ') for SKU ' + (d.product || '(unknown)'),
      },
    };
  }
  
  return { qty: qty, arrivedQty: inboundQty, totalQty: quantity, anomaly: null };
}

/**
 * 直发 FBA 适用市场
 * (美国 US 不在内 - 美国走海外仓中转)
 */
export var DIRECT_FBA_MARKETS = ['CA', 'MX', 'UK', 'GB', 'DE', 'FR', 'IT', 'ES', 'AE', 'SA'];
var DIRECT_FBA_SET = {};
DIRECT_FBA_MARKETS.forEach(function(m) { DIRECT_FBA_SET[m] = true; });

/**
 * 判定一个市场是否走"直发 FBA"
 */
export function isDirectFbaMarket(marketplace) {
  return !!DIRECT_FBA_SET[(marketplace || '').toUpperCase()];
}
