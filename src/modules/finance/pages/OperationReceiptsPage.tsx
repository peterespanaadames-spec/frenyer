import { useCallback, useEffect, useMemo, useState } from 'react';
import { FileText, MessageCircle, RefreshCw, Search } from 'lucide-react';
import { authenticatedFetch } from '../../../lib/supabase/api';
import { OperationReceiptModal } from '../../../components/receipts/OperationReceiptModal';
import {
  OPERATION_RECEIPT_TITLES,
  buildOperationReceiptShareText,
  getOperationReceiptSharePhone,
  operationReceiptPartyLabel
} from '../../../lib/operationReceiptPrint';
import type { OperationReceiptRow } from '../../../lib/operationReceiptPrint';
import './OperationReceiptsPage.css';

const TYPE_OPTIONS = [
  { value: '', label: 'Todos los comprobantes' },
  { value: 'COBRO_CXC', label: 'Cobros de cuentas por cobrar' },
  { value: 'PAGO_CXP', label: 'Pagos de cuentas por pagar' },
  { value: 'ANTICIPO_CLIENTE', label: 'Anticipos de clientes' },
  { value: 'APLICACION_ANTICIPO', label: 'Aplicaciones de anticipo' },
  { value: 'DEVOLUCION_ANTICIPO', label: 'Devoluciones de anticipo' },
  { value: 'ANULACION_ANTICIPO', label: 'Anulaciones de anticipo' },
  { value: 'GASTO', label: 'Gastos registrados' },
  { value: 'PAGO_GASTO', label: 'Pagos de gastos' }
];

const usd = (value: number) => `$${(Number(value) || 0).toFixed(2)}`;
const ves = (value: number) => `Bs. ${(Number(value) || 0).toFixed(2)}`;

function formatDate(value?: string | null): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString('es-VE', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

export function OperationReceiptsPage() {
  const [receipts, setReceipts] = useState<OperationReceiptRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [type, setType] = useState('');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<OperationReceiptRow | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await authenticatedFetch(`/api/receipts?limit=200${type ? `&type=${encodeURIComponent(type)}` : ''}`);
      const json = await res.json().catch(() => ({}));
      if (res.status === 409 && json?.code === 'MIGRATION_PENDING') {
        setNotice(json?.error || 'Falta aplicar la migración de comprobantes.');
        setReceipts([]);
        return;
      }
      if (!res.ok || json?.success === false) {
        throw new Error(json?.error || 'No se pudieron consultar los comprobantes.');
      }
      setNotice(null);
      setReceipts(Array.isArray(json.data) ? (json.data as OperationReceiptRow[]) : []);
    } catch (err: any) {
      setError(err?.message || 'No se pudieron consultar los comprobantes.');
      setReceipts([]);
    } finally {
      setLoading(false);
    }
  }, [type]);

  useEffect(() => {
    load();
  }, [load]);

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    if (!term) return receipts;
    return receipts.filter((receipt) => {
      const haystack = [
        receipt.receipt_number,
        receipt.party_name,
        receipt.party_doc,
        receipt.doc_number,
        receipt.concept,
        receipt.reference,
        receipt.payment_method
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(term);
    });
  }, [receipts, query]);

  const openWhatsApp = (receipt: OperationReceiptRow) => {
    const phone = getOperationReceiptSharePhone(receipt);
    const text = encodeURIComponent(buildOperationReceiptShareText(receipt));
    window.open(phone ? `https://wa.me/${phone}?text=${text}` : `https://wa.me/?text=${text}`, '_blank');
  };

  return (
    <div className="opr-page">
      <header className="opr-head">
        <div>
          <h1 className="opr-title">Comprobantes de operación</h1>
          <p className="opr-subtitle">
            Cobros de CxC, pagos de CxP y movimientos de anticipos con numeración de 8 dígitos.
            Imprime o comparte el comprobante digital con el cliente o proveedor.
          </p>
        </div>
        <button type="button" className="opr-btn" onClick={load} disabled={loading}>
          <RefreshCw size={15} /> {loading ? 'Actualizando…' : 'Actualizar'}
        </button>
      </header>

      <div className="opr-toolbar">
        <input
          className="opr-input"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Buscar por número, cliente, proveedor o documento…"
          aria-label="Buscar comprobantes"
        />
        <select className="opr-select" value={type} onChange={(event) => setType(event.target.value)} aria-label="Tipo de comprobante">
          {TYPE_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>

      {notice ? <div className="opr-notice">{notice}</div> : null}
      {error ? <div className="opr-notice">{error}</div> : null}

      {loading ? (
        <div className="opr-empty">Cargando comprobantes…</div>
      ) : filtered.length === 0 ? (
        <div className="opr-empty">
          <FileText size={26} style={{ marginBottom: 6 }} />
          <div>No hay comprobantes emitidos con los filtros actuales.</div>
        </div>
      ) : (
        <div className="opr-list">
          {filtered.map((receipt) => (
            <article className="opr-card" key={receipt.id}>
              <div className="opr-card-top">
                <div>
                  <span className="opr-card-type">
                    {OPERATION_RECEIPT_TITLES[receipt.receipt_type] || 'Comprobante de operación'}
                  </span>
                  <h2 className="opr-card-number">N.º {receipt.receipt_number}</h2>
                </div>
                <span className="opr-pill">{receipt.status || 'EMITIDO'}</span>
              </div>

              <p className="opr-card-party">
                {receipt.party_name || 'Sin nombre'} · {operationReceiptPartyLabel(receipt.party_type)}
              </p>

              <div className="opr-card-meta">
                <span>{formatDate(receipt.issued_at)}</span>
                {receipt.doc_number ? <span>Doc. {receipt.doc_number}</span> : null}
                {receipt.payment_method ? <span>{receipt.payment_method}</span> : null}
              </div>

              <div className="opr-card-amounts">
                <strong>{usd(receipt.amount_usd)}</strong>
                <span>{ves(receipt.amount_ves)}</span>
                <span>Tasa {(Number(receipt.exchange_rate) || 0).toFixed(2)}</span>
              </div>

              <div className="opr-card-actions">
                <button type="button" className="opr-btn opr-btn--primary" onClick={() => setSelected(receipt)}>
                  <FileText size={15} /> Ver e imprimir
                </button>
                <button type="button" className="opr-btn" onClick={() => openWhatsApp(receipt)}>
                  <MessageCircle size={15} /> WhatsApp
                </button>
              </div>
            </article>
          ))}
        </div>
      )}

      <OperationReceiptModal
        receipt={selected}
        onClose={() => setSelected(null)}
      />

      <span className="opr-subtitle" style={{ display: 'block', textAlign: 'right' }}>
        {filtered.length} de {receipts.length} comprobantes
      </span>
    </div>
  );
}

export default OperationReceiptsPage;
