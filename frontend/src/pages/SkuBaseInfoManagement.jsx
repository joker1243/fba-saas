// SKU 基础信息管理 (v0.5.2)
// - 列表展示 + 搜索 + 单条编辑
// - Excel 批量上传 (增量更新)
// - 模板下载
import { useState, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { skuBaseInfoApi } from '../api/client';

// 字段定义 - 决定列表显示哪些列 + 编辑表单字段
// v0.5.8: 默认所有字段都显示, 列表横向滚动. 业务方反馈"模板有什么列表就要看什么"
// hint: 鼠标悬停说明; readonly: 表单里只读(仅 sku 主键)
const FIELDS = [
  { key: 'sku',          label: 'SKU',           type: 'text', show: true, readonly: true },
  { key: 'ownerName',    label: '负责人',         type: 'text', show: true },
  { key: 'fnsku',        label: 'FNSKU',          type: 'text', show: true },
  { key: 'u8cCode',      label: 'U8C编码',        type: 'text', show: true },
  { key: 'orderCode',    label: '下单存货编码',   type: 'text', show: true },
  { key: 'brandCode',    label: '品牌代码',       type: 'text', show: true },
  { key: 'modelName',    label: '品牌(远大型号)', type: 'text', show: true },
  { key: 'productClass', label: '品类',           type: 'text', show: true },
  { key: 'category',     label: '品类细',         type: 'text', show: true },
  { key: 'costPcs',      label: '采购价PCS(¥)',   type: 'num',  show: true },
  { key: 'costSet',      label: '采购价Set(¥)',   type: 'num',  show: true },
  { key: 'packQty',      label: 'PACK',           type: 'int',  show: true, hint: '每套件数' },
  { key: 'boxQty',       label: '装量',           type: 'int',  show: true, hint: '每箱装多少套 - 用于补货5箱过滤' },
  { key: 'innerLen',     label: '内盒长(cm)',     type: 'num',  show: true },
  { key: 'innerWid',     label: '内盒宽(cm)',     type: 'num',  show: true },
  { key: 'innerHei',     label: '内盒高(cm)',     type: 'num',  show: true },
  { key: 'outerLen',     label: '外箱长(cm)',     type: 'num',  show: true },
  { key: 'outerWid',     label: '外箱宽(cm)',     type: 'num',  show: true },
  { key: 'outerHei',     label: '外箱高(cm)',     type: 'num',  show: true },
  { key: 'outerWeight',  label: '外箱重(kg)',     type: 'num',  show: true },
  { key: 'boxVolume',    label: '单箱体积(CBM)',  type: 'num',  show: true },
  { key: 'setVolume',    label: '单套体积(CBM)',  type: 'num',  show: true },
  { key: 'sizeType',     label: '尺寸类型',       type: 'text', show: true },
  { key: 'amzSizeTier',  label: '亚马逊新分段',   type: 'text', show: true },
  { key: 'innerLenIn',   label: '内盒长(in)',     type: 'num',  show: true },
  { key: 'innerWidIn',   label: '内盒宽(in)',     type: 'num',  show: true },
  { key: 'innerHeiIn',   label: '内盒高(in)',     type: 'num',  show: true },
  { key: 'outerLenIn',   label: '外箱长(in)',     type: 'num',  show: true },
  { key: 'outerWidIn',   label: '外箱宽(in)',     type: 'num',  show: true },
  { key: 'outerHeiIn',   label: '外箱高(in)',     type: 'num',  show: true },
  { key: 'outerWeightLb',label: '外箱重(lb)',     type: 'num',  show: true },
  { key: 'notes',        label: '备注',           type: 'text', show: false },
];

const LIST_FIELDS = FIELDS.filter(f => f.show);

export default function SkuBaseInfoManagement() {
  const navigate = useNavigate();
  const me = JSON.parse(localStorage.getItem('user') || '{}');
  const canEdit = ['admin', 'supervisor', 'superadmin'].includes(me.role);
  
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState(null); // { sku, ...all fields }
  const [uploading, setUploading] = useState(false);
  const [uploadResult, setUploadResult] = useState(null);
  // v0.5.7: 批量删除
  const [selectedSkus, setSelectedSkus] = useState(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  
  useEffect(() => { load(); }, []);
  
  async function load() {
    setLoading(true); setError('');
    try {
      const data = await skuBaseInfoApi.list({ limit: 5000 });
      setRows(data.rows || []);
    } catch (e) {
      setError('加载失败: ' + (e.response?.data?.error || e.message));
    } finally {
      setLoading(false);
    }
  }
  
  // 搜索过滤
  const filteredRows = useMemo(() => {
    if (!q) return rows;
    const qLower = q.toLowerCase();
    return rows.filter(r => {
      return (r.sku && r.sku.toLowerCase().includes(qLower))
        || (r.fnsku && r.fnsku.toLowerCase().includes(qLower))
        || (r.modelName && r.modelName.toLowerCase().includes(qLower))
        || (r.ownerName && r.ownerName.toLowerCase().includes(qLower));
    });
  }, [rows, q]);
  
  async function handleUpload(file) {
    if (!file) return;
    setUploading(true); setUploadResult(null); setError('');
    try {
      const reader = new FileReader();
      reader.onload = async (ev) => {
        try {
          const base64 = ev.target.result.split(',')[1];
          const res = await skuBaseInfoApi.upload(base64);
          setUploadResult(res);
          await load();
          setToast(`上传成功: 新增 ${res.created}, 更新 ${res.updated}`);
          setTimeout(() => setToast(''), 4000);
        } catch (e) {
          setError('上传失败: ' + (e.response?.data?.error || e.message));
        } finally {
          setUploading(false);
        }
      };
      reader.readAsDataURL(file);
    } catch (e) {
      setError('文件读取失败');
      setUploading(false);
    }
  }
  
  async function handleDownloadTemplate() {
    try {
      const res = await skuBaseInfoApi.downloadTemplate();
      const binary = atob(res.fileBase64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      const blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = res.filename || 'SKU基础信息模板.xlsx';
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setError('下载模板失败: ' + e.message);
    }
  }
  
  async function handleSave() {
    if (!editing || !editing.sku) return;
    try {
      if (editing._isNew) {
        await skuBaseInfoApi.create(editing);
        setToast('新增成功');
      } else {
        const { sku, _isNew, ...rest } = editing;
        await skuBaseInfoApi.update(sku, rest);
        setToast('更新成功');
      }
      setEditing(null);
      await load();
      setTimeout(() => setToast(''), 2500);
    } catch (e) {
      setError('保存失败: ' + (e.response?.data?.error || e.message));
    }
  }
  
  async function handleDelete(sku) {
    if (!window.confirm(`确定删除 ${sku} 的基础信息?`)) return;
    try {
      await skuBaseInfoApi.remove(sku);
      setToast('已删除');
      await load();
      setTimeout(() => setToast(''), 2500);
    } catch (e) {
      setError('删除失败: ' + (e.response?.data?.error || e.message));
    }
  }

  // v0.5.7: 切换单行选中
  function toggleSelect(sku) {
    const next = new Set(selectedSkus);
    if (next.has(sku)) next.delete(sku);
    else next.add(sku);
    setSelectedSkus(next);
  }

  // v0.5.7: 全选/全不选当前筛选结果
  function toggleSelectAll() {
    if (selectedSkus.size === filteredRows.length && filteredRows.length > 0) {
      setSelectedSkus(new Set());
    } else {
      setSelectedSkus(new Set(filteredRows.map(r => r.sku)));
    }
  }

  // v0.5.7: 批量删除选中
  async function handleBatchDelete() {
    const skus = Array.from(selectedSkus);
    if (skus.length === 0) return;
    if (!window.confirm(`确定批量删除 ${skus.length} 条 SKU 基础信息?\n此操作不可恢复!`)) return;
    setBulkBusy(true); setError('');
    try {
      const res = await skuBaseInfoApi.batchDelete(skus);
      setToast(`已删除 ${res.deleted} 条`);
      setSelectedSkus(new Set());
      await load();
      setTimeout(() => setToast(''), 3000);
    } catch (e) {
      setError('批量删除失败: ' + (e.response?.data?.error || e.message));
    } finally {
      setBulkBusy(false);
    }
  }

  // v0.5.7: 清空全部
  async function handleClearAll() {
    const totalCount = rows.length;
    if (totalCount === 0) return;
    const input = window.prompt(
      `⚠ 危险操作 - 清空全部 ${totalCount} 条 SKU 基础信息\n\n` +
      `此操作不可恢复!\n` +
      `如果当前已启用"SKU 白名单过滤", 清空后系统会自动跳过过滤 (避免清空数据)。\n\n` +
      `要继续, 请输入: 清空`
    );
    if (input !== '清空') {
      if (input !== null) alert('输入不正确, 已取消');
      return;
    }
    setBulkBusy(true); setError('');
    try {
      const res = await skuBaseInfoApi.clearAll();
      setToast(`已清空 ${res.deleted} 条`);
      setSelectedSkus(new Set());
      await load();
      setTimeout(() => setToast(''), 3000);
    } catch (e) {
      setError('清空失败: ' + (e.response?.data?.error || e.message));
    } finally {
      setBulkBusy(false);
    }
  }
  
  return (
    <div style={{ padding: 16, fontFamily: 'system-ui, -apple-system, sans-serif', fontSize: 12, margin: 0 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 16, fontWeight: 700 }}>📦 SKU 基础信息表</h2>
          <p style={{ margin: '4px 0 0 0', fontSize: 11, color: '#64748b' }}>
            装量/采购价/箱重/箱体积/尺寸 — 用于补货 5 箱过滤、运费计算、资金占用统计
          </p>
        </div>
        <button onClick={() => navigate('/workspace')} style={btn('#7c3aed')}>← 返回工作台</button>
      </div>
      
      {error && <div style={alert('#dc2626', '#fef2f2')}>{error}</div>}
      {toast && <div style={alert('#059669', '#ecfdf5')}>{toast}</div>}
      
      {/* 工具栏 */}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12, padding: 10, background: '#fff', border: '1px solid #e5e7eb', borderRadius: 6 }}>
        <input type="text" placeholder="搜索 SKU / FNSKU / 品牌 / 负责人" value={q} onChange={(e) => setQ(e.target.value)}
          style={{ padding: '4px 8px', border: '1px solid #d1d5db', borderRadius: 4, fontSize: 12, minWidth: 260 }} />
        <span style={{ fontSize: 11, color: '#64748b' }}>共 {filteredRows.length} / {rows.length} 条</span>
        <span style={{ flex: 1 }} />
        {canEdit && (
          <>
            {/* v0.5.7: 批量删除 - 仅 admin */}
            {me.role === 'admin' && selectedSkus.size > 0 && (
              <button onClick={handleBatchDelete} disabled={bulkBusy}
                style={btn(bulkBusy ? '#9ca3af' : '#dc2626')}>
                {bulkBusy ? '处理中...' : `🗑 删除选中 (${selectedSkus.size})`}
              </button>
            )}
            {me.role === 'admin' && rows.length > 0 && (
              <button onClick={handleClearAll} disabled={bulkBusy} title="清空全部 SKU 基础信息"
                style={{ ...btn(bulkBusy ? '#9ca3af' : '#7f1d1d'), border: '1px solid #7f1d1d' }}>
                {bulkBusy ? '处理中...' : '⚠ 清空全部'}
              </button>
            )}
            <button onClick={handleDownloadTemplate} style={btn('#0891b2')}>📥 下载模板</button>
            <label style={btnLabel('#059669')}>
              {uploading ? '上传中...' : '📤 Excel上传'}
              <input type="file" accept=".xlsx,.xls" style={{ display: 'none' }} disabled={uploading}
                onChange={(e) => { handleUpload(e.target.files[0]); e.target.value = ''; }} />
            </label>
            <button onClick={() => setEditing({ _isNew: true, sku: '' })} style={btn('#7c3aed')}>+ 新增</button>
          </>
        )}
      </div>
      
      {uploadResult && (
        <div style={alert('#0891b2', '#ecfeff')}>
          上传完成 — 新增 <b>{uploadResult.created}</b>, 更新 <b>{uploadResult.updated}</b>, 总共 {uploadResult.total} 行
          {uploadResult.errors && uploadResult.errors.length > 0 && (
            <details style={{ marginTop: 4 }}>
              <summary style={{ cursor: 'pointer' }}>错误 {uploadResult.errors.length} 条</summary>
              <ul style={{ margin: 4, paddingLeft: 20 }}>
                {uploadResult.errors.slice(0, 20).map((er, i) => <li key={i}>{er}</li>)}
              </ul>
            </details>
          )}
        </div>
      )}
      
      {/* 列表 */}
      {loading ? (
        <div style={{ padding: 20, textAlign: 'center', color: '#64748b' }}>加载中...</div>
      ) : (
        <div style={{ background: '#fff', border: '1px solid #e5e7eb', borderRadius: 6, overflow: 'auto', maxHeight: 'calc(100vh - 220px)' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11 }}>
            <thead style={{ position: 'sticky', top: 0, background: '#f8fafc', zIndex: 1 }}>
              <tr>
                {canEdit && me.role === 'admin' && (
                  <th style={{ padding: '6px 8px', borderBottom: '1px solid #e5e7eb', width: 28 }}>
                    <input type="checkbox"
                      checked={filteredRows.length > 0 && selectedSkus.size === filteredRows.length}
                      onChange={toggleSelectAll}
                      title="全选当前筛选结果"
                    />
                  </th>
                )}
                {LIST_FIELDS.map(f => (
                  <th key={f.key} title={f.hint || ''}
                    style={{ padding: '6px 8px', textAlign: 'left', borderBottom: '1px solid #e5e7eb', fontWeight: 700, fontSize: 10, whiteSpace: 'nowrap' }}>
                    {f.label}
                  </th>
                ))}
                {canEdit && <th style={{ padding: '6px 8px', borderBottom: '1px solid #e5e7eb' }}>操作</th>}
              </tr>
            </thead>
            <tbody>
              {filteredRows.length === 0 ? (
                <tr><td colSpan={LIST_FIELDS.length + 1 + (canEdit && me.role === 'admin' ? 1 : 0)} style={{ padding: 20, textAlign: 'center', color: '#9ca3af' }}>
                  {q ? '无匹配数据 — 试试别的关键字' : '还没有 SKU 基础信息 — 点上方"Excel 上传"或"新增"开始'}
                </td></tr>
              ) : filteredRows.map((r) => (
                <tr key={r.id} style={{ borderBottom: '1px solid #f3f4f6', background: selectedSkus.has(r.sku) ? '#fef3c7' : 'transparent' }}>
                  {canEdit && me.role === 'admin' && (
                    <td style={{ padding: '4px 8px', textAlign: 'center' }}>
                      <input type="checkbox" checked={selectedSkus.has(r.sku)} onChange={() => toggleSelect(r.sku)} />
                    </td>
                  )}
                  {LIST_FIELDS.map(f => (
                    <td key={f.key} style={{ padding: '4px 8px', whiteSpace: 'nowrap', maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {f.key === 'sku' ? <b style={{ color: '#7c3aed' }}>{r[f.key]}</b> : (r[f.key] ?? '—')}
                    </td>
                  ))}
                  {canEdit && (
                    <td style={{ padding: '4px 8px', whiteSpace: 'nowrap' }}>
                      <button onClick={() => setEditing({ ...r })} style={miniBtn('#2563eb')}>编辑</button>
                      {me.role === 'admin' && <button onClick={() => handleDelete(r.sku)} style={miniBtn('#dc2626')}>删除</button>}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      
      {/* 编辑弹窗 */}
      {editing && (
        <div onClick={(e) => { if (e.target === e.currentTarget) setEditing(null); }}
          style={{ position: 'fixed', inset: 0, background: '#0008', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 100 }}>
          <div style={{ background: '#fff', borderRadius: 8, padding: 16, width: '92%', maxWidth: 900, maxHeight: '88vh', overflow: 'auto' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <h3 style={{ margin: 0, fontSize: 14 }}>{editing._isNew ? '新增 SKU 基础信息' : `编辑 ${editing.sku}`}</h3>
              <button onClick={() => setEditing(null)} style={{ background: 'transparent', border: 0, fontSize: 20, cursor: 'pointer' }}>×</button>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
              {FIELDS.map(f => (
                <div key={f.key}>
                  <label style={{ display: 'block', fontSize: 10, color: '#64748b', marginBottom: 2 }}>
                    {f.label}{f.key === 'sku' && <span style={{ color: '#dc2626' }}> *</span>}
                  </label>
                  <input
                    type={f.type === 'text' ? 'text' : 'number'}
                    step={f.type === 'num' ? 'any' : '1'}
                    value={editing[f.key] ?? ''}
                    disabled={f.readonly && !editing._isNew}
                    onChange={(e) => setEditing({ ...editing, [f.key]: f.type === 'text' ? e.target.value : (e.target.value === '' ? null : Number(e.target.value)) })}
                    style={{ width: '100%', padding: '4px 6px', border: '1px solid #d1d5db', borderRadius: 4, fontSize: 11, boxSizing: 'border-box',
                      background: (f.readonly && !editing._isNew) ? '#f3f4f6' : '#fff' }}
                  />
                  {f.hint && <div style={{ fontSize: 9, color: '#9ca3af', marginTop: 1 }}>{f.hint}</div>}
                </div>
              ))}
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>
              <button onClick={() => setEditing(null)} style={btn('#64748b')}>取消</button>
              <button onClick={handleSave} style={btn('#059669')}>保存</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const btn = (color) => ({
  padding: '4px 10px', borderRadius: 4, border: `1px solid ${color}`,
  background: color, color: '#fff', fontSize: 11, fontWeight: 600, cursor: 'pointer',
});
const btnLabel = (color) => ({
  padding: '4px 10px', borderRadius: 4, border: `1px solid ${color}`,
  background: color, color: '#fff', fontSize: 11, fontWeight: 600, cursor: 'pointer', display: 'inline-block',
});
const miniBtn = (color) => ({
  padding: '2px 6px', borderRadius: 3, border: `1px solid ${color}`,
  background: '#fff', color, fontSize: 10, fontWeight: 600, cursor: 'pointer', marginRight: 4,
});
const alert = (color, bg) => ({
  padding: '6px 10px', background: bg, color, borderRadius: 4, fontSize: 11, marginBottom: 8,
});
