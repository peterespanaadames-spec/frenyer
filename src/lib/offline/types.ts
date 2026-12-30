/**
 * Tipos de la base local offline (IndexedDB vía Dexie).
 *
 * La base local está aislada por organización y usuario. Los nombres de tabla
 * coinciden con las tablas de Supabase para que el futuro motor de
 * sincronización pueda mapear los cambios sin traducciones ambiguas.
 */

export type SyncStatus = 'synced' | 'pending' | 'error';

export type OutboxOperation = 'INSERT' | 'UPDATE' | 'DELETE';

export type OutboxStatus = 'pending' | 'processing' | 'failed';

export interface OfflineTenant {
  organizationId: string;
  userId: string;
}

export interface LocalBaseRecord {
  id: string;
  organization_id: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  sync_status: SyncStatus;
}

export interface LocalProductRow extends LocalBaseRecord {
  sku?: string | null;
  barcode?: string | null;
  name?: string | null;
  category?: string | null;
  brand?: string | null;
  status?: string | null;
  [key: string]: unknown;
}

export interface LocalCustomerRow extends LocalBaseRecord {
  code?: string | null;
  name?: string | null;
  doc_type?: string | null;
  doc_number?: string | null;
  phone?: string | null;
  email?: string | null;
  status?: string | null;
  [key: string]: unknown;
}

export interface LocalSupplierRow extends LocalBaseRecord {
  code?: string | null;
  name?: string | null;
  doc_type?: string | null;
  doc_number?: string | null;
  phone?: string | null;
  email?: string | null;
  status?: string | null;
  [key: string]: unknown;
}

export interface LocalBankAccountRow extends LocalBaseRecord {
  bank_name?: string | null;
  account_number?: string | null;
  account_type?: string | null;
  currency?: string | null;
  status?: string | null;
  [key: string]: unknown;
}

export interface LocalPaymentMethodRow extends LocalBaseRecord {
  name?: string | null;
  currency?: string | null;
  type?: string | null;
  bank_account_id?: string | null;
  [key: string]: unknown;
}

export interface LocalBranchRow extends LocalBaseRecord {
  name?: string | null;
  code?: string | null;
  status?: string | null;
  is_active?: boolean | null;
  [key: string]: unknown;
}

/**
 * Fase 1: solo catálogos de lectura/escritura simple. Las tablas
 * transaccionales (ventas, pagos, gastos, bancos) no se pueden encolar como
 * CRUD genérico porque requieren comandos canónicos del servidor.
 */
export const OFFLINE_CATALOG_TABLES = [
  'products',
  'customers',
  'suppliers',
  'bank_accounts',
  'payment_methods',
  'branches'
] as const;

export type OfflineCatalogTable = (typeof OFFLINE_CATALOG_TABLES)[number];

export function isOfflineCatalogTable(value: string): value is OfflineCatalogTable {
  return (OFFLINE_CATALOG_TABLES as readonly string[]).includes(value);
}

export interface OfflineTableMap {
  products: LocalProductRow;
  customers: LocalCustomerRow;
  suppliers: LocalSupplierRow;
  bank_accounts: LocalBankAccountRow;
  payment_methods: LocalPaymentMethodRow;
  branches: LocalBranchRow;
}

export type OfflineTableName = keyof OfflineTableMap;

export type OfflineRow<T extends OfflineTableName> = OfflineTableMap[T];

export type OfflineInput = Record<string, unknown>;

export interface SyncOutboxEntry {
  /** Secuencia autoincremental local para garantizar orden FIFO. */
  seq?: number;
  id: string;
  idempotency_key: string;
  table_name: OfflineTableName | '__command__';
  record_id: string;
  operation: OutboxOperation | 'COMMAND';
  command_type?: 'sale.create';
  local_reference?: string | null;
  payload: Record<string, unknown>;
  created_at: string;
  retry_count: number;
  last_error: string | null;
  status: OutboxStatus;
  next_retry_at: string | null;
}

export interface SyncMetaEntry {
  key: string;
  value: string;
  updated_at: string;
}

export interface LocalStockReservationRow {
  id: string;
  command_id: string;
  sku: string;
  quantity_base: number;
  quantity: number;
  created_at: string;
  status: 'pending' | 'applied' | 'released';
}

export interface OutboxStatusCounts {
  pending: number;
  processing: number;
  failed: number;
  total: number;
}
