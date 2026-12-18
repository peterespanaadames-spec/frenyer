/**
 * Carga el detalle de una venta desde el servidor y lo convierte en los datos
 * del comprobante que comparten la pantalla de recibo y la venta cerrada.
 */

import { authenticatedFetch } from '../../lib/supabase/api';
import { getBusinessProfile } from '../../lib/businessProfile';
import { getPrintSettings } from '../../lib/printSettings';
import type { ReceiptData } from '../../lib/receiptPrint';
import { loadCustomers } from './data';

export interface ReceiptItem {
  id: string;
  name: string;
  quantity: number;
  unitPriceUsd: number;
  totalUsd: number;
}

export interface ReceiptPayment {
  method: string;
  amountUsd: number;
  amountVes: number;
}

export interface SaleDetail {
  id: string;
  docType: string;
  docNumber: string;
  controlNumber: string;
  createdAt: string;
  status: string;
  paymentType: string;
  exchangeRate: number;
  subtotalUsd: number;
  discountUsd: number;
  discountPercent: number;
  taxUsd: number;
  igtfUsd: number;
  surchargeUsd: number;
  surchargeReason: string;
  totalUsd: number;
  totalVes: number;
  notes: string;
  customerId: string;
  customerName: string;
  customerDoc: string;
  customerPhone: string;
  items: ReceiptItem[];
  payments: ReceiptPayment[];
}

export const displayDocNumber = (docNumber: string, docType: string): string => {
  if (!docNumber) return '';
  if (/^(FACT|NE|PED|#)/.test(docNumber)) return docNumber;
  const prefix = docType === 'NOTA' ? 'NE-' : docType === 'PEDIDO' ? 'PED-' : 'FACT-';
  return `${prefix}${docNumber}`;
};

/** Carga el detalle de una venta desde el servidor (mismo origen que el reporte). */
export async function loadSale(id: string): Promise<SaleDetail | null> {
  const res = await authenticatedFetch('/api/sales/report');
  if (!res.ok) return null;
  const report = await res.json();
  const sales: any[] = Array.isArray(report?.sales) ? report.sales : [];
  const customers: any[] = Array.isArray(report?.customers) ? report.customers : [];
  const allPayments: any[] = Array.isArray(report?.payments) ? report.payments : [];
  const allItems: any[] = Array.isArray(report?.saleItems) ? report.saleItems : [];

  const sale =
    sales.find((row) => row.id === id) ||
    sales.find((row) => row.doc_number === id) ||
    sales.find((row) =>
      ['FACT-', 'NE-', 'PED-', '#'].some((prefix) => `${prefix}${row.doc_number}` === id)
    );
  if (!sale) return null;

  const customer = sale.customer_id ? customers.find((row) => row.id === sale.customer_id) : null;

  const items: ReceiptItem[] = allItems
    .filter((item) => item.sale_id === sale.id)
    .map((item, index) => ({
      id: item.id || `${sale.id}-${index}`,
      name: item.name || 'Producto',
      quantity: Number(item.quantity) || 1,
      unitPriceUsd: Number(item.unit_price_usd) || 0,
      totalUsd:
        Number(item.total_usd) ||
        (Number(item.quantity) || 1) * (Number(item.unit_price_usd) || 0)
    }));

  const payments: ReceiptPayment[] = allPayments
    .filter((payment) => payment.sale_id === sale.id)
    .map((payment) => ({
      method: payment.method || 'Efectivo',
      amountUsd: Number(payment.amount_usd) || 0,
      amountVes: Number(payment.amount_ves) || 0
    }));
  if (payments.length === 0) {
    payments.push({
      method: sale.payment_type === 'CREDITO' ? 'Crédito' : 'Contado',
      amountUsd: Number(sale.total_usd) || 0,
      amountVes: Number(sale.total_ves) || 0
    });
  }

  const exchangeRate = Number(sale.exchange_rate) || 1;
  return {
    id: sale.id,
    docType: sale.doc_type || 'FACTURA',
    docNumber: sale.doc_number || String(sale.id).slice(0, 8),
    controlNumber: sale.control_number || '',
    createdAt: sale.created_at || '',
    status: sale.status || 'COMPLETADA',
    paymentType: sale.payment_type || 'CONTADO',
    exchangeRate,
    subtotalUsd: Number(sale.subtotal_usd) || 0,
    discountUsd: Number(sale.discount_usd) || 0,
    discountPercent: Number(sale.discount_percent) || 0,
    taxUsd: Number(sale.tax_usd) || 0,
    igtfUsd: Number(sale.igtf_usd) || 0,
    surchargeUsd: Number(sale.surcharge_usd) || 0,
    surchargeReason: sale.surcharge_reason || '',
    totalUsd: Number(sale.total_usd) || 0,
    totalVes: Number(sale.total_ves) || (Number(sale.total_usd) || 0) * exchangeRate,
    notes: sale.notes || '',
    customerId: sale.customer_id || '',
    customerName: customer?.name || 'Consumidor final',
    customerDoc: customer
      ? `${customer.doc_type ? `${customer.doc_type} ` : ''}${customer.doc_number || ''}`.trim()
      : '',
    customerPhone: customer?.phone || '',
    items,
    payments
  };
}

/** Arma los datos bimonetarios del comprobante a partir del detalle de venta. */
export function buildReceiptData(sale: SaleDetail): ReceiptData {
  const business = getBusinessProfile();
  return {
    saleId: sale.id,
    docType: sale.docType,
    docNumber: displayDocNumber(sale.docNumber, sale.docType),
    date: sale.createdAt ? new Date(sale.createdAt).toLocaleString('es-VE') : '',
    issuedAt: sale.createdAt,
    assignedAt: sale.createdAt,
    paymentCondition: sale.paymentType,
    currencyLabel: 'Bs. / USD',
    controlNumber: sale.controlNumber || undefined,
    status: sale.status,
    clientName: sale.customerName,
    clientDoc: sale.customerDoc || undefined,
    clientPhone: sale.customerPhone || undefined,
    items: sale.items.map((item) => ({
      name: item.name,
      quantity: item.quantity,
      unitPriceUSD: item.unitPriceUsd
    })),
    subtotalUSD: sale.subtotalUsd,
    discountUSD: sale.discountUsd,
    discountPercent: sale.discountPercent,
    taxUSD: sale.taxUsd,
    igtfUSD: sale.igtfUsd,
    surchargeUSD: sale.surchargeUsd,
    surchargeReason: sale.surchargeReason,
    totalUSD: sale.totalUsd,
    totalVES: sale.totalVes,
    rate: sale.exchangeRate,
    payments: sale.payments.map((payment) => ({
      method: payment.method,
      amountUSD: payment.amountUsd,
      amountVES: payment.amountVes
    })),
    business: {
      name: business.businessName,
      rif: business.rif,
      address: business.address,
      phone: business.phone
    },
    footerNote: getPrintSettings().footerMessage
  };
}

/** Carga y arma el comprobante completo de una venta. */
export async function loadReceiptDataForSale(saleId: string): Promise<ReceiptData | null> {
  if (!saleId) return null;
  const sale = await loadSale(saleId);
  return sale ? buildReceiptData(sale) : null;
}

export interface CustomerPhoneQuery {
  customerId?: string;
  customerName?: string;
  customerDoc?: string;
  fallbackPhone?: string;
}

/**
 * Busca el teléfono vigente del cliente en la base de datos de clientes.
 * Si la consulta falla o el cliente no está enlazado, usa el del respaldo.
 */
export async function lookupCustomerPhone(query: CustomerPhoneQuery): Promise<string> {
  try {
    const result = await loadCustomers();
    if (result.ok && result.data && result.data.length > 0) {
      if (query.customerId) {
        const byId = result.data.find((entry) => entry.id === query.customerId);
        if (byId?.phone) return byId.phone;
      }
      const doc = String(query.customerDoc || '').replace(/\D/g, '');
      if (doc) {
        const byDoc = result.data.find(
          (entry) => entry.docNumber && entry.docNumber.replace(/\D/g, '') === doc
        );
        if (byDoc?.phone) return byDoc.phone;
      }
      const name = String(query.customerName || '').trim().toLowerCase();
      if (name && name !== 'consumidor final') {
        const byName = result.data.find(
          (entry) => entry.name.trim().toLowerCase() === name && Boolean(entry.phone)
        );
        if (byName?.phone) return byName.phone;
      }
    }
  } catch {
    // La consulta es de apoyo: se continúa con el teléfono ya cargado.
  }
  return String(query.fallbackPhone || '');
}
