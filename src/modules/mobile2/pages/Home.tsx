import { useNavigate } from 'react-router-dom';
import {
  Calculator,
  FileText,
  Package,
  Receipt,
  ShoppingCart,
  TrendingUp,
  User,
  Users,
  Wallet
} from 'lucide-react';

export function Mobile2Home() {
  const navigate = useNavigate();

  return (
    <div className="m2-screen">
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

        <button
          type="button"
          className="m2-action m2-action--white"
          onClick={() => navigate('/movil2/contactos')}
        >
          <span className="m2-action__icon">
            <Users size={30} strokeWidth={2.2} aria-hidden="true" />
          </span>
          <span>Gestión de contacto</span>
        </button>
      </nav>

      <div className="m2-actions-pair">
        <button type="button" className="m2-action m2-action--red" onClick={() => navigate('/movil2/gastos')}>
          <span className="m2-action__icon">
            <Wallet size={22} strokeWidth={2.2} aria-hidden="true" />
          </span>
          <span>Gastos</span>
        </button>
        <button type="button" className="m2-action m2-action--green" onClick={() => navigate('/movil2/ganancia')}>
          <span className="m2-action__icon">
            <TrendingUp size={22} strokeWidth={2.2} aria-hidden="true" />
          </span>
          <span>Ganó o perdió</span>
        </button>
      </div>

      <div className="m2-actions-pair">
        <button
          type="button"
          className="m2-action m2-action--white m2-action--report"
          onClick={() => navigate('/movil2/ventas', { state: { from: '/movil2' } })}
        >
          <span className="m2-action__icon">
            <FileText size={22} strokeWidth={2.2} aria-hidden="true" />
          </span>
          <span>Reporte de Venta</span>
        </button>
        <button
          type="button"
          className="m2-action"
          onClick={() => navigate('/movil2/perfil')}
        >
          <span className="m2-action__icon">
            <User size={22} strokeWidth={2.2} aria-hidden="true" />
          </span>
          <span>Perfil</span>
        </button>
      </div>
    </div>
  );
}
