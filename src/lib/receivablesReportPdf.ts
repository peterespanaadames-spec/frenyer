/**
 * Reporte PDF de fiados / cuentas por cobrar de Móvil 2.
 *
 * jsPDF se carga solo al generar el archivo (import dinámico), para no sumar
 * su peso a la pantalla de Fiaos. El PDF lleva encabezado del negocio, la
 * tabla del estatus elegido, el total pendiente y numeración de páginas.
 */

import { formatUSD } from './currency';

export interface ReceivablesPdfRow {
  customerName: string;
  docNumber: string;
  concept: string;
  dueDate: string;
  balanceUsd: number;
  status: string;
}

export interface ReceivablesPdfInput {
  title: string;
  rows: ReceivablesPdfRow[];
  pendingTotal: number;
  business: {
    businessName: string;
    rif: string;
    phone: string;
    address?: string;
  };
  generatedAt?: Date;
}

const PAGE_WIDTH = 210;
const PAGE_HEIGHT = 297;
const MARGIN = 12;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2;

const COLUMNS: Array<{ label: string; x: number; width: number; align?: 'right' }> = [
  { label: 'Cliente', x: MARGIN, width: 42 },
  { label: 'Documento', x: 54, width: 24 },
  { label: 'Concepto', x: 78, width: 40 },
  { label: 'Vence', x: 118, width: 20 },
  { label: 'Saldo USD', x: 138, width: 24, align: 'right' },
  { label: 'Estado', x: 162, width: 36 }
];

function truncate(doc: any, text: string, maxWidth: number): string {
  const value = String(text ?? '');
  if (doc.getTextWidth(value) <= maxWidth) return value;
  let cut = value;
  while (cut.length > 1 && doc.getTextWidth(`${cut}…`) > maxWidth) {
    cut = cut.slice(0, -1);
  }
  return `${cut}…`;
}

function slug(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
}

/** Genera y descarga el PDF. Devuelve el nombre del archivo. */
export async function downloadReceivablesPdf(input: ReceivablesPdfInput): Promise<string> {
  const { jsPDF } = await import('jspdf');
  const doc: any = new jsPDF({ unit: 'mm', format: 'a4' });
  const business = input.business;
  const generatedAt = input.generatedAt || new Date();

  // Encabezado del negocio.
  doc.setTextColor(17, 24, 39);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.text(business.businessName || 'Frenyer', MARGIN, 16);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(75, 85, 99);
  doc.text(`RIF: ${business.rif || ''} | Tel: ${business.phone || ''}`, MARGIN, 21);
  if (business.address) doc.text(business.address, MARGIN, 25);

  doc.setDrawColor(75, 85, 99);
  doc.line(MARGIN, 29, PAGE_WIDTH - MARGIN, 29);

  doc.setTextColor(17, 24, 39);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text(`FIADOS - ${input.title}`.toUpperCase(), MARGIN, 37);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(75, 85, 99);
  doc.text(
    `Generado el ${generatedAt.toLocaleString('es-VE')} - ${input.rows.length} cuentas`,
    MARGIN,
    42
  );

  const drawTableHead = (y: number): number => {
    doc.setFillColor(75, 85, 99);
    doc.rect(MARGIN, y - 5, CONTENT_WIDTH, 7, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    for (const column of COLUMNS) {
      doc.text(
        column.label,
        column.align === 'right' ? column.x + column.width : column.x,
        y
      );
    }
    return y + 6;
  };

  let y = drawTableHead(50);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.2);

  for (const row of input.rows) {
    if (y > PAGE_HEIGHT - 24) {
      doc.addPage();
      y = drawTableHead(MARGIN + 10);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.2);
    }
    const cells = [
      row.customerName,
      row.docNumber,
      row.concept,
      row.dueDate,
      formatUSD(row.balanceUsd, '$ '),
      row.status
    ];
    doc.setTextColor(17, 24, 39);
    COLUMNS.forEach((column, index) => {
      const text = truncate(doc, cells[index] || '', column.width - 2);
      doc.text(
        text,
        column.align === 'right' ? column.x + column.width : column.x,
        y
      );
    });
    doc.setDrawColor(229, 231, 235);
    doc.line(MARGIN, y + 2, PAGE_WIDTH - MARGIN, y + 2);
    y += 6;
  }

  y += 4;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(17, 24, 39);
  doc.text(
    `Saldo pendiente del listado: ${formatUSD(input.pendingTotal, '$ ')}`,
    PAGE_WIDTH - MARGIN,
    y,
    { align: 'right' }
  );

  // Pie y numeración en cada página.
  const pages = doc.getNumberOfPages();
  for (let page = 1; page <= pages; page += 1) {
    doc.setPage(page);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(107, 114, 128);
    doc.text(
      `${business.businessName || 'Frenyer'} - RIF ${business.rif || ''} - ${business.phone || ''}`,
      MARGIN,
      PAGE_HEIGHT - 8
    );
    doc.text(`Página ${page} de ${pages}`, PAGE_WIDTH - MARGIN, PAGE_HEIGHT - 8, {
      align: 'right'
    });
  }

  const fileName = `fiados-${slug(input.title)}-${generatedAt.toISOString().slice(0, 10)}.pdf`;
  doc.save(fileName);
  return fileName;
}
