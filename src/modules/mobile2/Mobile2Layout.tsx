import { useCallback, useEffect, useState } from 'react';
import { Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { Calculator, House, ShoppingCart, Store } from 'lucide-react';
import { getActiveExchangeRate, setActiveExchangeRate } from '../../lib/currency';
import { isMobileViewport } from '../../lib/mobileExperience';
import { ProtectedRoute } from '../../components/auth/ProtectedRoute';
import { M2Sheet, M2Toast, formatBs, useToast } from './ui';
import './mobile2.css';

interface NavItem {
  label: string;
  to: string;
  icon: typeof House;
  isActive: (pathname: string) => boolean;
}

/** Sigue el ancho de la ventana para apagar Móvil 2 al pasar de 767 px. */
function usePhoneViewport(): boolean {
  const [isPhone, setIsPhone] = useState(() => isMobileViewport());

  useEffect(() => {
    let query: MediaQueryList | null = null;
    try {
      query = window.matchMedia('(max-width: 767px)');
    } catch {
      query = null;
    }
    if (!query) return;
    const sync = () => setIsPhone(query!.matches);
    sync();
    query.addEventListener('change', sync);
    return () => query!.removeEventListener('change', sync);
  }, []);

  return isPhone;
}

/**
 * Envoltura de la ruta: solo se activa en pantallas de hasta 767 px y exige
 * sesión interna, igual que el panel. En escritorio devuelve al panel normal.
 */
export function Mobile2Shell() {
  const isPhone = usePhoneViewport();
  if (!isPhone) {
    return <Navigate to="/dashboard" replace />;
  }
  return (
    <ProtectedRoute>
      <Mobile2Layout />
    </ProtectedRoute>
  );
}

const NAV_ITEMS: NavItem[] = [
  { label: 'Inicio', to: '/movil2', icon: House, isActive: (p) => p === '/movil2' || p === '/movil2/' },
  { label: 'Vender', to: '/movil2/vender', icon: ShoppingCart, isActive: (p) => p.startsWith('/movil2/vender') },
  { label: 'Cuentas', to: '/movil2/cuentas', icon: Calculator, isActive: (p) => p.startsWith('/movil2/cuentas') },
  { label: 'Cuenta', to: '/movil2/cuenta', icon: Store, isActive: (p) => p.startsWith('/movil2/cuenta') }
];

export function Mobile2Layout() {
  const navigate = useNavigate();
  const location = useLocation();
  const { message, show } = useToast();

  const [rate, setRate] = useState<number>(() => getActiveExchangeRate());
  const [isRateOpen, setIsRateOpen] = useState(false);
  const [rateDraft, setRateDraft] = useState('');

  const todayLabel = new Date().toLocaleDateString('es-VE', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric'
  });

  // La tasa se refresca al abrir, igual que hace el POS actual.
  useEffect(() => {
    let active = true;
    fetch('/api/bcv/rates')
      .then((res) => res.json())
      .then((json) => {
        if (!active) return;
        const value =
          Number(json?.appliedRate) || Number(json?.usdRate) || Number(json?.currentRate) || 0;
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

  const saveRate = () => {
    const parsed = parseFloat(rateDraft.replace(',', '.'));
    if (!Number.isFinite(parsed) || parsed <= 0) {
      show('Escribe una tasa mayor que cero.');
      return;
    }
    setActiveExchangeRate(parsed);
    setRate(parsed);
    setIsRateOpen(false);
    show(`Tasa actualizada a ${formatBs(parsed)} por dólar.`);
  };

  return (
    <div className="m2-app">
      <header className="m2-topbar">
        <div>
          <span className="m2-topbar__label">Tasa del día</span>
          <p className="m2-topbar__value">{formatBs(rate)}</p>
          <span className="m2-topbar__date">{todayLabel}</span>
        </div>
        <button type="button" className="m2-btn m2-btn--yellow" onClick={openRateSheet}>
          Cambiar tasa
        </button>
      </header>

      <main className="m2-main">
        <Outlet />
      </main>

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
          <button type="button" className="m2-btn m2-btn--primary m2-btn--block m2-btn--cta" onClick={saveRate}>
            Guardar tasa
          </button>
        </M2Sheet>
      ) : null}

      <M2Toast message={message} />
    </div>
  );
}
