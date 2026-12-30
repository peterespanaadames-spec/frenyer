import type { Table } from 'dexie';
import { authenticatedFetch } from '../supabase/api';
import { getOfflineDatabaseName, type OfflineDatabase } from './db';
import {
  countPendingOutbox,
  getLastSyncAt,
  getLastSyncAtKey,
  setSyncMeta
} from './repository';
import {
  OFFLINE_CATALOG_TABLES,
  type OfflineCatalogTable,
  type OfflineRow,
  type OfflineTenant,
  type SyncOutboxEntry
} from './types';

/**
 * Motor de sincronización offline de Frenyer.
 *
 * - El navegador nunca habla con Supabase: todo pasa por `/api/sync/pull` y
 *   `/api/sync/push` con la cookie de sesión.
 * - Pull incremental por tabla usando un cursor opaco del servidor
 *   (`updated_at`, `id`) y sin pisar filas con cambios locales pendientes.
 * - Push FIFO de `sync_outbox`; los errores de red/autenticación vuelven a
 *   `pending` con backoff, y los rechazos de negocio quedan en `failed`.
 * - Un lock local + `navigator.locks` evita que dos pestañas procesen la
 *   misma cola a la vez.
 */

export const MAX_SYNC_PUSH_BATCH = 50;
export const SYNC_LAST_SUCCESS_META_KEY = 'sync_last_success_at';
export const SYNC_LAST_ERROR_META_KEY = 'sync_last_error';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SyncPullRequest {
  table: OfflineCatalogTable;
  cursor: string | null;
  limit: number;
}

export interface SyncPullResponse {
  success: boolean;
  table?: string;
  rows?: unknown[];
  nextCursor?: string | null;
  hasMore?: boolean;
  code?: string;
  error?: string;
}

export interface SyncPushOperation {
  id: string;
  idempotency_key: string;
  table_name?: OfflineCatalogTable | '__command__';
  record_id?: string;
  operation?: 'INSERT' | 'UPDATE' | 'DELETE' | 'COMMAND';
  command_type?: 'sale.create';
  local_reference?: string | null;
  payload: Record<string, unknown>;
}

export interface SyncPushResult {
  index?: number;
  id?: string | null;
  ok: boolean;
  status?: number;
  code?: string;
  error?: string;
  duplicate?: boolean;
  record?: Record<string, unknown> | null;
}

export interface SyncPushResponse {
  success: boolean;
  results?: SyncPushResult[];
  code?: string;
  error?: string;
}

export interface SyncTransport {
  pull(request: SyncPullRequest): Promise<SyncPullResponse>;
  push(operations: SyncPushOperation[]): Promise<SyncPushResponse>;
}

export class SyncHttpError extends Error {
  status?: number;
  code?: string;

  constructor(message: string, status?: number, code?: string) {
    super(message);
    this.name = 'SyncHttpError';
    this.status = status;
    this.code = code;
  }
}

interface SyncErrorInfo {
  message: string;
  status?: number;
  code?: string;
}

function describeError(error: unknown): SyncErrorInfo {
  if (error instanceof SyncHttpError) {
    return { message: error.message, status: error.status, code: error.code };
  }
  if (error instanceof Error) {
    const extra = error as Error & { status?: unknown; code?: unknown };
    return {
      message: error.message || 'Error de conexión.',
      status: typeof extra.status === 'number' ? extra.status : undefined,
      code: typeof extra.code === 'string' ? extra.code : undefined
    };
  }
  return { message: String(error || 'Error de conexión.') };
}

function truncateError(message: string): string {
  return message.length > 1000 ? `${message.slice(0, 1000)}…` : message;
}

export function computeSyncBackoffMs(attempt: number): number {
  const safeAttempt = Math.max(1, Math.trunc(Number(attempt) || 1));
  return Math.min(5 * 60_000, 1000 * 2 ** Math.min(safeAttempt - 1, 9));
}

export function isRetryableSyncFailure(status?: number, code?: string): boolean {
  if (code === 'SYNC_MIGRATION_REQUIRED' || code === 'SYNC_RECEIPT_FAILED') return true;
  if (typeof status !== 'number' || !Number.isFinite(status)) return true;
  if (status === 401 || status === 408 || status === 423 || status === 425 || status === 429) return true;
  return status >= 500;
}

/**
 * Adaptador HTTP por defecto. Se puede sustituir en pruebas o en una futura
 * app nativa (SQLite) implementando la misma interfaz `SyncTransport`.
 */
export function createHttpSyncTransport(
  fetchImpl: typeof authenticatedFetch = authenticatedFetch
): SyncTransport {
  async function parseResponse(response: Response): Promise<any> {
    let body: any = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    if (!response.ok || !body || typeof body !== 'object') {
      throw new SyncHttpError(
        (body && typeof body.error === 'string' && body.error) ||
          (response.ok ? 'Respuesta inválida del servidor de sincronización.' : `HTTP ${response.status}`),
        response.ok ? 502 : response.status,
        body && typeof body.code === 'string' ? body.code : 'SYNC_HTTP_ERROR'
      );
    }
    return body;
  }

  return {
    async pull(request) {
      const search = new URLSearchParams();
      search.set('table', request.table);
      search.set('limit', String(request.limit));
      if (request.cursor) search.set('cursor', request.cursor);
      const response = await fetchImpl(`/api/sync/pull?${search.toString()}`, {
        method: 'GET',
        headers: { Accept: 'application/json' }
      });
      return (await parseResponse(response)) as SyncPullResponse;
    },
    async push(operations) {
      const response = await fetchImpl('/api/sync/push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ operations })
      });
      return (await parseResponse(response)) as SyncPushResponse;
    }
  };
}

interface ResolvedSyncOptions {
  transport: SyncTransport;
  now: () => Date;
  batchSize: number;
  maxPushBatches: number;
  pullLimit: number;
  maxPullPages: number;
  tables: readonly OfflineCatalogTable[];
  includeFailed: boolean;
}

export interface SyncEngineOptions {
  transport?: SyncTransport;
  now?: () => Date;
  batchSize?: number;
  maxPushBatches?: number;
  pullLimit?: number;
  maxPullPages?: number;
  tables?: readonly OfflineCatalogTable[];
  /** Reintenta también operaciones marcadas como failed (uso manual). */
  includeFailed?: boolean;
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(parsed)));
}

function resolveSyncOptions(options: SyncEngineOptions = {}): ResolvedSyncOptions {
  const requestedTables = Array.isArray(options.tables) ? options.tables : OFFLINE_CATALOG_TABLES;
  const tables = requestedTables.filter(
    (table, index) =>
      (OFFLINE_CATALOG_TABLES as readonly string[]).includes(table) &&
      requestedTables.indexOf(table) === index
  );
  return {
    transport: options.transport ?? createHttpSyncTransport(),
    now: options.now ?? (() => new Date()),
    batchSize: clampInt(options.batchSize, 20, 1, MAX_SYNC_PUSH_BATCH),
    maxPushBatches: clampInt(options.maxPushBatches, 25, 1, 1000),
    pullLimit: clampInt(options.pullLimit, 200, 1, 500),
    maxPullPages: clampInt(options.maxPullPages, 25, 1, 100),
    tables,
    includeFailed: options.includeFailed === true
  };
}

// ---------------------------------------------------------------------------
// Bloqueo entre pestañas / llamadas concurrentes
// ---------------------------------------------------------------------------
const localLockTails = new Map<string, Promise<unknown>>();

function withLocalLock<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = localLockTails.get(key) ?? Promise.resolve();
  const current = previous.catch(() => undefined).then(task);
  localLockTails.set(key, current);
  return current.finally(() => {
    if (localLockTails.get(key) === current) localLockTails.delete(key);
  });
}

export function withSyncLock<T>(db: OfflineDatabase, task: () => Promise<T>): Promise<T> {
  const key = `frenyer-sync:${getOfflineDatabaseName(db.tenant)}`;
  return withLocalLock(key, () => {
    if (
      typeof navigator !== 'undefined' &&
      navigator.locks &&
      typeof navigator.locks.request === 'function'
    ) {
      return navigator.locks.request(key, { mode: 'exclusive' }, () => task());
    }
    return task();
  });
}

// ---------------------------------------------------------------------------
// Push de la cola local
// ---------------------------------------------------------------------------
class MissingOutboxSequenceError extends Error {
  constructor() {
    super('El evento de sincronización no tiene secuencia local.');
    this.name = 'MissingOutboxSequenceError';
  }
}

function outboxKey(entry: SyncOutboxEntry): number {
  if (typeof entry.seq !== 'number' || !Number.isFinite(entry.seq)) {
    throw new MissingOutboxSequenceError();
  }
  return entry.seq;
}

function outboxEntryToOperation(entry: SyncOutboxEntry): SyncPushOperation {
  if (entry.operation === 'COMMAND' || entry.table_name === '__command__') {
    return {
      id: entry.id,
      idempotency_key: entry.idempotency_key,
      command_type: entry.command_type,
      local_reference: entry.local_reference ?? null,
      payload: entry.payload
    };
  }
  return {
    id: entry.id,
    idempotency_key: entry.idempotency_key,
    table_name: entry.table_name as OfflineCatalogTable,
    record_id: entry.record_id,
    operation: entry.operation as 'INSERT' | 'UPDATE' | 'DELETE',
    payload: entry.payload
  };
}

function normalizeServerRecord(
  raw: unknown,
  tenant: OfflineTenant
): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const input = raw as Record<string, unknown>;
  const id = typeof input.id === 'string' ? input.id.trim() : '';
  const organizationId =
    typeof input.organization_id === 'string' ? input.organization_id.trim() : '';
  const updatedAt = typeof input.updated_at === 'string' ? input.updated_at.trim() : '';
  if (!id || !UUID_RE.test(id)) return null;
  if (organizationId !== tenant.organizationId) return null;
  if (!updatedAt || !Number.isFinite(Date.parse(updatedAt))) return null;
  const createdAt =
    typeof input.created_at === 'string' && input.created_at.trim()
      ? input.created_at.trim()
      : updatedAt;
  return {
    ...input,
    id,
    organization_id: tenant.organizationId,
    created_at: createdAt,
    updated_at: updatedAt,
    deleted_at:
      typeof input.deleted_at === 'string' && input.deleted_at.trim()
        ? input.deleted_at.trim()
        : null,
    sync_status: 'synced'
  };
}

async function recoverProcessingOutbox(db: OfflineDatabase): Promise<void> {
  await db.transaction('rw', db.sync_outbox, async () => {
    await db.sync_outbox.where('status').equals('processing').modify({ status: 'pending' });
  });
}

function isEntryDue(entry: SyncOutboxEntry, nowMs: number): boolean {
  if (!entry.next_retry_at) return true;
  const retryAt = Date.parse(entry.next_retry_at);
  return !Number.isFinite(retryAt) || retryAt <= nowMs;
}

function selectDueBatch(
  entries: SyncOutboxEntry[],
  nowMs: number,
  batchSize: number
): SyncOutboxEntry[] {
  // Una operación pendiente con reintento futuro bloquea a las posteriores
  // del mismo registro para conservar el orden INSERT -> UPDATE -> DELETE.
  const blockedRecords = new Set<string>();
  const due: SyncOutboxEntry[] = [];
  for (const entry of entries) {
    if (entry.status !== 'pending') continue;
    const recordKey = `${entry.table_name}:${entry.record_id}`;
    if (blockedRecords.has(recordKey)) continue;
    if (!isEntryDue(entry, nowMs)) {
      blockedRecords.add(recordKey);
      continue;
    }
    due.push(entry);
    if (due.length >= batchSize) break;
  }
  return due;
}

async function applyPushSuccess(
  db: OfflineDatabase,
  entry: SyncOutboxEntry,
  serverRecord: Record<string, unknown> | null
): Promise<void> {
  const key = outboxKey(entry);

  if (entry.operation === 'COMMAND' || entry.table_name === '__command__') {
    await db.transaction('rw', db.sync_outbox, db.sync_meta, db.local_stock_reservations, db.products, async () => {
      await db.sync_outbox.delete(key);
      if (serverRecord) {
        await db.sync_meta.put({
          key: `command_result:${entry.idempotency_key}`,
          value: JSON.stringify(serverRecord),
          updated_at: new Date().toISOString()
        });
      }
      const reservations = await db.local_stock_reservations.where('command_id').equals(entry.id).toArray();
      for (const reservation of reservations as any[]) {
        if (reservation.status !== 'pending') continue;
        await db.local_stock_reservations.update(reservation.id, { status: 'applied' });
        // El servidor ya descontó stock; al marcar aplicado dejamos de reservar.
        // La próxima sync pull traerá el stock real del servidor.
      }
    });
    return;
  }

  const table = db.getCatalogTable(entry.table_name as any) as unknown as Table<Record<string, unknown>, string>;

  await db.transaction('rw', table, db.sync_outbox, async () => {
    const sameRecord = await db.sync_outbox
      .where('record_id')
      .equals(entry.record_id)
      .toArray();
    const hasNewerLocalChange = sameRecord.some(
      (candidate) => candidate.seq !== key && candidate.table_name === entry.table_name
    );
    await db.sync_outbox.delete(key);
    if (hasNewerLocalChange) return;

    const normalized = normalizeServerRecord(serverRecord, db.tenant);
    if (normalized) {
      await table.put(normalized);
      return;
    }
    const local = await table.get(entry.record_id);
    if (local) {
      await table.put({ ...local, sync_status: 'synced' });
    }
  });
}

async function applyPushFailure(
  db: OfflineDatabase,
  entry: SyncOutboxEntry,
  failure: { status?: number; code?: string; error?: string },
  nowMs: number
): Promise<{ retryable: boolean }> {
  const key = outboxKey(entry);
  const retryable = isRetryableSyncFailure(failure.status, failure.code);
  const message = truncateError(
    failure.error || (retryable ? 'Error temporal al sincronizar.' : 'El servidor rechazó la operación.')
  );
  const attempts = Number(entry.retry_count || 0) + 1;
  const nextRetryAt = retryable
    ? new Date(nowMs + computeSyncBackoffMs(attempts)).toISOString()
    : null;

  if (entry.operation === 'COMMAND' || entry.table_name === '__command__') {
    await db.transaction('rw', db.sync_outbox, db.local_stock_reservations, db.products, async () => {
      await db.sync_outbox.update(key, {
        status: retryable ? 'pending' : 'failed',
        retry_count: attempts,
        last_error: message,
        next_retry_at: nextRetryAt
      });
      if (!retryable) {
        const reservations = await db.local_stock_reservations.where('command_id').equals(entry.id).toArray();
        for (const reservation of reservations as any[]) {
          if (reservation.status !== 'pending') continue;
          const product = await db.products.where('sku').equals(reservation.sku).first();
          if (product) {
            const restoredBase = Math.max(0, Number((product as any).stock_base || 0) + Number(reservation.quantity_base || 0));
            const isUnit = String((product as any).measure_type || 'UNIDAD').toUpperCase() === 'UNIDAD';
            await db.products.put({ ...(product as any), stock_base: restoredBase, stock: isUnit ? restoredBase : (product as any).stock, updated_at: new Date().toISOString(), sync_status: 'synced' } as any);
          }
          await db.local_stock_reservations.update(reservation.id, { status: 'released' });
        }
      }
    });
    return { retryable };
  }

  const table = db.getCatalogTable(entry.table_name as any) as unknown as Table<Record<string, unknown>, string>;

  await db.transaction('rw', table, db.sync_outbox, async () => {
    await db.sync_outbox.update(key, {
      status: retryable ? 'pending' : 'failed',
      retry_count: attempts,
      last_error: message,
      next_retry_at: nextRetryAt
    });
    if (!retryable) {
      const sameRecord = await db.sync_outbox
        .where('record_id')
        .equals(entry.record_id)
        .toArray();
      const hasOtherChange = sameRecord.some(
        (candidate) => candidate.seq !== key && candidate.table_name === entry.table_name
      );
      if (!hasOtherChange) {
        const local = await table.get(entry.record_id);
        if (local) {
          await table.put({ ...local, sync_status: 'error' });
        }
      }
    }
  });

  return { retryable };
}

async function markBatchProcessing(
  db: OfflineDatabase,
  entries: SyncOutboxEntry[]
): Promise<void> {
  await db.transaction('rw', db.sync_outbox, async () => {
    for (const entry of entries) {
      await db.sync_outbox.update(outboxKey(entry), { status: 'processing' });
    }
  });
}

export interface PushSummary {
  applied: number;
  failed: number;
  retried: number;
  pending: number;
  aborted: boolean;
  error?: string;
  code?: string;
  status?: number;
}

async function failWholeBatch(
  db: OfflineDatabase,
  entries: SyncOutboxEntry[],
  failure: { status?: number; code?: string; error: string },
  nowMs: number
): Promise<void> {
  for (const entry of entries) {
    await applyPushFailure(db, entry, failure, nowMs);
  }
}

async function pushOutboxInternal(
  db: OfflineDatabase,
  options: ResolvedSyncOptions
): Promise<PushSummary> {
  const summary: PushSummary = {
    applied: 0,
    failed: 0,
    retried: 0,
    pending: 0,
    aborted: false
  };

  await recoverProcessingOutbox(db);
  if (options.includeFailed) {
    await db.transaction('rw', db.sync_outbox, async () => {
      await db.sync_outbox.where('status').equals('failed').modify({ status: 'pending', next_retry_at: null });
    });
  }

  for (let batchIndex = 0; batchIndex < options.maxPushBatches; batchIndex += 1) {
    const nowMs = options.now().getTime();
    const allEntries = await db.sync_outbox.orderBy('seq').toArray();
    const batch = selectDueBatch(allEntries, nowMs, options.batchSize);
    if (batch.length === 0) break;

    await markBatchProcessing(db, batch);
    let response: SyncPushResponse;
    try {
      response = await options.transport.push(batch.map(outboxEntryToOperation));
    } catch (error) {
      const info = describeError(error);
      await failWholeBatch(
        db,
        batch,
        { status: info.status, code: info.code, error: info.message },
        nowMs
      );
      summary.retried += batch.length;
      summary.aborted = true;
      summary.error = info.message;
      summary.code = info.code;
      summary.status = info.status;
      break;
    }

    if (!response || response.success === false || !Array.isArray(response.results)) {
      const info = describeError(
        new SyncHttpError(
          response?.error || 'El servidor no devolvió resultados de sincronización.',
          response && response.code === 'SYNC_MIGRATION_REQUIRED' ? 409 : 502,
          response?.code || 'SYNC_INVALID_RESPONSE'
        )
      );
      await failWholeBatch(
        db,
        batch,
        { status: info.status, code: info.code, error: info.message },
        nowMs
      );
      summary.retried += batch.length;
      summary.aborted = true;
      summary.error = info.message;
      summary.code = info.code;
      summary.status = info.status;
      break;
    }

    const results = response.results;
    let abortBatch = false;

    for (let index = 0; index < batch.length; index += 1) {
      const entry = batch[index];
      const result =
        results.find((candidate) =>
          typeof candidate.index === 'number'
            ? candidate.index === index
            : candidate.id === entry.id
        ) ?? null;

      if (!result) {
        await applyPushFailure(
          db,
          entry,
          {
            status: 503,
            code: 'SYNC_MISSING_RESULT',
            error: 'El servidor no respondió por esta operación.'
          },
          nowMs
        );
        summary.retried += 1;
        continue;
      }

      if (result.ok) {
        await applyPushSuccess(db, entry, result.record ?? null);
        summary.applied += 1;
        continue;
      }

      const outcome = await applyPushFailure(
        db,
        entry,
        { status: result.status, code: result.code, error: result.error },
        nowMs
      );
      if (outcome.retryable) {
        summary.retried += 1;
        if (!summary.error) {
          summary.error = result.error || 'Error temporal al sincronizar.';
          summary.code = result.code;
          summary.status = result.status;
        }
        if (
          result.code === 'SYNC_MIGRATION_REQUIRED' ||
          result.code === 'SYNC_RECEIPT_FAILED' ||
          result.status === 401 ||
          result.status === 423
        ) {
          abortBatch = true;
        }
      } else {
        summary.failed += 1;
      }
    }

    if (abortBatch) {
      summary.aborted = true;
      break;
    }
  }

  summary.pending = await countPendingOutbox(db);
  return summary;
}

export function pushOutbox(
  db: OfflineDatabase,
  options: SyncEngineOptions = {}
): Promise<PushSummary> {
  const resolved = resolveSyncOptions(options);
  return withSyncLock(db, () => pushOutboxInternal(db, resolved));
}

// ---------------------------------------------------------------------------
// Pull incremental de catálogos
// ---------------------------------------------------------------------------
export interface PullTableSummary {
  table: OfflineCatalogTable;
  applied: number;
  skipped: number;
  pages: number;
  cursor: string | null;
  error?: string;
}

export interface PullSummary {
  applied: number;
  skipped: number;
  tables: PullTableSummary[];
  aborted: boolean;
  error?: string;
  code?: string;
  status?: number;
}

async function pullCatalogsInternal(
  db: OfflineDatabase,
  options: ResolvedSyncOptions
): Promise<PullSummary> {
  const summary: PullSummary = { applied: 0, skipped: 0, tables: [], aborted: false };

  for (const tableName of options.tables) {
    const table = db.getCatalogTable(tableName) as unknown as Table<Record<string, unknown>, string>;
    const tableSummary: PullTableSummary = {
      table: tableName,
      applied: 0,
      skipped: 0,
      pages: 0,
      cursor: await getLastSyncAt(db, tableName)
    };
    summary.tables.push(tableSummary);

    try {
      let cursor = tableSummary.cursor;
      for (let page = 0; page < options.maxPullPages; page += 1) {
        const response = await options.transport.pull({
          table: tableName,
          cursor,
          limit: options.pullLimit
        });
        if (!response || response.success === false) {
          throw new SyncHttpError(
            response?.error || 'No se pudo leer el catálogo.',
            response?.code === 'SYNC_MIGRATION_REQUIRED' ? 409 : 502,
            response?.code || 'SYNC_PULL_FAILED'
          );
        }

        const rawRows = Array.isArray(response.rows) ? response.rows : [];
        const nextCursor =
          typeof response.nextCursor === 'string' && response.nextCursor.trim()
            ? response.nextCursor.trim()
            : cursor;
        const advanced = Boolean(nextCursor && nextCursor !== cursor);
        const nowIso = options.now().toISOString();
        let pageApplied = 0;
        let pageSkipped = 0;

        await db.transaction('rw', table, db.sync_outbox, db.sync_meta, async () => {
          const pendingEntries = await db.sync_outbox
            .where('table_name')
            .equals(tableName)
            .toArray();
          const pendingIds = new Set(pendingEntries.map((entry) => entry.record_id));

          for (const raw of rawRows) {
            const normalized = normalizeServerRecord(raw, db.tenant);
            if (!normalized) {
              pageSkipped += 1;
              continue;
            }
            if (pendingIds.has(String(normalized.id))) {
              pageSkipped += 1;
              continue;
            }
            await table.put(normalized);
            pageApplied += 1;
          }

          if (advanced && nextCursor) {
            await db.sync_meta.put({
              key: getLastSyncAtKey(tableName),
              value: nextCursor,
              updated_at: nowIso
            });
          }
        });

        tableSummary.applied += pageApplied;
        tableSummary.skipped += pageSkipped;
        summary.applied += pageApplied;
        summary.skipped += pageSkipped;
        tableSummary.pages += 1;
        tableSummary.cursor = nextCursor;
        cursor = nextCursor;

        if (!response.hasMore || !advanced) break;
      }
    } catch (error) {
      const info = describeError(error);
      tableSummary.error = info.message;
      summary.aborted = true;
      summary.error = info.message;
      summary.code = info.code;
      summary.status = info.status;
      break;
    }
  }

  return summary;
}

export function pullCatalogs(
  db: OfflineDatabase,
  options: SyncEngineOptions = {}
): Promise<PullSummary> {
  const resolved = resolveSyncOptions(options);
  return withSyncLock(db, () => pullCatalogsInternal(db, resolved));
}

// ---------------------------------------------------------------------------
// Ejecución completa (push y luego pull)
// ---------------------------------------------------------------------------
export interface SyncRunResult {
  ok: boolean;
  push: PushSummary | null;
  pull: PullSummary | null;
  finishedAt: string;
  error?: string;
  code?: string;
  status?: number;
}

export async function syncNow(
  db: OfflineDatabase,
  options: SyncEngineOptions = {}
): Promise<SyncRunResult> {
  const resolved = resolveSyncOptions(options);

  return withSyncLock(db, async () => {
    let pushSummary: PushSummary | null = null;
    let pullSummary: PullSummary | null = null;

    try {
      pushSummary = await pushOutboxInternal(db, resolved);
      if (!pushSummary.aborted) {
        pullSummary = await pullCatalogsInternal(db, resolved);
      }

      const ok = Boolean(
        pushSummary &&
          pullSummary &&
          !pushSummary.aborted &&
          !pullSummary.aborted &&
          pushSummary.failed === 0 &&
          !pushSummary.error &&
          !pullSummary.error
      );
      const finishedAt = resolved.now().toISOString();

      if (ok) {
        await setSyncMeta(db, SYNC_LAST_SUCCESS_META_KEY, finishedAt, finishedAt);
        await db.sync_meta.delete(SYNC_LAST_ERROR_META_KEY);
        return { ok: true, push: pushSummary, pull: pullSummary, finishedAt };
      }

      const error =
        pushSummary?.error ||
        pullSummary?.error ||
        (pushSummary && pushSummary.failed > 0
          ? 'Algunas operaciones fueron rechazadas por el servidor.'
          : 'No se pudo completar la sincronización.');
      const code =
        pushSummary?.code ||
        pullSummary?.code ||
        (pushSummary && pushSummary.failed > 0 ? 'SYNC_OPERATION_REJECTED' : 'SYNC_FAILED');
      const status = pushSummary?.status ?? pullSummary?.status;
      await setSyncMeta(db, SYNC_LAST_ERROR_META_KEY, truncateError(error), finishedAt);
      return {
        ok: false,
        push: pushSummary,
        pull: pullSummary,
        finishedAt,
        error,
        code,
        status
      };
    } catch (error) {
      const info = describeError(error);
      const finishedAt = resolved.now().toISOString();
      try {
        await setSyncMeta(db, SYNC_LAST_ERROR_META_KEY, truncateError(info.message), finishedAt);
      } catch {
        // Si la base local tampoco está disponible, no ocultar el error original.
      }
      return {
        ok: false,
        push: pushSummary,
        pull: pullSummary,
        finishedAt,
        error: info.message,
        code: info.code || 'SYNC_FAILED',
        status: info.status
      };
    }
  });
}

// ---------------------------------------------------------------------------
// Disparadores automáticos (online, foco y temporizador)
// ---------------------------------------------------------------------------
export interface AutoSyncOptions extends SyncEngineOptions {
  intervalMs?: number;
  onResult?: (result: SyncRunResult) => void;
  onSyncStateChange?: (syncing: boolean) => void;
}

export function startSyncEngine(db: OfflineDatabase, options: AutoSyncOptions = {}): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const intervalMs = clampInt(options.intervalMs, 60_000, 5_000, 30 * 60_000);
  let stopped = false;
  let running = false;

  const trigger = async (): Promise<void> => {
    if (stopped || running) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    running = true;
    options.onSyncStateChange?.(true);
    try {
      const result = await syncNow(db, options);
      if (!stopped) options.onResult?.(result);
    } catch (error) {
      console.warn('Aviso ejecutando sincronización automática:', error);
    } finally {
      running = false;
      if (!stopped) options.onSyncStateChange?.(false);
    }
  };

  const onOnline = (): void => {
    void trigger();
  };
  const onVisibilityChange = (): void => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      void trigger();
    }
  };

  window.addEventListener('online', onOnline);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }
  const timer = window.setInterval(() => {
    void trigger();
  }, intervalMs);
  void trigger();

  return () => {
    stopped = true;
    window.removeEventListener('online', onOnline);
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
    window.clearInterval(timer);
  };
}

// Tipos reexportados para consumidores del motor.
export type { OfflineRow };
