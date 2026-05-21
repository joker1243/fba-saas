// 仓库分类管理页 - 仅 admin
// 上传G+导出的"仓库资料"Excel + 列出当前分类 + 修改某仓库的type
import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { warehousesApi } from '../api/client';

const TYPE_LABELS = {
  fba:               { label: 'FBA仓',        color: '#059669', bg: '#05966920' },
  overseas:          { label: '海外仓',       color: '#d97706', bg: '#d9770620' },
  supplier:          { label: '工厂',         color: '#dc2626', bg: '#dc262620' },
  transit_dom2fba:   { label: '国内直发FBA中转',  color: '#0891b2', bg: '#0891b220' },  // ⭐ v0.4.6 新增 - 算可用
  transit:           { label: '中转仓(清关)',  color: '#94a3b8', bg: '#94a3b820' },     // 报关清关用 - 不算可用
  rma:               { label: 'RMA/虚拟',      color: '#94a3b8', bg: '#94a3b820' },
  thirdparty:        { label: '三方/其他',     color: '#7c3aed', bg: '#7c3aed20' },
};

const TYPES = ['fba', 'overseas', 'supplier', 'transit_dom2fba', 'transit', 'rma', 'thirdparty'];

export default function WarehousesManagement() {
  const navigate = useNavigate();
  const me = JSON.parse(localStorage.getItem('user') || '{}');
  const [warehouses, setWarehouses] = useState([]);
  const [stats, setStats] = useState({ fba: 0, overseas: 0, supplier: 0, thirdparty: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [updatingId, setUpdatingId] = useState(null);
  const [filterType, setFilterType] = useState('');
  const [uploading, setUploading] = useState(false);
  const [uploadResult, setUploadResult] = useState(null);

  useEffect(() => {
    if (me.role !== 'admin' && me.role !== 'superadmin') {
      // 普通用户也能查看(只读), 但显示提示
      // 这里不强制跳转, 后端接口允许任何认证用户GET
    }
    loadWarehouses();
  }, []);

  async function loadWarehouses() {
    setLoading(true); setError('');
    try {
      const { data } = await warehousesApi.list();
      setWarehouses(data.warehouses || []);
      setStats(data.stats || { fba: 0, overseas: 0, supplier: 0, thirdparty: 0 });
    } catch (e) {
      setError('加载失败: ' + (e.response?.data?.error || e.message));
    } finally {
      setLoading(false);
    }
  }

  function showToast(msg, type = 'success') {
    setToast({ msg, type });
    setTimeout(() => setToast(''), 3000);
  }

  async function handleUpload(file) {
    setUploading(true); setUploadResult(null); setError('');
    try {
      const b64 = await new Promise((res, rej) => {
        const r = new FileReader();
        r.onload = () => res(r.result.split(',')[1]);
        r.onerror = () => rej(new Error('读文件失败'));
        r.readAsDataURL(file);
      });
      const { data } = await warehousesApi.upload(b64);
      setUploadResult(data);
      showToast(`✓ 处理 ${data.processed} 个仓库`, 'success');
      await loadWarehouses();
    } catch (e) {
      showToast('上传失败: ' + (e.response?.data?.error || e.message), 'error');
    } finally {
      setUploading(false);
    }
  }

  async function handleTypeChange(wh, newType) {
    setUpdatingId(wh.id);
    try {
      await warehousesApi.updateType(wh.id, newType);
      setWarehouses((ws) => ws.map((w) => w.id === wh.id ? { ...w, type: newType } : w));
      showToast('✓ 已更新', 'success');
      await loadWarehouses(); // 重新加载stats
    } catch (e) {
      showToast('修改失败: ' + (e.response?.data?.error || e.message), 'error');
    } finally {
      setUpdatingId(null);
    }
  }

  async function handleClear() {
    if (!confirm('⚠ 清空所有仓库分类?\n\n清空后, 同步G+时会用兜底字符串规则分类(可能不准). 不可恢复.')) return;
    setLoading(true);
    try {
      const { data } = await warehousesApi.clearAll();
      showToast(`已清空 ${data.deleted} 个仓库`, 'success');
      await loadWarehouses();
    } catch (e) {
      showToast('清空失败: ' + (e.response?.data?.error || e.message), 'error');
    }
  }

  const filtered = filterType ? warehouses.filter((w) => w.type === filterType) : warehouses;
  const isAdmin = me.role === 'admin' || me.role === 'superadmin';

  return (
    <div style={{ maxWidth: 1100, margin: '20px auto', padding: 20 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 16 }}>
        <button onClick={() => navigate('/workspace')} style={{ padding: '4px 10px', borderRadius: 4, border: '1px solid #cbd5e1', background: '#fff', fontSize: 12, cursor: 'pointer' }}>← 返回工作台</button>
        <h2 style={{ fontSize: 18, margin: 0, color: '#1e293b' }}>🏬 仓库分类管理</h2>
      </div>

      {toast && (
        <div style={{ padding: '8px 14px', borderRadius: 4, fontSize: 12, marginBottom: 12, fontWeight: 600,
          background: toast.type === 'error' ? '#fef2f2' : '#f0fdf4',
          color: toast.type === 'error' ? '#dc2626' : '#059669',
          border: `1px solid ${toast.type === 'error' ? '#fecaca' : '#bbf7d0'}` }}>
          {toast.msg}
        </div>
      )}

      {/* 上传区 (admin only) */}
      {isAdmin && (
        <div style={{ background: '#fff', borderRadius: 8, border: '1px solid #e2e8f0', padding: 16, marginBottom: 16 }}>
          <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 8, color: '#1e293b' }}>📤 上传G+"仓库资料"Excel</div>
          <div style={{ fontSize: 11, color: '#64748b', marginBottom: 12 }}>
            从G+导出"仓库资料"Excel(包含 海外仓/供应商仓/Amazon.FBA/三方仓 等sheet),
            上传后系统按sheet名自动分类,同步G+库存时按此分类决定每段库存归属。
          </div>
          <input 
            type="file" 
            accept=".xlsx,.xls" 
            disabled={uploading}
            onChange={(e) => { 
              const f = e.target.files?.[0]; 
              if (f) handleUpload(f); 
              e.target.value = '';
            }}
            style={{ fontSize: 12 }}
          />
          {uploading && <div style={{ marginTop: 8, padding: 8, background: '#eff6ff', color: '#2563eb', borderRadius: 4, fontSize: 12 }}>上传处理中...</div>}
          {uploadResult && (
            <div style={{ marginTop: 8, padding: 10, background: '#f0fdf4', borderRadius: 4, fontSize: 12 }}>
              <div style={{ fontWeight: 600, color: '#059669', marginBottom: 4 }}>✓ 处理完成 {uploadResult.processed} 个仓库</div>
              <div style={{ color: '#166534' }}>
                FBA: {uploadResult.byType.fba} · 
                海外仓: {uploadResult.byType.overseas} · 
                工厂: {uploadResult.byType.supplier} · 
                中转: {uploadResult.byType.transit || 0} · 
                RMA/虚拟: {uploadResult.byType.rma || 0} · 
                三方: {uploadResult.byType.thirdparty}
              </div>
              {uploadResult.skippedSheets?.length > 0 && (
                <div style={{ color: '#64748b', marginTop: 4, fontSize: 11 }}>跳过未识别sheet: {uploadResult.skippedSheets.join(', ')}</div>
              )}
            </div>
          )}
          {warehouses.length > 0 && (
            <button onClick={handleClear} style={{ marginTop: 10, padding: '4px 12px', borderRadius: 4, border: '1px solid #dc2626', background: '#fff', color: '#dc2626', fontSize: 11, fontWeight: 600, cursor: 'pointer' }}>
              🗑 清空所有分类
            </button>
          )}
        </div>
      )}

      {/* 概览统计 */}
      <div style={{ background: '#fff', borderRadius: 8, border: '1px solid #e2e8f0', padding: 16, marginBottom: 16 }}>
        <div style={{ fontSize: 12, color: '#64748b', marginBottom: 6 }}>当前分类(仅启用):</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, fontSize: 13 }}>
          <button onClick={() => setFilterType('')} style={{ padding: '4px 10px', borderRadius: 4, border: filterType === '' ? '2px solid #1e293b' : '1px solid #cbd5e1', background: '#fff', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
            全部 ({warehouses.length})
          </button>
          {TYPES.map((t) => {
            const conf = TYPE_LABELS[t];
            return (
              <button key={t} onClick={() => setFilterType(filterType === t ? '' : t)} 
                style={{ padding: '4px 10px', borderRadius: 4, border: filterType === t ? `2px solid ${conf.color}` : `1px solid ${conf.color}40`, background: filterType === t ? conf.bg : '#fff', color: conf.color, fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
                {conf.label}: {stats[t]}
              </button>
            );
          })}
        </div>
      </div>

      {/* 仓库列表 */}
      <div style={{ background: '#fff', borderRadius: 8, border: '1px solid #e2e8f0', overflow: 'hidden' }}>
        {loading && <div style={{ padding: 20, textAlign: 'center', color: '#64748b' }}>加载中...</div>}
        {error && <div style={{ padding: 12, background: '#fef2f2', color: '#dc2626', fontSize: 12 }}>{error}</div>}
        {!loading && !error && warehouses.length === 0 && (
          <div style={{ padding: 30, textAlign: 'center', color: '#64748b' }}>
            <div style={{ fontSize: 14, marginBottom: 8 }}>暂无仓库分类</div>
            <div style={{ fontSize: 12 }}>{isAdmin ? '上传G+导出的"仓库资料"Excel开始' : '请管理员上传仓库资料Excel'}</div>
          </div>
        )}
        {!loading && !error && filtered.length > 0 && (
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0' }}>
                <th style={{ padding: '10px 12px', textAlign: 'left', fontWeight: 600, color: '#475569' }}>仓库名称</th>
                <th style={{ padding: '10px 12px', textAlign: 'center', fontWeight: 600, color: '#475569', width: 130 }}>类型</th>
                <th style={{ padding: '10px 12px', textAlign: 'left', fontWeight: 600, color: '#475569' }}>原始分类</th>
                <th style={{ padding: '10px 12px', textAlign: 'left', fontWeight: 600, color: '#475569' }}>国家</th>
                <th style={{ padding: '10px 12px', textAlign: 'left', fontWeight: 600, color: '#475569' }}>店铺</th>
                <th style={{ padding: '10px 12px', textAlign: 'center', fontWeight: 600, color: '#475569' }}>状态</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((w) => {
                const conf = TYPE_LABELS[w.type] || { label: w.type, color: '#64748b', bg: '#64748b20' };
                const isUpdating = updatingId === w.id;
                return (
                  <tr key={w.id} style={{ borderBottom: '1px solid #f1f5f9', background: !w.isActive ? '#f8fafc' : (isUpdating ? '#f1f5f9' : '#fff') }}>
                    <td style={{ padding: '10px 12px', color: '#1e293b', fontFamily: 'monospace' }}>{w.name}</td>
                    <td style={{ padding: '10px 12px', textAlign: 'center' }}>
                      {isAdmin ? (
                        <select 
                          value={w.type} 
                          onChange={(e) => handleTypeChange(w, e.target.value)} 
                          disabled={isUpdating}
                          style={{ padding: '2px 6px', borderRadius: 3, border: `1px solid ${conf.color}50`, background: conf.bg, color: conf.color, fontSize: 11, fontWeight: 600, cursor: isUpdating ? 'wait' : 'pointer', outline: 'none' }}>
                          {TYPES.map((t) => <option key={t} value={t}>{TYPE_LABELS[t].label}</option>)}
                        </select>
                      ) : (
                        <span style={{ padding: '2px 8px', borderRadius: 3, fontSize: 11, fontWeight: 600, color: conf.color, background: conf.bg }}>{conf.label}</span>
                      )}
                    </td>
                    <td style={{ padding: '10px 12px', color: '#64748b', fontSize: 11 }}>{w.subtype || '—'}</td>
                    <td style={{ padding: '10px 12px', color: '#64748b', fontSize: 11 }}>{w.country || '—'}</td>
                    <td style={{ padding: '10px 12px', color: '#64748b', fontSize: 11 }}>{w.shopName || '—'}</td>
                    <td style={{ padding: '10px 12px', textAlign: 'center' }}>
                      {w.isActive ? <span style={{ color: '#059669', fontSize: 11 }}>启用</span> : <span style={{ color: '#94a3b8', fontSize: 11 }}>停用</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      <div style={{ marginTop: 14, padding: 10, background: '#f8fafc', borderRadius: 4, fontSize: 11, color: '#64748b' }}>
        💡 提示: 6 种仓库分类映射到工作台:<br/>
        · <b style={{ color: '#059669' }}>FBA仓</b> → "FBA在库/在途" 列<br/>
        · <b style={{ color: '#d97706' }}>海外仓</b> → "海外仓(多仓)" 列<br/>
        · <b style={{ color: '#dc2626' }}>工厂</b> → "工厂" 列 (含供应商仓 + 国内品牌-/优品-自营仓)<br/>
        · <b style={{ color: '#94a3b8' }}>中转仓</b> → 不显示库存 (报关中转, 仅记录)<br/>
        · <b style={{ color: '#94a3b8' }}>RMA/虚拟</b> → 不显示库存 (售后/虚拟仓, 不可售)<br/>
        · <b style={{ color: '#7c3aed' }}>三方/其他</b> → 当前归到 "海外仓(多仓)" 列<br/>
        <br/>
        <b>自动细分规则</b>(海外仓 sheet 内): 名字含"中转仓"→中转, "RMA仓"→RMA, "星仓/虚拟仓"→虚拟, "品-/优品-"开头→工厂
      </div>
    </div>
  );
}
