import { useNavigate } from 'react-router-dom';
import { ArrowLeftRight, LogOut, MonitorSmartphone, RefreshCw } from 'lucide-react';
import { useAuth } from '../../../context/AuthContext';
import { getActiveExchangeRate } from '../../../lib/currency';
import { getBusinessProfile } from '../../../lib/businessProfile';
import { setMobileVersion } from '../../../lib/mobileExperience';
import { formatBs } from '../ui';

export function Mobile2Account() {
  const navigate = useNavigate();
  const { profile, signOut } = useAuth();
  const business = getBusinessProfile();
  const rate = getActiveExchangeRate();

  const goToMobile1 = () => {
    setMobileVersion('movil1');
    navigate('/dashboard');
  };

  const chooseAgain = () => {
    navigate('/movil');
  };

  const logOut = async () => {
    await signOut();
    navigate('/', { replace: true });
  };

  return (
    <div className="m2-screen">
      <h1 className="m2-page-title">Mi cuenta</h1>

      <div className="m2-card m2-card--strong">
        <span className="m2-section-title">Bodega</span>
        <p style={{ fontFamily: 'var(--m2-font)', fontSize: 22, fontWeight: 700, marginTop: 2 }}>
          {business.businessName}
        </p>
        <p className="m2-meta">
          {profile?.name || 'Usuario'} · {profile?.role || 'Sin rol'}
        </p>
        <div className="m2-inline" style={{ marginTop: 12 }}>
          <span className="m2-meta">Tasa del día</span>
          <span className="m2-amount m2-amount--md">{formatBs(rate)}</span>
        </div>
      </div>

      <div className="m2-stack">
        <button type="button" className="m2-btn m2-btn--block" onClick={goToMobile1}>
          <ArrowLeftRight size={18} aria-hidden="true" />
          Ir a Móvil 1
        </button>

        <button type="button" className="m2-btn m2-btn--block" onClick={chooseAgain}>
          <MonitorSmartphone size={18} aria-hidden="true" />
          Elegir versión al entrar
        </button>

        <button type="button" className="m2-btn m2-btn--block" onClick={() => window.location.reload()}>
          <RefreshCw size={18} aria-hidden="true" />
          Actualizar datos
        </button>

        <button type="button" className="m2-btn m2-btn--danger m2-btn--block" onClick={logOut}>
          <LogOut size={18} aria-hidden="true" />
          Cerrar sesión
        </button>
      </div>

      <p className="m2-meta">
        Estás usando la versión Móvil 2 de Frenyer. Los datos son los mismos de tu bodega:
        ventas, mercancía, cuentas y gastos se guardan en el mismo sistema.
      </p>
    </div>
  );
}
