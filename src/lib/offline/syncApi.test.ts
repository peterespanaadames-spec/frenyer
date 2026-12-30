import { describe, expect, it } from 'vitest';
import {
  MAX_SYNC_PUSH_BATCH,
  buildSyncPullEndpoint,
  decodeSyncCursor,
  encodeSyncCursor,
  extractSyncPushOperations,
  isMissingSyncSchemaError,
  isSyncPullTable,
  isSyncPushTable,
  isUuid,
  parseSyncPullLimit,
  validateSyncPushOperation
} from '../../../api/sync';

const ORG_ID = '11111111-1111-4111-8111-111111111111';
const RECORD_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_ORG_ID = '33333333-3333-4333-8333-333333333333';
const EVENT_ID = '44444444-4444-4444-8444-444444444444';

function validCustomerPayload(overrides: Record<string, unknown> = {}) {
  return {
    id: RECORD_ID,
    organization_id: ORG_ID,
    code: 'C-01',
    name: 'Cliente offline',
    phone: '04140000000',
    orders_count: 999,
    total_spent_usd: 12345,
    last_order_date: '2026-12-30T00:00:00.000Z',
    created_at: '2026-12-30T10:00:00.000Z',
    updated_at: '2026-12-30T10:00:00.000Z',
    deleted_at: null,
    sync_status: 'pending',
    ...overrides
  };
}

describe('protocolo de sincronización offline', () => {
  it('codifica y decodifica el cursor opaco del servidor', () => {
    const cursor = { updatedAt: '2026-12-30T15:00:00.123456+00:00', id: RECORD_ID };
    const token = encodeSyncCursor(cursor);

    expect(token).not.toContain('{');
    expect(decodeSyncCursor(token)).toEqual(cursor);
    expect(decodeSyncCursor('')).toBeNull();
    expect(decodeSyncCursor(null)).toBeNull();
    expect(decodeSyncCursor('no-es-un-cursor')).toBeNull();
    expect(decodeSyncCursor(Buffer.from('{"u":"fecha-mala","i":"x"}').toString('base64url'))).toBeNull();
    expect(
      decodeSyncCursor(
        Buffer.from(JSON.stringify({ u: '2026-12-30T15:00:00.000Z', i: 'no-uuid' })).toString(
          'base64url'
        )
      )
    ).toBeNull();
  });

  it('construye el endpoint de pull con organización, cursor y límite acotado', () => {
    const endpoint = buildSyncPullEndpoint({
      table: 'customers',
      organizationId: ORG_ID,
      cursor: { updatedAt: '2026-12-30T15:00:00.000Z', id: RECORD_ID },
      limit: 2000
    });
    const [path, rawQuery] = endpoint.split('?');
    const query = new URLSearchParams(rawQuery);

    expect(path).toBe('customers');
    expect(query.get('select')).toBe('*');
    expect(query.get('organization_id')).toBe(`eq.${ORG_ID}`);
    expect(query.get('or')).toBe(
      `(updated_at.gt.2026-12-30T15:00:00.000Z,and(updated_at.eq.2026-12-30T15:00:00.000Z,id.gt.${RECORD_ID}))`
    );
    expect(query.get('order')).toBe('updated_at.asc,id.asc');
    expect(query.get('limit')).toBe('500');

    const firstPage = new URLSearchParams(
      buildSyncPullEndpoint({ table: 'products', organizationId: ORG_ID, limit: 50 }).split('?')[1]
    );
    expect(firstPage.get('or')).toBeNull();
    expect(firstPage.get('limit')).toBe('50');

    expect(() =>
      buildSyncPullEndpoint({ table: 'sales' as never, organizationId: ORG_ID, limit: 10 })
    ).toThrow(/no permitida/);
    expect(() =>
      buildSyncPullEndpoint({ table: 'customers', organizationId: '  ', limit: 10 })
    ).toThrow(/obligatoria/);
  });

  it('normaliza el límite de pull y las tablas permitidas', () => {
    expect(parseSyncPullLimit(undefined)).toBe(200);
    expect(parseSyncPullLimit('abc')).toBe(200);
    expect(parseSyncPullLimit('0')).toBe(200);
    expect(parseSyncPullLimit('-5')).toBe(200);
    expect(parseSyncPullLimit('1')).toBe(1);
    expect(parseSyncPullLimit('9999')).toBe(500);
    expect(parseSyncPullLimit('12')).toBe(12);

    expect(isSyncPullTable('products')).toBe(true);
    expect(isSyncPullTable('bank_accounts')).toBe(true);
    expect(isSyncPullTable('sales')).toBe(false);
    expect(isSyncPushTable('customers')).toBe(true);
    expect(isSyncPushTable('payment_methods')).toBe(true);
    expect(isSyncPushTable('products')).toBe(false);
    expect(isSyncPushTable('bank_accounts')).toBe(false);
    expect(isUuid(RECORD_ID)).toBe(true);
    expect(isUuid('abc')).toBe(false);
  });

  it('acepta lote como arreglo o { operations } y rechaza formas inválidas', () => {
    expect(extractSyncPushOperations([1, 2])).toEqual([1, 2]);
    expect(extractSyncPushOperations({ operations: [1] })).toEqual([1]);
    expect(extractSyncPushOperations({})).toBeNull();
    expect(extractSyncPushOperations(null)).toBeNull();
    expect(MAX_SYNC_PUSH_BATCH).toBe(50);
  });

  it('valida INSERT de cliente y descarta campos financieros o de servidor', () => {
    const result = validateSyncPushOperation(
      {
        id: EVENT_ID,
        idempotency_key: EVENT_ID,
        table_name: 'customers',
        record_id: RECORD_ID,
        operation: 'insert',
        payload: validCustomerPayload()
      },
      ORG_ID
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.operation).toBe('INSERT');
    expect(result.value.tableName).toBe('customers');
    expect(result.value.payload).toEqual({
      code: 'C-01',
      name: 'Cliente offline',
      phone: '04140000000',
      created_at: '2026-12-30T10:00:00.000Z',
      deleted_at: null,
      id: RECORD_ID,
      organization_id: ORG_ID
    });
    expect(result.value.payload).not.toHaveProperty('updated_at');
    expect(result.value.payload).not.toHaveProperty('orders_count');
    expect(result.value.payload).not.toHaveProperty('total_spent_usd');
    expect(result.value.payload).not.toHaveProperty('sync_status');
  });

  it('en UPDATE no permite cambiar created_at ni inyectar updated_at', () => {
    const result = validateSyncPushOperation(
      {
        id: EVENT_ID,
        idempotencyKey: EVENT_ID,
        table_name: 'customers',
        record_id: RECORD_ID,
        operation: 'UPDATE',
        payload: validCustomerPayload({ name: 'Nombre nuevo' })
      },
      ORG_ID
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.payload).toMatchObject({ name: 'Nombre nuevo', id: RECORD_ID });
    expect(result.value.payload).not.toHaveProperty('created_at');
    expect(result.value.payload).not.toHaveProperty('updated_at');
  });

  it('valida DELETE lógico y solo reenvía deleted_at', () => {
    const result = validateSyncPushOperation(
      {
        id: EVENT_ID,
        idempotency_key: EVENT_ID,
        table_name: 'suppliers',
        record_id: RECORD_ID,
        operation: 'DELETE',
        payload: {
          id: RECORD_ID,
          organization_id: ORG_ID,
          name: 'No debe viajar',
          deleted_at: '2026-12-30T12:00:00.000Z',
          updated_at: '2026-12-30T12:00:00.000Z'
        }
      },
      ORG_ID
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.payload).toEqual({
      id: RECORD_ID,
      organization_id: ORG_ID,
      deleted_at: '2026-12-30T12:00:00.000Z'
    });

    const invalidDelete = validateSyncPushOperation(
      {
        id: EVENT_ID,
        idempotency_key: EVENT_ID,
        table_name: 'suppliers',
        record_id: RECORD_ID,
        operation: 'DELETE',
        payload: { id: RECORD_ID, organization_id: ORG_ID }
      },
      ORG_ID
    );
    expect(invalidDelete.ok).toBe(false);
    if (!invalidDelete.ok) expect(invalidDelete.code).toBe('SYNC_INVALID_PAYLOAD');
  });

  it('rechaza tablas transaccionales, organización ajena, payloads inválidos y tokens raros', () => {
    const base = {
      id: EVENT_ID,
      idempotency_key: EVENT_ID,
      table_name: 'customers',
      record_id: RECORD_ID,
      operation: 'INSERT',
      payload: validCustomerPayload()
    };

    const blockedTable = validateSyncPushOperation(
      { ...base, table_name: 'products' },
      ORG_ID
    );
    expect(blockedTable.ok).toBe(false);
    if (!blockedTable.ok) {
      expect(blockedTable.status).toBe(422);
      expect(blockedTable.code).toBe('SYNC_TABLE_WRITE_BLOCKED');
    }

    const unknownTable = validateSyncPushOperation({ ...base, table_name: 'sales' }, ORG_ID);
    expect(unknownTable.ok).toBe(false);
    if (!unknownTable.ok) expect(unknownTable.code).toBe('SYNC_TABLE_NOT_ALLOWED');

    const otherOrg = validateSyncPushOperation(
      { ...base, payload: validCustomerPayload({ organization_id: OTHER_ORG_ID }) },
      ORG_ID
    );
    expect(otherOrg.ok).toBe(false);
    if (!otherOrg.ok) {
      expect(otherOrg.status).toBe(403);
      expect(otherOrg.code).toBe('SYNC_ORGANIZATION_MISMATCH');
    }

    const badRecordId = validateSyncPushOperation({ ...base, record_id: 'abc' }, ORG_ID);
    expect(badRecordId.ok).toBe(false);
    if (!badRecordId.ok) expect(badRecordId.code).toBe('SYNC_INVALID_RECORD_ID');

    const mismatchedPayloadId = validateSyncPushOperation(
      { ...base, payload: validCustomerPayload({ id: RECORD_ID.replace('2', '9') }) },
      ORG_ID
    );
    expect(mismatchedPayloadId.ok).toBe(false);
    if (!mismatchedPayloadId.ok) expect(mismatchedPayloadId.code).toBe('SYNC_RECORD_ID_MISMATCH');

    const badDate = validateSyncPushOperation(
      { ...base, payload: validCustomerPayload({ updated_at: 'ayer' }) },
      ORG_ID
    );
    expect(badDate.ok).toBe(false);
    if (!badDate.ok) expect(badDate.code).toBe('SYNC_INVALID_PAYLOAD');

    const badOperation = validateSyncPushOperation({ ...base, operation: 'UPSERT' }, ORG_ID);
    expect(badOperation.ok).toBe(false);
    if (!badOperation.ok) expect(badOperation.code).toBe('SYNC_INVALID_OPERATION_TYPE');

    const weirdKey = validateSyncPushOperation(
      { ...base, idempotency_key: 'abc,organization_id.eq.otra' },
      ORG_ID
    );
    expect(weirdKey.ok).toBe(false);
    if (!weirdKey.ok) expect(weirdKey.code).toBe('SYNC_INVALID_IDEMPOTENCY_KEY');

    const missingOrg = validateSyncPushOperation(base, '');
    expect(missingOrg.ok).toBe(false);
    if (!missingOrg.ok) {
      expect(missingOrg.status).toBe(401);
      expect(missingOrg.code).toBe('SYNC_ORGANIZATION_REQUIRED');
    }
  });

  it('detecta errores de esquema pendiente de migración', () => {
    expect(isMissingSyncSchemaError('column customers.updated_at does not exist')).toBe(true);
    expect(isMissingSyncSchemaError("Could not find the 'deleted_at' column of 'customers'")).toBe(true);
    expect(
      isMissingSyncSchemaError("Could not find the table 'public.sync_push_receipts' in the schema cache")
    ).toBe(true);
    expect(isMissingSyncSchemaError('relation "public.sync_push_receipts" does not exist')).toBe(true);
    expect(isMissingSyncSchemaError('duplicate key value violates unique constraint')).toBe(false);
    expect(isMissingSyncSchemaError('')).toBe(false);
  });
});
