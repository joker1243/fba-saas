// v0.8.0 Part D: 发货指令归档主页面
// 列表 + 详情 + 简易向导 (上传→自动解析→编辑→确认)
import { useEffect, useState } from 'react';
import { shipmentInstructionApi } from '../api/client';

export default function ShipmentInstructions() {
  const [view, setView] = useState('list');  // list / wizard / detail
  const [rows, setRows] = useState([]);
  const [currentId, setCurrentId] = useState(null);
  const [filter, setFilter] = useState({ status: '', warehouseName: '' });
  const [loading, setLoading] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const params = {};
      if (filter.status) params.status = filter.status;
      if (filter.warehouseName) params.warehouseName = filter.warehouseName;
      const r = await shipmentInstructionApi.list(params);
      setRows(r.data || []);
    } catch (e) {
      alert('加载失败: ' + (e.response?.data?.error || e.message));
    }
    setLoading(false);
  };

  useEffect(() => { if (view === 'list') load(); }, [view]);

  if (view === 'wizard') {
    return <Wizard onDone={(id) => { setCurrentId(id); setView('detail'); }} 
                   onCancel={() => setView('list')} />;
  }
  if (view === 'detail' && currentId) {
    return <Detail id={currentId} onBack={() => { setCurrentId(null); setView('list'); }} />;
  }

  return (
    <div style={{ padding: 16, maxWidth: 1400, margin: '0 auto' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <h2 style={{ margin: 0 }}>📋 发货指令</h2>
        <button onClick={() => setView('wizard')}
                style={{ padding: '8px 16px', background: '#16a34a', color: '#fff', border: 0, borderRadius: 6, fontWeight: 600, cursor: 'pointer' }}>
          ➕ 新建发货
        </button>
      </div>
      <p style={{ color: '#64748b', fontSize: 13, marginTop: 4 }}>
        上传亚马逊货件 CSV+PDF → 系统自动解析 → 编辑数据 → 确认冻结归档。
        冻结后不可修改,但可下载完整 zip(含拆分 PDF + 发货指令 xlsx)。
      </p>

      {/* 过滤 */}
      <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
        <select value={filter.status} onChange={e => setFilter({...filter, status: e.target.value})}
                style={{ padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: 4 }}>
          <option value="">所有状态</option>
          <option value="draft">草稿</option>
          <option value="confirmed">已冻结</option>
        </select>
        <input type="text" placeholder="海外仓名" value={filter.warehouseName}
               onChange={e => setFilter({...filter, warehouseName: e.target.value})}
               style={{ padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: 4 }} />
        <button onClick={load} style={{ padding: '6px 14px', background: '#3b82f6', color: '#fff', border: 0, borderRadius: 4, cursor: 'pointer' }}>
          🔍 查询
        </button>
      </div>

      <table style={{ width: '100%', marginTop: 16, borderCollapse: 'collapse', fontSize: 13, background: '#fff' }}>
        <thead>
          <tr style={{ background: '#f1f5f9' }}>
            <th style={th}>ID</th>
            <th style={th}>状态</th>
            <th style={th}>海外仓</th>
            <th style={th}>物流</th>
            <th style={th}>发货日期</th>
            <th style={th}>货件号</th>
            <th style={th}>总箱数</th>
            <th style={th}>总件数</th>
            <th style={th}>创建时间</th>
            <th style={th}>操作</th>
          </tr>
        </thead>
        <tbody>
          {loading && <tr><td colSpan={10} style={{ textAlign: 'center', padding: 20 }}>加载中...</td></tr>}
          {!loading && rows.length === 0 && (
            <tr><td colSpan={10} style={{ textAlign: 'center', padding: 30, color: '#94a3b8' }}>
              暂无记录 — 点 ➕ 新建发货 开始
            </td></tr>
          )}
          {rows.map(r => (
            <tr key={r.id} style={{ borderBottom: '1px solid #e2e8f0' }}>
              <td style={td}>#{r.id}</td>
              <td style={td}>
                {r.status === 'draft' 
                  ? <span style={{ background: '#fef3c7', color: '#92400e', padding: '2px 6px', borderRadius: 3, fontSize: 11 }}>📝 草稿</span>
                  : <span style={{ background: '#dcfce7', color: '#14532d', padding: '2px 6px', borderRadius: 3, fontSize: 11 }}>🔒 已冻结</span>}
              </td>
              <td style={td}>{(r.warehouses || []).join(', ')}</td>
              <td style={td}><span style={{ background: '#e0e7ff', color: '#3730a3', padding: '2px 6px', borderRadius: 3, fontSize: 11 }}>{r.shipMode}</span></td>
              <td style={td}>{r.shipDate ? new Date(r.shipDate).toISOString().substring(0, 10) : '—'}</td>
              <td style={td}>
                <span style={{ fontSize: 11 }}>{(r.shipmentIds || []).slice(0, 2).join(', ')}{(r.shipmentIds || []).length > 2 ? ` +${r.shipmentIds.length - 2}` : ''}</span>
              </td>
              <td style={tdNum}>{r.totalBoxes}</td>
              <td style={tdNum}>{r.totalItems}</td>
              <td style={td}>{new Date(r.createdAt).toLocaleString()}</td>
              <td style={td}>
                <button onClick={() => { setCurrentId(r.id); setView('detail'); }}
                        style={{ padding: '3px 8px', background: '#3b82f6', color: '#fff', border: 0, borderRadius: 3, fontSize: 11, cursor: 'pointer', marginRight: 4 }}>
                  查看
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ============================================================================
// 简易向导: 一屏式上传 + 自动解析 → 跳到详情页编辑
// ============================================================================
function Wizard({ onDone, onCancel }) {
  const [form, setForm] = useState({
    warehouseName: '',
    shipMode: 'LTL',
    shipDate: new Date().toISOString().substring(0, 10),
    waybillPrefix: '',
    notes: '',
  });
  const [files, setFiles] = useState([]);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState(null);

  const handleFiles = (fileList) => {
    const arr = Array.from(fileList);
    const csvCount = arr.filter(f => /\.csv$/i.test(f.name)).length;
    const pdfCount = arr.filter(f => /\.pdf$/i.test(f.name)).length;
    setFiles(arr);
    if (csvCount !== pdfCount) {
      setError(`⚠ CSV (${csvCount}) 跟 PDF (${pdfCount}) 数量不一致, 应该一一对应`);
    } else {
      setError(null);
    }
  };

  const submit = async () => {
    if (!form.warehouseName) { setError('请填海外仓名'); return; }
    if (files.length === 0) { setError('请选择文件'); return; }
    
    setUploading(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append('warehouseName', form.warehouseName);
      fd.append('shipMode', form.shipMode);
      fd.append('shipDate', form.shipDate);
      if (form.waybillPrefix) fd.append('waybillPrefix', form.waybillPrefix);
      if (form.notes) fd.append('notes', form.notes);
      files.forEach(f => fd.append('file', f));
      
      const r = await shipmentInstructionApi.create(fd);
      onDone(r.id);
    } catch (e) {
      setError(e.response?.data?.error || e.message);
    }
    setUploading(false);
  };

  return (
    <div style={{ padding: 16, maxWidth: 800, margin: '0 auto' }}>
      <button onClick={onCancel} style={{ padding: '4px 10px', background: '#e2e8f0', border: 0, borderRadius: 4, cursor: 'pointer', fontSize: 12 }}>
        ← 返回列表
      </button>
      <h2 style={{ marginTop: 8 }}>➕ 新建发货指令</h2>
      
      <div style={{ background: '#f1f5f9', padding: 12, borderRadius: 6, marginTop: 12, fontSize: 12, color: '#475569' }}>
        💡 操作步骤:<br />
        1. 从亚马逊后台下载 <strong>CSV(箱单)</strong> + <strong>PDF(箱标)</strong>,每个货件一对<br />
        2. 选择海外仓 + 物流模式 (LTL/UPS) + 发货日期<br />
        3. 上传文件,系统自动解析每个 SKU 的箱号<br />
        4. 草稿创建后,可编辑每行的合同号/批次号/箱数/件数<br />
        5. 预览渲染 xlsx → 确认无误 → 冻结归档(不可改)
      </div>

      <div style={{ marginTop: 16 }}>
        <label style={lbl}>海外仓 <span style={{color:'red'}}>*</span></label>
        <select value={form.warehouseName} onChange={e => setForm({...form, warehouseName: e.target.value})} style={inp}>
          <option value="">选择海外仓</option>
          <option value="未半">未半海外仓</option>
          <option value="九方">九方悦信</option>
          <option value="大榕树">大榕树</option>
        </select>
      </div>

      <div style={{ marginTop: 12 }}>
        <label style={lbl}>物流模式 <span style={{color:'red'}}>*</span></label>
        <div style={{ display: 'flex', gap: 12 }}>
          <label style={{ cursor: 'pointer' }}>
            <input type="radio" checked={form.shipMode === 'LTL'} onChange={() => setForm({...form, shipMode: 'LTL'})} /> LTL (拖车自提, 一箱一页)
          </label>
          <label style={{ cursor: 'pointer' }}>
            <input type="radio" checked={form.shipMode === 'UPS'} onChange={() => setForm({...form, shipMode: 'UPS'})} /> UPS (快递, 一箱两页)
          </label>
        </div>
      </div>

      <div style={{ marginTop: 12 }}>
        <label style={lbl}>发货日期</label>
        <input type="date" value={form.shipDate} onChange={e => setForm({...form, shipDate: e.target.value})} style={inp} />
      </div>

      <div style={{ marginTop: 12 }}>
        <label style={lbl}>运单号前缀 (可选, 系统自动加 -1/-2/-3)</label>
        <input type="text" placeholder="AMUS2026052001" value={form.waybillPrefix} onChange={e => setForm({...form, waybillPrefix: e.target.value})} style={inp} />
      </div>

      <div style={{ marginTop: 12 }}>
        <label style={lbl}>备注</label>
        <textarea value={form.notes} onChange={e => setForm({...form, notes: e.target.value})} rows={2}
                  style={{...inp, fontFamily: 'inherit'}} />
      </div>

      <div style={{ marginTop: 16 }}>
        <label style={lbl}>上传 CSV + PDF (多选) <span style={{color:'red'}}>*</span></label>
        <input type="file" multiple accept=".csv,.pdf" onChange={e => handleFiles(e.target.files)} style={inp} />
        {files.length > 0 && (
          <div style={{ fontSize: 12, color: '#64748b', marginTop: 4 }}>
            已选 {files.length} 个文件 ({files.filter(f => /\.csv$/i.test(f.name)).length} CSV + {files.filter(f => /\.pdf$/i.test(f.name)).length} PDF)
          </div>
        )}
      </div>

      {error && (
        <div style={{ background: '#fef3c7', border: '1px solid #f59e0b', padding: 10, borderRadius: 4, marginTop: 12, color: '#92400e', fontSize: 13 }}>
          {error}
        </div>
      )}

      <div style={{ marginTop: 16, display: 'flex', gap: 8, alignItems: 'center' }}>
        <button onClick={submit} disabled={uploading}
                style={{ padding: '8px 20px', background: uploading ? '#94a3b8' : '#16a34a', color: '#fff', border: 0, borderRadius: 6, fontWeight: 600, cursor: uploading ? 'not-allowed' : 'pointer' }}>
          {uploading ? '⏳ 解析中... 请勿关闭浏览器' : '🚀 创建草稿并解析'}
        </button>
        <button onClick={onCancel} style={{ padding: '8px 20px', background: '#e2e8f0', border: 0, borderRadius: 6, cursor: 'pointer' }}>
          取消
        </button>
        {uploading && (
          <span style={{ fontSize: 12, color: '#64748b' }}>
            ⌛ 后台正在: 1.解析 CSV 2.索引 PDF 箱号 3.解析 PDF 地址 4.关联 SKU 资料 (大约 30 秒, {files.length} 个文件)
          </span>
        )}
      </div>
    </div>
  );
}

// ============================================================================
// 详情页 + 编辑表格 + 操作按钮
// ============================================================================
function Detail({ id, onBack }) {
  const [rec, setRec] = useState(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [editData, setEditData] = useState({});
  const [showBatchFill, setShowBatchFill] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const r = await shipmentInstructionApi.get(id);
      setRec(r.data);
    } catch (e) {
      alert('加载失败: ' + (e.response?.data?.error || e.message));
    }
    setLoading(false);
  };

  useEffect(() => { load(); }, [id]);

  const startEdit = (item) => {
    setEditingId(item.id);
    setEditData({
      contractNo: item.contractNo || '',
      containerNo: item.containerNo || '',
      batchNo: item.batchNo || '',
      boxCount: item.boxCount,
      itemCount: item.itemCount,
      boxQtyPerCarton: item.boxQtyPerCarton || '',
      palletCount: item.palletCount || '',
      toFbaAddress: item.toFbaAddress || '',
    });
  };

  const saveEdit = async (itemId) => {
    try {
      const payload = { ...editData };
      ['boxCount', 'itemCount', 'boxQtyPerCarton', 'palletCount'].forEach(k => {
        if (payload[k] === '' || payload[k] === null) delete payload[k];
        else payload[k] = Number(payload[k]);
      });
      await shipmentInstructionApi.updateItem(id, itemId, payload);
      setEditingId(null);
      await load();
    } catch (e) {
      alert('保存失败: ' + (e.response?.data?.error || e.message));
    }
  };

  const autoFifo = async () => {
    if (!confirm('自动按 FIFO 拆分?\n\n会按出运日 / 入库日 FIFO 把每个 SKU 拆到多个批次/合同号,可能改变行数。\n\n大榕树: 按 banyan_batch_inventory 表的批次拆\n未半/九方: 按工作台 owBatches (G+ 合同号) 拆')) return;
    setBusy(true);
    try {
      const r = await shipmentInstructionApi.autoFifo(id);
      alert(`✓ ${r.message}\n\n之前: ${r.rowsBeforeFifo} 行\n之后: ${r.rowsAfterFifo} 行${r.unmatchedSkus?.length ? '\n\n未找到批次的 SKU: ' + r.unmatchedSkus.join(', ') : ''}`);
      await load();
    } catch (e) {
      alert('FIFO 失败: ' + (e.response?.data?.error || e.message));
    }
    setBusy(false);
  };

  const downloadImportXlsx = async () => {
    setBusy(true);
    try {
      const blob = await shipmentInstructionApi.download(id, 'xlsx-import');
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${rec.warehouses?.[0] || 'output'}_${rec.shipMode}_导入模板_#${id}.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      alert('下载失败: ' + (e.response?.data?.error || e.message));
    }
    setBusy(false);
  };

  const previewRender = async () => {
    setBusy(true);
    try {
      const blob = await shipmentInstructionApi.render(id);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `preview_${id}.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      alert('渲染失败: ' + (e.response?.data?.error || e.message));
    }
    setBusy(false);
  };

  const confirmFreeze = async () => {
    if (!confirm('⚠ 确认冻结归档?\n冻结后:\n- 所有数据不可修改\n- 系统拆分 PDF + 渲染 xlsx 入库\n- 只能查看 / 下载 / 克隆新单')) return;
    setBusy(true);
    try {
      const r = await shipmentInstructionApi.confirm(id);
      alert(`✓ 已冻结归档\n拆分 PDF: ${r.splitPdfCount} 份\nxlsx 大小: ${(r.xlsxSize / 1024).toFixed(1)} KB`);
      await load();
    } catch (e) {
      alert('冻结失败: ' + (e.response?.data?.error || e.message));
    }
    setBusy(false);
  };

  const downloadZip = async () => {
    setBusy(true);
    try {
      const blob = await shipmentInstructionApi.download(id, 'pdf-zip');
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${rec.warehouses?.[0] || 'output'}_${rec.shipMode}_#${id}.zip`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      alert('下载失败: ' + (e.response?.data?.error || e.message));
    }
    setBusy(false);
  };

  const downloadXlsx = async () => {
    setBusy(true);
    try {
      const blob = await shipmentInstructionApi.download(id, 'xlsx');
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${rec.warehouses?.[0] || 'output'}_${rec.shipMode}_#${id}.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      alert('下载失败: ' + (e.response?.data?.error || e.message));
    }
    setBusy(false);
  };

  const cloneDraft = async () => {
    try {
      const r = await shipmentInstructionApi.clone(id);
      alert(`✓ 已克隆为新草稿 #${r.id}`);
      onBack();
    } catch (e) {
      alert('克隆失败: ' + (e.response?.data?.error || e.message));
    }
  };

  const deleteIt = async () => {
    if (!confirm(`确定删除发货指令 #${id}?`)) return;
    try {
      await shipmentInstructionApi.remove(id);
      onBack();
    } catch (e) {
      alert('删除失败: ' + (e.response?.data?.error || e.message));
    }
  };

  if (loading || !rec) {
    return <div style={{ padding: 20, textAlign: 'center' }}>加载中...</div>;
  }

  const isConfirmed = rec.status === 'confirmed';

  return (
    <div style={{ padding: 16, maxWidth: 1600, margin: '0 auto' }}>
      <button onClick={onBack} style={{ padding: '4px 10px', background: '#e2e8f0', border: 0, borderRadius: 4, cursor: 'pointer', fontSize: 12 }}>
        ← 返回列表
      </button>
      
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 8 }}>
        <h2 style={{ margin: 0 }}>
          📋 发货指令 #{id}
          {isConfirmed 
            ? <span style={{ marginLeft: 12, background: '#dcfce7', color: '#14532d', padding: '4px 10px', borderRadius: 4, fontSize: 13 }}>🔒 已冻结 ({new Date(rec.confirmedAt).toLocaleString()})</span>
            : <span style={{ marginLeft: 12, background: '#fef3c7', color: '#92400e', padding: '4px 10px', borderRadius: 4, fontSize: 13 }}>📝 草稿</span>}
        </h2>
        <div style={{ display: 'flex', gap: 6 }}>
          {!isConfirmed && (
            <>
              <button onClick={() => setShowBatchFill(true)} disabled={busy} style={btn('#d97706')}>📝 批量填合同号</button>
              <button onClick={autoFifo} disabled={busy} style={btn('#f59e0b')}>🤖 自动 FIFO</button>
              <button onClick={previewRender} disabled={busy} style={btn('#3b82f6')}>👁 预览 xlsx</button>
              <button onClick={confirmFreeze} disabled={busy} style={btn('#16a34a')}>✅ 冻结归档</button>
              <button onClick={deleteIt} disabled={busy} style={btn('#dc2626')}>🗑 删除</button>
            </>
          )}
          {isConfirmed && (
            <>
              <button onClick={downloadXlsx} disabled={busy} style={btn('#3b82f6')}>📥 下载发货指令</button>
              {(rec.warehouses?.[0] || '').includes('大榕树') && (
                <button onClick={downloadImportXlsx} disabled={busy} style={btn('#0891b2')}>📥 下载导入模板</button>
              )}
              <button onClick={downloadZip} disabled={busy} style={btn('#0284c7')}>📦 下载完整 zip</button>
              <button onClick={cloneDraft} disabled={busy} style={btn('#7c3aed')}>📋 克隆为新草稿</button>
            </>
          )}
        </div>
      </div>

      {/* 元数据 */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 12, marginTop: 12 }}>
        <Info label="海外仓" value={(rec.warehouses || []).join(', ')} />
        <Info label="物流模式" value={rec.shipMode} />
        <Info label="发货日期" value={rec.shipDate ? new Date(rec.shipDate).toISOString().substring(0,10) : '—'} />
        <Info label="运单号前缀" value={rec.waybillPrefix || '—'} />
        <Info label="总箱数" value={rec.totalBoxes} />
        <Info label="总件数" value={rec.totalItems} />
        <Info label="货件数" value={(rec.shipmentIds || []).length} />
        <Info label="行数" value={(rec.items || []).length} />
      </div>

      <div style={{ background: '#f1f5f9', padding: 8, borderRadius: 4, marginTop: 12, fontSize: 12 }}>
        <strong>涉及货件:</strong> {(rec.shipmentIds || []).join(', ')}
      </div>

      {/* 表格 - 编辑模式 */}
      <h3 style={{ marginTop: 16, marginBottom: 8 }}>明细 ({(rec.items || []).length} 行)</h3>
      <div style={{ overflow: 'auto', border: '1px solid #e2e8f0', borderRadius: 4 }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11, background: '#fff' }}>
          <thead>
            <tr style={{ background: '#f1f5f9', position: 'sticky', top: 0 }}>
              <th style={th}>货件号</th>
              <th style={th}>FBA仓</th>
              <th style={th}>SKU(内部)</th>
              <th style={th}>SKU(海外仓)</th>
              <th style={th}>合同号</th>
              <th style={th}>货柜号</th>
              <th style={th}>批次号</th>
              <th style={th}>箱数</th>
              <th style={th}>件数</th>
              <th style={th}>装箱量</th>
              <th style={th}>FNSKU</th>
              <th style={th}>打板</th>
              {!isConfirmed && <th style={th}>操作</th>}
            </tr>
          </thead>
          <tbody>
            {(rec.items || []).map(it => (
              <tr key={it.id} style={{ borderBottom: '1px solid #e2e8f0' }}>
                <td style={td}>{it.amazonShipmentId}</td>
                <td style={td}>{it.toFbaWarehouse}</td>
                <td style={td}><code>{it.internalSku}</code></td>
                <td style={td}><code>{it.orderCode}</code></td>
                {editingId === it.id ? (
                  <>
                    <td style={td}><input value={editData.contractNo} onChange={e => setEditData({...editData, contractNo: e.target.value})} style={inpSm} /></td>
                    <td style={td}><input value={editData.containerNo} onChange={e => setEditData({...editData, containerNo: e.target.value})} style={inpSm} /></td>
                    <td style={td}><input value={editData.batchNo} onChange={e => setEditData({...editData, batchNo: e.target.value})} style={inpSm} /></td>
                    <td style={tdNum}><input type="number" value={editData.boxCount} onChange={e => setEditData({...editData, boxCount: e.target.value})} style={{...inpSm, width: 50}} /></td>
                    <td style={tdNum}><input type="number" value={editData.itemCount} onChange={e => setEditData({...editData, itemCount: e.target.value})} style={{...inpSm, width: 50}} /></td>
                    <td style={tdNum}><input type="number" value={editData.boxQtyPerCarton} onChange={e => setEditData({...editData, boxQtyPerCarton: e.target.value})} style={{...inpSm, width: 40}} /></td>
                    <td style={td}>{it.fnsku}</td>
                    <td style={tdNum}><input type="number" value={editData.palletCount} onChange={e => setEditData({...editData, palletCount: e.target.value})} style={{...inpSm, width: 40}} /></td>
                    <td style={td}>
                      <button onClick={() => saveEdit(it.id)} style={{...btn('#16a34a'), padding: '2px 6px', fontSize: 10}}>✓ 保存</button>
                      <button onClick={() => setEditingId(null)} style={{...btn('#94a3b8'), padding: '2px 6px', fontSize: 10, marginLeft: 4}}>取消</button>
                    </td>
                  </>
                ) : (
                  <>
                    <td style={td}>{it.contractNo || <span style={{color:'#94a3b8'}}>—</span>}</td>
                    <td style={td}>{it.containerNo || <span style={{color:'#94a3b8'}}>—</span>}</td>
                    <td style={td}>{it.batchNo || <span style={{color:'#94a3b8'}}>—</span>}</td>
                    <td style={tdNum}><strong>{it.boxCount}</strong></td>
                    <td style={tdNum}>{it.itemCount}</td>
                    <td style={tdNum}>{it.boxQtyPerCarton || '—'}</td>
                    <td style={td}><code style={{fontSize:10}}>{it.fnsku}</code></td>
                    <td style={tdNum}>{it.palletCount || '—'}</td>
                    {!isConfirmed && (
                      <td style={td}>
                        <button onClick={() => startEdit(it)} style={{...btn('#3b82f6'), padding: '2px 8px', fontSize: 10}}>编辑</button>
                      </td>
                    )}
                  </>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      
      {/* v0.8.0 stageE-hotfix7: 批量填合同号对话框 */}
      {showBatchFill && (
        <BatchFillModal 
          items={rec.items || []} 
          onClose={() => setShowBatchFill(false)} 
          onApply={async (mappings) => {
            setBusy(true);
            try {
              const r = await shipmentInstructionApi.batchFill(id, mappings);
              alert(`✓ ${r.message}${r.unmatchedSkus?.length ? '\n\n未在映射里的 SKU: ' + r.unmatchedSkus.join(', ') : ''}`);
              setShowBatchFill(false);
              await load();
            } catch (e) {
              alert('批量填失败: ' + (e.response?.data?.error || e.message));
            }
            setBusy(false);
          }}
        />
      )}
    </div>
  );
}

function BatchFillModal({ items, onClose, onApply }) {
  // 按 orderCode 去重, 给业务方一个表
  const uniqueSkus = [...new Set(items.map(it => it.orderCode).filter(Boolean))];
  const [text, setText] = useState(() => {
    // 默认: 每个 SKU 一行, 业务方填合同号
    return uniqueSkus.map(s => `${s}\t`).join('\n');
  });
  const [mode, setMode] = useState('contractNo');  // contractNo / containerNo / batchNo
  
  const parse = () => {
    const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
    const mappings = {};
    for (const line of lines) {
      const [sku, ...rest] = line.split(/\s+/);
      const value = rest.join(' ').trim();
      if (sku && value) {
        if (!mappings[sku]) mappings[sku] = {};
        mappings[sku][mode] = value;
      }
    }
    return mappings;
  };
  
  const apply = () => {
    const mappings = parse();
    const count = Object.keys(mappings).length;
    if (count === 0) { alert('未输入任何映射'); return; }
    if (!confirm(`应用 ${count} 个 SKU 的 ${mode} 到所有匹配行?`)) return;
    onApply(mappings);
  };
  
  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 100 }}>
      <div style={{ background: '#fff', padding: 24, borderRadius: 8, width: 600, maxHeight: '80vh', overflow: 'auto' }}>
        <h3 style={{ margin: '0 0 8px' }}>📝 批量填字段 (按 SKU 海外仓)</h3>
        <p style={{ fontSize: 12, color: '#64748b', margin: '0 0 12px' }}>
          每行格式: <code>{`{SKU海外仓}\\t{值}`}</code> (Tab 或空格分隔)。系统按 SKU 映射应用到所有匹配行(同 SKU 跨货件填同样的值)。
        </p>
        
        <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
          {[['contractNo', '合同号'], ['containerNo', '货柜号'], ['batchNo', '批次号']].map(([k, label]) => (
            <button key={k} onClick={() => setMode(k)} 
              style={{ padding: '4px 12px', background: mode === k ? '#2563eb' : '#e2e8f0', color: mode === k ? '#fff' : '#1e293b', border: 0, borderRadius: 4, cursor: 'pointer' }}>
              {label} {mode === k ? '✓' : ''}
            </button>
          ))}
        </div>
        
        <textarea 
          value={text} 
          onChange={e => setText(e.target.value)}
          spellCheck={false}
          style={{ width: '100%', height: 280, fontFamily: 'monospace', fontSize: 12, padding: 8, border: '1px solid #cbd5e1', borderRadius: 4 }}
          placeholder="POL-PLF-INTA-2PACK   YP-2604007-2
POL-PLF6CH-960-2PACK  YP-2603085-2
..."
        />
        
        <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 12 }}>
          <button onClick={onClose} style={{ padding: '8px 16px', background: '#e2e8f0', border: 0, borderRadius: 4, cursor: 'pointer' }}>取消</button>
          <button onClick={apply} style={{ padding: '8px 16px', background: '#16a34a', color: '#fff', border: 0, borderRadius: 4, cursor: 'pointer', fontWeight: 600 }}>
            ✓ 应用 ({mode})
          </button>
        </div>
        
        <div style={{ marginTop: 8, fontSize: 11, color: '#64748b' }}>
          💡 提示: 复制业务方原始 Excel 的"产品名称"+"入仓号"列(2 列粘贴),自动识别 SKU 跟合同号映射。
        </div>
      </div>
    </div>
  );
}

function Info({ label, value }) {
  return (
    <div style={{ background: '#fff', border: '1px solid #e2e8f0', padding: 8, borderRadius: 4 }}>
      <div style={{ fontSize: 10, color: '#64748b' }}>{label}</div>
      <div style={{ fontSize: 14, fontWeight: 600, marginTop: 2 }}>{value}</div>
    </div>
  );
}

const th = { padding: '6px 8px', textAlign: 'left', borderBottom: '1px solid #cbd5e1', fontWeight: 600, color: '#475569' };
const td = { padding: '5px 8px', verticalAlign: 'top' };
const tdNum = { ...td, textAlign: 'right', fontFamily: 'monospace' };
const lbl = { display: 'block', fontSize: 12, color: '#475569', fontWeight: 600, marginBottom: 4 };
const inp = { width: '100%', padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: 4, fontSize: 13, boxSizing: 'border-box' };
const inpSm = { width: '100%', padding: '2px 4px', border: '1px solid #cbd5e1', borderRadius: 2, fontSize: 11 };
const btn = (color) => ({ padding: '4px 10px', background: color, color: '#fff', border: 0, borderRadius: 4, fontSize: 12, fontWeight: 600, cursor: 'pointer' });
