import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSessionHandle } from './api';
import {
  clearClientCache,
  invalidateClientCache,
  readThroughClientCache,
  type CacheLoadResult
} from './clientCache';

class MemoryStorage {
  private readonly data = new Map<string, string>();

  get length(): number {
    return this.data.size;
  }

  clear(): void {
    this.data.clear();
  }

  getItem(key: string): string | null {
    return this.data.has(key) ? this.data.get(key)! : null;
  }

  key(index: number): string | null {
    return Array.from(this.data.keys())[index] ?? null;
  }

  removeItem(key: string): void {
    this.data.delete(key);
  }

  setItem(key: string, value: string): void {
    this.data.set(key, String(value));
  }
}

let local: MemoryStorage;
let session: MemoryStorage;

beforeEach(() => {
  local = new MemoryStorage();
  session = new MemoryStorage();
  vi.stubGlobal('window', { localStorage: local, sessionStorage: session });
  local.setItem('frenyer_org_id', '11111111-1111-4111-8111-111111111111');
  setSessionHandle('sid-a');
  clearClientCache();
});

afterEach(() => {
  clearClientCache();
  setSessionHandle(null);
  vi.unstubAllGlobals();
});

describe('clientCache', () => {
  it('sirve desde caché dentro del TTL y entrega copias independientes', async () => {
    const loader = vi.fn(async () => ({
      data: [{ sku: 'A' }],
      cacheable: true
    }));

    const first = await readThroughClientCache('products', loader);
    first.push({ sku: 'B' });
    const second = await readThroughClientCache('products', loader);

    expect(loader).toHaveBeenCalledTimes(1);
    expect(second).toEqual([{ sku: 'A' }]);
  });

  it('deduplica peticiones simultáneas en vuelo', async () => {
    let resolveLoader!: (value: CacheLoadResult<string[]>) => void;
    const loader = vi.fn(
      () => new Promise<CacheLoadResult<string[]>>((resolve) => { resolveLoader = resolve; })
    );

    const first = readThroughClientCache('customers', loader);
    const second = readThroughClientCache('customers', loader);
    expect(loader).toHaveBeenCalledTimes(1);

    resolveLoader({ data: ['Cliente A'], cacheable: true });
    await expect(Promise.all([first, second])).resolves.toEqual([
      ['Cliente A'],
      ['Cliente A']
    ]);
  });

  it('invalida al escribir y evita que una respuesta obsoleta repueble la caché', async () => {
    let resolveOld!: (value: CacheLoadResult<string[]>) => void;
    const oldLoader = vi.fn(
      () => new Promise<CacheLoadResult<string[]>>((resolve) => { resolveOld = resolve; })
    );
    const oldRequest = readThroughClientCache('products', oldLoader);

    invalidateClientCache('products');

    const freshLoader = vi.fn(async () => ({ data: ['nuevo'], cacheable: true }));
    const freshRequest = readThroughClientCache('products', freshLoader);

    resolveOld({ data: ['viejo'], cacheable: true });
    await expect(oldRequest).resolves.toEqual(['viejo']);
    await expect(freshRequest).resolves.toEqual(['nuevo']);

    const cached = await readThroughClientCache('products', freshLoader);
    expect(freshLoader).toHaveBeenCalledTimes(1);
    expect(cached).toEqual(['nuevo']);
  });

  it('no cachea errores ni resultados vencidos', async () => {
    const failingLoader = vi.fn(async () => ({ data: [] as string[], cacheable: false }));
    await readThroughClientCache('branches', failingLoader);
    await readThroughClientCache('branches', failingLoader);
    expect(failingLoader).toHaveBeenCalledTimes(2);

    const expiredLoader = vi.fn(async () => ({ data: ['ok'], cacheable: true }));
    await readThroughClientCache('branches', expiredLoader, -1);
    await readThroughClientCache('branches', expiredLoader, -1);
    expect(expiredLoader).toHaveBeenCalledTimes(2);
  });

  it('aísla la caché por organización y por sesión', async () => {
    const loader = vi.fn(async () => ({ data: ['dato'], cacheable: true }));
    await readThroughClientCache('customers', loader);

    local.setItem('frenyer_org_id', '22222222-2222-4222-8222-222222222222');
    await readThroughClientCache('customers', loader);
    expect(loader).toHaveBeenCalledTimes(2);

    setSessionHandle('sid-b');
    await readThroughClientCache('customers', loader);
    expect(loader).toHaveBeenCalledTimes(3);
  });
});
