// G+ ERP 凭证设置页 - 仅管理员可见
// 管理员保存 appId + appKey 后, 系统自动管理 accessToken (一天过期自动刷新)
import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../api/client';

export default function GerpSettings() {
  const navigate = useNavigate();
  const user = JSON.parse(localStorage.getItem('user') || '{}');
  const [config, setConfig] = useState(null);
  const [appId, setAppId] = useState('');
  const [appKey, setAppKey] = useState('');
  const [showUpdateForm, setShowUpdateForm] = useState(false); // 已配置时 默认折叠
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  
  // 仅管理员能进
  useEffect(() => {
    if (user.role !== 'admin' && user.role !== 'superadmin') {
      navigate('/workspace');
      return;
    }
    loadConfig();
  }, []);

  async function loadConfig() {
    try {
      const { data } = await api.get('/jiajia/config');
      setConfig(data);
    } catch (e) {
      setError('加载配置失败: ' + (e.response?.data?.error || e.message));
    }
  }

  async function handleSave() {
    if (!appId.trim() || !appKey.trim()) { setError('appId 和 appKey 都要填'); return; }
    setLoading(true); setError(''); setSuccess('');
    try {
      const { data } = await api.post('/jiajia/config', { appId: appId.trim(), appKey: appKey.trim() });
      setSuccess(`✓ 凭证已保存, 下次同步自动用. accessToken 将自动续期至 ${data.expireAt ? new Date(data.expireAt).toLocaleString() : '24小时后'}`);
      setAppId(''); setAppKey('');
      setShowUpdateForm(false); // 保存成功 自动折叠表单
      loadConfig();
    } catch (e) {
      setError('保存失败: ' + (e.response?.data?.error || e.message));
    } finally {
      setLoading(false);
    }
  }

  async function handleDelete() {
    if (!confirm('确定删除已保存的G+凭证吗?')) return;
    setLoading(true); setError(''); setSuccess('');
    try {
      await api.delete('/jiajia/config');
      setSuccess('✓ 凭证已删除');
      loadConfig();
    } catch (e) {
      setError('删除失败: ' + (e.response?.data?.error || e.message));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div style={{ maxWidth: 720, margin: '20px auto', padding: 20 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 16 }}>
        <button onClick={() => navigate('/workspace')} style={{ padding: '4px 10px', borderRadius: 4, border: '1px solid #cbd5e1', background: '#fff', fontSize: 12, cursor: 'pointer' }}>← 返回工作台</button>
        <h2 style={{ fontSize: 18, margin: 0, color: '#1e293b' }}>🔗 G+ ERP 集成设置</h2>
      </div>
      
      <div style={{ background: '#fff', borderRadius: 8, border: '1px solid #e2e8f0', padding: 20, marginBottom: 16 }}>
        <h3 style={{ fontSize: 14, marginTop: 0, color: '#475569' }}>当前状态</h3>
        {config ? (
          <table style={{ width: '100%', fontSize: 13 }}>
            <tbody>
              <tr><td style={{ padding: 6, color: '#64748b', width: 140 }}>App ID</td><td style={{ padding: 6, fontFamily: 'monospace' }}>{config.hasAppId ? config.appIdMasked : <span style={{ color: '#dc2626' }}>未配置</span>}</td></tr>
              <tr><td style={{ padding: 6, color: '#64748b' }}>App Key</td><td style={{ padding: 6, fontFamily: 'monospace' }}>{config.hasAppKey ? '••••••••' : <span style={{ color: '#dc2626' }}>未配置</span>}</td></tr>
              <tr><td style={{ padding: 6, color: '#64748b' }}>accessToken 状态</td><td style={{ padding: 6 }}>{config.hasValidToken ? <span style={{ color: '#059669', fontWeight: 600 }}>✓ 有效, 至 {new Date(config.tokenExpireAt).toLocaleString()} (自动续期, 您无需操作)</span> : <span style={{ color: '#d97706' }}>未生成或已过期 (下次同步会自动刷新)</span>}</td></tr>
            </tbody>
          </table>
        ) : <div style={{ color: '#64748b', fontSize: 12 }}>加载中...</div>}
        
        {config?.hasAppId && (
          <button onClick={handleDelete} disabled={loading} style={{ marginTop: 12, padding: '6px 14px', borderRadius: 4, border: '1px solid #dc2626', background: '#fff', color: '#dc2626', fontSize: 12, cursor: loading ? 'not-allowed' : 'pointer' }}>删除凭证</button>
        )}
      </div>

      <div style={{ background: '#fff', borderRadius: 8, border: '1px solid #e2e8f0', padding: 20 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: config?.hasAppId && !showUpdateForm ? 0 : 12 }}>
          <h3 style={{ fontSize: 14, margin: 0, color: '#475569' }}>{config?.hasAppId ? (showUpdateForm ? '更新凭证 (替换现有)' : '✓ 凭证已配置') : '配置凭证'}</h3>
          {config?.hasAppId && (
            <button onClick={() => { setShowUpdateForm(!showUpdateForm); setAppId(''); setAppKey(''); setError(''); setSuccess(''); }} 
              style={{ padding: '4px 10px', fontSize: 11, border: '1px solid #2563eb', background: showUpdateForm ? '#fff' : '#2563eb08', color: '#2563eb', borderRadius: 4, cursor: 'pointer', fontWeight: 600 }}>
              {showUpdateForm ? '取消' : '🔄 更换凭证'}
            </button>
          )}
        </div>
        
        {/* 已配置 且 没主动展开 - 显示提示信息 而不是表单 */}
        {config?.hasAppId && !showUpdateForm && (
          <div style={{ background: '#dcfce7', padding: 12, borderRadius: 4, fontSize: 12, color: '#166534', marginTop: 12, border: '1px solid #86efac' }}>
            <div>App ID + App Key <b>已保存到数据库</b>, accessToken 会在每次同步时<b>自动刷新</b>。</div>
            <div style={{ marginTop: 4, color: '#64748b', fontSize: 11 }}>仅在 G+开放平台 重置了APP凭证 时才需要 [更换凭证]。</div>
          </div>
        )}
        
        {/* 未配置 或 用户主动展开更新表单 - 显示完整表单 */}
        {(!config?.hasAppId || showUpdateForm) && <>
        <div style={{ background: '#dcfce7', padding: 12, borderRadius: 4, fontSize: 12, color: '#166534', marginBottom: 12, border: '1px solid #86efac' }}>
          <div style={{ fontWeight: 700, marginBottom: 4 }}>💡 凭证自动管理 - admin 一次性配置即可</div>
          <div>· <b>App ID + App Key</b>: G+ 给您企业的<b>永久凭证</b>, 一次性输入, 永远不变(除非您主动重置)</div>
          <div>· <b>accessToken</b>: 24小时有效的临时令牌, 系统<b>自动续期</b>, 您无需操作</div>
          <div>· <b>定时同步</b>: 每天凌晨2点 自动同步G+, 员工早上上班直接看数据</div>
        </div>
        
        <div style={{ background: '#fef3c7', padding: 10, borderRadius: 4, fontSize: 11, color: '#92400e', marginBottom: 12 }}>
          首次配置:<br/>
          1. 登录 <a href="https://open.gerpgo.com/home" target="_blank" rel="noopener" style={{ color: '#0369a1' }}>G+ 开放平台</a><br/>
          2. 在"我的应用"找到 APP ID 和 APP KEY<br/>
          3. 粘贴到下方, 系统会自动验证并保存<br/>
          4. 之后系统全自动, 不需任何手动操作
        </div>
        
        <div style={{ marginBottom: 12 }}>
          <label style={{ display: 'block', fontSize: 12, color: '#475569', marginBottom: 4 }}>App ID</label>
          <input type="text" value={appId} onChange={(e) => setAppId(e.target.value)} placeholder="例如 e64e315efe..." style={{ width: '100%', boxSizing: 'border-box', padding: 8, border: '1px solid #e2e8f0', borderRadius: 4, fontSize: 12, fontFamily: 'monospace' }} />
        </div>
        
        <div style={{ marginBottom: 12 }}>
          <label style={{ display: 'block', fontSize: 12, color: '#475569', marginBottom: 4 }}>App Key (秘钥)</label>
          <input type="password" value={appKey} onChange={(e) => setAppKey(e.target.value)} placeholder="例如 k69f2f229e..." style={{ width: '100%', boxSizing: 'border-box', padding: 8, border: '1px solid #e2e8f0', borderRadius: 4, fontSize: 12, fontFamily: 'monospace' }} />
        </div>
        
        {error && <div style={{ padding: 10, background: '#fef2f2', color: '#dc2626', borderRadius: 4, fontSize: 12, marginBottom: 12 }}>{error}</div>}
        {success && <div style={{ padding: 10, background: '#f0fdf4', color: '#059669', borderRadius: 4, fontSize: 12, marginBottom: 12 }}>{success}</div>}
        
        <button onClick={handleSave} disabled={loading || !appId.trim() || !appKey.trim()} style={{ padding: '8px 18px', borderRadius: 4, border: 'none', background: loading || !appId.trim() || !appKey.trim() ? '#cbd5e1' : '#2563eb', color: '#fff', fontSize: 13, fontWeight: 700, cursor: loading || !appId.trim() || !appKey.trim() ? 'not-allowed' : 'pointer' }}>
          {loading ? '验证中...' : '保存并测试'}
        </button>
        </>}
      </div>

      {/* v0.5.4: SKU 白名单过滤开关 */}
      <div style={{ background: '#fff', borderRadius: 8, padding: 20, marginTop: 16, boxShadow: '0 1px 3px rgba(0,0,0,0.05)' }}>
        <h3 style={{ margin: '0 0 10px 0', fontSize: 14, fontWeight: 700 }}>{'📦 SKU 白名单过滤'}</h3>
        <p style={{ margin: '0 0 10px 0', fontSize: 12, color: '#64748b', lineHeight: 1.5 }}>
          打开后,G+ 同步只保留"<b>SKU 基础信息表</b>"里录入的 SKU。其他 SKU 数据被丢弃。<br/>
          ⚠ 打开前请确保已在「📦 SKU资料」页面录入<b>所有活跃 SKU</b>(只填 SKU 列即可,其他字段可空)。
        </p>
        {config && (
          <div style={{ padding: 10, background: '#f8fafc', borderRadius: 4, marginBottom: 10, fontSize: 12 }}>
            <div>{'当前状态: '}
              <b style={{ color: config.skuFilterEnabled ? '#059669' : '#64748b' }}>
                {config.skuFilterEnabled ? '✓ 已启用过滤' : '— 未启用 (拉全量 SKU)'}
              </b>
            </div>
            <div style={{ marginTop: 4 }}>
              {'SKU 基础信息表共 '}<b style={{ color: '#7c3aed' }}>{config.skuBaseInfoCount}</b>{' 条记录'}
              {config.skuBaseInfoCount === 0 && <span style={{ color: '#dc2626', marginLeft: 6 }}>{'(空 - 打开会被自动跳过)'}</span>}
            </div>
          </div>
        )}
        {config && (
          <button
            onClick={async () => {
              const newEnabled = !config.skuFilterEnabled;
              const warnMsg = newEnabled
                ? `确定启用 SKU 白名单过滤?\n下次 G+ 同步只保留 ${config.skuBaseInfoCount} 个 SKU,其他 SKU 数据会被丢弃。`
                : `确定关闭 SKU 白名单过滤?\n下次 G+ 同步会拉取全部 SKU。`;
              if (!confirm(warnMsg)) return;
              setLoading(true); setError(''); setSuccess('');
              try {
                await api.patch('/jiajia/config/sku-filter', { enabled: newEnabled });
                setSuccess(newEnabled ? '✓ 已启用 SKU 白名单过滤 - 下次同步生效' : '✓ 已关闭过滤 - 下次同步拉全量');
                loadConfig();
              } catch (e) {
                setError('切换失败: ' + (e.response?.data?.error || e.message));
              } finally {
                setLoading(false);
              }
            }}
            disabled={loading || (!config.skuFilterEnabled && config.skuBaseInfoCount === 0)}
            style={{
              padding: '6px 16px', borderRadius: 4, border: 'none',
              background: loading ? '#cbd5e1' : (config.skuFilterEnabled ? '#dc2626' : (config.skuBaseInfoCount === 0 ? '#cbd5e1' : '#059669')),
              color: '#fff', fontSize: 12, fontWeight: 700,
              cursor: loading || (!config.skuFilterEnabled && config.skuBaseInfoCount === 0) ? 'not-allowed' : 'pointer',
            }}
          >
            {loading ? '处理中...' : (config.skuFilterEnabled ? '⊘ 关闭过滤' : '✓ 启用过滤')}
          </button>
        )}
      </div>
    </div>
  );
}
