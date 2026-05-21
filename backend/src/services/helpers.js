// 工作台核心算法 - 共享辅助函数
// 从 frontend/src/pages/Workspace.jsx 抽取
// 保持 1:1 行为一致 - 不改逻辑 仅搬位置

export function nn(v) {
  const x = Number(v);
  if (isNaN(x) || v === '' || v == null) return 0;
  return Math.max(0, Math.round(x));
}

export function nnf(v) {
  const x = Number(v);
  return isNaN(x) || v === '' || v == null ? 0 : x;
}

export function ss(v) {
  return v == null ? '' : String(v).trim();
}

export function today() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

export function addD(b, d) {
  return new Date(new Date(b).getTime() + Math.round(d) * 86400000);
}

export function fmtD(d) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

export function diffD(a, b) {
  return Math.round((new Date(b) - new Date(a)) / 86400000);
}

// 业务市场判定 (跟前端一致)
export function isUSMarket(r) {
  if (!r) return false;
  const mk = (r.marketplace || '').toUpperCase();
  if (mk === 'US') return true;
  if (['CA', 'MX', 'UK', 'GB', 'DE', 'FR', 'IT', 'ES', 'JP', 'AE', 'SA'].includes(mk)) return false;
  const countries = r.apiCountries || [];
  if (countries.length === 1 && countries[0] === 'US') return true;
  if (countries.indexOf('US') >= 0) return true;
  return false;
}

export function isDirectFBAMarket(r) {
  if (!r) return false;
  const mk = (r.marketplace || '').toUpperCase();
  if (['CA', 'MX', 'UK', 'GB', 'DE', 'FR', 'IT', 'ES', 'AE', 'SA', 'JP', 'AU'].includes(mk)) return true;
  return false;
}
