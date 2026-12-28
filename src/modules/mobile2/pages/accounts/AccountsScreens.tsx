import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  ArrowDownLeft,
  ArrowLeft,
  ArrowLeftRight,
  ArrowUpRight,
  ChevronRight,
  Download,
  Eye,
  History,
  House,
  Landmark,
  Plus,
  Printer,
  RotateCcw,
  Trash2,
  Undo2,
  X
} from 'lucide-react';
import { getActiveExchangeRate } from '../../../../lib/currency';
import { getBusinessProfile } from '../../../../lib/businessProfile';
import {
  advanceStatusLabel,
  resolveAdvanceStatus,
  validateAdvanceApplication,
  validateAdvanceRefund,
  type AdvanceStatus
} from '../../../../lib/accounts/advances';
import { OperationReceiptModal } from '../../../../components/receipts/OperationReceiptModal';
import { downloadOperationReceiptPdf } from '../../../../lib/operationReceiptPdf';
import {
  printOperationReceipt,
  type OperationReceiptRow,
  type ReceiptFormat
} from '../../../../lib/operationReceiptPrint';
import {
  applyCustomerAdvance,
  convertAmount,
  createBankMovement,
  createBankTransfer,
  createCustomerAdvance,
  createPaymentMethod,
  deletePaymentMethod,
  isInPeriod,
  loadAdvanceMovements,
  loadAdvancesReport,
  loadBankAccounts,
  loadBankMovements,
  loadCustomerAdvances,
  loadCustomers,
  loadExpensePayments,
  loadExpenses,
  loadOperationReceipts,
  loadPayables,
  loadPaymentMethods,
  loadReceiptDetail,
  loadReceipts,
  loadReceivables,
  loadSalesReport,
  periodLabel,
  refundCustomerAdvance,
  roundMoney,
  updatePaymentMethod,
  voidCustomerAdvance,
  type M2Account,
  type M2Advance,
  type M2AdvanceMovement,
  type M2AdvanceRecord,
  type M2AdvancesReport,
  type M2BankMovement,
  type M2Customer,
  type M2Expense,
  type M2ExpensePayment,
  type M2Payable,
  type M2PaymentMethod,
  type M2Receipt,
  type M2Receivable,
  type Period,
  type Result,
  type SalesReport
} from '../../data';
import { M2Empty, M2Error, M2Loading, M2Sheet, M2Toast, formatBs, formatShortDate, formatUsd, useToast } from '../../ui';
import { applyAtmInput, formatAtmNumber, parseDecimalInput } from '../../../../lib/input/atmInput';
import { Mobile2Credits } from '../Credits';

/* ------------------------------ Marco común ------------------------------- */

export function AccountsFrame({
  title,
  children,
  backTo = '/movil2/cuentas',
  backLabel = 'Volver a cuentas'
}: {
  title: string;
  children: ReactNode;
  /** Pantalla a la que vuelve la flecha de la cabecera. */
  backTo?: string;
  backLabel?: string;
}) {
  const navigate = useNavigate();
  return (
    <div className="m2-accounts">
      <header className="m2-accounts__head">
        <button
          type="button"
          className="m2-editor__back"
          onClick={() => navigate(backTo)}
          aria-label={backLabel}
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
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let active = true;
    const run = async () => {
      setIsLoading(true);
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
  }, [load, version]);

  return { rows, isLoading, error, reload: () => setVersion((value) => value + 1) };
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

export function Mobile2BankAccountsScreen() {
  const navigate = useNavigate();
  const { rows, isLoading, error } = useRows<M2Account>(loadBankAccounts);
  const totalUsd = roundMoney(rows.filter((row) => row.currency === 'USD').reduce((sum, row) => sum + (row.balance || 0), 0));
  const totalVes = roundMoney(rows.filter((row) => row.currency === 'VES').reduce((sum, row) => sum + (row.balance || 0), 0));

  return (
    <AccountsFrame title="Cuentas bancarias">
      <div className="m2-bank-summary">
        <div className="m2-bank-summary__head">
          <span className="m2-bank-summary__label">Saldo total en cuentas</span>
          <span className="m2-bank-summary__count">
            {rows.length} {rows.length === 1 ? 'cuenta' : 'cuentas'}
          </span>
        </div>
        <div className="m2-bank-summary__amounts">
          <span className="m2-bank-summary__amount">{formatUsd(totalUsd)}</span>
          <span className="m2-bank-summary__amount m2-bank-summary__amount--ves">{formatBs(totalVes)}</span>
        </div>
      </div>

      {error ? (
        <M2Error message={error} />
      ) : isLoading ? (
        <M2Loading label="Cargando cuentas…" />
      ) : rows.length === 0 ? (
        <M2Empty
          title="Sin cuentas bancarias"
          hint="Registra tus cuentas para ver aquí sus saldos."
        />
      ) : (
        <div className="m2-bankgrid">
          {rows.map((account) => (
            <button
              key={account.id}
              type="button"
              className="m2-bankcard"
              onClick={() => navigate(`/movil2/cuentas/bancos/${encodeURIComponent(account.id)}`)}
              aria-label={`Ver ingresos y egresos de ${account.name}`}
            >
              <span className="m2-bankcard__head">
                <span className="m2-bankcard__icon" aria-hidden="true">
                  <Landmark size={18} strokeWidth={2.2} />
                </span>
                <ChevronRight size={17} strokeWidth={2.5} className="m2-bankcard__chevron" aria-hidden="true" />
              </span>
              <span className="m2-bankcard__name">{account.name}</span>
              <span className="m2-bankcard__meta">
                {account.type} · {account.currency}
              </span>
              <span className="m2-bankcard__amount">
                {account.currency === 'VES' ? formatBs(account.balance || 0) : formatUsd(account.balance || 0)}
              </span>
            </button>
          ))}
        </div>
      )}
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
  const [reloadKey, setReloadKey] = useState(0);
  const [action, setAction] = useState<'deposit' | 'withdraw' | 'transfer' | null>(null);
  const [transferAccounts, setTransferAccounts] = useState<M2Account[]>([]);
  const [isLoadingTransferAccounts, setIsLoadingTransferAccounts] = useState(false);
  const { message, show } = useToast();

  useEffect(() => {
    let active = true;
    setIsLoading(true);
    const run = async () => {
      const [accountsResult, movementsResult] = await Promise.all([
        loadBankAccounts(true),
        loadBankMovements(accountId)
      ]);
      if (!active) return;
      if (accountsResult.ok) {
        setAccount((accountsResult.data || []).find((row) => row.id === accountId) || null);
      }
      if (movementsResult.ok) {
        setMovements(movementsResult.data || []);
        setError(null);
      } else {
        setError(movementsResult.error || 'No se pudieron cargar los movimientos.');
      }
      setIsLoading(false);
    };
    void run();
    return () => {
      active = false;
    };
  }, [accountId, reloadKey]);

  const reload = () => setReloadKey((key) => key + 1);

  const finishAction = (text: string) => {
    setAction(null);
    show(text);
    reload();
  };

  const openTransfer = async () => {
    setAction('transfer');
    setTransferAccounts([]);
    setIsLoadingTransferAccounts(true);
    const result = await loadBankAccounts();
    setIsLoadingTransferAccounts(false);
    if (result.ok) {
      setTransferAccounts((result.data || []).filter((row) => row.id !== accountId));
    }
  };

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
    <AccountsFrame
      title={account?.name || 'Cuenta bancaria'}
      backTo="/movil2/cuentas/bancos"
      backLabel="Volver a cuentas bancarias"
    >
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

          {account ? (
            <div className="m2-bank-actions" role="group" aria-label="Operaciones de la cuenta">
              <button
                type="button"
                className="m2-btn m2-btn--green"
                onClick={() => setAction('deposit')}
              >
                <ArrowDownLeft size={19} strokeWidth={2.4} aria-hidden="true" />
                Depositar
              </button>
              <button
                type="button"
                className="m2-btn m2-btn--danger"
                onClick={() => setAction('withdraw')}
              >
                <ArrowUpRight size={19} strokeWidth={2.4} aria-hidden="true" />
                Retirar
              </button>
              <button
                type="button"
                className="m2-btn m2-btn--primary"
                onClick={() => void openTransfer()}
              >
                <ArrowLeftRight size={19} strokeWidth={2.4} aria-hidden="true" />
                Transferir
              </button>
            </div>
          ) : null}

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
                <div className="m2-meta" style={{ marginBottom: 4 }}>
                  {periodMovements.length}{' '}
                  {periodMovements.length === 1 ? 'movimiento' : 'movimientos'} en el periodo ·
                  desliza para ver todos
                </div>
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

      {account && (action === 'deposit' || action === 'withdraw') ? (
        <MovementSheet
          mode={action}
          account={account}
          rate={rate}
          onClose={() => setAction(null)}
          onSaved={finishAction}
        />
      ) : null}

      {account && action === 'transfer' ? (
        <TransferSheet
          account={account}
          accounts={transferAccounts}
          isLoadingAccounts={isLoadingTransferAccounts}
          rate={rate}
          onClose={() => setAction(null)}
          onSaved={finishAction}
        />
      ) : null}

      <M2Toast message={message} />
    </AccountsFrame>
  );
}

/** Depósito o retiro de una cuenta bancaria. */
function MovementSheet({
  mode,
  account,
  rate,
  onClose,
  onSaved
}: {
  mode: 'deposit' | 'withdraw';
  account: M2Account;
  rate: number;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const isDeposit = mode === 'deposit';
  const [amount, setAmount] = useState('');
  const [concept, setConcept] = useState('');
  const [reference, setReference] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const parsed = parseFloat(amount.replace(',', '.'));
  const amountValid = Number.isFinite(parsed) && parsed > 0;
  const balance = account.balance || 0;
  const exceedsBalance = !isDeposit && amountValid && roundMoney(parsed) > balance + 0.009;
  const money = (value: number) =>
    account.currency === 'VES' ? formatBs(value) : formatUsd(value);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (isSaving) return;
    if (!amountValid) {
      setError('Escribe un monto mayor que cero.');
      return;
    }
    if (exceedsBalance) {
      setError(`El monto supera el saldo disponible (${money(balance)}).`);
      return;
    }
    setIsSaving(true);
    setError(null);
    const result = await createBankMovement({
      bankAccountId: account.id,
      type: isDeposit ? 'ENTRADA' : 'SALIDA',
      amount: parsed,
      rate,
      concept: concept.trim() || undefined,
      reference: reference.trim() || undefined,
      currency: account.currency
    });
    setIsSaving(false);
    if (!result.ok) {
      setError(result.error || 'No se pudo registrar el movimiento.');
      return;
    }
    onSaved(isDeposit ? 'Depósito registrado en la cuenta.' : 'Retiro registrado en la cuenta.');
  };

  return (
    <M2Sheet
      title={isDeposit ? 'Depositar en la cuenta' : 'Retirar de la cuenta'}
      onClose={() => (isSaving ? null : onClose())}
    >
      <form className="m2-stack" onSubmit={save} noValidate>
        <div className="m2-card m2-accounts-total">
          <span className="m2-meta">
            {account.name} · {account.currency}
          </span>
          <span className="m2-amount m2-amount--md">Saldo: {money(balance)}</span>
        </div>

        <label className="m2-field">
          <span className="m2-field__label">Monto ({account.currency})</span>
          <input
            className="m2-input"
            inputMode="decimal"
            value={amount}
            onChange={(event) => setAmount(applyAtmInput(event.target.value, 2).display)}
            placeholder="0,00"
            disabled={isSaving}
            autoFocus
          />
        </label>
        {amountValid ? (
          <p className="m2-meta">
            {account.currency === 'VES'
              ? `Equivale a ${formatUsd(roundMoney(parsed / (rate || 1)))}`
              : `Equivale a ${formatBs(roundMoney(parsed * rate))}`}
          </p>
        ) : null}

        <label className="m2-field">
          <span className="m2-field__label">Concepto</span>
          <input
            className="m2-input"
            value={concept}
            onChange={(event) => setConcept(event.target.value)}
            placeholder={isDeposit ? 'Depósito' : 'Retiro'}
            maxLength={80}
            disabled={isSaving}
          />
        </label>

        <label className="m2-field">
          <span className="m2-field__label">Referencia</span>
          <input
            className="m2-input"
            value={reference}
            onChange={(event) => setReference(event.target.value)}
            placeholder="Opcional"
            maxLength={60}
            disabled={isSaving}
          />
        </label>

        {error ? <M2Error message={error} /> : null}

        <div className="m2-sheet__actions">
          <button
            type="submit"
            className="m2-btn m2-btn--primary m2-btn--block"
            disabled={isSaving}
          >
            {isSaving ? 'Registrando…' : isDeposit ? 'Confirmar depósito' : 'Confirmar retiro'}
          </button>
          <button
            type="button"
            className="m2-btn m2-btn--quiet m2-btn--block"
            onClick={onClose}
            disabled={isSaving}
          >
            Cancelar
          </button>
        </div>
      </form>
    </M2Sheet>
  );
}

/** Transferencia entre dos cuentas, con conversión si cambian de moneda. */
function TransferSheet({
  account,
  accounts,
  isLoadingAccounts,
  rate,
  onClose,
  onSaved
}: {
  account: M2Account;
  accounts: M2Account[];
  isLoadingAccounts: boolean;
  rate: number;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [targetId, setTargetId] = useState('');
  const [amount, setAmount] = useState('');
  const [rateText, setRateText] = useState(rate > 0 ? String(rate) : '');
  const [commission, setCommission] = useState('');
  const [commissionType, setCommissionType] = useState<'Fija' | 'Porcentual'>('Fija');
  const [concept, setConcept] = useState('');
  const [reference, setReference] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const target = accounts.find((row) => row.id === targetId) || null;
  const parsedAmount = parseFloat(amount.replace(',', '.')) || 0;
  const parsedRate = parseFloat(rateText.replace(',', '.')) || 0;
  const parsedCommission = parseFloat(commission.replace(',', '.')) || 0;
  const effectiveCommission =
    commissionType === 'Porcentual'
      ? roundMoney(parsedAmount * (parsedCommission / 100))
      : roundMoney(parsedCommission);
  const isCrossCurrency = Boolean(target && target.currency !== account.currency);
  const targetAmount = target
    ? convertAmount(
        parsedAmount,
        account.currency,
        target.currency,
        parsedRate > 0 ? parsedRate : rate
      )
    : 0;
  const balance = account.balance || 0;
  const money = (value: number, currency: 'USD' | 'VES') =>
    currency === 'VES' ? formatBs(value) : formatUsd(value);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (isSaving) return;
    if (!target) {
      setError('Elige la cuenta de destino.');
      return;
    }
    if (!(parsedAmount > 0)) {
      setError('Escribe un monto mayor que cero.');
      return;
    }
    if (isCrossCurrency && !(parsedRate > 0)) {
      setError('Escribe la tasa de cambio entre las cuentas.');
      return;
    }
    if (roundMoney(parsedAmount + effectiveCommission) > balance + 0.009) {
      setError(
        `El monto más la comisión supera el saldo disponible (${money(balance, account.currency)}).`
      );
      return;
    }
    if (!(targetAmount > 0)) {
      setError('El monto a recibir debe ser mayor que cero.');
      return;
    }
    setIsSaving(true);
    setError(null);
    const result = await createBankTransfer({
      sourceAccountId: account.id,
      targetAccountId: target.id,
      sourceAmount: parsedAmount,
      targetAmount,
      rate: parsedRate > 0 ? parsedRate : rate,
      commission: parsedCommission,
      commissionType,
      concept: concept.trim() || undefined,
      reference: reference.trim() || undefined
    });
    setIsSaving(false);
    if (!result.ok) {
      setError(result.error || 'No se pudo completar la transferencia.');
      return;
    }
    onSaved(`Transferencia a ${target.name} realizada.`);
  };

  return (
    <M2Sheet
      title="Transferir entre cuentas"
      onClose={() => (isSaving ? null : onClose())}
    >
      <form className="m2-stack" onSubmit={save} noValidate>
        <div className="m2-card m2-accounts-total">
          <span className="m2-meta">
            Desde {account.name} · {account.currency}
          </span>
          <span className="m2-amount m2-amount--md">
            Saldo: {money(balance, account.currency)}
          </span>
        </div>

        <label className="m2-field">
          <span className="m2-field__label">Cuenta destino</span>
          <select
            className="m2-select"
            value={targetId}
            onChange={(event) => setTargetId(event.target.value)}
            disabled={isSaving || isLoadingAccounts}
          >
            <option value="">{isLoadingAccounts ? 'Cargando cuentas…' : 'Elige la cuenta destino'}</option>
            {accounts.map((row) => (
              <option key={row.id} value={row.id}>
                {row.name} · {row.currency}
              </option>
            ))}
          </select>
          {!isLoadingAccounts && accounts.length === 0 ? (
            <span className="m2-meta">
              No hay otra cuenta activa para recibir la transferencia.
            </span>
          ) : null}
        </label>

        <div className="m2-grid-2">
          <label className="m2-field">
            <span className="m2-field__label">Monto a enviar ({account.currency})</span>
            <input
              className="m2-input"
              inputMode="decimal"
              value={amount}
              onChange={(event) => setAmount(applyAtmInput(event.target.value, 2).display)}
              placeholder="0,00"
              disabled={isSaving}
            />
          </label>
          <label className="m2-field">
            <span className="m2-field__label">Tasa de cambio</span>
            <input
              className="m2-input"
              inputMode="decimal"
              value={rateText}
              onChange={(event) => setRateText(event.target.value)}
              placeholder="0,00"
              disabled={isSaving || !isCrossCurrency}
            />
          </label>
        </div>

        {target ? (
          <div className="m2-transfer-preview">
            <span className="m2-meta">La cuenta destino recibe</span>
            <span className="m2-amount m2-amount--md">
              {money(targetAmount, target.currency)}
            </span>
            {isCrossCurrency ? (
              <span className="m2-meta">
                Se convierte con la tasa {parsedRate > 0 ? parsedRate : rate}.
              </span>
            ) : null}
          </div>
        ) : null}

        <div className="m2-grid-2">
          <label className="m2-field">
            <span className="m2-field__label">Comisión</span>
            <input
              className="m2-input"
              inputMode="decimal"
              value={commission}
              onChange={(event) => setCommission(applyAtmInput(event.target.value, 2).display)}
              placeholder="0,00"
              disabled={isSaving}
            />
          </label>
          <label className="m2-field">
            <span className="m2-field__label">Tipo de comisión</span>
            <select
              className="m2-select"
              value={commissionType}
              onChange={(event) =>
                setCommissionType(event.target.value === 'Porcentual' ? 'Porcentual' : 'Fija')
              }
              disabled={isSaving}
            >
              <option value="Fija">Monto fijo</option>
              <option value="Porcentual">Porcentaje</option>
            </select>
          </label>
        </div>
        {effectiveCommission > 0 ? (
          <p className="m2-meta">
            Comisión: {money(effectiveCommission, account.currency)}
          </p>
        ) : null}

        <label className="m2-field">
          <span className="m2-field__label">Concepto</span>
          <input
            className="m2-input"
            value={concept}
            onChange={(event) => setConcept(event.target.value)}
            placeholder="Transferencia entre cuentas"
            maxLength={80}
            disabled={isSaving}
          />
        </label>

        <label className="m2-field">
          <span className="m2-field__label">Referencia</span>
          <input
            className="m2-input"
            value={reference}
            onChange={(event) => setReference(event.target.value)}
            placeholder="Opcional"
            maxLength={60}
            disabled={isSaving}
          />
        </label>

        {error ? <M2Error message={error} /> : null}

        <div className="m2-sheet__actions">
          <button
            type="submit"
            className="m2-btn m2-btn--primary m2-btn--block"
            disabled={isSaving || isLoadingAccounts}
          >
            {isSaving ? 'Transfiriendo…' : 'Confirmar transferencia'}
          </button>
          <button
            type="button"
            className="m2-btn m2-btn--quiet m2-btn--block"
            onClick={onClose}
            disabled={isSaving}
          >
            Cancelar
          </button>
        </div>
      </form>
    </M2Sheet>
  );
}

const ADVANCE_METHODS = [
  'Transferencia bancaria',
  'Efectivo USD',
  'Efectivo Bs',
  'Pago móvil',
  'Punto de venta',
  'Zelle',
  'Otro'
];

const ADVANCE_STATUS_TONE: Record<AdvanceStatus, 'ok' | 'warn' | 'bad'> = {
  DISPONIBLE: 'ok',
  APLICADO: 'warn',
  DEVUELTO: 'warn',
  ANULADO: 'bad'
};

const ADVANCE_MOVEMENT_LABELS: Record<string, string> = {
  ANTICIPO: 'Anticipo recibido',
  APLICACION: 'Aplicado a cuenta por cobrar',
  DEVOLUCION: 'Devuelto al cliente',
  ANULACION: 'Anulación con devolución'
};

function advanceStatusOf(advance: M2AdvanceRecord): AdvanceStatus {
  return resolveAdvanceStatus({
    applied_usd: advance.appliedUsd,
    refunded_usd: advance.refundedUsd,
    balance_usd: advance.balanceUsd,
    status: advance.status as AdvanceStatus
  });
}

interface AdvanceDonePayload {
  message: string;
  receipt: any;
  receiptWarning: string | null;
}

export function Mobile2AdvancesScreen() {
  const navigate = useNavigate();
  const rate = getActiveExchangeRate();
  const { message, show } = useToast();

  const [report, setReport] = useState<M2AdvancesReport | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const [isFormOpen, setIsFormOpen] = useState(false);
  const [customers, setCustomers] = useState<M2Customer[]>([]);
  const [accounts, setAccounts] = useState<M2Account[]>([]);
  const [customerId, setCustomerId] = useState('');
  const [bankId, setBankId] = useState('');
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState<'USD' | 'VES'>('USD');
  const [receivedAt, setReceivedAt] = useState(todayIso());
  const [method, setMethod] = useState(ADVANCE_METHODS[0]);
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [formError, setFormError] = useState('');

  const [selected, setSelected] = useState<M2AdvanceRecord | null>(null);
  const [receipt, setReceipt] = useState<OperationReceiptRow | null>(null);
  const [receiptWarning, setReceiptWarning] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setIsLoading(true);
    loadAdvancesReport().then((result) => {
      if (!active) return;
      if (result.ok) {
        setReport(result.data || null);
        setError(null);
      } else {
        setError(result.error || 'No se pudieron cargar los anticipos.');
      }
      setIsLoading(false);
    });
    return () => {
      active = false;
    };
  }, [reloadKey]);

  const reload = () => setReloadKey((key) => key + 1);

  const rows = report?.records || [];
  const summary = report?.summary ?? {
    totalUsd: 0,
    availableUsd: 0,
    appliedUsd: 0,
    refundedUsd: 0
  };
  // Equivalente en Bs con la tasa registrada de cada anticipo, no la de hoy.
  const availableVes = roundMoney(
    rows
      .filter((row) => row.status !== 'ANULADO')
      .reduce(
        (sum, row) =>
          sum + roundMoney(row.balanceUsd * (row.exchangeRate > 0 ? row.exchangeRate : rate)),
        0
      )
  );

  const openForm = async () => {
    setCustomerId('');
    setBankId('');
    setAmount('');
    setCurrency('USD');
    setReceivedAt(todayIso());
    setMethod(ADVANCE_METHODS[0]);
    setReference('');
    setNotes('');
    setFormError('');
    setIsFormOpen(true);

    const [customersResult, accountsResult] = await Promise.all([loadCustomers(), loadBankAccounts()]);
    if (customersResult.ok) setCustomers(customersResult.data || []);
    if (accountsResult.ok) {
      const list = accountsResult.data || [];
      setAccounts(list);
      setBankId(list[0]?.id || '');
    }
  };

  const save = async () => {
    const parsed = parseFloat(amount.replace(',', '.'));
    if (!customerId) {
      setFormError('Elige el cliente del anticipo.');
      return;
    }
    if (!bankId) {
      setFormError('Elige la cuenta bancaria donde entra el dinero.');
      return;
    }
    if (!Number.isFinite(parsed) || parsed <= 0) {
      setFormError('Escribe un monto mayor que cero.');
      return;
    }
    setIsSaving(true);
    setFormError('');
    const result = await createCustomerAdvance({
      customerId,
      bankAccountId: bankId,
      amountOriginal: parsed,
      currency,
      exchangeRate: rate,
      receivedAt,
      paymentMethod: method,
      reference: reference.trim() || undefined,
      notes: notes.trim() || undefined
    });
    setIsSaving(false);
    if (!result.ok) {
      setFormError(result.error || 'No se pudo registrar el anticipo.');
      return;
    }
    setIsFormOpen(false);
    show('Anticipo registrado. El ingreso ya está en la cuenta bancaria.');
    if (result.data?.receipt) {
      setReceipt(result.data.receipt as OperationReceiptRow);
      setReceiptWarning(result.data.receiptWarning);
    }
    reload();
  };

  const parsedAmount = parseFloat(amount.replace(',', '.')) || 0;

  return (
    <AccountsFrame title="Anticipo de clientes">
      <TotalCard label="Saldo a favor de clientes" usd={summary.availableUsd} ves={availableVes} />

      <div className="m2-grid-2">
        <button type="button" className="m2-btn m2-btn--primary" onClick={openForm}>
          <Plus size={17} strokeWidth={2.5} aria-hidden="true" />
          Registrar
        </button>
        <button
          type="button"
          className="m2-btn m2-btn--yellow"
          onClick={() => navigate('/movil2/cuentas/anticipos/reporte')}
        >
          Ver reporte
        </button>
      </div>

      <RowList
        rows={rows.map((row) => {
          const status = advanceStatusOf(row);
          const rowRate = row.exchangeRate > 0 ? row.exchangeRate : rate;
          return {
            id: row.id,
            title: row.customerName,
            subtitle: [row.advanceNumber, row.customerDoc, advanceStatusLabel(status)]
              .filter(Boolean)
              .join(' · '),
            value: formatUsd(row.balanceUsd),
            valueSub: formatBs(roundMoney(row.balanceUsd * rowRate)),
            badge: { label: advanceStatusLabel(status), tone: ADVANCE_STATUS_TONE[status] },
            onClick: () => setSelected(row)
          };
        })}
        isLoading={isLoading}
        error={error}
        emptyTitle="Sin anticipos"
        emptyHint="Los pagos que dejan los clientes a favor aparecerán aquí."
      />

      {selected ? (
        <AdvanceDetailSheet
          advance={selected}
          rate={rate}
          onClose={() => setSelected(null)}
          onDone={(payload) => {
            setSelected(null);
            if (payload.receipt) setReceipt(payload.receipt as OperationReceiptRow);
            setReceiptWarning(payload.receiptWarning);
            show(payload.message);
            reload();
          }}
        />
      ) : null}

      {isFormOpen ? (
        <M2Sheet
          title="Registrar anticipo"
          onClose={() => (isSaving ? null : setIsFormOpen(false))}
        >
          <label className="m2-field">
            <span className="m2-field__label">Cliente</span>
            <select
              className="m2-select"
              value={customerId}
              onChange={(event) => setCustomerId(event.target.value)}
            >
              <option value="">Elige un cliente</option>
              {customers.map((customer) => (
                <option key={customer.id} value={customer.id}>
                  {customer.name}
                  {customer.docNumber ? ` · ${customer.docNumber}` : ''}
                </option>
              ))}
            </select>
          </label>

          <div className="m2-grid-2">
            <label className="m2-field">
              <span className="m2-field__label">Monto</span>
              <input
                className="m2-input"
                inputMode="decimal"
                value={amount}
                onChange={(event) => setAmount(applyAtmInput(event.target.value, 2).display)}
                placeholder="0,00"
              />
            </label>
            <label className="m2-field">
              <span className="m2-field__label">Moneda</span>
              <select
                className="m2-select"
                value={currency}
                onChange={(event) => setCurrency(event.target.value === 'VES' ? 'VES' : 'USD')}
              >
                <option value="USD">Dólares</option>
                <option value="VES">Bolívares</option>
              </select>
            </label>
          </div>
          {parsedAmount > 0 ? (
            <p className="m2-meta">
              {currency === 'USD'
                ? `Equivale a ${formatBs(roundMoney(parsedAmount * rate))}`
                : `Equivale a ${formatUsd(roundMoney(parsedAmount / (rate || 1)))}`}
            </p>
          ) : null}

          <label className="m2-field">
            <span className="m2-field__label">Cuenta bancaria</span>
            <select
              className="m2-select"
              value={bankId}
              onChange={(event) => setBankId(event.target.value)}
            >
              <option value="">Elige la cuenta</option>
              {accounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name} · {account.currency}
                </option>
              ))}
            </select>
            <span className="m2-meta">
              {accounts.length === 0
                ? 'No hay cuentas bancarias disponibles para recibir el anticipo.'
                : 'El dinero entra a esta cuenta de la empresa.'}
            </span>
          </label>

          <div className="m2-grid-2">
            <label className="m2-field">
              <span className="m2-field__label">Fecha</span>
              <input
                className="m2-input"
                type="date"
                value={receivedAt}
                onChange={(event) => setReceivedAt(event.target.value)}
              />
            </label>
            <label className="m2-field">
              <span className="m2-field__label">Forma de pago</span>
              <select
                className="m2-select"
                value={method}
                onChange={(event) => setMethod(event.target.value)}
              >
                {ADVANCE_METHODS.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <label className="m2-field">
            <span className="m2-field__label">Referencia</span>
            <input
              className="m2-input"
              value={reference}
              onChange={(event) => setReference(event.target.value)}
              placeholder="Opcional"
            />
          </label>

          <label className="m2-field">
            <span className="m2-field__label">Notas</span>
            <input
              className="m2-input"
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              placeholder="Opcional"
            />
          </label>

          {formError ? <M2Error message={formError} /> : null}

          <button
            type="button"
            className="m2-btn m2-btn--primary m2-btn--block m2-btn--cta"
            onClick={save}
            disabled={isSaving}
          >
            {isSaving ? 'Registrando…' : 'Confirmar anticipo'}
          </button>
        </M2Sheet>
      ) : null}

      <OperationReceiptModal
        receipt={receipt}
        warning={receiptWarning}
        onClose={() => {
          setReceipt(null);
          setReceiptWarning(null);
        }}
      />

      <M2Toast message={message} />
    </AccountsFrame>
  );
}

/** Ficha de un anticipo: condiciones, historial y acciones que lo modifican. */
function AdvanceDetailSheet({
  advance,
  rate,
  onClose,
  onDone
}: {
  advance: M2AdvanceRecord;
  rate: number;
  onClose: () => void;
  onDone: (payload: AdvanceDonePayload) => void;
}) {
  const [action, setAction] = useState<'apply' | 'refund' | 'void' | null>(null);
  const [movements, setMovements] = useState<M2AdvanceMovement[] | null>(null);
  const [movementsError, setMovementsError] = useState<string | null>(null);
  const [movementsAttempt, setMovementsAttempt] = useState(0);

  const [bankAccounts, setBankAccounts] = useState<M2Account[]>([]);
  const [receivables, setReceivables] = useState<M2Receivable[]>([]);
  const [isLoadingOptions, setIsLoadingOptions] = useState(false);
  const [optionsError, setOptionsError] = useState<string | null>(null);

  const [receivableId, setReceivableId] = useState('');
  const [amount, setAmount] = useState('');
  const [bankId, setBankId] = useState('');
  const [rateText, setRateText] = useState(String(advance.exchangeRate || rate || ''));
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const status = advanceStatusOf(advance);
  const canUse = advance.balanceUsd > 0.005 && status !== 'ANULADO';
  const canVoid = canUse && advance.appliedUsd <= 0.005;

  useEffect(() => {
    let active = true;
    setMovements(null);
    setMovementsError(null);
    loadAdvanceMovements(advance.id).then((result) => {
      if (!active) return;
      if (result.ok) setMovements(result.data || []);
      else setMovementsError(result.error || 'No se pudo cargar el historial.');
    });
    return () => {
      active = false;
    };
  }, [advance.id, movementsAttempt]);

  const openAction = async (kind: 'apply' | 'refund' | 'void') => {
    setAction(kind);
    setFormError(null);
    setOptionsError(null);
    setReference('');
    setNotes(kind === 'void' ? 'Anulación de anticipo sin uso' : '');
    setAmount(kind === 'apply' ? '' : String(roundMoney(advance.balanceUsd)));
    setRateText(String(advance.exchangeRate || rate || ''));
    setIsLoadingOptions(true);
    if (kind === 'apply') {
      const result = await loadReceivables();
      setIsLoadingOptions(false);
      if (result.ok) {
        const customer = advance.customerName.trim().toLowerCase();
        const list = (result.data || []).filter(
          (row) =>
            row.balanceUsd > 0.005 &&
            row.customerName.trim().toLowerCase() === customer
        );
        setReceivables(list);
        setReceivableId(list[0]?.id || '');
      } else {
        setOptionsError(result.error || 'No se pudieron cargar las cuentas por cobrar.');
      }
      return;
    }
    const result = await loadBankAccounts();
    setIsLoadingOptions(false);
    if (result.ok) {
      const list = result.data || [];
      setBankAccounts(list);
      setBankId(advance.bankAccountId || list[0]?.id || '');
    } else {
      setOptionsError(result.error || 'No se pudieron cargar las cuentas bancarias.');
    }
  };

  const selectedReceivable = receivables.find((row) => row.id === receivableId) || null;
  const selectedBank = bankAccounts.find((row) => row.id === bankId) || null;
  const parsedAmount = parseFloat(amount.replace(',', '.')) || 0;
  const parsedRate = parseFloat(rateText.replace(',', '.')) || 0;

  const submit = async () => {
    if (isSaving || !action) return;
    setFormError(null);

    if (action === 'apply') {
      if (!selectedReceivable) {
        setFormError('Elige la cuenta por cobrar a la que se aplica.');
        return;
      }
      const check = validateAdvanceApplication({
        amountUsd: parsedAmount,
        availableUsd: advance.balanceUsd,
        receivableBalanceUsd: selectedReceivable.balanceUsd
      });
      if (!check.ok) {
        setFormError(check.error || 'Revisa el monto a aplicar.');
        return;
      }
      setIsSaving(true);
      const result = await applyCustomerAdvance(
        advance.id,
        selectedReceivable.id,
        parsedAmount,
        reference.trim() || 'APLICACION-MOVIL2',
        notes.trim() || 'Aplicación de anticipo desde Móvil 2'
      );
      setIsSaving(false);
      if (!result.ok) {
        setFormError(result.error || 'No se pudo aplicar el anticipo.');
        return;
      }
      onDone({
        message: 'Anticipo aplicado a la cuenta por cobrar.',
        receipt: result.data?.receipt,
        receiptWarning: result.data?.receiptWarning || null
      });
      return;
    }

    if (!selectedBank) {
      setFormError('Elige la cuenta bancaria de la operación.');
      return;
    }

    if (action === 'refund') {
      const check = validateAdvanceRefund({
        amountUsd: parsedAmount,
        availableUsd: advance.balanceUsd,
        bankBalance: selectedBank.balance || 0,
        bankCurrency: selectedBank.currency,
        rate: parsedRate
      });
      if (!check.ok) {
        setFormError(check.error || 'Revisa el monto a devolver.');
        return;
      }
      setIsSaving(true);
      const result = await refundCustomerAdvance(advance.id, {
        bankAccountId: selectedBank.id,
        amountUsd: parsedAmount,
        exchangeRate: parsedRate,
        reference: reference.trim() || undefined,
        notes: notes.trim() || undefined
      });
      setIsSaving(false);
      if (!result.ok) {
        setFormError(result.error || 'No se pudo devolver el anticipo.');
        return;
      }
      onDone({
        message: 'Devolución registrada. El egreso ya está en la cuenta bancaria.',
        receipt: result.data?.receipt,
        receiptWarning: result.data?.receiptWarning || null
      });
      return;
    }

    if (advance.appliedUsd > 0.005) {
      setFormError('El anticipo tiene aplicaciones registradas: no se puede anular.');
      return;
    }
    setIsSaving(true);
    const result = await voidCustomerAdvance(advance.id, {
      bankAccountId: selectedBank.id,
      amountUsd: advance.balanceUsd,
      exchangeRate: parsedRate,
      reference: reference.trim() || undefined,
      notes: notes.trim() || undefined
    });
    setIsSaving(false);
    if (!result.ok) {
      setFormError(result.error || 'No se pudo anular el anticipo.');
      return;
    }
    onDone({
      message: 'Anticipo anulado y dinero devuelto a la cuenta bancaria.',
      receipt: result.data?.receipt,
      receiptWarning: result.data?.receiptWarning || null
    });
  };

  const sheetTitle =
    action === 'apply'
      ? 'Aplicar anticipo'
      : action === 'refund'
        ? 'Devolver anticipo'
        : action === 'void'
          ? 'Anular anticipo'
          : 'Condiciones del anticipo';

  return (
    <M2Sheet title={sheetTitle} onClose={() => (isSaving ? null : onClose())}>
      <div className="m2-card m2-accounts-total">
        <span className="m2-meta">
          {advance.customerName} · {advance.advanceNumber || 'Anticipo'}
        </span>
        <span className="m2-amount m2-amount--xl">{formatUsd(advance.balanceUsd)}</span>
        <span className="m2-meta">
          Disponible · Tasa registrada{' '}
          {advance.exchangeRate > 0 ? formatBs(advance.exchangeRate) : 'sin registrar'}
        </span>
      </div>

      {!action ? (
        <>
          <div className="m2-card">
            <div className="m2-detail__row">
              <span>Cliente</span>
              <strong>{advance.customerName}</strong>
            </div>
            <div className="m2-detail__row">
              <span>Documento</span>
              <strong>{advance.customerDoc || '—'}</strong>
            </div>
            <div className="m2-detail__row">
              <span>Folio</span>
              <strong>{advance.advanceNumber || '—'}</strong>
            </div>
            <div className="m2-detail__row">
              <span>Fecha de recepción</span>
              <strong>{advance.receivedAt || advance.createdAt.slice(0, 10) || '—'}</strong>
            </div>
            <div className="m2-detail__row">
              <span>Estado</span>
              <strong>{advanceStatusLabel(status)}</strong>
            </div>
            <div className="m2-detail__row">
              <span>Moneda recibida</span>
              <strong>{advance.currency}</strong>
            </div>
            <div className="m2-detail__row">
              <span>Monto original</span>
              <strong>
                {advance.currency === 'VES'
                  ? formatBs(advance.amountOriginal)
                  : formatUsd(advance.amountOriginal)}
              </strong>
            </div>
            <div className="m2-detail__row">
              <span>Tasa del anticipo</span>
              <strong>{advance.exchangeRate > 0 ? advance.exchangeRate.toFixed(2) : 'Sin registrar'}</strong>
            </div>
            <div className="m2-detail__row">
              <span>Recibido (USD)</span>
              <strong>{formatUsd(advance.amountUsd)}</strong>
            </div>
            <div className="m2-detail__row">
              <span>Aplicado</span>
              <strong>{formatUsd(advance.appliedUsd)}</strong>
            </div>
            <div className="m2-detail__row">
              <span>Devuelto</span>
              <strong>{formatUsd(advance.refundedUsd)}</strong>
            </div>
            <div className="m2-detail__row">
              <span>Disponible</span>
              <strong>{formatUsd(advance.balanceUsd)}</strong>
            </div>
            <div className="m2-detail__row">
              <span>Método de pago</span>
              <strong>{advance.paymentMethod || '—'}</strong>
            </div>
            <div className="m2-detail__row">
              <span>Referencia</span>
              <strong>{advance.reference || '—'}</strong>
            </div>
            <div className="m2-detail__row">
              <span>Notas</span>
              <strong>{advance.notes || '—'}</strong>
            </div>
          </div>

          <div className="m2-bank-actions">
            <button
              type="button"
              className="m2-btn m2-btn--primary"
              onClick={() => void openAction('apply')}
              disabled={!canUse}
            >
              <ArrowLeftRight size={19} strokeWidth={2.4} aria-hidden="true" />
              Aplicar
            </button>
            <button
              type="button"
              className="m2-btn m2-btn--quiet"
              onClick={() => void openAction('refund')}
              disabled={!canUse}
            >
              <Undo2 size={19} strokeWidth={2.4} aria-hidden="true" />
              Devolver
            </button>
            <button
              type="button"
              className="m2-btn m2-btn--quiet"
              onClick={() => void openAction('void')}
              disabled={!canVoid}
            >
              <RotateCcw size={19} strokeWidth={2.4} aria-hidden="true" />
              Anular
            </button>
          </div>

          <div className="m2-card">
            <div className="m2-inline">
              <span className="m2-meta">Historial del anticipo</span>
              <History size={16} strokeWidth={2.2} aria-hidden="true" />
            </div>
            {movementsError ? (
              <div className="m2-stack">
                <M2Error message={movementsError} />
                <button
                  type="button"
                  className="m2-btn m2-btn--quiet m2-btn--block"
                  onClick={() => setMovementsAttempt((value) => value + 1)}
                >
                  Reintentar
                </button>
              </div>
            ) : movements === null ? (
              <M2Loading label="Cargando historial…" />
            ) : movements.length === 0 ? (
              <p className="m2-meta">Sin movimientos registrados.</p>
            ) : (
              <div className="m2-list">
                {movements.map((movement) => (
                  <div key={movement.id} className="m2-row">
                    <div className="m2-row__main">
                      <div className="m2-row__title">
                        {ADVANCE_MOVEMENT_LABELS[movement.type] || movement.type}
                      </div>
                      <div className="m2-row__sub">
                        {[
                          formatShortDate(movement.createdAt),
                          movement.receivableDoc ? `CxC ${movement.receivableDoc}` : '',
                          movement.reference
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </div>
                    </div>
                    <div className="m2-row__value">{formatUsd(movement.amountUsd)}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      ) : (
        <form
          className="m2-stack"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
          noValidate
        >
          {optionsError ? <M2Error message={optionsError} /> : null}

          {action === 'apply' ? (
            <>
              <label className="m2-field">
                <span className="m2-field__label">Cuenta por cobrar del cliente</span>
                <select
                  className="m2-select"
                  value={receivableId}
                  onChange={(event) => setReceivableId(event.target.value)}
                  disabled={isSaving || isLoadingOptions}
                >
                  <option value="">
                    {isLoadingOptions ? 'Cargando…' : 'Elige la cuenta'}
                  </option>
                  {receivables.map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.docNumber || 'CxC'} · {row.concept} · saldo {row.balanceUsd.toFixed(2)}
                    </option>
                  ))}
                </select>
                {!isLoadingOptions && receivables.length === 0 ? (
                  <span className="m2-meta">
                    Este cliente no tiene cuentas por cobrar con saldo pendiente.
                  </span>
                ) : null}
              </label>

              <label className="m2-field">
                <span className="m2-field__label">Monto a aplicar (USD)</span>
                <input
                  className="m2-input"
                  inputMode="decimal"
                  value={amount}
                  onChange={(event) => setAmount(applyAtmInput(event.target.value, 2).display)}
                  placeholder="0,00"
                  disabled={isSaving}
                />
                {selectedReceivable ? (
                  <span className="m2-meta">
                    Máximo:{' '}
                    {formatUsd(Math.min(advance.balanceUsd, selectedReceivable.balanceUsd))}
                  </span>
                ) : null}
              </label>
            </>
          ) : (
            <>
              <label className="m2-field">
                <span className="m2-field__label">
                  {action === 'refund' ? 'Cuenta bancaria de salida' : 'Cuenta bancaria de la devolución'}
                </span>
                <select
                  className="m2-select"
                  value={bankId}
                  onChange={(event) => setBankId(event.target.value)}
                  disabled={isSaving || isLoadingOptions}
                >
                  <option value="">{isLoadingOptions ? 'Cargando…' : 'Elige la cuenta'}</option>
                  {bankAccounts.map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.name} · {account.currency} · saldo {roundMoney(account.balance || 0).toFixed(2)}
                    </option>
                  ))}
                </select>
              </label>

              {action === 'refund' ? (
                <div className="m2-grid-2">
                  <label className="m2-field">
                    <span className="m2-field__label">Monto a devolver (USD)</span>
                    <input
                      className="m2-input"
                      inputMode="decimal"
                      value={amount}
                      onChange={(event) => setAmount(applyAtmInput(event.target.value, 2).display)}
                      placeholder="0,00"
                      disabled={isSaving}
                    />
                  </label>
                  <label className="m2-field">
                    <span className="m2-field__label">Tasa de la devolución</span>
                    <input
                      className="m2-input"
                      inputMode="decimal"
                      value={rateText}
                      onChange={(event) => setRateText(event.target.value)}
                      placeholder="0,00"
                      disabled={isSaving}
                    />
                  </label>
                </div>
              ) : (
                <p className="m2-meta">
                  Se devolverá {formatUsd(advance.balanceUsd)} a la cuenta bancaria y el anticipo
                  quedará ANULADO. No se borra: la trazabilidad se conserva.
                </p>
              )}
            </>
          )}

          <label className="m2-field">
            <span className="m2-field__label">Referencia</span>
            <input
              className="m2-input"
              value={reference}
              onChange={(event) => setReference(event.target.value)}
              placeholder="Opcional"
              disabled={isSaving}
            />
          </label>

          <label className="m2-field">
            <span className="m2-field__label">
              {action === 'void' ? 'Motivo' : 'Observación'}
            </span>
            <input
              className="m2-input"
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              placeholder="Opcional"
              disabled={isSaving}
            />
          </label>

          {action === 'apply' ? (
            <div className="m2-transfer-preview">
              <span className="m2-meta">Saldo del anticipo después</span>
              <span className="m2-amount m2-amount--md">
                {formatUsd(Math.max(0, advance.balanceUsd - parsedAmount))}
              </span>
              {selectedReceivable ? (
                <span className="m2-meta">
                  Saldo de la CxC después:{' '}
                  {formatUsd(Math.max(0, selectedReceivable.balanceUsd - parsedAmount))}
                </span>
              ) : null}
            </div>
          ) : action === 'refund' ? (
            <div className="m2-transfer-preview">
              <span className="m2-meta">Saldo del anticipo después</span>
              <span className="m2-amount m2-amount--md">
                {formatUsd(Math.max(0, advance.balanceUsd - parsedAmount))}
              </span>
              {selectedBank ? (
                <span className="m2-meta">
                  Salida de la cuenta:{' '}
                  {selectedBank.currency === 'VES'
                    ? formatBs(roundMoney(parsedAmount * (parsedRate || 1)))
                    : formatUsd(parsedAmount)}
                </span>
              ) : null}
            </div>
          ) : null}

          {formError ? <M2Error message={formError} /> : null}

          <div className="m2-sheet__actions">
            <button
              type="submit"
              className="m2-btn m2-btn--primary m2-btn--block"
              disabled={isSaving || isLoadingOptions}
            >
              {isSaving
                ? 'Guardando…'
                : action === 'apply'
                  ? 'Aplicar anticipo'
                  : action === 'refund'
                    ? 'Registrar devolución'
                    : 'Anular y devolver'}
            </button>
            <button
              type="button"
              className="m2-btn m2-btn--quiet m2-btn--block"
              onClick={() => setAction(null)}
              disabled={isSaving}
            >
              Volver a las condiciones
            </button>
          </div>
        </form>
      )}
    </M2Sheet>
  );
}

/** Reporte de anticipos adaptado a Móvil 2, con retorno a la pantalla de anticipos. */
export function Mobile2AdvancesReportScreen() {
  const navigate = useNavigate();
  const [report, setReport] = useState<M2AdvancesReport | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setIsLoading(true);
    loadAdvancesReport().then((result) => {
      if (!active) return;
      if (result.ok) {
        setReport(result.data || null);
        setError(null);
      } else {
        setError(result.error || 'No se pudo generar el reporte.');
      }
      setIsLoading(false);
    });
    return () => {
      active = false;
    };
  }, [attempt]);

  const summary = report?.summary;
  const rows = report?.records || [];
  const byCustomer = report?.byCustomer || [];
  const goBack = () => navigate('/movil2/cuentas/anticipos');

  return (
    <AccountsFrame
      title="Reporte de anticipos"
      backTo="/movil2/cuentas/anticipos"
      backLabel="Volver a anticipos"
    >
      {isLoading ? (
        <M2Loading label="Calculando anticipos…" />
      ) : error ? (
        <div className="m2-stack">
          <M2Error message={error} />
          <button
            type="button"
            className="m2-btn m2-btn--quiet m2-btn--block"
            onClick={() => setAttempt((value) => value + 1)}
          >
            Reintentar
          </button>
        </div>
      ) : (
        <>
          <div className="m2-accounts-reportgrid">
            <div className="m2-card m2-accounts-reportcard">
              <span className="m2-meta">A favor</span>
              <span className="m2-amount m2-amount--md m2-tone-up">
                {formatUsd(summary?.availableUsd || 0)}
              </span>
            </div>
            <div className="m2-card m2-accounts-reportcard">
              <span className="m2-meta">Recibido</span>
              <span className="m2-amount m2-amount--md">{formatUsd(summary?.totalUsd || 0)}</span>
            </div>
            <div className="m2-card m2-accounts-reportcard">
              <span className="m2-meta">Aplicado a CxC</span>
              <span className="m2-amount m2-amount--md">{formatUsd(summary?.appliedUsd || 0)}</span>
            </div>
            <div className="m2-card m2-accounts-reportcard">
              <span className="m2-meta">Devuelto</span>
              <span className="m2-amount m2-amount--md m2-tone-down">
                {formatUsd(summary?.refundedUsd || 0)}
              </span>
            </div>
          </div>

          <div className="m2-card m2-accounts-total">
            <span className="m2-meta">Saldo a favor por cliente</span>
            {byCustomer.length === 0 ? (
              <span className="m2-meta">Sin saldos disponibles.</span>
            ) : (
              byCustomer.map((row) => (
                <div key={row.customerId || row.customerName} className="m2-inline">
                  <span>{row.customerName}</span>
                  <strong>{formatUsd(row.availableUsd)}</strong>
                </div>
              ))
            )}
          </div>

          <div className="m2-card m2-card--flat">
            <div className="m2-card__body">
              <div className="m2-meta" style={{ marginBottom: 4 }}>
                {rows.length} {rows.length === 1 ? 'anticipo registrado' : 'anticipos registrados'}
              </div>
              <div className="m2-list">
                {rows.map((row) => {
                  const status = advanceStatusOf(row);
                  return (
                    <div key={row.id} className="m2-row">
                      <div className="m2-row__main">
                        <div className="m2-row__title">{row.customerName}</div>
                        <div className="m2-row__sub">
                          {[row.advanceNumber, advanceStatusLabel(status)]
                            .filter(Boolean)
                            .join(' · ')}
                        </div>
                      </div>
                      <div className="m2-row__value">
                        {formatUsd(row.amountUsd)}
                        <div className="m2-row__sub" style={{ fontWeight: 400 }}>
                          Disp. {formatUsd(row.balanceUsd)}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          <button type="button" className="m2-btn m2-btn--quiet m2-btn--block" onClick={goBack}>
            <ArrowLeft size={17} strokeWidth={2.4} aria-hidden="true" />
            Volver a anticipos
          </button>
        </>
      )}
    </AccountsFrame>
  );
}

export function Mobile2ReceivablesScreen() {
  const navigate = useNavigate();
  return (
    <div className="m2-screen">
      <div className="m2-inline m2-reuse-head">
        <button
          type="button"
          className="m2-editor__back"
          onClick={() => navigate('/movil2/cuentas')}
          aria-label="Volver a cuentas"
        >
          <ArrowLeft size={22} strokeWidth={2.5} />
        </button>
        <button
          type="button"
          className="m2-editor__back"
          onClick={() => navigate('/movil2')}
          aria-label="Ir al inicio"
          title="Inicio"
        >
          <House size={20} strokeWidth={2.2} />
        </button>
      </div>
      {/* Misma pantalla de fiado del menú principal, no una copia. */}
      <Mobile2Credits />
    </div>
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

const RECEIPT_PRINT_FORMATS: { value: ReceiptFormat; label: string }[] = [
  { value: 'letter', label: 'Carta' },
  { value: '80mm', label: '80 mm' },
  { value: '58mm', label: '58 mm' }
];

type ReceiptAction = 'pdf' | 'print';

export function Mobile2ReceiptsScreen() {
  const navigate = useNavigate();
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
          valueSub: row.issuedAt ? row.issuedAt.slice(0, 10) : formatBs(roundMoney(row.amountUsd * rate)),
          onClick: () => navigate(`/movil2/cuentas/comprobantes/${row.id}`)
        }))}
        isLoading={isLoading}
        error={error}
        emptyTitle="Sin comprobantes"
        emptyHint="Los comprobantes de cobros, pagos y anticipos aparecerán aquí."
      />

    </AccountsFrame>
  );
}

/** Pantalla de un comprobante: se abre desde la lista y retorna a ella. */
export function Mobile2ReceiptDetailScreen() {
  const navigate = useNavigate();
  const { receiptId = '' } = useParams();
  const rate = getActiveExchangeRate();
  const { message, show } = useToast();

  const [detail, setDetail] = useState<OperationReceiptRow | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState<ReceiptAction | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [printFormat, setPrintFormat] = useState<ReceiptFormat>('letter');
  const [viewing, setViewing] = useState<OperationReceiptRow | null>(null);

  useEffect(() => {
    let active = true;
    setIsLoading(true);
    setError(null);
    // Ver, PDF e Imprimir responden de inmediato con el detalle ya cargado.
    loadReceiptDetail(receiptId).then((result) => {
      if (!active) return;
      if (result.ok && result.data) {
        setDetail(result.data);
      } else {
        setError(
          result.ok ? 'Comprobante no encontrado.' : result.error || 'No se pudo cargar el comprobante.'
        );
      }
      setIsLoading(false);
    });
    return () => {
      active = false;
    };
  }, [receiptId, attempt]);

  const goBack = () => navigate('/movil2/cuentas/comprobantes');

  const handleView = () => {
    if (!detail || busy) return;
    setActionError(null);
    setViewing(detail);
  };

  const handleDownload = async () => {
    if (!detail || busy) return;
    setActionError(null);
    setBusy('pdf');
    try {
      const fileName = await downloadOperationReceiptPdf(detail);
      show(`PDF descargado: ${fileName}`);
    } catch {
      setActionError('No se pudo generar el PDF del comprobante.');
    } finally {
      setBusy(null);
    }
  };

  const handlePrint = async () => {
    if (!detail || busy) return;
    setActionError(null);
    setBusy('print');
    try {
      // Se invoca sin esperar antes para abrir la ventana dentro del toque.
      await printOperationReceipt(detail, printFormat);
    } catch (err: unknown) {
      const text = err instanceof Error ? err.message : '';
      setActionError(text || 'No se pudo abrir la impresión del comprobante.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <AccountsFrame
      title="Comprobante"
      backTo="/movil2/cuentas/comprobantes"
      backLabel="Volver a comprobantes"
    >
      {isLoading ? <M2Loading label="Cargando comprobante…" /> : null}

      {!isLoading && error ? (
        <div className="m2-stack">
          <M2Error message={error} />
          <button
            type="button"
            className="m2-btn m2-btn--quiet m2-btn--block"
            onClick={() => setAttempt((value) => value + 1)}
          >
            Reintentar
          </button>
        </div>
      ) : null}

      {!isLoading && detail ? (
        <>
          <div className="m2-receipt-sheet">
            <div className="m2-receipt-sheet__head">
              <span className="m2-receipt-sheet__type">
                {RECEIPT_LABELS[detail.receipt_type] || detail.receipt_type || 'Comprobante'}
              </span>
              <strong className="m2-receipt-sheet__number">
                N.º {detail.receipt_number || '—'}
              </strong>
            </div>
            <div className="m2-receipt-sheet__meta">
              <span>{detail.party_name || 'Sin tercero'}</span>
              <span>{formatShortDate(detail.issued_at)}</span>
            </div>
            <div className="m2-receipt-sheet__amounts">
              <span className="m2-receipt-sheet__usd">{formatUsd(detail.amount_usd)}</span>
              <span className="m2-receipt-sheet__ves">
                {detail.amount_ves > 0
                  ? formatBs(detail.amount_ves)
                  : formatBs(roundMoney(detail.amount_usd * rate))}
              </span>
            </div>
          </div>

          <div className="m2-card m2-receipt-print">
            <span className="m2-meta">Formato de impresión</span>
            <div className="m2-chips" role="group" aria-label="Formato de impresión">
              {RECEIPT_PRINT_FORMATS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className={`m2-chip${printFormat === option.value ? ' is-active' : ''}`}
                  aria-pressed={printFormat === option.value}
                  onClick={() => setPrintFormat(option.value)}
                  disabled={busy !== null}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>

          <div className="m2-receipt__actions m2-receipt__actions--4">
            <button
              type="button"
              className="m2-btn m2-btn--primary"
              onClick={handleView}
              disabled={busy !== null}
            >
              <Eye size={18} strokeWidth={2.3} aria-hidden="true" />
              Ver
            </button>
            <button
              type="button"
              className="m2-btn m2-btn--yellow"
              onClick={handleDownload}
              disabled={busy !== null}
            >
              <Download size={18} strokeWidth={2.3} aria-hidden="true" />
              {busy === 'pdf' ? 'Generando…' : 'PDF'}
            </button>
            <button
              type="button"
              className="m2-btn"
              onClick={handlePrint}
              disabled={busy !== null}
            >
              <Printer size={18} strokeWidth={2.3} aria-hidden="true" />
              {busy === 'print' ? 'Abriendo…' : 'Imprimir'}
            </button>
            <button
              type="button"
              className="m2-btn m2-btn--quiet"
              onClick={goBack}
              disabled={busy !== null}
            >
              <X size={18} strokeWidth={2.3} aria-hidden="true" />
              Cerrar
            </button>
          </div>

          {actionError ? <M2Error message={actionError} /> : null}
        </>
      ) : null}

      <OperationReceiptModal receipt={viewing} onClose={() => setViewing(null)} />
      <M2Toast message={message} />
    </AccountsFrame>
  );
}

type ReportSectionId = 'banks' | 'receivables' | 'payables' | 'advances';

const REPORT_SECTIONS: Array<{
  id: ReportSectionId;
  label: string;
  emptyTitle: string;
  emptyHint: string;
}> = [
  {
    id: 'banks',
    label: 'Bancos',
    emptyTitle: 'Sin cuentas bancarias',
    emptyHint: 'Agrega una cuenta bancaria para ver su saldo aquí.'
  },
  {
    id: 'receivables',
    label: 'Por cobrar',
    emptyTitle: 'Sin cuentas por cobrar',
    emptyHint: 'Los fiados y créditos pendientes aparecerán aquí.'
  },
  {
    id: 'payables',
    label: 'Por pagar y gastos',
    emptyTitle: 'Sin cuentas por pagar',
    emptyHint: 'Las facturas pendientes y los gastos por pagar aparecerán aquí.'
  },
  {
    id: 'advances',
    label: 'Anticipos',
    emptyTitle: 'Sin anticipos',
    emptyHint: 'Los anticipos de clientes con saldo aparecerán aquí.'
  }
];

const payablePaid = (item: M2Payable): boolean => {
  const status = item.status.toUpperCase();
  return status === 'PAGADO' || status === 'PAGADA' || item.balanceUsd <= 0.009;
};

const expensePaid = (expense: M2Expense): boolean =>
  expense.status.toUpperCase() === 'PAGADO';

/** Un gasto ya pagado o enviado a cuentas por pagar no se cuenta dos veces. */
const expenseAttended = (expense: M2Expense): boolean =>
  expensePaid(expense) || /En cuentas por pagar:/i.test(expense.notes || '');

const expenseExchangeRate = (expense: M2Expense, fallbackRate: number): number =>
  expense.exchangeRate > 0 ? expense.exchangeRate : fallbackRate > 0 ? fallbackRate : 1;

/** Monto del gasto en USD usando su tasa histórica cuando existe. */
const expenseUsdValue = (expense: M2Expense, fallbackRate: number): number => {
  const exchangeRate = expenseExchangeRate(expense, fallbackRate);
  return expense.currency === 'VES'
    ? roundMoney(expense.amount / exchangeRate)
    : roundMoney(expense.amount);
};

const uniqueMethods = (methods: Array<string | null | undefined>): string[] =>
  Array.from(new Set(methods.map((method) => String(method || '').trim()).filter(Boolean)));

const matchesMethodFilter = (methods: string[], filter: string): boolean => {
  if (filter === 'all') return true;
  if (filter === 'none') return methods.length === 0;
  return methods.includes(filter);
};

const methodsSummary = (methods: string[]): string =>
  methods.length > 0 ? methods.join(', ') : 'Sin pago';

function fallbackBusinessSnapshot() {
  const profile = getBusinessProfile();
  return {
    name: profile.businessName,
    rif: profile.rif,
    address: profile.address,
    phone: profile.phone,
    email: profile.email,
    whatsapp: profile.whatsapp,
    slogan: profile.slogan
  };
}

/** Documento de respaldo de un gasto cuando aún no tiene comprobante emitido. */
function buildFallbackExpenseDocument(expense: M2Expense, rate: number): OperationReceiptRow {
  const exchangeRate = expenseExchangeRate(expense, rate);
  const amountUsd = expenseUsdValue(expense, rate);
  const amountVes =
    expense.currency === 'VES'
      ? roundMoney(expense.amount)
      : roundMoney(amountUsd * exchangeRate);
  const shortId = expense.id.replace(/-/g, '').slice(0, 8).toUpperCase() || 'GASTO';
  return {
    id: '',
    receipt_number: `EXP-${shortId}`,
    receipt_type: 'GASTO',
    issued_at: expense.createdAt || new Date().toISOString(),
    issued_by: 'Sistema',
    party_type: 'GASTO',
    party_name: expense.name,
    party_doc: null,
    doc_number: null,
    concept: [expense.name, expense.category].filter(Boolean).join(' · '),
    amount_usd: amountUsd,
    amount_ves: amountVes,
    exchange_rate: exchangeRate,
    currency: expense.currency,
    payment_method: 'Registro de gasto',
    reference: expense.description || null,
    balance_before_usd: null,
    balance_after_usd: amountUsd,
    status: expense.status || 'PENDIENTE',
    snapshot: {
      receiptType: 'GASTO',
      receiptTypeLabel: 'COMPROBANTE DE GASTO',
      business: fallbackBusinessSnapshot(),
      party: { type: 'GASTO', id: null, name: expense.name, doc: null, phone: null, email: null }
    }
  };
}

/** Documento de respaldo de una cuenta por pagar sin comprobante de pago. */
function buildFallbackPayableDocument(payable: M2Payable, rate: number): OperationReceiptRow {
  const exchangeRate = rate > 0 ? rate : 1;
  return {
    id: '',
    receipt_number: payable.docNumber || 'S/N',
    receipt_type: 'CUENTA_POR_PAGAR',
    issued_at:
      payable.createdAt ||
      (payable.issueDate ? `${payable.issueDate}T00:00:00` : new Date().toISOString()),
    issued_by: 'Sistema',
    party_type: 'PROVEEDOR',
    party_name: payable.supplierName,
    party_doc: payable.supplierDoc || null,
    doc_number: payable.docNumber || null,
    concept: payable.concept || 'Cuenta por pagar',
    amount_usd: payable.totalUsd,
    amount_ves: roundMoney(payable.totalUsd * exchangeRate),
    exchange_rate: exchangeRate,
    currency: 'USD',
    payment_method: 'Cuenta por pagar',
    reference: payable.origin || null,
    balance_before_usd: payable.totalUsd,
    balance_after_usd: payable.balanceUsd,
    status: payable.status || 'PENDIENTE',
    snapshot: {
      receiptType: 'CUENTA_POR_PAGAR',
      receiptTypeLabel: 'COMPROBANTE DE CUENTA POR PAGAR',
      business: fallbackBusinessSnapshot(),
      party: {
        type: 'PROVEEDOR',
        id: payable.supplierId || null,
        name: payable.supplierName,
        doc: payable.supplierDoc || null,
        phone: payable.supplierPhone || null,
        email: payable.supplierEmail || null
      }
    }
  };
}

function ReportMethodFilter({
  methods,
  includeNone,
  value,
  onChange
}: {
  methods: string[];
  includeNone: boolean;
  value: string;
  onChange: (next: string) => void;
}) {
  if (methods.length === 0 && !includeNone) return null;
  return (
    <div className="m2-chips m2-report-chips" role="group" aria-label="Filtrar por método de pago">
      <button
        type="button"
        className={`m2-chip${value === 'all' ? ' is-active' : ''}`}
        onClick={() => onChange('all')}
      >
        Todos
      </button>
      {methods.map((method) => (
        <button
          key={method}
          type="button"
          className={`m2-chip${value === method ? ' is-active' : ''}`}
          onClick={() => onChange(method)}
        >
          {method}
        </button>
      ))}
      {includeNone ? (
        <button
          type="button"
          className={`m2-chip${value === 'none' ? ' is-active' : ''}`}
          onClick={() => onChange('none')}
        >
          Sin pago
        </button>
      ) : null}
    </div>
  );
}

interface ReportPayableItem {
  key: string;
  kind: 'payable' | 'expense';
  id: string;
  title: string;
  subtitle: string;
  amountUsd: number;
  dueDate: string;
  methods: string[];
  payable?: M2Payable;
  expense?: M2Expense;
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
    expenses: M2Expense[];
    advances: M2Advance[];
  } | null>(null);
  const [sales, setSales] = useState<SalesReport | null>(null);
  const [period, setPeriod] = useState<Period>('day');

  const [detailSection, setDetailSection] = useState<ReportSectionId | null>(null);
  const sectionRef = useRef<ReportSectionId | null>(null);
  const [methodFilter, setMethodFilter] = useState('all');
  const [expensePayments, setExpensePayments] = useState<Record<string, M2ExpensePayment[]>>({});
  const [expensePaymentsState, setExpensePaymentsState] = useState({
    loaded: false,
    error: null as string | null
  });
  const [paymentsAttempt, setPaymentsAttempt] = useState(0);
  const [docLoadingId, setDocLoadingId] = useState<string | null>(null);
  const [detailDocument, setDetailDocument] = useState<OperationReceiptRow | null>(null);

  useEffect(() => {
    let active = true;
    const run = async () => {
      const [banks, receivables, payables, expenses, advances, salesResult] = await Promise.all([
        loadBankAccounts(),
        loadReceivables(),
        loadPayables(),
        loadExpenses(),
        loadCustomerAdvances(),
        loadSalesReport()
      ]);
      if (!active) return;
      if (!banks.ok || !receivables.ok || !payables.ok || !expenses.ok || !advances.ok) {
        setError('No se pudieron cargar todas las cuentas.');
      }
      setData({
        banks: banks.data || [],
        receivables: receivables.data || [],
        payables: payables.data || [],
        expenses: expenses.data || [],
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

  const pending = useMemo(() => {
    const payables = (data?.payables || []).filter((row) => !payablePaid(row));
    const expenses = (data?.expenses || []).filter((row) => !expenseAttended(row));
    const receivables = (data?.receivables || []).filter((row) => !receivablePaid(row));
    const receivableTotal = roundMoney(receivables.reduce((sum, row) => sum + row.balanceUsd, 0));
    const payableTotal = roundMoney(payables.reduce((sum, row) => sum + row.balanceUsd, 0));
    const expenseTotal = roundMoney(
      expenses.reduce((sum, row) => sum + expenseUsdValue(row, rate), 0)
    );
    return {
      receivables,
      payables,
      expenses,
      receivableTotal,
      payableTotal,
      expenseTotal,
      payableAndExpenses: roundMoney(payableTotal + expenseTotal)
    };
  }, [data, rate]);

  const totals = useMemo(() => {
    const banks = data?.banks || [];
    const bankUsd = roundMoney(
      banks.filter((row) => row.currency === 'USD').reduce((sum, row) => sum + (row.balance || 0), 0)
    );
    const bankVes = roundMoney(
      banks.filter((row) => row.currency === 'VES').reduce((sum, row) => sum + (row.balance || 0), 0)
    );
    const advance = roundMoney(
      (data?.advances || []).reduce((sum, row) => sum + row.balanceUsd, 0)
    );
    const net = roundMoney(
      bankUsd + pending.receivableTotal - pending.payableAndExpenses - advance
    );
    return {
      bankUsd,
      bankVes,
      receivable: pending.receivableTotal,
      payable: pending.payableAndExpenses,
      advance,
      net
    };
  }, [data, pending]);

  // Pagos de gastos bajo demanda: se consultan al abrir el detalle de Por pagar y gastos.
  useEffect(() => {
    if (detailSection !== 'payables') return;
    const pendingExpenses = pending.expenses;
    if (pendingExpenses.length === 0) {
      setExpensePayments({});
      setExpensePaymentsState({ loaded: true, error: null });
      return;
    }
    let active = true;
    setExpensePaymentsState({ loaded: false, error: null });
    Promise.all(
      pendingExpenses.map(async (expense) => ({
        id: expense.id,
        result: await loadExpensePayments(expense.id)
      }))
    ).then((results) => {
      if (!active) return;
      const next: Record<string, M2ExpensePayment[]> = {};
      let failed = false;
      for (const { id, result } of results) {
        if (result.ok) {
          next[id] = result.data || [];
        } else {
          next[id] = [];
          failed = true;
        }
      }
      setExpensePayments(next);
      setExpensePaymentsState({
        loaded: true,
        error: failed ? 'No se pudieron cargar todos los pagos de gastos.' : null
      });
    });
    return () => {
      active = false;
    };
  }, [detailSection, paymentsAttempt, pending.expenses]);

  const periodSales = useMemo(() => {
    if (!sales) return [];
    return sales.sales.filter(
      (sale) => (!sale.status || sale.status === 'COMPLETADA') && isInPeriod(sale.createdAt, period)
    );
  }, [sales, period]);
  const periodTotal = roundMoney(periodSales.reduce((sum, sale) => sum + sale.totalUsd, 0));

  const receivableItems = useMemo(
    () =>
      pending.receivables.map((row) => ({
        row,
        methods: uniqueMethods(row.payments.map((payment) => payment.method))
      })),
    [pending.receivables]
  );

  const receivableMethods = useMemo(() => {
    const all = new Set<string>();
    receivableItems.forEach((item) => item.methods.forEach((method) => all.add(method)));
    return Array.from(all).sort((a, b) => a.localeCompare(b, 'es'));
  }, [receivableItems]);

  const hasReceivableWithoutPayments = receivableItems.some((item) => item.methods.length === 0);
  const visibleReceivables = receivableItems.filter((item) =>
    matchesMethodFilter(item.methods, methodFilter)
  );
  const visibleReceivableTotal = roundMoney(
    visibleReceivables.reduce((sum, item) => sum + item.row.balanceUsd, 0)
  );

  const payableItems = useMemo<ReportPayableItem[]>(() => {
    const list: ReportPayableItem[] = [
      ...pending.payables.map((payable) => ({
        key: `payable:${payable.id}`,
        kind: 'payable' as const,
        id: payable.id,
        title: payable.supplierName,
        subtitle: ['Cuenta por pagar', payable.docNumber, payable.concept].filter(Boolean).join(' · '),
        amountUsd: payable.balanceUsd,
        dueDate: payable.dueDate || payable.issueDate || payable.createdAt,
        methods: uniqueMethods(payable.payments.map((payment) => payment.method)),
        payable
      })),
      ...pending.expenses.map((expense) => ({
        key: `expense:${expense.id}`,
        kind: 'expense' as const,
        id: expense.id,
        title: expense.name,
        subtitle: ['Gasto', expense.category, expense.description].filter(Boolean).join(' · '),
        amountUsd: expenseUsdValue(expense, rate),
        dueDate: expense.dueDate || expense.createdAt,
        methods: uniqueMethods(
          (expensePayments[expense.id] || []).map((payment) => payment.method)
        ),
        expense
      }))
    ];
    return list.sort((a, b) => {
      const left = a.dueDate || '';
      const right = b.dueDate || '';
      if (left && right && left !== right) return left.localeCompare(right);
      if (left && !right) return -1;
      if (!left && right) return 1;
      return a.title.localeCompare(b.title, 'es');
    });
  }, [pending.payables, pending.expenses, expensePayments, rate]);

  const payableMethods = useMemo(() => {
    const all = new Set<string>();
    payableItems.forEach((item) => item.methods.forEach((method) => all.add(method)));
    return Array.from(all).sort((a, b) => a.localeCompare(b, 'es'));
  }, [payableItems]);

  const hasPayableWithoutPayments = payableItems.some((item) => item.methods.length === 0);
  const visiblePayableItems = payableItems.filter((item) =>
    matchesMethodFilter(item.methods, methodFilter)
  );
  const visiblePayableTotal = roundMoney(
    visiblePayableItems.reduce((sum, item) => sum + item.amountUsd, 0)
  );

  const needsExpensePayments = pending.expenses.length > 0;

  const activeSection = REPORT_SECTIONS.find((section) => section.id === detailSection) || null;

  const openSection = (section: ReportSectionId) => {
    sectionRef.current = section;
    setDetailSection(section);
    setMethodFilter('all');
    if (section === 'payables') {
      setExpensePaymentsState({ loaded: false, error: null });
    }
  };

  const closeSection = () => {
    sectionRef.current = null;
    setDetailSection(null);
    setMethodFilter('all');
  };

  const goTo = (path: string) => {
    closeSection();
    navigate(path);
  };

  const openPayableDocument = async (item: ReportPayableItem) => {
    if (docLoadingId) return;
    setDocLoadingId(item.key);
    try {
      if (item.kind === 'expense' && item.expense) {
        const found = await loadOperationReceipts({
          type: 'GASTO',
          operationId: item.expense.id,
          limit: 1
        });
        if (sectionRef.current !== 'payables') return;
        setDetailDocument(
          found.ok && found.data && found.data[0]
            ? found.data[0]
            : buildFallbackExpenseDocument(item.expense, rate)
        );
        return;
      }
      if (item.kind === 'payable' && item.payable) {
        const payable = item.payable;
        const found = await loadOperationReceipts({
          type: 'PAGO_CXP',
          partyId: payable.supplierId || undefined,
          limit: 200
        });
        if (sectionRef.current !== 'payables') return;
        const match =
          found.ok && found.data
            ? found.data.find((row) => String(row.snapshot?.payable?.id || '') === payable.id)
            : undefined;
        setDetailDocument(match || buildFallbackPayableDocument(payable, rate));
      }
    } finally {
      setDocLoadingId(null);
    }
  };

  const sectionSummary = (section: ReportSectionId): string => {
    if (section === 'banks') {
      const count = data?.banks.length || 0;
      return `${count} ${count === 1 ? 'cuenta' : 'cuentas'} · ${formatUsd(totals.bankUsd)} · ${formatBs(totals.bankVes)}`;
    }
    if (section === 'receivables') {
      const count = pending.receivables.length;
      return `${count} ${count === 1 ? 'pendiente' : 'pendientes'} · ${formatUsd(totals.receivable)}`;
    }
    if (section === 'payables') {
      const count = pending.payables.length + pending.expenses.length;
      return `${count} ${count === 1 ? 'pendiente' : 'pendientes'} · ${formatUsd(totals.payable)}`;
    }
    const count = data?.advances.length || 0;
    return `${count} ${count === 1 ? 'cliente' : 'clientes'} · ${formatUsd(totals.advance)}`;
  };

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
              <span className="m2-meta">Por pagar y gastos</span>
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
            <span className="m2-meta">Bancos + por cobrar − por pagar y gastos − anticipos</span>
          </div>

          <div className="m2-card m2-stack">
            <span className="m2-meta">Detalle de cuentas</span>
            <div className="m2-list">
              {REPORT_SECTIONS.map((section) => (
                <button
                  key={section.id}
                  type="button"
                  className="m2-row m2-row--action m2-report-section"
                  onClick={() => openSection(section.id)}
                >
                  <div className="m2-row__main">
                    <div className="m2-row__title">{section.label}</div>
                    <div className="m2-row__sub">{sectionSummary(section.id)}</div>
                    <span className="m2-report-section__cta">Ver detalle de la cuenta</span>
                  </div>
                  <ChevronRight
                    size={16}
                    strokeWidth={2.4}
                    className="m2-row__chevron"
                    aria-hidden="true"
                  />
                </button>
              ))}
            </div>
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
              onClick={() =>
                navigate('/movil2/ventas', { state: { from: '/movil2/cuentas/reporte' } })
              }
            >
              Ver detalle de ventas
            </button>
          </div>
        </>
      )}

      {detailSection && activeSection ? (
        <M2Sheet title={activeSection.label} onClose={closeSection}>
          {detailSection === 'banks' ? (
            <>
              <div className="m2-accounts-reportgrid">
                <div className="m2-card m2-accounts-reportcard">
                  <span className="m2-meta">Saldo en USD</span>
                  <span className="m2-amount m2-amount--md">{formatUsd(totals.bankUsd)}</span>
                </div>
                <div className="m2-card m2-accounts-reportcard">
                  <span className="m2-meta">Saldo en Bs</span>
                  <span className="m2-amount m2-amount--md">{formatBs(totals.bankVes)}</span>
                </div>
              </div>
              {(data?.banks.length || 0) === 0 ? (
                <M2Empty title={activeSection.emptyTitle} hint={activeSection.emptyHint} />
              ) : (
                <div className="m2-card m2-card--flat">
                  <div className="m2-card__body">
                    <div className="m2-list">
                      {(data?.banks || []).map((account) => (
                        <button
                          key={account.id}
                          type="button"
                          className="m2-row m2-row--action m2-report-row"
                          onClick={() => goTo(`/movil2/cuentas/bancos/${account.id}`)}
                        >
                          <div className="m2-row__main">
                            <div className="m2-row__title">{account.name}</div>
                            <div className="m2-row__sub">
                              {account.type} · {account.currency}
                            </div>
                          </div>
                          <div className="m2-row__value">
                            {account.currency === 'VES'
                              ? formatBs(account.balance || 0)
                              : formatUsd(account.balance || 0)}
                          </div>
                          <ChevronRight
                            size={16}
                            strokeWidth={2.4}
                            className="m2-row__chevron"
                            aria-hidden="true"
                          />
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </>
          ) : null}

          {detailSection === 'receivables' ? (
            <>
              <ReportMethodFilter
                methods={receivableMethods}
                includeNone={hasReceivableWithoutPayments}
                value={methodFilter}
                onChange={setMethodFilter}
              />
              <div className="m2-card m2-accounts-total">
                <span className="m2-meta">Saldo por cobrar</span>
                <span className="m2-amount m2-amount--xl">{formatUsd(visibleReceivableTotal)}</span>
                <span className="m2-meta">
                  {visibleReceivables.length} de {receivableItems.length}{' '}
                  {receivableItems.length === 1 ? 'cuenta' : 'cuentas'} ·{' '}
                  {formatBs(roundMoney(visibleReceivableTotal * rate))}
                </span>
              </div>
              {receivableItems.length === 0 ? (
                <M2Empty title={activeSection.emptyTitle} hint={activeSection.emptyHint} />
              ) : visibleReceivables.length === 0 ? (
                <M2Empty
                  title="Sin cuentas con ese filtro"
                  hint="Cambia el método de pago para ver otras cuentas."
                />
              ) : (
                <div className="m2-card m2-card--flat">
                  <div className="m2-card__body">
                    <div className="m2-list">
                      {visibleReceivables.map(({ row, methods }) => (
                        <div key={row.id} className="m2-row m2-report-row">
                          <div className="m2-row__main">
                            <div className="m2-row__title">{row.customerName}</div>
                            <div className="m2-row__sub">
                              {[row.docNumber, methodsSummary(methods)].filter(Boolean).join(' · ')}
                            </div>
                          </div>
                          <div className="m2-row__value">
                            {formatUsd(row.balanceUsd)}
                            <div className="m2-row__sub">
                              {row.dueDate ? `Vence ${row.dueDate.slice(0, 10)}` : 'Sin vencimiento'}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}
              <button
                type="button"
                className="m2-btn m2-btn--quiet m2-btn--block"
                onClick={() => goTo('/movil2/cuentas/cobrar')}
              >
                Ver cuentas por cobrar
              </button>
            </>
          ) : null}

          {detailSection === 'payables' ? (
            needsExpensePayments && expensePaymentsState.error ? (
              <div className="m2-stack">
                <M2Error message={expensePaymentsState.error} />
                <button
                  type="button"
                  className="m2-btn m2-btn--quiet m2-btn--block"
                  onClick={() => setPaymentsAttempt((value) => value + 1)}
                >
                  Reintentar
                </button>
              </div>
            ) : needsExpensePayments && !expensePaymentsState.loaded ? (
              <M2Loading label="Cargando pagos de gastos…" />
            ) : (
              <>
                <ReportMethodFilter
                  methods={payableMethods}
                  includeNone={hasPayableWithoutPayments}
                  value={methodFilter}
                  onChange={setMethodFilter}
                />
                <div className="m2-card m2-accounts-total">
                  <span className="m2-meta">Saldo por pagar y gastos</span>
                  <span className="m2-amount m2-amount--xl">{formatUsd(visiblePayableTotal)}</span>
                  <span className="m2-meta">
                    {visiblePayableItems.length} de {payableItems.length}{' '}
                    {payableItems.length === 1 ? 'pendiente' : 'pendientes'} ·{' '}
                    {formatBs(roundMoney(visiblePayableTotal * rate))}
                  </span>
                </div>
                {docLoadingId ? (
                  <span className="m2-meta" role="status">
                    Preparando documento…
                  </span>
                ) : null}
                {payableItems.length === 0 ? (
                  <M2Empty title={activeSection.emptyTitle} hint={activeSection.emptyHint} />
                ) : visiblePayableItems.length === 0 ? (
                  <M2Empty
                    title="Sin cuentas con ese filtro"
                    hint="Cambia el método de pago para ver otras cuentas."
                  />
                ) : (
                  <div className="m2-card m2-card--flat">
                    <div className="m2-card__body">
                      <div className="m2-list">
                        {visiblePayableItems.map((item) => (
                          <button
                            key={item.key}
                            type="button"
                            className="m2-row m2-row--action m2-report-row"
                            onClick={() => void openPayableDocument(item)}
                            aria-busy={docLoadingId === item.key}
                          >
                            <div className="m2-row__main">
                              <div className="m2-row__title">{item.title}</div>
                              <div className="m2-row__sub">{item.subtitle}</div>
                              <div className="m2-row__sub">
                                {methodsSummary(item.methods)}
                                {item.dueDate ? ` · Vence ${item.dueDate.slice(0, 10)}` : ''}
                              </div>
                            </div>
                            <div className="m2-row__value">{formatUsd(item.amountUsd)}</div>
                            <ChevronRight
                              size={16}
                              strokeWidth={2.4}
                              className="m2-row__chevron"
                              aria-hidden="true"
                            />
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
                <button
                  type="button"
                  className="m2-btn m2-btn--quiet m2-btn--block"
                  onClick={() => goTo('/movil2/cuentas/pagar')}
                >
                  Ver cuentas por pagar
                </button>
              </>
            )
          ) : null}

          {detailSection === 'advances' ? (
            <>
              <div className="m2-card m2-accounts-total">
                <span className="m2-meta">Anticipos de clientes</span>
                <span className="m2-amount m2-amount--xl">{formatUsd(totals.advance)}</span>
                <span className="m2-meta">
                  {(data?.advances.length || 0)}{' '}
                  {(data?.advances.length || 0) === 1 ? 'cliente' : 'clientes'} ·{' '}
                  {formatBs(roundMoney(totals.advance * rate))}
                </span>
              </div>
              {(data?.advances.length || 0) === 0 ? (
                <M2Empty title={activeSection.emptyTitle} hint={activeSection.emptyHint} />
              ) : (
                <div className="m2-card m2-card--flat">
                  <div className="m2-card__body">
                    <div className="m2-list">
                      {(data?.advances || []).map((advance) => (
                        <div key={advance.id} className="m2-row m2-report-row">
                          <div className="m2-row__main">
                            <div className="m2-row__title">{advance.customerName}</div>
                            <div className="m2-row__sub">{advance.docNumber || 'Cliente'}</div>
                          </div>
                          <div className="m2-row__value">
                            {formatUsd(advance.balanceUsd)}
                            <div className="m2-row__sub">
                              {formatBs(roundMoney(advance.balanceUsd * rate))}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}
              <button
                type="button"
                className="m2-btn m2-btn--quiet m2-btn--block"
                onClick={() => goTo('/movil2/cuentas/anticipos')}
              >
                Gestionar anticipos
              </button>
            </>
          ) : null}
        </M2Sheet>
      ) : null}

      <OperationReceiptModal
        receipt={detailDocument}
        onClose={() => setDetailDocument(null)}
      />
    </AccountsFrame>
  );
}

const PAYMENT_METHOD_TYPES = ['Pago Móvil', 'Transferencia', 'Efectivo', 'Punto de Venta'];
const PAYMENT_METHOD_CURRENCIES = ['VES', 'USD'];

/** Métodos de pago del negocio: listar, crear, editar y eliminar. */
export function Mobile2PaymentMethodsScreen() {
  const { rows, isLoading, error, reload } = useRows(loadPaymentMethods);
  const [accounts, setAccounts] = useState<M2Account[]>([]);
  const [sheet, setSheet] = useState<
    { mode: 'new' } | { mode: 'edit'; method: M2PaymentMethod } | null
  >(null);
  const [name, setName] = useState('');
  const [currency, setCurrency] = useState('VES');
  const [type, setType] = useState(PAYMENT_METHOD_TYPES[0]);
  const [bankId, setBankId] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isConfirmingDelete, setIsConfirmingDelete] = useState(false);
  const { message, show } = useToast();

  useEffect(() => {
    let active = true;
    loadBankAccounts().then((result) => {
      if (active && result.ok) setAccounts(result.data || []);
    });
    return () => {
      active = false;
    };
  }, []);

  const openNew = () => {
    setName('');
    setCurrency('VES');
    setType(PAYMENT_METHOD_TYPES[0]);
    setBankId('');
    setFormError(null);
    setIsConfirmingDelete(false);
    setSheet({ mode: 'new' });
  };

  const openEdit = (method: M2PaymentMethod) => {
    setName(method.name);
    setCurrency(method.currency || 'VES');
    setType(method.type || PAYMENT_METHOD_TYPES[0]);
    setBankId(method.bankAccountId);
    setFormError(null);
    setIsConfirmingDelete(false);
    setSheet({ mode: 'edit', method });
  };

  const closeSheet = () => {
    if (isSaving) return;
    setSheet(null);
    setFormError(null);
    setIsConfirmingDelete(false);
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (isSaving || !sheet) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setFormError('Escribe el nombre del método de pago.');
      return;
    }
    setIsSaving(true);
    setFormError(null);
    const input = { name: trimmed, currency, type, bankAccountId: bankId || null };
    const result =
      sheet.mode === 'edit'
        ? await updatePaymentMethod(sheet.method.id, input)
        : await createPaymentMethod(input);
    setIsSaving(false);
    if (!result.ok) {
      setFormError(result.error || 'No se pudo guardar el método de pago.');
      return;
    }
    setSheet(null);
    show(sheet.mode === 'edit' ? 'Método de pago actualizado.' : 'Método de pago creado.');
    reload();
  };

  const remove = async () => {
    if (isSaving || !sheet || sheet.mode !== 'edit') return;
    setIsSaving(true);
    setFormError(null);
    const result = await deletePaymentMethod(sheet.method.id);
    setIsSaving(false);
    if (!result.ok) {
      setFormError(result.error || 'No se pudo eliminar el método de pago.');
      return;
    }
    setSheet(null);
    setIsConfirmingDelete(false);
    show('Método de pago eliminado.');
    reload();
  };

  const bankName = (id: string) => accounts.find((account) => account.id === id)?.name || '';
  const currencyOptions = PAYMENT_METHOD_CURRENCIES.includes(currency)
    ? PAYMENT_METHOD_CURRENCIES
    : [currency, ...PAYMENT_METHOD_CURRENCIES];
  const typeOptions = PAYMENT_METHOD_TYPES.includes(type)
    ? PAYMENT_METHOD_TYPES
    : [type, ...PAYMENT_METHOD_TYPES];

  return (
    <AccountsFrame title="Métodos de pago">
      <button type="button" className="m2-btn m2-btn--yellow m2-btn--block" onClick={openNew}>
        <Plus size={18} strokeWidth={2.6} aria-hidden="true" />
        Nuevo método
      </button>

      <RowList
        rows={rows.map((method) => ({
          id: method.id,
          title: method.name,
          subtitle: [method.type, method.currency, bankName(method.bankAccountId)]
            .filter(Boolean)
            .join(' · '),
          value: method.currency,
          onClick: () => openEdit(method)
        }))}
        isLoading={isLoading}
        error={error}
        emptyTitle="Sin métodos de pago"
        emptyHint="Agrega los métodos con los que cobras: Pago Móvil, transferencia, efectivo o punto de venta."
      />

      {sheet ? (
        <M2Sheet
          title={sheet.mode === 'new' ? 'Nuevo método de pago' : 'Editar método de pago'}
          onClose={closeSheet}
        >
          <form className="m2-stack" onSubmit={save} noValidate>
            <label className="m2-field">
              <span className="m2-field__label">Nombre del método</span>
              <input
                className="m2-input"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="Ej. Pago Móvil Banesco, Zelle, Transferencia"
                maxLength={80}
                disabled={isSaving}
              />
            </label>

            <div className="m2-grid-2">
              <label className="m2-field">
                <span className="m2-field__label">Moneda</span>
                <select
                  className="m2-select"
                  value={currency}
                  onChange={(event) => setCurrency(event.target.value)}
                  disabled={isSaving}
                >
                  {currencyOptions.map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </select>
              </label>
              <label className="m2-field">
                <span className="m2-field__label">Tipo</span>
                <select
                  className="m2-select"
                  value={type}
                  onChange={(event) => setType(event.target.value)}
                  disabled={isSaving}
                >
                  {typeOptions.map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <label className="m2-field">
              <span className="m2-field__label">Fijar a cuenta</span>
              <select
                className="m2-select"
                value={bankId}
                onChange={(event) => setBankId(event.target.value)}
                disabled={isSaving}
              >
                <option value="">Sin fijar (efectivo u otro)</option>
                {accounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.name} · {account.currency}
                  </option>
                ))}
              </select>
              <span className="m2-meta">
                Indica a qué cuenta entra el dinero cuando cobras con este método.
              </span>
            </label>

            {formError ? <M2Error message={formError} /> : null}

            {isConfirmingDelete && sheet.mode === 'edit' ? (
              <div className="m2-confirm" role="alert">
                <p className="m2-confirm__text">
                  ¿Eliminar «{sheet.method.name}»? Dejará de aparecer al cobrar.
                </p>
                <div className="m2-sheet__actions-row">
                  <button
                    type="button"
                    className="m2-btn m2-btn--quiet"
                    onClick={() => setIsConfirmingDelete(false)}
                    disabled={isSaving}
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    className="m2-btn m2-btn--danger"
                    onClick={() => void remove()}
                    disabled={isSaving}
                  >
                    {isSaving ? 'Eliminando…' : 'Sí, eliminar'}
                  </button>
                </div>
              </div>
            ) : (
              <div className="m2-sheet__actions">
                <button
                  type="submit"
                  className="m2-btn m2-btn--primary m2-btn--block"
                  disabled={isSaving}
                >
                  {isSaving
                    ? 'Guardando…'
                    : sheet.mode === 'new'
                      ? 'Crear método'
                      : 'Guardar cambios'}
                </button>
                {sheet.mode === 'edit' ? (
                  <button
                    type="button"
                    className="m2-btn m2-btn--quiet m2-btn--block"
                    onClick={() => setIsConfirmingDelete(true)}
                    disabled={isSaving}
                  >
                    <Trash2 size={17} strokeWidth={2.4} aria-hidden="true" />
                    Eliminar método
                  </button>
                ) : null}
              </div>
            )}
          </form>
        </M2Sheet>
      ) : null}

      <M2Toast message={message} />
    </AccountsFrame>
  );
}
