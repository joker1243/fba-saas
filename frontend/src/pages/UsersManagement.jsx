// 用户管理页 - 含 改角色 + 启停 + 邀请 + 删除
import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../api/client';
import InviteUserModal from '../components/InviteUserModal';

const ROLE_LABELS = {
  superadmin: { label: '超级管理员', color: '#7c3aed', bg: '#7c3aed20' },
  admin:      { label: '管理员',     color: '#dc2626', bg: '#dc262620' },
  supervisor: { label: '主管',       color: '#d97706', bg: '#d9770620' },
  operator:   { label: '运营员',     color: '#2563eb', bg: '#2563eb20' },
};
const EDITABLE_ROLES = ['admin', 'supervisor', 'operator'];

function formatDate(d) {
  if (!d) return '—';
  const date = new Date(d);
  if (isNaN(date.getTime())) return '—';
  return date.toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function formatRelative(d) {
  if (!d) return '从未登录';
  const date = new Date(d);
  if (isNaN(date.getTime())) return '—';
  const diff = Date.now() - date.getTime();
  const min = Math.floor(diff / 60000);
  if (min < 1) return '刚刚';
  if (min < 60) return min + ' 分钟前';
  const hr = Math.floor(min / 60);
  if (hr < 24) return hr + ' 小时前';
  const day = Math.floor(hr / 24);
  if (day < 30) return day + ' 天前';
  return formatDate(d);
}

// G+负责人姓名 单元格 - 点编辑模式 + 失焦保存
function JiajiaNameCell({ user, disabled, onSave }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(user.jiajiaAccountName || '');
  
  useEffect(() => { setValue(user.jiajiaAccountName || ''); }, [user.jiajiaAccountName]);
  
  if (!editing) {
    return (
      <button onClick={() => !disabled && setEditing(true)} disabled={disabled}
        style={{ 
          padding: '4px 8px', borderRadius: 3, fontSize: 12,
          border: user.jiajiaAccountName ? '1px solid #2563eb40' : '1px dashed #cbd5e1',
          background: user.jiajiaAccountName ? '#eff6ff' : '#fff',
          color: user.jiajiaAccountName ? '#2563eb' : '#94a3b8',
          cursor: disabled ? 'wait' : 'pointer', minWidth: 100, textAlign: 'left',
        }}>
        {user.jiajiaAccountName || '+ 点击设置'}
      </button>
    );
  }
  
  function handleSave() {
    const trimmed = value.trim();
    if (trimmed !== (user.jiajiaAccountName || '')) {
      onSave(trimmed);
    }
    setEditing(false);
  }
  
  return (
    <input type="text" value={value} autoFocus
      onChange={(e) => setValue(e.target.value)}
      onBlur={handleSave}
      onKeyDown={(e) => { if (e.key === 'Enter') e.target.blur(); else if (e.key === 'Escape') { setValue(user.jiajiaAccountName || ''); setEditing(false); } }}
      placeholder="如 刘瀚阳"
      style={{ width: 110, padding: '4px 8px', borderRadius: 3, border: '1px solid #2563eb', fontSize: 12, outline: 'none' }}
    />
  );
}

export default function UsersManagement() {
  const navigate = useNavigate();
  const me = JSON.parse(localStorage.getItem('user') || '{}');
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [updatingId, setUpdatingId] = useState(null);
  const [toast, setToast] = useState('');
  const [showInviteModal, setShowInviteModal] = useState(false);

  useEffect(() => {
    if (me.role !== 'admin' && me.role !== 'superadmin') {
      navigate('/workspace');
      return;
    }
    loadUsers();
  }, []);

  async function loadUsers() {
    setLoading(true); setError('');
    try {
      const { data } = await api.get('/users');
      setUsers(data.users || []);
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

  async function handleRoleChange(userId, newRole) {
    setUpdatingId(userId);
    try {
      await api.put(`/users/${userId}/role`, { role: newRole });
      setUsers((us) => us.map((u) => u.id === userId ? { ...u, role: newRole } : u));
      showToast('✓ 角色已更新', 'success');
    } catch (e) {
      showToast('修改失败: ' + (e.response?.data?.error || e.message), 'error');
    } finally {
      setUpdatingId(null);
    }
  }

  async function handleActiveToggle(user) {
    if (user.id === me.id) { showToast('不能禁用自己', 'error'); return; }
    const newActive = !user.isActive;
    if (!newActive && !confirm(`确认禁用 ${user.email}? 该用户将立即被踢出, 不能登录.`)) return;
    setUpdatingId(user.id);
    try {
      await api.put(`/users/${user.id}/active`, { isActive: newActive });
      setUsers((us) => us.map((u) => u.id === user.id ? { ...u, isActive: newActive } : u));
      showToast(newActive ? '✓ 已启用' : '✓ 已禁用', 'success');
    } catch (e) {
      showToast('操作失败: ' + (e.response?.data?.error || e.message), 'error');
    } finally {
      setUpdatingId(null);
    }
  }

  async function handleDelete(user) {
    if (user.id === me.id) { showToast('不能删除自己', 'error'); return; }
    if (!confirm(`⚠ 确认删除 ${user.email}?\n\n用户将被软删除 - 数据保留, 但不能登录, 列表里也不再显示. 此操作可由超级管理员恢复.`)) return;
    setUpdatingId(user.id);
    try {
      await api.delete(`/users/${user.id}`);
      setUsers((us) => us.filter((u) => u.id !== user.id));
      showToast('✓ 用户已删除', 'success');
    } catch (e) {
      showToast('删除失败: ' + (e.response?.data?.error || e.message), 'error');
    } finally {
      setUpdatingId(null);
    }
  }

  // 统计
  const roleStats = {};
  users.forEach((u) => { roleStats[u.role] = (roleStats[u.role] || 0) + 1; });
  const activeCount = users.filter((u) => u.isActive).length;

  return (
    <div style={{ maxWidth: 1100, margin: '20px auto', padding: 20 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 16, justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <button onClick={() => navigate('/workspace')} style={{ padding: '4px 10px', borderRadius: 4, border: '1px solid #cbd5e1', background: '#fff', fontSize: 12, cursor: 'pointer' }}>← 返回工作台</button>
          <h2 style={{ fontSize: 18, margin: 0, color: '#1e293b' }}>👥 用户管理</h2>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button onClick={() => navigate('/settings/audit-logs')} style={{ padding: '6px 14px', borderRadius: 4, border: '1px solid #7c3aed', background: '#fff', color: '#7c3aed', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
            📋 审计日志
          </button>
          <button onClick={() => setShowInviteModal(true)} style={{ padding: '6px 14px', borderRadius: 4, border: 'none', background: '#2563eb', color: '#fff', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>
            ➕ 邀请新用户
          </button>
        </div>
      </div>

      {toast && (
        <div style={{ padding: '8px 14px', borderRadius: 4, fontSize: 12, marginBottom: 12, fontWeight: 600,
          background: toast.type === 'error' ? '#fef2f2' : '#f0fdf4',
          color: toast.type === 'error' ? '#dc2626' : '#059669',
          border: `1px solid ${toast.type === 'error' ? '#fecaca' : '#bbf7d0'}` }}>
          {toast.msg}
        </div>
      )}

      <div style={{ background: '#fff', borderRadius: 8, border: '1px solid #e2e8f0', padding: 16, marginBottom: 16 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 24, fontSize: 13 }}>
          <div><span style={{ color: '#64748b' }}>总用户:</span> <b style={{ color: '#1e293b', fontSize: 16 }}>{users.length}</b></div>
          <div>
            <span style={{ color: '#64748b' }}>激活:</span>{' '}
            <b style={{ color: '#059669', fontSize: 16 }}>{activeCount}</b>
            {users.length > activeCount && <> / <span style={{ color: '#dc2626' }}>{users.length - activeCount} 禁用</span></>}
          </div>
          {Object.entries(roleStats).map(([r, n]) => {
            const conf = ROLE_LABELS[r] || { label: r, color: '#64748b' };
            return <div key={r}><span style={{ color: '#64748b' }}>{conf.label}:</span> <b style={{ color: conf.color, fontSize: 16 }}>{n}</b></div>;
          })}
        </div>
      </div>

      <div style={{ background: '#fff', borderRadius: 8, border: '1px solid #e2e8f0', overflow: 'hidden' }}>
        {loading && <div style={{ padding: 20, textAlign: 'center', color: '#64748b' }}>加载中...</div>}
        {error && <div style={{ padding: 12, background: '#fef2f2', color: '#dc2626', fontSize: 12 }}>{error}</div>}
        {!loading && !error && users.length === 0 && (
          <div style={{ padding: 20, textAlign: 'center', color: '#64748b' }}>暂无用户. 点 [➕邀请新用户] 创建第一个</div>
        )}
        {!loading && !error && users.length > 0 && (
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0' }}>
                <th style={{ padding: '10px 12px', textAlign: 'left', fontWeight: 600, color: '#475569' }}>邮箱</th>
                <th style={{ padding: '10px 12px', textAlign: 'left', fontWeight: 600, color: '#475569' }}>姓名</th>
                <th style={{ padding: '10px 12px', textAlign: 'left', fontWeight: 600, color: '#475569', width: 130 }}>
                  G+负责人姓名
                  <div style={{ fontSize: 9, color: '#94a3b8', fontWeight: 400 }}>用于绑定G+里的SKU</div>
                </th>
                <th style={{ padding: '10px 12px', textAlign: 'center', fontWeight: 600, color: '#475569' }}>角色</th>
                <th style={{ padding: '10px 12px', textAlign: 'center', fontWeight: 600, color: '#475569' }}>状态</th>
                <th style={{ padding: '10px 12px', textAlign: 'left', fontWeight: 600, color: '#475569' }}>最近登录</th>
                <th style={{ padding: '10px 12px', textAlign: 'left', fontWeight: 600, color: '#475569' }}>创建时间</th>
                <th style={{ padding: '10px 12px', textAlign: 'center', fontWeight: 600, color: '#475569', width: 160 }}>操作</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => {
                const conf = ROLE_LABELS[u.role] || { label: u.role, color: '#64748b', bg: '#64748b20' };
                const isMe = u.id === me.id;
                const isSuper = u.role === 'superadmin';
                const isUpdating = updatingId === u.id;
                return (
                  <tr key={u.id} style={{ borderBottom: '1px solid #f1f5f9', background: isMe ? '#fffbeb' : (isUpdating ? '#f1f5f9' : '#fff') }}>
                    <td style={{ padding: '10px 12px', color: '#1e293b' }}>
                      {u.email}
                      {isMe && <span style={{ marginLeft: 6, padding: '1px 6px', background: '#fbbf24', color: '#fff', borderRadius: 3, fontSize: 10, fontWeight: 600 }}>我</span>}
                    </td>
                    <td style={{ padding: '10px 12px', color: '#1e293b' }}>{u.name}</td>
                    <td style={{ padding: '10px 12px' }}>
                      <JiajiaNameCell user={u} disabled={isUpdating} onSave={async (newName) => {
                        setUpdatingId(u.id);
                        try {
                          await api.put(`/users/${u.id}/jiajia-name`, { jiajiaAccountName: newName || null });
                          setUsers((us) => us.map((x) => x.id === u.id ? { ...x, jiajiaAccountName: newName || null } : x));
                          showToast('✓ 已绑定 G+负责人姓名 (下次同步G+生效)', 'success');
                        } catch (e) {
                          showToast('修改失败: ' + (e.response?.data?.error || e.message), 'error');
                        } finally {
                          setUpdatingId(null);
                        }
                      }} />
                    </td>
                    <td style={{ padding: '10px 12px', textAlign: 'center' }}>
                      {(isMe || isSuper) ? (
                        <span style={{ padding: '2px 8px', borderRadius: 3, fontSize: 11, fontWeight: 600, color: conf.color, background: conf.bg }}>{conf.label}</span>
                      ) : (
                        <select value={u.role} onChange={(e) => handleRoleChange(u.id, e.target.value)} disabled={isUpdating}
                          style={{ padding: '2px 6px', borderRadius: 3, border: `1px solid ${conf.color}50`, background: conf.bg, color: conf.color, fontSize: 11, fontWeight: 600, cursor: isUpdating ? 'wait' : 'pointer', outline: 'none' }}>
                          {EDITABLE_ROLES.map((r) => <option key={r} value={r}>{ROLE_LABELS[r].label}</option>)}
                        </select>
                      )}
                    </td>
                    <td style={{ padding: '10px 12px', textAlign: 'center' }}>
                      {u.isActive
                        ? <span style={{ padding: '2px 8px', borderRadius: 3, fontSize: 11, fontWeight: 600, color: '#059669', background: '#05966920' }}>启用</span>
                        : <span style={{ padding: '2px 8px', borderRadius: 3, fontSize: 11, fontWeight: 600, color: '#dc2626', background: '#dc262620' }}>禁用</span>}
                    </td>
                    <td style={{ padding: '10px 12px', color: '#64748b' }} title={formatDate(u.lastLoginAt)}>{formatRelative(u.lastLoginAt)}</td>
                    <td style={{ padding: '10px 12px', color: '#64748b' }}>{formatDate(u.createdAt)}</td>
                    <td style={{ padding: '10px 12px', textAlign: 'center' }}>
                      {(isMe || isSuper) ? (
                        <span style={{ color: '#cbd5e1', fontSize: 11 }}>—</span>
                      ) : (
                        <div style={{ display: 'flex', gap: 4, justifyContent: 'center' }}>
                          <button onClick={() => handleActiveToggle(u)} disabled={isUpdating}
                            style={{ padding: '3px 8px', borderRadius: 3, border: `1px solid ${u.isActive ? '#dc2626' : '#059669'}`, background: '#fff', color: u.isActive ? '#dc2626' : '#059669', fontSize: 11, fontWeight: 600, cursor: isUpdating ? 'wait' : 'pointer' }}>
                            {u.isActive ? '禁用' : '启用'}
                          </button>
                          <button onClick={() => handleDelete(u)} disabled={isUpdating}
                            style={{ padding: '3px 8px', borderRadius: 3, border: '1px solid #991b1b', background: '#fff', color: '#991b1b', fontSize: 11, fontWeight: 600, cursor: isUpdating ? 'wait' : 'pointer' }}>
                            删除
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      <div style={{ marginTop: 14, padding: 10, background: '#f8fafc', borderRadius: 4, fontSize: 11, color: '#64748b' }}>
        💡 提示: 改角色和禁用即时生效. 删除为软删除(数据保留, 不可在此页恢复). 不能修改自己/超级管理员.
      </div>

      {showInviteModal && <InviteUserModal onClose={() => setShowInviteModal(false)} onSuccess={() => loadUsers()} />}
    </div>
  );
}
