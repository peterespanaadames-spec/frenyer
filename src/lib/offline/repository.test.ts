import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  countPendingOutbox,
  deleteAllOfflineDatabases,
  deleteLocal,
  deleteOfflineDatabase,
  generateLocalId,
  getLastSyncAt,
  getLocal,
  getOfflineDatabaseName,
  getOutboxStatusCounts,
  getSyncMeta,
  initOfflineDatabase,
  listLocal,
  saveLocal,
  setLastSyncAt,
  setSyncMeta,
  updateLocal
} from './index';
import type { OfflineTenant, SyncOutboxEntry } from './types';

const UUID_V4_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function createTenant(): OfflineTenant {
  return {
    organizationId: `org-${crypto.randomUUID()}`,
    userId: `user-${crypto.randomUUID()}`
  };
}

const openedTenants: OfflineTenant[] = [];

async function freshDatabase() {
  const tenant = createTenant();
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

describe('base local offline', () => {
  it('aisla el nombre de la base por organización y usuario', () => {
    const organizationId = crypto.randomUUID();
    const userA = crypto.randomUUID();
    const userB = crypto.randomUUID();

    const a = getOfflineDatabaseName({ organizationId, userId: userA });
    const b = getOfflineDatabaseName({ organizationId, userId: userB });

    expect(a).not.toBe(b);
    expect(a).toBe(getOfflineDatabaseName({ organizationId, userId: userA }));
    expect(() => getOfflineDatabaseName({ organizationId: '', userId: userA })).toThrow(
      /organización activa/
    );
    expect(() => getOfflineDatabaseName({ organizationId, userId: '  ' })).toThrow(
      /usuario activo/
    );
  });

  it('genera UUID v4 válidos y únicos', () => {
    const first = generateLocalId();
    const second = generateLocalId();

    expect(first).toMatch(UUID_V4_RE);
    expect(second).toMatch(UUID_V4_RE);
    expect(first).not.toBe(second);
  });

  it('saveLocal crea el registro y encola INSERT en la misma transacción', async () => {
    const { db, tenant } = await freshDatabase();
    const now = '2026-12-30T10:00:00.000Z';

    const row = await saveLocal(
      db,
      'products',
      {
        sku: 'P-001',
        name: 'Harina de maíz',
        price_usd: 1.25,
        organization_id: tenant.organizationId
      },
      { now }
    );

    expect(row.id).toMatch(UUID_V4_RE);
    expect(row.organization_id).toBe(tenant.organizationId);
    expect(row.created_at).toBe(now);
    expect(row.updated_at).toBe(now);
    expect(row.deleted_at).toBeNull();
    expect(row.sync_status).toBe('pending');
    expect(row.sku).toBe('P-001');

    const events = await db.sync_outbox.toArray();
    expect(events).toHaveLength(1);

    const event = events[0] as SyncOutboxEntry;
    expect(event.seq).toBe(1);
    expect(event.id).toMatch(UUID_V4_RE);
    expect(event.idempotency_key).toBe(event.id);
    expect(event.table_name).toBe('products');
    expect(event.record_id).toBe(row.id);
    expect(event.operation).toBe('INSERT');
    expect(event.payload).toMatchObject({
      id: row.id,
      organization_id: tenant.organizationId,
      sku: 'P-001',
      name: 'Harina de maíz'
    });
    expect(event.payload).not.toHaveProperty('sync_status');
    expect(event.created_at).toBe(now);
    expect(event.retry_count).toBe(0);
    expect(event.last_error).toBeNull();
    expect(event.status).toBe('pending');
    expect(event.next_retry_at).toBeNull();

    expect(await countPendingOutbox(db)).toBe(1);
  });

  it('updateLocal y deleteLocal respetan FIFO, campos base y borrado lógico', async () => {
    const { db, tenant } = await freshDatabase();
    const t1 = '2026-12-30T10:00:00.000Z';
    const t2 = '2026-12-30T10:01:00.000Z';
    const t3 = '2026-12-30T10:02:00.000Z';

    const created = await saveLocal(
      db,
      'customers',
      { name: 'Ana Pérez', phone: '04140000000' },
      { now: t1 }
    );

    const updated = await updateLocal(
      db,
      'customers',
      created.id,
      {
        name: 'Ana María Pérez',
        phone: '04141111111',
        created_at: '1999-01-01T00:00:00.000Z'
      },
      { now: t2 }
    );

    expect(updated.id).toBe(created.id);
    expect(updated.organization_id).toBe(tenant.organizationId);
    expect(updated.created_at).toBe(t1);
    expect(updated.updated_at).toBe(t2);
    expect(updated.name).toBe('Ana María Pérez');
    expect(updated.sync_status).toBe('pending');

    const deleted = await deleteLocal(db, 'customers', created.id, { now: t3 });
    expect(deleted.deleted_at).toBe(t3);
    expect(deleted.updated_at).toBe(t3);
    expect(deleted.sync_status).toBe('pending');

    // Repetir el borrado no duplica el evento en la cola.
    const deletedAgain = await deleteLocal(db, 'customers', created.id, {
      now: '2026-12-30T10:03:00.000Z'
    });
    expect(deletedAgain.deleted_at).toBe(t3);

    const events = await db.sync_outbox.toArray();
    expect(events.map((event) => event.operation)).toEqual(['INSERT', 'UPDATE', 'DELETE']);
    expect(events.map((event) => event.seq)).toEqual([1, 2, 3]);
    expect(events.every((event) => event.table_name === 'customers')).toBe(true);
    expect(events[1].payload).toMatchObject({
      id: created.id,
      name: 'Ana María Pérez',
      created_at: t1,
      updated_at: t2
    });
    expect(events[2].operation).toBe('DELETE');
    expect(events[2].payload).toMatchObject({
      id: created.id,
      deleted_at: t3,
      updated_at: t3
    });
    expect(events[2].payload).not.toHaveProperty('sync_status');

    await expect(
      updateLocal(db, 'customers', created.id, { name: 'No debe actualizarse' })
    ).rejects.toThrow(/eliminado localmente/);

    expect(await getLocal(db, 'customers', created.id)).toMatchObject({
      id: created.id,
      deleted_at: t3
    });
    expect(await listLocal(db, 'customers')).toHaveLength(0);
    expect(await listLocal(db, 'customers', { includeDeleted: true })).toHaveLength(1);
  });

  it('impide escribir registros de otra organización o tablas transaccionales', async () => {
    const { db } = await freshDatabase();

    await expect(
      saveLocal(db, 'suppliers', {
        name: 'Proveedor ajeno',
        organization_id: crypto.randomUUID()
      })
    ).rejects.toThrow(/otra organización/);

    await expect(
      saveLocal(db, 'sales' as never, { total_usd: 10 })
    ).rejects.toThrow(/no está habilitada/);

    await expect(
      updateLocal(db, 'suppliers', crypto.randomUUID(), { name: 'Inexistente' })
    ).rejects.toThrow(/No existe el registro local/);
    await expect(
      deleteLocal(db, 'suppliers', crypto.randomUUID())
    ).rejects.toThrow(/No existe el registro local/);

    expect(await db.suppliers.count()).toBe(0);
    expect(await db.sync_outbox.count()).toBe(0);
  });

  it('updateLocal no permite cambiar id, organización ni reutilizar un id existente', async () => {
    const { db, tenant } = await freshDatabase();
    const row = await saveLocal(db, 'branches', { name: 'Sede Centro', code: 'C01' });

    await expect(
      updateLocal(db, 'branches', row.id, { id: crypto.randomUUID() }, { now: '2026-12-30T11:00:00.000Z' })
    ).rejects.toThrow(/cambiar el id/);
    await expect(
      updateLocal(db, 'branches', row.id, { organization_id: crypto.randomUUID() })
    ).rejects.toThrow(/otra organización/);
    await expect(
      saveLocal(db, 'branches', { name: 'Duplicada' }, { id: row.id })
    ).rejects.toThrow(/Ya existe un registro local/);

    const updated = await updateLocal(db, 'branches', row.id, {
      name: 'Sede Principal',
      location: undefined
    });
    expect(updated.id).toBe(row.id);
    expect(updated.organization_id).toBe(tenant.organizationId);
    expect(updated.name).toBe('Sede Principal');
    expect(await db.sync_outbox.count()).toBe(2);
  });

  it('guarda el cursor last_sync_at por tabla y metadatos en sync_meta', async () => {
    const { db } = await freshDatabase();
    const cursorProducts = '2026-12-30T15:00:00.000Z';
    const cursorCustomers = '2026-12-30T15:05:00.000Z';

    expect(await getLastSyncAt(db, 'products')).toBeNull();
    await setLastSyncAt(db, 'products', cursorProducts, '2026-12-30T15:00:01.000Z');
    await setLastSyncAt(db, 'customers', cursorCustomers, '2026-12-30T15:05:01.000Z');

    expect(await getLastSyncAt(db, 'products')).toBe(cursorProducts);
    expect(await getLastSyncAt(db, 'customers')).toBe(cursorCustomers);
    expect(await getLastSyncAt(db, 'suppliers')).toBeNull();

    await setSyncMeta(db, 'device_label', 'Caja 1', '2026-12-30T15:06:00.000Z');
    expect(await getSyncMeta(db, 'device_label')).toBe('Caja 1');
    await setSyncMeta(db, 'device_label', 'Caja 2', '2026-12-30T15:07:00.000Z');
    expect(await getSyncMeta(db, 'device_label')).toBe('Caja 2');
    expect(await db.sync_meta.get('device_label')).toMatchObject({
      key: 'device_label',
      value: 'Caja 2',
      updated_at: '2026-12-30T15:07:00.000Z'
    });

    await expect(getSyncMeta(db, '   ')).rejects.toThrow(/no puede estar vacía/);
  });

  it('soporta todas las tablas de catálogo y reporta el estado de la cola', async () => {
    const { db } = await freshDatabase();

    const savedIds = await Promise.all([
      saveLocal(db, 'products', { sku: 'SKU-1', name: 'Producto' }),
      saveLocal(db, 'customers', { name: 'Cliente' }),
      saveLocal(db, 'suppliers', { name: 'Proveedor' }),
      saveLocal(db, 'bank_accounts', { bank_name: 'Banco', currency: 'VES' }),
      saveLocal(db, 'payment_methods', { name: 'Efectivo', currency: 'VES' }),
      saveLocal(db, 'branches', { name: 'Sede', code: 'S1' })
    ]);

    expect(savedIds).toHaveLength(6);
    expect(await db.sync_outbox.count()).toBe(6);
    expect(await getOutboxStatusCounts(db)).toEqual({
      pending: 6,
      processing: 0,
      failed: 0,
      total: 6
    });

    const [first, second] = await db.sync_outbox.orderBy('seq').toArray();
    await db.sync_outbox.update(first.seq as number, { status: 'failed', last_error: 'Error de prueba' });
    await db.sync_outbox.update(second.seq as number, { status: 'processing' });

    expect(await countPendingOutbox(db)).toBe(4);
    expect(await getOutboxStatusCounts(db)).toEqual({
      pending: 4,
      processing: 1,
      failed: 1,
      total: 6
    });
  });

  it('separa los datos de dos usuarios aunque compartan organización', async () => {
    const organizationId = `org-${crypto.randomUUID()}`;
    const tenantA: OfflineTenant = { organizationId, userId: `user-${crypto.randomUUID()}` };
    const tenantB: OfflineTenant = { organizationId, userId: `user-${crypto.randomUUID()}` };
    openedTenants.push(tenantA, tenantB);

    const dbA = await initOfflineDatabase(tenantA);
    const dbB = await initOfflineDatabase(tenantB);
    const row = await saveLocal(dbA, 'products', { sku: 'A-1', name: 'Solo usuario A' });

    expect(await listLocal(dbA, 'products')).toHaveLength(1);
    expect(await listLocal(dbB, 'products')).toHaveLength(0);
    expect(await dbB.sync_outbox.count()).toBe(0);

    await deleteOfflineDatabase(tenantA);
    expect(await listLocal(dbB, 'products')).toHaveLength(0);
    await saveLocal(dbB, 'products', { sku: 'B-1', name: 'Solo usuario B' });
    expect(await dbB.products.get(row.id)).toBeUndefined();
  });

  it('deleteAllOfflineDatabases elimina todas las bases locales de Frenyer', async () => {
    const tenantA = createTenant();
    const tenantB = createTenant();
    const dbA = await initOfflineDatabase(tenantA);
    const dbB = await initOfflineDatabase(tenantB);
    await saveLocal(dbA, 'products', { sku: 'A-1', name: 'A' });
    await saveLocal(dbB, 'customers', { name: 'B' });

    const deletedNames = await deleteAllOfflineDatabases();
    expect(deletedNames.length).toBeGreaterThanOrEqual(2);

    const reopenedA = await initOfflineDatabase(tenantA);
    const reopenedB = await initOfflineDatabase(tenantB);
    expect(await reopenedA.products.count()).toBe(0);
    expect(await reopenedB.customers.count()).toBe(0);
  });
});
