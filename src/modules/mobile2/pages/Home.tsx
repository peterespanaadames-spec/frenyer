import { useNavigate } from 'react-router-dom';
import {
  Calculator,
  Package,
  Receipt,
  ShoppingCart,
  TrendingUp,
  User,
  Wallet
} from 'lucide-react';
import { getBusinessProfile } from '../../../lib/businessProfile';

export function Mobile2Home() {
  const navigate = useNavigate();
  const business = getBusinessProfile();

  return (
    <div className="m2-screen">
      <div>
        <p className="m2-section-title">LA ÑAPA</p>
        <h1 style={{ fontFamily: 'var(--m2-font)', fontSize: 24, fontWeight: 700, lineHeight: 1.2 }}>
          {business.businessName}
        </h1>
      </div>

      <nav className="m2-stack" aria-label="Acciones de la bodega">
        <button type="button" className="m2-action m2-action--green" onClick={() => navigate('/movil2/vender')}>
          <span className="m2-action__icon">
            <ShoppingCart size={30} strokeWidth={2.2} aria-hidden="true" />
          </span>
          <span>Vender</span>
        </button>

        <button type="button" className="m2-action m2-action--red" onClick={() => navigate('/movil2/fiados')}>
          <span className="m2-action__icon">
            <Receipt size={30} strokeWidth={2.2} aria-hidden="true" />
          </span>
          <span>Fiaos</span>
        </button>

        <button type="button" className="m2-action" onClick={() => navigate('/movil2/mercancia')}>
          <span className="m2-action__icon">
            <Package size={30} strokeWidth={2.2} aria-hidden="true" />
          </span>
          <span>Mercancía</span>
        </button>

        <button type="button" className="m2-action m2-action--dark" onClick={() => navigate('/movil2/cuentas')}>
          <span className="m2-action__icon">
            <Calculator size={30} strokeWidth={2.2} aria-hidden="true" />
          </span>
          <span>Cuentas</span>
        </button>
      </nav>

      <div className="m2-actions-pair">
        <button type="button" className="m2-action" onClick={() => navigate('/movil2/gastos')}>
          <span className="m2-action__icon">
            <Wallet size={22} strokeWidth={2.2} aria-hidden="true" />
          </span>
          <span>Gastos</span>
        </button>
        <button type="button" className="m2-action m2-action--dark" onClick={() => navigate('/movil2/ganancia')}>
          <span className="m2-action__icon">
            <TrendingUp size={22} strokeWidth={2.2} aria-hidden="true" />
          </span>
          <span>Ganó o perdió</span>
        </button>
      </div>

      <button
        type="button"
        className="m2-action m2-action--white"
        onClick={() => navigate('/movil2/perfil')}
      >
        <span className="m2-action__icon">
          <User size={26} strokeWidth={2.2} aria-hidden="true" />
        </span>
        <span>Perfil</span>
      </button>
    </div>
  );
}
