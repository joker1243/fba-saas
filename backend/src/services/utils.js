// 工具函数 - 从前端 amazon-workflow.jsx 顶部迁移
// 这些是parser/simulate的基础依赖
// 注: 函数行为与前端完全一致, 避免业务结果差异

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

export function todayStr() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

export function addD(base, days) {
  return new Date(new Date(base).getTime() + Math.round(days) * 86400000);
}

export function fmtD(d) {
  const x = new Date(d);
  return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0');
}

export function diffD(a, b) {
  return Math.round((new Date(b) - new Date(a)) / 86400000);
}

// parseDate 在前端parser.js里有自己的实现, 这里不重复

// 海外仓固定槽位
export const OW_NAMES = ['BP', '猩猩', '未半', '大榕树', '九方'];
