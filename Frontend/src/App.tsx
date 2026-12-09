import React from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import AuthProvider from './context/AuthContext';
import OwnerProtectedRoute from './components/auth/OwnerProtectedRoute';
import GarageProtectedRoute from './components/auth/GarageProtectedRoute';
import PendingGarageProtectedRoute from './components/auth/PendingGarageProtectedRoute';
import HomePage from './pages/home/HomePage';
import LoginPage from './pages/auth/LoginPage';
import RegisterPage from './pages/auth/RegisterPage';
import ForgotPasswordPage from './pages/auth/ForgotPasswordPage';
import VerifyCodePage from './pages/auth/VerifyCodePage';
import ResetPasswordPage from './pages/auth/ResetPasswordPage';
import MyVehiclesPage from './pages/vehicles/MyVehiclesPage';
import AddVehiclePage from './pages/vehicles/AddVehiclePage';
import ViewVehiclePage from './pages/vehicles/ViewVehiclePage';
import TransferVehiclePage from './pages/vehicles/TransferVehiclePage';
import VehicleDocumentsPage from './pages/vehicles/VehicleDocumentsPage';
import ProfilePage from './pages/profile/ProfilePage';
import EditProfilePage from './pages/profile/EditProfilePage';
import ServiceHistoryPage from './pages/services/ServiceHistoryPage';
import NotificationsPage from './pages/notifications/NotificationsPage';
import CreateNotificationPage from './pages/notifications/CreateNotificationPage';
import NotificationSettingsPage from './pages/notifications/NotificationSettingsPage';
import ExpenseTrackingPage from './pages/expenses/ExpenseTrackingPage';
import SecureLinkSharingPage from './pages/sharing/SecureLinkSharingPage';
import QRCodeSharingPage from './pages/sharing/QRCodeSharingPage';
import AccessPermissionManagementPage from './pages/sharing/AccessPermissionManagementPage';
import AccessGrantedDetailsPage from './pages/sharing/AccessGrantedDetailsPage';
import ConfigureAccessPermissionsPage from './pages/sharing/ConfigureAccessPermissionsPage';
import BuyerSharedRecordViewPage from './pages/sharing/BuyerSharedRecordViewPage';
import GarageDashboardPage from './pages/garage/GarageDashboardPage';
import GarageVehiclesPage from './pages/garage/GarageVehiclesPage';
import GarageVehicleDetailsPage from './pages/garage/GarageVehicleDetailsPage';
import GarageServiceRecordsPage from './pages/garage/GarageServiceRecordsPage';
import GarageDocumentsPage from './pages/garage/GarageDocumentsPage';
import GarageSharingPage from './pages/garage/GarageSharingPage';
import GarageAuditTrailPage from './pages/garage/GarageAuditTrailPage';
import GarageAddExpensePage from './pages/garage/GarageAddExpensePage';
import GarageProfilePage from './pages/garage/GarageProfilePage';
import GarageNotificationsPage from './pages/garage/GarageNotificationsPage';
import AddMaintenanceRecordPage from './pages/garage/AddMaintenanceRecordPage';
import GenerateQuotationPage from './pages/garage/GenerateQuotationPage';
import InvoiceGeneratorPage from './pages/garage/InvoiceGeneratorPage';
import GarageVerificationPendingPage from './pages/garage/GarageVerificationPendingPage';
import AdminProtectedRoute from './components/auth/AdminProtectedRoute';
import AdminDashboardPage from './pages/admin/AdminDashboardPage';
import AdminUserManagementPage from './pages/admin/AdminUserManagementPage';
import AdminGarageVerificationPage from './pages/admin/AdminGarageVerificationPage';
import AdminGarageDetailsPage from './pages/admin/AdminGarageDetailsPage';
import AdminNotificationsPage from './pages/admin/AdminNotificationsPage';
import './App.css';

export const App: React.FC = () => {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          {/* Core Landing & Overview (Public) */}
          <Route path="/" element={<HomePage />} />
          <Route path="/dashboard" element={<Navigate to="/" replace />} />

          {/* Authentication & Password Recovery Flow (Public) */}
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />
          <Route path="/forgot-password" element={<ForgotPasswordPage />} />
          <Route path="/verify-code" element={<VerifyCodePage />} />
          <Route path="/reset-password" element={<ResetPasswordPage />} />

          {/* Buyer / Public Shared Record View — Protected Passports & Verification (BR-05, BR-06, BR-07 Public) */}
          <Route path="/buyer-qr" element={<BuyerSharedRecordViewPage />} />
          <Route path="/shared/vehicle/:token" element={<BuyerSharedRecordViewPage />} />
          <Route path="/shared/:token" element={<BuyerSharedRecordViewPage />} />
          <Route path="/verify/qr" element={<BuyerSharedRecordViewPage />} />

          {/* Garage Accreditation Review Screen (Pending Garage Only) */}
          <Route element={<PendingGarageProtectedRoute />}>
            <Route path="/garage/verification-pending" element={<GarageVerificationPendingPage />} />
          </Route>

          {/* Vehicle Owner Workspace (OwnerProtectedRoute Guarded) */}
          <Route element={<OwnerProtectedRoute />}>
            {/* Vehicle Digital Passport — Phase 2E View Flow */}
            <Route path="/vehicles" element={<MyVehiclesPage />} />
            <Route path="/vehicles/:id" element={<ViewVehiclePage />} />
            <Route path="/vehicles/:id/transfer" element={<TransferVehiclePage />} />
            <Route path="/vehicles/transfer" element={<TransferVehiclePage />} />
            <Route path="/vehicles/:id/documents" element={<VehicleDocumentsPage />} />
            <Route path="/vehicles/add" element={<AddVehiclePage />} />

            {/* Maintenance & Service Records History */}
            <Route path="/service-history" element={<ServiceHistoryPage />} />
            <Route path="/services" element={<ServiceHistoryPage />} />

            {/* Notifications */}
            <Route path="/notifications" element={<NotificationsPage />} />
            <Route path="/notifications/create" element={<CreateNotificationPage />} />
            <Route path="/notifications/settings" element={<NotificationSettingsPage />} />

            {/* Expense Tracking */}
            <Route path="/expenses" element={<ExpenseTrackingPage />} />

            {/* Secure Link Sharing — BR-05 */}
            <Route path="/sharing/secure-link" element={<SecureLinkSharingPage />} />

            {/* QR Code Sharing — BR-06 */}
            <Route path="/sharing/qr" element={<QRCodeSharingPage />} />

            {/* Access Permission Management — BR-06 */}
            <Route path="/sharing/permissions" element={<AccessPermissionManagementPage />} />
            <Route path="/sharing/permissions/granted" element={<AccessGrantedDetailsPage />} />

            {/* Data Protection / Configure Access Permissions */}
            <Route path="/sharing/protection" element={<ConfigureAccessPermissionsPage />} />

            {/* Profile Management */}
            <Route path="/profile" element={<ProfilePage />} />
            <Route path="/profile/edit" element={<EditProfilePage />} />
          </Route>

          {/* Verified Garage Service Management Workspace (GarageProtectedRoute Guarded) */}
          <Route element={<GarageProtectedRoute />}>
            <Route path="/garage/dashboard" element={<GarageDashboardPage />} />
            <Route path="/garage/vehicles" element={<GarageVehiclesPage />} />
            <Route path="/garage/vehicles/:id" element={<GarageVehicleDetailsPage />} />
            <Route path="/garage/service-records" element={<GarageServiceRecordsPage />} />
            <Route path="/garage/maintenance/new" element={<AddMaintenanceRecordPage />} />
            <Route path="/garage/services/new" element={<Navigate to="/garage/maintenance/new" replace />} />
            <Route path="/garage/quotations" element={<GenerateQuotationPage />} />
            <Route path="/garage/invoices" element={<InvoiceGeneratorPage />} />
            <Route path="/garage/documents" element={<GarageDocumentsPage />} />
            <Route path="/garage/sharing" element={<GarageSharingPage />} />
            <Route path="/garage/audit" element={<GarageAuditTrailPage />} />
            <Route path="/garage/profile" element={<GarageProfilePage />} />
            <Route path="/garage/expenses/new" element={<GarageAddExpensePage />} />
            <Route path="/garage/notifications" element={<GarageNotificationsPage />} />
            <Route path="/garage" element={<Navigate to="/garage/dashboard" replace />} />
          </Route>

          {/* System Administrator Console (AdminProtectedRoute Guarded) */}
          <Route element={<AdminProtectedRoute />}>
            <Route path="/admin/dashboard" element={<AdminDashboardPage />} />
            <Route path="/admin/users" element={<AdminUserManagementPage />} />
            <Route path="/admin/garages" element={<AdminGarageVerificationPage />} />
            <Route path="/admin/garages/:id" element={<AdminGarageDetailsPage />} />
            <Route path="/admin/notifications" element={<AdminNotificationsPage />} />
            <Route path="/admin" element={<Navigate to="/admin/dashboard" replace />} />
          </Route>

          {/* Fallback */}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
};

export default App;
