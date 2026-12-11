import React from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { isInternalRole } from '../../lib/auth/roles';

interface ProtectedRouteProps {
  children: React.ReactNode;
  allowedRoles?: string[];
}

export function ProtectedRoute({ children, allowedRoles }: ProtectedRouteProps) {
  const { user, role, isLoading } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return (
      <div className="auth-loading-screen">
        <div className="auth-loading-card">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 9 }}>
            <span
              style={{
                fontSize: 32,
                fontWeight: 800,
                color: '#1F2C5B',
                letterSpacing: '-0.02em',
                lineHeight: 1
              }}
            >
              Frenyer
            </span>
            <span
              style={{
                width: 11,
                height: 11,
                borderRadius: '50%',
                background: '#F2C330',
                display: 'inline-block',
                marginTop: -8
              }}
            />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, fontSize: 13, color: 'var(--muted)' }}>
            <span style={{ width: 8, height: 8, borderRadius: '50%', background: 'var(--brand-500)', display: 'inline-block' }} />
            <span>Verificando credenciales de acceso...</span>
          </div>
        </div>
      </div>
    );
  }

  // Solo la sesión verificada por el servidor (AuthContext) decide el acceso:
  // nunca un valor de localStorage, que el usuario puede editar.
  const effectiveRole = (role || user?.user_metadata?.role || '').toLowerCase();

  if (!user) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  // El panel administrativo es solo para usuarios internos; los clientes van a la tienda.
  if (!isInternalRole(effectiveRole)) {
    return <Navigate to="/login" replace />;
  }

  if (allowedRoles && allowedRoles.length > 0) {
    const isAllowed = allowedRoles.some((r) => r.toLowerCase() === effectiveRole);
    if (!isAllowed) {
      return <Navigate to="/login" replace />;
    }
  }

  return <>{children}</>;
}
