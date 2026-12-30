import Dexie, { type Table } from 'dexie';
import {
  type LocalBankAccountRow,
  type LocalBranchRow,
  type LocalCustomerRow,
  type LocalPaymentMethodRow,
  type LocalProductRow,
  type LocalStockReservationRow,
  type LocalSupplierRow,
  type OfflineCatalogTable,
  type OfflineTableMap,
  type OfflineTableName,
  type OfflineTenant,
  type SyncMetaEntry,
  type SyncOutboxEntry
} from './types';

/**
 * Nombre de la base local. Incluye organización y usuario para que dos
 * inquilinos (o dos personas en el mismo equipo) nunca compartan datos
 * locales. Se codifican los componentes para evitar colisiones por separadores.
 */
export const OFFLINE_DATABASE_PREFIX = 'frenyer_offline_v1:';
export const OFFLINE_DATABASE_VERSION = 2;

function normalizeTenant(tenant: OfflineTenant): OfflineTenant {
  const organizationId = String(tenant.organizationId ?? '').trim();
  const userId = String(tenant.userId ?? '').trim();
  if (!organizationId) {
    throw new Error('La base local requiere una organización activa.');
  }
  if (!userId) {
    throw new Error('La base local requiere un usuario activo.');
  }
  return { organizationId, userId };
}

export function getOfflineDatabaseName(tenant: OfflineTenant): string {
  const normalized = normalizeTenant(tenant);
  return `${OFFLINE_DATABASE_PREFIX}${encodeURIComponent(normalized.organizationId)}:${encodeURIComponent(normalized.userId)}`;
}

/**
 * Base IndexedDB local de Frenyer.
 *
 * Las tablas de catálogo tienen índices por organización, estado y fecha de
 * actualización para soportar el pull incremental y las consultas reactivas.
 * `sync_outbox` usa una secuencia autoincremental (`seq`) como clave primaria
 * para respetar el orden FIFO estricto; `id` es el UUID único del evento.
 */
export class OfflineDatabase extends Dexie {
  products!: Table<LocalProductRow, string>;
  customers!: Table<LocalCustomerRow, string>;
  suppliers!: Table<LocalSupplierRow, string>;
  bank_accounts!: Table<LocalBankAccountRow, string>;
  payment_methods!: Table<LocalPaymentMethodRow, string>;
  branches!: Table<LocalBranchRow, string>;
  sync_outbox!: Table<SyncOutboxEntry, number>;
  sync_meta!: Table<SyncMetaEntry, string>;
  local_stock_reservations!: Table<LocalStockReservationRow, string>;

  readonly tenant: OfflineTenant;

  constructor(tenant: OfflineTenant, name?: string) {
    const normalized = normalizeTenant(tenant);
    super(name ?? getOfflineDatabaseName(normalized));
    this.tenant = normalized;

    this.version(1).stores({
      products:
        'id, organization_id, sku, barcode, category, brand, status, updated_at, deleted_at, sync_status',
      customers:
        'id, organization_id, code, doc_number, status, updated_at, deleted_at, sync_status',
      suppliers:
        'id, organization_id, code, doc_number, status, updated_at, deleted_at, sync_status',
      bank_accounts:
        'id, organization_id, currency, status, updated_at, deleted_at, sync_status',
      payment_methods:
        'id, organization_id, currency, bank_account_id, updated_at, deleted_at, sync_status',
      branches:
        'id, organization_id, code, status, is_active, updated_at, deleted_at, sync_status',
      sync_outbox: '++seq, &id, table_name, record_id, status, created_at, next_retry_at',
      sync_meta: 'key, updated_at'
    });

    this.version(OFFLINE_DATABASE_VERSION).stores({
      products:
        'id, organization_id, sku, barcode, category, brand, status, updated_at, deleted_at, sync_status',
      customers:
        'id, organization_id, code, doc_number, status, updated_at, deleted_at, sync_status',
      suppliers:
        'id, organization_id, code, doc_number, status, updated_at, deleted_at, sync_status',
      bank_accounts:
        'id, organization_id, currency, status, updated_at, deleted_at, sync_status',
      payment_methods:
        'id, organization_id, currency, bank_account_id, updated_at, deleted_at, sync_status',
      branches:
        'id, organization_id, code, status, is_active, updated_at, deleted_at, sync_status',
      sync_outbox: '++seq, &id, table_name, record_id, status, created_at, next_retry_at',
      sync_meta: 'key, updated_at',
      local_stock_reservations: 'id, command_id, sku, status, created_at'
    });
  }

  getCatalogTable<T extends OfflineTableName>(tableName: T): Table<OfflineTableMap[T], string> {
    return this.table(tableName) as Table<OfflineTableMap[T], string>;
  }
}

const openDatabases = new Map<string, OfflineDatabase>();

export function getOfflineDatabase(tenant: OfflineTenant): OfflineDatabase {
  const normalized = normalizeTenant(tenant);
  const name = getOfflineDatabaseName(normalized);
  const existing = openDatabases.get(name);
  if (existing) return existing;

  const database = new OfflineDatabase(normalized, name);
  openDatabases.set(name, database);
  return database;
}

/**
 * Abre la base local (y crea su esquema si es la primera vez). No descarga
 * datos del servidor: solo deja IndexedDB lista para usarse sin internet.
 */
export async function initOfflineDatabase(tenant: OfflineTenant): Promise<OfflineDatabase> {
  const database = getOfflineDatabase(tenant);
  if (!database.isOpen()) {
    await database.open();
  }
  return database;
}

export async function closeOfflineDatabase(tenant: OfflineTenant): Promise<void> {
  const normalized = normalizeTenant(tenant);
  const name = getOfflineDatabaseName(normalized);
  const database = openDatabases.get(name);
  if (database) {
    database.close();
    openDatabases.delete(name);
  }
}

/**
 * Cierra y elimina por completo la base local del inquilino. Se usa al cerrar
 * sesión o cambiar de organización para no dejar datos en un equipo compartido.
 */
export async function deleteOfflineDatabase(tenant: OfflineTenant): Promise<void> {
  const normalized = normalizeTenant(tenant);
  const name = getOfflineDatabaseName(normalized);
  await closeOfflineDatabase(normalized);
  if (await Dexie.exists(name)) {
    await Dexie.delete(name);
  }
}

async function listIndexedDbNames(): Promise<string[]> {
  if (typeof indexedDB === 'undefined') return [];
  const factory = indexedDB as IDBFactory & {
    databases?: () => Promise<Array<{ name?: string }>>;
  };
  if (typeof factory.databases !== 'function') {
    return Array.from(openDatabases.keys());
  }
  try {
    const databases = await factory.databases();
    return databases
      .map((database) => database.name)
      .filter((name): name is string => typeof name === 'string' && name.startsWith(OFFLINE_DATABASE_PREFIX));
  } catch {
    return Array.from(openDatabases.keys());
  }
}

/**
 * Limpia todas las bases offline conocidas del dispositivo. Sirve como
 * salvaguarda adicional al cerrar sesión cuando no se conoce el inquilino
 * anterior o se quiere garantizar una purga total.
 */
export async function deleteAllOfflineDatabases(): Promise<string[]> {
  const names = await listIndexedDbNames();
  for (const name of names) {
    const open = openDatabases.get(name);
    if (open) {
      open.close();
      openDatabases.delete(name);
    }
    if (await Dexie.exists(name)) {
      await Dexie.delete(name);
    }
  }
  return names;
}

export type OfflineCatalogTableName = OfflineCatalogTable;
