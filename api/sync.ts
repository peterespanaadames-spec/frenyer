/**
 * Helpers puros del protocolo de sincronización offline (/api/sync/*).
 *
 * La app nunca habla directo con Supabase: el backend valida la sesión y la
 * organización, y estas funciones concentran validación, cursor y armado de
 * consultas para que sean comprobables con pruebas unitarias.
 */

export const SYNC_PULL_TABLES = [
  'products',
  'customers',
  'suppliers',
  'bank_accounts',
  'payment_methods',
  'branches'
] as const;

export type SyncPullTable = (typeof SYNC_PULL_TABLES)[number];

export const SYNC_PUSH_TABLES = ['customers', 'suppliers', 'branches', 'payment_methods'] as const;

export type SyncPushTable = (typeof SYNC_PUSH_TABLES)[number];

export type SyncOperation = 'INSERT' | 'UPDATE' | 'DELETE';

export const SYNC_COMMAND_TYPES = ['sale.create'] as const;
export type SyncCommandType = (typeof SYNC_COMMAND_TYPES)[number];

export interface SyncCommandOperation {
  id: string;
  idempotencyKey: string;
  commandType: SyncCommandType;
  payload: Record<string, unknown>;
  localReference?: string | null;
}

export type SyncCommandValidationResult =
  | { ok: true; value: SyncCommandOperation }
  | { ok: false; status: number; code: string; error: string };

export interface SyncCursor {
  updatedAt: string;
  id: string;
}

export interface SyncPushOperation {
  id: string;
  idempotencyKey: string;
  tableName: SyncPushTable;
  recordId: string;
  operation: SyncOperation;
  payload: Record<string, unknown>;
}

export type SyncPushValidationResult =
  | { ok: true; value: SyncPushOperation }
  | { ok: false; status: number; code: string; error: string };

export const MAX_SYNC_PUSH_BATCH = 50;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_OPERATION_TOKEN_RE = /^[A-Za-z0-9._:-]{1,200}$/;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value.trim());
}

export function extractSyncPushOperations(body: unknown): unknown[] | null {
  if (Array.isArray(body)) return body;
  if (!body || typeof body !== 'object') return null;
  const operations = (body as { operations?: unknown }).operations;
  return Array.isArray(operations) ? operations : null;
}

/**
 * Columnas que un dispositivo puede escribir por catálogo. Se excluyen campos
 * financieros o calculados por el servidor (stock, saldos, contadores, etc.).
 */
const PUSH_WRITABLE_FIELDS: Record<SyncPushTable, readonly string[]> = {
  customers: [
    'name',
    'code',
    'doc_type',
    'doc_number',
    'phone',
    'email',
    'credit_limit',
    'address',
    'status',
    'created_at',
    'updated_at',
    'deleted_at'
  ],
  suppliers: [
    'name',
    'code',
    'doc_type',
    'doc_number',
    'address',
    'status',
    'created_at',
    'updated_at',
    'deleted_at'
  ],
  branches: [
    'name',
    'code',
    'address',
    'phone',
    'status',
    'is_active',
    'cash_registers',
    'created_at',
    'updated_at',
    'deleted_at'
  ],
  payment_methods: [
    'name',
    'currency',
    'type',
    'bank_account_id',
    'code',
    'created_at',
    'updated_at',
    'deleted_at'
  ]
};

export function isSyncPullTable(value: string): value is SyncPullTable {
  return (SYNC_PULL_TABLES as readonly string[]).includes(value);
}

export function isSyncPushTable(value: string): value is SyncPushTable {
  return (SYNC_PUSH_TABLES as readonly string[]).includes(value);
}

export function isSyncCommandType(value: string): value is SyncCommandType {
  return (SYNC_COMMAND_TYPES as readonly string[]).includes(value);
}

export function encodeSyncCursor(cursor: SyncCursor): string {
  const payload = JSON.stringify({ u: cursor.updatedAt, i: cursor.id });
  return Buffer.from(payload, 'utf8').toString('base64url');
}

export function decodeSyncCursor(token: string | null | undefined): SyncCursor | null {
  if (typeof token !== 'string') return null;
  const clean = token.trim();
  if (!clean || clean.length > 512) return null;
  try {
    const raw = Buffer.from(clean, 'base64url').toString('utf8');
    const parsed = JSON.parse(raw) as { u?: unknown; i?: unknown };
    if (typeof parsed?.u !== 'string' || typeof parsed?.i !== 'string') return null;
    if (!Number.isFinite(Date.parse(parsed.u))) return null;
    if (!UUID_RE.test(parsed.i)) return null;
    return { updatedAt: parsed.u, id: parsed.i };
  } catch {
    return null;
  }
}

export function parseSyncPullLimit(value: unknown): number {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return 200;
  return Math.min(500, Math.max(1, parsed));
}

export function buildSyncPullEndpoint(params: {
  table: SyncPullTable;
  organizationId: string;
  cursor?: SyncCursor | null;
  limit: number;
}): string {
  if (!isSyncPullTable(params.table)) {
    throw new Error(`Tabla de sincronización no permitida: ${String(params.table)}`);
  }
  const organizationId = String(params.organizationId || '').trim();
  if (!organizationId) {
    throw new Error('La organización es obligatoria para sincronizar.');
  }
  const limit = Math.min(500, Math.max(1, Math.trunc(Number(params.limit) || 200)));
  const search = new URLSearchParams();
  search.set('select', '*');
  search.set('organization_id', `eq.${organizationId}`);
  if (params.cursor) {
    search.set(
      'or',
      `(updated_at.gt.${params.cursor.updatedAt},and(updated_at.eq.${params.cursor.updatedAt},id.gt.${params.cursor.id}))`
    );
  }
  search.set('order', 'updated_at.asc,id.asc');
  search.set('limit', String(limit));
  return `${params.table}?${search.toString()}`;
}

function isValidDateString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && Number.isFinite(Date.parse(value));
}

export function validateSyncPushOperation(
  raw: unknown,
  organizationId: string
): SyncPushValidationResult {
  const orgId = String(organizationId || '').trim();
  if (!orgId) {
    return {
      ok: false,
      status: 401,
      code: 'SYNC_ORGANIZATION_REQUIRED',
      error: 'La sesión no tiene una organización activa.'
    };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      ok: false,
      status: 400,
      code: 'SYNC_INVALID_OPERATION',
      error: 'La operación de sincronización no es válida.'
    };
  }
  const input = raw as Record<string, unknown>;
  const id = typeof input.id === 'string' ? input.id.trim() : '';
  const idempotencyKey =
    typeof input.idempotency_key === 'string'
      ? input.idempotency_key.trim()
      : typeof input.idempotencyKey === 'string'
        ? input.idempotencyKey.trim()
        : '';
  if (!SAFE_OPERATION_TOKEN_RE.test(id)) {
    return { ok: false, status: 400, code: 'SYNC_INVALID_ID', error: 'Falta el id del evento de sincronización o no es válido.' };
  }
  if (!SAFE_OPERATION_TOKEN_RE.test(idempotencyKey)) {
    return { ok: false, status: 400, code: 'SYNC_INVALID_IDEMPOTENCY_KEY', error: 'Falta la clave de idempotencia o no es válida.' };
  }

  const tableName = typeof input.table_name === 'string' ? input.table_name.trim() : '';
  if (!isSyncPullTable(tableName)) {
    return {
      ok: false,
      status: 400,
      code: 'SYNC_TABLE_NOT_ALLOWED',
      error: 'La tabla no pertenece al catálogo sincronizable.'
    };
  }
  if (!isSyncPushTable(tableName)) {
    return {
      ok: false,
      status: 422,
      code: 'SYNC_TABLE_WRITE_BLOCKED',
      error: 'La escritura offline de esta tabla no está habilitada.'
    };
  }

  const operation = typeof input.operation === 'string' ? input.operation.trim().toUpperCase() : '';
  if (operation !== 'INSERT' && operation !== 'UPDATE' && operation !== 'DELETE') {
    return {
      ok: false,
      status: 400,
      code: 'SYNC_INVALID_OPERATION_TYPE',
      error: 'La operación debe ser INSERT, UPDATE o DELETE.'
    };
  }

  const recordId = typeof input.record_id === 'string' ? input.record_id.trim() : '';
  if (!UUID_RE.test(recordId)) {
    return { ok: false, status: 400, code: 'SYNC_INVALID_RECORD_ID', error: 'El id del registro no es un UUID válido.' };
  }

  if (!input.payload || typeof input.payload !== 'object' || Array.isArray(input.payload)) {
    return { ok: false, status: 400, code: 'SYNC_INVALID_PAYLOAD', error: 'El payload de la operación no es válido.' };
  }
  const payload = input.payload as Record<string, unknown>;

  if (typeof payload.id === 'string' && payload.id.trim() && payload.id.trim() !== recordId) {
    return {
      ok: false,
      status: 400,
      code: 'SYNC_RECORD_ID_MISMATCH',
      error: 'El id del payload no coincide con el registro.'
    };
  }
  if (
    typeof payload.organization_id === 'string' &&
    payload.organization_id.trim() &&
    payload.organization_id.trim() !== orgId
  ) {
    return {
      ok: false,
      status: 403,
      code: 'SYNC_ORGANIZATION_MISMATCH',
      error: 'No se puede sincronizar un registro de otra organización.'
    };
  }

  // `updated_at` siempre lo fija el servidor (default now() en INSERT y
  // trigger en UPDATE/DELETE): nunca se acepta la hora del cliente porque un
  // reloj adelantado dejaría el cursor de pull por delante de cambios reales.
  if (operation === 'DELETE') {
    if (!isValidDateString(payload.deleted_at)) {
      return {
        ok: false,
        status: 400,
        code: 'SYNC_INVALID_PAYLOAD',
        error: 'El borrado lógico requiere deleted_at válido.'
      };
    }
    return {
      ok: true,
      value: {
        id,
        idempotencyKey,
        tableName,
        recordId,
        operation: 'DELETE',
        payload: {
          id: recordId,
          organization_id: orgId,
          deleted_at: payload.deleted_at
        }
      }
    };
  }

  if (!isValidDateString(payload.updated_at)) {
    return {
      ok: false,
      status: 400,
      code: 'SYNC_INVALID_PAYLOAD',
      error: 'La operación requiere updated_at válido.'
    };
  }

  const sanitized: Record<string, unknown> = {};
  for (const field of PUSH_WRITABLE_FIELDS[tableName]) {
    if (field === 'updated_at') continue;
    if (operation === 'UPDATE' && field === 'created_at') continue;
    if (Object.prototype.hasOwnProperty.call(payload, field) && payload[field] !== undefined) {
      sanitized[field] = payload[field];
    }
  }
  if ('deleted_at' in sanitized && sanitized.deleted_at !== null && !isValidDateString(sanitized.deleted_at)) {
    return {
      ok: false,
      status: 400,
      code: 'SYNC_INVALID_PAYLOAD',
      error: 'deleted_at debe ser una fecha válida o null.'
    };
  }
  sanitized.id = recordId;
  sanitized.organization_id = orgId;

  return {
    ok: true,
    value: {
      id,
      idempotencyKey,
      tableName,
      recordId,
      operation,
      payload: sanitized
    }
  };
}

export function isMissingSyncColumnError(message?: string | null): boolean {
  const text = String(message || '');
  return (
    /Could not find the '(updated_at|deleted_at)' column/i.test(text) ||
    /column\s+[a-z0-9_.]*\.(updated_at|deleted_at)\s+does not exist/i.test(text)
  );
}

export function isMissingSyncSchemaError(message?: string | null): boolean {
  if (isMissingSyncColumnError(message)) return true;
  const text = String(message || '');
  if (/sync_push_receipts|sync_command_receipts/i.test(text) && /(does not exist|could not find|schema cache)/i.test(text)) {
    return true;
  }
  return /relation\s+"?public\.(sync_push_receipts|sync_command_receipts)"?\s+does not exist/i.test(text);
}

export function validateSyncCommandOperation(
  raw: unknown,
  organizationId: string
): SyncCommandValidationResult {
  const orgId = String(organizationId || '').trim();
  if (!orgId) {
    return { ok: false, status: 401, code: 'SYNC_ORGANIZATION_REQUIRED', error: 'La sesión no tiene una organización activa.' };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, status: 400, code: 'SYNC_INVALID_OPERATION', error: 'La operación de sincronización no es válida.' };
  }
  const input = raw as Record<string, unknown>;
  const id = typeof input.id === 'string' ? input.id.trim() : '';
  const idempotencyKey = typeof input.idempotency_key === 'string'
    ? input.idempotency_key.trim()
    : typeof input.idempotencyKey === 'string' ? input.idempotencyKey.trim() : '';
  if (!SAFE_OPERATION_TOKEN_RE.test(id)) {
    return { ok: false, status: 400, code: 'SYNC_INVALID_ID', error: 'Falta el id del evento de sincronización o no es válido.' };
  }
  if (!SAFE_OPERATION_TOKEN_RE.test(idempotencyKey)) {
    return { ok: false, status: 400, code: 'SYNC_INVALID_IDEMPOTENCY_KEY', error: 'Falta la clave de idempotencia o no es válida.' };
  }
  const commandType = typeof input.command_type === 'string' ? input.command_type.trim() : '';
  if (!isSyncCommandType(commandType)) {
    return { ok: false, status: 400, code: 'SYNC_COMMAND_NOT_ALLOWED', error: 'El comando offline no está habilitado.' };
  }
  if (!input.payload || typeof input.payload !== 'object' || Array.isArray(input.payload)) {
    return { ok: false, status: 400, code: 'SYNC_INVALID_PAYLOAD', error: 'El payload del comando no es válido.' };
  }
  const localReference = typeof input.local_reference === 'string' ? input.local_reference.trim().slice(0, 120) : null;
  return {
    ok: true,
    value: { id, idempotencyKey, commandType, payload: input.payload as Record<string, unknown>, localReference }
  };
}
