// 修改密码弹窗 - 任何用户都能改自己的密码
import { useState } from 'react';
import api from '../api/client';

export default function ChangePasswordModal({ onClose }) {
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  async function handleSubmit() {
    setError(''); setSuccess('');
    if (!oldPassword || !newPassword) { setError('旧密码和新密码都要填'); return; }
    if (newPassword.length < 6) { setError('新密码至少6位'); return; }
    if (newPassword !== confirm) { setError('两次新密码不一致'); return; }
    if (oldPassword === newPassword) { setError('新密码不能与旧密码相同'); return; }
    
    setLoading(true);
    try {
      await api.put('/users/me/password', { oldPassword, newPassword });
      setSuccess('✓ 密码已更新');
      setOldPassword(''); setNewPassword(''); setConfirm('');
      setTimeout(() => onClose(), 1500);
    } catch (e) {
      setError(e.response?.data?.error || e.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div style={{ position: 'fixed', top: 0, left: 0, width: '100%', height: '100%', background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999 }}>
      <div style={{ background: '#fff', padding: 20, borderRadius: 8, width: 400, maxWidth: '92%' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
          <h3 style={{ fontSize: 14, margin: 0, color: '#1e293b' }}>🔑 修改密码</h3>
          <button onClick={onClose} disabled={loading} style={{ padding: '4px 10px', borderRadius: 4, border: '1px solid #cbd5e1', background: '#fff', fontSize: 11, cursor: loading ? 'not-allowed' : 'pointer' }}>关闭</button>
        </div>

        <div style={{ marginBottom: 12 }}>
          <label style={{ display: 'block', fontSize: 12, color: '#475569', marginBottom: 4 }}>旧密码</label>
          <input type="password" value={oldPassword} onChange={(e) => setOldPassword(e.target.value)}
            placeholder="当前密码"
            style={{ width: '100%', boxSizing: 'border-box', padding: 8, border: '1px solid #e2e8f0', borderRadius: 4, fontSize: 13 }} />
        </div>

        <div style={{ marginBottom: 12 }}>
          <label style={{ display: 'block', fontSize: 12, color: '#475569', marginBottom: 4 }}>新密码 (至少6位)</label>
          <input type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)}
            placeholder="新密码"
            style={{ width: '100%', boxSizing: 'border-box', padding: 8, border: '1px solid #e2e8f0', borderRadius: 4, fontSize: 13 }} />
        </div>

        <div style={{ marginBottom: 12 }}>
          <label style={{ display: 'block', fontSize: 12, color: '#475569', marginBottom: 4 }}>确认新密码</label>
          <input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)}
            placeholder="再输一次"
            style={{ width: '100%', boxSizing: 'border-box', padding: 8, border: '1px solid #e2e8f0', borderRadius: 4, fontSize: 13 }} />
        </div>

        {error && <div style={{ padding: 8, background: '#fef2f2', color: '#dc2626', borderRadius: 4, fontSize: 12, marginBottom: 12 }}>{error}</div>}
        {success && <div style={{ padding: 8, background: '#f0fdf4', color: '#059669', borderRadius: 4, fontSize: 12, marginBottom: 12 }}>{success}</div>}

        <button onClick={handleSubmit}
          disabled={loading || !oldPassword || !newPassword || !confirm}
          style={{
            width: '100%', padding: 10, borderRadius: 4, border: 'none',
            background: (loading || !oldPassword || !newPassword || !confirm) ? '#cbd5e1' : '#2563eb',
            color: '#fff', fontSize: 13, fontWeight: 700,
            cursor: (loading || !oldPassword || !newPassword || !confirm) ? 'not-allowed' : 'pointer',
          }}>
          {loading ? '提交中...' : '保存新密码'}
        </button>
      </div>
    </div>
  );
}
