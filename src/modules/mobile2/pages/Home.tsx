import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Calculator,
  Package,
  Receipt,
  ShoppingCart,
  TrendingUp,
  Wallet
} from 'lucide-react';
import { authenticatedFetch } from '../../../lib/supabase/api';
import { getActiveExchangeRate } from '../../../lib/currency';
import { getBusinessProfile } from '../../../lib/businessProfile';
import { M2Error, M2Loading, formatBs, formatUsd } from '../ui';

interface Summary {
  salesUsd: number;
  monthlyProfit: number;
  receivableDueUsd: number;
  receivableDueCount: number;
  stockUnits: number;
  lowStockProductsCount: number;
}

export function Mobile2Home() {
  const navigate = useNavigate();
  const [summary, setSummary] = useState<Summary | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const rate = getActiveExchangeRate();
  const business = getBusinessProfile();

  useEffect(() => {
    let active = true;
    const load = async () => {
      setIsLoading(true);
      setError(null);
      try {
        const res = await authenticatedFetch(`/api/dashboard/summary?rate=${encodeURIComponent(String(rate))}`);
        const json = await res.json().catch(() => null);
        if (!active) return;
        if (!res.ok || !json?.success) {
          setError(json?.error || 'No se pudo cargar el resumen de la bodega.');
          setSummary(null);
          return;
        }
        const data = json.data || json;
        setSummary({
          salesUsd: Number(data.salesUsd) || 0,
          monthlyProfit: Number(data.monthlyProfit) || 0,
          receivableDueUsd: Number(data.receivableDueUsd) || 0,
          receivableDueCount: Number(data.receivableDueCount) || 0,
          stockUnits: Number(data.stockUnits) || 0,
          lowStockProductsCount: Number(data.lowStockProductsCount) || 0
        });
      } catch {
        if (active) setError('No se pudo cargar el resumen de la bodega.');
      } finally {
        if (active) setIsLoading(false);
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [rate]);

  return (
    <div className="m2-screen">
      <div>
        <p className="m2-section-title">Mi bodega</p>
        <h1 style={{ fontFamily: 'var(--m2-font)', fontSize: 24, fontWeight: 700, lineHeight: 1.2 }}>
          {business.businessName}
        </h1>
        <p className="m2-meta">
          {new Date().toLocaleDateString('es-VE', {
            weekday: 'long',
            day: 'numeric',
            month: 'long'
          })}
        </p>
      </div>

      {error ? <M2Error message={error} /> : null}
      {isLoading && !summary ? <M2Loading label="Cargando tu bodega…" /> : null}

      {summary ? (
        <div className="m2-grid-2">
          <div className="m2-stat">
            <span className="m2-stat__label">Ventas 7 días</span>
            <span className="m2-stat__value">{formatUsd(summary.salesUsd)}</span>
            <span className="m2-stat__hint">{formatBs(summary.salesUsd * rate)}</span>
          </div>
          <div className="m2-stat">
            <span className="m2-stat__label">Por cobrar</span>
            <span className="m2-stat__value m2-tone-down">{formatUsd(summary.receivableDueUsd)}</span>
            <span className="m2-stat__hint">
              {summary.receivableDueCount === 1 ? '1 fiado' : `${summary.receivableDueCount} fiados`}
            </span>
          </div>
          <div className="m2-stat">
            <span className="m2-stat__label">Utilidad del mes</span>
            <span className="m2-stat__value">
              {formatUsd(summary.monthlyProfit)}
            </span>
            <span className="m2-stat__hint">{formatBs(summary.monthlyProfit * rate)}</span>
          </div>
          <div className="m2-stat">
            <span className="m2-stat__label">Mercancía</span>
            <span className="m2-stat__value">{summary.stockUnits.toLocaleString('es-VE')}</span>
            <span className="m2-stat__hint">
              {summary.lowStockProductsCount === 1
                ? '1 producto bajo mínimo'
                : `${summary.lowStockProductsCount} bajo mínimo`}
            </span>
          </div>
        </div>
      ) : null}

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

        <button type="button" className="m2-action" onClick={() => navigate('/movil2/cuentas')}>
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
    </div>
  );
}
