import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import Login from './pages/Login';
import Workspace from './pages/Workspace';
import GerpSettings from './pages/GerpSettings';
import UsersManagement from './pages/UsersManagement';
import AuditLogs from './pages/AuditLogs';
import WarehousesManagement from './pages/WarehousesManagement';
import DepartmentsManagement from './pages/DepartmentsManagement';
import CronStatus from './pages/CronStatus';
import ShipmentTemplates from './pages/ShipmentTemplates';
import ShipmentTracking from './pages/ShipmentTracking';
import SkuBaseInfoManagement from './pages/SkuBaseInfoManagement';
import ShipmentInstructions from './pages/ShipmentInstructions';
import BanyanBatchInventory from './pages/BanyanBatchInventory';
import { useNavigate } from 'react-router-dom';
import TopBar from './components/TopBar';

function ProtectedRoute({ children }) {
  const token = localStorage.getItem('jwt_token');
  if (!token) return <Navigate to="/login" replace />;
  return (
    <>
      <TopBar />
      {children}
    </>
  );
}

function ShipmentTrackingPage() {
  const navigate = useNavigate();
  return <ShipmentTracking onBack={() => navigate('/workspace')} />;
}

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="/workspace" element={<ProtectedRoute><Workspace /></ProtectedRoute>} />
        <Route path="/shipments" element={<ProtectedRoute><ShipmentTrackingPage /></ProtectedRoute>} />
        <Route path="/settings/gerp" element={<ProtectedRoute><GerpSettings /></ProtectedRoute>} />
        <Route path="/settings/users" element={<ProtectedRoute><UsersManagement /></ProtectedRoute>} />
        <Route path="/settings/audit-logs" element={<ProtectedRoute><AuditLogs /></ProtectedRoute>} />
        <Route path="/settings/warehouses" element={<ProtectedRoute><WarehousesManagement /></ProtectedRoute>} />
        <Route path="/settings/departments" element={<ProtectedRoute><DepartmentsManagement /></ProtectedRoute>} />
        <Route path="/settings/cron" element={<ProtectedRoute><CronStatus /></ProtectedRoute>} />
        <Route path="/settings/shipment-templates" element={<ProtectedRoute><ShipmentTemplates /></ProtectedRoute>} />
        <Route path="/settings/sku-base-info" element={<ProtectedRoute><SkuBaseInfoManagement /></ProtectedRoute>} />
        <Route path="/shipment-instructions" element={<ProtectedRoute><ShipmentInstructions /></ProtectedRoute>} />
        <Route path="/settings/banyan-batch-inventory" element={<ProtectedRoute><BanyanBatchInventory /></ProtectedRoute>} />
        <Route path="*" element={<Navigate to="/workspace" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
