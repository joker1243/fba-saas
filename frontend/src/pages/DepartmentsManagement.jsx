import { useEffect, useState } from "react";
import { departmentsApi, usersApi } from "../api/client";

var T = { bd: "#e2e8f0", tx: "#0f172a", tx2: "#475569", tx3: "#94a3b8" };

export default function DepartmentsManagement() {
  var [list, setList] = useState([]);
  var [users, setUsers] = useState([]);
  var [loading, setLoading] = useState(false);
  var [editing, setEditing] = useState(null);
  var [assignModal, setAssignModal] = useState(null);
  var [err, setErr] = useState("");
  
  var me = JSON.parse(localStorage.getItem("user") || "{}");
  var isAdmin = me.role === "admin" || me.role === "superadmin";
  
  async function load() {
    setLoading(true); setErr("");
    try {
      var [r1, r2] = await Promise.all([departmentsApi.list(), usersApi.list()]);
      setList(r1 || []);
      setUsers((r2 && r2.users) || []);
    } catch (e) {
      setErr((e.response && e.response.data && e.response.data.error) || e.message);
    }
    setLoading(false);
  }
  
  useEffect(function() { load(); }, []);
  
  async function saveDept(dept) {
    try {
      if (dept.id) {
        await departmentsApi.update(dept.id, { name: dept.name, description: dept.description, isActive: dept.isActive });
      } else {
        await departmentsApi.create({ code: dept.code, name: dept.name, description: dept.description });
      }
      setEditing(null);
      load();
    } catch (e) {
      alert((e.response && e.response.data && e.response.data.error) || e.message);
    }
  }
  
  async function delDept(id) {
    if (!confirm("\u786e\u5b9a\u5220\u9664\u8be5\u90e8\u95e8? (\u8be5\u90e8\u95e8\u6709SKU/\u4ed3\u5e93/\u7528\u6237\u65f6\u4f1a\u62d2\u7edd\u5220\u9664)")) return;
    try {
      await departmentsApi.remove(id);
      load();
    } catch (e) {
      var msg = (e.response && e.response.data && e.response.data.error) || e.message;
      var detail = e.response && e.response.data && e.response.data.detail;
      if (detail) msg += "\n\u5360\u7528: SKU=" + detail.skuCount + " \u4ed3\u5e93=" + detail.whCount + " \u7528\u6237=" + detail.userCount;
      alert(msg);
    }
  }
  
  async function saveAssign(deptId, userIds, leaderUserIds) {
    try {
      await departmentsApi.assignUsers(deptId, userIds, leaderUserIds);
      setAssignModal(null);
      load();
    } catch (e) {
      alert((e.response && e.response.data && e.response.data.error) || e.message);
    }
  }
  
  return (
    <div style={{ padding: 16, fontFamily: "system-ui, sans-serif" }}>
      <h2 style={{ fontSize: 16, margin: "0 0 4px" }}>{"\ud83c\udfe2 \u90e8\u95e8\u7ba1\u7406"}</h2>
      <div style={{ fontSize: 11, color: T.tx2, marginBottom: 12 }}>
        {"\u90e8\u95e8\u662f\u6570\u636e\u6743\u9650\u7684\u6838\u5fc3 - SKU/\u4ed3\u5e93/\u8d27\u4ef6 \u90fd\u6309\u90e8\u95e8\u9694\u79bb\u3002\u90e8\u95e8\u8d1f\u8d23\u4eba(G+\u6837)\u80fd\u770b/\u6539\u672c\u90e8\u95e8\u5168\u90e8\u6570\u636e + \u770b\u5230\u6210\u672c\u5b57\u6bb5\u3002"}
      </div>
      
      {err && <div style={{ background: "#fee", padding: 10, borderRadius: 6, color: "#c00", marginBottom: 10, fontSize: 11 }}>{"\u26a0 " + err}</div>}
      
      {!isAdmin && (
        <div style={{ background: "#fff7e0", padding: 10, borderRadius: 6, color: "#92400e", marginBottom: 10, fontSize: 11 }}>
          {"\u2139 \u60a8\u5f53\u524d\u89d2\u8272\u4e3a "}<b>{me.role}</b>{" - \u53ea\u80fd\u67e5\u770b\u90e8\u95e8, \u4e0d\u80fd\u4fee\u6539 (\u4ec5 admin \u53ef\u6539)"}
        </div>
      )}
      
      <div style={{ marginBottom: 12 }}>
        {isAdmin && (
          <button
            onClick={function() { setEditing({ code: "", name: "", description: "" }); }}
            style={{ padding: "6px 14px", borderRadius: 5, border: "none", background: "#2563eb", color: "#fff", fontSize: 12, fontWeight: 700, cursor: "pointer" }}
          >{"+ \u65b0\u5efa\u90e8\u95e8"}</button>
        )}
      </div>
      
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
        <thead>
          <tr style={{ background: "#f1f5f9", textAlign: "left" }}>
            <th style={{ padding: 8 }}>{"\u4ee3\u53f7"}</th>
            <th style={{ padding: 8 }}>{"\u540d\u79f0"}</th>
            <th style={{ padding: 8 }}>{"\u63cf\u8ff0"}</th>
            <th style={{ padding: 8 }}>{"\u8d1f\u8d23\u4eba"}</th>
            <th style={{ padding: 8 }}>{"SKU"}</th>
            <th style={{ padding: 8 }}>{"\u4ed3\u5e93"}</th>
            <th style={{ padding: 8 }}>{"\u7528\u6237"}</th>
            <th style={{ padding: 8 }}>{"\u72b6\u6001"}</th>
            <th style={{ padding: 8 }}>{"\u64cd\u4f5c"}</th>
          </tr>
        </thead>
        <tbody>
          {list.map(function(d) { return (
            <tr key={d.id} style={{ borderBottom: "1px solid " + T.bd }}>
              <td style={{ padding: 8, fontWeight: 700 }}>{d.code}</td>
              <td style={{ padding: 8 }}>{d.name}</td>
              <td style={{ padding: 8, color: T.tx2 }}>{d.description || "\u2014"}</td>
              <td style={{ padding: 8 }}>
                {(d.leaders || []).length > 0 
                  ? d.leaders.map(function(l) { return l.name; }).join(", ")
                  : <span style={{ color: T.tx3 }}>{"\u672a\u6307\u5b9a"}</span>}
              </td>
              <td style={{ padding: 8 }}>{d.skuCount}</td>
              <td style={{ padding: 8 }}>{d.whCount}</td>
              <td style={{ padding: 8 }}>{d.userCount}</td>
              <td style={{ padding: 8 }}>
                <span style={{ padding: "1px 6px", borderRadius: 3, background: d.isActive ? "#dcfce7" : "#fee", color: d.isActive ? "#166534" : "#c00", fontSize: 10 }}>
                  {d.isActive ? "\u542f\u7528" : "\u505c\u7528"}
                </span>
              </td>
              <td style={{ padding: 8 }}>
                {isAdmin && <>
                  <button onClick={function() { setEditing(d); }} style={{ padding: "2px 8px", marginRight: 4, borderRadius: 3, border: "1px solid #cbd5e1", background: "#fff", fontSize: 10, cursor: "pointer" }}>{"\u7f16\u8f91"}</button>
                  <button onClick={function() { setAssignModal(d); }} style={{ padding: "2px 8px", marginRight: 4, borderRadius: 3, border: "1px solid #2563eb", background: "#2563eb", color: "#fff", fontSize: 10, cursor: "pointer" }}>{"\u5206\u914d\u7528\u6237"}</button>
                  <button onClick={function() { delDept(d.id); }} style={{ padding: "2px 8px", borderRadius: 3, border: "1px solid #dc2626", background: "#fff", color: "#dc2626", fontSize: 10, cursor: "pointer" }}>{"\u5220\u9664"}</button>
                </>}
              </td>
            </tr>
          ); })}
          {list.length === 0 && !loading && (
            <tr><td colSpan={9} style={{ padding: 20, textAlign: "center", color: T.tx3 }}>{"\u6682\u65e0\u90e8\u95e8 - \u8bf7\u65b0\u5efa"}</td></tr>
          )}
        </tbody>
      </table>
      
      {editing && <DeptEditModal dept={editing} onSave={saveDept} onClose={function() { setEditing(null); }} />}
      {assignModal && <AssignUsersModal dept={assignModal} allUsers={users} onSave={saveAssign} onClose={function() { setAssignModal(null); }} />}
    </div>
  );
}

function DeptEditModal({ dept, onSave, onClose }) {
  var [form, setForm] = useState(Object.assign({}, dept));
  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center" }}>
      <div onClick={function(e) { e.stopPropagation(); }} style={{ background: "#fff", padding: 20, borderRadius: 8, width: 420, maxWidth: "90vw" }}>
        <h3 style={{ margin: "0 0 16px", fontSize: 14 }}>{dept.id ? "\u7f16\u8f91\u90e8\u95e8" : "\u65b0\u5efa\u90e8\u95e8"}</h3>
        
        {!dept.id && (
          <div style={{ marginBottom: 12 }}>
            <label style={{ fontSize: 11, color: T.tx2 }}>{"\u4ee3\u53f7 (2-20\u4f4d\u5927\u5199\u5b57\u6bcd/\u6570\u5b57)"}</label>
            <input type="text" value={form.code || ""} onChange={function(e) { setForm(Object.assign({}, form, { code: e.target.value.toUpperCase() })); }} maxLength={20} placeholder="\u5982 BRA, BRB, AMZ" style={{ width: "100%", padding: 6, border: "1px solid #cbd5e1", borderRadius: 4, fontSize: 12 }} />
          </div>
        )}
        
        <div style={{ marginBottom: 12 }}>
          <label style={{ fontSize: 11, color: T.tx2 }}>{"\u90e8\u95e8\u540d\u79f0"}</label>
          <input type="text" value={form.name || ""} onChange={function(e) { setForm(Object.assign({}, form, { name: e.target.value })); }} placeholder="\u5982 \u54c1\u724cA \u8fd0\u8425\u7ec4" style={{ width: "100%", padding: 6, border: "1px solid #cbd5e1", borderRadius: 4, fontSize: 12 }} />
        </div>
        
        <div style={{ marginBottom: 12 }}>
          <label style={{ fontSize: 11, color: T.tx2 }}>{"\u63cf\u8ff0 (\u53ef\u9009)"}</label>
          <textarea value={form.description || ""} onChange={function(e) { setForm(Object.assign({}, form, { description: e.target.value })); }} rows={2} style={{ width: "100%", padding: 6, border: "1px solid #cbd5e1", borderRadius: 4, fontSize: 12, resize: "vertical" }} />
        </div>
        
        {dept.id && (
          <div style={{ marginBottom: 12 }}>
            <label style={{ fontSize: 11 }}>
              <input type="checkbox" checked={!!form.isActive} onChange={function(e) { setForm(Object.assign({}, form, { isActive: e.target.checked })); }} /> {"\u542f\u7528"}
            </label>
          </div>
        )}
        
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <button onClick={onClose} style={{ padding: "6px 14px", borderRadius: 4, border: "1px solid #cbd5e1", background: "#fff", fontSize: 12, cursor: "pointer" }}>{"\u53d6\u6d88"}</button>
          <button
            onClick={function() { onSave(form); }}
            disabled={!form.name || (!dept.id && !form.code)}
            style={{ padding: "6px 14px", borderRadius: 4, border: "none", background: "#2563eb", color: "#fff", fontSize: 12, fontWeight: 700, cursor: "pointer", opacity: (!form.name || (!dept.id && !form.code)) ? 0.5 : 1 }}
          >{"\u4fdd\u5b58"}</button>
        </div>
      </div>
    </div>
  );
}

function AssignUsersModal({ dept, allUsers, onSave, onClose }) {
  // 初始化: 拉取该部门当前成员 (后端有 enriched 但缺 user 详情 - 我们要完整列表)
  // 用 dept.leaders 已知的负责人; 成员需调 API
  var [selected, setSelected] = useState(new Set());
  var [leaders, setLeaders] = useState(new Set());
  var [loaded, setLoaded] = useState(false);
  
  useEffect(function() {
    // 找当前部门成员: 在 allUsers 列表里 找 departments 中含此部门的人
    var initSel = new Set();
    var initLead = new Set();
    allUsers.forEach(function(u) {
      var ud = (u.departments || []).find(function(d) { return d.id === dept.id; });
      if (ud) {
        initSel.add(u.id);
        if (ud.isLeader) initLead.add(u.id);
      }
    });
    setSelected(initSel);
    setLeaders(initLead);
    setLoaded(true);
  }, [dept.id, allUsers]);
  
  function toggleSel(uid) {
    var ns = new Set(selected);
    if (ns.has(uid)) {
      ns.delete(uid);
      var nl = new Set(leaders); nl.delete(uid); setLeaders(nl);
    } else {
      ns.add(uid);
    }
    setSelected(ns);
  }
  function toggleLeader(uid) {
    if (!selected.has(uid)) return;
    var nl = new Set(leaders);
    if (nl.has(uid)) nl.delete(uid);
    else nl.add(uid);
    setLeaders(nl);
  }
  
  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center" }}>
      <div onClick={function(e) { e.stopPropagation(); }} style={{ background: "#fff", padding: 20, borderRadius: 8, width: 560, maxWidth: "90vw", maxHeight: "85vh", overflow: "auto" }}>
        <h3 style={{ margin: "0 0 6px", fontSize: 14 }}>{"\u5206\u914d\u7528\u6237\u5230 " + dept.name}</h3>
        <div style={{ fontSize: 11, color: T.tx2, marginBottom: 12, lineHeight: 1.5 }}>
          {"\u26a0 \u6b64\u64cd\u4f5c\u5c06"}<b>{"\u8986\u76d6"}</b>{"\u8be5\u90e8\u95e8\u5f53\u524d\u6210\u5458\u5217\u8868\u3002"}<br />
          {"\u52fe\u9009 [\u8d1f\u8d23\u4eba] = \u8be5\u7528\u6237\u80fd\u7ba1\u7406\u672c\u90e8\u95e8 + \u770b\u5230\u6210\u672c\u5b57\u6bb5 (G+\u6837 - \u90e8\u95e8\u8d1f\u8d23\u4eba\u4eab supervisor \u6743\u9650)\u3002"}
        </div>
        
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11 }}>
          <thead>
            <tr style={{ background: "#f1f5f9" }}>
              <th style={{ padding: 6, textAlign: "center", width: 50 }}>{"\u6210\u5458"}</th>
              <th style={{ padding: 6, textAlign: "center", width: 60 }}>{"\u8d1f\u8d23\u4eba"}</th>
              <th style={{ padding: 6, textAlign: "left" }}>{"\u59d3\u540d"}</th>
              <th style={{ padding: 6, textAlign: "left" }}>{"\u90ae\u7bb1"}</th>
              <th style={{ padding: 6, textAlign: "left" }}>{"\u89d2\u8272"}</th>
              <th style={{ padding: 6, textAlign: "left" }}>{"\u73b0\u6709\u90e8\u95e8"}</th>
            </tr>
          </thead>
          <tbody>
            {allUsers.map(function(u) { return (
              <tr key={u.id} style={{ borderBottom: "1px solid " + T.bd }}>
                <td style={{ padding: 6, textAlign: "center" }}>
                  <input type="checkbox" checked={selected.has(u.id)} onChange={function() { toggleSel(u.id); }} />
                </td>
                <td style={{ padding: 6, textAlign: "center" }}>
                  <input type="checkbox" checked={leaders.has(u.id)} disabled={!selected.has(u.id)} onChange={function() { toggleLeader(u.id); }} />
                </td>
                <td style={{ padding: 6, fontWeight: 600 }}>{u.name}</td>
                <td style={{ padding: 6, color: T.tx2 }}>{u.email}</td>
                <td style={{ padding: 6 }}>
                  <span style={{ padding: "1px 6px", borderRadius: 3, background: u.role === "admin" ? "#fee2e2" : u.role === "supervisor" ? "#fef3c7" : "#dbeafe", fontSize: 10, color: T.tx }}>{u.role}</span>
                </td>
                <td style={{ padding: 6, color: T.tx3, fontSize: 10 }}>
                  {(u.departments || []).map(function(d) { return d.name + (d.isLeader ? "\u2605" : ""); }).join(", ") || "\u2014"}
                </td>
              </tr>
            ); })}
          </tbody>
        </table>
        
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 14 }}>
          <span style={{ fontSize: 11, color: T.tx2 }}>
            {"\u52fe\u9009 " + selected.size + " \u4eba / \u542b " + leaders.size + " \u4e2a\u8d1f\u8d23\u4eba"}
          </span>
          <div style={{ display: "flex", gap: 8 }}>
            <button onClick={onClose} style={{ padding: "6px 14px", borderRadius: 4, border: "1px solid #cbd5e1", background: "#fff", fontSize: 12, cursor: "pointer" }}>{"\u53d6\u6d88"}</button>
            <button
              onClick={function() { onSave(dept.id, Array.from(selected), Array.from(leaders)); }}
              style={{ padding: "6px 14px", borderRadius: 4, border: "none", background: "#2563eb", color: "#fff", fontSize: 12, fontWeight: 700, cursor: "pointer" }}
            >{"\u4fdd\u5b58"}</button>
          </div>
        </div>
      </div>
    </div>
  );
}
