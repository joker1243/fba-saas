import { useEffect, useState } from "react";
import { shipmentTemplatesApi } from "../api/client";

var T = { bd: "#e2e8f0", tx: "#0f172a", tx2: "#475569", tx3: "#94a3b8" };

// 占位符列表 - v0.8.0 完整版, 31 个 (按业务场景分组)
var PLACEHOLDER_GROUPS = [
  {
    title: "🔵 通用字段 (所有海外仓都需要)",
    items: [
      { key: "${SHIP_DATE}", desc: "发货日期 2026-05-20" },
      { key: "${CONTRACT_NO}", desc: "合同号 YP-2604007-2 (未半/大榕树的入仓号)" },
      { key: "${SHOP}", desc: "店铺代码 (默认 AMZ)" },
      { key: "${BRAND}", desc: "品牌 (poolpure / toread)" },
      { key: "${PRODUCT_NAME}", desc: "产品名称 = 海外仓 SKU (orderCode)" },
      { key: "${BOX_MARK}", desc: "箱唛 = 海外仓 SKU" },
      { key: "${INTERNAL_SKU}", desc: "内部 SKU = CSV 里的 SKU 列" },
      { key: "${FNSKU}", desc: "FNSKU X002JE009H" },
      { key: "${NEW_FNSKU}", desc: "新 FNSKU (默认 '无')" },
      { key: "${BOXES}", desc: "箱数 36" },
      { key: "${QTY}", desc: "发货数量 432" },
      { key: "${BOX_QTY}", desc: "单箱件数 12" },
      { key: "${OPERATION}", desc: "操作内容 (默认 '按托拍出库')" },
      { key: "${PACKING}", desc: "装箱要求" },
      { key: "${CHANNEL}", desc: "发货渠道 (LTL自提 / UPS)" },
      { key: "${REMARK}", desc: "备注" },
      { key: "${WAREHOUSE_CODE}", desc: "海外仓代码 USCA09 / WB01" },
    ]
  },
  {
    title: "🟢 货件相关 (每个货件第 1 行才填, 其他行留空)",
    items: [
      { key: "${SHIPMENT_ID}", desc: "亚马逊货件号 FBA19DKH7HPS" },
      { key: "${SEGMENT_TAG}", desc: "货件分段 'FBA19DKH7HPS发往IND9' (LTL第1行)" },
      { key: "${SHIPMENT_LIST}", desc: "多货件号 (UPS 备注列, \\n 拼接)" },
      { key: "${TO_FBA_CODE}", desc: "FBA 仓代码 IND9 / SMF6" },
      { key: "${TO_FBA_ADDR}", desc: "FBA 完整地址 'FAT2 - 3315 N KELSEY ST...' (九方专用)" },
      { key: "${BOX_RANGE}", desc: "箱号区间 ...U000019-...U000054 (连续时压缩)" },
      { key: "${BOX_LIST}", desc: "箱号列表 逗号分隔 (不连续时用)" },
    ]
  },
  {
    title: "🟡 物流相关",
    items: [
      { key: "${WAYBILL_NO}", desc: "运单号 AMUS2026051114-1 (LTL第1行)" },
      { key: "${CONTAINER_NO}", desc: "海运提单号 CSGU6292364 (九方专用, 跟合同号1:1)" },
      { key: "${PALLET_COUNT}", desc: "打板数 (九方专用)" },
    ]
  },
  {
    title: "🌳 大榕树专用",
    items: [
      { key: "${BATCH_NO}", desc: "大榕树批次号 B240679 (一个合同→多批次, FIFO 拆分)" },
    ]
  },
];

// 扁平化(向后兼容)
var PLACEHOLDERS = PLACEHOLDER_GROUPS.flatMap(g => g.items);

// 推荐 warehouseMatch 命名
var WAREHOUSE_MATCH_EXAMPLES = [
  "未半-LTL", "未半-UPS", 
  "九方-LTL", "九方-UPS",
  "大榕树-LTL", "大榕树-LTL-import", "大榕树-UPS",
];

function fmtSize(bytes) {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  return (bytes / 1024 / 1024).toFixed(1) + " MB";
}

function fmtDate(s) {
  if (!s) return "-";
  return new Date(s).toLocaleString("zh-CN", { hour12: false });
}

export default function ShipmentTemplates() {
  var [list, setList] = useState([]);
  var [loading, setLoading] = useState(false);
  var [showUpload, setShowUpload] = useState(false);
  var [err, setErr] = useState("");
  
  var me = JSON.parse(localStorage.getItem("user") || "{}");
  var isAdmin = me.role === "admin" || me.role === "superadmin";
  
  async function load() {
    setLoading(true); setErr("");
    try {
      setList(await shipmentTemplatesApi.list());
    } catch (e) {
      setErr((e.response && e.response.data && e.response.data.error) || e.message);
    }
    setLoading(false);
  }
  
  useEffect(function() { load(); }, []);
  
  async function downloadTpl(t) {
    try {
      var blob = await shipmentTemplatesApi.download(t.id);
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url;
      a.download = t.fileName || (t.warehouseMatch + ".xlsx");
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      alert("\u4e0b\u8f7d\u5931\u8d25: " + e.message);
    }
  }
  
  async function delTpl(t) {
    if (!confirm("\u5220\u9664 [" + t.templateName + "] \u6a21\u677f?")) return;
    try {
      await shipmentTemplatesApi.remove(t.id);
      load();
    } catch (e) {
      alert((e.response && e.response.data && e.response.data.error) || e.message);
    }
  }
  
  return (
    <div style={{ padding: 16, fontFamily: "system-ui, sans-serif" }}>
      <h2 style={{ fontSize: 16, margin: "0 0 4px" }}>{"\ud83d\udcc4 \u53d1\u8d27\u6307\u4ee4\u6a21\u677f"}</h2>
      <div style={{ fontSize: 11, color: T.tx2, marginBottom: 12 }}>
        {"\u4e3a\u6bcf\u4e2a\u4ed3\u5e93 \u4e0a\u4f20 .xlsx \u53d1\u8d27\u6307\u4ee4\u6a21\u677f - \u6a21\u677f\u91cc\u586b\u5360\u4f4d\u7b26 \u5982 ${SKU}/${QTY} \u7cfb\u7edf\u4e0b\u8f7d\u65f6\u81ea\u52a8\u586b\u6570\u636e\u3002"}
      </div>
      
      {err && <div style={{ background: "#fee", padding: 10, borderRadius: 6, color: "#c00", marginBottom: 10, fontSize: 11 }}>{"\u26a0 " + err}</div>}
      
      {!isAdmin && (
        <div style={{ background: "#fff7e0", padding: 10, borderRadius: 6, color: "#92400e", marginBottom: 10, fontSize: 11 }}>
          {"\u2139 \u53ea admin \u53ef\u4e0a\u4f20/\u5220\u9664\u6a21\u677f - \u60a8\u80fd\u4e0b\u8f7d\u67e5\u770b"}
        </div>
      )}
      
      <div style={{ marginBottom: 12 }}>
        {isAdmin && (
          <button
            onClick={function() { setShowUpload(true); }}
            style={{ padding: "6px 14px", borderRadius: 5, border: "none", background: "#2563eb", color: "#fff", fontSize: 12, fontWeight: 700, cursor: "pointer" }}
          >{"+ \u4e0a\u4f20\u6a21\u677f"}</button>
        )}
      </div>
      
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12, marginBottom: 16 }}>
        <thead>
          <tr style={{ background: "#f1f5f9", textAlign: "left" }}>
            <th style={{ padding: 8 }}>{"\u4ed3\u540d\u5339\u914d"}</th>
            <th style={{ padding: 8 }}>{"\u6a21\u677f\u540d"}</th>
            <th style={{ padding: 8 }}>{"\u6587\u4ef6\u540d"}</th>
            <th style={{ padding: 8 }}>{"\u5927\u5c0f"}</th>
            <th style={{ padding: 8 }}>{"\u72b6\u6001"}</th>
            <th style={{ padding: 8 }}>{"\u66f4\u65b0\u65f6\u95f4"}</th>
            <th style={{ padding: 8 }}>{"\u64cd\u4f5c"}</th>
          </tr>
        </thead>
        <tbody>
          {list.map(function(t) { return (
            <tr key={t.id} style={{ borderBottom: "1px solid " + T.bd }}>
              <td style={{ padding: 8, fontWeight: 700 }}>{t.warehouseMatch}</td>
              <td style={{ padding: 8 }}>{t.templateName}</td>
              <td style={{ padding: 8, color: T.tx2, fontSize: 11 }}>{t.fileName}</td>
              <td style={{ padding: 8, color: T.tx2 }}>{fmtSize(t.fileSize)}</td>
              <td style={{ padding: 8 }}>
                <span style={{ padding: "1px 6px", borderRadius: 3, background: t.isActive ? "#dcfce7" : "#fee", color: t.isActive ? "#166534" : "#c00", fontSize: 10 }}>
                  {t.isActive ? "\u542f\u7528" : "\u505c\u7528"}
                </span>
              </td>
              <td style={{ padding: 8, color: T.tx2, fontSize: 11 }}>{fmtDate(t.updatedAt)}</td>
              <td style={{ padding: 8 }}>
                <button onClick={function() { downloadTpl(t); }} style={{ padding: "2px 8px", marginRight: 4, borderRadius: 3, border: "1px solid #cbd5e1", background: "#fff", fontSize: 10, cursor: "pointer" }}>{"\u4e0b\u8f7d"}</button>
                {isAdmin && <button onClick={function() { delTpl(t); }} style={{ padding: "2px 8px", borderRadius: 3, border: "1px solid #dc2626", background: "#fff", color: "#dc2626", fontSize: 10, cursor: "pointer" }}>{"\u5220\u9664"}</button>}
              </td>
            </tr>
          ); })}
          {list.length === 0 && !loading && (
            <tr><td colSpan={7} style={{ padding: 30, textAlign: "center", color: T.tx3 }}>{"\u6682\u65e0\u6a21\u677f - \u8bf7\u4e0a\u4f20"}</td></tr>
          )}
        </tbody>
      </table>
      
      {/* v0.8.0 占位符说明 - 分组 31 个 */}
      <div style={{ background: "#f8fafc", padding: "12px 16px", borderRadius: 6, border: "1px solid " + T.bd, fontSize: 11 }}>
        <h4 style={{ margin: "0 0 8px", fontSize: 13 }}>📝 模板设计指南 (v0.8.0 - 31 个占位符)</h4>
        <p style={{ margin: "4px 0", color: T.tx2 }}>
          在 Excel 模板中用以下占位符 - 系统下载发货指令时会自动替换为真实数据。
        </p>
        <p style={{ margin: "4px 0", color: T.tx2 }}>
          <b>设计原则:</b>
          <br />
          1. 第1行 表头 不动 (如: 日期 / 入仓号 / 产品名称 / 箱数 ...)
          <br />
          2. 第2行 填占位符 - 不同列 填不同的 ${"{...}"}
          <br />
          3. 不需要填数据行 - 系统会根据 SKU数 自动复制N行
          <br />
          4. 合并单元格 / 粗体 / 背景色 等样式 都会保留
        </p>
        <div style={{ background: '#fef3c7', border: '1px solid #f59e0b', padding: 8, borderRadius: 4, marginTop: 8, color: '#92400e' }}>
          <b>⚠ 仓名匹配 (warehouseMatch) 必须带物流模式后缀</b>,推荐填:
          <div style={{ marginTop: 4, fontFamily: 'monospace', fontSize: 11 }}>
            {WAREHOUSE_MATCH_EXAMPLES.map(function(e) { 
              return <span key={e} style={{ display: 'inline-block', background: '#fff', border: '1px solid #cbd5e1', padding: '1px 6px', borderRadius: 3, margin: '2px 4px 2px 0' }}>{e}</span>; 
            })}
          </div>
        </div>
        
        {PLACEHOLDER_GROUPS.map(function(g) {
          return <div key={g.title} style={{ marginTop: 10 }}>
            <div style={{ fontWeight: 700, fontSize: 12, color: T.tx, marginBottom: 4 }}>{g.title}</div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 6 }}>
              {g.items.map(function(p) {
                return <div key={p.key} style={{ padding: "4px 8px", background: "#fff", borderRadius: 3, border: "1px solid " + T.bd, fontFamily: "monospace", fontSize: 10 }}>
                  <span style={{ color: "#dc2626", fontWeight: 700 }}>{p.key}</span>
                  <span style={{ color: T.tx3, marginLeft: 6 }}>{p.desc}</span>
                </div>;
              })}
            </div>
          </div>;
        })}
      </div>
      
      {showUpload && <UploadModal onClose={function() { setShowUpload(false); }} onSuccess={function() { setShowUpload(false); load(); }} />}
    </div>
  );
}

function UploadModal({ onClose, onSuccess }) {
  var [warehouseMatch, setWhMatch] = useState("");
  var [templateName, setTplName] = useState("");
  var [description, setDesc] = useState("");
  var [file, setFile] = useState(null);
  var [uploading, setUploading] = useState(false);
  var [err, setErr] = useState("");
  
  function onFileChange(e) {
    var f = e.target.files[0];
    if (!f) return;
    if (!f.name.endsWith(".xlsx") && !f.name.endsWith(".xls")) {
      setErr("\u8bf7\u9009 .xlsx \u6587\u4ef6");
      return;
    }
    if (f.size > 10 * 1024 * 1024) {
      setErr("\u6587\u4ef6\u8fc7\u5927 (>10MB)");
      return;
    }
    setFile(f);
    setErr("");
    if (!templateName) setTplName(f.name.replace(/\.xlsx?$/, ""));
  }
  
  async function submit() {
    if (!warehouseMatch.trim()) { setErr("\u4ed3\u540d\u5339\u914d\u5fc5\u586b"); return; }
    if (!templateName.trim()) { setErr("\u6a21\u677f\u540d\u5fc5\u586b"); return; }
    if (!file) { setErr("\u8bf7\u9009 .xlsx \u6587\u4ef6"); return; }
    
    setUploading(true); setErr("");
    try {
      var fileBase64 = await new Promise(function(res, rej) {
        var r = new FileReader();
        r.onload = function() {
          // strip data:...;base64, prefix
          var raw = r.result;
          var idx = raw.indexOf("base64,");
          res(idx >= 0 ? raw.slice(idx + 7) : raw);
        };
        r.onerror = function() { rej(new Error("\u8bfb\u53d6\u6587\u4ef6\u5931\u8d25")); };
        r.readAsDataURL(file);
      });
      
      await shipmentTemplatesApi.upload({
        warehouseMatch: warehouseMatch.trim(),
        templateName: templateName.trim(),
        description: description.trim() || null,
        fileName: file.name,
        fileBase64,
      });
      onSuccess();
    } catch (e) {
      setErr((e.response && e.response.data && e.response.data.error) || e.message);
      setUploading(false);
    }
  }
  
  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center" }}>
      <div onClick={function(e) { e.stopPropagation(); }} style={{ background: "#fff", padding: 20, borderRadius: 8, width: 480, maxWidth: "90vw" }}>
        <h3 style={{ margin: "0 0 16px", fontSize: 14 }}>{"\u4e0a\u4f20\u53d1\u8d27\u6307\u4ee4\u6a21\u677f"}</h3>
        
        <div style={{ marginBottom: 12 }}>
          <label style={{ fontSize: 11, color: T.tx2, display: "block", marginBottom: 4 }}>
            {"\u4ed3\u540d\u5339\u914d * (\u5982 \"\u591a\u53d1\u8d27\" \u4f1a\u5339\u914d \"\u591a\u53d1\u8d27-TOPPURE\" \u7b49)"}
          </label>
          <input
            type="text"
            value={warehouseMatch}
            onChange={function(e) { setWhMatch(e.target.value); }}
            placeholder="\u591a\u53d1\u8d27 / \u60a6\u4fe1 / Premium / \u7328\u7328\u56fd\u9645 \u7b49"
            style={{ width: "100%", padding: 6, border: "1px solid #cbd5e1", borderRadius: 4, fontSize: 12 }}
          />
        </div>
        
        <div style={{ marginBottom: 12 }}>
          <label style={{ fontSize: 11, color: T.tx2, display: "block", marginBottom: 4 }}>
            {"\u6a21\u677f\u540d *"}
          </label>
          <input
            type="text"
            value={templateName}
            onChange={function(e) { setTplName(e.target.value); }}
            placeholder="\u591a\u53d1\u8d27 - \u53d1\u8d27\u5355"
            style={{ width: "100%", padding: 6, border: "1px solid #cbd5e1", borderRadius: 4, fontSize: 12 }}
          />
        </div>
        
        <div style={{ marginBottom: 12 }}>
          <label style={{ fontSize: 11, color: T.tx2, display: "block", marginBottom: 4 }}>
            {"\u63cf\u8ff0 (\u53ef\u9009)"}
          </label>
          <textarea
            value={description}
            onChange={function(e) { setDesc(e.target.value); }}
            rows={2}
            placeholder="\u5982: \u52191\u662fSKU \u52192\u662f\u6570\u91cf \u52193\u662f\u7bb1\u6570..."
            style={{ width: "100%", padding: 6, border: "1px solid #cbd5e1", borderRadius: 4, fontSize: 12, resize: "vertical" }}
          />
        </div>
        
        <div style={{ marginBottom: 12 }}>
          <label style={{ fontSize: 11, color: T.tx2, display: "block", marginBottom: 4 }}>
            {"\u9009 .xlsx \u6587\u4ef6 *"}
          </label>
          <input
            type="file"
            accept=".xlsx,.xls"
            onChange={onFileChange}
            style={{ width: "100%", padding: 4, border: "1px solid #cbd5e1", borderRadius: 4, fontSize: 11 }}
          />
          {file && <div style={{ fontSize: 10, color: T.tx2, marginTop: 4 }}>{"\u5df2\u9009: " + file.name + " (" + fmtSize(file.size) + ")"}</div>}
        </div>
        
        {err && <div style={{ background: "#fee", padding: 8, borderRadius: 4, color: "#c00", marginBottom: 10, fontSize: 11 }}>{"\u26a0 " + err}</div>}
        
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <button onClick={onClose} disabled={uploading} style={{ padding: "6px 14px", borderRadius: 4, border: "1px solid #cbd5e1", background: "#fff", fontSize: 12, cursor: uploading ? "not-allowed" : "pointer" }}>{"\u53d6\u6d88"}</button>
          <button
            onClick={submit}
            disabled={uploading || !file || !warehouseMatch.trim() || !templateName.trim()}
            style={{ padding: "6px 14px", borderRadius: 4, border: "none", background: "#2563eb", color: "#fff", fontSize: 12, fontWeight: 700, cursor: uploading ? "wait" : "pointer", opacity: (uploading || !file || !warehouseMatch.trim() || !templateName.trim()) ? 0.5 : 1 }}
          >{uploading ? "\u4e0a\u4f20\u4e2d..." : "\u4fdd\u5b58"}</button>
        </div>
      </div>
    </div>
  );
}
