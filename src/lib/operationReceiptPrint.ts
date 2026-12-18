import QRCode from 'qrcode';
import type { ReceiptFormat } from './receiptPrint';

export type { ReceiptFormat };

/** Fila de `operation_receipts` tal como la devuelve el servidor. */
export interface OperationReceiptRow {
  id: string;
  receipt_number: string;
  receipt_type: string;
  issued_at: string;
  issued_by?: string | null;
  party_type?: string | null;
  party_name?: string | null;
  party_doc?: string | null;
  doc_number?: string | null;
  concept?: string | null;
  amount_usd: number;
  amount_ves: number;
  exchange_rate: number;
  currency?: string | null;
  payment_method?: string | null;
  reference?: string | null;
  balance_before_usd?: number | null;
  balance_after_usd?: number | null;
  status?: string | null;
  snapshot?: any;
}

export const OPERATION_RECEIPT_TITLES: Record<string, string> = {
  COBRO_CXC: 'COMPROBANTE DE COBRO',
  PAGO_CXP: 'COMPROBANTE DE PAGO',
  ANTICIPO_CLIENTE: 'COMPROBANTE DE ANTICIPO',
  APLICACION_ANTICIPO: 'COMPROBANTE DE ANTICIPO CLIENTES',
  DEVOLUCION_ANTICIPO: 'COMPROBANTE DE DEVOLUCIÓN',
  ANULACION_ANTICIPO: 'COMPROBANTE DE ANULACIÓN',
  GASTO: 'COMPROBANTE DE GASTO',
  PAGO_GASTO: 'COMPROBANTE DE PAGO DE GASTO',
  CUENTA_POR_PAGAR: 'COMPROBANTE DE CUENTA POR PAGAR'
};

/** Etiqueta del tercero según el tipo guardado en el comprobante. */
export function operationReceiptPartyLabel(partyType?: string | null): string {
  const normalized = String(partyType || '').toUpperCase();
  if (normalized === 'PROVEEDOR') return 'Proveedor';
  if (normalized === 'GASTO') return 'Gasto';
  return 'Cliente';
}

/** Etiqueta corta para listados y botones. */
export const operationReceiptLabel = (receipt: OperationReceiptRow): string =>
  OPERATION_RECEIPT_TITLES[String(receipt.receipt_type || '').toUpperCase()] || 'COMPROBANTE DE OPERACIÓN';

const escapeHtml = (value: unknown): string =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const usd = (value: number): string => `$${(Number(value) || 0).toFixed(2)}`;
const ves = (value: number): string => `Bs. ${(Number(value) || 0).toFixed(2)}`;

const formatDate = (value?: string | null): string => {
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
};

export function getOperationReceiptPublicUrl(receiptId?: string): string {
  if (!receiptId) return '';
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  return `${origin}/comprobante/${receiptId}`;
}

export async function getOperationReceiptQrDataUrl(
  receipt: Pick<OperationReceiptRow, 'id'>,
  width = 300
): Promise<string | null> {
  const url = getOperationReceiptPublicUrl(receipt.id);
  if (!url) return null;
  return QRCode.toDataURL(url, {
    errorCorrectionLevel: 'M',
    margin: 1,
    width,
    color: { dark: '#000000', light: '#FFFFFF' }
  });
}

export function getOperationReceiptSharePhone(receipt: OperationReceiptRow): string {
  const raw = receipt.snapshot?.party?.phone || receipt.snapshot?.business?.whatsapp || '';
  return String(raw).replace(/\D/g, '');
}

export function buildOperationReceiptShareText(receipt: OperationReceiptRow): string {
  const businessName = receipt.snapshot?.business?.name || 'Frenyer';
  const title = OPERATION_RECEIPT_TITLES[receipt.receipt_type] || 'Comprobante';
  const url = getOperationReceiptPublicUrl(receipt.id);
  const lines = [
    `${businessName}`,
    `${title} N.º ${receipt.receipt_number}`,
    receipt.party_name ? `${operationReceiptPartyLabel(receipt.party_type)}: ${receipt.party_name}` : '',
    receipt.doc_number ? `Documento: ${receipt.doc_number}` : '',
    `Monto: ${usd(receipt.amount_usd)} · ${ves(receipt.amount_ves)}`,
    `Tasa: 1 USD = ${(Number(receipt.exchange_rate) || 0).toFixed(2)} Bs.`,
    url ? `Ver comprobante: ${url}` : ''
  ];
  return lines.filter(Boolean).join('\n');
}

function formatConfig(format: ReceiptFormat) {
  if (format === 'letter') {
    return {
      page: 'size: letter; margin: 12mm;',
      docWidth: '100%',
      docMaxWidth: '186mm',
      font: '11px',
      qrSize: 108,
      ticket: false
    };
  }
  if (format === '80mm') {
    return {
      page: 'size: 80mm auto; margin: 2mm;',
      docWidth: '76mm',
      docMaxWidth: '76mm',
      font: '10px',
      qrSize: 88,
      ticket: true
    };
  }
  return {
    page: 'size: 58mm auto; margin: 1.5mm;',
    docWidth: '55mm',
    docMaxWidth: '55mm',
    font: '9px',
    qrSize: 76,
    ticket: true
  };
}

export function buildOperationReceiptHtml(
  receipt: OperationReceiptRow,
  format: ReceiptFormat,
  qrDataUrl: string | null
): string {
  const config = formatConfig(format);
  const business = receipt.snapshot?.business || {};
  const title = OPERATION_RECEIPT_TITLES[receipt.receipt_type] || 'COMPROBANTE DE OPERACIÓN';
  const url = getOperationReceiptPublicUrl(receipt.id);
  const partyLabel = operationReceiptPartyLabel(receipt.party_type);

  const businessLines = [
    business.rif ? `RIF: ${escapeHtml(business.rif)}` : '',
    business.address ? escapeHtml(business.address) : '',
    business.phone ? `Telf: ${escapeHtml(business.phone)}` : '',
    business.email ? escapeHtml(business.email) : ''
  ].filter(Boolean).map((line) => `<div class="tiny">${line}</div>`).join('');

  const row = (label: string, value: unknown, className = '') =>
    value === null || value === undefined || value === ''
      ? ''
      : `<div class="row ${className}"><span>${escapeHtml(label)}</span><span>${escapeHtml(value)}</span></div>`;

  const balances = [
    row('Saldo anterior', receipt.balance_before_usd != null ? usd(receipt.balance_before_usd) : ''),
    row('Saldo después', receipt.balance_after_usd != null ? usd(receipt.balance_after_usd) : '')
  ].join('');

  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(title)} ${escapeHtml(receipt.receipt_number)}</title>
  <style>
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; background: #ffffff; color: #111827; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif; font-size: ${config.font}; }
    @page { ${config.page} }
    .doc { width: ${config.docWidth}; max-width: ${config.docMaxWidth}; margin: 0 auto; }
    .muted { color: #6b7280; }
    .tiny { font-size: 0.86em; color: #4b5563; }
    .head { display: flex; justify-content: space-between; gap: 10px; border-bottom: 2px solid #111827; padding-bottom: 6px; margin-bottom: 8px; }
    .business-name { font-size: 1.35em; font-weight: 900; margin: 0 0 2px; }
    .doc-type { font-size: 0.95em; font-weight: 800; text-transform: uppercase; letter-spacing: 0.03em; }
    .receipt-number { font-size: 1.55em; font-weight: 900; letter-spacing: 0.08em; margin-top: 3px; }
    .head-right { text-align: right; }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 3px 12px; margin: 7px 0 8px; line-height: 1.4; }
    .grid .wide { grid-column: 1 / -1; }
    .label { font-size: 0.78em; text-transform: uppercase; letter-spacing: 0.05em; color: #6b7280; font-weight: 700; display: block; }
    .value { font-weight: 700; word-break: break-word; }
    .amounts { border-top: 2px solid #111827; border-bottom: 1px solid #d1d5db; padding: 5px 0; margin: 4px 0 7px; }
    .amounts .row { display: flex; justify-content: space-between; gap: 8px; padding: 1.5px 0; }
    .amounts .total { font-size: 1.2em; font-weight: 900; padding-top: 3px; }
    .amounts .total span:last-child { white-space: nowrap; }
    .details .row { display: flex; justify-content: space-between; gap: 8px; padding: 1.5px 0; }
    .note { margin-top: 7px; padding: 5px 6px; border: 1px solid #e5e7eb; background: #f9fafb; border-radius: 4px; font-size: 0.86em; color: #374151; text-align: center; }
    .integrity { display: flex; gap: 10px; align-items: center; margin-top: 9px; padding-top: 7px; border-top: 1px dashed #9ca3af; }
    .qr { flex: 0 0 auto; }
    .integrity-text { min-width: 0; }
    .integrity-title { font-weight: 800; text-transform: uppercase; font-size: 0.86em; letter-spacing: 0.05em; }
    .url { word-break: break-all; font-size: 0.8em; color: #4b5563; }
    .footer { margin-top: 8px; text-align: center; font-size: 0.82em; color: #6b7280; }
    .ticket .head { flex-direction: column; align-items: center; text-align: center; border-bottom: 1px dashed #111827; }
    .ticket .head-right { text-align: center; }
    .ticket .grid { grid-template-columns: 1fr; }
    .ticket .grid .wide { grid-column: auto; }
    .ticket .integrity { flex-direction: column; align-items: center; text-align: center; }
    .ticket .integrity-text { width: 100%; }
    @media print { body { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
  </style>
</head>
<body>
  <div class="doc ${config.ticket ? 'ticket' : ''}">
    <div class="head">
      <div>
        <div class="business-name">${escapeHtml(business.name || 'Frenyer')}</div>
        <div class="doc-type">${escapeHtml(title)}</div>
        <div class="receipt-number">N.º ${escapeHtml(receipt.receipt_number)}</div>
        <div class="tiny">${escapeHtml(formatDate(receipt.issued_at))}</div>
      </div>
      <div class="head-right">${businessLines}</div>
    </div>

    <div class="grid">
      <div><span class="label">${partyLabel}</span><span class="value">${escapeHtml(receipt.party_name || '—')}</span></div>
      <div><span class="label">RIF / C.I.</span><span class="value">${escapeHtml(receipt.party_doc || '—')}</span></div>
      <div><span class="label">Documento</span><span class="value">${escapeHtml(receipt.doc_number || '—')}</span></div>
      <div><span class="label">Forma de pago</span><span class="value">${escapeHtml(receipt.payment_method || '—')}</span></div>
      <div class="wide"><span class="label">Concepto</span><span class="value">${escapeHtml(receipt.concept || '—')}</span></div>
      <div><span class="label">Referencia</span><span class="value">${escapeHtml(receipt.reference || '—')}</span></div>
      <div><span class="label">Emitido por</span><span class="value">${escapeHtml(receipt.issued_by || 'Sistema')}</span></div>
    </div>

    <div class="amounts">
      <div class="row total"><span>MONTO USD</span><span>${usd(receipt.amount_usd)}</span></div>
      <div class="row total"><span>MONTO Bs.</span><span>${ves(receipt.amount_ves)}</span></div>
      ${balances}
    </div>

    <div class="details">
      <div class="row"><span>Tasa aplicada</span><span>1 USD = ${(Number(receipt.exchange_rate) || 0).toFixed(2)} Bs.</span></div>
      <div class="row"><span>Estado</span><span>${escapeHtml(receipt.status || 'EMITIDO')}</span></div>
    </div>

    <div class="note">Documento de soporte de la operación registrada en el sistema. Conserve este comprobante.</div>

    <div class="integrity">
      ${qrDataUrl ? `<img class="qr" src="${qrDataUrl}" alt="QR del comprobante" width="${config.qrSize}" height="${config.qrSize}" />` : ''}
      <div class="integrity-text">
        <div class="integrity-title">Comprobante digital</div>
        <div class="tiny">Escanee el código QR para abrir la versión digital de este comprobante.</div>
        ${url ? `<div class="url">${escapeHtml(url)}</div>` : ''}
      </div>
    </div>

    <div class="footer">*** GRACIAS POR SU CONFIANZA ***</div>
  </div>
</body>
</html>`;
}

export async function printOperationReceipt(
  receipt: OperationReceiptRow,
  format: ReceiptFormat
): Promise<void> {
  const win = window.open(
    '',
    '_blank',
    format === 'letter' ? 'width=900,height=800' : 'width=460,height=800'
  );
  if (!win) {
    throw new Error('Permite las ventanas emergentes para imprimir el comprobante.');
  }

  const qrWidth = format === 'letter' ? 280 : format === '80mm' ? 210 : 170;
  const qrDataUrl = await getOperationReceiptQrDataUrl(receipt, qrWidth);

  win.document.open();
  win.document.write(buildOperationReceiptHtml(receipt, format, qrDataUrl));
  win.document.close();
  win.focus();

  window.setTimeout(() => {
    try {
      win.print();
    } catch {
      // Si el navegador bloquea la impresión, aún puede imprimirse con Ctrl+P.
    }
  }, 350);
}
