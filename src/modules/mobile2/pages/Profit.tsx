import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { TrendingDown, TrendingUp } from 'lucide-react';
import { getActiveExchangeRate } from '../../../lib/currency';
import {
  isInPeriod,
  loadExpenses,
  loadProducts,
  loadSalesReport,
  periodLabel,
  roundMoney,
  type M2Expense,
  type M2Product,
  type Period,
  type SalesReport
} from '../data';
import {
  M2Error,
  M2Loading,
  M2PageHead,
  formatBs,
  formatUsd
} from '../ui';

const PERIODS: Period[] = ['day', 'month', 'year'];

const expenseUsd = (expense: M2Expense): number => {
  const rate = expense.exchangeRate > 0 ? expense.exchangeRate : 1;
  return expense.currency === 'VES' ? roundMoney(expense.amount / rate) : expense.amount;
};

export function Mobile2Profit() {
  const navigate = useNavigate();
  const rate = getActiveExchangeRate();
  const [period, setPeriod] = useState<Period>('day');
  const [report, setReport] = useState<SalesReport | null>(null);
  const [products, setProducts] = useState<M2Product[]>([]);
  const [expenses, setExpenses] = useState<M2Expense[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const load = async () => {
      setIsLoading(true);
      const [reportResult, productResult, expenseResult] = await Promise.all([
        loadSalesReport(),
        loadProducts(),
        loadExpenses()
      ]);
      if (!active) return;
      if (reportResult.ok && reportResult.data) {
        setReport(reportResult.data);
        setError(null);
      } else {
        setError(reportResult.error || 'No se pudo calcular la ganancia.');
      }
      if (productResult.ok) setProducts(productResult.data || []);
      if (expenseResult.ok) setExpenses(expenseResult.data || []);
      setIsLoading(false);
    };
    void load();
    return () => {
      active = false;
    };
  }, []);

  const totals = useMemo(() => {
    if (!report) {
      return { sales: 0, cost: 0, gross: 0, expenses: 0, net: 0, salesCount: 0, hasCost: false };
    }

    const costBySku = new Map<string, number>();
    for (const product of products) costBySku.set(product.sku, product.costUsd);

    const periodSales = report.sales.filter(
      (sale) => (!sale.status || sale.status === 'COMPLETADA') && isInPeriod(sale.createdAt, period)
    );
    const saleIds = new Set(periodSales.map((sale) => sale.id));

    let sales = 0;
    for (const sale of periodSales) sales += sale.totalUsd;
    sales = roundMoney(sales);

    let cost = 0;
    for (const item of report.saleItems) {
      if (!saleIds.has(item.saleId)) continue;
      const unitCost = costBySku.get(item.sku) || 0;
      cost += unitCost * item.quantity;
    }
    cost = roundMoney(cost);

    let expensesTotal = 0;
    for (const expense of expenses) {
      const reference = expense.createdAt || expense.dueDate;
      if (isInPeriod(reference, period)) expensesTotal += expenseUsd(expense);
    }
    expensesTotal = roundMoney(expensesTotal);

    const gross = roundMoney(sales - cost);
    return {
      sales,
      cost,
      gross,
      expenses: expensesTotal,
      net: roundMoney(gross - expensesTotal),
      salesCount: periodSales.length,
      hasCost: cost > 0
    };
  }, [report, products, expenses, period]);

  const isProfit = totals.net >= 0;

  return (
    <div className="m2-screen">
      <M2PageHead title="Ganó o perdió" onBack={() => navigate('/movil2')} />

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
      {isLoading ? <M2Loading label="Calculando el resultado…" /> : null}

      {!isLoading ? (
        <>
          <div
            className="m2-card m2-card--strong"
            style={{ background: isProfit ? '#f0fdf4' : '#fef2f2' }}
          >
            <div className="m2-inline">
              <span className="m2-section-title">Resultado de {periodLabel(period).toLowerCase()}</span>
              {isProfit ? (
                <TrendingUp size={20} color="#15803d" aria-hidden="true" />
              ) : (
                <TrendingDown size={20} color="#b91c1c" aria-hidden="true" />
              )}
            </div>
            <p
              className="m2-amount m2-amount--xl"
              style={{ color: isProfit ? '#15803d' : '#b91c1c', marginTop: 4 }}
            >
              {isProfit ? '+' : '−'}
              {formatUsd(Math.abs(totals.net))}
            </p>
            <p className="m2-meta">
              {isProfit ? 'Ganancia' : 'Pérdida'} de {periodLabel(period).toLowerCase()} · {formatBs(Math.abs(totals.net) * rate)}
            </p>
          </div>

          <div className="m2-card">
            <div className="m2-list">
              <div className="m2-row">
                <div className="m2-row__main">
                  <div className="m2-row__title">Ventas</div>
                  <div className="m2-row__sub">
                    {totals.salesCount === 1 ? '1 venta' : `${totals.salesCount} ventas`}
                  </div>
                </div>
                <div className="m2-row__value m2-tone-up">{formatUsd(totals.sales)}</div>
              </div>

              <div className="m2-row">
                <div className="m2-row__main">
                  <div className="m2-row__title">Costo de la mercancía</div>
                  <div className="m2-row__sub">
                    {totals.hasCost ? 'Según el costo registrado' : 'Sin costo registrado'}
                  </div>
                </div>
                <div className="m2-row__value m2-tone-down">−{formatUsd(totals.cost)}</div>
              </div>

              <div className="m2-row">
                <div className="m2-row__main">
                  <div className="m2-row__title">Gastos</div>
                  <div className="m2-row__sub">Fijos y comunes del periodo</div>
                </div>
                <div className="m2-row__value m2-tone-down">−{formatUsd(totals.expenses)}</div>
              </div>

              <div className="m2-row" style={{ borderTop: '2px solid var(--m2-soft)' }}>
                <div className="m2-row__main">
                  <div className="m2-row__title">Ganancia bruta</div>
                  <div className="m2-row__sub">Ventas menos costo de mercancía</div>
                </div>
                <div className={`m2-row__value ${totals.gross >= 0 ? 'm2-tone-up' : 'm2-tone-down'}`}>
                  {formatUsd(totals.gross)}
                </div>
              </div>
            </div>
          </div>

          <p className="m2-meta">
            El cálculo usa las ventas reales, el costo registrado de cada producto y los gastos del periodo.
            Si un producto no tiene costo cargado, cuenta como cero.
          </p>
        </>
      ) : null}
    </div>
  );
}
