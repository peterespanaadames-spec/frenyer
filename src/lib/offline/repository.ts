import type { Table } from 'dexie';
import type { OfflineDatabase } from './db';
import {
  isOfflineCatalogTable,
  type OfflineCatalogTable,
  type OfflineRow,
  type OfflineTableName,
  type OutboxOperation,
  type OutboxStatusCounts,
  type SyncOutboxEntry
} from './types';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LAST_SYNC_AT_PREFIX = 'last_sync_at:';

export interface WriteOptions {
  /** Permite fijar el UUID en pruebas o importaciones controladas. */
  id?: string;
  /** Permite fijar la marca de tiempo en pruebas deterministas. */
  now?: string;
}

function assertCatalogTable(tableName: string): asserts tableName is OfflineCatalogTable {
  if (!isOfflineCatalogTable(tableName)) {
    throw new Error(`La tabla "${tableName}" no está habilitada para escritura local genérica.`);
  }
}

function assertValidUuid(value: string, label: string): string {
  const clean = value.trim();
  if (!UUID_RE.test(clean)) {
    throw new Error(`${label} debe ser un UUID válido.`);
  }
  return clean;
}

export function generateLocalId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0'));
    return [
      hex.slice(0, 4).join(''),
      hex.slice(4, 6).join(''),
      hex.slice(6, 8).join(''),
      hex.slice(8, 10).join(''),
      hex.slice(10, 16).join('')
    ].join('-');
  }
  throw new Error('El dispositivo no tiene un generador criptográfico disponible para crear UUID.');
}

function resolveOrganizationId(db: OfflineDatabase, input: Record<string, unknown>): string {
  const expected = db.tenant.organizationId;
  const provided = input.organization_id;
  if (provided !== undefined && provided !== null && String(provided).trim() !== '') {
    if (String(provided).trim() !== expected) {
      throw new Error('No se puede guardar un registro de otra organización en la base local.');
    }
  }
  return expected;
}

function toOutboxPayload(record: Record<string, unknown>): Record<string, unknown> {
  const { sync_status: _syncStatus, ...domainFields } = record;
  // Copia JSON para guardar solo datos serializables (sin undefined, funciones
  // ni referencias compartidas) dentro de IndexedDB.
  return JSON.parse(JSON.stringify(domainFields)) as Record<string, unknown>;
}

async function enqueueOutbox(
  db: OfflineDatabase,
  tableName: OfflineCatalogTable,
  operation: OutboxOperation,
  record: Record<string, unknown>,
  now: string
): Promise<SyncOutboxEntry> {
  const id = generateLocalId();
  const entry: SyncOutboxEntry = {
    id,
    idempotency_key: id,
    table_name: tableName,
    record_id: String(record.id),
    operation,
    payload: toOutboxPayload(record),
    created_at: now,
    retry_count: 0,
    last_error: null,
    status: 'pending',
    next_retry_at: null
  };
  await db.sync_outbox.add(entry);
  return entry;
}

/**
 * Crea un registro local y encola su evento INSERT en la misma transacción
 * IndexedDB. El UUID y el `updated_at` se generan en el cliente.
 */
export async function saveLocal<T extends OfflineTableName>(
  db: OfflineDatabase,
  tableName: T,
  input: Record<string, unknown>,
  options: WriteOptions = {}
): Promise<OfflineRow<T>> {
  assertCatalogTable(tableName);
  const table = db.getCatalogTable(tableName) as Table<OfflineRow<T>, string>;
  const now = options.now ?? new Date().toISOString();

  return db.transaction('rw', table, db.sync_outbox, async () => {
    const organizationId = resolveOrganizationId(db, input);
    const requestedId =
      options.id ?? (typeof input.id === 'string' ? input.id : undefined);
    const id = requestedId ? assertValidUuid(requestedId, 'El id local') : generateLocalId();

    const existing = await table.get(id);
    if (existing) {
      throw new Error('Ya existe un registro local con ese id.');
    }

    const record = {
      ...input,
      id,
      organization_id: organizationId,
      created_at: now,
      updated_at: now,
      deleted_at: null,
      sync_status: 'pending'
    } as OfflineRow<T>;

    await table.add(record);
    await enqueueOutbox(
      db,
      tableName,
      'INSERT',
      record as unknown as Record<string, unknown>,
      now
    );
    return record;
  });
}

/**
 * Actualiza un registro existente sin borrarlo y encola UPDATE en la misma
 * transacción. Nunca permite cambiar id, organización ni la fecha de creación.
 */
export async function updateLocal<T extends OfflineTableName>(
  db: OfflineDatabase,
  tableName: T,
  id: string,
  patch: Record<string, unknown>,
  options: WriteOptions = {}
): Promise<OfflineRow<T>> {
  assertCatalogTable(tableName);
  const cleanId = assertValidUuid(id, 'El id local');
  const table = db.getCatalogTable(tableName) as Table<OfflineRow<T>, string>;
  const now = options.now ?? new Date().toISOString();

  return db.transaction('rw', table, db.sync_outbox, async () => {
    const existing = await table.get(cleanId);
    if (!existing) {
      throw new Error('No existe el registro local que se quiere actualizar.');
    }
    const base = existing as unknown as Record<string, unknown>;
    if (base.organization_id !== db.tenant.organizationId) {
      throw new Error('El registro local pertenece a otra organización.');
    }
    if (base.deleted_at) {
      throw new Error('No se puede actualizar un registro eliminado localmente.');
    }
    if (patch.id !== undefined && String(patch.id) !== cleanId) {
      throw new Error('No se puede cambiar el id de un registro local.');
    }
    resolveOrganizationId(db, patch);

    const record = {
      ...base,
      ...patch,
      id: cleanId,
      organization_id: db.tenant.organizationId,
      created_at: base.created_at,
      updated_at: now,
      deleted_at: null,
      sync_status: 'pending'
    } as OfflineRow<T>;

    await table.put(record);
    await enqueueOutbox(
      db,
      tableName,
      'UPDATE',
      record as unknown as Record<string, unknown>,
      now
    );
    return record;
  });
}

/**
 * Borrado lógico local: conserva la fila con `deleted_at` para que el pull
 * futuro pueda reconciliar y encola DELETE en la misma transacción.
 */
export async function deleteLocal<T extends OfflineTableName>(
  db: OfflineDatabase,
  tableName: T,
  id: string,
  options: WriteOptions = {}
): Promise<OfflineRow<T>> {
  assertCatalogTable(tableName);
  const cleanId = assertValidUuid(id, 'El id local');
  const table = db.getCatalogTable(tableName) as Table<OfflineRow<T>, string>;
  const now = options.now ?? new Date().toISOString();

  return db.transaction('rw', table, db.sync_outbox, async () => {
    const existing = await table.get(cleanId);
    if (!existing) {
      throw new Error('No existe el registro local que se quiere eliminar.');
    }
    const base = existing as unknown as Record<string, unknown>;
    if (base.organization_id !== db.tenant.organizationId) {
      throw new Error('El registro local pertenece a otra organización.');
    }
    if (base.deleted_at) {
      return existing;
    }

    const record = {
      ...base,
      deleted_at: now,
      updated_at: now,
      sync_status: 'pending'
    } as OfflineRow<T>;

    await table.put(record);
    await enqueueOutbox(
      db,
      tableName,
      'DELETE',
      record as unknown as Record<string, unknown>,
      now
    );
    return record;
  });
}

export async function getLocal<T extends OfflineTableName>(
  db: OfflineDatabase,
  tableName: T,
  id: string
): Promise<OfflineRow<T> | undefined> {
  assertCatalogTable(tableName);
  const table = db.getCatalogTable(tableName) as Table<OfflineRow<T>, string>;
  return table.get(id);
}

export async function listLocal<T extends OfflineTableName>(
  db: OfflineDatabase,
  tableName: T,
  options: { includeDeleted?: boolean } = {}
): Promise<OfflineRow<T>[]> {
  assertCatalogTable(tableName);
  const table = db.getCatalogTable(tableName) as Table<OfflineRow<T>, string>;
  const rows = await table
    .where('organization_id')
    .equals(db.tenant.organizationId)
    .toArray();
  return options.includeDeleted ? rows : rows.filter((row) => !row.deleted_at);
}

export function getLastSyncAtKey(tableName: OfflineCatalogTable): string {
  return `${LAST_SYNC_AT_PREFIX}${tableName}`;
}

export async function getSyncMeta(db: OfflineDatabase, key: string): Promise<string | null> {
  const cleanKey = key.trim();
  if (!cleanKey) throw new Error('La clave de sincronización no puede estar vacía.');
  const row = await db.sync_meta.get(cleanKey);
  return row?.value ?? null;
}

export async function setSyncMeta(
  db: OfflineDatabase,
  key: string,
  value: string,
  now: string = new Date().toISOString()
): Promise<void> {
  const cleanKey = key.trim();
  if (!cleanKey) throw new Error('La clave de sincronización no puede estar vacía.');
  await db.sync_meta.put({ key: cleanKey, value, updated_at: now });
}

export async function getLastSyncAt(
  db: OfflineDatabase,
  tableName: OfflineCatalogTable
): Promise<string | null> {
  assertCatalogTable(tableName);
  return getSyncMeta(db, getLastSyncAtKey(tableName));
}

export async function setLastSyncAt(
  db: OfflineDatabase,
  tableName: OfflineCatalogTable,
  cursor: string,
  now: string = new Date().toISOString()
): Promise<void> {
  assertCatalogTable(tableName);
  await setSyncMeta(db, getLastSyncAtKey(tableName), cursor, now);
}

export async function countPendingOutbox(db: OfflineDatabase): Promise<number> {
  return db.sync_outbox.where('status').equals('pending').count();
}

export async function getOutboxStatusCounts(db: OfflineDatabase): Promise<OutboxStatusCounts> {
  const [pending, processing, failed] = await Promise.all([
    db.sync_outbox.where('status').equals('pending').count(),
    db.sync_outbox.where('status').equals('processing').count(),
    db.sync_outbox.where('status').equals('failed').count()
  ]);
  return { pending, processing, failed, total: pending + processing + failed };
}
