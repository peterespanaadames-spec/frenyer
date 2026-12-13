import { useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { MonitorSmartphone, ShoppingBasket } from 'lucide-react';
import { getBusinessProfile } from '../lib/businessProfile';
import { getMobileVersion, routeForVersion, setMobileVersion } from '../lib/mobileExperience';
import '../modules/mobile2/mobile2.css';

/**
 * Pantalla de entrada del móvil: el usuario elige entre la versión actual
 * (Móvil 1) y la nueva (Móvil 2). La elección se recuerda en el navegador.
 *
 * Es una ruta pública: si aún no hay sesión, el guard de la versión elegida
 * envía al inicio de sesión y, al entrar, se abre esa misma versión.
 */
export function MobileEntryPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const business = getBusinessProfile();
  const remembered = getMobileVersion();

  // Si llega con ?go=movil2 (por ejemplo desde un enlace), entra directo.
  useEffect(() => {
    const requested = searchParams.get('go');
    if (requested === 'movil2' || requested === 'movil1') {
      setMobileVersion(requested);
      navigate(routeForVersion(requested), { replace: true });
    }
  }, [navigate, searchParams]);

  const choose = (version: 'movil1' | 'movil2') => {
    setMobileVersion(version);
    navigate(routeForVersion(version));
  };

  return (
    <div className="m2-app m2-entry">
      <div className="m2-entry__brand">
        <span className="m2-entry__logo">
          {business.businessName}
          <span className="m2-entry__dot" aria-hidden="true" />
        </span>
        <p className="m2-meta">Elige cómo quieres ver tu bodega en el teléfono</p>
      </div>

      <div className="m2-entry__options">
        <button
          type="button"
          className="m2-option"
          onClick={() => choose('movil1')}
          aria-label="Ingresar a la versión Móvil 1"
        >
          <span className="m2-option__icon" aria-hidden="true">
            <MonitorSmartphone size={24} strokeWidth={2.2} />
          </span>
          <span className="m2-option__text">
            <span className="m2-option__title">Versión Móvil 1</span>
            <span className="m2-option__sub">
              La que usas hoy: panel completo de ventas, inventario, cuentas y finanzas.
            </span>
          </span>
        </button>

        <button
          type="button"
          className="m2-option m2-option--accent"
          onClick={() => choose('movil2')}
          aria-label="Ingresar a la versión Móvil 2"
        >
          <span className="m2-option__icon" aria-hidden="true">
            <ShoppingBasket size={24} strokeWidth={2.2} />
          </span>
          <span className="m2-option__text">
            <span className="m2-option__title">Versión Móvil 2</span>
            <span className="m2-option__sub">
              Botones grandes: vender, fiados, mercancía, cuentas, gastos y ganancia.
            </span>
          </span>
        </button>
      </div>

      {remembered ? (
        <p className="m2-entry__note">
          Tu última elección fue {remembered === 'movil2' ? 'Móvil 2' : 'Móvil 1'}. Puedes cambiarla aquí
          cuando quieras.
        </p>
      ) : (
        <p className="m2-entry__note">
          Ambas versiones usan los mismos datos de tu bodega. Puedes cambiar de versión cuando quieras.
        </p>
      )}

      <button
        type="button"
        className="m2-btn m2-btn--quiet"
        onClick={() => navigate('/', { replace: true })}
      >
        Volver al inicio
      </button>
    </div>
  );
}
