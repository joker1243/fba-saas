import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { authApi } from '../api/client';

export default function Login() {
  const [email, setEmail] = useState('admin@demo.com');
  const [password, setPassword] = useState('demo123');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const navigate = useNavigate();

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const { data } = await authApi.login(email, password);
      localStorage.setItem('jwt_token', data.token);
      localStorage.setItem('user', JSON.stringify(data.user));
      localStorage.setItem('tenant', JSON.stringify(data.tenant));
      navigate('/workspace');
    } catch (err) {
      setError(err.response?.data?.error || '登录失败');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'linear-gradient(135deg, #667eea 0%, #764ba2 100%)' }}>
      <div style={{ background: '#fff', borderRadius: 12, padding: 40, width: 400, boxShadow: '0 20px 60px rgba(0,0,0,0.2)' }}>
        <div style={{ textAlign: 'center', marginBottom: 28 }}>
          <div style={{ fontSize: 36 }}>📦</div>
          <h1 style={{ fontSize: 22, margin: '8px 0 4px', color: '#1e293b' }}>FBA备货协同工作台</h1>
          <p style={{ fontSize: 12, color: '#64748b', margin: 0 }}>多租户 · 三角色 · 智能补货决策</p>
        </div>
        <form onSubmit={handleSubmit}>
          <label style={{ display: 'block', fontSize: 12, color: '#475569', marginBottom: 4 }}>邮箱</label>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            style={{ width: '100%', boxSizing: 'border-box', padding: 10, marginBottom: 12, border: '1px solid #e2e8f0', borderRadius: 6, fontSize: 13, outline: 'none' }}
          />
          <label style={{ display: 'block', fontSize: 12, color: '#475569', marginBottom: 4 }}>密码</label>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            style={{ width: '100%', boxSizing: 'border-box', padding: 10, marginBottom: 16, border: '1px solid #e2e8f0', borderRadius: 6, fontSize: 13, outline: 'none' }}
          />
          {error && (
            <div style={{ padding: '8px 12px', background: '#fef2f2', color: '#dc2626', borderRadius: 5, fontSize: 12, marginBottom: 12 }}>
              {error}
            </div>
          )}
          <button
            type="submit"
            disabled={loading}
            style={{ width: '100%', padding: 11, background: '#2563eb', color: '#fff', border: 'none', borderRadius: 6, fontSize: 14, fontWeight: 700, cursor: loading ? 'not-allowed' : 'pointer', opacity: loading ? 0.6 : 1 }}
          >
            {loading ? '登录中...' : '登录'}
          </button>
        </form>
        <div style={{ marginTop: 18, padding: 10, background: '#f8fafc', borderRadius: 5, fontSize: 11, color: '#64748b' }}>
          <div style={{ fontWeight: 700, marginBottom: 4 }}>测试账号:</div>
          <div>admin@demo.com / demo123 (管理员)</div>
          <div>supervisor@demo.com / demo123 (主管)</div>
          <div>operator@demo.com / demo123 (运营员)</div>
        </div>
      </div>
    </div>
  );
}
