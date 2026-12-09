import QRCode from 'qrcode';

export type ReceiptFormat = 'letter' | '80mm' | '58mm';

export interface ReceiptItem {
  sku?: string;
  name: string;
  quantity: number;
  unitPriceUSD: number;
}

export interface ReceiptPayment {
  method: string;
  amountUSD: number;
  amountVES?: number;
}

export interface ReceiptBusiness {
  name: string;
  rif?: string;
  address?: string;
  phone?: string;
}

export interface ReceiptData {
  /** ID de la venta: base del enlace de verificación del QR. */
  saleId?: string;
  docType: string;
  docNumber: string;
  date: string;
  /** Fecha/hora ISO de emisión (si falta se usa `date`). */
  issuedAt?: string;
  /** Fecha/hora ISO de asignación del número (si falta se usa la de emisión). */
  assignedAt?: string;
  /** Condición de pago: CONTADO / CREDITO. */
  paymentCondition?: string;
  /** Moneda del documento (por defecto bimonetaria). */
  currencyLabel?: string;
  /** Número de control fiscal de la factura ("00-0000000"). */
  controlNumber?: string;
  status?: string;
  clientName: string;
  clientDoc?: string;
  clientAddress?: string;
  clientPhone?: string;
  items: ReceiptItem[];
  subtotalUSD: number;
  discountUSD?: number;
  discountPercent?: number;
  taxUSD?: number;
  igtfUSD?: number;
  surchargeUSD?: number;
  surchargeReason?: string;
  totalUSD: number;
  totalVES: number;
  rate: number;
  payments?: ReceiptPayment[];
  /** Sello digital del comprobante y eslabón anterior de la cadena. */
  integrityHash?: string;
  previousHash?: string;
  chainSeq?: number | null;
  business: ReceiptBusiness;
  footerNote?: string;
}

export const RECEIPT_FORMAT_LABELS: Record<ReceiptFormat, string> = {
  letter: 'Carta',
  '80mm': '80 mm',
  '58mm': '58 mm'
};

const escapeHtml = (value: unknown): string =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const usd = (value: number): string => `$${(Number(value) || 0).toFixed(2)}`;
const ves = (value: number): string => `Bs. ${(Number(value) || 0).toFixed(2)}`;

/** Etiqueta del documento según su tipo (factura, nota de entrega…). */
export const receiptDocLabel = (docType: string): string =>
  docType === 'NOTA'
    ? 'Nota de Entrega'
    : docType === 'COTIZACION'
      ? 'Cotización'
      : docType === 'ESPERA'
        ? 'Comprobante'
        : 'Factura';

export const receiptDateLabel = (value?: string | null): string => {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('es-VE', { day: '2-digit', month: '2-digit', year: 'numeric' });
};

export const receiptTimeLabel = (value?: string | null): string => {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString('es-VE', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true
  });
};

export const getSaleVerificationUrl = (saleId?: string): string => {
  if (!saleId) return '';
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  return `${origin}/verificar/${saleId}`;
};

export async function getReceiptQrDataUrl(
  data: Pick<ReceiptData, 'saleId'>,
  width = 320
): Promise<string | null> {
  const url = getSaleVerificationUrl(data.saleId);
  if (!url) return null;
  return QRCode.toDataURL(url, {
    errorCorrectionLevel: 'M',
    margin: 1,
    width,
    color: { dark: '#000000', light: '#FFFFFF' }
  });
}

function formatConfig(format: ReceiptFormat) {
  if (format === 'letter') {
    return {
      page: 'size: letter; margin: 12mm;',
      docWidth: '100%',
      docMaxWidth: '186mm',
      font: '11px',
      qrSize: 112,
      isTicket: false
    };
  }
  if (format === '80mm') {
    return {
      page: 'size: 80mm auto; margin: 2mm;',
      docWidth: '76mm',
      docMaxWidth: '76mm',
      font: '10px',
      qrSize: 92,
      isTicket: true
    };
  }
  return {
    page: 'size: 58mm auto; margin: 1.5mm;',
    docWidth: '55mm',
    docMaxWidth: '55mm',
    font: '9px',
    qrSize: 78,
    isTicket: true
  };
}

function buildItemsHtml(data: ReceiptData, isTicket: boolean): string {
  if (isTicket) {
    return data.items.map(item => {
      const total = (Number(item.quantity) || 0) * (Number(item.unitPriceUSD) || 0);
      return `
        <div class="item">
          <div class="item-name">${escapeHtml(item.name)}</div>
          <div class="item-line">
            <span>${Number(item.quantity) || 0} x ${usd(item.unitPriceUSD)}</span>
            <span>${usd(total)}</span>
          </div>
          <div class="item-line muted-line">
            <span>${escapeHtml(item.sku || '')}</span>
            <span>${ves(total * data.rate)}</span>
          </div>
        </div>`;
    }).join('');
  }

  return `
    <table class="items">
      <thead>
        <tr>
          <th class="col-qty">CANT</th>
          <th>DESCRIPCIÓN</th>
          <th class="num">P. UNIT</th>
          <th class="num">TOTAL USD</th>
          <th class="num">TOTAL Bs.</th>
        </tr>
      </thead>
      <tbody>
        ${data.items.map(item => {
          const total = (Number(item.quantity) || 0) * (Number(item.unitPriceUSD) || 0);
          return `
            <tr>
              <td class="col-qty">${Number(item.quantity) || 0}</td>
              <td><b>${escapeHtml(item.name)}</b>${item.sku ? ` <span class="muted">(${escapeHtml(item.sku)})</span>` : ''}</td>
              <td class="num">${usd(item.unitPriceUSD)}</td>
              <td class="num">${usd(total)}</td>
              <td class="num">${ves(total * data.rate)}</td>
            </tr>`;
        }).join('')}
      </tbody>
    </table>`;
}

function buildTotalsHtml(data: ReceiptData): string {
  const rows: string[] = [];
  const row = (label: string, value: string, className = '') =>
    `<div class="row ${className}"><span>${label}</span><span>${value}</span></div>`;

  rows.push(row('Subtotal', `${usd(data.subtotalUSD)} · ${ves(data.subtotalUSD * data.rate)}`));
  if ((data.discountUSD || 0) > 0) {
    const pct = (data.discountPercent || 0) > 0 ? ` (${data.discountPercent}%)` : '';
    rows.push(row(`Descuento${pct}`, `-${usd(data.discountUSD || 0)}`, 'discount'));
  }
  if ((data.taxUSD || 0) > 0) rows.push(row('IVA (16%)', usd(data.taxUSD || 0)));
  if ((data.igtfUSD || 0) > 0) rows.push(row('IGTF (3%)', usd(data.igtfUSD || 0)));
  if ((data.surchargeUSD || 0) > 0) {
    const reason = data.surchargeReason ? ` (${escapeHtml(data.surchargeReason)})` : '';
    rows.push(row(`Cargo adicional${reason}`, usd(data.surchargeUSD || 0)));
  }
  rows.push(row('TOTAL USD', usd(data.totalUSD), 'total'));
  rows.push(row('TOTAL Bs.', ves(data.totalVES), 'total-bs'));
  return `<div class="totals">${rows.join('')}</div>`;
}

function buildPaymentsHtml(data: ReceiptData): string {
  if (!data.payments || data.payments.length === 0) return '';
  return `
    <div class="payments">
      <div class="section-title">Formas de pago</div>
      ${data.payments.map(payment => `
        <div class="row">
          <span>${escapeHtml(payment.method)}</span>
          <span>${usd(payment.amountUSD)}${payment.amountVES ? ` · ${ves(payment.amountVES)}` : ''}</span>
        </div>`).join('')}
    </div>`;
}

function buildIntegrityHtml(data: ReceiptData, qrDataUrl: string | null, qrSize: number): string {
  const url = getSaleVerificationUrl(data.saleId);
  const hash = data.integrityHash || '';
  const shortHash = hash ? `${hash.slice(0, 24)}…` : '';

  const docLabel = receiptDocLabel(data.docType);
  const issuedDate = data.issuedAt ? receiptDateLabel(data.issuedAt) : (data.date || '');
  const issuedTime = data.issuedAt ? receiptTimeLabel(data.issuedAt) : '';
  const assignedDate = receiptDateLabel(data.assignedAt || data.issuedAt) || issuedDate;
  const condition = String(data.paymentCondition || 'CONTADO').toUpperCase();
  const currency = data.currencyLabel || 'Bs. / USD';

  const meta = [
    `<div class="tiny"><b>${escapeHtml(docLabel)}</b> Nº de Documento: ${escapeHtml(data.docNumber)}</div>`,
    data.controlNumber ? `<div class="tiny">Nro. de Control: ${escapeHtml(data.controlNumber)}</div>` : '',
    `<div class="tiny">Fecha de Emisión: ${escapeHtml(issuedDate)}</div>`,
    issuedTime ? `<div class="tiny">Hora de Emisión: ${escapeHtml(issuedTime)}</div>` : '',
    `<div class="tiny">Fecha de Asignación: ${escapeHtml(assignedDate)}</div>`,
    `<div class="tiny">Condiciones de pago: ${escapeHtml(condition)} · Moneda: ${escapeHtml(currency)}</div>`,
    hash ? `<div class="tiny hash">Sello: ${escapeHtml(shortHash)}</div>` : '',
    url ? `<div class="tiny">${escapeHtml(url)}</div>` : ''
  ].filter(Boolean).join('');

  if (!qrDataUrl && !hash) {
    return `<div class="integrity"><div class="tiny">Comprobante sin sello de integridad (emitido antes de la migración 0042).</div></div>`;
  }

  return `
    <div class="integrity">
      ${qrDataUrl ? `<img class="qr" src="${qrDataUrl}" alt="QR de verificación" width="${qrSize}" height="${qrSize}" />` : ''}
      <div class="integrity-text">
        ${meta}
      </div>
    </div>`;
}

export function buildReceiptHtml(
  data: ReceiptData,
  format: ReceiptFormat,
  qrDataUrl: string | null
): string {
  const config = formatConfig(format);
  const business = data.business;
  const url = getSaleVerificationUrl(data.saleId);

  const contactLines = [
    business.rif ? `RIF: ${escapeHtml(business.rif)}` : '',
    business.address ? escapeHtml(business.address) : '',
    business.phone ? `Telf: ${escapeHtml(business.phone)}` : ''
  ].filter(Boolean).map(line => `<div class="tiny">${line}</div>`).join('');

  const clientBlock = `
    <div class="client">
      <div><span class="label">Cliente</span> <b>${escapeHtml(data.clientName || 'Consumidor Final')}</b></div>
      ${data.clientDoc ? `<div><span class="label">C.I./RIF</span> ${escapeHtml(data.clientDoc)}</div>` : ''}
      ${data.clientAddress ? `<div><span class="label">Dirección</span> ${escapeHtml(data.clientAddress)}</div>` : ''}
      ${data.clientPhone ? `<div><span class="label">Teléfono</span> ${escapeHtml(data.clientPhone)}</div>` : ''}
    </div>`;

  const docTitle = data.docType === 'NOTA' ? 'NOTA DE ENTREGA' : data.docType === 'COTIZACION' ? 'COTIZACIÓN' : 'FACTURA DE VENTA';

  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(docTitle)} ${escapeHtml(data.docNumber)}</title>
  <style>
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; background: #ffffff; color: #111827; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif; font-size: ${config.font}; }
    @page { ${config.page} }
    .doc { width: ${config.docWidth}; max-width: ${config.docMaxWidth}; margin: 0 auto; }
    .muted { color: #6b7280; }
    .tiny { font-size: 0.86em; color: #4b5563; }
    .label { font-size: 0.86em; text-transform: uppercase; letter-spacing: 0.04em; color: #6b7280; font-weight: 700; }
    .head { display: flex; justify-content: space-between; gap: 10px; border-bottom: 2px solid #111827; padding-bottom: 6px; margin-bottom: 8px; }
    .business-name { font-size: 1.35em; font-weight: 900; margin: 0 0 2px; }
    .doc-type { font-size: 0.95em; font-weight: 800; text-transform: uppercase; letter-spacing: 0.03em; }
    .head-right { text-align: right; }
    .client { margin: 6px 0 8px; line-height: 1.45; }
    .client b { font-weight: 700; }
    table.items { width: 100%; border-collapse: collapse; margin: 4px 0 8px; }
    table.items th { text-align: left; font-size: 0.8em; text-transform: uppercase; letter-spacing: 0.04em; color: #6b7280; border-bottom: 1px solid #d1d5db; padding: 4px 3px; }
    table.items td { padding: 4px 3px; border-bottom: 1px solid #f1f5f9; vertical-align: top; }
    table.items .num { text-align: right; white-space: nowrap; }
    table.items .col-qty { width: 34px; text-align: center; }
    .item { padding: 3px 0; border-bottom: 1px dashed #e5e7eb; }
    .item-name { font-weight: 700; line-height: 1.25; word-break: break-word; }
    .item-line { display: flex; justify-content: space-between; gap: 6px; font-weight: 600; }
    .muted-line { color: #6b7280; font-size: 0.86em; font-weight: 500; }
    .totals { border-top: 2px solid #111827; padding-top: 5px; margin-top: 4px; }
    .totals .row { display: flex; justify-content: space-between; gap: 8px; padding: 1.5px 0; }
    .totals .discount { color: #15803d; font-weight: 700; }
    .totals .total { font-size: 1.18em; font-weight: 900; border-top: 1px solid #111827; margin-top: 3px; padding-top: 3px; }
    .totals .total-bs { font-weight: 800; }
    .payments { margin-top: 7px; }
    .section-title { font-size: 0.86em; font-weight: 800; text-transform: uppercase; letter-spacing: 0.05em; color: #374151; margin-bottom: 2px; }
    .payments .row { display: flex; justify-content: space-between; gap: 8px; }
    .rate { margin-top: 7px; padding: 4px 6px; border: 1px solid #bfdbfe; background: #eff6ff; color: #1e40af; text-align: center; font-weight: 700; border-radius: 4px; }
    .integrity { display: flex; gap: 10px; align-items: center; margin-top: 9px; padding-top: 7px; border-top: 1px dashed #9ca3af; }
    .qr { flex: 0 0 auto; }
    .integrity-text { min-width: 0; }
    .integrity-title { font-weight: 800; text-transform: uppercase; font-size: 0.86em; letter-spacing: 0.05em; }
    .hash { word-break: break-all; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .footer { margin-top: 9px; text-align: center; font-size: 0.86em; color: #6b7280; }
    .ticket .head { flex-direction: column; align-items: center; text-align: center; border-bottom: 1px dashed #111827; }
    .ticket .head-right { text-align: center; }
    .ticket .client { border-top: 1px dashed #d1d5db; padding-top: 5px; }
    .ticket .integrity { flex-direction: column; align-items: center; text-align: center; }
    .ticket .integrity-text { width: 100%; }
    .ticket .totals .row span:first-child { max-width: 62%; }
    @media print { body { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
  </style>
</head>
<body>
  <div class="doc ${config.isTicket ? 'ticket' : ''}">
    <div class="head">
      <div>
        <div class="business-name">${escapeHtml(business.name)}</div>
        <div class="doc-type">${escapeHtml(docTitle)} ${escapeHtml(data.docNumber)}</div>
        <div class="tiny">${escapeHtml(data.date)}</div>
      </div>
      <div class="head-right">${contactLines}</div>
    </div>

    ${clientBlock}

    ${buildItemsHtml(data, config.isTicket)}

    ${buildTotalsHtml(data)}
    ${buildPaymentsHtml(data)}

    <div class="rate">Tasa aplicada: 1 USD = ${(Number(data.rate) || 0).toFixed(2)} Bs.</div>

    ${buildIntegrityHtml(data, qrDataUrl, config.qrSize)}

    <div class="footer">
      *** GRACIAS POR SU COMPRA ***
      ${data.footerNote ? `<br/>${escapeHtml(data.footerNote)}` : ''}
      ${url ? `<br/><span class="tiny">${escapeHtml(url)}</span>` : ''}
    </div>
  </div>
</body>
</html>`;
}

export async function printReceipt(data: ReceiptData, format: ReceiptFormat): Promise<void> {
  const win = window.open(
    '',
    '_blank',
    format === 'letter' ? 'width=900,height=800' : 'width=460,height=800'
  );
  if (!win) {
    throw new Error('Permite las ventanas emergentes para imprimir el comprobante.');
  }

  const qrWidth = format === 'letter' ? 288 : format === '80mm' ? 216 : 180;
  const qrDataUrl = await getReceiptQrDataUrl(data, qrWidth);

  win.document.open();
  win.document.write(buildReceiptHtml(data, format, qrDataUrl));
  win.document.close();
  win.focus();

  // Se espera un instante a que el QR (data URL) esté pintado antes del diálogo.
  window.setTimeout(() => {
    try {
      win.print();
    } catch {
      // Si el navegador bloquea la impresión, el usuario aún puede imprimir
      // desde la ventana abierta con Ctrl+P.
    }
  }, 350);
}
