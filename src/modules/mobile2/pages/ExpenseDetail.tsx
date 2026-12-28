import { useEffect, useState } from 'react';
import { ArrowLeft, Banknote, CalendarClock, CreditCard, Send, Wallet } from 'lucide-react';
import { getActiveExchangeRate } from '../../../lib/currency';
import { OperationReceiptModal } from '../../../components/receipts/OperationReceiptModal';
import type { OperationReceiptRow } from '../../../lib/operationReceiptPrint';
import {
  loadBankAccounts,
  loadExpensePayments,
  payExpense,
  roundMoney,
  sendExpenseToPayable,
  type M2Account,
  type M2Expense,
  type M2ExpensePayment
} from '../data';
import {
  M2Empty,
  M2Error,
  M2Loading,
  M2Sheet,
  M2Toast,
  formatBs,
  formatUsd,
  useToast
} from '../ui';
import { applyAtmInput, formatAtmNumber, parseDecimalInput } from '../../../lib/input/atmInput';

interface Mobile2ExpenseDetailProps {
  expense: M2Expense;
  onClose: () => void;
  /** Recarga la lista de gastos después de pagar o llevar a CxP. */
  onChanged: () => Promise<void> | void;
}

const todayIso = () => new Date().toISOString().slice(0, 10);

const expenseUsd = (expense: M2Expense): number => {
  const rate = expense.exchangeRate > 0 ? expense.exchangeRate : 1;
  return expense.currency === 'VES' ? roundMoney(expense.amount / rate) : expense.amount;
};

const PAYMENT_METHODS = [
  'Transferencia bancaria',
  'Efectivo USD',
  'Efectivo Bs',
  'Pago móvil',
  'Punto de venta',
  'Zelle',
  'Otro'
];

/** Próximo vencimiento de un gasto fijo según su frecuencia. */
function nextDueDateFor(currentDue: string, frequency: string | undefined): string {
  const date = new Date(`${currentDue || todayIso()}T00:00:00`);
  if (Number.isNaN(date.getTime())) return '';
  switch ((frequency || 'MENSUAL').toUpperCase()) {
    case 'SEMANAL':
      date.setDate(date.getDate() + 7);
      break;
    case 'QUINCENAL':
      date.setDate(date.getDate() + 15);
      break;
    case 'BIMESTRAL':
      date.setMonth(date.getMonth() + 2);
      break;
    case 'TRIMESTRAL':
      date.setMonth(date.getMonth() + 3);
      break;
    case 'SEMESTRAL':
      date.setMonth(date.getMonth() + 6);
      break;
    case 'ANUAL':
      date.setFullYear(date.getFullYear() + 1);
      break;
    default:
      date.setMonth(date.getMonth() + 1);
  }
  return date.toISOString().slice(0, 10);
}

/**
 * Detalle de un gasto en Móvil 2, a pantalla completa y sin los cintillos del
 * layout. Desde aquí se paga con una cuenta de la empresa o se lleva a CxP.
 */
export function Mobile2ExpenseDetail({ expense, onClose, onChanged }: Mobile2ExpenseDetailProps) {
  const rate = getActiveExchangeRate();
  const { message, show } = useToast();

  const [current, setCurrent] = useState<M2Expense>(expense);
  const [payments, setPayments] = useState<M2ExpensePayment[]>([]);
  const [accounts, setAccounts] = useState<M2Account[]>([]);
  const [isLoadingPayments, setIsLoadingPayments] = useState(true);

  const [isPayOpen, setIsPayOpen] = useState(false);
  const [payAmount, setPayAmount] = useState('');
  const [payCurrency, setPayCurrency] = useState<'USD' | 'VES'>(expense.currency);
  const [payAccountId, setPayAccountId] = useState('');
  const [payMethod, setPayMethod] = useState('Transferencia bancaria');
  const [payReference, setPayReference] = useState('');
  const [payDate, setPayDate] = useState(todayIso());
  const [payNotes, setPayNotes] = useState('');
  const [payReschedule, setPayReschedule] = useState(expense.type === 'FIJO');
  const [isSaving, setIsSaving] = useState(false);
  const [payError, setPayError] = useState('');
  const [isConfirmPayable, setIsConfirmPayable] = useState(false);
  const [isPayableBusy, setIsPayableBusy] = useState(false);
  const [receipt, setReceipt] = useState<OperationReceiptRow | null>(null);
  const [receiptWarning, setReceiptWarning] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const load = async () => {
      setIsLoadingPayments(true);
      const [paymentsResult, accountsResult] = await Promise.all([
        loadExpensePayments(expense.id),
        loadBankAccounts()
      ]);
      if (!active) return;
      if (paymentsResult.ok) setPayments(paymentsResult.data || []);
      if (accountsResult.ok) setAccounts(accountsResult.data || []);
      setIsLoadingPayments(false);
    };
    void load();
    return () => {
      active = false;
    };
  }, [expense.id]);

  const paymentUsd = (payment: M2ExpensePayment): number => {
    const paymentRate = payment.exchangeRate > 0 ? payment.exchangeRate : rate;
    return payment.currency === 'VES' ? roundMoney(payment.amount / paymentRate) : payment.amount;
  };

  const totalUsd = expenseUsd(current);
  const paidUsd = roundMoney(payments.reduce((sum, payment) => sum + paymentUsd(payment), 0));
  const remainingUsd = Math.max(0, roundMoney(totalUsd - paidUsd));
  const inPayable = /En cuentas por pagar:/i.test(current.notes || '');
  const isPaid = current.status.toUpperCase() === 'PAGADO' || remainingUsd <= 0.009;
  const isOverdue =
    !isPaid && Boolean(current.dueDate) && current.dueDate.slice(0, 10) < todayIso();

  const openPay = () => {
    const amount = payCurrency === 'VES' ? roundMoney(remainingUsd * rate) : remainingUsd;
    setPayAmount(String(amount > 0 ? amount : current.amount));
    setPayCurrency(current.currency);
    setPayMethod(current.currency === 'USD' ? 'Efectivo USD' : 'Transferencia bancaria');
    setPayReference('');
    setPayDate(todayIso());
    setPayNotes(`Pago de ${current.name}`);
    setPayReschedule(current.type === 'FIJO');
    setPayError('');
    setIsConfirmPayable(false);
    const matched = accounts.find((account) => account.currency === current.currency) || accounts[0];
    setPayAccountId(matched?.id || '');
    setIsPayOpen(true);
  };

  const changePayCurrency = (next: 'USD' | 'VES') => {
    setPayCurrency(next);
    setPayAmount(String(next === 'VES' ? roundMoney(remainingUsd * rate) : remainingUsd));
  };

  const submitPayment = async () => {
    const amount = parseDecimalInput(payAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      setPayError('Escribe un monto mayor que cero.');
      return;
    }
    const account = accounts.find((entry) => entry.id === payAccountId) || null;
    const next = payReschedule && current.type === 'FIJO'
      ? nextDueDateFor(current.dueDate, current.frequency)
      : undefined;

    setIsSaving(true);
    setPayError('');
    const result = await payExpense(current.id, {
      amount: roundMoney(amount),
      currency: payCurrency,
      exchangeRate: rate,
      paidAt: payDate,
      paymentMethod: payMethod,
      bankAccountId: account?.id,
      reference: payReference.trim() || undefined,
      notes: payNotes.trim() || undefined,
      nextDueDate: next || undefined
    });
    setIsSaving(false);

    if (!result.ok) {
      setPayError(result.error || 'No se pudo registrar el pago.');
      return;
    }
    setIsPayOpen(false);
    show(next ? `Pago registrado. Próximo vencimiento: ${next}.` : 'Pago del gasto registrado.');
    if (result.data?.receipt) {
      setReceipt(result.data.receipt as OperationReceiptRow);
      setReceiptWarning(result.data.receiptWarning);
    }
    setCurrent((prev) => ({
      ...prev,
      status: next ? 'PENDIENTE' : 'PAGADO',
      dueDate: next || prev.dueDate,
      lastPaymentDate: payDate
    }));
    const refreshed = await loadExpensePayments(current.id);
    if (refreshed.ok) setPayments(refreshed.data || []);
    await onChanged();
  };

  const moveToPayable = async () => {
    setIsPayableBusy(true);
    setPayError('');
    const result = await sendExpenseToPayable(current, remainingUsd, rate);
    setIsPayableBusy(false);
    if (!result.ok) {
      setPayError(result.error || 'No se pudo llevar a cuentas por pagar.');
      return;
    }
    setIsPayOpen(false);
    setIsConfirmPayable(false);
    show(result.error || 'Gasto llevado a cuentas por pagar.');
    setCurrent((prev) => ({
      ...prev,
      status: 'PAGADO',
      lastPaymentDate: todayIso(),
      notes: prev.notes
        ? `${prev.notes} · En cuentas por pagar: ${result.data || 'registrada'}`
        : `En cuentas por pagar: ${result.data || 'registrada'}`
    }));
    await onChanged();
  };

  return (
    <div className="m2-detail" role="dialog" aria-modal="true" aria-label="Detalle del gasto">
      <header className="m2-detail__head">
        <button type="button" className="m2-editor__back" onClick={onClose} aria-label="Volver">
          <ArrowLeft size={22} strokeWidth={2.5} />
        </button>
        <h1 className="m2-editor__title">Detalle del gasto</h1>
      </header>

      <div className="m2-detail__body">
        <div className="m2-card m2-detail__hero">
          <div className="m2-row__title" style={{ fontSize: 20 }}>
            {current.name}
          </div>
          <div className="m2-meta">
            {current.category} · {current.type === 'FIJO' ? 'Fijo' : 'Común'}
          </div>
          <div className="m2-detail__amount">
            {current.currency === 'VES' ? formatBs(current.amount) : formatUsd(current.amount)}
          </div>
          <div className="m2-detail__alt">
            {current.currency === 'VES' ? formatUsd(totalUsd) : formatBs(totalUsd * rate)}
          </div>
          <div className="m2-detail__badges">
            <span
              className={`m2-badge ${
                inPayable || isPaid ? 'm2-badge--ok' : isOverdue ? 'm2-badge--bad' : 'm2-badge--warn'
              }`}
            >
              {inPayable ? 'En CxP' : isPaid ? 'Pagado' : isOverdue ? 'Vencido' : 'Pendiente'}
            </span>
            {current.dueDate ? (
              <span className="m2-meta">Vence {current.dueDate.slice(0, 10)}</span>
            ) : null}
          </div>
        </div>

        <div className="m2-card m2-stack">
          <div className="m2-detail__row">
            <span>Registrado</span>
            <strong>{current.createdAt ? current.createdAt.slice(0, 10) : '—'}</strong>
          </div>
          <div className="m2-detail__row">
            <span>Tasa aplicada</span>
            <strong>{current.exchangeRate > 0 ? formatBs(current.exchangeRate) : formatBs(rate)}</strong>
          </div>
          {current.frequency ? (
            <div className="m2-detail__row">
              <span>Frecuencia</span>
              <strong>{current.frequency}</strong>
            </div>
          ) : null}
          {current.lastPaymentDate ? (
            <div className="m2-detail__row">
              <span>Último pago</span>
              <strong>{current.lastPaymentDate.slice(0, 10)}</strong>
            </div>
          ) : null}
          {current.notes ? (
            <div className="m2-detail__row">
              <span>Notas</span>
              <strong>{current.notes}</strong>
            </div>
          ) : null}
        </div>

        <div className="m2-card m2-stack">
          <div className="m2-inline">
            <span className="m2-meta">Abonado</span>
            <span className="m2-amount m2-amount--sm">{formatUsd(paidUsd)}</span>
          </div>
          <div className="m2-inline">
            <span className="m2-meta">Restante</span>
            <span className="m2-amount m2-amount--sm">{formatUsd(remainingUsd)}</span>
          </div>

          {isLoadingPayments ? (
            <M2Loading label="Cargando pagos…" />
          ) : payments.length === 0 ? (
            <M2Empty title="Sin pagos" hint="Todavía no se registró ningún pago de este gasto." />
          ) : (
            <div className="m2-list">
              {payments.map((payment) => (
                <div key={payment.id} className="m2-row">
                  <div className="m2-row__main">
                    <div className="m2-row__title">{payment.method}</div>
                    <div className="m2-row__sub">
                      {[payment.paidAt?.slice(0, 10), payment.reference].filter(Boolean).join(' · ') ||
                        'Pago registrado'}
                    </div>
                  </div>
                  <div className="m2-row__value">
                    {payment.currency === 'VES' ? formatBs(payment.amount) : formatUsd(payment.amount)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <footer className="m2-detail__footer">
        <button
          type="button"
          className="m2-btn m2-btn--primary m2-btn--block"
          onClick={openPay}
          disabled={isPaid || inPayable}
        >
          <CreditCard size={19} strokeWidth={2.4} aria-hidden="true" />
          {inPayable ? 'En cuentas por pagar' : isPaid ? 'Gasto pagado' : 'Pagar gasto'}
        </button>
      </footer>

      {isPayOpen ? (
        <M2Sheet title="Pagar gasto" onClose={() => (isSaving || isPayableBusy ? null : setIsPayOpen(false))}>
          <div className="m2-card">
            <div className="m2-inline">
              <span className="m2-meta">Pendiente</span>
              <span className="m2-amount m2-amount--sm">{formatUsd(remainingUsd)}</span>
            </div>
            <div className="m2-inline" style={{ marginTop: 6 }}>
              <span className="m2-meta">Equivale a</span>
              <span className="m2-amount m2-amount--sm">{formatBs(remainingUsd * rate)}</span>
            </div>
          </div>

          <div className="m2-grid-2">
            <label className="m2-field">
              <span className="m2-field__label">Monto</span>
              <input
                className="m2-input"
                inputMode="decimal"
                value={payAmount}
                onChange={(event) => setPayAmount(event.target.value)}
                placeholder="0,00"
              />
            </label>
            <label className="m2-field">
              <span className="m2-field__label">Moneda</span>
              <select
                className="m2-select"
                value={payCurrency}
                onChange={(event) => changePayCurrency(event.target.value === 'VES' ? 'VES' : 'USD')}
              >
                <option value="USD">Dólares</option>
                <option value="VES">Bolívares</option>
              </select>
            </label>
          </div>

          <label className="m2-field">
            <span className="m2-field__label">Cuenta de la empresa</span>
            <select
              className="m2-select"
              value={payAccountId}
              onChange={(event) => setPayAccountId(event.target.value)}
            >
              <option value="">Sin cuenta (efectivo)</option>
              {accounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name} · {account.currency}
                  {account.balance !== undefined
                    ? ` · Saldo ${
                        account.currency === 'VES' ? formatBs(account.balance) : formatUsd(account.balance)
                      }`
                    : ''}
                </option>
              ))}
            </select>
            <span className="m2-meta">
              {accounts.length === 0
                ? 'No hay cuentas bancarias registradas: el pago quedará en efectivo o puedes llevarlo a cuentas por pagar.'
                : 'El pago se descuenta de esta cuenta y deja su movimiento en tesorería.'}
            </span>
          </label>

          <label className="m2-field">
            <span className="m2-field__label">Forma de pago</span>
            <select
              className="m2-select"
              value={payMethod}
              onChange={(event) => setPayMethod(event.target.value)}
            >
              {PAYMENT_METHODS.map((method) => (
                <option key={method} value={method}>
                  {method}
                </option>
              ))}
            </select>
          </label>

          <div className="m2-grid-2">
            <label className="m2-field">
              <span className="m2-field__label">Referencia</span>
              <input
                className="m2-input"
                value={payReference}
                onChange={(event) => setPayReference(event.target.value)}
                placeholder="Opcional"
              />
            </label>
            <label className="m2-field">
              <span className="m2-field__label">Fecha</span>
              <input
                className="m2-input"
                type="date"
                value={payDate}
                onChange={(event) => setPayDate(event.target.value)}
              />
            </label>
          </div>

          {current.type === 'FIJO' ? (
            <label className="m2-check">
              <input
                type="checkbox"
                checked={payReschedule}
                onChange={(event) => setPayReschedule(event.target.checked)}
              />
              <span>
                Programar el próximo vencimiento
                {payReschedule
                  ? ` (${nextDueDateFor(current.dueDate, current.frequency) || 'mensual'})`
                  : ''}
              </span>
            </label>
          ) : null}

          {payError ? <M2Error message={payError} /> : null}

          <button
            type="button"
            className="m2-btn m2-btn--primary m2-btn--block m2-btn--cta"
            onClick={submitPayment}
            disabled={isSaving || isPayableBusy}
          >
            <Banknote size={19} strokeWidth={2.4} aria-hidden="true" />
            {isSaving ? 'Registrando…' : 'Registrar pago'}
          </button>

          <div className="m2-payable">
            <div className="m2-payable__title">
              <Wallet size={17} strokeWidth={2.4} aria-hidden="true" />
              <span>¿No lo pagas ahora?</span>
            </div>
            <p className="m2-meta">
              Puedes llevar el saldo a cuentas por pagar para atenderlo después desde finanzas.
            </p>
            {!isConfirmPayable ? (
              <button
                type="button"
                className="m2-btn m2-btn--quiet m2-btn--block"
                onClick={() => setIsConfirmPayable(true)}
                disabled={isPayableBusy || remainingUsd <= 0 || isSaving}
              >
                <Send size={17} strokeWidth={2.4} aria-hidden="true" />
                Llevar a cuentas por pagar
              </button>
            ) : (
              <div className="m2-card m2-stack">
                <strong style={{ fontSize: 14 }}>
                  Se creará una cuenta por pagar de {formatUsd(remainingUsd)}
                </strong>
                <span className="m2-meta">
                  El gasto se marcará como atendido para no pagarlo dos veces.
                </span>
                <div className="m2-actions-pair">
                  <button
                    type="button"
                    className="m2-btn m2-btn--quiet"
                    onClick={() => setIsConfirmPayable(false)}
                    disabled={isPayableBusy}
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    className="m2-btn m2-btn--yellow"
                    onClick={moveToPayable}
                    disabled={isPayableBusy}
                  >
                    {isPayableBusy ? 'Enviando…' : 'Confirmar'}
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="m2-inline">
            <CalendarClock size={15} strokeWidth={2.2} aria-hidden="true" />
            <span className="m2-meta">La tasa del día la aplica el servidor al registrar el pago.</span>
          </div>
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
    </div>
  );
}
