import { useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import {
  getReceiptQrDataUrl,
  getSaleVerificationUrl,
  receiptDateLabel,
  receiptDocLabel,
  receiptTimeLabel
} from '../../lib/receiptPrint';

/**
 * Vista previa del sello de integridad: QR de verificación + datos fiscales
 * del documento (tipo, número, control, fechas, condición de pago, moneda).
 * Solo se muestra cuando la venta ya tiene ID en la base de datos.
 */
export function ReceiptIntegrityBadge({
  saleId,
  integrityHash,
  docType,
  docNumber,
  controlNumber,
  issuedAt,
  assignedAt,
  paymentCondition,
  currencyLabel,
  issuedDateText,
  qrSize = 88
}: {
  saleId?: string;
  integrityHash?: string;
  docType?: string;
  docNumber?: string;
  controlNumber?: string;
  issuedAt?: string;
  assignedAt?: string;
  paymentCondition?: string;
  currencyLabel?: string;
  /** Fecha ya formateada, usada cuando no hay fecha ISO de emisión. */
  issuedDateText?: string;
  qrSize?: number;
}) {
  const [qrSrc, setQrSrc] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    if (!saleId) {
      setQrSrc(null);
      return;
    }
    getReceiptQrDataUrl({ saleId }, 240)
      .then(url => { if (active) setQrSrc(url); })
      .catch(() => { if (active) setQrSrc(null); });
    return () => { active = false; };
  }, [saleId]);

  if (!saleId) return null;

  const url = getSaleVerificationUrl(saleId);
  const docLabel = receiptDocLabel(docType || 'FACTURA');
  const issuedDate = (issuedAt ? receiptDateLabel(issuedAt) : '') || issuedDateText || '';
  const issuedTime = issuedAt ? receiptTimeLabel(issuedAt) : '';
  const assignedDate = receiptDateLabel(assignedAt || issuedAt) || issuedDate;
  const condition = String(paymentCondition || 'CONTADO').toUpperCase();
  const currency = currencyLabel || 'Bs. / USD';

  const lineStyle = { color: '#475569' } as const;

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'flex-start',
        gap: 10,
        border: '1px dashed #94a3b8',
        borderRadius: 8,
        padding: '8px 10px',
        background: '#f8fafc'
      }}
    >
      {qrSrc ? (
        <img src={qrSrc} width={qrSize} height={qrSize} alt="QR de verificación del comprobante" style={{ flex: '0 0 auto' }} />
      ) : null}
      <div style={{ minWidth: 0, flex: 1, fontSize: 10.5, lineHeight: 1.5, ...lineStyle }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontWeight: 800, color: '#0f172a', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
          <ShieldCheck size={13} />
          {docLabel}
          {docNumber ? ` Nº de Documento: ${docNumber}` : ''}
        </div>
        {controlNumber ? <div>Nro. de Control: {controlNumber}</div> : null}
        {issuedDate ? <div>Fecha de Emisión: {issuedDate}</div> : null}
        {issuedTime ? <div>Hora de Emisión: {issuedTime}</div> : null}
        {assignedDate ? <div>Fecha de Asignación: {assignedDate}</div> : null}
        <div>Condiciones de pago: {condition} · Moneda: {currency}</div>
        {integrityHash ? (
          <div style={{ wordBreak: 'break-all', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>
            Sello: {integrityHash.slice(0, 24)}…
          </div>
        ) : null}
        <div style={{ wordBreak: 'break-all' }}>{url}</div>
      </div>
    </div>
  );
}
