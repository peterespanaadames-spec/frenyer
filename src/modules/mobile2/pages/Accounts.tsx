import { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import { getActiveExchangeRate } from '../../../lib/currency';
import {
  isInPeriod,
  loadSalesReport,
  periodLabel,
  roundMoney,
  type M2Sale,
  type Period,
  type SalesReport
} from '../data';
import {
  M2Empty,
  M2Error,
  M2Loading,
  M2PageHead,
  formatBs,
  formatShortDate,
  formatUsd
} from '../ui';

const PERIODS: Period[] = ['day', 'month', 'year'];

export function Mobile2Accounts() {
  const navigate = useNavigate();
  const location = useLocation();
  const rate = getActiveExchangeRate();
  // Retorno a la pantalla desde la que se llegó (p. ej. el reporte de cuentas).
  const backTo = (location.state as { from?: string } | null)?.from || '/movil2';
  const [report, setReport] = useState<SalesReport | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [period, setPeriod] = useState<Period>('day');

  useEffect(() => {
    let active = true;
    const load = async () => {
      setIsLoading(true);
      const result = await loadSalesReport();
      if (!active) return;
      if (result.ok && result.data) {
        setReport(result.data);
        setError(null);
      } else {
        setError(result.error || 'No se pudieron cargar las cuentas.');
      }
      setIsLoading(false);
    };
    void load();
    return () => {
      active = false;
    };
  }, []);

  const periodSales = useMemo<M2Sale[]>(() => {
    if (!report) return [];
    return report.sales.filter(
      (sale) => (!sale.status || sale.status === 'COMPLETADA') && isInPeriod(sale.createdAt, period)
    );
  }, [report, period]);

  const periodTotals = useMemo(() => {
    const total = roundMoney(periodSales.reduce((sum, sale) => sum + sale.totalUsd, 0));
    const credit = roundMoney(
      periodSales.filter((sale) => sale.paymentType === 'CREDITO').reduce((sum, sale) => sum + sale.totalUsd, 0)
    );
    return { total, credit, count: periodSales.length };
  }, [periodSales]);

  const byMethod = useMemo(() => {
    if (!report) return [] as Array<{ method: string; amount: number }>;
    const saleIds = new Set(periodSales.map((sale) => sale.id));
    const map = new Map<string, number>();
    for (const payment of report.payments) {
      const belongs =
        payment.saleId && saleIds.has(payment.saleId)
          ? true
          : !payment.saleId && isInPeriod(payment.createdAt, period);
      if (!belongs) continue;
      const key = payment.method || 'Efectivo';
      map.set(key, (map.get(key) || 0) + payment.amountUsd);
    }
    return Array.from(map.entries())
      .map(([method, amount]) => ({ method, amount: roundMoney(amount) }))
      .sort((a, b) => b.amount - a.amount);
  }, [report, periodSales, period]);

  const latestSales = useMemo(() => periodSales.slice(0, 12), [periodSales]);

  return (
    <div className="m2-screen">
      <M2PageHead title="Ventas" onBack={() => navigate(backTo)} />

      <div className="m2-tabs">
        {PERIODS.map((option) => (
          <button
            key={option}
            type="button"
            className={`m2-tab${period === option ? ' is-active' : ''}`}
            onClick={() => setPeriod(option)}
          >
            {periodLabel(option)}
          </button>
        ))}
      </div>

      {error ? <M2Error message={error} /> : null}
      {isLoading ? <M2Loading label="Cargando cuentas..." /> : null}

      {!isLoading ? (
        <>
          <div className="m2-card m2-card--strong">
            <span className="m2-section-title">Total vendido</span>
            <p className="m2-amount m2-amount--xl">{formatBs(periodTotals.total * rate)}</p>
            <p className="m2-meta">
              Equivale a {formatUsd(periodTotals.total)} ·{' '}
              {periodTotals.count === 1 ? '1 venta' : `${periodTotals.count} ventas`}
            </p>
          </div>

          <div>
            <p className="m2-section-title" style={{ marginBottom: 8 }}>
              ¿Cómo pagaron?
            </p>
            {byMethod.length === 0 ? (
              <div className="m2-card">
                <p className="m2-meta">Sin cobros registrados en este periodo.</p>
              </div>
            ) : (
              <div className="m2-card">
                <div className="m2-list">
                  {byMethod.map((entry) => (
                    <div key={entry.method} className="m2-row">
                      <div className="m2-row__main">
                        <div className="m2-row__title">{entry.method}</div>
                        <div className="m2-row__sub">{formatBs(entry.amount * rate)}</div>
                      </div>
                      <div className="m2-row__value">{formatUsd(entry.amount)}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="m2-grid-2">
            <div className="m2-stat">
              <span className="m2-stat__label">Fiado del periodo</span>
              <span className="m2-stat__value m2-tone-down">{formatUsd(periodTotals.credit)}</span>
              <span className="m2-stat__hint">{formatBs(periodTotals.credit * rate)}</span>
            </div>
            <div className="m2-stat">
              <span className="m2-stat__label">Tasa usada</span>
              <span className="m2-stat__value">{formatBs(rate)}</span>
              <span className="m2-stat__hint">Por dólar</span>
            </div>
          </div>

          <div>
            <p className="m2-section-title" style={{ marginBottom: 8 }}>
              Últimas ventas
            </p>
            {latestSales.length === 0 ? (
              <M2Empty title="Sin ventas" hint="Todavía no hay ventas en este periodo." />
            ) : (
              <div className="m2-card">
                <div className="m2-list">
                  {latestSales.map((sale) => (
                    <button
                      key={sale.id}
                      type="button"
                      className="m2-row m2-row--tap"
                      onClick={() =>
                        navigate(`/movil2/recibo/${encodeURIComponent(sale.id)}`, {
                          state: { from: '/movil2/ventas' }
                        })
                      }
                    >
                      <div className="m2-row__main">
                        <div className="m2-row__title">
                          {sale.docType === 'NOTA' ? 'Nota' : 'Factura'} {sale.docNumber || '-'}
                        </div>
                        <div className="m2-row__sub">
                          {formatShortDate(sale.createdAt)} · {sale.paymentType === 'CREDITO' ? 'Fiado' : 'Contado'}
                        </div>
                      </div>
                      <div className="m2-row__value">{formatUsd(sale.totalUsd)}</div>
                      <ChevronRight size={18} className="m2-row__chevron" aria-hidden="true" />
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </>
      ) : null}
    </div>
  );
}
