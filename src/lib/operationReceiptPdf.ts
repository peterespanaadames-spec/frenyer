/**
 * Comprobante de operación en PDF (Móvil 2 y web): reutiliza los datos y la
 * numeración de `operationReceiptPrint.ts` para descargar una copia en A4.
 */

import { jsPDF } from 'jspdf';
import {
  getOperationReceiptPublicUrl,
  getOperationReceiptQrDataUrl,
  operationReceiptLabel,
  operationReceiptPartyLabel,
  type OperationReceiptRow
} from './operationReceiptPrint';

const PAGE_W = 210;
const PAGE_H = 297;
const MARGIN = 16;
const MAX_W = PAGE_W - MARGIN * 2;
const BOTTOM = PAGE_H - 16;

const usd = (value: number): string =>
  `$ ${(Number(value) || 0).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`;

const ves = (value: number): string =>
  `Bs. ${(Number(value) || 0).toLocaleString('es-VE', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`;

function formatIssuedAt(value?: string | null): string {
  if (!value) return '—';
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

/** Genera el PDF del comprobante de operación listo para guardar o compartir. */
export async function buildOperationReceiptPdf(receipt: OperationReceiptRow): Promise<jsPDF> {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  let y = MARGIN;

  const ensure = (height: number) => {
    if (y + height > BOTTOM) {
      doc.addPage();
      y = MARGIN;
    }
  };

  const text = (
    value: string,
    size = 10,
    style: 'normal' | 'bold' = 'normal',
    color: [number, number, number] = [24, 24, 27],
    gap = 5,
    width = MAX_W,
    x = MARGIN
  ) => {
    doc.setFont('helvetica', style);
    doc.setFontSize(size);
    doc.setTextColor(color[0], color[1], color[2]);
    const lines: string[] = doc.splitTextToSize(String(value || ''), width);
    for (const line of lines) {
      ensure(gap);
      doc.text(line, x, y);
      y += gap;
    }
  };

  const row = (
    label: string,
    value: string,
    opts: { size?: number; bold?: boolean; color?: [number, number, number]; gap?: number } = {}
  ) => {
    const size = opts.size ?? 10;
    const gap = opts.gap ?? 5;
    ensure(gap);
    doc.setFont('helvetica', opts.bold ? 'bold' : 'normal');
    doc.setFontSize(size);
    const color = opts.color ?? [24, 24, 27];
    doc.setTextColor(color[0], color[1], color[2]);
    doc.text(label, MARGIN, y);
    doc.text(value, PAGE_W - MARGIN, y, { align: 'right' });
    y += gap;
  };

  const rule = (dashed = false) => {
    ensure(5);
    doc.setDrawColor(190, 190, 195);
    doc.setLineWidth(0.2);
    doc.setLineDashPattern(dashed ? [1, 1] : [], 0);
    doc.line(MARGIN, y, PAGE_W - MARGIN, y);
    doc.setLineDashPattern([], 0);
    y += 5;
  };

  const label = (value: string) => text(value, 8.5, 'bold', [113, 113, 122], 4.2);

  const business = receipt.snapshot?.business || {};
  const businessMessages = [
    business.rif ? `RIF: ${business.rif}` : '',
    business.address || '',
    business.phone ? `Telf: ${business.phone}` : '',
    business.email || ''
  ].filter(Boolean);

  // Encabezado del negocio.
  text(business.name || 'Frenyer', 17, 'bold', [24, 24, 27], 7.5);
  for (const line of businessMessages) {
    text(String(line), 9, 'normal', [113, 113, 122], 4.4);
  }
  y += 2;
  rule();

  // Identificación del comprobante.
  text(operationReceiptLabel(receipt), 11, 'bold', [24, 24, 27], 5.5);
  text(`N.º ${receipt.receipt_number || '—'}`, 16, 'bold', [24, 24, 27], 8);
  text(formatIssuedAt(receipt.issued_at), 9, 'normal', [113, 113, 122], 5);
  row('Estado', receipt.status || 'EMITIDO', { size: 9, color: [63, 63, 70] });
  y += 1;

  // Tercero y documento de origen.
  rule(true);
  label(operationReceiptPartyLabel(receipt.party_type).toUpperCase());
  text(receipt.party_name || '—', 12, 'bold', [24, 24, 27], 6);
  if (receipt.party_doc) text(`RIF / C.I.: ${receipt.party_doc}`, 9, 'normal', [63, 63, 70], 4.6);
  if (receipt.doc_number) text(`Documento: ${receipt.doc_number}`, 9, 'normal', [63, 63, 70], 4.6);
  if (receipt.concept) text(`Concepto: ${receipt.concept}`, 9.5, 'normal', [63, 63, 70], 4.8);
  y += 1;

  // Datos de la operación.
  rule(true);
  row('Forma de pago', receipt.payment_method || '—', { size: 9.5 });
  row('Referencia', receipt.reference || '—', { size: 9.5 });
  row('Emitido por', receipt.issued_by || 'Sistema', { size: 9.5 });
  y += 1;

  // Importes.
  rule();
  row('MONTO USD', usd(receipt.amount_usd), { size: 14, bold: true, gap: 7 });
  row('MONTO Bs.', ves(receipt.amount_ves), { size: 11.5, bold: true, gap: 6 });
  row('Tasa aplicada', `1 USD = ${(Number(receipt.exchange_rate) || 0).toFixed(2)} Bs.`, {
    size: 9,
    color: [113, 113, 122]
  });
  if (receipt.balance_before_usd != null) {
    row('Saldo anterior', usd(receipt.balance_before_usd), { size: 9.5 });
  }
  if (receipt.balance_after_usd != null) {
    row('Saldo después', usd(receipt.balance_after_usd), { size: 9.5 });
  }
  y += 1;

  // Nota y verificación digital.
  rule(true);
  text(
    'Documento de soporte de la operación registrada en el sistema. Conserve este comprobante.',
    9,
    'normal',
    [63, 63, 70],
    4.8
  );

  const publicUrl = getOperationReceiptPublicUrl(receipt.id);
  let qrDataUrl: string | null = null;
  try {
    qrDataUrl = await getOperationReceiptQrDataUrl(receipt, 300);
  } catch {
    qrDataUrl = null;
  }

  if (publicUrl || qrDataUrl) {
    const blockHeight = 30;
    ensure(blockHeight + 4);
    const qrY = y;
    if (qrDataUrl) {
      doc.addImage(qrDataUrl, 'PNG', MARGIN, qrY, 26, 26);
    }
    const textX = qrDataUrl ? MARGIN + 31 : MARGIN;
    const textWidth = PAGE_W - MARGIN - textX;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(24, 24, 27);
    doc.text('COMPROBANTE DIGITAL', textX, qrY + 4);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(63, 63, 70);
    const noteLines: string[] = doc.splitTextToSize(
      'Escanee el código QR para abrir la versión digital de este comprobante.',
      textWidth
    );
    let noteY = qrY + 9;
    for (const line of noteLines) {
      doc.text(line, textX, noteY);
      noteY += 4.2;
    }
    if (publicUrl) {
      doc.setTextColor(113, 113, 122);
      const urlLines: string[] = doc.splitTextToSize(publicUrl, textWidth);
      for (const line of urlLines) {
        if (noteY > qrY + 27) break;
        doc.text(line, textX, noteY);
        noteY += 4;
      }
    }
    y = qrY + blockHeight;
  }

  y += 4;
  ensure(10);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(113, 113, 122);
  doc.text('*** GRACIAS POR SU CONFIANZA ***', PAGE_W / 2, y, { align: 'center' });

  return doc;
}

/** Descarga el comprobante como `comprobante-{número}.pdf`. */
export async function downloadOperationReceiptPdf(receipt: OperationReceiptRow): Promise<string> {
  const doc = await buildOperationReceiptPdf(receipt);
  const safeNumber = String(receipt.receipt_number || receipt.id || 'operacion')
    .trim()
    .replace(/[^\w-]+/g, '-');
  const fileName = `comprobante-${safeNumber || 'operacion'}.pdf`;
  doc.save(fileName);
  return fileName;
}
