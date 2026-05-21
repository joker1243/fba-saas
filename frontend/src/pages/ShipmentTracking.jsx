import React, { useEffect, useState, useMemo } from "react";
import { shipmentsApi } from "../api/client";
import * as XLSX from "xlsx";

var T = { bd: "#e2e8f0", tx: "#0f172a", tx2: "#475569", tx3: "#94a3b8" };

var STATUS_LABELS = {
  draft: "\u8349\u7a3f",
  pending_pallet: "\u5f85\u8865\u5f55\u6258\u6570",
  ready_pickup: "\u5df2\u8865\u5f55\u5f85\u63d0\u8d27",
  in_transit: "\u5728\u9014",
  delivered: "\u5df2\u7b7e\u6536",
  cancelled: "\u5df2\u53d6\u6d88",
};

var STATUS_COLORS = {
  draft: { bg: "#f1f5f9", color: "#475569" },
  pending_pallet: { bg: "#fef3c7", color: "#92400e" },
  ready_pickup: { bg: "#dbeafe", color: "#1e40af" },
  in_transit: { bg: "#e0e7ff", color: "#3730a3" },
  delivered: { bg: "#dcfce7", color: "#166534" },
  cancelled: { bg: "#fee2e2", color: "#991b1b" },
};

export default function ShipmentTracking({ onBack }) {
  var [list, setList] = useState([]);
  var [stats, setStats] = useState({ total: 0 });
  var [loading, setLoading] = useState(false);
  var [filter, setFilter] = useState("all"); // all/pending_pallet/ready_pickup/in_transit/delivered
  var [searchQ, setSearchQ] = useState("");
  var [palletModal, setPalletModal] = useState(null); // {shipment, ...}
  var [splitModal, setSplitModal] = useState(null); // 拆分弹窗 {shipment, splits: [{toFbaWarehouse, qtyRatio, shipmentId}]}
  var [showDetailMode, setShowDetailMode] = useState(false); // 补录页面 是否展开各托明细
  var [page, setPage] = useState(1);
  var [pageSize] = useState(50);
  var [totalPages, setTotalPages] = useState(1);
  var [totalCount, setTotalCount] = useState(0);
  var [selected, setSelected] = useState({}); // {id: true} 批量选中

  function loadAll() {
    setLoading(true);
    Promise.all([
      shipmentsApi.list({ page: page, pageSize: pageSize, status: filter !== "all" ? filter : undefined }),
      shipmentsApi.stats(),
    ])
      .then(function(arr) { 
        var listRes = arr[0];
        // 兼容旧响应格式 (数组) 和新格式 ({list, total, ...})
        if (Array.isArray(listRes)) {
          setList(listRes);
          setTotalPages(1);
          setTotalCount(listRes.length);
        } else {
          setList(listRes.list || []);
          setTotalPages(listRes.totalPages || 1);
          setTotalCount(listRes.total || 0);
        }
        setStats(arr[1]); 
      })
      .catch(function(e) { console.error("\u52a0\u8f7d\u8d27\u4ef6\u8868\u5931\u8d25:", e); })
      .finally(function() { setLoading(false); });
  }

  useEffect(loadAll, [page, filter]); // ⭐ filter 或 page 变 → 重新加载
  
  // ESC 关闭任意弹窗
  useEffect(function() {
    function onKey(ev) {
      if (ev.key === "Escape") {
        if (palletModal) setPalletModal(null);
        else if (splitModal) setSplitModal(null);
      }
    }
    window.addEventListener("keydown", onKey);
    return function() { window.removeEventListener("keydown", onKey); };
  }, [palletModal, splitModal]);

  var filtered = useMemo(function() {
    // status 已经在服务端过滤 - 这里只过 searchQ
    return list.filter(function(s) {
      if (searchQ) {
        var q = searchQ.toLowerCase();
        var hay = ((s.shipmentId || "") + " " + (s.gerpCode || "") + " " + (s.fromWarehouse || "") + " " + (s.toFbaWarehouse || "") + " " + (s.skuList || "")).toLowerCase();
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    });
  }, [list, searchQ]);
  
  // 切换 filter 时 重置到第1页
  function changeFilter(newFilter) {
    setFilter(newFilter);
    setPage(1);
  }

  function openPalletModal(s) {
    setPalletModal({
      shipment: s,
      shipmentId: s.shipmentId || "",
      actualPallets: s.actualPallets || s.estPallets || 0,
      actualWeightKg: s.actualWeightKg || s.estWeightKg || 0,
      actualCBM: s.actualCBM || s.estCBM || 0,
      actualBoxes: s.actualBoxes || s.estBoxes || 0,
      palletDetails: s.palletDetails ? JSON.parse(s.palletDetails) : [],
    });
    setShowDetailMode(false);
  }

  function savePallet() {
    var pm = palletModal;
    shipmentsApi.updatePallet(pm.shipment.id, {
      shipmentId: pm.shipmentId,
      actualPallets: pm.actualPallets,
      actualWeightKg: pm.actualWeightKg,
      actualCBM: pm.actualCBM,
      actualBoxes: pm.actualBoxes,
      palletDetails: pm.palletDetails.length > 0 ? pm.palletDetails : null,
    }).then(function() {
      setPalletModal(null);
      loadAll();
      alert("\u2713 \u5df2\u8865\u5f55, \u4e0b\u4e00\u6b65: \u70b9 [\u4e0b\u8f7dExcel] \u5bfc\u5165\u4e9a\u9a6c\u900a\u540e\u53f0");
    }).catch(function(e) { alert("\u4fdd\u5b58\u5931\u8d25: " + (e.response?.data?.error || e.message)); });
  }

  function openSplitModal(s) {
    setSplitModal({
      shipment: s,
      splits: [
        { toFbaWarehouse: s.toFbaWarehouse || "", qtyRatio: 0.5, shipmentId: "" },
        { toFbaWarehouse: "", qtyRatio: 0.5, shipmentId: "" },
      ],
    });
  }

  function saveSplit() {
    var sm = splitModal;
    var ratioSum = sm.splits.reduce(function(s, x) { return s + (x.qtyRatio || 0); }, 0);
    if (Math.abs(ratioSum - 1) > 0.01) {
      alert("\u5206\u4ed3\u6bd4\u4f8b\u603b\u548c\u5fc5\u987b=1.0, \u5f53\u524d=" + ratioSum.toFixed(2));
      return;
    }
    if (sm.splits.some(function(x) { return !x.toFbaWarehouse; })) {
      alert("\u6bcf\u4e2a\u5206\u4ed3 \u90fd\u8981\u586b FBA\u4ed3\u4ee3\u53f7 (\u5982 LAX9)");
      return;
    }
    shipmentsApi.split(sm.shipment.id, sm.splits).then(function() {
      setSplitModal(null);
      loadAll();
      alert("\u2713 \u5df2\u62c6\u4e3a " + sm.splits.length + " \u4e2a\u8d27\u4ef6");
    }).catch(function(e) { alert("\u62c6\u5206\u5931\u8d25: " + (e.response?.data?.error || e.message)); });
  }

  function bulkDelete() {
    var ids = Object.keys(selected).filter(function(k) { return selected[k]; });
    if (ids.length === 0) { alert("\u672a\u9009\u4e2d\u4efb\u4f55\u8d27\u4ef6"); return; }
    if (!confirm("\u786e\u8ba4\u5220\u9664 " + ids.length + " \u4e2a\u8d27\u4ef6? (\u4e0d\u53ef\u6062\u590d)")) return;
    Promise.all(ids.map(function(id) { return shipmentsApi.remove(Number(id)); }))
      .then(function() {
        setSelected({});
        loadAll();
        alert("\u2713 \u5df2\u5220\u9664 " + ids.length + " \u4e2a\u8d27\u4ef6");
      })
      .catch(function(e) { alert("\u5220\u9664\u90e8\u5206\u5931\u8d25: " + e.message); });
  }
  
  function toggleAll() {
    if (Object.keys(selected).length > 0) {
      setSelected({});
    } else {
      var newSel = {};
      filtered.forEach(function(s) { newSel[s.id] = true; });
      setSelected(newSel);
    }
  }
  
  function downloadAmazonImport(s) {
    // 生成 亚马逊后台 Pallet labels (Pallet sticker) Excel 格式
    // 亚马逊接受的格式: Shipment ID + Pallet Sticker (托数 + 重量)
    var wb = XLSX.utils.book_new();
    var rows = [
      ["Shipment ID", "Number of pallets", "Total weight (kg)", "Total CBM"],
      [s.shipmentId || "", s.actualPallets || 0, s.actualWeightKg || 0, s.actualCBM || 0],
    ];
    if (s.palletDetails) {
      var details = JSON.parse(s.palletDetails);
      if (details && details.length > 0) {
        rows.push([]);
        rows.push(["Pallet detail:", "Pallet No.", "Weight (kg)", "Height (cm)", "Boxes"]);
        details.forEach(function(d) {
          rows.push(["", d.palletNo, d.weightKg, d.heightCm, d.boxes]);
        });
      }
    }
    var ws = XLSX.utils.aoa_to_sheet(rows);
    XLSX.utils.book_append_sheet(wb, ws, "Pallet Info");
    XLSX.writeFile(wb, "AmazonPalletInfo_" + (s.shipmentId || s.id) + ".xlsx");
  }

  return <div style={{ padding: 16, fontSize: 12 }}>
    {/* 顶栏 */}
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <button onClick={onBack} style={{ padding: "4px 10px", fontSize: 11, border: "1px solid " + T.bd, background: "#fff", borderRadius: 4, cursor: "pointer" }}>{"\u2190 \u8fd4\u56de\u5de5\u4f5c\u53f0"}</button>
        <h2 style={{ fontSize: 14, margin: 0 }}>{"\ud83d\udce6 FBA \u8d27\u4ef6\u8ffd\u8e2a\u8868"}</h2>
      </div>
      <div style={{ fontSize: 11, color: T.tx2 }}>
        <input type="text" value={searchQ} onChange={function(ev) { setSearchQ(ev.target.value); }} placeholder="\u641c\u7d22 ShipmentID/SKU/\u4ed3\u5e93..." style={{ padding: "4px 8px", border: "1px solid " + T.bd, borderRadius: 4, fontSize: 11, width: 220 }} />
      </div>
    </div>

    {/* 状态 tabs */}
    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 12 }}>
      {[
        { k: "all", l: "\u5168\u90e8", n: stats.total || 0 },
        { k: "pending_pallet", l: "\u5f85\u8865\u5f55\u6258\u6570", n: stats.pending_pallet || 0, hot: true },
        { k: "ready_pickup", l: "\u5df2\u8865\u5f55\u5f85\u63d0\u8d27", n: stats.ready_pickup || 0 },
        { k: "in_transit", l: "\u5728\u9014", n: stats.in_transit || 0 },
        { k: "delivered", l: "\u5df2\u7b7e\u6536", n: stats.delivered || 0 },
      ].map(function(t) {
        var active = filter === t.k;
        return <button key={t.k} onClick={function() { changeFilter(t.k); }} style={{ padding: "4px 12px", fontSize: 11, border: active ? "1px solid #2563eb" : "1px solid " + T.bd, background: active ? "#2563eb15" : (t.hot ? "#fef3c7" : "#fff"), color: active ? "#2563eb" : (t.hot ? "#92400e" : T.tx), borderRadius: 4, fontWeight: 600, cursor: "pointer" }}>
          {t.l + " " + t.n}
        </button>;
      })}
      <button onClick={loadAll} style={{ padding: "4px 10px", fontSize: 11, border: "1px solid " + T.bd, background: "#fff", borderRadius: 4, cursor: "pointer", marginLeft: "auto" }}>{"\u21bb \u5237\u65b0"}</button>
    </div>
    
    {/* 批量操作 - 仅当选中了 货件 时显示 */}
    {Object.keys(selected).filter(function(k) { return selected[k]; }).length > 0 && <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12, padding: "6px 12px", background: "#dbeafe", borderRadius: 4, fontSize: 11 }}>
      <span style={{ color: "#1e40af", fontWeight: 600 }}>{"\u5df2\u9009 " + Object.keys(selected).filter(function(k) { return selected[k]; }).length + " \u4e2a"}</span>
      <button onClick={bulkDelete} style={{ padding: "3px 10px", fontSize: 11, border: "1px solid #dc2626", background: "#fff", color: "#dc2626", borderRadius: 3, cursor: "pointer", fontWeight: 600 }}>{"\u00d7 \u6279\u91cf\u5220\u9664"}</button>
      <button onClick={function() { setSelected({}); }} style={{ padding: "3px 10px", fontSize: 11, border: "1px solid " + T.bd, background: "#fff", borderRadius: 3, cursor: "pointer", marginLeft: "auto" }}>{"\u53d6\u6d88\u9009\u62e9"}</button>
    </div>}

    {loading && <div style={{ padding: 20, textAlign: "center", color: T.tx2 }}>{"\u52a0\u8f7d\u4e2d..."}</div>}

    {!loading && filtered.length === 0 && <div style={{ padding: 30, textAlign: "center", color: T.tx2 }}>
      <div style={{ fontSize: 14 }}>{"\u8fd8\u6ca1\u6709\u8d27\u4ef6\u8bb0\u5f55"}</div>
      <div style={{ fontSize: 11, marginTop: 6 }}>{"\u53bb\u5de5\u4f5c\u53f0 [\ud83d\udce6\u6279\u91cf\u53d1\u8d27] \u540e \u5c06\u81ea\u52a8\u521b\u5efa\u8d27\u4ef6\u8bb0\u5f55"}</div>
    </div>}

    {/* 列表 */}
    {!loading && filtered.length > 0 && <table style={{ width: "100%", fontSize: 11, borderCollapse: "collapse", background: "#fff", borderRadius: 6, overflow: "hidden", boxShadow: "0 1px 3px rgba(0,0,0,0.05)" }}>
      <thead><tr style={{ background: "#f8fafc" }}>
        <th style={{ padding: 8, width: 30, textAlign: "center", borderBottom: "1px solid " + T.bd }}>
          <input type="checkbox" checked={Object.keys(selected).filter(function(k) { return selected[k]; }).length > 0 && filtered.every(function(s) { return selected[s.id]; })} onChange={toggleAll} />
        </th>
        <th style={{ padding: 8, textAlign: "left", borderBottom: "1px solid " + T.bd }}>Shipment ID</th>
        <th style={{ padding: 8, textAlign: "left", borderBottom: "1px solid " + T.bd }}>SKU</th>
        <th style={{ padding: 8, textAlign: "center", borderBottom: "1px solid " + T.bd }}>{"\u6d77\u5916\u4ed3"}</th>
        <th style={{ padding: 8, textAlign: "center", borderBottom: "1px solid " + T.bd }}>FBA</th>
        <th style={{ padding: 8, textAlign: "center", borderBottom: "1px solid " + T.bd }}>{"\u8fd0\u8f93"}</th>
        <th style={{ padding: 8, textAlign: "center", borderBottom: "1px solid " + T.bd }}>{"\u72b6\u6001"}</th>
        <th style={{ padding: 8, textAlign: "center", borderBottom: "1px solid " + T.bd }}>{"\u4f30\u7b97 \u2192 \u5b9e\u9645"}</th>
        <th style={{ padding: 8, textAlign: "center", borderBottom: "1px solid " + T.bd }}>{"\u521b\u5efa\u65e5\u671f"}</th>
        <th style={{ padding: 8, textAlign: "center", borderBottom: "1px solid " + T.bd }}>{"\u64cd\u4f5c"}</th>
      </tr></thead>
      <tbody>{filtered.map(function(s) {
        var st = STATUS_COLORS[s.status] || { bg: "#f1f5f9", color: "#475569" };
        var statusLabel = STATUS_LABELS[s.status] || s.status;
        var skuParsed = s.skuList ? (function() { try { return JSON.parse(s.skuList); } catch(e) { return null; } })() : null;
        var skuShow = skuParsed && skuParsed.length > 0 ? (skuParsed.length === 1 ? skuParsed[0].sku : skuParsed[0].sku + " +" + (skuParsed.length - 1)) : "-";
        var skuTip = skuParsed && skuParsed.length > 0 ? skuParsed.map(function(x) { return x.sku + " (" + (x.qty || 0) + "\u4ef6/" + (x.boxes || 0) + "\u7bb1)"; }).join("\n") : "";
        var bgColor = s.status === "pending_pallet" ? "#fef3c708" : "transparent";
        return <tr key={s.id} style={{ borderTop: "1px solid " + T.bd, background: bgColor }}>
          <td style={{ padding: 8, textAlign: "center" }}>
            <input type="checkbox" checked={!!selected[s.id]} onChange={function(ev) {
              var ns = Object.assign({}, selected);
              if (ev.target.checked) ns[s.id] = true;
              else delete ns[s.id];
              setSelected(ns);
            }} />
          </td>
          <td style={{ padding: 8, fontFamily: "monospace", fontSize: 10 }}>{s.shipmentId || <span style={{ color: T.tx3 }}>{"(\u672a\u8865\u5f55)"}</span>}</td>
          <td style={{ padding: 8 }} title={skuTip}>{skuShow}{skuParsed && skuParsed.length > 1 && <span style={{ marginLeft: 4, color: T.tx3, fontSize: 9, cursor: "help" }}>{"\u24d8"}</span>}</td>
          <td style={{ padding: 8, textAlign: "center" }}>{s.fromWarehouse || "-"}</td>
          <td style={{ padding: 8, textAlign: "center" }}>{s.toFbaWarehouse || "-"}</td>
          <td style={{ padding: 8, textAlign: "center" }}>{s.carrier ? <span style={{ padding: "1px 6px", background: s.carrier === "UPS" ? "#fef3c7" : s.carrier === "LTL" ? "#dbeafe" : "#f1f5f9", color: s.carrier === "UPS" ? "#92400e" : s.carrier === "LTL" ? "#1e40af" : "#475569", borderRadius: 3, fontSize: 9, fontWeight: 600 }}>{s.carrier}</span> : <span style={{ color: T.tx3 }}>{"-"}</span>}</td>
          <td style={{ padding: 8, textAlign: "center" }}><span style={{ padding: "2px 8px", background: st.bg, color: st.color, borderRadius: 4, fontSize: 10, fontWeight: 600 }}>{statusLabel}</span></td>
          <td style={{ padding: 8, textAlign: "center", fontSize: 10 }}>
            <div>{(s.estPallets || "?") + "\u6258 " + (s.estWeightKg || "?") + "kg"}</div>
            <div style={{ color: s.actualPallets ? "#059669" : T.tx3 }}>{s.actualPallets ? "\u2713 " + s.actualPallets + "\u6258 " + s.actualWeightKg + "kg" : "(\u5f85\u8865\u5f55)"}</div>
          </td>
          <td style={{ padding: 8, textAlign: "center", fontSize: 10 }}>{s.createdDate ? (function() { try { return new Date(s.createdDate).toISOString().slice(0, 10); } catch(e) { return String(s.createdDate).slice(0, 10); } })() : "-"}</td>
          <td style={{ padding: 8, textAlign: "center" }}>
            {(s.status === "pending_pallet" || s.status === "ready_pickup") && <button onClick={function() { openPalletModal(s); }} style={{ padding: "3px 8px", fontSize: 10, border: "1px solid #2563eb", background: "#2563eb", color: "#fff", borderRadius: 3, cursor: "pointer", marginRight: 4 }}>{"\u270f \u8865\u5f55"}</button>}
            {s.status === "pending_pallet" && <button onClick={function() { openSplitModal(s); }} style={{ padding: "3px 8px", fontSize: 10, border: "1px solid #7c3aed", background: "#fff", color: "#7c3aed", borderRadius: 3, cursor: "pointer", marginRight: 4 }} title="\u4e9a\u9a6c\u900a\u540e\u53f0\u62c6\u4e86 \u5206\u591a\u4ed3 \u8fd9\u91cc\u4e5f\u62c6">{"\u229e \u62c6\u5206"}</button>}
            {s.actualPallets > 0 && <button onClick={function() { downloadAmazonImport(s); }} style={{ padding: "3px 8px", fontSize: 10, border: "1px solid #059669", background: "#fff", color: "#059669", borderRadius: 3, cursor: "pointer", marginRight: 4 }}>{"\u2193 Excel"}</button>}
            <button onClick={function() {
              if (!confirm("\u786e\u8ba4\u5220\u9664\u8d27\u4ef6 " + (s.shipmentId || s.id) + " ?")) return;
              shipmentsApi.remove(s.id).then(loadAll);
            }} style={{ padding: "3px 6px", fontSize: 10, border: "1px solid " + T.bd, background: "#fff", color: "#dc2626", borderRadius: 3, cursor: "pointer" }}>{"\u00d7"}</button>
          </td>
        </tr>;
      })}</tbody>
    </table>}

    {/* ⭐ 分页 */}
    {!loading && totalPages > 1 && <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 12, padding: "8px 12px", background: "#f8fafc", borderRadius: 4, fontSize: 11 }}>
      <span style={{ color: T.tx2 }}>{"\u5171 " + totalCount + " \u6761, \u7b2c " + page + "/" + totalPages + " \u9875"}</span>
      <div style={{ display: "flex", gap: 6 }}>
        <button onClick={function() { setPage(1); }} disabled={page === 1} style={{ padding: "3px 8px", fontSize: 11, border: "1px solid " + T.bd, background: page === 1 ? "#f1f5f9" : "#fff", borderRadius: 3, cursor: page === 1 ? "not-allowed" : "pointer" }}>{"\u00ab \u9996\u9875"}</button>
        <button onClick={function() { if (page > 1) setPage(page - 1); }} disabled={page === 1} style={{ padding: "3px 8px", fontSize: 11, border: "1px solid " + T.bd, background: page === 1 ? "#f1f5f9" : "#fff", borderRadius: 3, cursor: page === 1 ? "not-allowed" : "pointer" }}>{"\u2039 \u4e0a\u4e00\u9875"}</button>
        <span style={{ padding: "3px 10px", fontSize: 11, color: T.tx }}>{page + " / " + totalPages}</span>
        <button onClick={function() { if (page < totalPages) setPage(page + 1); }} disabled={page === totalPages} style={{ padding: "3px 8px", fontSize: 11, border: "1px solid " + T.bd, background: page === totalPages ? "#f1f5f9" : "#fff", borderRadius: 3, cursor: page === totalPages ? "not-allowed" : "pointer" }}>{"\u4e0b\u4e00\u9875 \u203a"}</button>
        <button onClick={function() { setPage(totalPages); }} disabled={page === totalPages} style={{ padding: "3px 8px", fontSize: 11, border: "1px solid " + T.bd, background: page === totalPages ? "#f1f5f9" : "#fff", borderRadius: 3, cursor: page === totalPages ? "not-allowed" : "pointer" }}>{"\u672b\u9875 \u00bb"}</button>
      </div>
    </div>}

    {/* 补录弹窗 */}
    {palletModal && <div style={{ position: "fixed", top: 0, left: 0, width: "100%", height: "100%", background: "rgba(0,0,0,0.5)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 9999 }}>
      <div style={{ background: "#fff", borderRadius: 8, width: 540, maxHeight: "90vh", overflow: "auto", padding: 20 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
          <h3 style={{ fontSize: 14, margin: 0 }}>{"\u270f \u8865\u5f55\u6258\u6570\u6570\u636e"}</h3>
          <button onClick={function() { setPalletModal(null); }} style={{ padding: "2px 10px", border: "1px solid " + T.bd, background: "#fff", borderRadius: 3, cursor: "pointer", fontSize: 11 }}>{"\u00d7 \u5173\u95ed"}</button>
        </div>
        
        <div style={{ background: "#f8fafc", padding: 10, borderRadius: 4, fontSize: 11, marginBottom: 12 }}>
          <div>{"\u6d77\u5916\u4ed3: " + (palletModal.shipment.fromWarehouse || "-") + " \u2192 FBA: " + (palletModal.shipment.toFbaWarehouse || "-")}</div>
          <div style={{ color: T.tx2, marginTop: 4 }}>{"\u6211\u4eec\u4f30\u7b97: " + (palletModal.shipment.estPallets || 0) + "\u6258, " + (palletModal.shipment.estWeightKg || 0) + "kg, " + (palletModal.shipment.estBoxes || 0) + "\u7bb1"}</div>
        </div>

        <div style={{ marginBottom: 10 }}>
          <label style={{ display: "block", fontSize: 11, color: T.tx2, marginBottom: 4 }}>{"Shipment ID (\u4e9a\u9a6c\u900a\u540e\u53f0)"}</label>
          <input type="text" value={palletModal.shipmentId} onChange={function(ev) { setPalletModal(Object.assign({}, palletModal, { shipmentId: ev.target.value })); }} placeholder="FBA17X8R..." style={{ width: "100%", padding: 6, border: "1px solid " + T.bd, borderRadius: 3, fontSize: 11, fontFamily: "monospace", boxSizing: "border-box" }} />
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 10 }}>
          <div>
            <label style={{ display: "block", fontSize: 11, color: T.tx2, marginBottom: 4 }}>{"\u5b9e\u9645\u6258\u6570 *"}</label>
            <input type="number" value={palletModal.actualPallets} onChange={function(ev) { setPalletModal(Object.assign({}, palletModal, { actualPallets: Number(ev.target.value) || 0 })); }} style={{ width: "100%", padding: 6, border: "1.5px solid #d97706", borderRadius: 3, fontSize: 13, fontWeight: 700, boxSizing: "border-box" }} />
          </div>
          <div>
            <label style={{ display: "block", fontSize: 11, color: T.tx2, marginBottom: 4 }}>{"\u5b9e\u9645\u603b\u91cd (kg) *"}</label>
            <input type="number" value={palletModal.actualWeightKg} onChange={function(ev) { setPalletModal(Object.assign({}, palletModal, { actualWeightKg: Number(ev.target.value) || 0 })); }} style={{ width: "100%", padding: 6, border: "1.5px solid #d97706", borderRadius: 3, fontSize: 13, fontWeight: 700, boxSizing: "border-box" }} />
          </div>
          <div>
            <label style={{ display: "block", fontSize: 11, color: T.tx2, marginBottom: 4 }}>{"\u5b9e\u9645CBM"}</label>
            <input type="number" step="0.001" value={palletModal.actualCBM} onChange={function(ev) { setPalletModal(Object.assign({}, palletModal, { actualCBM: Number(ev.target.value) || 0 })); }} style={{ width: "100%", padding: 6, border: "1px solid " + T.bd, borderRadius: 3, fontSize: 11, boxSizing: "border-box" }} />
          </div>
          <div>
            <label style={{ display: "block", fontSize: 11, color: T.tx2, marginBottom: 4 }}>{"\u5b9e\u9645\u7bb1\u6570"}</label>
            <input type="number" value={palletModal.actualBoxes} onChange={function(ev) { setPalletModal(Object.assign({}, palletModal, { actualBoxes: Number(ev.target.value) || 0 })); }} style={{ width: "100%", padding: 6, border: "1px solid " + T.bd, borderRadius: 3, fontSize: 11, boxSizing: "border-box" }} />
          </div>
        </div>

        {/* 各托明细 - 折叠 */}
        <div style={{ marginBottom: 12, borderTop: "1px solid " + T.bd, paddingTop: 10 }}>
          <button onClick={function() { setShowDetailMode(!showDetailMode); }} style={{ padding: "4px 10px", fontSize: 11, border: "1px solid " + T.bd, background: "#fff", borderRadius: 3, cursor: "pointer", color: T.tx2 }}>
            {(showDetailMode ? "\u25be" : "\u25b8") + " \u5404\u6258\u660e\u7ec6 (\u53ef\u9009)"}
          </button>
          {showDetailMode && <div style={{ marginTop: 8, padding: 10, background: "#fafafa", borderRadius: 4 }}>
            <div style={{ fontSize: 10, color: T.tx2, marginBottom: 6 }}>{"\u8865\u5145 \u5404\u6258\u91cd\u91cf/\u9ad8\u5ea6/\u7bb1\u6570 (\u6d77\u5916\u4ed3\u8fd4\u7684\u8be6\u7ec6\u6570\u636e)"}</div>
            <div style={{ display: "flex", gap: 6, marginBottom: 6, fontSize: 10, color: T.tx2 }}>
              <div style={{ width: 40 }}>{"\u6258\u53f7"}</div>
              <div style={{ flex: 1 }}>{"\u91cd\u91cf(kg)"}</div>
              <div style={{ flex: 1 }}>{"\u9ad8\u5ea6(cm)"}</div>
              <div style={{ flex: 1 }}>{"\u7bb1\u6570"}</div>
              <div style={{ width: 24 }}></div>
            </div>
            {palletModal.palletDetails.map(function(p, idx) {
              return <div key={idx} style={{ display: "flex", gap: 6, marginBottom: 4 }}>
                <div style={{ width: 40, padding: "4px 0", fontSize: 11, fontWeight: 600 }}>{"#" + (idx + 1)}</div>
                <input type="number" value={p.weightKg || 0} onChange={function(ev) { var ds = palletModal.palletDetails.slice(); ds[idx] = Object.assign({}, p, { weightKg: Number(ev.target.value) || 0 }); setPalletModal(Object.assign({}, palletModal, { palletDetails: ds })); }} style={{ flex: 1, padding: 4, border: "1px solid " + T.bd, borderRadius: 3, fontSize: 11, boxSizing: "border-box" }} />
                <input type="number" value={p.heightCm || 0} onChange={function(ev) { var ds = palletModal.palletDetails.slice(); ds[idx] = Object.assign({}, p, { heightCm: Number(ev.target.value) || 0 }); setPalletModal(Object.assign({}, palletModal, { palletDetails: ds })); }} style={{ flex: 1, padding: 4, border: "1px solid " + T.bd, borderRadius: 3, fontSize: 11, boxSizing: "border-box" }} />
                <input type="number" value={p.boxes || 0} onChange={function(ev) { var ds = palletModal.palletDetails.slice(); ds[idx] = Object.assign({}, p, { boxes: Number(ev.target.value) || 0 }); setPalletModal(Object.assign({}, palletModal, { palletDetails: ds })); }} style={{ flex: 1, padding: 4, border: "1px solid " + T.bd, borderRadius: 3, fontSize: 11, boxSizing: "border-box" }} />
                <button onClick={function() { var ds = palletModal.palletDetails.filter(function(_, i) { return i !== idx; }); setPalletModal(Object.assign({}, palletModal, { palletDetails: ds })); }} style={{ width: 24, fontSize: 11, border: "1px solid " + T.bd, background: "#fff", color: "#dc2626", borderRadius: 3, cursor: "pointer" }}>{"\u00d7"}</button>
              </div>;
            })}
            <button onClick={function() { 
              var ds = palletModal.palletDetails.slice();
              ds.push({ palletNo: ds.length + 1, weightKg: 0, heightCm: 0, boxes: 0 });
              setPalletModal(Object.assign({}, palletModal, { palletDetails: ds }));
            }} style={{ padding: "3px 10px", fontSize: 10, border: "1px dashed #2563eb", background: "#fff", color: "#2563eb", borderRadius: 3, cursor: "pointer", marginTop: 4 }}>{"+ \u52a0\u4e00\u6258"}</button>
          </div>}
        </div>

        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", borderTop: "1px solid " + T.bd, paddingTop: 12 }}>
          <button onClick={function() { setPalletModal(null); }} style={{ padding: "6px 14px", fontSize: 11, border: "1px solid " + T.bd, background: "#fff", borderRadius: 3, cursor: "pointer" }}>{"\u53d6\u6d88"}</button>
          <button onClick={savePallet} disabled={!palletModal.actualPallets || !palletModal.actualWeightKg} style={{ padding: "6px 14px", fontSize: 11, border: "1px solid #2563eb", background: !palletModal.actualPallets || !palletModal.actualWeightKg ? "#cbd5e1" : "#2563eb", color: "#fff", borderRadius: 3, cursor: "pointer", fontWeight: 600 }}>{"\u4fdd\u5b58 \u2192 \u4e0b\u8f7dExcel"}</button>
        </div>
      </div>
    </div>}
    
    {/* ⭐ 拆分弹窗 */}
    {splitModal && <div style={{ position: "fixed", top: 0, left: 0, width: "100%", height: "100%", background: "rgba(0,0,0,0.5)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 9999 }}>
      <div style={{ background: "#fff", borderRadius: 8, width: 600, maxHeight: "90vh", overflow: "auto", padding: 20 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
          <h3 style={{ fontSize: 14, margin: 0, color: "#7c3aed" }}>{"\u229e \u62c6\u5206\u8d27\u4ef6 (\u4e9a\u9a6c\u900a\u540e\u53f0\u62c6\u591a\u4ed3)"}</h3>
          <button onClick={function() { setSplitModal(null); }} style={{ padding: "2px 10px", border: "1px solid " + T.bd, background: "#fff", borderRadius: 3, cursor: "pointer", fontSize: 11 }}>{"\u00d7 \u5173\u95ed"}</button>
        </div>
        
        <div style={{ background: "#f3e8ff", padding: 10, borderRadius: 4, fontSize: 11, marginBottom: 12, color: "#5b21b6" }}>
          <div style={{ fontWeight: 600, marginBottom: 4 }}>{"\u539f\u8d27\u4ef6: " + (splitModal.shipment.fromWarehouse || "-") + " \u2192 " + (splitModal.shipment.toFbaWarehouse || "-")}</div>
          <div style={{ fontSize: 10 }}>{"\u4f30\u7b97 " + (splitModal.shipment.estPallets || 0) + "\u6258 " + (splitModal.shipment.estWeightKg || 0) + "kg " + (splitModal.shipment.estBoxes || 0) + "\u7bb1"}</div>
          <div style={{ fontSize: 10, marginTop: 4 }}>{"\u62c6\u5206\u540e \u539f\u8d27\u4ef6\u5c06\u88ab\u5220\u9664, \u751f\u6210 N \u4e2a\u65b0\u8d27\u4ef6\u6309\u6bd4\u4f8b\u5206\u644a SKU/\u4f30\u7b97"}</div>
        </div>

        {/* 分仓列表 */}
        <div style={{ marginBottom: 12 }}>
          <div style={{ display: "flex", gap: 6, marginBottom: 6, fontSize: 10, color: T.tx2 }}>
            <div style={{ width: 30 }}>#</div>
            <div style={{ flex: 1 }}>{"FBA\u4ed3\u4ee3\u53f7 *"}</div>
            <div style={{ width: 80 }}>{"\u6bd4\u4f8b *"}</div>
            <div style={{ flex: 1 }}>{"Shipment ID (\u53ef\u540e\u8865)"}</div>
            <div style={{ width: 30 }}></div>
          </div>
          {splitModal.splits.map(function(sp, idx) {
            return <div key={idx} style={{ display: "flex", gap: 6, marginBottom: 6, alignItems: "center" }}>
              <div style={{ width: 30, textAlign: "center", fontWeight: 600 }}>{(idx + 1)}</div>
              <input type="text" value={sp.toFbaWarehouse} onChange={function(ev) {
                var ss = splitModal.splits.slice();
                ss[idx] = Object.assign({}, sp, { toFbaWarehouse: ev.target.value.toUpperCase() });
                setSplitModal(Object.assign({}, splitModal, { splits: ss }));
              }} placeholder="LAX9" style={{ flex: 1, padding: 6, border: "1px solid " + T.bd, borderRadius: 3, fontSize: 11, fontFamily: "monospace", boxSizing: "border-box" }} />
              <div style={{ width: 80, display: "flex", alignItems: "center", gap: 2 }}>
                <input type="number" step="0.01" min="0" max="1" value={sp.qtyRatio} onChange={function(ev) {
                  var ss = splitModal.splits.slice();
                  ss[idx] = Object.assign({}, sp, { qtyRatio: Number(ev.target.value) || 0 });
                  setSplitModal(Object.assign({}, splitModal, { splits: ss }));
                }} style={{ flex: 1, padding: 6, border: "1.5px solid #7c3aed", borderRadius: 3, fontSize: 11, fontWeight: 600, boxSizing: "border-box" }} />
                <span style={{ fontSize: 10, color: T.tx2 }}>{"=" + Math.round((sp.qtyRatio || 0) * 100) + "%"}</span>
              </div>
              <input type="text" value={sp.shipmentId} onChange={function(ev) {
                var ss = splitModal.splits.slice();
                ss[idx] = Object.assign({}, sp, { shipmentId: ev.target.value });
                setSplitModal(Object.assign({}, splitModal, { splits: ss }));
              }} placeholder="FBA17X8R..." style={{ flex: 1, padding: 6, border: "1px solid " + T.bd, borderRadius: 3, fontSize: 11, fontFamily: "monospace", boxSizing: "border-box" }} />
              {splitModal.splits.length > 2 && <button onClick={function() {
                var ss = splitModal.splits.filter(function(_, i) { return i !== idx; });
                setSplitModal(Object.assign({}, splitModal, { splits: ss }));
              }} style={{ width: 24, fontSize: 11, border: "1px solid " + T.bd, background: "#fff", color: "#dc2626", borderRadius: 3, cursor: "pointer" }}>{"\u00d7"}</button>}
              {splitModal.splits.length <= 2 && <div style={{ width: 24 }}></div>}
            </div>;
          })}
          
          {(function() {
            var sum = splitModal.splits.reduce(function(s, x) { return s + (x.qtyRatio || 0); }, 0);
            var diff = Math.abs(sum - 1);
            return <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 8, padding: 6, background: diff < 0.01 ? "#dcfce7" : "#fef3c7", borderRadius: 4, fontSize: 11 }}>
              <span style={{ color: diff < 0.01 ? "#166534" : "#92400e", fontWeight: 600 }}>{(diff < 0.01 ? "\u2713 " : "\u26a0 ") + "\u6bd4\u4f8b\u603b\u548c: " + sum.toFixed(2) + (diff < 0.01 ? " (\u6b63\u786e)" : " (\u5e94=1.00)")}</span>
              <button onClick={function() {
                // 自动均分
                var n = splitModal.splits.length;
                var perR = Math.round(100 / n) / 100;
                var ss = splitModal.splits.map(function(sp, i) { return Object.assign({}, sp, { qtyRatio: i === n - 1 ? Math.round((1 - perR * (n - 1)) * 100) / 100 : perR }); });
                setSplitModal(Object.assign({}, splitModal, { splits: ss }));
              }} style={{ marginLeft: "auto", padding: "2px 8px", fontSize: 10, border: "1px solid " + T.bd, background: "#fff", borderRadius: 3, cursor: "pointer" }}>{"\u5e73\u5747\u5206"}</button>
            </div>;
          })()}
          
          <button onClick={function() {
            var ss = splitModal.splits.slice();
            ss.push({ toFbaWarehouse: "", qtyRatio: 0, shipmentId: "" });
            setSplitModal(Object.assign({}, splitModal, { splits: ss }));
          }} style={{ marginTop: 8, padding: "4px 12px", fontSize: 11, border: "1px dashed #7c3aed", background: "#fff", color: "#7c3aed", borderRadius: 3, cursor: "pointer" }}>{"+ \u52a0\u4e00\u4e2a\u5206\u4ed3"}</button>
        </div>

        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", borderTop: "1px solid " + T.bd, paddingTop: 12 }}>
          <button onClick={function() { setSplitModal(null); }} style={{ padding: "6px 14px", fontSize: 11, border: "1px solid " + T.bd, background: "#fff", borderRadius: 3, cursor: "pointer" }}>{"\u53d6\u6d88"}</button>
          <button onClick={saveSplit} style={{ padding: "6px 14px", fontSize: 11, border: "1px solid #7c3aed", background: "#7c3aed", color: "#fff", borderRadius: 3, cursor: "pointer", fontWeight: 600 }}>{"\u62c6\u5206 (\u5220\u9664\u539f\u8d27\u4ef6)"}</button>
        </div>
      </div>
    </div>}
  </div>;
}
