// v0.8.0 Part D: 大榕树批次库存管理
// 业务方每次发货前上传 xlsx (覆盖式快照)
import { useEffect, useState, useRef } from 'react';
import { banyanBatchInventoryApi } from '../api/client';

export default function BanyanBatchInventory() {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState({ orderCode: '', batchNo: '', contractNo: '' });
  const [uploading, setUploading] = useState(false);
  const [importResult, setImportResult] = useState(null);
  const [error, setError] = useState(null);
  const fileInputRef = useRef(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const filterParams = { warehouseName: '大榕树' };
      if (filter.orderCode) filterParams.orderCode = filter.orderCode;
      if (filter.batchNo) filterParams.batchNo = filter.batchNo;
      if (filter.contractNo) filterParams.contractNo = filter.contractNo;
      const r = await banyanBatchInventoryApi.list(filterParams);
      setRows(r.data || []);
    } catch (e) {
      setError(e.response?.data?.error || e.message);
    }
    setLoading(false);
  };

  useEffect(() => { load(); }, []);

  const handleFileSelect = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.name.match(/\.(xlsx|xls)$/i)) {
      setError('请上传 .xlsx 文件');
      return;
    }
    setUploading(true);
    setError(null);
    setImportResult(null);
    try {
      const r = await banyanBatchInventoryApi.import(file, '大榕树');
      setImportResult(r);
      await load();
    } catch (e) {
      setError(e.response?.data?.error || e.message);
    }
    setUploading(false);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleDelete = async (id, batchNo) => {
    if (!confirm(`确定删除批次 ${batchNo}?`)) return;
    try {
      await banyanBatchInventoryApi.remove(id);
      await load();
    } catch (e) {
      alert('删除失败: ' + (e.response?.data?.error || e.message));
    }
  };

  // 统计
  const stats = {
    totalRows: rows.length,
    uniqueSkus: new Set(rows.map(r => r.orderCode)).size,
    uniqueContracts: new Set(rows.map(r => r.contractNo).filter(Boolean)).size,
    totalQty: rows.reduce((a, r) => a + (r.remainingQty || 0), 0),
    withDispatchDate: rows.filter(r => r.arrivedAt).length,
  };

  return (
    <div style={{ padding: 16, maxWidth: 1400, margin: '0 auto' }}>
      <h2 style={{ marginTop: 0 }}>📦 大榕树批次库存</h2>
      <p style={{ color: '#64748b', fontSize: 13, marginTop: 4 }}>
        每次发货前从大榕树系统导出库存 xlsx,上传到这里(覆盖式快照,会替换之前的数据)。
        系统自动按 contractNo 查 G+ 调拨单的预计出运日期,用于 FIFO 排序。
      </p>

      {/* 上传区 */}
      <div style={{ background: '#f0f9ff', border: '2px dashed #0284c7', padding: 16, borderRadius: 8, marginTop: 16 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 600, fontSize: 14, color: '#0c4a6e' }}>📤 上传大榕树库存 xlsx</div>
            <div style={{ color: '#64748b', fontSize: 12, marginTop: 4 }}>
              字段:仓库 / <strong>装箱编号</strong>(batchNo) / <strong>自定义编号</strong>(contractNo) / SKU(" * N" 后缀解析装箱量) / 可用数量 / 重量 / 尺寸
            </div>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept=".xlsx,.xls"
            onChange={handleFileSelect}
            disabled={uploading}
            style={{ display: 'none' }}
            id="banyan-upload"
          />
          <label
            htmlFor="banyan-upload"
            style={{
              padding: '8px 16px',
              background: uploading ? '#94a3b8' : '#0284c7',
              color: '#fff',
              borderRadius: 6,
              cursor: uploading ? 'not-allowed' : 'pointer',
              fontWeight: 600,
              fontSize: 13,
            }}
          >
            {uploading ? '⏳ 上传中...' : '选择文件 + 覆盖式入库'}
          </label>
        </div>
      </div>

      {/* 上传结果 */}
      {importResult && (
        <div style={{ background: '#dcfce7', border: '1px solid #16a34a', padding: 12, borderRadius: 6, marginTop: 12 }}>
          <div style={{ fontWeight: 600, color: '#14532d' }}>✓ 导入成功</div>
          <div style={{ fontSize: 12, color: '#166534', marginTop: 4 }}>
            行数: {importResult.rowCount} | 
            合同号关联到 G+ 出运日: {importResult.contractMatched} 个 | 
            未关联: {importResult.contractMissed} 个
            <br />
            导入批次 ID: <code>{importResult.importBatchId}</code>
          </div>
        </div>
      )}

      {/* 错误 */}
      {error && (
        <div style={{ background: '#fee2e2', border: '1px solid #dc2626', padding: 12, borderRadius: 6, marginTop: 12, color: '#7f1d1d' }}>
          ❌ {error}
        </div>
      )}

      {/* 统计 */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 12, marginTop: 16 }}>
        <StatCard label="总行数" value={stats.totalRows} />
        <StatCard label="独立 SKU" value={stats.uniqueSkus} />
        <StatCard label="独立合同号" value={stats.uniqueContracts} />
        <StatCard label="总可发库存" value={stats.totalQty} />
        <StatCard label="已关联出运日" value={`${stats.withDispatchDate}/${stats.totalRows}`} 
                  color={stats.withDispatchDate === stats.totalRows ? '#16a34a' : '#f59e0b'} />
      </div>

      {/* 过滤 */}
      <div style={{ display: 'flex', gap: 8, marginTop: 16, alignItems: 'center' }}>
        <input
          type="text" placeholder="SKU"
          value={filter.orderCode}
          onChange={e => setFilter({...filter, orderCode: e.target.value})}
          style={{ padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: 4, fontSize: 13 }}
        />
        <input
          type="text" placeholder="批次号 B240679"
          value={filter.batchNo}
          onChange={e => setFilter({...filter, batchNo: e.target.value})}
          style={{ padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: 4, fontSize: 13 }}
        />
        <input
          type="text" placeholder="合同号 YP-..."
          value={filter.contractNo}
          onChange={e => setFilter({...filter, contractNo: e.target.value})}
          style={{ padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: 4, fontSize: 13 }}
        />
        <button onClick={load} style={{ padding: '6px 14px', background: '#3b82f6', color: '#fff', border: 0, borderRadius: 4, cursor: 'pointer', fontSize: 13 }}>
          🔍 查询
        </button>
      </div>

      {/* 列表 */}
      <div style={{ marginTop: 16, overflow: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, background: '#fff' }}>
          <thead>
            <tr style={{ background: '#f1f5f9' }}>
              <th style={th}>SKU (orderCode)</th>
              <th style={th}>批次号</th>
              <th style={th}>合同号</th>
              <th style={th}>装箱量</th>
              <th style={th}>可发库存</th>
              <th style={th}>出运日期</th>
              <th style={th}>来源</th>
              <th style={th}>重量(kg)</th>
              <th style={th}>尺寸(cm)</th>
              <th style={th}>仓库</th>
              <th style={th}>操作</th>
            </tr>
          </thead>
          <tbody>
            {loading && (
              <tr><td colSpan={11} style={{ textAlign: 'center', padding: 20, color: '#64748b' }}>加载中...</td></tr>
            )}
            {!loading && rows.length === 0 && (
              <tr><td colSpan={11} style={{ textAlign: 'center', padding: 20, color: '#94a3b8' }}>
                暂无数据 — 上传大榕树库存 xlsx 开始
              </td></tr>
            )}
            {rows.map(r => (
              <tr key={r.id} style={{ borderBottom: '1px solid #e2e8f0' }}>
                <td style={td}><code style={{ fontSize: 11 }}>{r.orderCode}</code></td>
                <td style={td}><strong>{r.batchNo}</strong></td>
                <td style={td}>{r.contractNo || <span style={{color:'#94a3b8'}}>—</span>}</td>
                <td style={tdNum}>{r.boxQtyPerCarton ?? '—'}</td>
                <td style={tdNum}><strong>{r.remainingQty}</strong></td>
                <td style={td}>
                  {r.arrivedAt 
                    ? new Date(r.arrivedAt).toISOString().substring(0, 10)
                    : <span style={{color:'#f59e0b'}}>未关联</span>
                  }
                </td>
                <td style={td}>
                  {r.dispatchDateSource === 'gerp' && <span style={{color:'#16a34a', fontSize: 11}}>G+ 自动</span>}
                  {r.dispatchDateSource === 'manual' && <span style={{color:'#7c3aed', fontSize: 11}}>手填</span>}
                  {!r.dispatchDateSource && <span style={{color:'#94a3b8'}}>—</span>}
                </td>
                <td style={tdNum}>{r.weightKg ?? '—'}</td>
                <td style={td}>{r.sizeCm || '—'}</td>
                <td style={td}>{r.warehouseCode || r.warehouseName}</td>
                <td style={td}>
                  <button onClick={() => handleDelete(r.id, r.batchNo)} 
                          style={{ padding: '2px 8px', background: '#fee2e2', color: '#991b1b', border: '1px solid #fca5a5', borderRadius: 3, fontSize: 11, cursor: 'pointer' }}>
                    删除
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function StatCard({ label, value, color = '#1e293b' }) {
  return (
    <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 6, padding: 10 }}>
      <div style={{ color: '#64748b', fontSize: 11 }}>{label}</div>
      <div style={{ color, fontSize: 20, fontWeight: 700, marginTop: 2 }}>{value}</div>
    </div>
  );
}

const th = { padding: '6px 8px', textAlign: 'left', borderBottom: '1px solid #cbd5e1', fontWeight: 600, color: '#475569' };
const td = { padding: '6px 8px', verticalAlign: 'top' };
const tdNum = { ...td, textAlign: 'right', fontFamily: 'monospace' };
