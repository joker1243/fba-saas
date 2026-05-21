import { useEffect, useState } from "react";
import { cronApi } from "../api/client";

var T = { bd: "#e2e8f0", tx: "#0f172a", tx2: "#475569", tx3: "#94a3b8" };

var HEALTH_CONFIG = {
  ok:        { c: "#059669", bg: "#dcfce7", l: "\u2705 \u8fd0\u884c\u6b63\u5e38" },
  running:   { c: "#2563eb", bg: "#dbeafe", l: "\ud83d\udd04 \u6b63\u5728\u8fd0\u884c\u4e2d" },
  stale:     { c: "#d97706", bg: "#fef3c7", l: "\u26a0\ufe0f \u6570\u636e\u504f\u8001" },
  failed:    { c: "#dc2626", bg: "#fee2e2", l: "\u274c \u8fd0\u884c\u5931\u8d25" },
  never_ran: { c: "#94a3b8", bg: "#f1f5f9", l: "\u23f8 \u4ece\u672a\u8fd0\u884c" },
  unknown:   { c: "#94a3b8", bg: "#f1f5f9", l: "\u2754 \u672a\u77e5\u72b6\u6001" },
};

function fmtDate(s) {
  if (!s) return "-";
  var d = new Date(s);
  return d.toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });
}

function fmtDuration(ms) {
  if (ms == null) return "-";
  if (ms < 1000) return ms + "ms";
  if (ms < 60000) return (ms / 1000).toFixed(1) + "s";
  var m = Math.floor(ms / 60000);
  var s = Math.floor((ms % 60000) / 1000);
  return m + "m" + s + "s";
}

export default function CronStatus() {
  var [data, setData] = useState(null);
  var [loading, setLoading] = useState(false);
  var [err, setErr] = useState("");
  var [triggering, setTriggering] = useState(false);
  
  var me = JSON.parse(localStorage.getItem("user") || "{}");
  var isAdmin = me.role === "admin" || me.role === "superadmin";
  
  async function load() {
    setLoading(true); setErr("");
    try {
      var d = await cronApi.status();
      setData(d);
    } catch (e) {
      setErr((e.response && e.response.data && e.response.data.error) || e.message);
    }
    setLoading(false);
  }
  
  useEffect(function() { 
    load();
  }, []);
  
  // 动态调整刷新频率 - running 时5s 否则30s (实时进度)
  useEffect(function() {
    if (!data) return;
    var interval = data.health === "running" ? 5000 : 30000;
    var t = setInterval(load, interval);
    return function() { clearInterval(t); };
  }, [data && data.health]);
  
  async function trigger() {
    if (!confirm("\u624b\u52a8\u89e6\u53d1\u540c\u6b65? (\u5728\u540e\u53f0\u8fd0\u884c \u9700\u51e0\u5206\u949f)")) return;
    setTriggering(true); setErr("");
    try {
      await cronApi.trigger();
      // 触发后 立即刷新 看到 running 状态
      setTimeout(load, 500);
    } catch (e) {
      setErr((e.response && e.response.data && e.response.data.error) || e.message);
    }
    setTriggering(false);
  }
  
  if (loading && !data) return <div style={{ padding: 30, color: T.tx2, fontFamily: "system-ui" }}>{"\u52a0\u8f7d\u4e2d..."}</div>;
  if (err && !data) return <div style={{ padding: 30, color: "#c00", fontFamily: "system-ui" }}>{"\u9519\u8bef: " + err}</div>;
  if (!data) return null;
  
  var hc = HEALTH_CONFIG[data.health] || HEALTH_CONFIG.unknown;
  
  return (
    <div style={{ padding: 16, fontFamily: "system-ui, sans-serif" }}>
      <h2 style={{ fontSize: 16, margin: "0 0 4px" }}>{"\u23f0 \u5b9a\u65f6\u4efb\u52a1\u72b6\u6001"}</h2>
      <div style={{ fontSize: 11, color: T.tx2, marginBottom: 12 }}>
        {"\u6bcf\u5929 \u4eac\u65f6 02:00 \u81ea\u52a8\u540c\u6b65 G+ \u5168\u5957\u6570\u636e \u00b7 admin\u53ef\u624b\u52a8\u89e6\u53d1\u3002"}
      </div>
      
      {err && <div style={{ background: "#fee", padding: 10, borderRadius: 6, color: "#c00", marginBottom: 10, fontSize: 11 }}>{"\u26a0 " + err}</div>}
      
      {/* ⭐ Running 时 显示进度 banner (实时) */}
      {data.health === "running" && data.lastRun && (function() {
        var startMs = data.lastRun.startedAt ? new Date(data.lastRun.startedAt).getTime() : Date.now();
        var elapsedSec = Math.floor((Date.now() - startMs) / 1000);
        var elapsedDisplay = elapsedSec < 60 ? elapsedSec + "s" : Math.floor(elapsedSec/60) + "m" + (elapsedSec%60) + "s";
        // 预估进度: 5-8分钟 跑完 - 按 300s 100% 算
        var pct = Math.min(95, Math.round(elapsedSec / 300 * 100));
        return (
          <div style={{ background: "#dbeafe", border: "2px solid #2563eb", borderRadius: 8, padding: "16px 20px", marginBottom: 14 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
              <div>
                <div style={{ fontSize: 14, fontWeight: 700, color: "#2563eb" }}>
                  {"\ud83d\udd04 \u540c\u6b65\u6b63\u5728\u8fd0\u884c\u4e2d ... \u5df2\u8fd0\u884c " + elapsedDisplay}
                </div>
                <div style={{ fontSize: 11, color: T.tx2, marginTop: 4 }}>
                  {"\u5168\u5957\u540c\u6b65 \u9700 5-8 \u5206\u949f (3000+SKU) \u00b7 \u6b63\u5728\u62c9 G+ inventory/selling/transfers/fbaInventoryV2"}
                </div>
              </div>
              <div style={{ fontSize: 24, fontWeight: 700, color: "#2563eb" }}>{pct + "%"}</div>
            </div>
            {/* 进度条 */}
            <div style={{ background: "#fff", borderRadius: 4, overflow: "hidden", height: 8, border: "1px solid #2563eb40" }}>
              <div style={{ background: "linear-gradient(90deg, #2563eb, #3b82f6)", height: "100%", width: pct + "%", transition: "width 0.5s" }}></div>
            </div>
            <div style={{ fontSize: 10, color: T.tx3, marginTop: 6 }}>
              {"\u5f00\u59cb: " + fmtDate(data.lastRun.startedAt) + " \u00b7 \u6bcf 5\u79d2 \u81ea\u52a8\u5237\u65b0"}
            </div>
          </div>
        );
      })()}
      
      {/* 总状态卡 */}
      <div style={{ background: hc.bg, border: "2px solid " + hc.c + "30", borderRadius: 8, padding: "14px 18px", marginBottom: 14 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
          <div>
            <div style={{ fontSize: 14, fontWeight: 700, color: hc.c, marginBottom: 4 }}>{hc.l}</div>
            <div style={{ fontSize: 11, color: T.tx2 }}>{data.healthMessage}</div>
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <button
              onClick={load}
              disabled={loading}
              style={{ padding: "6px 14px", borderRadius: 5, border: "1px solid " + T.bd, background: "#fff", fontSize: 12, cursor: "pointer" }}
            >{loading ? "\u5237\u65b0\u4e2d..." : "\u21bb \u5237\u65b0"}</button>
            {isAdmin && (
              <button
                onClick={trigger}
                disabled={triggering || data.health === "running"}
                style={{ padding: "6px 14px", borderRadius: 5, border: "none", background: "#2563eb", color: "#fff", fontSize: 12, fontWeight: 700, cursor: triggering ? "wait" : (data.health === "running" ? "not-allowed" : "pointer"), opacity: (triggering || data.health === "running") ? 0.6 : 1 }}
              >{triggering ? "\u89e6\u53d1\u4e2d..." : "\u26a1 \u624b\u52a8\u89e6\u53d1"}</button>
            )}
          </div>
        </div>
      </div>
      
      {/* 概要卡 4个 */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 10, marginBottom: 14 }}>
        <Stat label="运行计划" value={data.schedule} sub={data.timezone} />
        <Stat label="总运行次数" value={data.stats.totalRuns} />
        <Stat label="最近一次成功" value={fmtDate(data.stats.lastSuccessAt)} small />
        <Stat label="最近一次失败" value={fmtDate(data.stats.lastFailureAt)} sub={data.stats.lastFailureMessage ? data.stats.lastFailureMessage.slice(0, 40) : ""} small color={data.stats.lastFailureAt ? "#dc2626" : T.tx3} />
      </div>
      
      {/* 历史列表 */}
      <h3 style={{ fontSize: 13, margin: "16px 0 8px" }}>{"\u8fd0\u884c\u5386\u53f2 (\u6700\u8fd110\u6b21)"}</h3>
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11 }}>
        <thead>
          <tr style={{ background: "#f1f5f9", textAlign: "left" }}>
            <th style={{ padding: 6 }}>{"\u5f00\u59cb\u65f6\u95f4"}</th>
            <th style={{ padding: 6 }}>{"\u72b6\u6001"}</th>
            <th style={{ padding: 6 }}>{"\u8017\u65f6"}</th>
            <th style={{ padding: 6 }}>{"\u89e6\u53d1\u65b9\u5f0f"}</th>
            <th style={{ padding: 6 }}>{"\u62c9\u53d6\u6570\u636e\u91cf"}</th>
            <th style={{ padding: 6 }}>{"\u5907\u6ce8"}</th>
          </tr>
        </thead>
        <tbody>
          {data.recent.map(function(r) {
            var meta = null;
            try { meta = r.metadata ? JSON.parse(r.metadata) : null; } catch (e) {}
            var statusColor = r.status === "success" ? "#059669" : r.status === "failed" ? "#dc2626" : "#2563eb";
            return (
              <tr key={r.id} style={{ borderBottom: "1px solid " + T.bd }}>
                <td style={{ padding: 6 }}>{fmtDate(r.startedAt)}</td>
                <td style={{ padding: 6 }}>
                  <span style={{ padding: "1px 6px", borderRadius: 3, background: statusColor + "15", color: statusColor, fontSize: 10, fontWeight: 600 }}>
                    {r.status === "success" ? "\u2713 \u6210\u529f" : r.status === "failed" ? "\u2717 \u5931\u8d25" : r.status === "running" ? "\u23f5 \u8fd0\u884c\u4e2d" : r.status}
                  </span>
                </td>
                <td style={{ padding: 6, color: T.tx2 }}>{fmtDuration(r.durationMs)}</td>
                <td style={{ padding: 6, color: T.tx2 }}>{r.triggerType === "manual" ? "\u624b\u52a8" : "\u5b9a\u65f6"}</td>
                <td style={{ padding: 6, color: T.tx2, fontSize: 10 }}>
                  {meta && meta.counts ? (
                    <span title={"\u5e93\u5b58: " + meta.counts.inventory + "\n\u9500\u91cf: " + meta.counts.selling + "\n\u8c03\u62e8: " + meta.counts.transfers + "\nFBA-V2: " + meta.counts.fbaInventoryV2 + "\n\u9500\u552e\u5206\u6790: " + meta.counts.salesAnalysis}>
                      {"\u5e93" + meta.counts.inventory + " | \u9500" + meta.counts.selling + " | \u8c03" + meta.counts.transfers + " | F" + meta.counts.fbaInventoryV2}
                    </span>
                  ) : "-"}
                </td>
                <td style={{ padding: 6, color: r.errorMessage ? "#dc2626" : T.tx3, fontSize: 10 }}>
                  {r.errorMessage ? r.errorMessage.slice(0, 60) : (meta && meta.snapshotId ? "Snapshot #" + meta.snapshotId : "")}
                </td>
              </tr>
            );
          })}
          {data.recent.length === 0 && (
            <tr><td colSpan={6} style={{ padding: 20, textAlign: "center", color: T.tx3 }}>{"\u6682\u65e0\u8fd0\u884c\u8bb0\u5f55"}</td></tr>
          )}
        </tbody>
      </table>
      
      {/* 配置告警提示 */}
      <div style={{ marginTop: 20, padding: "10px 14px", background: "#fff7e0", borderRadius: 6, fontSize: 11, color: "#92400e", border: "1px solid #fbbf24" }}>
        <b>{"\u26a0 \u544a\u8b66\u914d\u7f6e (\u53ef\u9009)"}</b>
        <div style={{ marginTop: 4 }}>{"\u6253\u90fd\u540c\u6b65\u5931\u8d25\u65f6 \u53ef\u901a\u8fc7 webhook \u63a8\u9001\u7ed9\u949b\u949b/\u98de\u4e66/\u4f01\u5fae\u3002\u5728 docker-compose.yml \u8bbe\u7f6e\u73af\u5883\u53d8\u91cf:"}</div>
        <pre style={{ margin: "6px 0 0", padding: 6, background: "#fff", borderRadius: 3, fontSize: 10, fontFamily: "monospace" }}>ALERT_WEBHOOK_URL=https://oapi.dingtalk.com/robot/send?access_token=xxx</pre>
      </div>
    </div>
  );
}

function Stat({ label, value, sub, small, color }) {
  return (
    <div style={{ padding: "10px 12px", background: "#fff", border: "1px solid " + T.bd, borderRadius: 6 }}>
      <div style={{ fontSize: 10, color: T.tx2, marginBottom: 4 }}>{label}</div>
      <div style={{ fontSize: small ? 11 : 16, fontWeight: small ? 500 : 700, color: color || T.tx, fontFamily: small ? "system-ui" : "inherit" }}>{value}</div>
      {sub && <div style={{ fontSize: 9, color: T.tx3, marginTop: 2 }}>{sub}</div>}
    </div>
  );
}
