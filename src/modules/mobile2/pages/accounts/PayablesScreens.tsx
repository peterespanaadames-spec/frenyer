import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { ChevronRight, Download, FilePlus2, ReceiptText, Send, Wallet } from 'lucide-react';
import { getActiveExchangeRate } from '../../../../lib/currency';
import { OperationReceiptModal } from '../../../../components/receipts/OperationReceiptModal';
import type { OperationReceiptRow } from '../../../../lib/operationReceiptPrint';
import {
  createPayable,
  loadBankAccounts,
  loadPayables,
  loadSuppliers,
  payPayable,
  roundMoney,
  type M2Account,
  type M2Payable,
  type M2Supplier
} from '../../data';
import {
  M2Empty,
  M2Error,
  M2Loading,
  M2Sheet,
  M2Toast,
  formatBs,
  formatUsd,
  useToast
} from '../../ui';
import { applyAtmInput, formatAtmNumber, parseDecimalInput } from '../../../../lib/input/atmInput';
import { AccountsFrame } from './AccountsScreens';

type PayableFilter = 'pending' | 'paid' | 'all';
type ReportPeriod = 'today' | 'week' | 'month' | 'year';

const REPORT_PERIODS: Array<{ id: ReportPeriod; label: string }> = [
  { id: 'today', label: 'Hoy' },
  { id: 'week', label: 'Semanal' },
  { id: 'month', label: 'Mensual' },
  { id: 'year', label: 'Anual' }
];

const PAYMENT_METHODS = [
  'Transferencia bancaria',
  'Efectivo USD',
  'Efectivo Bs',
  'Pago móvil',
  'Punto de venta',
  'Zelle',
  'Otro'
];

const todayIso = () => new Date().toISOString().slice(0, 10);

const isPaid = (payable: M2Payable) =>
  payable.status.toUpperCase() === 'PAGADO' || payable.balanceUsd <= 0.009;

const isOverdue = (payable: M2Payable) =>
  !isPaid(payable) && Boolean(payable.dueDate) && payable.dueDate.slice(0, 10) < todayIso();

const statusOf = (payable: M2Payable) =>
  isPaid(payable)
    ? { label: 'Pagada', tone: 'ok' as const }
    : isOverdue(payable)
      ? { label: 'Vencida', tone: 'bad' as const }
      : payable.paidUsd > 0.01
        ? { label: 'Parcial', tone: 'warn' as const }
        : { label: 'Pendiente', tone: 'warn' as const };

/** Fecha local a partir de un ISO con o sin hora (evita correr un día por UTC). */
function parseLocalDate(iso: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (match) {
    return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  }
  return new Date(iso);
}

/** Reporte por "hoy", últimos 7 días, mes o año sobre la fecha de la factura. */
function inReportPeriod(iso: string, period: ReportPeriod): boolean {
  if (!iso) return false;
  const date = parseLocalDate(iso);
  if (Number.isNaN(date.getTime())) return false;
  const now = new Date();
  if (period === 'today') {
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

const csvCell = (value: unknown) => `"${String(value ?? '').replace(/"/g, '""')}"`;

/* ------------------------------ Lista CxP -------------------------------- */

export function Mobile2PayablesScreen() {
  const navigate = useNavigate();
  const location = useLocation();
  const rate = getActiveExchangeRate();
  const { message, show } = useToast();
  const shownMessage = useRef<string | null>(null);

  const [payables, setPayables] = useState<M2Payable[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<PayableFilter>('pending');
  const [reportPeriod, setReportPeriod] = useState<ReportPeriod>('month');
  const [reportSupplier, setReportSupplier] = useState('');

  const reload = async () => {
    const result = await loadPayables();
    if (result.ok) {
      setPayables(result.data || []);
      setError(null);
    } else {
      setError(result.error || 'No se pudieron cargar las cuentas por pagar.');
    }
  };

  useEffect(() => {
    let active = true;
    const run = async () => {
      setIsLoading(true);
      await reload();
      if (active) setIsLoading(false);
    };
    void run();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const stateMessage = (location.state as { message?: string } | null)?.message;
    if (!stateMessage || shownMessage.current === stateMessage) return;
    shownMessage.current = stateMessage;
    show(stateMessage);
    navigate(location.pathname, { replace: true, state: null });
  }, [location, navigate, show]);

  const total = roundMoney(
    payables.filter((payable) => !isPaid(payable)).reduce((sum, payable) => sum + payable.balanceUsd, 0)
  );

  const suppliers = useMemo(
    () =>
      Array.from(new Set(payables.map((payable) => payable.supplierName).filter(Boolean))).sort((a, b) =>
        a.localeCompare(b, 'es')
      ),
    [payables]
  );

  const visible = useMemo(() => {
    return payables
      .filter((payable) => {
        if (filter === 'paid') return isPaid(payable);
        if (filter === 'pending') return !isPaid(payable);
        return true;
      })
      .sort((a, b) => (b.issueDate || b.createdAt).localeCompare(a.issueDate || a.createdAt));
  }, [payables, filter]);

  const reportRows = useMemo(
    () =>
      payables.filter(
        (payable) =>
          (!reportSupplier || payable.supplierName === reportSupplier) &&
          inReportPeriod(payable.issueDate || payable.createdAt, reportPeriod)
      ),
    [payables, reportPeriod, reportSupplier]
  );

  const downloadReport = () => {
    if (reportRows.length === 0) {
      show('No hay cuentas por pagar en ese periodo.');
      return;
    }
    const header = [
      'Proveedor',
      'RIF/Doc',
      'Documento',
      'Concepto',
      'Emisión',
      'Vencimiento',
      'Total USD',
      'Pagado USD',
      'Saldo USD',
      'Estado'
    ];
    const lines = reportRows.map((payable) =>
      [
        payable.supplierName,
        payable.supplierDoc,
        payable.docNumber,
        payable.concept,
        payable.issueDate,
        payable.dueDate,
        payable.totalUsd.toFixed(2),
        payable.paidUsd.toFixed(2),
        payable.balanceUsd.toFixed(2),
        statusOf(payable).label
      ]
        .map(csvCell)
        .join(';')
    );
    const totals = [
      'TOTAL',
      '',
      '',
      '',
      '',
      '',
      roundMoney(reportRows.reduce((sum, row) => sum + row.totalUsd, 0)).toFixed(2),
      roundMoney(reportRows.reduce((sum, row) => sum + row.paidUsd, 0)).toFixed(2),
      roundMoney(reportRows.reduce((sum, row) => sum + row.balanceUsd, 0)).toFixed(2),
      ''
    ]
      .map(csvCell)
      .join(';');
    const csv = `\ufeff${[header.map(csvCell).join(';'), ...lines, totals].join('\r\n')}`;

    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `cuentas-por-pagar-${reportPeriod}-${todayIso()}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    show(`Reporte descargado: ${reportRows.length} cuentas.`);
  };

  return (
    <AccountsFrame title="Cuentas por pagar">
      <div className="m2-card m2-accounts-total">
        <span className="m2-meta">Total por pagar</span>
        <span className="m2-amount m2-amount--xl">{formatUsd(total)}</span>
        <span className="m2-meta">{formatBs(roundMoney(total * rate))}</span>
      </div>

      <button
        type="button"
        className="m2-btn m2-btn--primary m2-btn--block"
        onClick={() => navigate('/movil2/cuentas/pagar/nueva')}
      >
        <FilePlus2 size={19} strokeWidth={2.4} aria-hidden="true" />
        Registrar factura
      </button>

      <div className="m2-card m2-stack">
        <div className="m2-payable__title">
          <Download size={17} strokeWidth={2.4} aria-hidden="true" />
          <span>Reporte de cuentas</span>
        </div>
        <div className="m2-tabs m2-tabs--4">
          {REPORT_PERIODS.map((option) => (
            <button
              key={option.id}
              type="button"
              className={`m2-tab${reportPeriod === option.id ? ' is-active' : ''}`}
              onClick={() => setReportPeriod(option.id)}
            >
              {option.label}
            </button>
          ))}
        </div>
        <label className="m2-field">
          <span className="m2-field__label">Proveedor</span>
          <select
            className="m2-select"
            value={reportSupplier}
            onChange={(event) => setReportSupplier(event.target.value)}
          >
            <option value="">Todos los proveedores</option>
            {suppliers.map((supplier) => (
              <option key={supplier} value={supplier}>
                {supplier}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="m2-btn m2-btn--yellow m2-btn--block" onClick={downloadReport}>
          <Download size={18} strokeWidth={2.4} aria-hidden="true" />
          Descargar reporte ({reportRows.length})
        </button>
      </div>

      <div className="m2-tabs">
        {(
          [
            { id: 'pending', label: 'Pendientes' },
            { id: 'paid', label: 'Pagadas' },
            { id: 'all', label: 'Todas' }
          ] as Array<{ id: PayableFilter; label: string }>
        ).map((option) => (
          <button
            key={option.id}
            type="button"
            className={`m2-tab${filter === option.id ? ' is-active' : ''}`}
            onClick={() => setFilter(option.id)}
          >
            {option.label}
          </button>
        ))}
      </div>

      {error ? <M2Error message={error} /> : null}
      {isLoading ? <M2Loading label="Cargando cuentas por pagar…" /> : null}

      {!isLoading && visible.length === 0 ? (
        <M2Empty
          title="Sin cuentas por pagar"
          hint="Registra una factura de proveedor para comenzar."
        />
      ) : null}

      {!isLoading && visible.length > 0 ? (
        <div className="m2-card m2-card--flat">
          <div className="m2-card__body">
            <div className="m2-list">
              {visible.map((payable) => {
                const status = statusOf(payable);
                return (
                  <button
                    key={payable.id}
                    type="button"
                    className="m2-row m2-row--action"
                    onClick={() =>
                      navigate(`/movil2/cuentas/pagar/${encodeURIComponent(payable.id)}`)
                    }
                  >
                    <div className="m2-row__main">
                      <div className="m2-row__title">{payable.supplierName}</div>
                      <div className="m2-row__sub">
                        {[payable.docNumber, payable.concept].filter(Boolean).join(' · ')}
                      </div>
                      <span className={`m2-badge m2-badge--${status.tone}`} style={{ marginTop: 4 }}>
                        {status.label}
                      </span>
                    </div>
                    <div className="m2-row__value">
                      {formatUsd(payable.balanceUsd)}
                      <div className="m2-row__sub" style={{ fontWeight: 400 }}>
                        {payable.dueDate ? `Vence ${payable.dueDate.slice(0, 10)}` : 'Sin fecha'}
                      </div>
                    </div>
                    <ChevronRight size={16} strokeWidth={2.4} className="m2-row__chevron" aria-hidden="true" />
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      ) : null}

      <M2Toast message={message} />
    </AccountsFrame>
  );
}

/* ---------------------------- Detalle de CxP ------------------------------ */

export function Mobile2PayableDetailScreen() {
  const { payableId = '' } = useParams();
  const navigate = useNavigate();
  const rate = getActiveExchangeRate();
  const { message, show } = useToast();

  const [payable, setPayable] = useState<M2Payable | null>(null);
  const [accounts, setAccounts] = useState<M2Account[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [isPayOpen, setIsPayOpen] = useState(false);
  const [payAmount, setPayAmount] = useState('');
  const [payAccountId, setPayAccountId] = useState('');
  const [payMethod, setPayMethod] = useState('Transferencia bancaria');
  const [payReference, setPayReference] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [payError, setPayError] = useState('');

  const [receipt, setReceipt] = useState<OperationReceiptRow | null>(null);
  const [receiptWarning, setReceiptWarning] = useState<string | null>(null);

  const reload = async () => {
    const [payablesResult, accountsResult] = await Promise.all([loadPayables(), loadBankAccounts()]);
    if (payablesResult.ok) {
      setPayable((payablesResult.data || []).find((row) => row.id === payableId) || null);
      setError(null);
    } else {
      setError(payablesResult.error || 'No se pudo cargar la cuenta por pagar.');
    }
    if (accountsResult.ok) setAccounts(accountsResult.data || []);
  };

  useEffect(() => {
    let active = true;
    const run = async () => {
      setIsLoading(true);
      await reload();
      if (active) setIsLoading(false);
    };
    void run();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payableId]);

  const status = payable ? statusOf(payable) : null;

  const openPay = () => {
    if (!payable) return;
    setPayAmount(String(payable.balanceUsd));
    setPayAccountId(
      (accounts.find((account) => account.currency === 'USD') || accounts[0])?.id || ''
    );
    setPayMethod('Transferencia bancaria');
    setPayReference('');
    setPayError('');
    setIsPayOpen(true);
  };

  const submitPayment = async () => {
    if (!payable) return;
    const amount = parseFloat(payAmount.replace(',', '.'));
    if (!Number.isFinite(amount) || amount <= 0) {
      setPayError('Escribe un monto mayor que cero.');
      return;
    }
    if (amount > payable.balanceUsd + 0.01) {
      setPayError(`El monto no puede superar el saldo pendiente (${formatUsd(payable.balanceUsd)}).`);
      return;
    }
    const account = accounts.find((row) => row.id === payAccountId) || null;
    setIsSaving(true);
    setPayError('');
    const result = await payPayable(payable.id, {
      amountUsd: amount,
      amountVes: roundMoney(amount * rate),
      exchangeRate: rate,
      bankAccountId: account?.id,
      paymentMethod: payMethod,
      reference: payReference.trim() || `PAGO-${Date.now().toString().slice(-6)}`
    });
    setIsSaving(false);
    if (!result.ok) {
      setPayError(result.error || 'No se pudo registrar el pago.');
      return;
    }
    setIsPayOpen(false);
    show('Pago registrado.');
    if (result.data?.receipt) {
      setReceipt(result.data.receipt as OperationReceiptRow);
      setReceiptWarning(result.data.receiptWarning);
    }
    await reload();
  };

  return (
    <AccountsFrame title="Cuenta por pagar">
      {isLoading ? (
        <M2Loading label="Cargando la cuenta…" />
      ) : !payable ? (
        <M2Error message={error || 'Cuenta por pagar no encontrada.'} />
      ) : (
        <>
          <div className="m2-card m2-accounts-total">
            <span className="m2-meta">{payable.supplierName}</span>
            <span className="m2-amount m2-amount--xl">{formatUsd(payable.balanceUsd)}</span>
            <span className="m2-meta">{formatBs(roundMoney(payable.balanceUsd * rate))} pendientes</span>
            {status ? (
              <span className={`m2-badge m2-badge--${status.tone}`} style={{ alignSelf: 'flex-start', marginTop: 6 }}>
                {status.label}
              </span>
            ) : null}
          </div>

          <div className="m2-card m2-stack">
            <div className="m2-detail__row">
              <span>Documento</span>
              <strong>{payable.docNumber}</strong>
            </div>
            <div className="m2-detail__row">
              <span>Concepto</span>
              <strong>{payable.concept}</strong>
            </div>
            <div className="m2-detail__row">
              <span>Emisión</span>
              <strong>{payable.issueDate || '—'}</strong>
            </div>
            <div className="m2-detail__row">
              <span>Vence</span>
              <strong>{payable.dueDate || 'Sin fecha'}</strong>
            </div>
            <div className="m2-detail__row">
              <span>Total</span>
              <strong>{formatUsd(payable.totalUsd)}</strong>
            </div>
            <div className="m2-detail__row">
              <span>Pagado</span>
              <strong>{formatUsd(payable.paidUsd)}</strong>
            </div>
            {payable.supplierDoc ? (
              <div className="m2-detail__row">
                <span>RIF/Doc</span>
                <strong>{payable.supplierDoc}</strong>
              </div>
            ) : null}
            {payable.supplierPhone ? (
              <div className="m2-detail__row">
                <span>Teléfono</span>
                <strong>{payable.supplierPhone}</strong>
              </div>
            ) : null}
            {payable.description ? (
              <div className="m2-detail__row">
                <span>Notas</span>
                <strong>{payable.description}</strong>
              </div>
            ) : null}
          </div>

          <div className="m2-card m2-stack">
            <div className="m2-inline">
              <span className="m2-meta">Pagos registrados</span>
              <span className="m2-amount m2-amount--sm">{payable.payments.length}</span>
            </div>
            {payable.payments.length === 0 ? (
              <M2Empty title="Sin pagos" hint="Todavía no se abonó a esta cuenta." />
            ) : (
              <div className="m2-list">
                {payable.payments.map((payment) => (
                  <div key={payment.id} className="m2-row">
                    <div className="m2-row__main">
                      <div className="m2-row__title">{payment.method}</div>
                      <div className="m2-row__sub">
                        {[payment.date?.slice(0, 10), payment.reference].filter(Boolean).join(' · ')}
                      </div>
                    </div>
                    <div className="m2-row__value">{formatUsd(payment.amountUsd)}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}

      {payable ? (
        <div className="m2-detail__footer-inline">
          <button
            type="button"
            className="m2-btn m2-btn--primary m2-btn--block"
            onClick={openPay}
            disabled={isPaid(payable)}
          >
            <ReceiptText size={19} strokeWidth={2.4} aria-hidden="true" />
            {isPaid(payable) ? 'Cuenta pagada' : 'Pagar cuenta'}
          </button>
        </div>
      ) : null}

      {isPayOpen && payable ? (
        <M2Sheet title="Pagar cuenta" onClose={() => (isSaving ? null : setIsPayOpen(false))}>
          <div className="m2-card">
            <div className="m2-inline">
              <span className="m2-meta">Saldo pendiente</span>
              <span className="m2-amount m2-amount--sm">{formatUsd(payable.balanceUsd)}</span>
            </div>
            <div className="m2-inline" style={{ marginTop: 6 }}>
              <span className="m2-meta">Equivale a</span>
              <span className="m2-amount m2-amount--sm">{formatBs(roundMoney(payable.balanceUsd * rate))}</span>
            </div>
          </div>

          <label className="m2-field">
            <span className="m2-field__label">Monto a pagar (USD)</span>
            <input
              className="m2-input"
              inputMode="decimal"
              value={payAmount}
              onChange={(event) => setPayAmount(event.target.value)}
              placeholder="0,00"
            />
          </label>

          <label className="m2-field">
            <span className="m2-field__label">Cuenta bancaria</span>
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

          <label className="m2-field">
            <span className="m2-field__label">Referencia</span>
            <input
              className="m2-input"
              value={payReference}
              onChange={(event) => setPayReference(event.target.value)}
              placeholder="Opcional"
            />
          </label>

          {payError ? <M2Error message={payError} /> : null}

          <button
            type="button"
            className="m2-btn m2-btn--primary m2-btn--block m2-btn--cta"
            onClick={submitPayment}
            disabled={isSaving}
          >
            <Wallet size={19} strokeWidth={2.4} aria-hidden="true" />
            {isSaving ? 'Registrando…' : 'Registrar pago'}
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

/* --------------------------- Registrar factura ---------------------------- */

export function Mobile2PayableInvoiceScreen() {
  const navigate = useNavigate();
  const rate = getActiveExchangeRate();
  const { message, show } = useToast();

  const [suppliers, setSuppliers] = useState<M2Supplier[]>([]);
  const [accounts, setAccounts] = useState<M2Account[]>([]);

  const [isNewSupplier, setIsNewSupplier] = useState(false);
  const [supplierId, setSupplierId] = useState('');
  const [supplierName, setSupplierName] = useState('');
  const [supplierDoc, setSupplierDoc] = useState('');
  const [supplierPhone, setSupplierPhone] = useState('');
  const [supplierEmail, setSupplierEmail] = useState('');

  const [docNumber, setDocNumber] = useState('');
  const [concept, setConcept] = useState('');
  const [total, setTotal] = useState('');
  const [issueDate, setIssueDate] = useState(todayIso());
  const [dueDate, setDueDate] = useState(todayIso());

  const [hasInitialPayment, setHasInitialPayment] = useState(false);
  const [initialAmount, setInitialAmount] = useState('');
  const [initialAccountId, setInitialAccountId] = useState('');
  const [initialMethod, setInitialMethod] = useState('Transferencia bancaria');
  const [initialReference, setInitialReference] = useState('');

  const [isSaving, setIsSaving] = useState(false);
  const [formError, setFormError] = useState('');

  useEffect(() => {
    let active = true;
    const run = async () => {
      const [suppliersResult, accountsResult] = await Promise.all([loadSuppliers(), loadBankAccounts()]);
      if (!active) return;
      if (suppliersResult.ok) setSuppliers(suppliersResult.data || []);
      if (accountsResult.ok) setAccounts(accountsResult.data || []);
    };
    void run();
    return () => {
      active = false;
    };
  }, []);

  const save = async () => {
    const chosen = suppliers.find((supplier) => supplier.id === supplierId);
    const name = isNewSupplier ? supplierName.trim() : chosen?.name || '';
    if (!name) {
      setFormError('Elige un proveedor o escribe su nombre.');
      return;
    }
    const totalNumber = parseFloat(total.replace(',', '.'));
    if (!Number.isFinite(totalNumber) || totalNumber <= 0) {
      setFormError('Escribe el monto total de la factura.');
      return;
    }
    const initial = hasInitialPayment ? parseFloat(initialAmount.replace(',', '.')) || 0 : 0;
    if (hasInitialPayment && (initial <= 0 || initial > totalNumber)) {
      setFormError('El abono inicial debe ser mayor que cero y no superar el total.');
      return;
    }

    setIsSaving(true);
    setFormError('');
    const result = await createPayable(
      {
        supplierId: isNewSupplier ? undefined : supplierId,
        supplierName: name,
        supplierDoc: isNewSupplier ? supplierDoc.trim() : chosen?.docNumber || '',
        supplierPhone: isNewSupplier ? supplierPhone.trim() : chosen?.phone || '',
        supplierEmail: isNewSupplier ? supplierEmail.trim() : chosen?.email || '',
        docNumber: docNumber.trim() || `FACT-${Date.now().toString().slice(-5)}`,
        concept: concept.trim() || 'Compra de insumos o servicios',
        totalUsd: totalNumber,
        issueDate,
        dueDate,
        initialUsd: initial,
        bankAccountId: hasInitialPayment ? initialAccountId || undefined : undefined,
        initialPaymentMethod: initialMethod,
        initialReference: initialReference.trim() || undefined
      },
      rate
    );
    setIsSaving(false);
    if (!result.ok) {
      setFormError(result.error || 'No se pudo registrar la factura.');
      return;
    }
    show('Factura registrada.');
    navigate('/movil2/cuentas/pagar', { replace: true, state: { message: 'Factura registrada.' } });
  };

  return (
    <AccountsFrame title="Registrar factura">
      <div className="m2-card m2-stack">
        <div className="m2-chips">
          <button
            type="button"
            className={`m2-chip${!isNewSupplier ? ' is-active' : ''}`}
            onClick={() => setIsNewSupplier(false)}
          >
            Proveedor registrado
          </button>
          <button
            type="button"
            className={`m2-chip${isNewSupplier ? ' is-active' : ''}`}
            onClick={() => setIsNewSupplier(true)}
          >
            Nuevo proveedor
          </button>
        </div>

        {isNewSupplier ? (
          <>
            <label className="m2-field">
              <span className="m2-field__label">Nombre del proveedor</span>
              <input className="m2-input" value={supplierName} onChange={(event) => setSupplierName(event.target.value)} placeholder="Ej. Distribuidora Polar" />
            </label>
            <div className="m2-grid-2">
              <label className="m2-field">
                <span className="m2-field__label">RIF/Doc</span>
                <input className="m2-input" value={supplierDoc} onChange={(event) => setSupplierDoc(event.target.value)} placeholder="J-12345678-9" />
              </label>
              <label className="m2-field">
                <span className="m2-field__label">Teléfono</span>
                <input className="m2-input" type="tel" value={supplierPhone} onChange={(event) => setSupplierPhone(event.target.value)} placeholder="04141234567" />
              </label>
            </div>
            <label className="m2-field">
              <span className="m2-field__label">Correo</span>
              <input className="m2-input" type="email" value={supplierEmail} onChange={(event) => setSupplierEmail(event.target.value)} placeholder="Opcional" />
            </label>
          </>
        ) : (
          <label className="m2-field">
            <span className="m2-field__label">Proveedor</span>
            <select className="m2-select" value={supplierId} onChange={(event) => setSupplierId(event.target.value)}>
              <option value="">Elige un proveedor</option>
              {suppliers.map((supplier) => (
                <option key={supplier.id} value={supplier.id}>
                  {supplier.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      <div className="m2-card m2-stack">
        <div className="m2-grid-2">
          <label className="m2-field">
            <span className="m2-field__label">N.º de factura</span>
            <input className="m2-input" value={docNumber} onChange={(event) => setDocNumber(event.target.value)} placeholder="FACT-0001" />
          </label>
          <label className="m2-field">
            <span className="m2-field__label">Total USD</span>
            <input className="m2-input" inputMode="decimal" value={total} onChange={(event) => setTotal(applyAtmInput(event.target.value, 2).display)} placeholder="0,00" />
          </label>
        </div>
        <label className="m2-field">
          <span className="m2-field__label">Concepto</span>
          <input className="m2-input" value={concept} onChange={(event) => setConcept(event.target.value)} placeholder="Compra de insumos o servicios" />
        </label>
        <div className="m2-grid-2">
          <label className="m2-field">
            <span className="m2-field__label">Emisión</span>
            <input className="m2-input" type="date" value={issueDate} onChange={(event) => setIssueDate(event.target.value)} />
          </label>
          <label className="m2-field">
            <span className="m2-field__label">Vencimiento</span>
            <input className="m2-input" type="date" value={dueDate} onChange={(event) => setDueDate(event.target.value)} />
          </label>
        </div>
      </div>

      <div className="m2-card m2-stack">
        <label className="m2-check">
          <input
            type="checkbox"
            checked={hasInitialPayment}
            onChange={(event) => setHasInitialPayment(event.target.checked)}
          />
          <span>Registrar abono inicial ahora</span>
        </label>

        {hasInitialPayment ? (
          <>
            <div className="m2-grid-2">
              <label className="m2-field">
                <span className="m2-field__label">Monto del abono</span>
                <input className="m2-input" inputMode="decimal" value={initialAmount} onChange={(event) => setInitialAmount(applyAtmInput(event.target.value, 2).display)} placeholder="0,00" />
              </label>
              <label className="m2-field">
                <span className="m2-field__label">Cuenta bancaria</span>
                <select className="m2-select" value={initialAccountId} onChange={(event) => setInitialAccountId(event.target.value)}>
                  <option value="">Sin cuenta (efectivo)</option>
                  {accounts.map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.name} · {account.currency}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="m2-grid-2">
              <label className="m2-field">
                <span className="m2-field__label">Forma de pago</span>
                <select className="m2-select" value={initialMethod} onChange={(event) => setInitialMethod(event.target.value)}>
                  {PAYMENT_METHODS.map((method) => (
                    <option key={method} value={method}>
                      {method}
                    </option>
                  ))}
                </select>
              </label>
              <label className="m2-field">
                <span className="m2-field__label">Referencia</span>
                <input className="m2-input" value={initialReference} onChange={(event) => setInitialReference(event.target.value)} placeholder="Opcional" />
              </label>
            </div>
          </>
        ) : null}
      </div>

      {formError ? <M2Error message={formError} /> : null}

      <button
        type="button"
        className="m2-btn m2-btn--primary m2-btn--block m2-btn--cta"
        onClick={save}
        disabled={isSaving}
      >
        <Send size={19} strokeWidth={2.4} aria-hidden="true" />
        {isSaving ? 'Guardando…' : 'Guardar factura'}
      </button>

      <M2Toast message={message} />
    </AccountsFrame>
  );
}
