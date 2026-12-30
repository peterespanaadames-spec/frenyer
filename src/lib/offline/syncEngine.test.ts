import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  deleteOfflineDatabase,
  getLastSyncAt,
  getLocal,
  getSyncMeta,
  initOfflineDatabase,
  saveLocal,
  updateLocal
} from './index';
import {
  SYNC_LAST_ERROR_META_KEY,
  SYNC_LAST_SUCCESS_META_KEY,
  computeSyncBackoffMs,
  createHttpSyncTransport,
  pullCatalogs,
  pushOutbox,
  syncNow,
  type SyncPullRequest,
  type SyncPullResponse,
  type SyncPushOperation,
  type SyncPushResponse,
  type SyncTransport
} from './syncEngine';
import type { OfflineTenant } from './types';

const ORG = (suffix = '') => `org-${suffix || crypto.randomUUID()}`;
const openedTenants: OfflineTenant[] = [];

function createTenant(organizationId = ORG()): OfflineTenant {
  return { organizationId, userId: `user-${crypto.randomUUID()}` };
}

async function freshDatabase(tenant = createTenant()) {
  openedTenants.push(tenant);
  const db = await initOfflineDatabase(tenant);
  return { db, tenant };
}

afterEach(async () => {
  while (openedTenants.length > 0) {
    const tenant = openedTenants.pop();
    if (tenant) await deleteOfflineDatabase(tenant);
  }
});

function serverRow(
  tenant: OfflineTenant,
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  const now = '2026-12-30T15:00:00.000Z';
  return {
    id: crypto.randomUUID(),
    organization_id: tenant.organizationId,
    created_at: '2026-12-30T09:00:00.000Z',
    updated_at: now,
    deleted_at: null,
    ...overrides
  };
}

function fakeTransport(overrides: Partial<SyncTransport> = {}): SyncTransport {
  return {
    pull: overrides.pull ?? vi.fn(async (_request: SyncPullRequest): Promise<SyncPullResponse> => ({
      success: true,
      rows: [],
      nextCursor: null,
      hasMore: false
    })),
    push: overrides.push ?? vi.fn(async (_operations: SyncPushOperation[]): Promise<SyncPushResponse> => ({
      success: true,
      results: []
    }))
  };
}

describe('motor de sincronización offline', () => {
  it('pull incremental pagina, guarda cursor y no pisa registros locales pendientes', async () => {
    const { db, tenant } = await freshDatabase();
    const local = await saveLocal(
      db,
      'customers',
      { name: 'Cliente local pendiente' },
      { now: '2026-12-30T10:00:00.000Z' }
    );

    const serverConflict = serverRow(tenant, {
      id: local.id,
      name: 'Versión del servidor que no debe pisar',
      updated_at: '2026-12-30T11:00:00.000Z'
    });
    const serverNew = serverRow(tenant, {
      id: crypto.randomUUID(),
      name: 'Cliente nuevo del servidor',
      updated_at: '2026-12-30T11:00:00.000Z'
    });
    const serverPage2 = serverRow(tenant, {
      id: crypto.randomUUID(),
      name: 'Cliente página 2',
      updated_at: '2026-12-30T12:00:00.000Z'
    });

    const pull = vi.fn(async (request: SyncPullRequest): Promise<SyncPullResponse> => {
      expect(request.table).toBe('customers');
      if (request.cursor === null) {
        return { success: true, rows: [serverConflict, serverNew], nextCursor: 'cursor-1', hasMore: true };
      }
      if (request.cursor === 'cursor-1') {
        return { success: true, rows: [serverPage2], nextCursor: 'cursor-2', hasMore: false };
      }
      return { success: true, rows: [], nextCursor: request.cursor, hasMore: false };
    });

    const summary = await pullCatalogs(db, {
      transport: fakeTransport({ pull }),
      tables: ['customers'],
      pullLimit: 2,
      now: () => new Date('2026-12-30T13:00:00.000Z')
    });

    expect(pull).toHaveBeenCalledTimes(2);
    expect(pull.mock.calls[0][0]).toEqual({ table: 'customers', cursor: null, limit: 2 });
    expect(pull.mock.calls[1][0]).toEqual({ table: 'customers', cursor: 'cursor-1', limit: 2 });
    expect(summary.aborted).toBe(false);
    expect(summary.applied).toBe(2);
    expect(summary.skipped).toBe(1);
    expect(summary.tables[0]).toMatchObject({
      table: 'customers',
      applied: 2,
      skipped: 1,
      pages: 2,
      cursor: 'cursor-2'
    });
    expect(await getLastSyncAt(db, 'customers')).toBe('cursor-2');

    const localAfter = await getLocal(db, 'customers', local.id);
    expect(localAfter).toMatchObject({
      name: 'Cliente local pendiente',
      sync_status: 'pending'
    });
    expect(localAfter?.name).not.toBe(serverConflict.name);

    const newAfter = await getLocal(db, 'customers', String(serverNew.id));
    expect(newAfter).toMatchObject({
      name: 'Cliente nuevo del servidor',
      organization_id: tenant.organizationId,
      updated_at: serverNew.updated_at,
      deleted_at: null,
      sync_status: 'synced'
    });
    expect(await getLocal(db, 'customers', String(serverPage2.id))).toMatchObject({
      name: 'Cliente página 2',
      sync_status: 'synced'
    });
  });

  it('pull ignora filas de otra organización o sin updated_at y avanza el cursor', async () => {
    const { db, tenant } = await freshDatabase();
    const foreign = serverRow(
      { organizationId: crypto.randomUUID(), userId: 'otro' },
      { id: crypto.randomUUID(), name: 'Fuera del inquilino' }
    );
    const noUpdatedAt = serverRow(tenant, { id: crypto.randomUUID(), updated_at: null });
    const pull = vi.fn(async (): Promise<SyncPullResponse> => ({
      success: true,
      rows: [foreign, noUpdatedAt],
      nextCursor: 'cursor-avanzado',
      hasMore: false
    }));

    const summary = await pullCatalogs(db, {
      transport: fakeTransport({ pull }),
      tables: ['customers']
    });

    expect(summary.aborted).toBe(false);
    expect(summary.applied).toBe(0);
    expect(summary.skipped).toBe(2);
    expect(await db.customers.count()).toBe(0);
    expect(await getLastSyncAt(db, 'customers')).toBe('cursor-avanzado');
  });

  it('push envía FIFO con idempotencia y no pisa una edición local más reciente', async () => {
    const { db, tenant } = await freshDatabase();
    const created = await saveLocal(
      db,
      'customers',
      { name: 'Cliente v1' },
      { now: '2026-12-30T10:00:00.000Z' }
    );
    await updateLocal(
      db,
      'customers',
      created.id,
      { name: 'Cliente v2 local' },
      { now: '2026-12-30T10:05:00.000Z' }
    );

    const calls: SyncPushOperation[][] = [];
    const push = vi.fn(async (operations: SyncPushOperation[]): Promise<SyncPushResponse> => {
      calls.push(operations);
      if (calls.length === 1) {
        return {
          success: true,
          results: [
            {
              index: 0,
              id: operations[0].id,
              ok: true,
              record: serverRow(tenant, {
                id: created.id,
                name: 'Cliente v1 servidor',
                updated_at: '2026-12-30T11:00:00.000Z'
              })
            }
          ]
        };
      }
      throw new TypeError('Failed to fetch');
    });

    const summary = await pushOutbox(db, {
      transport: fakeTransport({ push }),
      batchSize: 1,
      now: () => new Date('2026-12-30T12:00:00.000Z')
    });

    expect(calls).toHaveLength(2);
    expect(calls[0][0]).toMatchObject({
      table_name: 'customers',
      record_id: created.id,
      operation: 'INSERT',
      idempotency_key: calls[0][0].id
    });
    expect(calls[0][0].payload).toMatchObject({ name: 'Cliente v1' });
    expect(calls[1][0]).toMatchObject({
      table_name: 'customers',
      record_id: created.id,
      operation: 'UPDATE'
    });
    expect(calls[1][0].payload).toMatchObject({ name: 'Cliente v2 local' });

    expect(summary.applied).toBe(1);
    expect(summary.retried).toBe(1);
    expect(summary.pending).toBe(1);
    expect(summary.aborted).toBe(true);
    expect(summary.error).toBe('Failed to fetch');

    const localAfter = await getLocal(db, 'customers', created.id);
    expect(localAfter).toMatchObject({
      name: 'Cliente v2 local',
      updated_at: '2026-12-30T10:05:00.000Z',
      sync_status: 'pending'
    });

    const remaining = await db.sync_outbox.toArray();
    expect(remaining).toHaveLength(1);
    expect(remaining[0]).toMatchObject({
      operation: 'UPDATE',
      status: 'pending',
      retry_count: 1,
      last_error: 'Failed to fetch',
      next_retry_at: '2026-12-30T12:00:01.000Z'
    });
  });

  it('un error de red programa reintento con backoff y conserva la misma idempotencia', async () => {
    const { db, tenant } = await freshDatabase();
    const created = await saveLocal(
      db,
      'customers',
      { name: 'Cliente reintento' },
      { now: '2026-12-30T10:00:00.000Z' }
    );

    let nowMs = Date.parse('2026-12-30T10:00:00.000Z');
    const sentOperations: SyncPushOperation[][] = [];
    const push = vi.fn(async (operations: SyncPushOperation[]): Promise<SyncPushResponse> => {
      sentOperations.push(operations);
      if (sentOperations.length === 1) throw new TypeError('Sin conexión');
      return {
        success: true,
        results: [
          {
            index: 0,
            id: operations[0].id,
            ok: true,
            record: serverRow(tenant, {
              id: created.id,
              name: 'Cliente reintento',
              updated_at: '2026-12-30T10:10:00.000Z'
            })
          }
        ]
      };
    });
    const transport = fakeTransport({ push });
    const options = { transport, now: () => new Date(nowMs) };

    const first = await pushOutbox(db, options);
    expect(first).toMatchObject({ applied: 0, retried: 1, pending: 1, aborted: true });
    expect(first.error).toBe('Sin conexión');
    expect(push).toHaveBeenCalledTimes(1);

    const entryAfterFailure = (await db.sync_outbox.toArray())[0];
    expect(entryAfterFailure).toMatchObject({
      status: 'pending',
      retry_count: 1,
      last_error: 'Sin conexión',
      next_retry_at: '2026-12-30T10:00:01.000Z'
    });

    const beforeDue = await pushOutbox(db, options);
    expect(beforeDue).toMatchObject({ applied: 0, retried: 0, pending: 1, aborted: false });
    expect(push).toHaveBeenCalledTimes(1);

    nowMs += 1000;
    const retried = await pushOutbox(db, options);
    expect(retried).toMatchObject({ applied: 1, retried: 0, pending: 0, aborted: false });
    expect(push).toHaveBeenCalledTimes(2);
    expect(sentOperations[1][0].id).toBe(sentOperations[0][0].id);
    expect(sentOperations[1][0].idempotency_key).toBe(sentOperations[0][0].idempotency_key);
    expect(sentOperations[1][0].payload).toEqual(sentOperations[0][0].payload);
    expect(await db.sync_outbox.count()).toBe(0);
    expect(await getLocal(db, 'customers', created.id)).toMatchObject({
      updated_at: '2026-12-30T10:10:00.000Z',
      sync_status: 'synced'
    });
  });

  it('un rechazo de negocio queda failed, marca el registro en error y no bloquea otras operaciones', async () => {
    const { db, tenant } = await freshDatabase();
    const rejected = await saveLocal(
      db,
      'suppliers',
      { name: 'Proveedor inválido' },
      { now: '2026-12-30T10:00:00.000Z' }
    );
    const accepted = await saveLocal(
      db,
      'suppliers',
      { name: 'Proveedor válido' },
      { now: '2026-12-30T10:01:00.000Z' }
    );

    const push = vi.fn(async (operations: SyncPushOperation[]): Promise<SyncPushResponse> => ({
      success: true,
      results: [
        {
          index: 0,
          id: operations[0].id,
          ok: false,
          status: 422,
          code: 'SYNC_VALIDATION_FAILED',
          error: 'El nombre es obligatorio.'
        },
        {
          index: 1,
          id: operations[1].id,
          ok: true,
          record: serverRow(tenant, {
            id: accepted.id,
            name: 'Proveedor válido',
            updated_at: '2026-12-30T11:00:00.000Z'
          })
        }
      ]
    }));

    const summary = await pushOutbox(db, {
      transport: fakeTransport({ push }),
      now: () => new Date('2026-12-30T12:00:00.000Z')
    });

    expect(summary).toMatchObject({
      applied: 1,
      failed: 1,
      retried: 0,
      pending: 0,
      aborted: false
    });
    const failedEntry = (await db.sync_outbox.toArray())[0];
    expect(failedEntry).toMatchObject({
      record_id: rejected.id,
      status: 'failed',
      retry_count: 1,
      last_error: 'El nombre es obligatorio.',
      next_retry_at: null
    });
    expect(await getLocal(db, 'suppliers', rejected.id)).toMatchObject({
      name: 'Proveedor inválido',
      sync_status: 'error'
    });
    expect(await getLocal(db, 'suppliers', accepted.id)).toMatchObject({
      name: 'Proveedor válido',
      sync_status: 'synced'
    });

    const secondRun = await pushOutbox(db, {
      transport: fakeTransport({ push }),
      now: () => new Date('2026-12-30T12:05:00.000Z')
    });
    expect(secondRun).toMatchObject({ applied: 0, failed: 0, pending: 0, aborted: false });
    expect(push).toHaveBeenCalledTimes(1);
  });

  it('recupera eventos que quedaron en processing tras una caída', async () => {
    const { db, tenant } = await freshDatabase();
    const created = await saveLocal(
      db,
      'customers',
      { name: 'Cliente colgado' },
      { now: '2026-12-30T10:00:00.000Z' }
    );
    const entry = (await db.sync_outbox.toArray())[0];
    await db.sync_outbox.update(entry.seq as number, { status: 'processing' });

    const push = vi.fn(async (operations: SyncPushOperation[]): Promise<SyncPushResponse> => ({
      success: true,
      results: [
        {
          index: 0,
          id: operations[0].id,
          ok: true,
          record: serverRow(tenant, {
            id: created.id,
            name: 'Cliente colgado',
            updated_at: '2026-12-30T11:00:00.000Z'
          })
        }
      ]
    }));

    const summary = await pushOutbox(db, {
      transport: fakeTransport({ push }),
      now: () => new Date('2026-12-30T12:00:00.000Z')
    });

    expect(summary).toMatchObject({ applied: 1, pending: 0, aborted: false });
    expect(push).toHaveBeenCalledTimes(1);
    expect(await db.sync_outbox.count()).toBe(0);
    expect(await getLocal(db, 'customers', created.id)).toMatchObject({
      sync_status: 'synced'
    });
  });

  it('serializa dos push concurrentes sobre la misma base local', async () => {
    const { db, tenant } = await freshDatabase();
    const created = await saveLocal(
      db,
      'customers',
      { name: 'Cliente concurrente' },
      { now: '2026-12-30T10:00:00.000Z' }
    );

    let releasePush!: (response: SyncPushResponse) => void;
    const gate = new Promise<SyncPushResponse>((resolve) => {
      releasePush = resolve;
    });
    const push = vi.fn(async (operations: SyncPushOperation[]): Promise<SyncPushResponse> => {
      await gate;
      return {
        success: true,
        results: [
          {
            index: 0,
            id: operations[0].id,
            ok: true,
            record: serverRow(tenant, {
              id: created.id,
              name: 'Cliente concurrente',
              updated_at: '2026-12-30T11:00:00.000Z'
            })
          }
        ]
      };
    });
    const transport = fakeTransport({ push });
    const options = { transport, now: () => new Date('2026-12-30T12:00:00.000Z') };

    const firstPromise = pushOutbox(db, options);
    await vi.waitFor(() => expect(push).toHaveBeenCalledTimes(1));
    const secondPromise = pushOutbox(db, options);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(push).toHaveBeenCalledTimes(1);

    releasePush({ success: true, results: [] });
    const [first, second] = await Promise.all([firstPromise, secondPromise]);

    expect(first.applied).toBe(1);
    expect(second.applied).toBe(0);
    expect(push).toHaveBeenCalledTimes(1);
    expect(await db.sync_outbox.count()).toBe(0);
  });

  it('syncNow ejecuta push, luego pull y actualiza los metadatos de última sincronización', async () => {
    const { db, tenant } = await freshDatabase();
    const created = await saveLocal(
      db,
      'customers',
      { name: 'Cliente local' },
      { now: '2026-12-30T10:00:00.000Z' }
    );
    const remoteCustomer = serverRow(tenant, {
      id: crypto.randomUUID(),
      name: 'Cliente remoto',
      updated_at: '2026-12-30T11:00:00.000Z'
    });
    const order: string[] = [];
    const push = vi.fn(async (operations: SyncPushOperation[]): Promise<SyncPushResponse> => {
      order.push('push');
      return {
        success: true,
        results: [
          {
            index: 0,
            id: operations[0].id,
            ok: true,
            record: serverRow(tenant, {
              id: created.id,
              name: 'Cliente local',
              updated_at: '2026-12-30T11:30:00.000Z'
            })
          }
        ]
      };
    });
    const pull = vi.fn(async (request: SyncPullRequest): Promise<SyncPullResponse> => {
      order.push('pull');
      expect(request.table).toBe('customers');
      return {
        success: true,
        rows: [remoteCustomer],
        nextCursor: 'cursor-final',
        hasMore: false
      };
    });

    const result = await syncNow(db, {
      transport: fakeTransport({ push, pull }),
      tables: ['customers'],
      now: () => new Date('2026-12-30T12:00:00.000Z')
    });

    expect(result.ok).toBe(true);
    expect(order).toEqual(['push', 'pull']);
    expect(result.push).toMatchObject({ applied: 1, failed: 0, pending: 0 });
    expect(result.pull).toMatchObject({ applied: 1, aborted: false });
    expect(await getSyncMeta(db, SYNC_LAST_SUCCESS_META_KEY)).toBe('2026-12-30T12:00:00.000Z');
    expect(await getSyncMeta(db, SYNC_LAST_ERROR_META_KEY)).toBeNull();
    expect(await getLocal(db, 'customers', created.id)).toMatchObject({
      updated_at: '2026-12-30T11:30:00.000Z',
      sync_status: 'synced'
    });
    expect(await getLocal(db, 'customers', String(remoteCustomer.id))).toMatchObject({
      name: 'Cliente remoto',
      sync_status: 'synced'
    });
  });

  it('si la migración está pendiente, push se detiene, no hace pull y deja reintento programado', async () => {
    const { db } = await freshDatabase();
    await saveLocal(
      db,
      'customers',
      { name: 'Cliente sin migración' },
      { now: '2026-12-30T10:00:00.000Z' }
    );

    const push = vi.fn(async (operations: SyncPushOperation[]): Promise<SyncPushResponse> => ({
      success: true,
      results: [
        {
          index: 0,
          id: operations[0].id,
          ok: false,
          status: 409,
          code: 'SYNC_MIGRATION_REQUIRED',
          error: 'Aplica la migración 0053.'
        }
      ]
    }));
    const pull = vi.fn(async (): Promise<SyncPullResponse> => ({
      success: true,
      rows: [],
      nextCursor: null,
      hasMore: false
    }));

    const result = await syncNow(db, {
      transport: fakeTransport({ push, pull }),
      tables: ['customers'],
      now: () => new Date('2026-12-30T12:00:00.000Z')
    });

    expect(result.ok).toBe(false);
    expect(result.code).toBe('SYNC_MIGRATION_REQUIRED');
    expect(push).toHaveBeenCalledTimes(1);
    expect(pull).not.toHaveBeenCalled();
    expect(await getSyncMeta(db, SYNC_LAST_ERROR_META_KEY)).toContain('migración 0053');
    const entry = (await db.sync_outbox.toArray())[0];
    expect(entry).toMatchObject({
      status: 'pending',
      retry_count: 1,
      next_retry_at: '2026-12-30T12:00:01.000Z'
    });
  });

  it('el transporte HTTP usa los endpoints propios y clasifica errores con código', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith('/api/sync/pull')) {
        return new Response(
          JSON.stringify({ success: true, rows: [], nextCursor: 'cursor-1', hasMore: false }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === '/api/sync/push') {
        const body = JSON.parse(String(init?.body || '{}'));
        if (body.operations?.[0]?.operation === 'INSERT') {
          return new Response(
            JSON.stringify({
              success: false,
              code: 'SYNC_MIGRATION_REQUIRED',
              error: 'Falta aplicar la migración.'
            }),
            { status: 409, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(JSON.stringify({ success: true, results: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      throw new Error(`URL inesperada: ${url}`);
    });
    const transport = createHttpSyncTransport(
      fetchMock as unknown as typeof import('../supabase/api').authenticatedFetch
    );

    const pullResult = await transport.pull({ table: 'customers', cursor: 'c1', limit: 50 });
    expect(pullResult.success).toBe(true);
    expect(String(fetchMock.mock.calls[0][0])).toBe(
      '/api/sync/pull?table=customers&limit=50&cursor=c1'
    );

    await expect(
      transport.push([
        {
          id: 'evento-1',
          idempotency_key: 'evento-1',
          table_name: 'customers',
          record_id: crypto.randomUUID(),
          operation: 'INSERT',
          payload: {}
        }
      ])
    ).rejects.toMatchObject({
      name: 'SyncHttpError',
      status: 409,
      code: 'SYNC_MIGRATION_REQUIRED',
      message: 'Falta aplicar la migración.'
    });
    const pushInit = fetchMock.mock.calls[1][1];
    expect(String(fetchMock.mock.calls[1][0])).toBe('/api/sync/push');
    expect(pushInit?.method).toBe('POST');
    expect(JSON.parse(String(pushInit?.body))).toMatchObject({
      operations: [{ id: 'evento-1', table_name: 'customers', operation: 'INSERT' }]
    });
  });

  it('calcula backoff exponencial acotado a 5 minutos', () => {
    expect(computeSyncBackoffMs(1)).toBe(1_000);
    expect(computeSyncBackoffMs(2)).toBe(2_000);
    expect(computeSyncBackoffMs(3)).toBe(4_000);
    expect(computeSyncBackoffMs(9)).toBe(256_000);
    expect(computeSyncBackoffMs(20)).toBe(300_000);
    expect(computeSyncBackoffMs(0)).toBe(1_000);
  });
});
