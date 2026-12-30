import { initOfflineDatabase } from './db';
import { deleteLocal, saveLocal, updateLocal } from './repository';
import type { OfflineCatalogTable, OfflineTenant } from './types';

function readStoredTenant(): OfflineTenant | null {
  if (typeof window === 'undefined') return null;
  const organizationId = (localStorage.getItem('frenyer_org_id') || '').trim();
  let userId = '';
  try {
    const raw = localStorage.getItem('frenyer_active_user');
    if (raw) {
      const parsed = JSON.parse(raw) as { id?: unknown; email?: unknown };
      if (typeof parsed?.id === 'string' && parsed.id.trim()) userId = parsed.id.trim();
      else if (typeof parsed?.email === 'string' && parsed.email.trim()) userId = parsed.email.trim();
    }
  } catch {
    // ignorar
  }
  if (!organizationId || !userId) return null;
  return { organizationId, userId };
}

function normalizeRow(
  tableName: OfflineCatalogTable,
  raw: unknown,
  organizationId: string
): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  const id = typeof row.id === 'string' ? row.id.trim() : '';
  if (!id) return null;
  const rowOrg = typeof row.organization_id === 'string' ? row.organization_id.trim() : '';
  if (rowOrg && rowOrg !== organizationId) return null;

  const now = new Date().toISOString();
  const createdAt =
    typeof row.created_at === 'string' && row.created_at.trim() ? row.created_at : now;
  const updatedAt =
    typeof row.updated_at === 'string' && row.updated_at.trim() ? row.updated_at : createdAt;
  const deletedAt =
    typeof row.deleted_at === 'string' && row.deleted_at.trim() ? row.deleted_at : null;

  return {
    ...row,
    id,
    organization_id: organizationId,
    created_at: createdAt,
    updated_at: updatedAt,
    deleted_at: deletedAt,
    sync_status: 'synced'
  };
}

export async function upsertCatalogRows(
  tableName: OfflineCatalogTable,
  rows: unknown[],
  tenant: OfflineTenant | null = readStoredTenant()
): Promise<number> {
  if (!tenant || !Array.isArray(rows) || rows.length === 0) return 0;
  const db = await initOfflineDatabase(tenant);
  const table = db.getCatalogTable(tableName);
  const normalized = rows
    .map((row) => normalizeRow(tableName, row, tenant.organizationId))
    .filter((row): row is Record<string, unknown> => Boolean(row));
  if (normalized.length === 0) return 0;

  await db.transaction('rw', table, db.sync_outbox, async () => {
    const pending = await db.sync_outbox.where('table_name').equals(tableName).toArray();
    const pendingIds = new Set(pending.map((entry) => entry.record_id));
    const safeRows = normalized.filter((row) => !pendingIds.has(String(row.id)));
    if (safeRows.length > 0) {
      await table.bulkPut(safeRows as any);
    }
  });

  return normalized.length;
}

export async function readCachedCatalog<T = Record<string, unknown>>(
  tableName: OfflineCatalogTable,
  tenant: OfflineTenant | null = readStoredTenant()
): Promise<T[]> {
  if (!tenant) return [];
  const db = await initOfflineDatabase(tenant);
  const table = db.getCatalogTable(tableName);
  const rows = await table.where('organization_id').equals(tenant.organizationId).toArray();
  return rows.filter((row) => !row.deleted_at) as unknown as T[];
}

function notifyOfflineChange() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('frenyer:offline-changed'));
  }
}

export async function createCatalogOffline<T extends Record<string, unknown>>(
  tableName: OfflineCatalogTable,
  input: Record<string, unknown>,
  tenant: OfflineTenant | null = readStoredTenant()
): Promise<T> {
  if (!tenant) throw new Error('No hay una sesión local activa para guardar offline.');
  const db = await initOfflineDatabase(tenant);
  const row = await saveLocal(db, tableName, input);
  notifyOfflineChange();
  return row as unknown as T;
}

export async function updateCatalogOffline<T extends Record<string, unknown>>(
  tableName: OfflineCatalogTable,
  id: string,
  patch: Record<string, unknown>,
  tenant: OfflineTenant | null = readStoredTenant()
): Promise<T> {
  if (!tenant) throw new Error('No hay una sesión local activa para guardar offline.');
  const db = await initOfflineDatabase(tenant);
  const row = await updateLocal(db, tableName, id, patch);
  notifyOfflineChange();
  return row as unknown as T;
}

export async function deleteCatalogOffline(
  tableName: OfflineCatalogTable,
  id: string,
  tenant: OfflineTenant | null = readStoredTenant()
): Promise<void> {
  if (!tenant) throw new Error('No hay una sesión local activa para guardar offline.');
  const db = await initOfflineDatabase(tenant);
  await deleteLocal(db, tableName, id);
  notifyOfflineChange();
}

export function canUseOfflineCatalogWrites(): boolean {
  return readStoredTenant() !== null;
}

export async function enqueueOfflineCommand(
  commandType: 'sale.create',
  payload: Record<string, unknown>,
  localReference?: string | null,
  tenant: OfflineTenant | null = readStoredTenant()
): Promise<{ id: string; localReference: string }> {
  if (!tenant) throw new Error('No hay una sesión local activa para guardar offline.');
  const db = await initOfflineDatabase(tenant);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const ref = localReference || `OFFLINE-${Date.now().toString().slice(-6)}`;
  await db.transaction('rw', db.sync_outbox, db.products, db.local_stock_reservations, async () => {
    await db.sync_outbox.add({
      id,
      idempotency_key: id,
      table_name: '__command__',
      record_id: id,
      operation: 'COMMAND',
      command_type: commandType,
      local_reference: ref,
      payload,
      created_at: now,
      retry_count: 0,
      last_error: null,
      status: 'pending',
      next_retry_at: null
    } as any);

    if (commandType === 'sale.create') {
      const items = Array.isArray((payload as any)?.items) ? (payload as any).items : [];
      for (const item of items) {
        const sku = String(item?.sku || '').trim();
        const quantityBase = Math.round(Number(item?.quantity_base || 0));
        const quantity = Number(item?.quantity || 0);
        if (!sku || !(quantityBase > 0)) continue;
        await db.local_stock_reservations.put({
          id: crypto.randomUUID(),
          command_id: id,
          sku,
          quantity_base: quantityBase,
          quantity,
          created_at: now,
          status: 'pending'
        } as any);
        const product = await db.products.where('sku').equals(sku).first();
        if (product) {
          const nextBase = Math.max(0, Number((product as any).stock_base || 0) - quantityBase);
          const isUnit = String((product as any).measure_type || 'UNIDAD').toUpperCase() === 'UNIDAD';
          await db.products.put({
            ...(product as any),
            stock_base: nextBase,
            stock: isUnit ? nextBase : (product as any).stock,
            updated_at: now,
            sync_status: 'pending'
          } as any);
        }
      }
    }
  });
  notifyOfflineChange();
  return { id, localReference: ref };
}

export async function getCommandResultByIdempotency(
  idempotencyKey: string,
  tenant: OfflineTenant | null = readStoredTenant()
): Promise<Record<string, unknown> | null> {
  if (!tenant) return null;
  const db = await initOfflineDatabase(tenant);
  const row = await db.sync_meta.get(`command_result:${idempotencyKey}`);
  if (!row?.value) return null;
  try { return JSON.parse(row.value) as Record<string, unknown>; } catch { return null; }
}
