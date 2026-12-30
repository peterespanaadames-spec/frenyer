/**
 * Capa de datos de Móvil 2.
 *
 * Todos los datos vienen de los mismos servicios y endpoints que usa el
 * sistema actual: no hay tablas nuevas, ni columnas nuevas, ni consultas
 * directas a la base de datos desde el navegador.
 */

import { authenticatedFetch } from '../../lib/supabase/api';
import { invalidateClientCache } from '../../lib/supabase/clientCache';
import { createCatalogOffline, deleteCatalogOffline, readCachedCatalog, updateCatalogOffline, upsertCatalogRows } from '../../lib/offline/catalog';
import {
  createProductInSupabase,
  fetchBranchesFromSupabase,
  fetchCustomersFromSupabase,
  fetchProductsFromSupabase,
  recordExpensePaymentInSupabase,
  type DbProduct
} from '../../lib/supabase/db';
import { saleSubtotalFor } from '../../lib/sales/totals';
import type { OperationReceiptRow } from '../../lib/operationReceiptPrint';
import {
  BASE_PER_UNIT,
  inferMeasureType,
  normalizeMeasureType,
  toBaseUnits,
  type MeasureType
} from '../../lib/inventory/measure';

export type Period = 'day' | 'month' | 'year';

export const roundMoney = (value: unknown): number =>
  Math.round((Number(value) || 0) * 100) / 100;

/* --------------------------------- Tipos --------------------------------- */

export interface M2Product {
  sku: string;
  name: string;
  category: string;
  priceUsd: number;
  /** Precio anterior expuesto por la base; null si no hay referencia real. */
  pricePreviousUsd: number | null;
  costUsd: number;
  stock: number;
  minStock: number;
  unit: string;
  imageUrl: string;
  isFeatured: boolean;
  measureType: MeasureType;
  /** Stock en unidad mínima (g, ml, mm o unidades). */
  stockBase: number;
  /** Unidades mínimas por unidad mayor (1000 en kg/L/m, 1 en unidad). */
  basePerUnit: number;
  /** true si se vende por peso, volumen o longitud. */
  allowDecimal: boolean;
  barcode: string;
  /** Identificador de la fila en la base (necesario para subir la foto). */
  id?: string;
  brand?: string;
  priceWholesaleUsd?: number;
  priceCustomUsd?: number;
  status?: string;
  branchId?: string;
  ivaPercent?: number | null;
  expiryDate?: string;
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
  notes?: string;
  frequency?: string;
  lastPaymentDate?: string;
}

export interface M2ReceivablePayment {
  id: string;
  amountUsd: number;
  amountVes: number;
  method: string;
  reference: string;
  date: string;
}

export interface M2Receivable {
  id: string;
  customerName: string;
  customerPhone: string;
  docNumber: string;
  concept: string;
  totalUsd: number;
  balanceUsd: number;
  status: string;
  dueDate: string;
  createdAt: string;
  ultimoRecordatorioAt: string;
  payments: M2ReceivablePayment[];
}

export interface M2Account {
  id: string;
  name: string;
  number?: string;
  currency: 'USD' | 'VES';
  type: string;
  status?: string;
  balance?: number;
}

export interface M2BankAccountInput {
  bank_name: string;
  account_number: string;
  account_type: string;
  currency: 'USD' | 'VES';
  balance?: number;
  status?: string;
}

export interface M2Customer {
  id: string;
  name: string;
  docType?: string;
  docNumber: string;
  phone: string;
  email?: string;
  creditLimit?: number;
  address?: string;
  status?: string;
}

export interface CustomerInput {
  name: string;
  docType?: string;
  docNumber?: string;
  phone?: string;
  email?: string;
  creditLimit?: number;
  address?: string;
  status?: 'Activo' | 'Inactivo';
}

function mapCustomerRow(row: any): M2Customer {
  return {
    id: pick(row?.id),
    name: pick(row?.name, 'Cliente'),
    docType: pick(row?.doc_type, 'Natural (V / E)'),
    docNumber: pick(row?.doc_number),
    phone: pick(row?.phone),
    email: pick(row?.email),
    creditLimit: num(row?.credit_limit),
    address: pick(row?.address),
    status: pick(row?.status, 'Activo')
  };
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

async function loadCatalogWithOfflineFallback<T>(
  tableName: 'products' | 'customers' | 'suppliers' | 'bank_accounts' | 'payment_methods' | 'branches',
  fetchRemote: () => Promise<T[]>,
  mapRow: (row: any) => T
): Promise<Result<T[]>> {
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  if (offline) {
    const cached = await readCachedCatalog<any>(tableName).catch(() => []);
    if (cached.length > 0) return { ok: true, data: cached.map(mapRow) };
    return { ok: false, error: 'Sin conexión y sin datos guardados en este dispositivo.' };
  }

  try {
    const rows = await fetchRemote();
    const list = Array.isArray(rows) ? rows : [];
    void upsertCatalogRows(tableName, list).catch(() => {
      // La caché local es best-effort; la respuesta remota sigue siendo válida.
    });
    return { ok: true, data: list.map(mapRow) };
  } catch (err: any) {
    const cached = await readCachedCatalog<any>(tableName).catch(() => []);
    if (cached.length > 0) return { ok: true, data: cached.map(mapRow) };
    return { ok: false, error: err?.message || 'No se pudo consultar el servidor.' };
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

/** La unidad escrita manda sobre el tipo guardado (tolera datos viejos de la 0048). */
function resolveProductMeasure(unit: unknown, stored: unknown): MeasureType {
  const fromUnit = inferMeasureType(typeof unit === 'string' ? unit : '');
  if (fromUnit !== 'UNIDAD') return fromUnit;
  return normalizeMeasureType(typeof stored === 'string' ? stored : '');
}

export function mapProduct(row: DbProduct): M2Product {
  const measureType = resolveProductMeasure(row.unit, (row as any).measure_type);
  const basePerUnit = Number((row as any).base_per_unit) > 0
    ? Number((row as any).base_per_unit)
    : BASE_PER_UNIT[measureType];
  const stock = num(row.stock);
  let stockBase =
    (row as any).stock_base === null || (row as any).stock_base === undefined
      ? toBaseUnits(stock, measureType)
      : Math.max(0, Math.round(num((row as any).stock_base)));
  // Fila creada antes de que existiera el trigger: hay stock visible pero la
  // base quedó en cero. Solo se recompone si la escala es la esperada.
  if (stockBase === 0 && stock > 0 && basePerUnit === BASE_PER_UNIT[measureType]) {
    stockBase = toBaseUnits(stock, measureType);
  }
  const previous = num(
    (row as any).price_previous_usd ?? (row as any).price_before_usd ?? (row as any).compare_price_usd
  );

  return {
    sku: pick(row.sku),
    name: pick(row.name, 'Producto'),
    category: pick(row.category, 'General'),
    priceUsd: num(row.price_usd),
    pricePreviousUsd: previous > 0 ? previous : null,
    costUsd: num(row.cost_usd),
    stock,
    minStock: num(row.min_stock),
    unit: pick(row.unit, 'Unidad'),
    imageUrl: pick((row as any).image_url),
    isFeatured: Boolean((row as any).is_featured),
    measureType,
    stockBase,
    basePerUnit,
    allowDecimal: measureType !== 'UNIDAD',
    barcode: pick(row.barcode),
    id: pick(row.id),
    brand: pick(row.brand),
    priceWholesaleUsd: num(row.price_wholesale_usd),
    priceCustomUsd: num(row.price_custom_usd),
    status: pick(row.status, 'Activo'),
    branchId: pick(row.branch_id),
    ivaPercent:
      (row as any).iva_percent === null || (row as any).iva_percent === undefined
        ? null
        : num((row as any).iva_percent),
    expiryDate: pick((row as any).expiry_date)
  };
}

/** Stock disponible en unidad mayor (kg, L, m o unidades). */
export function productAvailable(product: M2Product): number {
  if (!product.allowDecimal) return Math.max(0, Math.round(product.stockBase));
  const perUnit = product.basePerUnit > 0 ? product.basePerUnit : BASE_PER_UNIT[product.measureType];
  return Math.max(0, Math.round((product.stockBase / perUnit) * 1000) / 1000);
}

export async function loadProducts(): Promise<Result<M2Product[]>> {
  return loadCatalogWithOfflineFallback(
    'products',
    async () => (await fetchProductsFromSupabase()) as any[],
    (row) => mapProduct(row as DbProduct)
  ).then((result) => {
    if (!result.ok || !result.data) return result;
    const list = result.data.filter((p) => p.sku && p.name && String(p.status || 'Activo').trim().toLowerCase() !== 'inactivo');
    return { ok: true, data: list };
  });
}

/**
 * Rotación real por SKU: unidades vendidas en las últimas 300 ventas
 * completadas del inquilino activo (la calcula el servidor en
 * GET /api/sales/rotation). Si no hay datos o falla la red, el catálogo
 * sigue funcionando sin orden de rotación.
 */
export async function loadProductRotation(): Promise<Record<string, number>> {
  try {
    const res = await authenticatedFetch('/api/sales/rotation');
    if (!res.ok) return {};
    const json = await res.json().catch(() => null);
    const raw = json?.data;
    if (!raw || typeof raw !== 'object') return {};
    const rotation: Record<string, number> = {};
    for (const [sku, value] of Object.entries(raw as Record<string, unknown>)) {
      const units = Number(value);
      if (sku && Number.isFinite(units) && units > 0) rotation[sku] = units;
    }
    return rotation;
  } catch {
    return {};
  }
}

export interface NewProductInput {
  name: string;
  category: string;
  priceUsd: number;
  stock: number;
  unit: string;
  costUsd?: number;
  sku?: string;
  isFeatured?: boolean;
}

/** Alta rápida desde el catálogo: guarda el producto en la tabla real y lo devuelve. */
export async function createQuickProduct(input: NewProductInput): Promise<Result<M2Product>> {
  const name = String(input.name || '').trim();
  if (!name) return { ok: false, error: 'Escribe el nombre del producto.' };
  if (!(input.priceUsd > 0)) return { ok: false, error: 'El precio debe ser mayor que cero.' };

  const sku =
    String(input.sku || '').trim() ||
    `M2-${Date.now().toString(36).toUpperCase()}${Math.floor(Math.random() * 90 + 10)}`;

  const payload: DbProduct = {
    sku,
    name,
    category: String(input.category || '').trim() || 'General',
    cost_usd: roundMoney(input.costUsd || 0),
    price_usd: roundMoney(input.priceUsd),
    stock: Number.isFinite(input.stock) ? Math.max(0, input.stock) : 0,
    min_stock: 0,
    unit: String(input.unit || '').trim() || 'Unidad',
    ...(input.isFeatured ? { is_featured: true } : {}),
    status: 'Activo'
  } as DbProduct;

  const result = await createProductInSupabase(payload);
  if (!result.success) {
    return { ok: false, error: result.error || 'No se pudo guardar el producto.' };
  }
  const saved = result.data ? mapProduct(result.data) : mapProduct(payload);
  return { ok: true, data: saved };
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
  /** Cantidad en unidad mínima (g, ml, mm) cuando el producto es fraccionado. */
  quantityBase?: number;
}

export interface QuickSalePayment {
  method: string;
  amountUsd: number;
  /** Moneda en la que pagó el cliente: en bolívares no se trata como dólares. */
  currency?: 'USD' | 'VES';
  bankAccountId?: string | null;
  /**
   * false = el pago solo queda en la tabla `payments` (Débito, Crédito,
   * Link de Pago, Otros). El efectivo y las cuentas bancarias sí mueven tesorería.
   */
  affectsTreasury?: boolean;
}

export interface QuickSaleInput {
  lines: SaleLineInput[];
  rate: number;
  paymentType: 'CONTADO' | 'CREDITO';
  customerId?: string | null;
  /** Uno o varios pagos simultáneos (efectivo, dólares, cuentas). */
  payments?: QuickSalePayment[] | null;
  /** Descuento ya resuelto por la caja: se envía el porcentaje y el monto que cuadra. */
  discountPercent?: number;
  discountUsd?: number;
  /** Documento a emitir: factura o nota de entrega. */
  docType?: 'FACTURA' | 'NOTA';
  /** Número ya elegido en caja; si falta se toma el siguiente de la serie. */
  docNumber?: string;
}

export interface QuickSaleServerPayment {
  method?: string;
  amount_usd: number;
  amount_ves: number;
  exchange_rate: number;
  bank_account_id?: string | null;
}

export interface QuickSaleResult {
  success: boolean;
  docNumber?: string;
  saleId?: string;
  controlNumber?: string | null;
  error?: string;
  warning?: string;
  warnings?: string[];
  /** Tasa realmente aplicada por el servidor. */
  rate?: number;
  totalUsd?: number;
  totalVes?: number;
  /** Pagos canónicos en el mismo orden en que se enviaron. */
  payments?: QuickSaleServerPayment[];
}

/** Convierte un descuento en monto a porcentaje con 3 decimales (tope 100 %). */
export function discountPercentFor(subtotal: number, discountUsd: number): number {
  const base = roundMoney(subtotal);
  if (!(base > 0) || !(discountUsd > 0)) return 0;
  const percent = (discountUsd / base) * 100;
  return Math.round(Math.min(100, Math.max(0, percent)) * 1000) / 1000;
}

/**
 * Registra una venta con el mismo contrato que el POS actual:
 * subtotal = suma de líneas, descuento = porcentaje aplicado, impuestos = 0 y
 * total = subtotal − descuento. El servidor valida stock y descuenta inventario.
 */
export async function createQuickSale(input: QuickSaleInput): Promise<QuickSaleResult> {
  const rate = input.rate > 0 ? input.rate : 1;

  // El servidor revalida cada línea multiplicando cantidad × precio unitario a
  // 2 decimales. El subtotal se calcula con esa misma base (sin redondear cada
  // línea) para que ambos números coincidan al céntimo.
  const items = input.lines.map((line) => {
    const unitPrice = roundMoney(line.unitPriceUsd);
    const lineTotal = roundMoney(line.quantity * unitPrice);
    const quantityBase = Number(line.quantityBase);
    return {
      sku: line.sku,
      name: line.name,
      quantity: line.quantity,
      ...(Number.isFinite(quantityBase) && quantityBase > 0
        ? { quantity_base: Math.round(quantityBase) }
        : {}),
      unit_price_usd: unitPrice,
      total_usd: lineTotal,
      total_ves: roundMoney(lineTotal * rate)
    };
  });

  const subtotal = saleSubtotalFor(input.lines);
  if (!(subtotal > 0) || input.lines.length === 0) {
    return { success: false, error: 'Agrega al menos un producto antes de cobrar.' };
  }

  let percent = Math.min(100, Math.max(0, Number(input.discountPercent) || 0));
  if (!(percent > 0) && Number(input.discountUsd) > 0) {
    percent = discountPercentFor(subtotal, Number(input.discountUsd));
  }
  percent = Math.round(percent * 1000) / 1000;
  const discountUsd = roundMoney(subtotal * (percent / 100));
  const totalUsd = roundMoney(subtotal - discountUsd);
  if (!(totalUsd > 0)) {
    return { success: false, error: 'El total de la venta debe ser mayor que cero.' };
  }

  const docType = input.docType === 'NOTA' ? 'NOTA' : 'FACTURA';
  const docNumber =
    String(input.docNumber || '').trim() || (await nextDocumentNumber(docType));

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
    doc_type: docType,
    doc_number: docNumber,
    status: 'COMPLETADA',
    payment_type: input.paymentType,
    customer_id: input.customerId || null,
    exchange_rate: rate,
    subtotal_usd: subtotal,
    discount_percent: percent,
    discount_usd: discountUsd,
    surcharge_usd: 0,
    tax_usd: 0,
    igtf_usd: 0,
    total_usd: totalUsd,
    total_ves: roundMoney(totalUsd * rate),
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

    // La venta cambió stock y métricas de cliente: invalida catálogos cacheados.
    invalidateClientCache(['products', 'customers']);

    // Tasa y pagos canónicos devueltos por el servidor: tesorería y comprobantes
    // deben usar exactamente esos importes, no recalculados en el cliente.
    const appliedRate = Number(json?.rate ?? json?.exchange_rate) > 0
      ? Number(json?.rate ?? json?.exchange_rate)
      : rate;
    const serverPayments: QuickSaleServerPayment[] = Array.isArray(json?.payments)
      ? json.payments.map((p: any) => ({
          method: p?.method,
          amount_usd: roundMoney(p?.amount_usd),
          amount_ves: roundMoney(p?.amount_ves),
          exchange_rate: Number(p?.exchange_rate) || appliedRate,
          bank_account_id: p?.bank_account_id ?? null
        }))
      : [];

    // Tesorería: un movimiento por cada forma de pago que entra a caja o banco.
    // Si el cliente paga en bolívares, la cuenta recibe bolívares, no dólares.
    const warnings: string[] = Array.isArray(json?.warnings) ? json.warnings.map(String) : [];
    for (let index = 0; index < paymentInputs.length; index++) {
      const payment = paymentInputs[index];
      if (payment.affectsTreasury === false) continue;
      const serverPayment = serverPayments[index];
      const paymentCurrency: 'USD' | 'VES' = payment.currency === 'VES' ? 'VES' : 'USD';
      const paidUsd = serverPayment ? serverPayment.amount_usd : roundMoney(payment.amountUsd);
      const treasuryAmount = paymentCurrency === 'VES'
        ? (serverPayment ? serverPayment.amount_ves : roundMoney(paidUsd * appliedRate))
        : paidUsd;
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
            rate: appliedRate,
            commission: 0,
            currency: paymentCurrency,
            amount: treasuryAmount
          })
        });
        const movementJson = await movement.json().catch(() => null);
        if (!movement.ok || !movementJson?.success) {
          warnings.push(
            movementJson?.error || 'La venta quedó registrada, pero un ingreso no llegó a tesorería.'
          );
        }
      } catch {
        warnings.push('La venta quedó registrada, pero un ingreso no llegó a tesorería.');
      }
    }

    return {
      success: true,
      docNumber,
      saleId: json?.saleId || json?.data?.id,
      controlNumber: json?.controlNumber || null,
      warnings,
      warning: warnings.length > 0 ? warnings.join(' ') : undefined,
      rate: appliedRate,
      totalUsd: Number(json?.total_usd) > 0 ? roundMoney(json.total_usd) : totalUsd,
      totalVes: Number(json?.total_ves) > 0 ? roundMoney(json.total_ves) : roundMoney(totalUsd * appliedRate),
      payments: serverPayments
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'No se pudo registrar la venta.' };
  }
}

/* ---------------------- Clientes, pedidos y anticipos --------------------- */

/** Alta rápida de cliente desde el cobro (queda en la tabla real de clientes). */
/** Alta de cliente en la tabla real de clientes (compartida con Ventas). */
export async function createCustomer(input: CustomerInput): Promise<Result<M2Customer>> {
  const name = String(input.name || '').trim();
  if (!name) return { ok: false, error: 'Escribe el nombre del cliente.' };

  const payload = {
    name,
    doc_type: input.docType || 'Natural (V / E)',
    doc_number: String(input.docNumber || '').trim() || 'S/N',
    phone: String(input.phone || '').trim(),
    email: String(input.email || '').trim(),
    credit_limit: roundMoney(input.creditLimit),
    address: String(input.address || '').trim(),
    status: input.status || 'Activo',
    orders_count: 0,
    total_spent_usd: 0
  };

  const saveOffline = async () => {
    const row = await createCatalogOffline<any>('customers', payload);
    return { ok: true as const, data: mapCustomerRow(row) };
  };

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    try {
      return await saveOffline();
    } catch (err: any) {
      return { ok: false, error: err?.message || 'No se pudo guardar el cliente offline.' };
    }
  }

  try {
    const res = await authenticatedFetch('/api/customers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.success || !json.data) {
      return { ok: false, error: json?.error || 'No se pudo guardar el cliente.' };
    }
    invalidateClientCache('customers');
    void upsertCatalogRows('customers', [json.data]).catch(() => {});
    const row = json.data;
    return {
      ok: true,
      data: {
        ...mapCustomerRow(row),
        id: pick(row.id),
        name: pick(row.name, name),
        docNumber: pick(row.doc_number),
        phone: pick(row.phone, input.phone || '')
      }
    };
  } catch (err: any) {
    try {
      return await saveOffline();
    } catch {
      return { ok: false, error: err?.message || 'No se pudo guardar el cliente.' };
    }
  }
}

/** Alta rǭpida de cliente desde el cobro (queda en la tabla real de clientes). */
export async function createQuickCustomer(input: {
  name: string;
  docNumber?: string;
  phone?: string;
}): Promise<Result<M2Customer>> {
  return createCustomer(input);
}

export interface ParkedOrderInput {
  lines: SaleLineInput[];
  customerName?: string;
  customerDoc?: string;
  customerPhone?: string;
  customerAddress?: string;
}

/**
 * Guarda el pedido en `parked_invoices` sin descontar stock ni tocar caja.
 * Devuelve el número de control con el que queda identificado.
 */
export async function saveParkedOrder(input: ParkedOrderInput): Promise<Result<string>> {
  if (input.lines.length === 0) {
    return { ok: false, error: 'No hay productos en el carrito.' };
  }

  const controlNumber = `PED-${Date.now().toString(36).toUpperCase()}`;
  const totalUsd = roundMoney(
    input.lines.reduce((sum, line) => sum + line.quantity * line.unitPriceUsd, 0)
  );
  const items = input.lines.map((line) => ({
    id: line.sku,
    sku: line.sku,
    name: line.name,
    priceUSD: roundMoney(line.unitPriceUsd),
    priceMinor: roundMoney(line.unitPriceUsd),
    quantity: line.quantity,
    ...(line.quantityBase ? { quantityBase: Math.round(line.quantityBase) } : {}),
    stock: 0,
    unit: ''
  }));

  try {
    const res = await authenticatedFetch('/api/parked-invoices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        control_number: controlNumber,
        client_name: String(input.customerName || '').trim() || 'Cliente sin registrar',
        client_rif: input.customerDoc ? String(input.customerDoc).trim() : null,
        client_phone: input.customerPhone ? String(input.customerPhone).trim() : null,
        client_address: input.customerAddress ? String(input.customerAddress).trim() : null,
        items,
        total_usd: totalUsd
      })
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || json?.success === false) {
      return {
        ok: false,
        error:
          json?.error ||
          'No se pudo guardar el pedido. Revisa que la migración de pedidos en espera esté aplicada.'
      };
    }
    return { ok: true, data: controlNumber };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'No se pudo guardar el pedido.' };
  }
}

export interface M2ParkedOrder {
  controlNumber: string;
  customerName: string;
  customerDoc: string;
  customerPhone: string;
  items: SaleLineInput[];
  totalUsd: number;
  createdAt: string;
}

/** Pedidos guardados en espera, listos para retomarse desde el POS. */
export async function loadParkedOrders(): Promise<Result<M2ParkedOrder[]>> {
  const result = await readJson('/api/parked-invoices');
  if (!result.ok) return { ok: false, error: result.error };
  const rows = Array.isArray(result.data) ? result.data : [];
  return {
    ok: true,
    data: rows
      .map((row: any) => ({
        controlNumber: pick(row.control_number),
        customerName: pick(row.client_name, 'Cliente sin registrar'),
        customerDoc: pick(row.client_rif),
        customerPhone: pick(row.client_phone),
        items: (Array.isArray(row.items) ? row.items : []).map((item: any) => ({
          sku: pick(item.sku ?? item.id),
          name: pick(item.name, 'Producto'),
          quantity: num(item.quantity),
          unitPriceUsd: num(item.priceUSD ?? item.priceMinor ?? item.unitPriceUsd),
          quantityBase:
            item.quantityBase === undefined || item.quantityBase === null
              ? undefined
              : Math.round(num(item.quantityBase))
        })),
        totalUsd: num(row.total_usd),
        createdAt: pick(row.created_at)
      }))
      .filter((order) => order.controlNumber && order.items.length > 0)
  };
}

/** Quita un pedido guardado (por ejemplo, después de retomarlo). */
export async function deleteParkedOrder(controlNumber: string): Promise<Result<null>> {
  try {
    const res = await authenticatedFetch(
      `/api/parked-invoices/${encodeURIComponent(controlNumber)}`,
      { method: 'DELETE' }
    );
    const json = await res.json().catch(() => null);
    if (!res.ok || json?.success === false) {
      return { ok: false, error: json?.error || 'No se pudo quitar el pedido guardado.' };
    }
    return { ok: true, data: null };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'No se pudo quitar el pedido guardado.' };
  }
}

export interface M2Advance {
  id: string;
  customerId: string;
  customerName: string;
  docNumber: string;
  balanceUsd: number;
}

/** Anticipos con saldo disponibles para cobrar como «Saldo Cliente». */
export async function loadCustomerAdvances(): Promise<Result<M2Advance[]>> {
  const result = await readJson('/api/customer-advances');
  if (!result.ok) return { ok: false, error: result.error };
  const rows = Array.isArray(result.data) ? result.data : [];
  return {
    ok: true,
    data: rows
      .filter((row: any) => row?.id && row.status !== 'ANULADO' && num(row.balance_usd) > 0.005)
      .map((row: any) => ({
        id: pick(row.id),
        customerId: pick(row.customer_id),
        customerName: pick(row.customer_name ?? row.customers?.name, 'Cliente'),
        docNumber: pick(row.customers?.doc_number),
        balanceUsd: num(row.balance_usd)
      }))
  };
}

/** Anticipo completo, con sus condiciones y saldos. */
export interface M2AdvanceRecord {
  id: string;
  advanceNumber: string;
  customerId: string;
  customerName: string;
  customerDoc: string;
  receivedAt: string;
  createdAt: string;
  currency: 'USD' | 'VES';
  amountOriginal: number;
  exchangeRate: number;
  amountUsd: number;
  appliedUsd: number;
  refundedUsd: number;
  balanceUsd: number;
  status: string;
  bankAccountId: string;
  paymentMethod: string;
  reference: string;
  notes: string;
}

export interface M2AdvancesSummary {
  totalUsd: number;
  availableUsd: number;
  appliedUsd: number;
  refundedUsd: number;
}

export interface M2AdvancesReport {
  records: M2AdvanceRecord[];
  summary: M2AdvancesSummary;
  byCustomer: Array<{ customerId: string; customerName: string; availableUsd: number }>;
}

function mapAdvanceRecord(row: any): M2AdvanceRecord {
  return {
    id: pick(row?.id),
    advanceNumber: pick(row?.advance_number),
    customerId: pick(row?.customer_id),
    customerName: pick(row?.customer_name ?? row?.customers?.name, 'Cliente'),
    customerDoc: pick(row?.customers?.doc_number),
    receivedAt: pick(row?.received_at),
    createdAt: pick(row?.created_at),
    currency: row?.currency === 'VES' ? 'VES' : 'USD',
    amountOriginal: num(row?.amount_original),
    exchangeRate: num(row?.exchange_rate),
    amountUsd: num(row?.amount_usd),
    appliedUsd: num(row?.applied_usd),
    refundedUsd: num(row?.refunded_usd),
    balanceUsd: num(row?.balance_usd),
    status: pick(row?.status, 'DISPONIBLE'),
    bankAccountId: pick(row?.bank_account_id),
    paymentMethod: pick(row?.payment_method),
    reference: pick(row?.reference),
    notes: pick(row?.notes)
  };
}

/**
 * Anticipos completos (disponibles, aplicados, devueltos y anulados) con el
 * resumen del servidor. Alimenta la gestión y el reporte de Móvil 2.
 */
export async function loadAdvancesReport(): Promise<Result<M2AdvancesReport>> {
  try {
    const res = await authenticatedFetch('/api/customer-advances');
    const json = await res.json().catch(() => null);
    if (res.status === 409 || json?.code === 'MIGRATION_PENDING') {
      return {
        ok: false,
        error: json?.error || 'Falta aplicar la migración de anticipos de clientes.'
      };
    }
    if (!res.ok || !json?.success) {
      return { ok: false, error: json?.error || 'No se pudieron cargar los anticipos.' };
    }
    const records: M2AdvanceRecord[] = (Array.isArray(json.data) ? json.data : [])
      .map(mapAdvanceRecord)
      .filter((row: M2AdvanceRecord) => row.id);

    const summary: M2AdvancesSummary = json.summary
      ? {
          totalUsd: num(json.summary.total_usd),
          availableUsd: num(json.summary.available_usd),
          appliedUsd: num(json.summary.applied_usd),
          refundedUsd: num(json.summary.refunded_usd)
        }
      : records.reduce(
          (acc, row) => {
            acc.totalUsd = roundMoney(acc.totalUsd + row.amountUsd);
            acc.appliedUsd = roundMoney(acc.appliedUsd + row.appliedUsd);
            acc.refundedUsd = roundMoney(acc.refundedUsd + row.refundedUsd);
            if (row.status !== 'ANULADO') {
              acc.availableUsd = roundMoney(acc.availableUsd + row.balanceUsd);
            }
            return acc;
          },
          { totalUsd: 0, availableUsd: 0, appliedUsd: 0, refundedUsd: 0 }
        );

    const byCustomer = Array.isArray(json.by_customer)
      ? json.by_customer.map((row: any) => ({
          customerId: pick(row?.customer_id),
          customerName: pick(row?.customer_name, 'Cliente'),
          availableUsd: num(row?.available_usd)
        }))
      : [];

    return { ok: true, data: { records, summary, byCustomer } };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'No se pudieron cargar los anticipos.' };
  }
}

export interface M2AdvanceMovement {
  id: string;
  type: string;
  amountUsd: number;
  amountOriginal: number | null;
  exchangeRate: number;
  reference: string;
  notes: string;
  createdAt: string;
  bankAccountId: string;
  receivableDoc: string;
}

/** Historial de un anticipo: recibido, aplicado, devuelto o anulado. */
export async function loadAdvanceMovements(
  advanceId: string
): Promise<Result<M2AdvanceMovement[]>> {
  const result = await readJson(
    `/api/customer-advances/${encodeURIComponent(advanceId)}/movements`
  );
  if (!result.ok) return { ok: false, error: result.error };
  const rows = Array.isArray(result.data) ? result.data : [];
  return {
    ok: true,
    data: rows.map((m: any) => ({
      id: pick(m.id),
      type: pick(m.type, 'ANTICIPO').toUpperCase(),
      amountUsd: num(m.amount_usd),
      amountOriginal: m.amount_original == null ? null : num(m.amount_original),
      exchangeRate: num(m.exchange_rate),
      reference: pick(m.reference),
      notes: pick(m.notes),
      createdAt: pick(m.created_at),
      bankAccountId: pick(m.bank_account_id),
      receivableDoc: pick(m.accounts_receivable?.doc_number)
    }))
  };
}

export interface AdvanceActionReceipt {
  receipt: any;
  receiptWarning: string | null;
}

export interface NewCustomerAdvanceInput {
  customerId: string;
  bankAccountId: string;
  amountOriginal: number;
  currency: 'USD' | 'VES';
  exchangeRate: number;
  receivedAt: string;
  paymentMethod?: string;
  reference?: string;
  notes?: string;
}

/** Registra un anticipo de cliente: entra el dinero a la cuenta bancaria. */
export async function createCustomerAdvance(
  input: NewCustomerAdvanceInput
): Promise<Result<{ receipt: any; receiptWarning: string | null }>> {
  try {
    const res = await authenticatedFetch('/api/customer-advances', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customer_id: input.customerId,
        bank_account_id: input.bankAccountId,
        amount_original: roundMoney(input.amountOriginal),
        currency: input.currency,
        exchange_rate: input.exchangeRate,
        received_at: input.receivedAt,
        payment_method: input.paymentMethod || null,
        reference: input.reference || null,
        notes: input.notes || null
      })
    });
    const json = await res.json().catch(() => null);
    if (res.status === 409 || json?.code === 'MIGRATION_PENDING') {
      return {
        ok: false,
        error: json?.error || 'Falta aplicar la migración de anticipos de clientes.'
      };
    }
    if (!res.ok || !json?.success) {
      return { ok: false, error: json?.error || 'No se pudo registrar el anticipo.' };
    }
    return {
      ok: true,
      data: {
        receipt: json.receipt || null,
        receiptWarning: json.receiptWarning || null
      }
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'No se pudo registrar el anticipo.' };
  }
}

/** Busca la cuenta por cobrar creada por una venta a crédito. */
export async function findReceivableBySale(saleId: string): Promise<string | null> {
  if (!saleId) return null;
  try {
    const res = await authenticatedFetch('/api/accounts-receivable');
    const json = await res.json().catch(() => null);
    const rows = Array.isArray(json?.data) ? json.data : [];
    const row = rows.find(
      (item: any) => String(item.sale_id || item.saleId || '') === String(saleId)
    );
    return row?.id ? String(row.id) : null;
  } catch {
    return null;
  }
}

/** Aplica un anticipo a una cuenta por cobrar (fiado). */
export async function applyCustomerAdvance(
  advanceId: string,
  receivableId: string,
  amountUsd: number,
  reference = 'VENTA-MOVIL2',
  notes = 'Cobro con saldo a favor del cliente'
): Promise<Result<AdvanceActionReceipt>> {
  try {
    const res = await authenticatedFetch(
      `/api/customer-advances/${encodeURIComponent(advanceId)}/apply`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          receivable_id: receivableId,
          amount_usd: roundMoney(amountUsd),
          reference,
          notes
        })
      }
    );
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.success) {
      return { ok: false, error: json?.error || 'No se pudo aplicar el anticipo.' };
    }
    return {
      ok: true,
      data: { receipt: json.receipt || null, receiptWarning: json.receiptWarning || null }
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'No se pudo aplicar el anticipo.' };
  }
}

export interface AdvanceRefundInput {
  bankAccountId: string;
  amountUsd: number;
  /** Tasa de la operación; si falta, el servidor usa la certificada. */
  exchangeRate?: number;
  reference?: string;
  notes?: string;
}

/** Devuelve saldo del anticipo al cliente desde una cuenta bancaria. */
export async function refundCustomerAdvance(
  advanceId: string,
  input: AdvanceRefundInput
): Promise<Result<AdvanceActionReceipt>> {
  try {
    const res = await authenticatedFetch(
      `/api/customer-advances/${encodeURIComponent(advanceId)}/refund`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bank_account_id: input.bankAccountId,
          amount_usd: roundMoney(input.amountUsd),
          exchange_rate: input.exchangeRate && input.exchangeRate > 0 ? input.exchangeRate : null,
          reference: input.reference || null,
          notes: input.notes || null
        })
      }
    );
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.success) {
      return { ok: false, error: json?.error || 'No se pudo devolver el anticipo.' };
    }
    return {
      ok: true,
      data: { receipt: json.receipt || null, receiptWarning: json.receiptWarning || null }
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'No se pudo devolver el anticipo.' };
  }
}

/** Anula un anticipo sin uso y devuelve el dinero a la cuenta bancaria. */
export async function voidCustomerAdvance(
  advanceId: string,
  input: AdvanceRefundInput
): Promise<Result<AdvanceActionReceipt>> {
  try {
    const res = await authenticatedFetch(
      `/api/customer-advances/${encodeURIComponent(advanceId)}/void`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bank_account_id: input.bankAccountId,
          exchange_rate: input.exchangeRate && input.exchangeRate > 0 ? input.exchangeRate : null,
          reference: input.reference || null,
          notes: input.notes || 'Anulación de anticipo sin uso'
        })
      }
    );
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.success) {
      return { ok: false, error: json?.error || 'No se pudo anular el anticipo.' };
    }
    return {
      ok: true,
      data: { receipt: json.receipt || null, receiptWarning: json.receiptWarning || null }
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'No se pudo anular el anticipo.' };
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
      createdAt: pick(e.created_at),
      notes: pick(e.notes),
      frequency: pick(e.frequency),
      lastPaymentDate: pick(e.last_payment_date)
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

/* ------------------------------ Pago de gastos ----------------------------- */
export interface M2ExpensePayment {
  id: string;
  amount: number;
  currency: 'USD' | 'VES';
  exchangeRate: number;
  paidAt: string;
  method: string;
  bankAccountId: string;
  reference: string;
  notes: string;
}

/** Historial de pagos registrados para un gasto. */
export async function loadExpensePayments(expenseId: string): Promise<Result<M2ExpensePayment[]>> {
  const result = await readJson(`/api/expenses/${encodeURIComponent(expenseId)}/payments`);
  if (!result.ok) return { ok: false, error: result.error };
  const rows = Array.isArray(result.data) ? result.data : [];
  return {
    ok: true,
    data: rows.map((p: any) => ({
      id: pick(p.id),
      amount: num(p.amount),
      currency: p.currency === 'VES' ? 'VES' : 'USD',
      exchangeRate: num(p.exchange_rate),
      paidAt: pick(p.paid_at ?? p.created_at),
      method: pick(p.payment_method, 'Pago'),
      bankAccountId: pick(p.bank_account_id),
      reference: pick(p.reference),
      notes: pick(p.notes)
    }))
  };
}

export interface ExpensePaymentInput {
  amount: number;
  currency: 'USD' | 'VES';
  exchangeRate: number;
  paidAt?: string;
  paymentMethod?: string;
  bankAccountId?: string;
  reference?: string;
  notes?: string;
  nextDueDate?: string;
}

/** Paga un gasto desde una cuenta de la empresa (o en efectivo). */
export async function payExpense(
  expenseId: string,
  payment: ExpensePaymentInput
): Promise<Result<{ receipt: any; receiptWarning: string | null }>> {
  const result = await recordExpensePaymentInSupabase(expenseId, payment);
  if (!result.success) {
    return { ok: false, error: result.error || 'No se pudo registrar el pago del gasto.' };
  }
  return {
    ok: true,
    data: {
      receipt: result.receipt || null,
      receiptWarning: result.receiptWarning || null
    }
  };
}

/**
 * Lleva el saldo del gasto a cuentas por pagar: crea la obligación y marca el
 * gasto como atendido con la referencia, para no pagarlo dos veces.
 */
export async function sendExpenseToPayable(
  expense: M2Expense,
  amountUsd: number,
  exchangeRate: number
): Promise<Result<string>> {
  try {
    const amount = Math.round((Number(amountUsd) || 0) * 100) / 100;
    if (!(amount > 0)) return { ok: false, error: 'El gasto no tiene saldo pendiente.' };
    const docNumber = `EXP-${expense.id.replace(/-/g, '').slice(0, 8).toUpperCase()}`;

    const res = await authenticatedFetch('/api/accounts-payable', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        supplier_name: 'Gasto operativo',
        doc_number: docNumber,
        concept: `Gasto: ${expense.name}`,
        description: `${expense.category} · ${expense.description || expense.name}`,
        origin: 'Gasto',
        total_usd: amount,
        balance_usd: amount,
        exchange_rate: exchangeRate,
        due_date: expense.dueDate || null,
        status: 'PENDIENTE'
      })
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || json?.success === false) {
      return { ok: false, error: json?.error || 'No se pudo crear la cuenta por pagar.' };
    }
    const payableId = String(json?.data?.id || '');

    const note = `En cuentas por pagar: ${docNumber}`;
    const patch = await authenticatedFetch(`/api/expenses/${encodeURIComponent(expense.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        status: 'PAGADO',
        last_payment_date: new Date().toISOString().slice(0, 10),
        notes: expense.notes ? `${expense.notes} · ${note}` : note
      })
    });
    if (!patch.ok) {
      return {
        ok: true,
        data: payableId,
        error: 'La cuenta por pagar se creó, pero el gasto no se pudo marcar como atendido.'
      };
    }
    return { ok: true, data: payableId };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'No se pudo llevar el gasto a cuentas por pagar.' };
  }
}

/* -------------------------- Cuentas por pagar ------------------------------ */

export interface M2PayablePayment {
  id: string;
  amountUsd: number;
  amountVes: number;
  exchangeRate: number;
  method: string;
  reference: string;
  date: string;
  bankAccountId: string;
}

export interface M2Payable {
  id: string;
  supplierId: string;
  supplierName: string;
  supplierDoc: string;
  supplierPhone: string;
  supplierEmail: string;
  docNumber: string;
  concept: string;
  origin: string;
  totalUsd: number;
  paidUsd: number;
  balanceUsd: number;
  status: string;
  dueDate: string;
  issueDate: string;
  createdAt: string;
  description: string;
  payments: M2PayablePayment[];
}

/** Compromisos por pagar del inquilino activo. */
export async function loadPayables(): Promise<Result<M2Payable[]>> {
  const result = await readJson('/api/accounts-payable');
  if (!result.ok) return { ok: false, error: result.error };
  const rows = Array.isArray(result.data) ? result.data : [];
  return {
    ok: true,
    data: rows.map((p: any) => {
      const total = num(p.total_usd ?? p.totalUsd);
      const payments: M2PayablePayment[] = (Array.isArray(p.payable_payments) ? p.payable_payments : []).map(
        (payment: any) => ({
          id: pick(payment.id),
          amountUsd: num(payment.amount_usd),
          amountVes: num(payment.amount_ves),
          exchangeRate: num(payment.exchange_rate),
          method: pick(payment.payment_method, 'Abono'),
          reference: pick(payment.reference),
          date: pick(payment.payment_date),
          bankAccountId: pick(payment.bank_account_id)
        })
      );
      const paidFromHistory = roundMoney(payments.reduce((sum, payment) => sum + payment.amountUsd, 0));
      const balance = num(p.balance_usd ?? p.balanceUsd ?? Math.max(0, total - paidFromHistory));
      const supplier = p.suppliers || {};
      return {
        id: pick(p.id),
        supplierId: pick(p.supplier_id ?? supplier.id),
        supplierName: pick(p.supplier_name ?? supplier.name ?? p.supplierName, 'Proveedor'),
        supplierDoc: pick(p.supplier_doc ?? supplier.doc_number),
        supplierPhone: pick(p.supplier_phone ?? supplier.phone),
        supplierEmail: pick(p.supplier_email ?? supplier.email),
        docNumber: pick(p.doc_number ?? p.docNumber, 'FACT'),
        concept: pick(p.concept, 'Compromiso'),
        origin: pick(p.origin, 'Compra Interna'),
        totalUsd: total,
        paidUsd: Math.max(0, roundMoney(total - balance)),
        balanceUsd: balance,
        status: pick(p.status, 'PENDIENTE'),
        dueDate: pick(p.due_date ?? p.dueDate),
        issueDate: pick(p.issue_date ?? (p.created_at ? String(p.created_at).slice(0, 10) : '')),
        createdAt: pick(p.created_at ?? p.createdAt),
        description: pick(p.description),
        payments
      };
    })
  };
}

export interface PayablePaymentInput {
  amountUsd: number;
  amountVes: number;
  exchangeRate: number;
  bankAccountId?: string;
  paymentMethod: string;
  reference: string;
}

/** Abona a una cuenta por pagar; el servidor descuenta la cuenta bancaria. */
export async function payPayable(
  payableId: string,
  input: PayablePaymentInput
): Promise<Result<{ receipt: any; receiptWarning: string | null }>> {
  try {
    const res = await authenticatedFetch(
      `/api/accounts-payable/${encodeURIComponent(payableId)}/payments`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amount_usd: roundMoney(input.amountUsd),
          amount_ves: roundMoney(input.amountVes),
          exchange_rate: input.exchangeRate,
          bank_account_id: input.bankAccountId || null,
          payment_method: input.paymentMethod,
          reference: input.reference
        })
      }
    );
    const json = await res.json().catch(() => null);
    if (!res.ok || json?.success === false) {
      return { ok: false, error: json?.error || 'No se pudo registrar el pago.' };
    }
    return {
      ok: true,
      data: { receipt: json?.receipt || null, receiptWarning: json?.receiptWarning || null }
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'No se pudo registrar el pago.' };
  }
}

export interface NewPayableInput {
  supplierId?: string;
  supplierName: string;
  supplierDoc?: string;
  supplierPhone?: string;
  supplierEmail?: string;
  docNumber: string;
  concept: string;
  totalUsd: number;
  issueDate: string;
  dueDate: string;
  initialUsd?: number;
  bankAccountId?: string;
  initialPaymentMethod?: string;
  initialReference?: string;
}

/** Registra una factura de proveedor como cuenta por pagar. */
export async function createPayable(
  input: NewPayableInput,
  exchangeRate: number
): Promise<Result<string>> {
  try {
    const res = await authenticatedFetch('/api/accounts-payable', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        supplier_id: input.supplierId || null,
        supplier_name: input.supplierName,
        supplier_doc: input.supplierDoc || '',
        supplier_phone: input.supplierPhone || '',
        supplier_email: input.supplierEmail || '',
        create_new_supplier: !input.supplierId,
        doc_number: input.docNumber,
        concept: input.concept,
        origin: 'Compra Interna',
        total_usd: roundMoney(input.totalUsd),
        initial_usd: roundMoney(input.initialUsd || 0),
        exchange_rate: exchangeRate,
        issue_date: input.issueDate || new Date().toISOString().slice(0, 10),
        due_date: input.dueDate || null,
        bank_account_id: input.bankAccountId || null,
        initial_payment_method: input.initialPaymentMethod || 'Abono inicial',
        initial_reference: input.initialReference || 'ABONO-INICIAL',
        description: 'Registrado desde Móvil 2'
      })
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || json?.success === false) {
      return { ok: false, error: json?.error || 'No se pudo registrar la factura.' };
    }
    return { ok: true, data: String(json?.data?.id || '') };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'No se pudo registrar la factura.' };
  }
}

/* -------------------------------- Proveedores ------------------------------ */

export interface M2Supplier {
  id: string;
  code?: string;
  name: string;
  docType?: string;
  docNumber: string;
  phone: string;
  email: string;
  contactPerson: string;
  address?: string;
  category?: string;
  balanceUsd?: number;
  status?: string;
}

export interface SupplierInput {
  name: string;
  docType?: string;
  docNumber: string;
  contactPerson?: string;
  phone?: string;
  email?: string;
  address?: string;
  category?: string;
  status?: 'Activo' | 'Inactivo';
}

function mapSupplierRow(row: any): M2Supplier {
  return {
    id: pick(row?.id),
    code: pick(row?.code),
    name: pick(row?.name, 'Proveedor'),
    docType: pick(row?.doc_type, 'RIF (J / G / V)'),
    docNumber: pick(row?.doc_number),
    phone: pick(row?.phone),
    email: pick(row?.email),
    contactPerson: pick(row?.contact_person),
    address: pick(row?.address),
    category: pick(row?.category, 'General'),
    balanceUsd: num(row?.balance_usd),
    status: pick(row?.status, 'Activo')
  };
}

export async function loadSuppliers(): Promise<Result<M2Supplier[]>> {
  return loadCatalogWithOfflineFallback(
    'suppliers',
    async () => {
      const result = await readJson('/api/suppliers');
      if (!result.ok) throw new Error(result.error || 'No se pudo cargar proveedores.');
      return Array.isArray(result.data) ? result.data : [];
    },
    (row) => mapSupplierRow(row)
  ).then((result) => {
    if (!result.ok || !result.data) return result;
    return { ok: true, data: result.data.filter((s) => s.id && s.name) };
  });
}

export async function createSupplier(input: SupplierInput): Promise<Result<M2Supplier>> {
  const name = String(input.name || '').trim();
  const docNumber = String(input.docNumber || '').trim();
  if (!name) return { ok: false, error: 'Escribe la razón social o nombre del proveedor.' };
  if (!docNumber) return { ok: false, error: 'Escribe el RIF o documento del proveedor.' };

  const payload = {
    name,
    doc_type: input.docType || 'RIF (J / G / V)',
    doc_number: docNumber.toUpperCase(),
    address: String(input.address || '').trim(),
    status: input.status || 'Activo'
  };

  const saveOffline = async () => {
    const row = await createCatalogOffline<any>('suppliers', payload);
    return { ok: true as const, data: mapSupplierRow(row) };
  };

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    try { return await saveOffline(); } catch (err: any) { return { ok: false, error: err?.message || 'No se pudo guardar el proveedor offline.' }; }
  }

  try {
    const res = await authenticatedFetch('/api/suppliers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...payload,
        contact_person: String(input.contactPerson || '').trim(),
        phone: String(input.phone || '').trim(),
        email: String(input.email || '').trim().toLowerCase(),
        category: String(input.category || '').trim() || 'General',
        balance_usd: 0
      })
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.success || !json.data) {
      return { ok: false, error: json?.error || 'No se pudo guardar el proveedor.' };
    }
    void upsertCatalogRows('suppliers', [json.data]).catch(() => {});
    return { ok: true, data: mapSupplierRow(json.data) };
  } catch (err: any) {
    try { return await saveOffline(); } catch { return { ok: false, error: err?.message || 'No se pudo guardar el proveedor.' }; }
  }
}

/* ------------------------------ Comprobantes ------------------------------- */

export interface M2Receipt {
  id: string;
  number: string;
  type: string;
  issuedAt: string;
  partyName: string;
  partyDoc: string;
  docNumber: string;
  concept: string;
  amountUsd: number;
  amountVes: number;
  status: string;
  paymentMethod: string;
  reference: string;
}

/** Comprobantes de operación emitidos (cobros, pagos, anticipos y gastos). */
export async function loadReceipts(limit = 100): Promise<Result<M2Receipt[]>> {
  const result = await readJson(`/api/receipts?limit=${limit}`);
  if (!result.ok) return { ok: false, error: result.error };
  const rows = Array.isArray(result.data) ? result.data : [];
  return {
    ok: true,
    data: rows.map((r: any) => ({
      id: pick(r.id),
      number: pick(r.receipt_number),
      type: pick(r.receipt_type),
      issuedAt: pick(r.issued_at),
      partyName: pick(r.party_name),
      partyDoc: pick(r.party_doc),
      docNumber: pick(r.doc_number),
      concept: pick(r.concept),
      amountUsd: num(r.amount_usd),
      amountVes: num(r.amount_ves),
      status: pick(r.status, 'EMITIDO'),
      paymentMethod: pick(r.payment_method),
      reference: pick(r.reference)
    }))
  };
}

function mapOperationReceipt(r: any): OperationReceiptRow {
  return {
    id: pick(r.id),
    receipt_number: pick(r.receipt_number),
    receipt_type: pick(r.receipt_type),
    issued_at: pick(r.issued_at),
    issued_by: r.issued_by == null ? null : pick(r.issued_by),
    party_type: r.party_type == null ? null : pick(r.party_type),
    party_name: r.party_name == null ? null : pick(r.party_name),
    party_doc: r.party_doc == null ? null : pick(r.party_doc),
    doc_number: r.doc_number == null ? null : pick(r.doc_number),
    concept: r.concept == null ? null : pick(r.concept),
    amount_usd: num(r.amount_usd),
    amount_ves: num(r.amount_ves),
    exchange_rate: num(r.exchange_rate),
    currency: r.currency == null ? null : pick(r.currency),
    payment_method: r.payment_method == null ? null : pick(r.payment_method),
    reference: r.reference == null ? null : pick(r.reference),
    balance_before_usd:
      r.balance_before_usd == null ? null : num(r.balance_before_usd),
    balance_after_usd:
      r.balance_after_usd == null ? null : num(r.balance_after_usd),
    status: r.status == null ? null : pick(r.status),
    snapshot: r.snapshot && typeof r.snapshot === 'object' ? r.snapshot : {}
  };
}

/** Detalle completo de un comprobante para verlo, imprimirlo o generar su PDF. */
export async function loadReceiptDetail(id: string): Promise<Result<OperationReceiptRow | null>> {
  const result = await readJson(`/api/receipts/${encodeURIComponent(id)}`);
  if (!result.ok) return { ok: false, error: result.error };
  const r = result.data;
  if (!r || !r.id) {
    return { ok: false, error: 'Comprobante no encontrado.' };
  }
  return { ok: true, data: mapOperationReceipt(r) };
}

export interface OperationReceiptQuery {
  type?: string;
  operationId?: string;
  partyId?: string;
  limit?: number;
}

/** Busca comprobantes de operación por tipo, operación o tercero. */
export async function loadOperationReceipts(
  query: OperationReceiptQuery = {}
): Promise<Result<OperationReceiptRow[]>> {
  const params = new URLSearchParams();
  if (query.type) params.set('type', query.type);
  if (query.operationId) params.set('operation_id', query.operationId);
  if (query.partyId) params.set('party_id', query.partyId);
  params.set('limit', String(Math.min(200, Math.max(1, query.limit ?? 20))));
  const result = await readJson(`/api/receipts?${params.toString()}`);
  if (!result.ok) return { ok: false, error: result.error };
  const rows = Array.isArray(result.data) ? result.data : [];
  return { ok: true, data: rows.filter((r: any) => r && r.id).map(mapOperationReceipt) };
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
      const payments: M2ReceivablePayment[] = (
        Array.isArray(r.receivable_payments) ? r.receivable_payments : []
      ).map((p: any) => ({
        id: pick(p.id),
        amountUsd: num(p.amount_usd),
        amountVes: num(p.amount_ves),
        method: pick(p.payment_method, 'Abono'),
        reference: pick(p.reference),
        date: pick(p.payment_date ?? p.created_at ?? p.date)
      }));
      return {
        id: pick(r.id),
        customerName: pick(r.customer_name ?? r.customers?.name ?? r.customerName, 'Cliente'),
        customerPhone: pick(r.customer_phone || r.customers?.phone || r.customerPhone, ''),
        docNumber: pick(r.doc_number ?? r.docNumber),
        concept: pick(r.concept, 'Venta a crédito'),
        totalUsd: total,
        balanceUsd: balance,
        status: pick(r.status, 'PENDIENTE'),
        dueDate: pick(r.due_date ?? r.dueDate),
        createdAt: pick(r.created_at ?? r.createdAt),
        ultimoRecordatorioAt: pick(
          r.ultimo_recordatorio_at ?? r.ultimoRecordatorioAt,
          ''
        ),
        payments
      };
    })
  };
}

export interface ReceivablePaymentReceipt {
  receipt: any;
  receiptWarning: string | null;
}

export async function payReceivable(
  receivableId: string,
  amountUsd: number,
  bankAccountId: string | null,
  method: string,
  rate: number
): Promise<Result<ReceivablePaymentReceipt>> {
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

    // El servidor ya descuenta/abona la cuenta bancaria y registra su
    // movimiento: no se duplica aquí. Solo se devuelve el recibo emitido.
    return {
      ok: true,
      data: {
        receipt: json.receipt || null,
        receiptWarning: json.receiptWarning || null
      }
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'No se pudo registrar el abono.' };
  }
}

/* ------------------------------- Catálogos -------------------------------- */

function mapBankAccount(a: any): M2Account {
  return {
    id: pick(a?.id),
    name: pick(a?.bank_name, 'Caja'),
    number: pick(a?.account_number),
    currency: a?.currency === 'VES' ? 'VES' : 'USD',
    type: pick(a?.account_type, 'Efectivo'),
    status: pick(a?.status, 'Activo'),
    balance: num(a?.balance)
  };
}

export async function loadBankAccounts(includeInactive = false): Promise<Result<M2Account[]>> {
  return loadCatalogWithOfflineFallback(
    'bank_accounts',
    async () => {
      const result = await readJson('/api/bank-accounts');
      if (!result.ok) throw new Error(result.error || 'No se pudo cargar las cuentas.');
      return Array.isArray(result.data) ? result.data : [];
    },
    (row) => mapBankAccount(row)
  ).then((result) => {
    if (!result.ok || !result.data) return result;
    return {
      ok: true,
      data: result.data.filter((a) => {
        if (includeInactive) return true;
        const status = String(a.status || '').trim().toLowerCase();
        return (
          !status ||
          (status !== 'inactivo' &&
            status !== 'inactiva' &&
            status !== 'deshabilitada' &&
            status !== 'papelera')
        );
      })
    };
  });
}

/** Crea una cuenta bancaria desde Móvil 2. */
export async function createBankAccount(input: M2BankAccountInput): Promise<Result<M2Account>> {
  try {
    const res = await authenticatedFetch('/api/bank-accounts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...input,
        balance: roundMoney(input.balance ?? 0),
        status: input.status || 'Activo'
      })
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.success) {
      return { ok: false, error: json?.error || 'No se pudo crear la cuenta bancaria.' };
    }
    return { ok: true, data: mapBankAccount(json.data || input) };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'No se pudo crear la cuenta bancaria.' };
  }
}

/** Actualiza los datos de una cuenta bancaria existente. */
export async function updateBankAccount(
  id: string,
  updates: Partial<M2BankAccountInput>
): Promise<Result<M2Account>> {
  try {
    const res = await authenticatedFetch(`/api/bank-accounts/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(updates)
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.success) {
      return { ok: false, error: json?.error || 'No se pudo actualizar la cuenta bancaria.' };
    }
    return { ok: true, data: mapBankAccount({ id, ...updates, ...(json.data || {}) }) };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'No se pudo actualizar la cuenta bancaria.' };
  }
}

/** Desactiva una cuenta bancaria (o la elimina definitivamente si permanent = true). */
export async function deleteBankAccount(
  id: string,
  permanent = false
): Promise<Result<{ permanent: boolean }>> {
  try {
    const res = await authenticatedFetch(
      `/api/bank-accounts/${encodeURIComponent(id)}${permanent ? '?permanent=true' : ''}`,
      { method: 'DELETE' }
    );
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.success) {
      return { ok: false, error: json?.error || 'No se pudo desactivar la cuenta bancaria.' };
    }
    return { ok: true, data: { permanent: Boolean(json.permanent) } };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'No se pudo desactivar la cuenta bancaria.' };
  }
}

/* ------------------------- Perfil · Negocio ------------------------------- */

export interface M2BusinessProfileInput {
  businessName: string;
  rif: string;
  email: string;
  address: string;
  phone: string;
  whatsapp: string;
}

/** Datos fiscales del negocio activo desde el servidor. */
export async function loadBusinessProfileFromServer(): Promise<Result<M2BusinessProfileInput>> {
  const result = await readJson('/api/business-profile');
  if (!result.ok) return { ok: false, error: result.error };
  const row = result.data || {};
  return {
    ok: true,
    data: {
      businessName: pick(row.businessName ?? row.name),
      rif: pick(row.rif),
      email: pick(row.email),
      address: pick(row.address),
      phone: pick(row.phone),
      whatsapp: pick(row.whatsapp)
    }
  };
}

/**
 * Guarda los 6 datos fiscales editables. El servidor valida RIF, correo,
 * dirección y teléfonos antes de escribir en organizations.
 */
export async function saveBusinessProfileToServer(
  input: M2BusinessProfileInput
): Promise<Result<{ warnings: string[] }>> {
  try {
    const res = await authenticatedFetch('/api/business-profile', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input)
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.success) {
      return { ok: false, error: json?.error || 'No se pudo guardar el perfil del negocio.' };
    }
    return {
      ok: true,
      data: { warnings: Array.isArray(json.warnings) ? json.warnings.map(String) : [] }
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'No se pudo guardar el perfil del negocio.' };
  }
}

/* --------------------------- Perfil · Sedes ------------------------------- */

export interface M2Branch {
  id: string;
  code: string;
  name: string;
  address: string;
  phone: string;
  status: 'Habilitada' | 'Deshabilitada';
  isActive: boolean;
}

export interface M2BranchInput {
  code: string;
  name: string;
  address: string;
  phone: string;
  status: 'Habilitada' | 'Deshabilitada';
}

function mapBranch(row: any): M2Branch {
  const status = row?.status === 'Deshabilitada' ? 'Deshabilitada' : 'Habilitada';
  return {
    id: pick(row?.id),
    code: pick(row?.code),
    name: pick(row?.name, 'Sede'),
    address: pick(row?.address),
    phone: pick(row?.phone),
    status,
    isActive: row?.is_active === undefined ? status === 'Habilitada' : Boolean(row.is_active)
  };
}

export async function loadBranches(): Promise<Result<M2Branch[]>> {
  return loadCatalogWithOfflineFallback(
    'branches',
    async () => (await fetchBranchesFromSupabase()) as any[],
    (row) => mapBranch(row)
  ).then((result) => {
    if (!result.ok || !result.data) return result;
    return { ok: true, data: result.data.filter((row) => row.id) };
  });
}

async function saveBranchRequest(
  url: string,
  method: 'POST' | 'PATCH',
  input: M2BranchInput
): Promise<Result<M2Branch>> {
  try {
    const res = await authenticatedFetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...input, is_active: input.status === 'Habilitada' })
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.success) {
      return { ok: false, error: json?.error || 'No se pudo guardar la sede.' };
    }
    invalidateClientCache('branches');
    return { ok: true, data: mapBranch(json.data || input) };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'No se pudo guardar la sede.' };
  }
}

export async function createBranch(input: M2BranchInput): Promise<Result<M2Branch>> {
  return saveBranchRequest('/api/branches', 'POST', input);
}

export async function updateBranch(id: string, input: M2BranchInput): Promise<Result<M2Branch>> {
  return saveBranchRequest(`/api/branches/${encodeURIComponent(id)}`, 'PATCH', input);
}

export async function deleteBranch(id: string): Promise<Result<null>> {
  try {
    const res = await authenticatedFetch(`/api/branches/${encodeURIComponent(id)}`, {
      method: 'DELETE'
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.success) {
      return { ok: false, error: json?.error || 'No se pudo eliminar la sede.' };
    }
    invalidateClientCache('branches');
    return { ok: true, data: null };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'No se pudo eliminar la sede.' };
  }
}

/* -------------------------- Perfil · Usuarios ----------------------------- */

/** Roles internos del negocio: máximo uno de cada uno (3 en total). */
export type M2UserRole = 'Gerente' | 'Administrador' | 'Cajero';

export interface M2User {
  id: string;
  name: string;
  email: string;
  role: M2UserRole;
  title: string;
  active: boolean;
  permissions: string[];
}

export interface M2UserInput {
  name: string;
  email: string;
  password?: string;
  role: M2UserRole;
  title: string;
  active: boolean;
  permissions: string[];
}

export const M2_ROLE_LIMIT = 3;

export const M2_USER_ROLES: Array<{ role: M2UserRole; description: string }> = [
  { role: 'Gerente', description: 'Acceso total: datos fiscales, sedes, cuentas, usuarios y respaldos.' },
  { role: 'Administrador', description: 'Operación diaria, inventario, reportes, caja y consulta de cuentas.' },
  { role: 'Cajero', description: 'Ventas/POS, cobros, consulta de productos y turno de caja.' }
];

export const M2_PERMISSION_OPTIONS: Array<{ key: string; label: string; description: string }> = [
  { key: 'ventas', label: 'Ventas / POS', description: 'Punto de venta, pedidos y cotizaciones' },
  { key: 'inventario', label: 'Inventario', description: 'Catálogo, compras y movimientos' },
  { key: 'finanzas', label: 'Finanzas / Bancos', description: 'Caja, cuentas, CxC, CxP y gastos' },
  { key: 'reportes', label: 'Informes de gestión', description: 'Ganancia/pérdida y reportes' },
  { key: 'usuarios', label: 'Usuarios y permisos', description: 'Altas de usuarios y parámetros' }
];

/** Permisos base sugeridos para cada rol (se ajustan con checkboxes). */
export function defaultPermissionsForM2Role(role: M2UserRole): string[] {
  if (role === 'Gerente') return ['ventas', 'inventario', 'finanzas', 'reportes', 'usuarios'];
  if (role === 'Administrador') return ['ventas', 'inventario', 'finanzas', 'reportes'];
  return ['ventas'];
}

export function normalizeM2Role(role?: string | null): M2UserRole {
  const value = (role || '').trim().toLowerCase();
  if (['gerente', 'manager', 'propietario', 'owner'].includes(value)) return 'Gerente';
  if (['administrador', 'admin', 'superadmin', 'root'].includes(value)) return 'Administrador';
  return 'Cajero';
}

function mapUser(row: any): M2User {
  return {
    id: pick(row?.id),
    name: pick(row?.name ?? row?.full_name, 'Usuario'),
    email: pick(row?.email),
    role: normalizeM2Role(row?.role),
    title: pick(row?.title),
    active: row?.active !== false,
    permissions: Array.isArray(row?.permissions) ? row.permissions.map(String) : []
  };
}

/** Usuarios internos del negocio (el cliente de la tienda no cuenta). */
export async function loadUsers(): Promise<Result<M2User[]>> {
  const result = await readJson('/api/users');
  if (!result.ok) return { ok: false, error: result.error };
  const rows = Array.isArray(result.data) ? result.data : [];
  return {
    ok: true,
    data: rows
      .filter((row: any) => String(row?.role || '').trim().toLowerCase() !== 'cliente')
      .map(mapUser)
      .filter((row) => row.id)
  };
}

export async function createUser(input: M2UserInput): Promise<Result<M2User>> {
  try {
    const res = await authenticatedFetch('/api/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input)
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.success) {
      return { ok: false, error: json?.error || 'No se pudo registrar el usuario.' };
    }
    return { ok: true, data: mapUser(json.data || input) };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'No se pudo registrar el usuario.' };
  }
}

export async function updateUser(id: string, input: M2UserInput): Promise<Result<M2User>> {
  try {
    const res = await authenticatedFetch(`/api/users/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input)
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.success) {
      return { ok: false, error: json?.error || 'No se pudo actualizar el usuario.' };
    }
    return { ok: true, data: mapUser(json.data || { id, ...input }) };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'No se pudo actualizar el usuario.' };
  }
}

/* --------------------------- Perfil · Respaldo ---------------------------- */

export interface M2BackupResult {
  fileName: string;
  tableCount: number;
  rowCount: number;
  exportedAt: string;
}

/**
 * Descarga el respaldo JSON del negocio con el sobre pedido por Móvil 2:
 * exported_at, tenant_id, version y tables (más el resumen del servidor).
 */
export async function exportTenantBackup(): Promise<Result<M2BackupResult>> {
  try {
    const res = await authenticatedFetch('/api/backup?format=json');
    const json = await res.json().catch(() => null);
    if (!res.ok || !json) {
      return { ok: false, error: json?.error || 'No se pudo generar el respaldo.' };
    }
    const tables = json.data && typeof json.data === 'object' ? json.data : {};
    const exportedAt = String(json.generado || new Date().toISOString());
    const envelope = {
      exported_at: exportedAt,
      tenant_id: json.organizacion || null,
      version: 'movil2-1.0',
      tables,
      resumen: Array.isArray(json.resumen) ? json.resumen : []
    };
    const rowCount = Object.values(tables).reduce<number>(
      (sum, rows) => sum + (Array.isArray(rows) ? rows.length : 0),
      0
    );
    const fileName = `frenyer-respaldo-${exportedAt.slice(0, 16).replace(/[:T]/g, '-')}.json`;
    const blob = new Blob([JSON.stringify(envelope, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    try {
      const link = document.createElement('a');
      link.href = url;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      link.remove();
    } finally {
      // Se libera después de que el navegador inicie la descarga.
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    }
    return {
      ok: true,
      data: { fileName, tableCount: Object.keys(tables).length, rowCount, exportedAt }
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'No se pudo generar el respaldo.' };
  }
}

/** Cambia la contraseña del usuario autenticado validando la contraseña actual. */
export async function changePassword(
  currentPassword: string,
  newPassword: string
): Promise<Result<{ message: string }>> {
  try {
    const res = await authenticatedFetch('/api/auth/change-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ currentPassword, newPassword })
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.success) {
      return { ok: false, error: json?.error || 'No se pudo cambiar la contraseña.' };
    }
    return { ok: true, data: { message: json.data?.message || 'Contraseña actualizada correctamente.' } };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Error de conexión al cambiar la contraseña.' };
  }
}

export interface M2BankMovement {
  id: string;
  bankAccountId: string;
  type: string;
  amount: number;
  concept: string;
  reference: string;
  createdAt: string;
  userName: string;
  rate: number;
}

function mapBankMovement(m: any): M2BankMovement {
  return {
    id: pick(m?.id),
    bankAccountId: pick(m?.bank_account_id),
    type: pick(m?.type, 'SALIDA').toUpperCase(),
    amount: num(m?.amount),
    concept: pick(m?.concept, 'Movimiento'),
    reference: pick(m?.reference),
    createdAt: pick(m?.created_at),
    userName: pick(m?.user_name),
    rate: num(m?.rate)
  };
}

/** Movimientos (entradas y salidas) de una cuenta bancaria o de todas. */
export async function loadBankMovements(accountId?: string): Promise<Result<M2BankMovement[]>> {
  const query = accountId ? `?bank_account_id=${encodeURIComponent(accountId)}` : '';
  const result = await readJson(`/api/bank-movements${query}`);
  if (!result.ok) return { ok: false, error: result.error };
  const rows = Array.isArray(result.data) ? result.data : [];
  return {
    ok: true,
    data: rows
      .filter((m: any) => !accountId || m.bank_account_id === accountId)
      .map(mapBankMovement)
  };
}

/* ------------------- Operaciones bancarias (depósitos, retiros) ----------- */

export interface M2BankMovementInput {
  bankAccountId: string;
  type: 'ENTRADA' | 'SALIDA';
  amount: number;
  /** Tasa de referencia del momento de la operación (histórico de auditoría). */
  rate: number;
  concept?: string;
  reference?: string;
  currency?: 'USD' | 'VES';
  userName?: string;
}

export interface M2BankMovementSaved {
  movement: M2BankMovement | null;
  /** Saldo que dejó el movimiento, si el servidor lo informó. */
  newBalance: number | null;
}

/** Registra un depósito (ENTRADA) o un retiro (SALIDA) en una cuenta bancaria. */
export async function createBankMovement(
  input: M2BankMovementInput
): Promise<Result<M2BankMovementSaved>> {
  const amount = roundMoney(input.amount);
  if (!input.bankAccountId) return { ok: false, error: 'Elige la cuenta bancaria.' };
  if (!(amount > 0)) return { ok: false, error: 'El monto debe ser mayor que cero.' };

  const isDeposit = input.type === 'ENTRADA';
  try {
    const res = await authenticatedFetch('/api/bank-movements', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        bank_account_id: input.bankAccountId,
        type: input.type,
        concept: String(input.concept || '').trim() || (isDeposit ? 'Depósito en cuenta' : 'Retiro de cuenta'),
        reference: String(input.reference || '').trim() || (isDeposit ? 'Depósito' : 'Retiro'),
        user_name: input.userName || 'Móvil 2',
        rate: input.rate,
        commission: 0,
        currency: input.currency,
        amount
      })
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.success) {
      return { ok: false, error: json?.error || 'No se pudo registrar el movimiento bancario.' };
    }
    return {
      ok: true,
      data: {
        movement: json.data ? mapBankMovement(json.data) : null,
        newBalance: json.new_balance == null ? null : num(json.new_balance)
      }
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'No se pudo registrar el movimiento bancario.' };
  }
}

/* --------------------- Transferencias entre cuentas ----------------------- */

/** Convierte un monto entre monedas usando la tasa del día. */
export function convertAmount(
  amount: number,
  from: 'USD' | 'VES',
  to: 'USD' | 'VES',
  rate: number
): number {
  if (from === to) return roundMoney(amount);
  const safeRate = rate > 0 ? rate : 1;
  return from === 'VES' ? roundMoney(amount / safeRate) : roundMoney(amount * safeRate);
}

export interface M2BankTransferInput {
  sourceAccountId: string;
  targetAccountId: string;
  sourceAmount: number;
  targetAmount: number;
  rate: number;
  commission?: number;
  commissionType?: 'Fija' | 'Porcentual';
  concept?: string;
  reference?: string;
}

/** Mueve dinero de una cuenta a otra, con conversión cuando cambian de moneda. */
export async function createBankTransfer(input: M2BankTransferInput): Promise<Result<null>> {
  if (!input.sourceAccountId || !input.targetAccountId) {
    return { ok: false, error: 'Elige las cuentas de origen y destino.' };
  }
  if (input.sourceAccountId === input.targetAccountId) {
    return { ok: false, error: 'Las cuentas de origen y destino deben ser diferentes.' };
  }
  const sourceAmount = roundMoney(input.sourceAmount);
  const targetAmount = roundMoney(input.targetAmount);
  if (!(sourceAmount > 0)) return { ok: false, error: 'El monto debe ser mayor que cero.' };
  if (!(targetAmount > 0)) return { ok: false, error: 'El monto a recibir debe ser mayor que cero.' };

  try {
    const res = await authenticatedFetch('/api/bank-transfers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source_account_id: input.sourceAccountId,
        target_account_id: input.targetAccountId,
        source_amount: sourceAmount,
        target_amount: targetAmount,
        rate: input.rate,
        commission: roundMoney(input.commission || 0),
        commission_type: input.commissionType || 'Fija',
        concept: String(input.concept || '').trim() || 'Transferencia entre cuentas bancarias',
        reference: String(input.reference || '').trim() || 'Transferencia'
      })
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.success) {
      return { ok: false, error: json?.error || 'No se pudo completar la transferencia.' };
    }
    return { ok: true, data: null };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'No se pudo completar la transferencia.' };
  }
}

/* --------------------------- Métodos de pago ------------------------------ */

export interface M2PaymentMethod {
  id: string;
  name: string;
  currency: string;
  type: string;
  bankAccountId: string;
}

export interface M2PaymentMethodInput {
  name: string;
  currency: string;
  type: string;
  bankAccountId?: string | null;
}

function mapPaymentMethod(pm: any): M2PaymentMethod {
  return {
    id: pick(pm?.id),
    name: pick(pm?.name, 'Método de pago'),
    currency: pick(pm?.currency, 'VES'),
    type: pick(pm?.type, 'Transferencia'),
    bankAccountId: pick(pm?.bank_account_id)
  };
}

/** Métodos de pago configurados por el negocio. */
export async function loadPaymentMethods(): Promise<Result<M2PaymentMethod[]>> {
  return loadCatalogWithOfflineFallback(
    'payment_methods',
    async () => {
      const result = await readJson('/api/payment-methods');
      if (!result.ok) throw new Error(result.error || 'No se pudo cargar los métodos de pago.');
      return Array.isArray(result.data) ? result.data : [];
    },
    (row) => mapPaymentMethod(row)
  ).then((result) => {
    if (!result.ok || !result.data) return result;
    return { ok: true, data: result.data.filter((pm) => pm.id) };
  });
}

export async function createPaymentMethod(
  input: M2PaymentMethodInput
): Promise<Result<M2PaymentMethod>> {
  const name = String(input.name || '').trim();
  if (!name) return { ok: false, error: 'Escribe el nombre del método de pago.' };
  const payload = { name, currency: input.currency, type: input.type, bank_account_id: input.bankAccountId || null };
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    try { const row = await createCatalogOffline<any>('payment_methods', payload); return { ok: true, data: mapPaymentMethod(row) }; }
    catch (err: any) { return { ok: false, error: err?.message || 'No se pudo guardar el método de pago offline.' }; }
  }
  try {
    const res = await authenticatedFetch('/api/payment-methods', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.success) return { ok: false, error: json?.error || 'No se pudo guardar el método de pago.' };
    if (json.data) void upsertCatalogRows('payment_methods', [json.data]).catch(() => {});
    return { ok: true, data: mapPaymentMethod(json.data || input) };
  } catch (err: any) {
    try { const row = await createCatalogOffline<any>('payment_methods', payload); return { ok: true, data: mapPaymentMethod(row) }; }
    catch { return { ok: false, error: err?.message || 'No se pudo guardar el método de pago.' }; }
  }
}

export async function updatePaymentMethod(id: string, input: M2PaymentMethodInput): Promise<Result<M2PaymentMethod>> {
  const name = String(input.name || '').trim();
  if (!name) return { ok: false, error: 'Escribe el nombre del método de pago.' };
  const payload = { name, currency: input.currency, type: input.type, bank_account_id: input.bankAccountId || null };
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    try { const row = await updateCatalogOffline<any>('payment_methods', id, payload); return { ok: true, data: mapPaymentMethod(row) }; }
    catch (err: any) { return { ok: false, error: err?.message || 'No se pudo actualizar el método de pago offline.' }; }
  }
  try {
    const res = await authenticatedFetch(`/api/payment-methods/${encodeURIComponent(id)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.success) return { ok: false, error: json?.error || 'No se pudo actualizar el método de pago.' };
    const merged = { id, ...input, ...(json.data || {}) };
    void upsertCatalogRows('payment_methods', [merged]).catch(() => {});
    return { ok: true, data: mapPaymentMethod(merged) };
  } catch (err: any) {
    try { const row = await updateCatalogOffline<any>('payment_methods', id, payload); return { ok: true, data: mapPaymentMethod(row) }; }
    catch { return { ok: false, error: err?.message || 'No se pudo actualizar el método de pago.' }; }
  }
}

export async function deletePaymentMethod(id: string): Promise<Result<null>> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    try { await deleteCatalogOffline('payment_methods', id); return { ok: true, data: null }; }
    catch (err: any) { return { ok: false, error: err?.message || 'No se pudo eliminar el método de pago offline.' }; }
  }
  try {
    const res = await authenticatedFetch(`/api/payment-methods/${encodeURIComponent(id)}`, { method: 'DELETE' });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.success) return { ok: false, error: json?.error || 'No se pudo eliminar el método de pago.' };
    return { ok: true, data: null };
  } catch (err: any) {
    try { await deleteCatalogOffline('payment_methods', id); return { ok: true, data: null }; }
    catch { return { ok: false, error: err?.message || 'No se pudo eliminar el método de pago.' }; }
  }
}

export async function loadCustomers(): Promise<Result<M2Customer[]>> {
  return loadCatalogWithOfflineFallback(
    'customers',
    async () => (await fetchCustomersFromSupabase()) as any[],
    (row) => mapCustomerRow(row)
  ).then((result) => {
    if (!result.ok || !result.data) return result;
    return { ok: true, data: result.data.filter((c) => c.id && c.name) };
  });
}
