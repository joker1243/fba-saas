import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.jsx';

// 注: 关闭 StrictMode 提升大量数据时的性能
// (StrictMode 会双重渲染开发环境, 3000+SKU时影响明显)
ReactDOM.createRoot(document.getElementById('root')).render(<App />);
