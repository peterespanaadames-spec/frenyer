import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  CreditCard,
  FileMinus,
  FileText,
  HandCoins,
  Landmark,
  PieChart,
  Receipt
} from 'lucide-react';

interface HubSection {
  to: string;
  label: string;
  icon: typeof Landmark;
  tone: 'green' | 'yellow' | 'red' | 'dark';
}

const SECTIONS: HubSection[] = [
  { to: '/movil2/cuentas/bancos', label: 'Cuentas bancarias', icon: Landmark, tone: 'green' },
  { to: '/movil2/cuentas/metodos-pago', label: 'Métodos de pago', icon: CreditCard, tone: 'dark' },
  { to: '/movil2/cuentas/anticipos', label: 'Anticipo de clientes', icon: HandCoins, tone: 'yellow' },
  { to: '/movil2/cuentas/cobrar', label: 'Fiaos', icon: Receipt, tone: 'red' },
  { to: '/movil2/cuentas/pagar', label: 'Cuentas por pagar', icon: FileMinus, tone: 'dark' },
  { to: '/movil2/cuentas/comprobantes', label: 'Comprobantes', icon: FileText, tone: 'green' },
  { to: '/movil2/cuentas/reporte', label: 'Reporte de cuentas', icon: PieChart, tone: 'yellow' }
];

/** Entrada de la sección Cuentas de Móvil 2: seis accesos con color propio. */
export function Mobile2AccountsHub() {
  const navigate = useNavigate();

  return (
    <div className="m2-accounts">
      <header className="m2-accounts__head">
        <button
          type="button"
          className="m2-editor__back"
          onClick={() => navigate('/movil2')}
          aria-label="Volver al inicio"
        >
          <ArrowLeft size={22} strokeWidth={2.5} />
        </button>
        <h1 className="m2-editor__title">Cuentas</h1>
      </header>

      <div className="m2-accounts__body">
        <div className="m2-hubgrid">
          {SECTIONS.map((section) => {
            const Icon = section.icon;
            return (
              <button
                key={section.to}
                type="button"
                className={`m2-hubcard m2-hubcard--${section.tone}`}
                onClick={() => navigate(section.to)}
              >
                <span className="m2-hubcard__icon">
                  <Icon size={32} strokeWidth={2.1} aria-hidden="true" />
                </span>
                <span className="m2-hubcard__label">{section.label}</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
