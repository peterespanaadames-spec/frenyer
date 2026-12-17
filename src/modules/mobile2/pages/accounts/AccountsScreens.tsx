import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, ChevronRight, House } from 'lucide-react';
import { getActiveExchangeRate } from '../../../../lib/currency';
import {
  isInPeriod,
  loadBankAccounts,
  loadBankMovements,
  loadCustomerAdvances,
  loadPayables,
  loadReceipts,
  loadReceivables,
  loadSalesReport,
  periodLabel,
  roundMoney,
  type M2Account,
  type M2Advance,
  type M2BankMovement,
  type M2Payable,
  type M2Receivable,
  type Period,
  type Result,
  type SalesReport
} from '../../data';
import { M2Empty, M2Error, M2Loading, formatBs, formatUsd } from '../../ui';

/* ------------------------------ Marco común ------------------------------- */

export function AccountsFrame({ title, children }: { title: string; children: ReactNode }) {
  const navigate = useNavigate();
  return (
    <div className="m2-accounts">
      <header className="m2-accounts__head">
        <button
          type="button"
          className="m2-editor__back"
          onClick={() => navigate('/movil2/cuentas')}
          aria-label="Volver a cuentas"
        >
          <ArrowLeft size={22} strokeWidth={2.5} />
        </button>
        <h1 className="m2-editor__title">{title}</h1>
        <button
          type="button"
          className="m2-editor__back"
          onClick={() => navigate('/movil2')}
          aria-label="Ir al inicio"
          title="Inicio"
        >
          <House size={20} strokeWidth={2.2} />
        </button>
      </header>
      <div className="m2-accounts__body">{children}</div>
    </div>
  );
}

function useRows<T>(load: () => Promise<Result<T[]>>) {
  const [rows, setRows] = useState<T[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const run = async () => {
      const result = await load();
      if (!active) return;
      if (result.ok) setRows(result.data || []);
      else setError(result.error || 'No se pudo cargar la información.');
      setIsLoading(false);
    };
    void run();
    return () => {
      active = false;
    };
  }, [load]);

  return { rows, isLoading, error };
}

interface DisplayRow {
  id: string;
  title: string;
  subtitle?: string;
  value: string;
  valueSub?: string;
  badge?: { label: string; tone: 'ok' | 'warn' | 'bad' };
  /** Si existe, la fila se puede tocar para abrir su desglose. */
  onClick?: () => void;
}

function RowList({
  rows,
  isLoading,
  error,
  emptyTitle,
  emptyHint
}: {
  rows: DisplayRow[];
  isLoading: boolean;
  error: string | null;
  emptyTitle: string;
  emptyHint: string;
}) {
  if (error) return <M2Error message={error} />;
  if (isLoading) return <M2Loading label="Cargando…" />;
  if (rows.length === 0) return <M2Empty title={emptyTitle} hint={emptyHint} />;
  return (
    <div className="m2-card m2-card--flat">
      <div className="m2-card__body">
        <div className="m2-list">
          {rows.map((row) => {
            const content = (
              <>
                <div className="m2-row__main">
                  <div className="m2-row__title">{row.title}</div>
                  {row.subtitle ? <div className="m2-row__sub">{row.subtitle}</div> : null}
                </div>
                <div className="m2-row__value">
                  {row.value}
                  {row.valueSub ? (
                    <div className="m2-row__sub" style={{ fontWeight: 400 }}>
                      {row.valueSub}
                    </div>
                  ) : null}
                  {row.badge ? (
                    <span className={`m2-badge m2-badge--${row.badge.tone}`} style={{ marginTop: 4 }}>
                      {row.badge.label}
                    </span>
                  ) : null}
                </div>
                {row.onClick ? (
                  <ChevronRight size={16} strokeWidth={2.4} className="m2-row__chevron" aria-hidden="true" />
                ) : null}
              </>
            );
            return row.onClick ? (
              <button key={row.id} type="button" className="m2-row m2-row--action" onClick={row.onClick}>
                {content}
              </button>
            ) : (
              <div key={row.id} className="m2-row">
                {content}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function TotalCard({ label, usd, ves }: { label: string; usd?: number; ves?: number }) {
  return (
    <div className="m2-card m2-accounts-total">
      <span className="m2-meta">{label}</span>
      {usd !== undefined ? <span className="m2-amount m2-amount--xl">{formatUsd(usd)}</span> : null}
      {ves !== undefined && ves > 0 ? <span className="m2-meta">{formatBs(ves)}</span> : null}
    </div>
  );
}

const todayIso = () => new Date().toISOString().slice(0, 10);

const receivablePaid = (item: M2Receivable) => {
  const status = item.status.toUpperCase();
  return status === 'PAGADO' || status === 'PAGADA' || item.balanceUsd <= 0.009;
};

/* ------------------------------ Subpantallas ------------------------------ */

type BankPeriod = 'day' | 'week' | 'month' | 'year';

const BANK_PERIODS: Array<{ id: BankPeriod; label: string }> = [
  { id: 'day', label: 'Día' },
  { id: 'week', label: 'Semana' },
  { id: 'month', label: 'Mes' },
  { id: 'year', label: 'Año' }
];

/** Filtro del desglose bancario: día, últimos 7 días, mes o año en curso. */
function inBankPeriod(iso: string, period: BankPeriod): boolean {
  if (!iso) return false;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return false;
  const now = new Date();
  if (period === 'day') {
    return (
      date.getFullYear() === now.getFullYear() &&
      date.getMonth() === now.getMonth() &&
      date.getDate() === now.getDate()
    );
  }
  if (period === 'week') {
    const start = new Date(now);
    start.setDate(start.getDate() - 6);
    start.setHours(0, 0, 0, 0);
    return date >= start;
  }
  if (period === 'month') {
    return date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth();
  }
  return date.getFullYear() === now.getFullYear();
}

function BankPeriodTabs({
  value,
  onChange
}: {
  value: BankPeriod;
  onChange: (period: BankPeriod) => void;
}) {
  return (
    <div className="m2-tabs m2-tabs--4" role="group" aria-label="Periodo">
      {BANK_PERIODS.map((option) => (
        <button
          key={option.id}
          type="button"
          className={`m2-tab${value === option.id ? ' is-active' : ''}`}
          onClick={() => onChange(option.id)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** Referencia estable para cargar los movimientos de todas las cuentas. */
const loadAllBankMovements = () => loadBankMovements();

export function Mobile2BankAccountsScreen() {
  const navigate = useNavigate();
  const [period, setPeriod] = useState<BankPeriod>('month');
  const { rows, isLoading, error } = useRows<M2Account>(loadBankAccounts);
  const {
    rows: movements,
    isLoading: isLoadingMovements,
    error: movementsError
  } = useRows<M2BankMovement>(loadAllBankMovements);
  const totalUsd = roundMoney(rows.filter((row) => row.currency === 'USD').reduce((sum, row) => sum + (row.balance || 0), 0));
  const totalVes = roundMoney(rows.filter((row) => row.currency === 'VES').reduce((sum, row) => sum + (row.balance || 0), 0));

  const accountsById = useMemo(() => new Map(rows.map((row) => [row.id, row])), [rows]);
  const periodMovements = useMemo(
    () =>
      movements
        .filter((movement) => inBankPeriod(movement.createdAt, period))
        .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
        .slice(0, 80),
    [movements, period]
  );

  return (
    <AccountsFrame title="Cuentas bancarias">
      <TotalCard label="Total disponible" usd={totalUsd} ves={totalVes} />
      <RowList
        rows={rows.map((row) => ({
          id: row.id,
          title: row.name,
          subtitle: row.type,
          value: row.currency === 'VES' ? formatBs(row.balance || 0) : formatUsd(row.balance || 0),
          valueSub: row.currency,
          onClick: () => navigate(`/movil2/cuentas/bancos/${encodeURIComponent(row.id)}`)
        }))}
        isLoading={isLoading}
        error={error}
        emptyTitle="Sin cuentas bancarias"
        emptyHint="Registra tus cuentas para ver aquí sus saldos."
      />

      <div className="m2-card m2-stack">
        <div className="m2-inline">
          <span className="m2-meta">Ingresos y egresos</span>
          <span className="m2-amount m2-amount--sm">{periodMovements.length}</span>
        </div>
        <BankPeriodTabs value={period} onChange={setPeriod} />
        {isLoadingMovements ? (
          <M2Loading label="Cargando movimientos…" />
        ) : movementsError ? (
          <M2Error message={movementsError} />
        ) : periodMovements.length === 0 ? (
          <M2Empty title="Sin movimientos" hint="No hay ingresos ni egresos en este periodo." />
        ) : (
          <div className="m2-list">
            {periodMovements.map((movement) => {
              const account = accountsById.get(movement.bankAccountId);
              const isEntry = movement.type === 'ENTRADA';
              const money = account?.currency === 'VES' ? formatBs : formatUsd;
              return (
                <div key={movement.id} className="m2-row">
                  <div className="m2-row__main">
                    <div className="m2-row__title">{movement.concept}</div>
                    <div className="m2-row__sub">
                      {[
                        account?.name || 'Cuenta',
                        (movement.createdAt || '').slice(0, 10),
                        movement.reference
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </div>
                  </div>
                  <div className={`m2-row__value ${isEntry ? 'm2-movement-in' : 'm2-movement-out'}`}>
                    {isEntry ? '+' : '−'}
                    {money(movement.amount)}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </AccountsFrame>
  );
}

/** Desglose de una cuenta bancaria por día, semana, mes y año. */
export function Mobile2BankAccountDetailScreen() {
  const { accountId = '' } = useParams();
  const rate = getActiveExchangeRate();
  const [account, setAccount] = useState<M2Account | null>(null);
  const [movements, setMovements] = useState<M2BankMovement[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [period, setPeriod] = useState<BankPeriod>('month');

  useEffect(() => {
    let active = true;
    const run = async () => {
      const [accountsResult, movementsResult] = await Promise.all([
        loadBankAccounts(true),
        loadBankMovements(accountId)
      ]);
      if (!active) return;
      if (accountsResult.ok) {
        setAccount((accountsResult.data || []).find((row) => row.id === accountId) || null);
      }
      if (movementsResult.ok) setMovements(movementsResult.data || []);
      else setError(movementsResult.error || 'No se pudieron cargar los movimientos.');
      setIsLoading(false);
    };
    void run();
    return () => {
      active = false;
    };
  }, [accountId]);

  const periodMovements = useMemo(
    () =>
      movements
        .filter((movement) => inBankPeriod(movement.createdAt, period))
        .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '')),
    [movements, period]
  );

  const totals = useMemo(() => {
    const entries = roundMoney(
      periodMovements.filter((movement) => movement.type === 'ENTRADA').reduce((sum, movement) => sum + movement.amount, 0)
    );
    const exits = roundMoney(
      periodMovements.filter((movement) => movement.type !== 'ENTRADA').reduce((sum, movement) => sum + movement.amount, 0)
    );
    return { entries, exits, net: roundMoney(entries - exits) };
  }, [periodMovements]);

  const money = (value: number) =>
    account?.currency === 'VES' ? formatBs(value) : formatUsd(value);

  return (
    <AccountsFrame title={account?.name || 'Cuenta bancaria'}>
      {isLoading ? (
        <M2Loading label="Cargando la cuenta…" />
      ) : (
        <>
          <div className="m2-card m2-accounts-total">
            <span className="m2-meta">
              {account ? `${account.type} · ${account.currency}` : 'Saldo disponible'}
            </span>
            <span className="m2-amount m2-amount--xl">{money(account?.balance || 0)}</span>
            {account?.currency === 'VES' ? (
              <span className="m2-meta">{formatUsd(roundMoney((account.balance || 0) / (rate || 1)))}</span>
            ) : (
              <span className="m2-meta">{formatBs(roundMoney((account?.balance || 0) * rate))}</span>
            )}
            <span className="m2-meta">
              {movements.length}{' '}
              {movements.length === 1 ? 'movimiento registrado' : 'movimientos registrados'} en total
            </span>
          </div>

          <BankPeriodTabs value={period} onChange={setPeriod} />

          <div className="m2-accounts-reportgrid">
            <div className="m2-card m2-accounts-reportcard">
              <span className="m2-meta">Entradas</span>
              <span className="m2-amount m2-amount--md m2-tone-up">{money(totals.entries)}</span>
            </div>
            <div className="m2-card m2-accounts-reportcard">
              <span className="m2-meta">Salidas</span>
              <span className="m2-amount m2-amount--md m2-tone-down">{money(totals.exits)}</span>
            </div>
          </div>

          <div className="m2-card m2-accounts-total">
            <span className="m2-meta">Neto del periodo</span>
            <span className="m2-amount m2-amount--md">{money(totals.net)}</span>
          </div>

          {error ? <M2Error message={error} /> : null}

          {!error && periodMovements.length === 0 ? (
            <M2Empty title="Sin movimientos" hint="No hay movimientos de esta cuenta en el periodo elegido." />
          ) : (
            <div className="m2-card m2-card--flat">
              <div className="m2-card__body">
                <div className="m2-list">
                  {periodMovements.map((movement) => {
                    const isEntry = movement.type === 'ENTRADA';
                    return (
                      <div key={movement.id} className="m2-row">
                        <div className="m2-row__main">
                          <div className="m2-row__title">{movement.concept}</div>
                          <div className="m2-row__sub">
                            {[(movement.createdAt || '').slice(0, 10), movement.reference]
                              .filter(Boolean)
                              .join(' · ')}
                          </div>
                        </div>
                        <div className={`m2-row__value ${isEntry ? 'm2-movement-in' : 'm2-movement-out'}`}>
                          {isEntry ? '+' : '−'}
                          {money(movement.amount)}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </AccountsFrame>
  );
}

export function Mobile2AdvancesScreen() {
  const rate = getActiveExchangeRate();
  const { rows, isLoading, error } = useRows<M2Advance>(loadCustomerAdvances);
  const total = roundMoney(rows.reduce((sum, row) => sum + row.balanceUsd, 0));

  return (
    <AccountsFrame title="Anticipo de clientes">
      <TotalCard label="Saldo a favor de clientes" usd={total} ves={roundMoney(total * rate)} />
      <RowList
        rows={rows.map((row) => ({
          id: row.id,
          title: row.customerName,
          subtitle: row.docNumber || 'Cliente',
          value: formatUsd(row.balanceUsd),
          valueSub: formatBs(roundMoney(row.balanceUsd * rate))
        }))}
        isLoading={isLoading}
        error={error}
        emptyTitle="Sin anticipos"
        emptyHint="Los pagos que dejan los clientes a favor aparecerán aquí."
      />
    </AccountsFrame>
  );
}

export function Mobile2ReceivablesScreen() {
  const rate = getActiveExchangeRate();
  const { rows, isLoading, error } = useRows<M2Receivable>(loadReceivables);
  const total = roundMoney(rows.filter((row) => !receivablePaid(row)).reduce((sum, row) => sum + row.balanceUsd, 0));

  return (
    <AccountsFrame title="Fiaos">
      <TotalCard label="Pendiente por cobrar" usd={total} ves={roundMoney(total * rate)} />
      <RowList
        rows={rows.map((row) => {
          const paid = receivablePaid(row);
          const overdue = !paid && Boolean(row.dueDate) && row.dueDate.slice(0, 10) < todayIso();
          return {
            id: row.id,
            title: row.customerName,
            subtitle: [row.docNumber, row.concept].filter(Boolean).join(' · '),
            value: formatUsd(row.balanceUsd),
            valueSub: formatBs(roundMoney(row.balanceUsd * rate)),
            badge: {
              label: paid ? 'Pagado' : overdue ? 'Vencido' : 'Pendiente',
              tone: paid ? 'ok' : overdue ? 'bad' : 'warn'
            }
          };
        })}
        isLoading={isLoading}
        error={error}
        emptyTitle="Sin cuentas por cobrar"
        emptyHint="Las ventas a crédito o fiadas aparecerán aquí."
      />
    </AccountsFrame>
  );
}

const RECEIPT_LABELS: Record<string, string> = {
  COBRO_CXC: 'Cobro de cuenta por cobrar',
  PAGO_CXP: 'Pago de cuenta por pagar',
  ANTICIPO_CLIENTE: 'Anticipo de cliente',
  APLICACION_ANTICIPO: 'Anticipo aplicado',
  DEVOLUCION_ANTICIPO: 'Devolución de anticipo',
  ANULACION_ANTICIPO: 'Anulación de anticipo',
  GASTO: 'Comprobante de gasto',
  PAGO_GASTO: 'Pago de gasto'
};

export function Mobile2ReceiptsScreen() {
  const { rows, isLoading, error } = useRows(loadReceipts);
  const rate = getActiveExchangeRate();

  return (
    <AccountsFrame title="Comprobantes">
      <div className="m2-card m2-accounts-total">
        <span className="m2-meta">Comprobantes emitidos</span>
        <span className="m2-amount m2-amount--xl">{rows.length}</span>
      </div>
      <RowList
        rows={rows.map((row) => ({
          id: row.id,
          title: RECEIPT_LABELS[row.type] || row.type || 'Comprobante',
          subtitle: [row.number ? `N.º ${row.number}` : '', row.partyName].filter(Boolean).join(' · '),
          value: formatUsd(row.amountUsd),
          valueSub: row.issuedAt ? row.issuedAt.slice(0, 10) : formatBs(roundMoney(row.amountUsd * rate))
        }))}
        isLoading={isLoading}
        error={error}
        emptyTitle="Sin comprobantes"
        emptyHint="Los comprobantes de cobros, pagos y anticipos aparecerán aquí."
      />
    </AccountsFrame>
  );
}

export function Mobile2AccountsReport() {
  const rate = getActiveExchangeRate();
  const navigate = useNavigate();
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<{
    banks: M2Account[];
    receivables: M2Receivable[];
    payables: M2Payable[];
    advances: M2Advance[];
  } | null>(null);
  const [sales, setSales] = useState<SalesReport | null>(null);
  const [period, setPeriod] = useState<Period>('day');

  useEffect(() => {
    let active = true;
    const run = async () => {
      const [banks, receivables, payables, advances, salesResult] = await Promise.all([
        loadBankAccounts(),
        loadReceivables(),
        loadPayables(),
        loadCustomerAdvances(),
        loadSalesReport()
      ]);
      if (!active) return;
      if (!banks.ok || !receivables.ok || !payables.ok || !advances.ok) {
        setError('No se pudieron cargar todas las cuentas.');
      }
      setData({
        banks: banks.data || [],
        receivables: receivables.data || [],
        payables: payables.data || [],
        advances: advances.data || []
      });
      if (salesResult.ok && salesResult.data) setSales(salesResult.data);
      setIsLoading(false);
    };
    void run();
    return () => {
      active = false;
    };
  }, []);

  const totals = useMemo(() => {
    const banks = data?.banks || [];
    const bankUsd = roundMoney(banks.filter((row) => row.currency === 'USD').reduce((sum, row) => sum + (row.balance || 0), 0));
    const bankVes = roundMoney(banks.filter((row) => row.currency === 'VES').reduce((sum, row) => sum + (row.balance || 0), 0));
    const receivable = roundMoney((data?.receivables || []).filter((row) => !receivablePaid(row)).reduce((sum, row) => sum + row.balanceUsd, 0));
    const payable = roundMoney((data?.payables || []).reduce((sum, row) => sum + row.balanceUsd, 0));
    const advance = roundMoney((data?.advances || []).reduce((sum, row) => sum + row.balanceUsd, 0));
    const net = roundMoney(bankUsd + receivable - payable - advance);
    return { bankUsd, bankVes, receivable, payable, advance, net };
  }, [data]);

  const periodSales = useMemo(() => {
    if (!sales) return [];
    return sales.sales.filter(
      (sale) => (!sale.status || sale.status === 'COMPLETADA') && isInPeriod(sale.createdAt, period)
    );
  }, [sales, period]);
  const periodTotal = roundMoney(periodSales.reduce((sum, sale) => sum + sale.totalUsd, 0));

  return (
    <AccountsFrame title="Reporte de cuentas">
      {isLoading ? (
        <M2Loading label="Calculando cuentas…" />
      ) : error ? (
        <M2Error message={error} />
      ) : (
        <>
          <div className="m2-accounts-reportgrid">
            <div className="m2-card m2-accounts-reportcard">
              <span className="m2-meta">Bancos (USD)</span>
              <span className="m2-amount m2-amount--md">{formatUsd(totals.bankUsd)}</span>
              <span className="m2-meta">{formatBs(totals.bankVes)} en Bs</span>
            </div>
            <div className="m2-card m2-accounts-reportcard">
              <span className="m2-meta">Por cobrar</span>
              <span className="m2-amount m2-amount--md">{formatUsd(totals.receivable)}</span>
              <span className="m2-meta">{formatBs(roundMoney(totals.receivable * rate))}</span>
            </div>
            <div className="m2-card m2-accounts-reportcard">
              <span className="m2-meta">Por pagar</span>
              <span className="m2-amount m2-amount--md">{formatUsd(totals.payable)}</span>
              <span className="m2-meta">{formatBs(roundMoney(totals.payable * rate))}</span>
            </div>
            <div className="m2-card m2-accounts-reportcard">
              <span className="m2-meta">Anticipos</span>
              <span className="m2-amount m2-amount--md">{formatUsd(totals.advance)}</span>
              <span className="m2-meta">{formatBs(roundMoney(totals.advance * rate))}</span>
            </div>
          </div>

          <div className="m2-card m2-accounts-net">
            <span className="m2-meta">Balance neto estimado</span>
            <span className="m2-amount m2-amount--xl">{formatUsd(totals.net)}</span>
            <span className="m2-meta">Bancos + por cobrar − por pagar − anticipos</span>
          </div>

          <div className="m2-card m2-stack">
            <div className="m2-tabs">
              {(['day', 'month', 'year'] as Period[]).map((option) => (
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
            <div className="m2-inline">
              <span className="m2-meta">Ventas del periodo</span>
              <span className="m2-amount m2-amount--md">{formatUsd(periodTotal)}</span>
            </div>
            <div className="m2-inline">
              <span className="m2-meta">En bolívares</span>
              <span className="m2-amount m2-amount--sm">{formatBs(roundMoney(periodTotal * rate))}</span>
            </div>
            <div className="m2-inline">
              <span className="m2-meta">Operaciones</span>
              <span className="m2-meta">{periodSales.length}</span>
            </div>
            <button
              type="button"
              className="m2-btn m2-btn--quiet m2-btn--block"
              onClick={() => navigate('/movil2/ventas')}
            >
              Ver detalle de ventas
            </button>
          </div>
        </>
      )}
    </AccountsFrame>
  );
}
