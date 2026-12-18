/**
 * Recibo de venta de Móvil 2: arma el PDF, lo imprime o lo comparte por
 * WhatsApp con el enlace público de verificación.
 */

import { jsPDF } from 'jspdf';
import type { ReceiptData } from '../../lib/receiptPrint';
import { getReceiptQrDataUrl, receiptDocLabel } from '../../lib/receiptPrint';

const usd = (value: number) => `$ ${(Number(value) || 0).toFixed(2)}`;
const ves = (value: number) =>
  `Bs. ${(Number(value) || 0).toLocaleString('es-VE', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`;

/** Teléfono venezolano listo para wa.me (58 + 10 dígitos). */
export function whatsappNumber(phone: string): string {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('0058')) return `58${digits.slice(4)}`;
  if (digits.startsWith('58')) return digits;
  if (digits.length === 11 && digits.startsWith('0')) return `58${digits.slice(1)}`;
  if (digits.length === 10) return `58${digits}`;
  return digits;
}

/** Verifica que el número normalizado tenga formato válido para WhatsApp. */
export function isWhatsAppCompatible(phone: string): boolean {
  const target = whatsappNumber(phone);
  if (!target) return false;
  if (/^58\d{10}$/.test(target)) return true;
  return /^\d{10,15}$/.test(target);
}

/** Enlace público del comprobante (página de verificación). */
export function receiptLink(saleId?: string): string {
  if (!saleId || typeof window === 'undefined') return '';
  return `${window.location.origin}/verificar/${saleId}`;
}

/** Mensaje que recibe el cliente por WhatsApp. */
export function receiptMessage(data: ReceiptData, link: string): string {
  const name = data.clientName && data.clientName !== 'Consumidor final' ? ` ${data.clientName}` : '';
  const docLabel = receiptDocLabel(data.docType).toLowerCase();
  const lines = [
    `Hola${name}, saludos. ¡Gracias por su compra!`,
    `Adjuntamos su ${docLabel} N.° ${data.docNumber} de ${data.business.name} en formato PDF.`,
    `Total: ${ves(data.totalVES)} (${usd(data.totalUSD)}).`,
    link ? `Puede verificarlo aquí: ${link}` : ''
  ];
  return lines.filter(Boolean).join(' ');
}

export function receiptUrlFor(
  phone: string,
  message: string,
  fallbackData?: ReceiptData,
  fallbackLink = ''
): string {
  const target = whatsappNumber(phone);
  const text = encodeURIComponent(message || (fallbackData ? receiptMessage(fallbackData, fallbackLink) : ''));
  return target ? `https://wa.me/${target}?text=${text}` : `https://wa.me/?text=${text}`;
}

export function receiptWhatsappUrl(data: ReceiptData, link: string, phone: string): string {
  return receiptUrlFor(phone, receiptMessage(data, link));
}

/* --------------------------------- PDF ----------------------------------- */

const PAGE_W = 210;
const PAGE_H = 297;
const MARGIN = 14;
const MAX_W = PAGE_W - MARGIN * 2;
const BOTTOM = PAGE_H - 14;

export async function buildReceiptPdf(data: ReceiptData): Promise<jsPDF> {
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
    gap = 5
  ) => {
    doc.setFont('helvetica', style);
    doc.setFontSize(size);
    doc.setTextColor(color[0], color[1], color[2]);
    const lines: string[] = doc.splitTextToSize(String(value || ''), MAX_W);
    for (const line of lines) {
      ensure(gap);
      doc.text(line, MARGIN, y);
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
    ensure(4);
    doc.setDrawColor(190, 190, 195);
    doc.setLineWidth(0.2);
    if (dashed) doc.setLineDashPattern([1, 1], 0);
    else doc.setLineDashPattern([], 0);
    doc.line(MARGIN, y, PAGE_W - MARGIN, y);
    doc.setLineDashPattern([], 0);
    y += 5;
  };

  // Negocio
  text(data.business.name, 16, 'bold', [24, 24, 27], 7);
  if (data.business.rif) text(`RIF: ${data.business.rif}`, 9, 'normal', [113, 113, 122], 4.5);
  if (data.business.address) text(data.business.address, 9, 'normal', [113, 113, 122], 4.5);
  if (data.business.phone) text(`Tel: ${data.business.phone}`, 9, 'normal', [113, 113, 122], 4.5);
  y += 2;
  rule();

  // Documento
  row(receiptDocLabel(data.docType).toUpperCase(), data.docNumber, { size: 12, bold: true });
  if (data.controlNumber) row('Nro. de control', data.controlNumber, { size: 9 });
  row('Fecha', data.date, { size: 9 });
  row('Condición', data.paymentCondition === 'CREDITO' ? 'CRÉDITO' : 'CONTADO', { size: 9 });
  if (data.status) row('Estado', data.status, { size: 9 });
  y += 1;
  rule(true);

  // Cliente
  text('Cliente', 9, 'bold', [113, 113, 122], 4.5);
  text(data.clientName || 'Consumidor final', 11, 'bold', [24, 24, 27], 5.5);
  if (data.clientDoc) text(`C.I./RIF: ${data.clientDoc}`, 9, 'normal', [63, 63, 70], 4.5);
  if (data.clientPhone) text(`Teléfono: ${data.clientPhone}`, 9, 'normal', [63, 63, 70], 4.5);
  y += 1;
  rule(true);

  // Artículos
  text('Artículos', 9, 'bold', [113, 113, 122], 5);
  for (const item of data.items) {
    const total = (Number(item.quantity) || 0) * (Number(item.unitPriceUSD) || 0);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(24, 24, 27);
    const nameLines: string[] = doc.splitTextToSize(item.name, MAX_W - 38);
    for (const line of nameLines) {
      ensure(5.5);
      doc.text(line, MARGIN, y);
      y += 5;
    }
    row(
      `  ${item.quantity} × ${usd(item.unitPriceUSD)}`,
      `${usd(total)} · ${ves(total * data.rate)}`,
      { size: 9, color: [63, 63, 70], gap: 4.5 }
    );
  }
  y += 1;
  rule();

  // Totales
  row('Subtotal', usd(data.subtotalUSD));
  if ((data.discountUSD || 0) > 0) {
    const pct = (data.discountPercent || 0) > 0 ? ` (${data.discountPercent}%)` : '';
    row(`Descuento${pct}`, `- ${usd(data.discountUSD || 0)}`);
  }
  if ((data.taxUSD || 0) > 0) row('IVA', usd(data.taxUSD || 0));
  if ((data.igtfUSD || 0) > 0) row('IGTF', usd(data.igtfUSD || 0));
  if ((data.surchargeUSD || 0) > 0) {
    row(`Cargo adicional${data.surchargeReason ? ` (${data.surchargeReason})` : ''}`, usd(data.surchargeUSD || 0));
  }
  y += 1;
  rule();
  row('TOTAL', usd(data.totalUSD), { size: 14, bold: true, gap: 7 });
  row('TOTAL en bolívares', ves(data.totalVES), { size: 11, bold: true });
  row('Tasa aplicada', `1 USD = ${(Number(data.rate) || 0).toFixed(2)} Bs.`, { size: 9, color: [113, 113, 122] });

  // Pagos
  if (data.payments && data.payments.length > 0) {
    y += 2;
    rule(true);
    text('Formas de pago', 9, 'bold', [113, 113, 122], 5);
    for (const payment of data.payments) {
      row(payment.method, `${usd(payment.amountUSD)}${payment.amountVES ? ` · ${ves(payment.amountVES)}` : ''}`, {
        size: 9.5,
        gap: 4.8
      });
    }
  }

  // Pie
  y += 3;
  rule(true);
  const link = receiptLink(data.saleId);
  if (link) {
    let qrDataUrl: string | null = null;
    try {
      qrDataUrl = await getReceiptQrDataUrl(data, 360);
    } catch {
      qrDataUrl = null;
    }

    if (qrDataUrl) {
      const qrSize = 34;
      if (y + qrSize + 14 > BOTTOM) {
        doc.addPage();
        y = MARGIN;
      }
      doc.addImage(qrDataUrl, 'PNG', (PAGE_W - qrSize) / 2, y, qrSize, qrSize);
      y += qrSize + 1;

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(113, 113, 122);
      doc.text('Escanea para verificar tu comprobante', PAGE_W / 2, y, { align: 'center' });
      y += 4.5;

      doc.setTextColor(37, 99, 235);
      const linkLines: string[] = doc.splitTextToSize(link, MAX_W);
      for (const line of linkLines) {
        ensure(4.2);
        doc.text(line, PAGE_W / 2, y, { align: 'center' });
        y += 4.2;
      }
      y += 2;
    } else {
      text(link, 8, 'normal', [37, 99, 235], 4.5);
    }
  }
  text('¡Gracias por su compra!', 10, 'bold', [24, 24, 27], 5);
  if (data.footerNote) text(data.footerNote, 9, 'normal', [113, 113, 122], 4.5);

  return doc;
}

function pdfFileName(data: ReceiptData): string {
  const doc = String(data.docNumber || 'recibo').replace(/[^\w-]+/g, '-');
  return `recibo-${doc}.pdf`;
}

export async function downloadReceiptPdf(data: ReceiptData): Promise<void> {
  const doc = await buildReceiptPdf(data);
  doc.save(pdfFileName(data));
}

/**
 * PDF y mensaje ya armados para compartir. Se preparan antes del clic para
 * conservar la activación del usuario y poder adjuntar el archivo en móvil.
 */
export interface PreparedReceipt {
  file: File;
  message: string;
  title: string;
}

export async function prepareReceiptShare(
  data: ReceiptData,
  link: string
): Promise<PreparedReceipt> {
  const doc = await buildReceiptPdf(data);
  const file = new File([doc.output('blob')], pdfFileName(data), {
    type: 'application/pdf'
  });
  return {
    file,
    message: receiptMessage(data, link),
    title: `Recibo ${data.docNumber}`
  };
}

function downloadPreparedFile(file: File): void {
  const url = URL.createObjectURL(file);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = file.name;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Envía el comprobante por WhatsApp con el mensaje y el PDF adjunto. Debe
 * llamarse directamente desde el clic: el PDF ya está armado, así el menú
 * nativo de compartir recibe el archivo junto al saludo y el agradecimiento.
 */
export async function sharePreparedReceipt(
  prepared: PreparedReceipt,
  phone: string
): Promise<'shared' | 'whatsapp'> {
  if (!isWhatsAppCompatible(phone)) {
    throw new Error('El teléfono del cliente no es compatible con WhatsApp.');
  }
  const nav = navigator as unknown as {
    canShare?: (data?: ShareData & { files?: File[] }) => boolean;
    share?: (data?: ShareData & { files?: File[] }) => Promise<void>;
  };
  let canShareFiles = false;
  try {
    canShareFiles = Boolean(
      nav.share &&
        nav.canShare?.({
          files: [prepared.file],
          text: prepared.message,
          title: prepared.title
        })
    );
  } catch {
    canShareFiles = false;
  }

  if (canShareFiles && nav.share) {
    try {
      await nav.share({
        files: [prepared.file],
        text: prepared.message,
        title: prepared.title
      });
      return 'shared';
    } catch (error) {
      // El usuario puede cancelar el diálogo del sistema: se trata como hecho.
      if ((error as Error)?.name === 'AbortError') return 'shared';
    }
  }

  // Sin compartir archivos (escritorio o navegador sin soporte): se descarga el
  // PDF y se abre WhatsApp con el saludo y el agradecimiento ya escritos.
  downloadPreparedFile(prepared.file);
  window.open(receiptUrlFor(phone, prepared.message), '_blank', 'noopener');
  return 'whatsapp';
}

/** Compatibilidad: prepara y comparte el comprobante en un solo paso. */
export async function shareReceipt(
  data: ReceiptData,
  link: string,
  phone: string
): Promise<'shared' | 'whatsapp'> {
  if (!isWhatsAppCompatible(phone)) {
    throw new Error('El teléfono del cliente no es compatible con WhatsApp.');
  }
  const prepared = await prepareReceiptShare(data, link);
  return sharePreparedReceipt(prepared, phone);
}
