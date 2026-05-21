// 邀请用户弹窗 - admin 填写邮箱+姓名+角色+临时密码
import { useState } from 'react';
import api from '../api/client';

const ROLES = [
  { value: 'operator',   label: '运营员', desc: '看/改 自己负责的SKU · 上传库存/预测Excel · 同步G+' },
  { value: 'supervisor', label: '主管',   desc: '运营员全部权限 + 看/改 全公司所有SKU · 清空预测' },
  { value: 'admin',      label: '管理员', desc: '主管全部权限 + 用户管理 + G+ ERP配置 + 审计日志' },
];

function genPassword() {
  // 生成 8 位包含 大写/小写/数字 的随机密码
  const chars = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let pwd = '';
  for (let i = 0; i < 8; i++) pwd += chars[Math.floor(Math.random() * chars.length)];
  return pwd;
}

export default function InviteUserModal({ onClose, onSuccess }) {
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState('operator');
  const [password, setPassword] = useState(genPassword());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [created, setCreated] = useState(null); // { email, password } 创建成功后展示
  const [copied, setCopied] = useState(false);

  async function handleSubmit() {
    setError('');
    if (!email.trim() || !name.trim()) { setError('邮箱和姓名都要填'); return; }
    if (password.length < 6) { setError('临时密码至少6位'); return; }
    setLoading(true);
    try {
      const { data } = await api.post('/users/invite', {
        email: email.trim(), name: name.trim(), role, password,
      });
      setCreated({ email: email.trim(), password, role, name: name.trim() });
      if (onSuccess) onSuccess(data.user);
    } catch (e) {
      setError(e.response?.data?.error || e.message);
    } finally {
      setLoading(false);
    }
  }

  function copyToClipboard() {
    const text = `📦 您已被邀请加入 FBA备货协同工作台

登录地址: ${window.location.origin}/login
邮箱: ${created.email}
临时密码: ${created.password}

请用以上信息登录, 登录后请立即修改密码.`;
    navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }

  return (
    <div style={{ position: 'fixed', top: 0, left: 0, width: '100%', height: '100%', background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999 }}>
      <div style={{ background: '#fff', padding: 20, borderRadius: 8, width: 480, maxWidth: '92%', maxHeight: '90%', overflowY: 'auto' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
          <h3 style={{ fontSize: 14, margin: 0, color: '#1e293b' }}>➕ 邀请新用户</h3>
          <button onClick={onClose} disabled={loading} style={{ padding: '4px 10px', borderRadius: 4, border: '1px solid #cbd5e1', background: '#fff', fontSize: 11, cursor: loading ? 'not-allowed' : 'pointer' }}>关闭</button>
        </div>

        {!created ? (
          <>
            <div style={{ padding: 8, background: '#fef3c7', borderRadius: 4, fontSize: 11, color: '#92400e', marginBottom: 12 }}>
              ⚠ 您将创建一个新账号. 创建成功后请把 邮箱+临时密码 通过 微信/钉钉 发给同事, 让其登录后立即修改密码.
            </div>

            <div style={{ marginBottom: 12 }}>
              <label style={{ display: 'block', fontSize: 12, color: '#475569', marginBottom: 4 }}>邮箱 <span style={{ color: '#dc2626' }}>*</span></label>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="zhangsan@yourcompany.com"
                style={{ width: '100%', boxSizing: 'border-box', padding: 8, border: '1px solid #e2e8f0', borderRadius: 4, fontSize: 13 }} />
            </div>

            <div style={{ marginBottom: 12 }}>
              <label style={{ display: 'block', fontSize: 12, color: '#475569', marginBottom: 4 }}>姓名 <span style={{ color: '#dc2626' }}>*</span></label>
              <input type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="张三"
                style={{ width: '100%', boxSizing: 'border-box', padding: 8, border: '1px solid #e2e8f0', borderRadius: 4, fontSize: 13 }} />
            </div>

            <div style={{ marginBottom: 12 }}>
              <label style={{ display: 'block', fontSize: 12, color: '#475569', marginBottom: 6 }}>角色 <span style={{ color: '#dc2626' }}>*</span></label>
              {ROLES.map((r) => (
                <label key={r.value} style={{ display: 'flex', alignItems: 'flex-start', padding: 8, marginBottom: 4, border: `1px solid ${role === r.value ? '#2563eb' : '#e2e8f0'}`, background: role === r.value ? '#eff6ff' : '#fff', borderRadius: 4, cursor: 'pointer' }}>
                  <input type="radio" name="role" value={r.value} checked={role === r.value} onChange={(e) => setRole(e.target.value)} style={{ marginTop: 2, marginRight: 8 }} />
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 600, color: '#1e293b' }}>{r.label}</div>
                    <div style={{ fontSize: 11, color: '#64748b', marginTop: 1 }}>{r.desc}</div>
                  </div>
                </label>
              ))}
            </div>

            <div style={{ marginBottom: 12 }}>
              <label style={{ display: 'block', fontSize: 12, color: '#475569', marginBottom: 4 }}>
                临时密码 <span style={{ color: '#dc2626' }}>*</span>
                <button type="button" onClick={() => setPassword(genPassword())} style={{ marginLeft: 8, padding: '1px 6px', fontSize: 10, border: '1px solid #cbd5e1', borderRadius: 3, background: '#fff', cursor: 'pointer' }}>🔄 重新生成</button>
              </label>
              <input type="text" value={password} onChange={(e) => setPassword(e.target.value)}
                style={{ width: '100%', boxSizing: 'border-box', padding: 8, border: '1px solid #e2e8f0', borderRadius: 4, fontSize: 13, fontFamily: 'monospace' }} />
              <div style={{ fontSize: 10, color: '#64748b', marginTop: 4 }}>系统自动生成. 您可以改, 也可以重新生成. 用户首次登录后建议立即修改.</div>
            </div>

            {error && <div style={{ padding: 8, background: '#fef2f2', color: '#dc2626', borderRadius: 4, fontSize: 12, marginBottom: 12 }}>{error}</div>}

            <button onClick={handleSubmit} disabled={loading || !email.trim() || !name.trim() || password.length < 6}
              style={{ width: '100%', padding: 10, borderRadius: 4, border: 'none',
                background: (loading || !email.trim() || !name.trim() || password.length < 6) ? '#cbd5e1' : '#2563eb',
                color: '#fff', fontSize: 13, fontWeight: 700,
                cursor: (loading || !email.trim() || !name.trim() || password.length < 6) ? 'not-allowed' : 'pointer' }}>
              {loading ? '创建中...' : '创建用户'}
            </button>
          </>
        ) : (
          <>
            <div style={{ padding: 12, background: '#f0fdf4', borderRadius: 4, marginBottom: 12 }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: '#059669', marginBottom: 8 }}>✓ 用户已创建!</div>
              <div style={{ fontSize: 12, color: '#166534', marginBottom: 8 }}>请把以下信息通过 微信/钉钉 发给同事:</div>
              <div style={{ background: '#fff', padding: 12, borderRadius: 4, border: '1px solid #bbf7d0', fontSize: 12, fontFamily: 'monospace' }}>
                <div>登录地址: <b>{window.location.origin}/login</b></div>
                <div>邮箱: <b>{created.email}</b></div>
                <div>临时密码: <b style={{ color: '#dc2626' }}>{created.password}</b></div>
                <div>角色: <b>{ROLES.find((r) => r.value === created.role)?.label}</b></div>
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button onClick={copyToClipboard} style={{ flex: 1, padding: 10, borderRadius: 4, border: '1px solid #2563eb', background: copied ? '#dbeafe' : '#fff', color: '#2563eb', fontSize: 13, fontWeight: 700, cursor: 'pointer' }}>
                {copied ? '✓ 已复制' : '📋 复制邀请信息'}
              </button>
              <button onClick={() => {
                // 重置准备邀请下一个
                setCreated(null); setEmail(''); setName(''); setRole('operator'); setPassword(genPassword()); setError('');
              }} style={{ flex: 1, padding: 10, borderRadius: 4, border: '1px solid #cbd5e1', background: '#fff', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>
                ➕ 继续邀请
              </button>
              <button onClick={onClose} style={{ flex: 1, padding: 10, borderRadius: 4, border: 'none', background: '#2563eb', color: '#fff', fontSize: 13, fontWeight: 700, cursor: 'pointer' }}>
                完成
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
