/**
 * Capa de datos de Móvil 2.
 *
 * Todos los datos vienen de los mismos servicios y endpoints que usa el
 * sistema actual: no hay tablas nuevas, ni columnas nuevas, ni consultas
 * directas a la base de datos desde el navegador.
 */

import { authenticatedFetch } from '../../lib/supabase/api';
import { fetchProductsFromSupabase } from '../../lib/supabase/db';

export type Period = 'day' | 'month' | 'year';

export const roundMoney = (value: unknown): number =>
  Math.round((Number(value) || 0) * 100) / 100;

/* --------------------------------- Tipos --------------------------------- */

export interface M2Product {
  sku: string;
  name: string;
  category: string;
  priceUsd: number;
  costUsd: number;
  stock: number;
  minStock: number;
  unit: string;
}

export interface M2Sale {
  id: string;
  docNumber: string;
  createdAt: string;
  totalUsd: number;
  totalVes: number;
  status: string;
  paymentType: string;
  docType: string;
}

export interface M2Payment {
  id: string;
  saleId: string;
  method: string;
  amountUsd: number;
  createdAt: string;
}

export interface M2SaleItem {
  saleId: string;
  sku: string;
  name: string;
  quantity: number;
  unitPriceUsd: number;
  totalUsd: number;
}

export interface M2Expense {
  id: string;
  name: string;
  description: string;
  category: string;
  type: 'FIJO' | 'VARIABLE';
  amount: number;
  currency: 'USD' | 'VES';
  exchangeRate: number;
  dueDate: string;
  status: string;
  createdAt: string;
}

export interface M2Receivable {
  id: string;
  customerName: string;
  docNumber: string;
  concept: string;
  totalUsd: number;
  balanceUsd: number;
  status: string;
  dueDate: string;
  createdAt: string;
}

export interface M2Account {
  id: string;
  name: string;
  currency: 'USD' | 'VES';
  type: string;
}

export interface M2Customer {
  id: string;
  name: string;
  docNumber: string;
  phone: string;
}

export interface SalesReport {
  rate: number | null;
  sales: M2Sale[];
  payments: M2Payment[];
  saleItems: M2SaleItem[];
}

export interface Result<T> {
  ok: boolean;
  data?: T;
  error?: string;
}

/* ------------------------------- Utilidades ------------------------------- */

async function readJson(url: string): Promise<Result<any>> {
  try {
    const res = await authenticatedFetch(url);
    const json = await res.json().catch(() => null);
    if (!res.ok || !json) {
      return { ok: false, error: 'No se pudo consultar el servidor.' };
    }
    if (json.success === false) {
      return { ok: false, error: String(json.error || 'El servidor devolvió un error.') };
    }
    return { ok: true, data: json.data ?? json };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Error de conexión.' };
  }
}

function pick(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function num(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** ¿La fecha cae dentro del periodo elegido? */
export function isInPeriod(iso: string | null | undefined, period: Period): boolean {
  if (!iso) return false;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return false;
  const now = new Date();
  if (period === 'year') return date.getFullYear() === now.getFullYear();
  if (period === 'month') {
    return date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth();
  }
  return (
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  );
}

export function periodLabel(period: Period): string {
  if (period === 'year') return 'Este año';
  if (period === 'month') return 'Este mes';
  return 'Hoy';
}

/* -------------------------------- Productos ------------------------------- */

export async function loadProducts(): Promise<Result<M2Product[]>> {
  try {
    const rows = await fetchProductsFromSupabase();
    const list = (rows || [])
      .map((p) => ({
        sku: pick(p.sku),
        name: pick(p.name, 'Producto'),
        category: pick(p.category, 'General'),
        priceUsd: num(p.price_usd),
        costUsd: num(p.cost_usd),
        stock: num(p.stock),
        minStock: num(p.min_stock),
        unit: pick(p.unit, 'Unidad')
      }))
      .filter((p) => p.sku && p.name);
    return { ok: true, data: list };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'No se pudo cargar el inventario.' };
  }
}

/* --------------------------------- Ventas --------------------------------- */

export async function loadSalesReport(): Promise<Result<SalesReport>> {
  try {
    const res = await authenticatedFetch('/api/sales/report');
    const json = await res.json().catch(() => null);
    if (!res.ok || !json) {
      return { ok: false, error: 'No se pudo consultar las ventas.' };
    }
    const sales: M2Sale[] = (Array.isArray(json.sales) ? json.sales : []).map((s: any) => ({
      id: pick(s.id),
      docNumber: pick(s.doc_number),
      createdAt: pick(s.created_at),
      totalUsd: num(s.total_usd),
      totalVes: num(s.total_ves),
      status: pick(s.status, 'COMPLETADA'),
      paymentType: pick(s.payment_type, 'CONTADO'),
      docType: pick(s.doc_type, 'FACTURA')
    }));

    const payments: M2Payment[] = (Array.isArray(json.payments) ? json.payments : []).map((p: any) => ({
      id: pick(p.id),
      saleId: pick(p.sale_id),
      method: pick(p.method, 'Efectivo'),
      amountUsd: num(p.amount_usd),
      createdAt: pick(p.created_at)
    }));

    const saleItems: M2SaleItem[] = (Array.isArray(json.saleItems) ? json.saleItems : []).map((it: any) => ({
      saleId: pick(it.sale_id),
      sku: pick(it.sku),
      name: pick(it.name, 'Producto'),
      quantity: num(it.quantity),
      unitPriceUsd: num(it.unit_price_usd),
      totalUsd: num(it.total_usd)
    }));

    return {
      ok: true,
      data: {
        rate: Number.isFinite(Number(json.rate)) && Number(json.rate) > 0 ? Number(json.rate) : null,
        sales,
        payments,
        saleItems
      }
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'No se pudo consultar las ventas.' };
  }
}

/** Siguiente correlativo de documento, igual que usa el POS actual. */
export async function nextDocumentNumber(type: 'FACTURA' | 'NOTA' = 'FACTURA'): Promise<string> {
  try {
    const res = await authenticatedFetch(`/api/sales/last-doc-number?type=${type}`);
    const json = await res.json().catch(() => null);
    const last = json?.data?.doc_number;
    const digits = String(last || '').match(/\d+/);
    const next = digits ? Number(digits[0]) + 1 : 1;
    return String(Number.isFinite(next) ? next : 1).padStart(8, '0');
  } catch {
    return '00000001';
  }
}

export interface SaleLineInput {
  sku: string;
  name: string;
  quantity: number;
  unitPriceUsd: number;
}

export interface QuickSalePayment {
  method: string;
  amountUsd: number;
  /** Moneda en la que pagó el cliente: en bolívares no se trata como dólares. */
  currency?: 'USD' | 'VES';
  bankAccountId?: string | null;
}

export interface QuickSaleInput {
  lines: SaleLineInput[];
  rate: number;
  paymentType: 'CONTADO' | 'CREDITO';
  customerId?: string | null;
  /** Uno o varios pagos simultáneos (efectivo, dólares, cuentas). */
  payments?: QuickSalePayment[] | null;
}

export interface QuickSaleResult {
  success: boolean;
  docNumber?: string;
  saleId?: string;
  error?: string;
  warning?: string;
}

/**
 * Registra una venta con el mismo contrato que el POS actual:
 * subtotal = suma de líneas, descuento = 0, impuestos = 0 y
 * total = base + impuestos. El servidor valida stock y descuenta inventario.
 */
export async function createQuickSale(input: QuickSaleInput): Promise<QuickSaleResult> {
  const subtotal = roundMoney(
    input.lines.reduce((sum, line) => sum + line.quantity * line.unitPriceUsd, 0)
  );
  if (!(subtotal > 0) || input.lines.length === 0) {
    return { success: false, error: 'Agrega al menos un producto antes de cobrar.' };
  }

  const rate = input.rate > 0 ? input.rate : 1;
  const docNumber = await nextDocumentNumber('FACTURA');

  const items = input.lines.map((line) => {
    const lineTotal = roundMoney(line.quantity * line.unitPriceUsd);
    return {
      sku: line.sku,
      name: line.name,
      quantity: line.quantity,
      unit_price_usd: roundMoney(line.unitPriceUsd),
      total_usd: lineTotal,
      total_ves: roundMoney(lineTotal * rate)
    };
  });

  const paymentInputs = (input.payments || []).filter(
    (payment) => roundMoney(payment.amountUsd) > 0
  );
  const payments = paymentInputs.map((payment) => ({
    method: payment.method,
    amount_usd: roundMoney(payment.amountUsd),
    amount_ves: roundMoney(payment.amountUsd * rate),
    exchange_rate: rate,
    bank_account_id: payment.bankAccountId || null
  }));

  const sale = {
    doc_type: 'FACTURA',
    doc_number: docNumber,
    status: 'COMPLETADA',
    payment_type: input.paymentType,
    customer_id: input.customerId || null,
    exchange_rate: rate,
    subtotal_usd: subtotal,
    discount_percent: 0,
    discount_usd: 0,
    surcharge_usd: 0,
    tax_usd: 0,
    igtf_usd: 0,
    total_usd: subtotal,
    total_ves: roundMoney(subtotal * rate),
    notes: 'Venta registrada desde Móvil 2'
  };

  try {
    const res = await authenticatedFetch('/api/sales', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sale, items, payments })
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.success) {
      return { success: false, error: json?.error || 'No se pudo registrar la venta.' };
    }

    // Tesorería: un movimiento por cada forma de pago, en su propia moneda.
    // Si el cliente paga en bolívares, la cuenta recibe bolívares, no dólares.
    let warning: string | undefined;
    for (const payment of paymentInputs) {
      const paymentCurrency: 'USD' | 'VES' = payment.currency === 'VES' ? 'VES' : 'USD';
      const paidUsd = roundMoney(payment.amountUsd);
      const treasuryAmount = paymentCurrency === 'VES' ? roundMoney(paidUsd * rate) : paidUsd;
      try {
        const movement = await authenticatedFetch('/api/bank-movements', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            bank_account_id: payment.bankAccountId || null,
            type: 'ENTRADA',
            concept: `Venta Móvil 2 - ${docNumber}`,
            reference: docNumber,
            user_name: 'Móvil 2',
            rate,
            commission: 0,
            currency: paymentCurrency,
            amount: treasuryAmount
          })
        });
        const movementJson = await movement.json().catch(() => null);
        if (!movement.ok || !movementJson?.success) {
          warning =
            movementJson?.error || 'La venta quedó registrada, pero un ingreso no llegó a tesorería.';
        }
      } catch {
        warning = 'La venta quedó registrada, pero un ingreso no llegó a tesorería.';
      }
    }

    return {
      success: true,
      docNumber,
      saleId: json?.saleId || json?.data?.id,
      warning
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'No se pudo registrar la venta.' };
  }
}

/* --------------------------------- Gastos --------------------------------- */

export async function loadExpenses(): Promise<Result<M2Expense[]>> {
  const result = await readJson('/api/expenses');
  if (!result.ok) return { ok: false, error: result.error };
  const rows = Array.isArray(result.data) ? result.data : [];
  return {
    ok: true,
    data: rows.map((e: any) => ({
      id: pick(e.id),
      name: pick(e.name, 'Gasto'),
      description: pick(e.description),
      category: pick(e.category, 'Otros'),
      type: e.type === 'FIJO' ? 'FIJO' : 'VARIABLE',
      amount: num(e.amount),
      currency: e.currency === 'VES' ? 'VES' : 'USD',
      exchangeRate: num(e.exchange_rate),
      dueDate: pick(e.due_date),
      status: pick(e.status, 'PENDIENTE'),
      createdAt: pick(e.created_at)
    }))
  };
}

export interface NewExpenseInput {
  name: string;
  description?: string;
  category: string;
  type: 'FIJO' | 'VARIABLE';
  amount: number;
  currency: 'USD' | 'VES';
  exchangeRate: number;
  dueDate: string;
  notes?: string;
}

export async function createExpense(input: NewExpenseInput): Promise<Result<null>> {
  try {
    const res = await authenticatedFetch('/api/expenses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: input.name,
        description: input.description || '',
        category: input.category,
        type: input.type,
        amount: roundMoney(input.amount),
        currency: input.currency,
        exchange_rate: input.exchangeRate,
        due_date: input.dueDate,
        frequency: input.type === 'FIJO' ? 'MENSUAL' : null,
        status: 'PENDIENTE',
        notes: input.notes || null
      })
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || json?.success === false) {
      return { ok: false, error: json?.error || 'No se pudo guardar el gasto.' };
    }
    return { ok: true, data: null };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'No se pudo guardar el gasto.' };
  }
}

/* ---------------------------- Cuentas por cobrar --------------------------- */

export async function loadReceivables(): Promise<Result<M2Receivable[]>> {
  const result = await readJson('/api/accounts-receivable');
  if (!result.ok) return { ok: false, error: result.error };
  const rows = Array.isArray(result.data) ? result.data : [];
  return {
    ok: true,
    data: rows.map((r: any) => {
      const total = num(r.total_usd ?? r.totalUsd);
      const balance = num(r.balance_usd ?? r.balanceUsd ?? total);
      return {
        id: pick(r.id),
        customerName: pick(r.customer_name ?? r.customers?.name ?? r.customerName, 'Cliente'),
        docNumber: pick(r.doc_number ?? r.docNumber),
        concept: pick(r.concept, 'Venta a crédito'),
        totalUsd: total,
        balanceUsd: balance,
        status: pick(r.status, 'PENDIENTE'),
        dueDate: pick(r.due_date ?? r.dueDate),
        createdAt: pick(r.created_at ?? r.createdAt)
      };
    })
  };
}

export async function payReceivable(
  receivableId: string,
  amountUsd: number,
  bankAccountId: string | null,
  method: string,
  rate: number
): Promise<Result<null>> {
  try {
    const res = await authenticatedFetch(`/api/accounts-receivable/${receivableId}/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        amount_usd: roundMoney(amountUsd),
        amount_ves: roundMoney(amountUsd * rate),
        exchange_rate: rate,
        bank_account_id: bankAccountId,
        payment_method: method,
        reference: 'COBRO-MOVIL2'
      })
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.success) {
      return { ok: false, error: json?.error || 'No se pudo registrar el abono.' };
    }

    if (bankAccountId) {
      try {
        await authenticatedFetch('/api/bank-movements', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            bank_account_id: bankAccountId,
            type: 'ENTRADA',
            concept: 'Cobro de fiado (Móvil 2)',
            reference: 'COBRO-MOVIL2',
            user_name: 'Móvil 2',
            rate,
            commission: 0,
            amount: roundMoney(amountUsd)
          })
        });
      } catch {
        // El abono a la deuda ya quedó registrado; el movimiento es complementario.
      }
    }

    return { ok: true, data: null };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'No se pudo registrar el abono.' };
  }
}

/* ------------------------------- Catálogos -------------------------------- */

export async function loadBankAccounts(): Promise<Result<M2Account[]>> {
  const result = await readJson('/api/bank-accounts');
  if (!result.ok) return { ok: false, error: result.error };
  const rows = Array.isArray(result.data) ? result.data : [];
  return {
    ok: true,
    data: rows
      .filter((a: any) => !a.status || a.status === 'Activo')
      .map((a: any) => ({
        id: pick(a.id),
        name: pick(a.bank_name, 'Caja'),
        currency: a.currency === 'VES' ? 'VES' : 'USD',
        type: pick(a.account_type, 'Efectivo')
      }))
  };
}

export async function loadCustomers(): Promise<Result<M2Customer[]>> {
  const result = await readJson('/api/customers');
  if (!result.ok) return { ok: false, error: result.error };
  const rows = Array.isArray(result.data) ? result.data : [];
  return {
    ok: true,
    data: rows
      .map((c: any) => ({
        id: pick(c.id),
        name: pick(c.name, 'Cliente'),
        docNumber: pick(c.doc_number),
        phone: pick(c.phone)
      }))
      .filter((c) => c.id && c.name)
  };
}
