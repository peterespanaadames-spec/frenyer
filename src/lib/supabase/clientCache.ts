import { getSessionHandle } from './api';

/**
 * Caché corta en memoria + sessionStorage para catálogos que se consultan
 * repetidamente (productos, clientes y sedes).
 *
 * - Aislada por organización y por sesión (handle de sesión del servidor).
 * - Deduplica peticiones simultáneas en vuelo.
 * - Una generación evita que una respuesta antigua repueble la caché después
 *   de una escritura que la invalidó.
 * - Solo se guardan respuestas exitosas: los errores no se cachean.
 */
export type ClientCacheResource = 'products' | 'customers' | 'branches';

export interface CacheLoadResult<T> {
  data: T;
  cacheable: boolean;
}

interface CacheEnvelope<T> {
  data: T;
  expiresAt: number;
}

interface MemoryEntry {
  data: unknown;
  expiresAt: number;
  resource: ClientCacheResource;
}

const DEFAULT_TTL_MS = 45_000;
const STORAGE_PREFIX = 'frenyer_cc_v1:';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const memory = new Map<string, MemoryEntry>();
const inflight = new Map<string, Promise<unknown>>();
let generation = 0;

function readOrgScope(): string {
  if (typeof window === 'undefined') return 'sin-org';
  try {
    const stored = window.localStorage.getItem('frenyer_org_id');
    return stored && UUID_RE.test(stored) ? stored : 'sin-org';
  } catch {
    return 'sin-org';
  }
}

function buildKey(resource: ClientCacheResource): string {
  const org = readOrgScope();
  const sid = getSessionHandle() || 'sin-sid';
  return `${STORAGE_PREFIX}${resource}:${org}:${sid}`;
}

function parseResourceFromKey(storageKey: string): string {
  const rest = storageKey.startsWith(STORAGE_PREFIX)
    ? storageKey.slice(STORAGE_PREFIX.length)
    : storageKey;
  const separator = rest.indexOf(':');
  return separator >= 0 ? rest.slice(0, separator) : rest;
}

function cloneValue<T>(value: T): T {
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(value);
    } catch {
      // Algunos valores no son clonables estructuralmente: se intenta JSON.
    }
  }
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    return value;
  }
}

function readEntry<T>(key: string): T | null {
  const now = Date.now();
  const inMemory = memory.get(key);
  if (inMemory) {
    if (inMemory.expiresAt > now) {
      return cloneValue(inMemory.data as T);
    }
    memory.delete(key);
  }

  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CacheEnvelope<T>;
    if (!parsed || typeof parsed.expiresAt !== 'number') {
      window.sessionStorage.removeItem(key);
      return null;
    }
    if (parsed.expiresAt <= now) {
      window.sessionStorage.removeItem(key);
      return null;
    }
    memory.set(key, {
      data: parsed.data,
      expiresAt: parsed.expiresAt,
      resource: parseResourceFromKey(key) as ClientCacheResource
    });
    return cloneValue(parsed.data);
  } catch {
    return null;
  }
}

function removeExpiredStorageEntries(): void {
  if (typeof window === 'undefined') return;
  try {
    const storage = window.sessionStorage;
    const now = Date.now();
    const expired: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const storageKey = storage.key(i);
      if (!storageKey || !storageKey.startsWith(STORAGE_PREFIX)) continue;
      try {
        const parsed = JSON.parse(storage.getItem(storageKey) || 'null') as CacheEnvelope<unknown> | null;
        if (!parsed || typeof parsed.expiresAt !== 'number' || parsed.expiresAt <= now) {
          expired.push(storageKey);
        }
      } catch {
        expired.push(storageKey);
      }
    }
    expired.forEach((storageKey) => storage.removeItem(storageKey));
  } catch {
    // sessionStorage no disponible: la caché en memoria sigue funcionando.
  }
}

function writeEntry<T>(key: string, resource: ClientCacheResource, data: T, expiresAt: number): void {
  memory.set(key, { data: cloneValue(data), expiresAt, resource });
  if (typeof window === 'undefined') return;
  const payload = JSON.stringify({ data, expiresAt } satisfies CacheEnvelope<T>);
  try {
    window.sessionStorage.setItem(key, payload);
  } catch {
    // Cuota llena o almacenamiento restringido: se libera espacio y se reintenta.
    removeExpiredStorageEntries();
    try {
      window.sessionStorage.setItem(key, payload);
    } catch {
      // Sin espacio: queda solo en memoria.
    }
  }
}

/**
 * Devuelve el dato cacheado o ejecuta el cargador. Si el cargador informa
 * `cacheable: false` (por ejemplo, error de red) no guarda el resultado.
 */
export async function readThroughClientCache<T>(
  resource: ClientCacheResource,
  loader: () => Promise<CacheLoadResult<T>>,
  ttlMs: number = DEFAULT_TTL_MS
): Promise<T> {
  const key = buildKey(resource);
  const cached = readEntry<T>(key);
  if (cached !== null) return cached;

  const running = inflight.get(key);
  if (running) return running as Promise<T>;

  const startGeneration = generation;
  const request = (async () => {
    const result = await loader();
    if (result.cacheable && startGeneration === generation) {
      writeEntry(key, resource, result.data, Date.now() + ttlMs);
    }
    return result.data;
  })();

  inflight.set(key, request);
  try {
    return await request;
  } finally {
    if (inflight.get(key) === request) inflight.delete(key);
  }
}

/** Invalida una o varias entradas de la caché cliente (o todas si se omite). */
export function invalidateClientCache(
  resources?: ClientCacheResource | ClientCacheResource[]
): void {
  generation += 1;
  const list = resources
    ? (Array.isArray(resources) ? resources : [resources])
    : null;
  const matches = (resource: string) => !list || (list as string[]).includes(resource);

  for (const [key, entry] of Array.from(memory.entries())) {
    if (matches(entry.resource)) memory.delete(key);
  }
  for (const key of Array.from(inflight.keys())) {
    if (matches(parseResourceFromKey(key))) inflight.delete(key);
  }

  if (typeof window === 'undefined') return;
  try {
    const storage = window.sessionStorage;
    const keysToRemove: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const storageKey = storage.key(i);
      if (!storageKey || !storageKey.startsWith(STORAGE_PREFIX)) continue;
      if (matches(parseResourceFromKey(storageKey))) keysToRemove.push(storageKey);
    }
    keysToRemove.forEach((storageKey) => storage.removeItem(storageKey));
  } catch {
    // ignore
  }
}

/** Borra toda la caché cliente (al cerrar sesión o cambiar de identidad). */
export function clearClientCache(): void {
  invalidateClientCache();
}
