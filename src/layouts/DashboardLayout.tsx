import { useState, useEffect, useRef } from 'react';
import { useNavigate, Outlet } from 'react-router-dom';
import { Menu, Sparkles, RefreshCw, Edit3, AlertCircle, ArrowUpRight, Check, X, Store, LogOut } from 'lucide-react';
import { Sidebar } from '../components/ui/Sidebar';
import { MobileHeader } from '../components/mobile/MobileHeader';
import { MobileBottomNav } from '../components/mobile/MobileBottomNav';
import { MobileMoreSheet } from '../components/mobile/MobileMoreSheet';
import { ManualBcvRateModal } from '../components/modals/ManualBcvRateModal';
import { OrganizationSelector } from '../components/ui/OrganizationSelector';
import { SyncStatusBadge } from '../components/ui/SyncStatusBadge';
import { getActiveExchangeRate, setActiveExchangeRate, isFutureExchangeRate } from '../lib/currency';
import { getBusinessProfile, BusinessProfile, refreshBusinessProfileFromServer, getStoreSlug } from '../lib/businessProfile';
import { useAuth } from '../context/AuthContext';
import { InactivityLock } from '../components/auth/InactivityLock';
import { isInternalRole, defaultPermissionsForRole } from '../lib/auth/roles';
import { authenticatedFetch, withSessionInit } from '../lib/supabase/api';

export function DashboardLayout() {
  const navigate = useNavigate();
  const [bcvRate, setBcvRate] = useState(() => getActiveExchangeRate());
  const [isFuture, setIsFuture] = useState(() => isFutureExchangeRate());
  const [rateSource, setRateSource] = useState(() => localStorage.getItem('frenyer_bcv_rate_source') || 'BCV');
  const rateSourceRef = useRef(rateSource);
  rateSourceRef.current = rateSource;
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isManualModalOpen, setIsManualModalOpen] = useState(false);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [isMoreSheetOpen, setIsMoreSheetOpen] = useState(false);

  const { signOut, profile: authProfile, userOrganizations, activeOrganizationId, isLoading: isAuthLoading } = useAuth();

  // Business Profile State (Nombre del negocio, RIF, etc.)
  const [businessProfile, setBusinessProfile] = useState<BusinessProfile>(() => getBusinessProfile(activeOrganizationId));

  useEffect(() => {
    const handleProfileSync = () => {
      setBusinessProfile(getBusinessProfile(activeOrganizationId));
    };
    window.addEventListener('frenyer:business-profile-updated', handleProfileSync);
    window.addEventListener('storage', handleProfileSync);
    return () => {
      window.removeEventListener('frenyer:business-profile-updated', handleProfileSync);
      window.removeEventListener('storage', handleProfileSync);
    };
  }, [activeOrganizationId]);

  useEffect(() => {
    setBusinessProfile(getBusinessProfile(activeOrganizationId));
    refreshBusinessProfileFromServer(activeOrganizationId).then((p) => setBusinessProfile(p)).catch(() => {});
  }, [activeOrganizationId]);

  // Estado de la sesion activa: solo se usa para el guard de rol
  useEffect(() => {
    // Mientras AuthContext resuelve el bootstrap no se duplica /api/auth/session.
    if (isAuthLoading) return;

    const guardRole = async () => {
      // Si AuthContext ya trae el perfil, se usa directamente sin otra consulta HTTP.
      if (authProfile) {
        const profileRole = (authProfile.role || '').trim().toLowerCase();
        if (isInternalRole(profileRole)) {
          localStorage.setItem('frenyer_user_role', authProfile.role);
          return;
        }
        if (profileRole === 'cliente' || profileRole === 'customer') {
          localStorage.setItem('frenyer_user_role', 'cliente');
          navigate('/', { replace: true });
          return;
        }
      }

      // La sesión vive en el servidor: se consulta por HTTP con credenciales
      let sessionUser: { email?: string; name?: string; id?: string; user_metadata?: { role?: string } } | null = null;
      let sessionRole = '';
      let sessionPermissions: string[] | null = null;
      try {
        const sessionRes = await fetch('/api/auth/session', withSessionInit());
        if (sessionRes.ok) {
          const sessionJson = await sessionRes.json();
          sessionUser = sessionJson?.data?.user || null;
          sessionRole = (sessionJson?.data?.role || '').toLowerCase();
          if (Array.isArray(sessionJson?.data?.permissions) && sessionJson.data.permissions.length > 0) {
            sessionPermissions = sessionJson.data.permissions;
          }
        }
      } catch {
        return;
      }

      if (sessionRole && isInternalRole(sessionRole)) {
        localStorage.setItem('frenyer_user_role', sessionRole);
      } else if (sessionRole === 'cliente') {
        localStorage.setItem('frenyer_user_role', 'cliente');
        navigate('/', { replace: true });
        return;
      }

      if (sessionUser) {
        const metaRole = (sessionUser.user_metadata?.role || '').toLowerCase();
        if (metaRole === 'cliente' || metaRole === 'customer') {
          if (!isInternalRole(sessionRole)) {
            localStorage.setItem('frenyer_user_role', 'cliente');
            navigate('/', { replace: true });
            return;
          }
        }

        const effectiveName = sessionUser.name || sessionUser.email?.split('@')[0] || 'Usuario';
        const effectiveRole = sessionRole || 'Admin';
        const effectivePermissions = sessionPermissions || defaultPermissionsForRole(effectiveRole);
        const names = effectiveName.trim().split(/\s+/);
        const initials = names.length >= 2 ? `${names[0][0]}${names[1][0]}`.toUpperCase() : names[0].slice(0, 2).toUpperCase();
        const config = {
          id: sessionUser.id,
          name: effectiveName,
          email: sessionUser.email || '',
          role: effectiveRole,
          title: 'Personal Asociado',
          active: true,
          initials,
          permissions: effectivePermissions
        };
        localStorage.setItem('frenyer_active_user', JSON.stringify(config));
        localStorage.setItem('frenyer_user_permissions', JSON.stringify(config.permissions));
        localStorage.setItem('frenyer_user_role', config.role);
      }
    };
    guardRole();
  }, [navigate, signOut, authProfile, isAuthLoading]);

  // Proposed Rate Notification Banner
  const [proposedRate, setProposedRate] = useState<{
    newRate: number;
    currentRate: number;
    difference: number;
    percentDiff: number;
    isFuture: boolean;
    valueDate: string;
    source: string;
  } | null>(null);

  // Fetch certified rate from backend server on load (con sesión para conocer
  // la tasa manual de la organización y la tasa BCV vigente).
  const fetchBackendRate = async (forceRefresh = false) => {
    setIsRefreshing(true);
    try {
      const res = await authenticatedFetch(`/api/bcv/rates${forceRefresh ? '?refresh=true' : ''}`);
      if (!res.ok) {
        throw new Error(`No se pudo consultar la tasa BCV (HTTP ${res.status}).`);
      }
      const data = await res.json();
      const chosenRate = Number(data.appliedRate ?? data.usdRate ?? data.currentRate);
      if (!Number.isFinite(chosenRate) || chosenRate <= 0) {
        throw new Error('El servicio BCV no devolvió una tasa válida.');
      }
      const isManual = data.isManual === true || data.source === 'MANUAL';
      const bcvRate = Number(data.bcvRate ?? (isManual ? 0 : chosenRate));
      const source = isManual ? 'MANUAL' : String(data.source || 'BCV_DIRECT');

      setBcvRate(chosenRate);
      setIsFuture(Boolean(data.isFutureApplied));
      setRateSource(source);
      localStorage.setItem('frenyer_bcv_is_future', data.isFutureApplied ? 'true' : 'false');
      localStorage.setItem('frenyer_bcv_rate_source', source);
      if (data.valueDate) {
        localStorage.setItem('frenyer_bcv_rate_date', data.valueDate);
      }
      setActiveExchangeRate(chosenRate);

      // Si hay tasa manual vigente y difiere de la tasa BCV, se avisa para
      // que el administrador pueda quitarla y volver a la tasa oficial.
      if (isManual && bcvRate > 0 && Math.abs(bcvRate - chosenRate) > 0.0001) {
        const diff = bcvRate - chosenRate;
        const pct = chosenRate > 0 ? (diff / chosenRate) * 100 : 0;
        setProposedRate({
          newRate: bcvRate,
          currentRate: chosenRate,
          difference: diff,
          percentDiff: pct,
          isFuture: Boolean(data.bcvIsFutureApplied),
          valueDate: data.bcvValueDate || data.valueDate || '',
          source: String(data.bcvSource || 'BCV_DIRECT')
        });
      } else {
        setProposedRate(null);
      }
    } catch (error) {
      console.error('No se pudo actualizar la tasa BCV:', error);
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleApplyProposedRate = async () => {
    if (!proposedRate) return;
    try {
      const res = await authenticatedFetch('/api/bcv/rates/manual', { method: 'DELETE' });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || 'No se pudo quitar la tasa manual.');
      }
      const applied = Number(data.appliedRate ?? data.certifiedRate ?? data.rate);
      if (!(applied > 0)) {
        setProposedRate(null);
        await fetchBackendRate(true);
        return;
      }
      const source = String(data.source || 'BCV_DIRECT');
      const isFut = Boolean(proposedRate.isFuture);
      setBcvRate(applied);
      setIsFuture(isFut);
      setRateSource(source);
      localStorage.setItem('frenyer_bcv_is_future', isFut ? 'true' : 'false');
      localStorage.setItem('frenyer_bcv_rate_source', source);
      if (proposedRate.valueDate) {
        localStorage.setItem('frenyer_bcv_rate_date', proposedRate.valueDate);
      }
      setActiveExchangeRate(applied);
      setProposedRate(null);
    } catch (error) {
      console.error('No se pudo quitar la tasa manual:', error);
    }
  };

  const handleKeepCurrentRate = () => {
    setProposedRate(null);
  };

  useEffect(() => {
    fetchBackendRate();

    // Refrescar la tasa cada 30 minutos y al volver a la pestaña: un POS
    // abierto todo el día no debe registrar la tasa de la mañana por la tarde.
    const RATE_REFRESH_MS = 30 * 60 * 1000;
    const refreshRate = () => {
      void fetchBackendRate();
    };
    const intervalId = window.setInterval(refreshRate, RATE_REFRESH_MS);
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') refreshRate();
    };
    document.addEventListener('visibilitychange', handleVisibility);

    const handleRateEvent = (e: Event) => {
      const customEvent = e as CustomEvent<{ rate: number; isFutureRate?: boolean; source?: string }>;
      if (customEvent.detail?.rate) {
        setBcvRate(customEvent.detail.rate);
      }
      if (typeof customEvent.detail?.isFutureRate === 'boolean') {
        setIsFuture(customEvent.detail.isFutureRate);
      }
      if (customEvent.detail?.source) {
        setRateSource(customEvent.detail.source);
      }
    };

    window.addEventListener('frenyer:rate-changed', handleRateEvent);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('frenyer:rate-changed', handleRateEvent);
    };
  }, []);

  return (
    <div className="shell">
      {isMobileMenuOpen && (
        <button
          type="button"
          className="mobile-sidebar-backdrop"
          aria-label="Cerrar menú"
          onClick={() => setIsMobileMenuOpen(false)}
        />
      )}
      <Sidebar
        isMobileOpen={isMobileMenuOpen}
        onNavigate={() => setIsMobileMenuOpen(false)}
      />
      <main className="main" style={{ position: 'relative' }}>
        <MobileHeader />
        <header className="topbar">
          <button
            type="button"
            className="mobile-menu"
            aria-label={isMobileMenuOpen ? 'Cerrar menú' : 'Abrir menú'}
            aria-expanded={isMobileMenuOpen}
            onClick={() => setIsMobileMenuOpen((open) => !open)}
          >
            {isMobileMenuOpen ? <X size={20} /> : <Menu size={20} />}
          </button>


          {/* Right Header Area with BCV Pill & Actions */}
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginLeft: 'auto' }}>

            {/* Live BCV Exchange Rate Pill (Cashea Yellow Highlight Pill) */}
            <div
              onClick={() => setIsManualModalOpen(true)}
              title="Haga clic para modificar la tasa de cambio"
              className="topbar-bcv-pill"
              style={{
                display: 'flex',
                alignItems: 'center',
                background: '#FFF275',
                border: '1px solid #FDF06F',
                borderRadius: 9999,
                padding: '6px 14px',
                fontSize: 13,
                fontWeight: 800,
                color: '#1F2937',
                cursor: 'pointer',
                transition: 'all 0.15s ease',
                userSelect: 'none'
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.background = '#FDF06F';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background = '#FFF275';
              }}
            >
              Bs. {bcvRate.toFixed(2)}
            </div>

            <button
              type="button"
              onClick={() => {
                const activeOrg = userOrganizations.find(o => o.isActive) || userOrganizations.find(o => o.id === activeOrganizationId) || userOrganizations[0];
                const slug = getStoreSlug(activeOrg?.slug);
                navigate(`/tienda/${slug}`);
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '6px 14px',
                borderRadius: 9999,
                border: '1px solid #CBD5E1',
                background: '#FFFFFF',
                color: '#111827',
                fontSize: 12.5,
                fontWeight: 800,
                cursor: 'pointer',
                transition: 'all 0.15s ease'
              }}
              title="Abrir Tienda Online (Catálogo público)"
            >
              <Store size={14} color="#111827" strokeWidth={2.4} />{' '}
              <span className="topbar-store-label">Tienda Online</span>
            </button>

            <SyncStatusBadge />

            {/* Selector de organización activa (solo usuarios con acceso a varias organizaciones) */}
            <OrganizationSelector />

            {/* Botón Cerrar Sesión */}
            <button
              type="button"
              onClick={async () => {
                await signOut();
                navigate('/', { replace: true });
              }}
              title="Cerrar sesión"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
                height: 34,
                padding: '0 14px',
                borderRadius: 9999,
                border: '1px solid var(--danger)',
                background: 'var(--danger)',
                color: '#FFFFFF',
                fontSize: 12.5,
                fontWeight: 800,
                cursor: 'pointer',
                boxShadow: '0 2px 6px rgba(220, 38, 38, 0.28)',
                transition: 'all 0.15s ease'
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.background = '#B91C1C';
                e.currentTarget.style.borderColor = '#B91C1C';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background = 'var(--danger)';
                e.currentTarget.style.borderColor = 'var(--danger)';
              }}
            >
              <LogOut size={15} strokeWidth={2.4} />
              <span>Salir</span>
            </button>
          </div>
        </header>

        {/* Aviso de Actualización de Tasa Propuesta por BCV */}
        {proposedRate && (
          <div
            style={{
              margin: '12px 18px 0',
              padding: '12px 18px',
              background: 'linear-gradient(135deg, #eff6ff 0%, #dbeafe 100%)',
              border: '1px solid #93c5fd',
              borderRadius: 10,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 16,
              flexWrap: 'wrap',
              boxShadow: '0 2px 8px rgba(59,130,246,0.08)'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <div
                style={{
                  width: 38,
                  height: 38,
                  borderRadius: 8,
                  background: '#2563EB',
                  color: '#fff',
                  display: 'grid',
                  placeItems: 'center',
                  flexShrink: 0
                }}
              >
                <AlertCircle size={20} />
              </div>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <b style={{ fontSize: 13, color: '#1e3a8a' }}>
                    La tasa manual vigente difiere de la tasa BCV
                  </b>
                  {proposedRate.isFuture && (
                    <span
                      style={{
                        background: '#fef3c7',
                        color: '#92400e',
                        border: '1px solid #fde68a',
                        padding: '1px 6px',
                        borderRadius: 4,
                        fontSize: 10,
                        fontWeight: 800
                      }}
                    >
                      TASA FUTURA (16:00 / Fecha: {proposedRate.valueDate})
                    </span>
                  )}
                </div>
                <div style={{ fontSize: 12, color: '#334155', marginTop: 3 }}>
                  Tasa actual en uso: <b>Bs. {proposedRate.currentRate.toFixed(4)}</b> → Nueva tasa oficial:{' '}
                  <b style={{ color: '#1d4ed8' }}>Bs. {proposedRate.newRate.toFixed(4)}</b> (Variación:{' '}
                  <span style={{ fontWeight: 700, color: proposedRate.difference >= 0 ? '#15803d' : '#b91c1c' }}>
                    {proposedRate.difference >= 0 ? '+' : ''}{proposedRate.difference.toFixed(4)} (
                    {proposedRate.percentDiff >= 0 ? '+' : ''}{proposedRate.percentDiff.toFixed(2)}%)
                  </span>)
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <button
                onClick={handleKeepCurrentRate}
                style={{
                  padding: '6px 14px',
                  borderRadius: 6,
                  border: '1px solid #94a3b8',
                  background: '#fff',
                  color: '#475569',
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer'
                }}
              >
                Mantener actual
              </button>
              <button
                onClick={handleApplyProposedRate}
                style={{
                  padding: '6px 16px',
                  borderRadius: 6,
                  border: 'none',
                  background: 'var(--brand-600)',
                  color: '#fff',
                  fontSize: 12,
                  fontWeight: 800,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  boxShadow: '0 2px 6px rgba(45, 46, 50,0.3)'
                }}
              >
                <Check size={14} /> Actualizar tasa
              </button>
            </div>
          </div>
        )}

        <Outlet />

        <MobileBottomNav onMore={() => setIsMoreSheetOpen(true)} />
        <MobileMoreSheet
          open={isMoreSheetOpen}
          onClose={() => setIsMoreSheetOpen(false)}
          permissions={(() => {
            try {
              const s = localStorage.getItem('frenyer_user_permissions');
              if (s) {
                const p = JSON.parse(s);
                if (Array.isArray(p)) return p;
              }
            } catch {}
            return ['ventas', 'inventario', 'finanzas', 'reportes', 'usuarios'];
          })()}
        />

        {/* Alma Copilot: oculto temporalmente (el módulo y la ruta /alma siguen disponibles) */}
        {false && (
          <button
            className="alma-fab"
            onClick={() => navigate('/alma')}
            title="Preguntar a Alma AI"
          >
            <Sparkles size={24} />
          </button>
        )}
      </main>

      {/* Manual BCV Rate Modal */}
      <ManualBcvRateModal
        isOpen={isManualModalOpen}
        onClose={() => setIsManualModalOpen(false)}
        currentRate={bcvRate}
        isManual={rateSource === 'MANUAL'}
        onRateUpdated={(newRate, future, src) => {
          setBcvRate(newRate);
          setIsFuture(future);
          setRateSource(src);
        }}
      />
      {/* Bloqueo por inactividad (8 min) */}
      <InactivityLock />
    </div>
  );
}
