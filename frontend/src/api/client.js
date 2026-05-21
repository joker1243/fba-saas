// API 客户端 - axios 封装 + JWT token 拦截
import axios from 'axios';

// 开发: vite proxy 转 /api → :3001
// 生产: 同源, /api 直接到后端
const api = axios.create({
  baseURL: '/api',
  timeout: 60000,  // 60s 给大数据用
  maxBodyLength: 100 * 1024 * 1024,    // 100MB 上传
  maxContentLength: 100 * 1024 * 1024, // 100MB 下载
});

// 请求拦截器: 自动加 Authorization
api.interceptors.request.use((config) => {
  const token = localStorage.getItem('jwt_token');
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

// 响应拦截器: 401自动跳登录
api.interceptors.response.use(
  (resp) => resp,
  (err) => {
    if (err.response?.status === 401) {
      localStorage.removeItem('jwt_token');
      localStorage.removeItem('user');
      if (window.location.pathname !== '/login') {
        window.location.href = '/login';
      }
    }
    return Promise.reject(err);
  }
);

// === 认证 ===
export const authApi = {
  login: (email, password) => api.post('/auth/login', { email, password }),
  register: (data) => api.post('/auth/register', data),
  me: () => api.get('/auth/me'),
};

// === SKU ===
export const skuApi = {
  list: () => api.get('/skus'),
  get: (id) => api.get(`/skus/${id}`),
  create: (data) => api.post('/skus', data),
  update: (id, data) => api.put(`/skus/${id}`, data),
  remove: (id) => api.delete(`/skus/${id}`),
};

// === 库存 ===
export const inventoryApi = {
  snapshots: () => api.get('/inventory/snapshots'),
  snapshot: (id) => api.get(`/inventory/snapshots/${id}`),
  parse: (fileBase64, snapDate) =>
    api.post('/inventory/parse', { fileBase64, snapDate }),
  upload: (fileBase64, snapDate, source) =>
    api.post('/inventory/upload', { fileBase64, snapDate, source }),
};

// === 积加API ===
export const jiajiaApi = {
  inventory: (params, accessToken) =>
    api.post('/jiajia/inventory', params, {
      headers: accessToken ? { accessToken } : undefined,
    }),
  saveToken: (token) => api.post('/jiajia/token', { token }),
  syncToDb: (skus) => api.post('/jiajia/sync-to-db', { skus }),
  // 拉调拨单 (国内→FBA / 海外仓→FBA / 国内→海外仓 等)
  transfers: (params) => api.post('/jiajia/transfers', params || {}),
  // 拉商品信息列表(销量) - 库存接口的销量字段全是null, 需要这个接口拿
  selling: (params) => api.post('/jiajia/selling', params || {}),
  // 拉销售表现(运营报表) - 含 fbaTurnover/库龄/listingState/广告等丰富指标
  // ⚠ 限流5秒/页 太慢, 已被 fbaInventory V2 覆盖, 改为可选
  salesAnalysis: (params) => api.post('/jiajia/sales-analysis', params || {}),
  // ⭐ FBA库存V2 - 主力销量+周转+库龄数据源 (限流2/秒, 比salesAnalysis快10倍)
  // 含 unitsOrdered7Days/15Days/30Days, inventoryTurnoverDays, invAge8段, listingState, 健康度
  fbaInventory: (params) => api.post('/jiajia/fba-inventory', params || {}),
  // 拉发货单 - 含真实到货日(expectArrivalDate) 替代估算
  shipment: (params) => api.post('/jiajia/shipment', params || {}),
  // v0.5.4: 配置 + 白名单过滤开关
  getConfig: () => api.get('/jiajia/config').then(r => r.data),
  setSkuFilter: (enabled) => api.patch('/jiajia/config/sku-filter', { enabled }).then(r => r.data),
};

// === 月度预测 (用户上传Excel) ===
export const forecastsApi = {
  list: () => api.get('/forecasts'),
  template: (months, skuCodes) => 
    api.post('/forecasts/template', { months, skuCodes: skuCodes || [] }, { responseType: 'blob' }),
  upload: (fileBase64) => api.post('/forecasts/upload', { fileBase64 }),
  clearAll: () => api.delete('/forecasts'),
};

// === 仓库分类 (admin 上传G+导出的"仓库资料"Excel) ===
export const warehousesApi = {
  list: () => api.get('/warehouses'),
  upload: (fileBase64) => api.post('/warehouses/upload', { fileBase64 }),
  updateType: (id, type) => api.put(`/warehouses/${id}`, { type }),
  clearAll: () => api.delete('/warehouses/clear'),
  // 同步G+前先拿分类映射
  classification: () => api.get('/jiajia/warehouse-classification'),
};

// === 用户名→ID 映射 (任何认证用户可调) ===
export const usersApi = {
  jiajiaNameMap: () => api.get('/users/jiajia-name-map'),
};

// === 快照 (其他人登录直接读DB,不用每次同步G+) ===
export const snapshotsApi = {
  latest: () => api.get('/snapshots/latest'),
  // 老路径 - 一次拉全部 (Excel/Manifest 导出 / 兼容用)
  rows: (id) => api.get(`/snapshots/${id}/rows`),
  // ⭐ V2 分页路径 - 优先使用
  // params: { page, pageSize, search, brand, marketplace, ownerName, deptId, sortBy, sortDir, needAux }
  rowsPaged: (id, params = {}) => api.get(`/snapshots/${id}/rows-paged`, { params }),
  save: (rows, source = 'jiajia_api', snapDate) => api.post('/snapshots/save', { rows, source, snapDate }),
};

export const shipmentsApi = {
  list: (params) => api.get('/shipments', { params }).then(r => r.data),
  stats: () => api.get('/shipments/stats').then(r => r.data),
  create: (data) => api.post('/shipments', data).then(r => r.data),
  createBatch: (shipments) => api.post('/shipments/batch', { shipments }).then(r => r.data),
  updatePallet: (id, data) => api.put(`/shipments/${id}/pallet`, data).then(r => r.data),
  update: (id, data) => api.put(`/shipments/${id}`, data).then(r => r.data),
  split: (id, splits) => api.post(`/shipments/${id}/split`, { splits }).then(r => r.data),
  remove: (id) => api.delete(`/shipments/${id}`).then(r => r.data),
};

export const departmentsApi = {
  list: () => api.get('/departments').then(r => r.data),
  create: (data) => api.post('/departments', data).then(r => r.data),
  update: (id, data) => api.put(`/departments/${id}`, data).then(r => r.data),
  remove: (id) => api.delete(`/departments/${id}`).then(r => r.data),
  // 分配用户 + 部门负责人 (G+样)
  assignUsers: (deptId, userIds, leaderUserIds) => api.post(`/departments/${deptId}/users`, { userIds, leaderUserIds }).then(r => r.data),
  // 切换某用户在某部门的负责人状态
  setLeader: (deptId, userId, isLeader) => api.put(`/departments/${deptId}/users/${userId}/leader`, { isLeader }).then(r => r.data),
  setUserDepts: (userId, deptIds) => api.put(`/users/${userId}/departments`, { deptIds }).then(r => r.data),
  getUserDepts: (userId) => api.get(`/users/${userId}/departments`).then(r => r.data),
};

export const cronApi = {
  status: () => api.get('/cron/status').then(r => r.data),
  trigger: () => api.post('/cron/trigger').then(r => r.data),
};

// ============== 工作台后端算法 (阶段 C-1: simulate 后端化) ==============
export const workspaceApi = {
  // 单个 SKU simulate
  simulate: (sku, snapDate, edits, pipe) =>
    api.post('/workspace/simulate', { sku, snapDate, edits, pipe }).then(r => r.data),
  // 批量 SKU simulate (主表用 - 单次拉所有)
  simulateBatch: (skus, snapDate, pipe) =>
    api.post('/workspace/simulate-batch', { skus, snapDate, pipe }).then(r => r.data),
  // 健康检查 - 验证后端 simulate 可用
  health: () => api.get('/workspace/health').then(r => r.data),
};

// ============== 发货模板 ==============
export const shipmentTemplatesApi = {
  list: () => api.get('/shipment-templates').then(r => r.data),
  upload: (data) => api.post('/shipment-templates', data).then(r => r.data),
  remove: (id) => api.delete(`/shipment-templates/${id}`).then(r => r.data),
  download: (id) => api.get(`/shipment-templates/${id}/download`, { responseType: 'blob' }).then(r => r.data),
  render: (warehouseName, rows) => api.post('/shipment-templates/render', { warehouseName, rows }, { responseType: 'blob' }).then(r => r.data),
};

// v0.5.2: SKU 基础信息表 (装量/采购价/箱重/箱体积/尺寸)
export const skuBaseInfoApi = {
  list: (params) => api.get('/sku-base-info', { params }).then(r => r.data),
  get: (sku) => api.get(`/sku-base-info/${encodeURIComponent(sku)}`).then(r => r.data),
  create: (data) => api.post('/sku-base-info', data).then(r => r.data),
  update: (sku, data) => api.patch(`/sku-base-info/${encodeURIComponent(sku)}`, data).then(r => r.data),
  remove: (sku) => api.delete(`/sku-base-info/${encodeURIComponent(sku)}`).then(r => r.data),
  upload: (fileBase64) => api.post('/sku-base-info/upload', { fileBase64 }).then(r => r.data),
  downloadTemplate: () => api.get('/sku-base-info/template/download').then(r => r.data),
  // v0.5.7: 批量删除
  batchDelete: (skus) => api.post('/sku-base-info/batch-delete', { skus }).then(r => r.data),
  clearAll: () => api.delete('/sku-base-info/all/confirm', { data: { confirm: 'DELETE-ALL' } }).then(r => r.data),
};

// v0.7.1: 入库日期手动覆盖 (修改 batch 的预计到货日, 影响补货决策)
export const inboundDateOverrideApi = {
  list: (sku) => api.get('/inbound-date-overrides', { params: sku ? { sku } : {} }).then(r => r.data),
  set: (sku, batchKey, overrideDate, originalDate, note) =>
    api.post('/inbound-date-overrides', { sku, batchKey, overrideDate, originalDate, note }).then(r => r.data),
  remove: (sku, batchKey) =>
    api.delete('/inbound-date-overrides', { data: { sku, batchKey } }).then(r => r.data),
};

// v0.8.0: 发货指令归档
export const shipmentInstructionApi = {
  list: (params) => api.get('/shipment-instructions', { params }).then(r => r.data),
  get: (id) => api.get(`/shipment-instructions/${id}`).then(r => r.data),
  create: (formData) => api.post('/shipment-instructions', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  }).then(r => r.data),
  updateItem: (id, itemId, data) => api.put(`/shipment-instructions/${id}/items/${itemId}`, data).then(r => r.data),
  update: (id, data) => api.put(`/shipment-instructions/${id}`, data).then(r => r.data),
  render: (id) => api.post(`/shipment-instructions/${id}/render`, {}, { responseType: 'blob' }).then(r => r.data),
  confirm: (id) => api.post(`/shipment-instructions/${id}/confirm`).then(r => r.data),
  autoFifo: (id) => api.post(`/shipment-instructions/${id}/auto-fifo`).then(r => r.data),
  batchFill: (id, mappings) => api.post(`/shipment-instructions/${id}/batch-fill`, { mappings }).then(r => r.data),
  clone: (id) => api.post(`/shipment-instructions/${id}/clone`).then(r => r.data),
  remove: (id) => api.delete(`/shipment-instructions/${id}`).then(r => r.data),
  download: (id, kind, params = {}) => api.get(`/shipment-instructions/${id}/download/${kind}`, {
    params, responseType: 'blob',
  }).then(r => r.data),
};

// v0.8.0: 大榕树批次库存
export const banyanBatchInventoryApi = {
  list: (params) => api.get('/banyan-batch-inventory', { params }).then(r => r.data),
  import: (file, warehouseName = '大榕树') => {
    const fd = new FormData();
    fd.append('file', file);
    return api.post('/banyan-batch-inventory/import', fd, {
      params: { warehouseName },
      headers: { 'Content-Type': 'multipart/form-data' },
    }).then(r => r.data);
  },
  update: (id, data) => api.put(`/banyan-batch-inventory/${id}`, data).then(r => r.data),
  remove: (id) => api.delete(`/banyan-batch-inventory/${id}`).then(r => r.data),
};

export default api;
