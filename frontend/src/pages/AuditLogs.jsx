// 审计日志页 - 仅管理员可访问
// 显示用户管理类事件 (改角色/启停/邀请/删除/改密码)
import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../api/client';

const ACTION_LABELS = {
  user_role_changed:  { label: '改角色',   color: '#d97706', icon: '🎭' },
  user_enabled:       { label: '启用用户', color: '#059669', icon: '✓' },
  user_disabled:      { label: '禁用用户', color: '#dc2626', icon: '🚫' },
  user_invited:       { label: '邀请用户', color: '#2563eb', icon: '➕' },
  user_deleted:       { label: '删除用户', color: '#991b1b', icon: '🗑' },
  password_changed:   { label: '改密码',   color: '#7c3aed', icon: '🔑' },
  user_jiajia_name_changed: { label: '改G+姓名', color: '#0d9488', icon: '🔗' },
};

const ACTION_FILTERS = [
  { value: '', label: '全部事件' },
  { value: 'user_invited',      label: '邀请' },
  { value: 'user_role_changed', label: '改角色' },
  { value: 'user_enabled',      label: '启用' },
  { value: 'user_disabled',     label: '禁用' },
  { value: 'user_deleted',      label: '删除' },
  { value: 'password_changed',  label: '改密码' },
  { value: 'user_jiajia_name_changed', label: '改G+姓名' },
];

const PAGE_SIZE = 50;

function formatDate(d) {
  if (!d) return '—';
  const date = new Date(d);
  return date.toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function formatRelative(d) {
  if (!d) return '—';
  const diff = Date.now() - new Date(d).getTime();
  const min = Math.floor(diff / 60000);
  if (min < 1) return '刚刚';
  if (min < 60) return min + ' 分钟前';
  const hr = Math.floor(min / 60);
  if (hr < 24) return hr + ' 小时前';
  const day = Math.floor(hr / 24);
  if (day < 7) return day + ' 天前';
  return formatDate(d);
}

// 把审计事件描述成中文
function describeLog(log) {
  const a = log.action;
  const m = log.metadata || {};
  switch (a) {
    case 'user_invited':       return `邀请了 ${m.invitedEmail || '?'} (${m.role || '?'})`;
    case 'user_role_changed':  return `把 ${m.targetEmail || '?'} 的角色 从 ${m.oldRole || '?'} 改为 ${m.newRole || '?'}`;
    case 'user_enabled':       return `启用了 ${m.targetEmail || '?'}`;
    case 'user_disabled':      return `禁用了 ${m.targetEmail || '?'}`;
    case 'user_deleted':       return `删除了 ${m.targetEmail || m.targetName || '?'}`;
    case 'password_changed':   return `修改了自己的密码`;
    case 'user_jiajia_name_changed': return `把 ${m.targetEmail || '?'} 的G+负责人姓名 从 "${m.oldValue || '空'}" 改为 "${m.newValue || '空'}"`;
    default:                   return a;
  }
}

export default function AuditLogs() {
  const navigate = useNavigate();
  const me = JSON.parse(localStorage.getItem('user') || '{}');
  const [logs, setLogs] = useState([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [filterAction, setFilterAction] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    if (me.role !== 'admin' && me.role !== 'superadmin') {
      navigate('/workspace');
      return;
    }
    loadLogs();
  }, [filterAction, offset]);

  async function loadLogs() {
    setLoading(true); setError('');
    try {
      const params = { limit: PAGE_SIZE, offset };
      if (filterAction) params.action = filterAction;
      const { data } = await api.get('/users/audit-logs', { params });
      setLogs(data.logs || []);
      setTotal(data.total || 0);
    } catch (e) {
      setError('加载失败: ' + (e.response?.data?.error || e.message));
    } finally {
      setLoading(false);
    }
  }

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const currentPage = Math.floor(offset / PAGE_SIZE) + 1;

  return (
    <div style={{ maxWidth: 1100, margin: '20px auto', padding: 20 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 16, justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <button onClick={() => navigate('/settings/users')} style={{ padding: '4px 10px', borderRadius: 4, border: '1px solid #cbd5e1', background: '#fff', fontSize: 12, cursor: 'pointer' }}>← 返回用户管理</button>
          <h2 style={{ fontSize: 18, margin: 0, color: '#1e293b' }}>📋 审计日志</h2>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <span style={{ fontSize: 12, color: '#64748b' }}>事件类型:</span>
          <select value={filterAction} onChange={(e) => { setFilterAction(e.target.value); setOffset(0); }}
            style={{ padding: '4px 8px', borderRadius: 4, border: '1px solid #cbd5e1', fontSize: 12, background: '#fff' }}>
            {ACTION_FILTERS.map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}
          </select>
        </div>
      </div>

      <div style={{ background: '#fff', borderRadius: 8, border: '1px solid #e2e8f0', padding: 12, marginBottom: 16 }}>
        <div style={{ fontSize: 12, color: '#64748b' }}>
          共 <b style={{ color: '#1e293b' }}>{total}</b> 条记录
          {filterAction && <> (筛选: <b>{ACTION_FILTERS.find((a) => a.value === filterAction)?.label}</b>)</>}
        </div>
      </div>

      <div style={{ background: '#fff', borderRadius: 8, border: '1px solid #e2e8f0', overflow: 'hidden' }}>
        {loading && <div style={{ padding: 20, textAlign: 'center', color: '#64748b' }}>加载中...</div>}
        {error && <div style={{ padding: 12, background: '#fef2f2', color: '#dc2626', fontSize: 12 }}>{error}</div>}
        {!loading && !error && logs.length === 0 && (
          <div style={{ padding: 20, textAlign: 'center', color: '#64748b' }}>暂无审计记录</div>
        )}
        {!loading && !error && logs.length > 0 && (
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0' }}>
                <th style={{ padding: '10px 12px', textAlign: 'left', fontWeight: 600, color: '#475569', width: 180 }}>时间</th>
                <th style={{ padding: '10px 12px', textAlign: 'left', fontWeight: 600, color: '#475569', width: 220 }}>操作人</th>
                <th style={{ padding: '10px 12px', textAlign: 'center', fontWeight: 600, color: '#475569', width: 100 }}>事件</th>
                <th style={{ padding: '10px 12px', textAlign: 'left', fontWeight: 600, color: '#475569' }}>详情</th>
                <th style={{ padding: '10px 12px', textAlign: 'left', fontWeight: 600, color: '#475569', width: 110 }}>IP</th>
              </tr>
            </thead>
            <tbody>
              {logs.map((log) => {
                const conf = ACTION_LABELS[log.action] || { label: log.action, color: '#64748b', icon: '?' };
                return (
                  <tr key={log.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                    <td style={{ padding: '10px 12px', color: '#475569' }} title={formatDate(log.createdAt)}>
                      <div style={{ fontSize: 12 }}>{formatRelative(log.createdAt)}</div>
                      <div style={{ fontSize: 10, color: '#94a3b8' }}>{formatDate(log.createdAt)}</div>
                    </td>
                    <td style={{ padding: '10px 12px', color: '#1e293b' }}>
                      {log.actor ? (
                        <>
                          <div style={{ fontSize: 12, fontWeight: 600 }}>{log.actor.name}</div>
                          <div style={{ fontSize: 10, color: '#64748b' }}>{log.actor.email}</div>
                        </>
                      ) : <span style={{ color: '#cbd5e1' }}>系统</span>}
                    </td>
                    <td style={{ padding: '10px 12px', textAlign: 'center' }}>
                      <span style={{ padding: '2px 8px', borderRadius: 3, fontSize: 11, fontWeight: 600, color: conf.color, background: conf.color + '20' }}>
                        {conf.icon} {conf.label}
                      </span>
                    </td>
                    <td style={{ padding: '10px 12px', color: '#1e293b', fontSize: 12 }}>
                      {describeLog(log)}
                    </td>
                    <td style={{ padding: '10px 12px', color: '#64748b', fontFamily: 'monospace', fontSize: 11 }}>
                      {log.ip || '—'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* 分页 */}
      {totalPages > 1 && (
        <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 8, marginTop: 16 }}>
          <button onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))} disabled={offset === 0}
            style={{ padding: '4px 12px', borderRadius: 4, border: '1px solid #cbd5e1', background: offset === 0 ? '#f1f5f9' : '#fff', cursor: offset === 0 ? 'not-allowed' : 'pointer', fontSize: 12 }}>← 上一页</button>
          <span style={{ fontSize: 12, color: '#64748b' }}>第 <b>{currentPage}</b> / {totalPages} 页</span>
          <button onClick={() => setOffset(offset + PAGE_SIZE)} disabled={currentPage >= totalPages}
            style={{ padding: '4px 12px', borderRadius: 4, border: '1px solid #cbd5e1', background: currentPage >= totalPages ? '#f1f5f9' : '#fff', cursor: currentPage >= totalPages ? 'not-allowed' : 'pointer', fontSize: 12 }}>下一页 →</button>
        </div>
      )}

      <div style={{ marginTop: 14, padding: 10, background: '#f8fafc', borderRadius: 4, fontSize: 11, color: '#64748b' }}>
        💡 提示: 当前仅记录 用户管理类事件. 后续会扩展至 同步G+/Excel上传 等所有操作.
      </div>
    </div>
  );
}
