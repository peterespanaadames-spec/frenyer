import { useEffect, useMemo, useState } from 'react';
import { Printer } from 'lucide-react';
import { getActiveExchangeRate } from '../../../lib/currency';
import { getBusinessProfile } from '../../../lib/businessProfile';
import {
  buildPaymentReminderUrl,
  formatReminderTimestamp,
  formatWhatsAppPhone,
  recordPaymentReminder
} from '../../../lib/paymentReminder';
import { WhatsAppIcon } from '../../../components/ui/WhatsAppIcon';
import { OperationReceiptModal } from '../../../components/receipts/OperationReceiptModal';
import type { OperationReceiptRow } from '../../../lib/operationReceiptPrint';
import { getReportFooterHtml, getReportHeaderHtml } from '../../../lib/reportUtils';
import {
  loadBankAccounts,
  loadReceivables,
  payReceivable,
  roundMoney,
  type M2Account,
  type M2Receivable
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

type CreditFilter = 'pending' | 'overdue' | 'paid' | 'all';

const FILTER_LABELS: Record<CreditFilter, string> = {
  pending: 'Pendientes',
  overdue: 'Vencidos',
  paid: 'Pagados',
  all: 'Todos'
};

const escapeHtml = (value: unknown) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const isPaid = (item: M2Receivable) => {
  const status = item.status.toUpperCase();
  return status === 'PAGADO' || status === 'PAGADA' || item.balanceUsd <= 0.009;
};

const isOverdue = (item: M2Receivable) => {
  if (isPaid(item) || !item.dueDate) return false;
  const due = new Date(item.dueDate);
  if (Number.isNaN(due.getTime())) return false;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return due.getTime() < today.getTime();
};

export function Mobile2Credits() {
  const { message, show } = useToast();
  const rate = getActiveExchangeRate();

  const [items, setItems] = useState<M2Receivable[]>([]);
  const [accounts, setAccounts] = useState<M2Account[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<CreditFilter>('pending');

  const [selected, setSelected] = useState<M2Receivable | null>(null);
  const [amountText, setAmountText] = useState('');
  const [accountId, setAccountId] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [receipt, setReceipt] = useState<OperationReceiptRow | null>(null);
  const [receiptWarning, setReceiptWarning] = useState<string | null>(null);

  const reload = async () => {
    const [creditResult, accountResult] = await Promise.all([loadReceivables(), loadBankAccounts()]);
    if (creditResult.ok) {
      setItems(creditResult.data || []);
      setError(null);
    } else {
      setError(creditResult.error || 'No se pudieron cargar los fiados.');
    }
    if (accountResult.ok) {
      const list = accountResult.data || [];
      setAccounts(list);
      if (!accountId && list.length > 0) setAccountId(list[0].id);
    }
  };

  useEffect(() => {
    let active = true;
    const load = async () => {
      setIsLoading(true);
      await reload();
      if (active) setIsLoading(false);
    };
    void load();
    return () => {
      active = false;
    };
    // El abono vuelve a consultar la lista; por eso solo se ejecuta al montar.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const totals = useMemo(() => {
    let pending = 0;
    let overdue = 0;
    let openCount = 0;
    for (const item of items) {
      if (isPaid(item)) continue;
      pending += item.balanceUsd;
      openCount += 1;
      if (isOverdue(item)) overdue += item.balanceUsd;
    }
    return { pending: roundMoney(pending), overdue: roundMoney(overdue), openCount };
  }, [items]);

  const visible = useMemo(() => {
    return items
      .filter((item) => {
        if (filter === 'pending') return !isPaid(item);
        if (filter === 'overdue') return isOverdue(item);
        if (filter === 'paid') return isPaid(item);
        return true;
      })
      .sort((a, b) => {
        const aDate = a.dueDate ? new Date(a.dueDate).getTime() : 0;
        const bDate = b.dueDate ? new Date(b.dueDate).getTime() : 0;
        if (aDate !== bDate) return aDate - bDate;
        return b.createdAt.localeCompare(a.createdAt);
      });
  }, [items, filter]);

  const openCredit = (item: M2Receivable) => {
    setSelected(item);
    setAmountText(item.balanceUsd.toFixed(2));
  };

  const sendReminder = async () => {
    if (!selected) return;
    const phone = formatWhatsAppPhone(selected.customerPhone || '');
    if (!phone) {
      window.alert(
        'Este cliente no tiene un teléfono registrado. Agrega un teléfono a su ficha antes de enviar el recordatorio.'
      );
      return;
    }
    const business = getBusinessProfile();
    const url = buildPaymentReminderUrl({
      phone,
      customerName: selected.customerName,
      businessName: business.businessName,
      docNumber: selected.docNumber,
      amountUsd: selected.balanceUsd,
      rate,
      now: new Date()
    });
    if (!url) return;
    window.open(url, '_blank', 'noopener,noreferrer');

    const result = await recordPaymentReminder(selected.id);
    if (result.saved) {
      const savedAt = result.timestamp;
      const applySaved = (item: M2Receivable): M2Receivable =>
        item.id === selected.id ? { ...item, ultimoRecordatorioAt: savedAt } : item;
      setItems((prev) => prev.map(applySaved));
      setSelected((prev) => (prev && prev.id === selected.id ? applySaved(prev) : prev));
      show('Recordatorio enviado por WhatsApp.');
    } else {
      show('Recordatorio abierto en WhatsApp.');
    }
  };

  const registerPayment = async () => {
    if (!selected) return;
    const parsed = parseFloat(amountText.replace(',', '.'));
    if (!Number.isFinite(parsed) || parsed <= 0) {
      show('Escribe el monto del abono.');
      return;
    }
    if (parsed > selected.balanceUsd + 0.01) {
      show('El abono no puede ser mayor que la deuda.');
      return;
    }
    setIsSaving(true);
    const account = accounts.find((entry) => entry.id === accountId) || null;
    const result = await payReceivable(
      selected.id,
      parsed,
      account?.id || null,
      account ? `${account.name} (${account.currency})` : 'Efectivo',
      rate
    );
    setIsSaving(false);

    if (!result.ok) {
      show(result.error || 'No se pudo registrar el abono.');
      return;
    }
    const paymentReceipt = result.data?.receipt;
    if (paymentReceipt) {
      setReceipt(paymentReceipt as OperationReceiptRow);
      setReceiptWarning(result.data?.receiptWarning || null);
    }
    setSelected(null);
    show(`Abono de ${formatUsd(parsed)} registrado.`);
    setIsLoading(true);
    await reload();
    setIsLoading(false);
  };

  /** Imprime el listado del estatus activo (pendientes, vencidos, pagados o todos). */
  const printReport = () => {
    if (visible.length === 0) {
      show(`No hay fiados en «${FILTER_LABELS[filter]}».`);
      return;
    }
    const printWindow = window.open('', '_blank');
    if (!printWindow) {
      show('Permite las ventanas emergentes para imprimir.');
      return;
    }
    const pending = roundMoney(
      visible.filter((item) => !isPaid(item)).reduce((sum, item) => sum + item.balanceUsd, 0)
    );
    const rows = visible
      .map(
        (item) => `
          <tr>
            <td>${escapeHtml(item.customerName)}</td>
            <td>${escapeHtml(item.docNumber || '')}</td>
            <td>${escapeHtml(item.concept)}</td>
            <td>${escapeHtml(item.dueDate ? item.dueDate.slice(0, 10) : '')}</td>
            <td class="num">${formatUsd(isPaid(item) ? 0 : item.balanceUsd)}</td>
            <td>${isPaid(item) ? 'Pagado' : isOverdue(item) ? 'Vencido' : 'Pendiente'}</td>
          </tr>`
      )
      .join('');

    printWindow.document.write(`<!doctype html>
      <html lang="es">
        <head>
          <meta charset="utf-8" />
          <title>Fiados · ${FILTER_LABELS[filter]}</title>
          <style>
            body { font-family: Arial, sans-serif; margin: 20px; color: #111827; }
            table { width: 100%; border-collapse: collapse; margin-top: 10px; font-size: 11px; }
            th { background: #4b5563; color: #ffffff; border: 1px solid #d1d5db; padding: 8px; text-align: left; }
            td { border: 1px solid #d1d5db; padding: 7px 8px; }
            tr:nth-child(even) td { background: #f9fafb; }
            .num { text-align: right; }
            .totals { margin-top: 12px; font-size: 12px; text-align: right; font-weight: 700; }
            @media print { body { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
          </style>
        </head>
        <body>
          ${getReportHeaderHtml(
            `Fiados · ${FILTER_LABELS[filter]}`,
            `Generado el ${new Date().toLocaleString('es-VE')} · ${visible.length} cuentas`
          )}
          <table>
            <thead>
              <tr>
                <th>Cliente</th>
                <th>Documento</th>
                <th>Concepto</th>
                <th>Vence</th>
                <th class="num">Saldo USD</th>
                <th>Estado</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
          <div class="totals">Saldo pendiente del listado: ${formatUsd(pending)}</div>
          ${getReportFooterHtml()}
          <script>window.onload = function () { window.print(); };<\/script>
        </body>
      </html>`);
    printWindow.document.close();
  };

  return (
    <div className="m2-screen">
      <h1 className="m2-page-title">Fiaos</h1>

      <div className="m2-grid-2">
        <div className="m2-stat">
          <span className="m2-stat__label">Por cobrar</span>
          <span className="m2-stat__value m2-tone-down">{formatUsd(totals.pending)}</span>
          <span className="m2-stat__hint">
            {totals.openCount === 1 ? '1 fiado abierto' : `${totals.openCount} fiados abiertos`}
          </span>
        </div>
        <div className="m2-stat">
          <span className="m2-stat__label">Vencido</span>
          <span className="m2-stat__value">{formatUsd(totals.overdue)}</span>
          <span className="m2-stat__hint">{formatBs(totals.overdue * rate)}</span>
        </div>
      </div>

      <div className="m2-tabs m2-tabs--4">
        {(
          [
            { id: 'pending', label: 'Pendientes' },
            { id: 'overdue', label: 'Vencidos' },
            { id: 'paid', label: 'Pagados' },
            { id: 'all', label: 'Todos' }
          ] as Array<{ id: CreditFilter; label: string }>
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

      <button type="button" className="m2-btn m2-btn--quiet m2-btn--block" onClick={printReport}>
        <Printer size={17} strokeWidth={2.4} aria-hidden="true" />
        Imprimir {FILTER_LABELS[filter].toLowerCase()}
      </button>

      {error ? <M2Error message={error} /> : null}
      {isLoading ? <M2Loading label="Cargando fiados…" /> : null}

      {!isLoading && visible.length === 0 ? (
        <M2Empty title="Sin fiados" hint="Aquí aparecen las ventas anotadas a crédito." />
      ) : null}

      <div className="m2-stack">
        {visible.map((item) => {
          const paid = isPaid(item);
          const overdue = isOverdue(item);
          return (
            <button
              key={item.id}
              type="button"
              className="m2-product"
              onClick={() => (paid ? show('Este fiado ya está pagado.') : openCredit(item))}
            >
              <div className="m2-product__main">
                <div className="m2-product__name">{item.customerName}</div>
                <div className="m2-product__meta">
                  {item.docNumber ? `Doc. ${item.docNumber} · ` : ''}
                  {paid ? 'Pagado' : overdue ? 'Vencido' : 'Al día'}
                </div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div className="m2-product__price">{formatUsd(paid ? 0 : item.balanceUsd)}</div>
                {!paid ? <span className="m2-row__sub">Debe</span> : null}
              </div>
            </button>
          );
        })}
      </div>

      {selected ? (
        <M2Sheet title="Abonar al fiado" onClose={() => (isSaving ? null : setSelected(null))}>
          <div>
            <div className="m2-row__title" style={{ fontSize: 18 }}>
              {selected.customerName}
            </div>
            <div className="m2-meta">
              {selected.docNumber ? `Doc. ${selected.docNumber}` : selected.concept}
            </div>
            {selected.ultimoRecordatorioAt ? (
              <div className="m2-meta m2-reminder-last">
                Último recordatorio: {formatReminderTimestamp(selected.ultimoRecordatorioAt)}
              </div>
            ) : null}
          </div>

          {!isPaid(selected) ? (
            <button
              type="button"
              className="m2-btn m2-btn--block m2-reminder-btn"
              onClick={sendReminder}
              title="Enviar recordatorio"
            >
              <WhatsAppIcon size={18} /> Enviar recordatorio
            </button>
          ) : null}

          <div className="m2-card">
            <div className="m2-inline">
              <span className="m2-meta">Deuda</span>
              <span className="m2-amount m2-amount--md">{formatUsd(selected.balanceUsd)}</span>
            </div>
            <div className="m2-inline" style={{ marginTop: 6 }}>
              <span className="m2-meta">En bolívares</span>
              <span className="m2-amount m2-amount--sm">{formatBs(selected.balanceUsd * rate)}</span>
            </div>
          </div>

          <label className="m2-field">
            <span className="m2-field__label">Monto del abono en dólares</span>
            <input
              className="m2-input"
              type="text"
              inputMode="decimal"
              value={amountText}
              onChange={(event) => setAmountText(event.target.value)}
            />
          </label>

          <div className="m2-field">
            <span className="m2-field__label">¿Dónde entra el dinero?</span>
            <div className="m2-chips">
              {accounts.length === 0 ? (
                <span className="m2-chip is-active">Efectivo</span>
              ) : (
                accounts.map((account) => (
                  <button
                    key={account.id}
                    type="button"
                    className={`m2-chip${accountId === account.id ? ' is-active' : ''}`}
                    onClick={() => setAccountId(account.id)}
                  >
                    {account.name}
                  </button>
                ))
              )}
            </div>
          </div>

          <button
            type="button"
            className="m2-btn m2-btn--primary m2-btn--block m2-btn--cta"
            onClick={registerPayment}
            disabled={isSaving}
          >
            {isSaving ? 'Guardando…' : 'Registrar abono'}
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
    </div>
  );
}
