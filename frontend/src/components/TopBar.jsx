import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import ChangePasswordModal from './ChangePasswordModal';

export default function TopBar() {
  const navigate = useNavigate();
  const user = JSON.parse(localStorage.getItem('user') || '{}');
  const tenant = JSON.parse(localStorage.getItem('tenant') || '{}');
  const [showPwdModal, setShowPwdModal] = useState(false);

  function logout() {
    localStorage.removeItem('jwt_token');
    localStorage.removeItem('user');
    localStorage.removeItem('tenant');
    navigate('/login');
  }

  const roleLabel = { admin: '管理员', supervisor: '主管', operator: '运营员', superadmin: '超管' }[user.role] || user.role;
  const roleColor = { admin: '#dc2626', supervisor: '#d97706', operator: '#2563eb', superadmin: '#7c3aed' }[user.role] || '#64748b';
  const isAdmin = user.role === 'admin' || user.role === 'superadmin';

  return (
    <>
      <div style={{ background: '#1e293b', color: '#fff', padding: '8px 16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <span style={{ fontSize: 16, cursor: 'pointer' }} onClick={() => navigate('/workspace')} title="返回工作台">📦</span>
          <span style={{ fontWeight: 700, cursor: 'pointer' }} onClick={() => navigate('/workspace')}>FBA备货协同工作台</span>
          <span style={{ color: '#94a3b8' }}>|</span>
          <span style={{ color: '#cbd5e1' }}>{tenant.name}</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          {isAdmin && (
            <>
              <button onClick={() => navigate('/settings/gerp')} style={{ padding: '3px 10px', background: 'transparent', color: '#fff', border: '1px solid #475569', borderRadius: 3, fontSize: 11, cursor: 'pointer' }} title="G+ ERP集成">
                🔗 G+设置
              </button>
              <button onClick={() => navigate('/settings/users')} style={{ padding: '3px 10px', background: 'transparent', color: '#fff', border: '1px solid #475569', borderRadius: 3, fontSize: 11, cursor: 'pointer' }} title="用户权限管理">
                👥 用户管理
              </button>
              <button onClick={() => navigate('/settings/warehouses')} style={{ padding: '3px 10px', background: 'transparent', color: '#fff', border: '1px solid #475569', borderRadius: 3, fontSize: 11, cursor: 'pointer' }} title="仓库分类">
                🏬 仓库分类
              </button>
              <button onClick={() => navigate('/settings/departments')} style={{ padding: '3px 10px', background: 'transparent', color: '#fff', border: '1px solid #475569', borderRadius: 3, fontSize: 11, cursor: 'pointer' }} title="部门管理">
                🏢 部门
              </button>
              <button onClick={() => navigate('/settings/cron')} style={{ padding: '3px 10px', background: 'transparent', color: '#fff', border: '1px solid #475569', borderRadius: 3, fontSize: 11, cursor: 'pointer' }} title="定时任务状态">
                ⏰ 定时
              </button>
              <button onClick={() => navigate('/settings/shipment-templates')} style={{ padding: '3px 10px', background: 'transparent', color: '#fff', border: '1px solid #475569', borderRadius: 3, fontSize: 11, cursor: 'pointer' }} title="发货指令模板">
                📄 模板
              </button>
              <button onClick={() => navigate('/settings/sku-base-info')} style={{ padding: '3px 10px', background: 'transparent', color: '#fff', border: '1px solid #475569', borderRadius: 3, fontSize: 11, cursor: 'pointer' }} title="SKU基础信息(装量/采购价/箱重/箱体积)">
                📦 SKU资料
              </button>
              <button onClick={() => navigate('/settings/banyan-batch-inventory')} style={{ padding: '3px 10px', background: '#16a34a', color: '#fff', border: '1px solid #15803d', borderRadius: 3, fontSize: 11, cursor: 'pointer', fontWeight: 600 }} title="大榕树批次号库存 (每次发货前上传)">
                🌳 大榕树库存
              </button>
            </>
          )}
          {/* 发货指令 - 所有角色可见 */}
          <button onClick={() => navigate('/shipment-instructions')} style={{ padding: '3px 10px', background: '#3b82f6', color: '#fff', border: '1px solid #2563eb', borderRadius: 3, fontSize: 11, cursor: 'pointer', fontWeight: 600 }} title="发货指令归档 (上传亚马逊CSV+PDF, 自动拆分PDF + 生成xlsx)">
            📋 发货指令
          </button>
          {isAdmin && (
            <></>
          )}
          <button onClick={() => setShowPwdModal(true)} style={{ padding: '3px 10px', background: 'transparent', color: '#fff', border: '1px solid #475569', borderRadius: 3, fontSize: 11, cursor: 'pointer' }} title="修改密码">
            🔑 改密码
          </button>
          <span style={{ padding: '2px 8px', background: roleColor + '40', color: '#fff', borderRadius: 3, fontSize: 10, fontWeight: 700 }}>
            {roleLabel}
          </span>
          <span style={{ color: '#cbd5e1' }}>{user.name}</span>
          <button onClick={logout} style={{ padding: '4px 10px', background: 'transparent', color: '#fff', border: '1px solid #475569', borderRadius: 3, fontSize: 11, cursor: 'pointer' }}>
            退出
          </button>
        </div>
      </div>
      {showPwdModal && <ChangePasswordModal onClose={() => setShowPwdModal(false)} />}
    </>
  );
}
