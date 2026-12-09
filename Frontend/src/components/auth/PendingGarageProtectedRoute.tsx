import React from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { useAuth } from '../../hooks/useAuth';

interface PendingGarageProtectedRouteProps {
  children?: React.ReactNode;
}

/**
 * Route guard dedicated to /garage/verification-pending.
 * Allows ONLY authenticated garage accounts whose accreditation status is "pending".
 * Redirects unauthenticated visitors, Owners, Admins, active Garages, and suspended Garages
 * to their appropriate routes.
 */
export const PendingGarageProtectedRoute: React.FC<PendingGarageProtectedRouteProps> = ({
  children,
}) => {
  const { user, isAuthenticated, isLoading } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return (
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          minHeight: '60vh',
          gap: '12px',
          color: '#0056A2',
        }}
      >
        <Loader2 size={36} style={{ animation: 'spin 1s linear infinite' }} />
        <span style={{ fontSize: '14px', fontWeight: 600, color: '#64748B' }}>
          Verifying workshop accreditation status...
        </span>
      </div>
    );
  }

  if (!isAuthenticated || !user) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  if (user.role === 'owner') {
    return <Navigate to="/vehicles" replace />;
  }

  if (user.role === 'admin') {
    return <Navigate to="/admin/dashboard" replace />;
  }

  if (user.role !== 'garage') {
    return <Navigate to="/login" replace />;
  }

  if (user.status === 'active') {
    return <Navigate to="/garage/dashboard" replace />;
  }

  if (user.status === 'suspended') {
    return <Navigate to="/garage/dashboard" replace />;
  }

  if (user.status !== 'pending') {
    return <Navigate to="/login" replace />;
  }

  return children ? <>{children}</> : <Outlet />;
};

export default PendingGarageProtectedRoute;
