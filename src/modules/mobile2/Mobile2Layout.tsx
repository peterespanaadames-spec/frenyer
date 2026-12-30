import { useCallback, useEffect, useState } from 'react';
import { Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { House, LogOut, Package, Receipt, ShoppingCart, Wallet } from 'lucide-react';
import { getActiveExchangeRate, setActiveExchangeRate } from '../../lib/currency';
import { getMobileVersion, useIsPhoneViewport } from '../../lib/mobileExperience';
import { authenticatedFetch } from '../../lib/supabase/api';
import { ProtectedRoute } from '../../components/auth/ProtectedRoute';
import { useAuth } from '../../context/AuthContext';
import { SyncStatusBadge } from '../../components/ui/SyncStatusBadge';
import { M2Sheet, M2Toast, formatBs, useToast } from './ui';
import './mobile2.css';

interface NavItem {
  label: string;
  to: string;
  icon: typeof House;
  isActive: (pathname: string) => boolean;
}

/**
 * Envoltura de la ruta: solo se activa en pantallas de hasta 767 px y exige
 * sesión interna, igual que el panel. En escritorio devuelve al panel normal.
 */
export function Mobile2Shell() {
  const isPhone = useIsPhoneViewport();
  // Si la persona ya entró por Móvil 2, girar el teléfono no debe expulsarla
  // a la versión web o tablet: la elección manda sobre la orientación.
  const enteredMobile2 = getMobileVersion() === 'movil2';
  if (!isPhone && !enteredMobile2) {
    return <Navigate to="/dashboard" replace />;
  }
  return (
    <ProtectedRoute>
      <Mobile2Layout />
    </ProtectedRoute>
  );
}

const NAV_ITEMS: NavItem[] = [
  { label: 'Home', to: '/movil2', icon: House, isActive: (p) => p === '/movil2' || p === '/movil2/' },
  { label: 'Vender', to: '/movil2/vender', icon: ShoppingCart, isActive: (p) => p.startsWith('/movil2/vender') },
  { label: 'MERCANCIA', to: '/movil2/mercancia', icon: Package, isActive: (p) => p.startsWith('/movil2/mercancia') },
  { label: 'Fiaos', to: '/movil2/cuentas/cobrar', icon: Receipt, isActive: (p) => p.startsWith('/movil2/cuentas/cobrar') || p.startsWith('/movil2/cuentas/anticipos') },
  { label: 'Gastos', to: '/movil2/gastos', icon: Wallet, isActive: (p) => p.startsWith('/movil2/gastos') }
];

export function Mobile2Layout() {
  const navigate = useNavigate();
  const location = useLocation();
  const { signOut } = useAuth();
  const { message, show } = useToast();

  const [rate, setRate] = useState<number>(() => getActiveExchangeRate());
  const [isRateOpen, setIsRateOpen] = useState(false);
  const [rateDraft, setRateDraft] = useState('');
  const [isSavingRate, setIsSavingRate] = useState(false);

  const todayLabel = new Date().toLocaleDateString('es-VE', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric'
  });

  // La tasa efectiva de la organización la determina el servidor (manual del
  // día o BCV). Se consulta con la sesión para respetar el override manual.
  useEffect(() => {
    let active = true;
    authenticatedFetch('/api/bcv/rates')
      .then(async (res) => {
        if (!res.ok) return null;
        return res.json();
      })
      .then((json) => {
        if (!active || !json || json.success === false) return;
        const value =
          Number(json.appliedRate) || Number(json.usdRate) || Number(json.currentRate) || 0;
        if (value > 0) {
          setActiveExchangeRate(value);
          setRate(value);
        }
      })
      .catch(() => {
        // La tasa guardada en el navegador es suficiente.
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const sync = () => setRate(getActiveExchangeRate());
    window.addEventListener('frenyer:rate-changed', sync);
    return () => window.removeEventListener('frenyer:rate-changed', sync);
  }, []);

  const openRateSheet = useCallback(() => {
    setRateDraft(String(rate || ''));
    setIsRateOpen(true);
  }, [rate]);

  const saveRate = async () => {
    const parsed = parseFloat(rateDraft.replace(',', '.'));
    if (!Number.isFinite(parsed) || parsed <= 0) {
      show('Escribe una tasa mayor que cero.');
      return;
    }
    if (isSavingRate) return;
    setIsSavingRate(true);
    try {
      // La tasa manual se guarda en el servidor (aislada por organización);
      // nunca se aplica solo en el navegador.
      const response = await authenticatedFetch('/api/bcv/rates/manual', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rate: parsed })
      });
      const json = await response.json().catch(() => null);
      if (!response.ok || !json?.success) {
        show(json?.error || 'No se pudo guardar la tasa manual.');
        return;
      }
      const certified = json.certifiedRate || {};
      const applied =
        Number(json.appliedRate) ||
        Number(certified.appliedRate) ||
        Number(certified.usdRate) ||
        parsed;
      setActiveExchangeRate(applied);
      setRate(applied);
      localStorage.setItem('frenyer_bcv_rate_source', 'MANUAL');
      setIsRateOpen(false);
      show(json.message || `Tasa actualizada a ${formatBs(applied)} por dólar.`);
    } catch {
      show('No se pudo comunicar con el servidor para guardar la tasa.');
    } finally {
      setIsSavingRate(false);
    }
  };

  const exitSession = async () => {
    await signOut();
    navigate('/', { replace: true });
  };

  // Las pantallas de venta y el recibo ocupan toda la pantalla: llevan sus
  // propios botones de retroceso y salida, así que se oculta el cintillo y el
  // menú inferior.
  const isFullScreen =
    location.pathname.startsWith('/movil2/vender') ||
    location.pathname.startsWith('/movil2/perfil') ||
    location.pathname.startsWith('/movil2/contactos') ||
    location.pathname.startsWith('/movil2/recibo');

  return (
    <div className="m2-app">
      {!isFullScreen ? (
        <header className="m2-topbar">
          <div>
            <span className="m2-topbar__label">Tasa del día</span>
            <p className="m2-topbar__value">{formatBs(rate)}</p>
            <span className="m2-topbar__date">{todayLabel}</span>
          </div>
          <div className="m2-topbar__actions" style={{ flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            <SyncStatusBadge compact />
            <button type="button" className="m2-btn m2-btn--yellow" onClick={openRateSheet}>
              Cambiar tasa
            </button>
            <button
              type="button"
              className="m2-btn m2-btn--danger m2-btn--icon"
              onClick={exitSession}
              aria-label="Salir"
              title="Salir"
            >
              <LogOut size={18} strokeWidth={2.5} aria-hidden="true" />
            </button>
          </div>
        </header>
      ) : null}

      <main className="m2-main">
        <Outlet />
      </main>

      {!isFullScreen ? (
        <nav className="m2-nav" aria-label="Navegación de Móvil 2">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = item.isActive(location.pathname);
            return (
              <button
                key={item.to}
                type="button"
                className={`m2-nav__item${active ? ' is-active' : ''}`}
                aria-current={active ? 'page' : undefined}
                onClick={() => navigate(item.to)}
              >
                <Icon size={20} strokeWidth={2.2} aria-hidden="true" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>
      ) : null}

      {isRateOpen ? (
        <M2Sheet title="Cambiar tasa del día" onClose={() => setIsRateOpen(false)}>
          <label className="m2-field">
            <span className="m2-field__label">Bolívares por dólar</span>
            <input
              className="m2-input"
              type="text"
              inputMode="decimal"
              value={rateDraft}
              onChange={(event) => setRateDraft(event.target.value)}
              placeholder="Ej. 52,40"
              autoFocus
            />
          </label>
          <p className="m2-meta">
            La tasa se aplica a los cobros y a los precios en bolívares de esta bodega.
          </p>
          <button
            type="button"
            className="m2-btn m2-btn--primary m2-btn--block m2-btn--cta"
            onClick={() => void saveRate()}
            disabled={isSavingRate}
          >
            {isSavingRate ? 'Guardando…' : 'Guardar tasa'}
          </button>
        </M2Sheet>
      ) : null}

      <M2Toast message={message} />
    </div>
  );
}
