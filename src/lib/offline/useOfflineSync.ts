import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Dexie from 'dexie';
import { useAuth } from '../../context/AuthContext';
import { getOfflineDatabase, initOfflineDatabase } from './db';
import { getOutboxStatusCounts } from './repository';
import { startSyncEngine, syncNow, type SyncRunResult } from './syncEngine';
import type { OutboxStatusCounts } from './types';

const EMPTY_COUNTS: OutboxStatusCounts = { pending: 0, processing: 0, failed: 0, total: 0 };

export type SyncUiState = 'offline' | 'syncing' | 'pending' | 'error' | 'synced';

export interface OfflineSyncSnapshot {
  state: SyncUiState;
  label: string;
  counts: OutboxStatusCounts;
  isOnline: boolean;
  lastSuccessAt: string | null;
  lastError: string | null;
  syncNow: () => Promise<SyncRunResult | null>;
}

function getInitialOnline(): boolean {
  return typeof navigator === 'undefined' ? true : navigator.onLine;
}

function formatState(params: {
  isOnline: boolean;
  syncing: boolean;
  counts: OutboxStatusCounts;
  lastError: string | null;
}): { state: SyncUiState; label: string } {
  if (!params.isOnline) {
    const pending = params.counts.pending + params.counts.processing;
    return {
      state: 'offline',
      label: pending > 0 ? `Sin conexión (${pending} pendiente${pending === 1 ? '' : 's'})` : 'Sin conexión'
    };
  }
  if (params.syncing) {
    return { state: 'syncing', label: 'Sincronizando…' };
  }
  if (params.counts.failed > 0) {
    return {
      state: 'error',
      label: `${params.counts.failed} con error`
    };
  }
  const pending = params.counts.pending + params.counts.processing;
  if (pending > 0) {
    return {
      state: 'pending',
      label: `${pending} pendiente${pending === 1 ? '' : 's'}`
    };
  }
  if (params.lastError) {
    return { state: 'error', label: 'Error de sincronización' };
  }
  return { state: 'synced', label: 'Sincronizado' };
}

/**
 * Inicializa la base local del usuario activo y mantiene un motor de
 * sincronización en segundo plano. No se activa para sesiones sin usuario u
 * organización (por ejemplo tienda pública).
 */
export function useOfflineSync(): OfflineSyncSnapshot {
  const { user, activeOrganizationId, session } = useAuth();
  const [isOnline, setIsOnline] = useState<boolean>(getInitialOnline);
  const [syncing, setSyncing] = useState(false);
  const [counts, setCounts] = useState<OutboxStatusCounts>(EMPTY_COUNTS);
  const [lastSuccessAt, setLastSuccessAt] = useState<string | null>(null);
  const [lastError, setLastError] = useState<string | null>(null);
  const dbRef = useRef<ReturnType<typeof getOfflineDatabase> | null>(null);
  const mountedRef = useRef(true);
  const refreshingRef = useRef(false);

  const tenant = useMemo(() => {
    const organizationId = (activeOrganizationId || '').trim();
    const userId = String(user?.id || '').trim();
    if (!organizationId || !userId) return null;
    return { organizationId, userId };
  }, [activeOrganizationId, user?.id]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  const refreshCounts = useCallback(async () => {
    const db = dbRef.current;
    if (!db || refreshingRef.current) return;
    refreshingRef.current = true;
    try {
      const next = await getOutboxStatusCounts(db);
      if (mountedRef.current) setCounts(next);
    } catch {
      // La base local puede no estar disponible en este contexto.
    } finally {
      refreshingRef.current = false;
    }
  }, []);

  useEffect(() => {
    let stopEngine: (() => void) | null = null;
    let cancelled = false;

    async function setup() {
      dbRef.current = null;
      setCounts(EMPTY_COUNTS);
      setLastError(null);

      if (!tenant) {
        // Sin sesión activa no se abre base local.
        return;
      }

      // Si hubo cambio de tenant en el pasado, se eliminan bases huérfanas para
      // evitar residuos en equipos compartidos.
      try {
        const knownPrefix = 'frenyer_offline_v1:';
        const expected = `${knownPrefix}${encodeURIComponent(tenant.organizationId)}:${encodeURIComponent(tenant.userId)}`;
        const factory = indexedDB as IDBFactory & { databases?: () => Promise<Array<{ name?: string }>> };
        if (typeof factory.databases === 'function') {
          const databases = await factory.databases();
          const stale = databases
            .map((entry) => entry.name)
            .filter((name): name is string => typeof name === 'string' && name.startsWith(knownPrefix) && name !== expected);
          for (const name of stale) {
            try {
              await Dexie.delete(name);
            } catch {
              // Ignorar bases que no se puedan borrar.
            }
          }
        }
      } catch {
        // Algunos navegadores no soportan indexedDB.databases().
      }

      const db = await initOfflineDatabase(tenant);
      if (cancelled) return;
      dbRef.current = db;
      await refreshCounts();

      stopEngine = startSyncEngine(db, {
        intervalMs: 60_000,
        onResult: (result) => {
          if (cancelled || !mountedRef.current) return;
          if (result.ok) {
            setLastSuccessAt(result.finishedAt);
            setLastError(null);
          } else {
            setLastError(result.error || 'No se pudo completar la sincronización.');
          }
          void refreshCounts();
        },
        onSyncStateChange: (value) => {
          if (!cancelled && mountedRef.current) setSyncing(value);
        }
      });
    }

    void setup();

    return () => {
      cancelled = true;
      if (stopEngine) stopEngine();
      dbRef.current = null;
      setSyncing(false);
    };
  }, [tenant?.organizationId, tenant?.userId, refreshCounts]);

  // Refresca contadores cuando otra parte de la app toca la cola local.
  useEffect(() => {
    if (!tenant || typeof window === 'undefined') return;
    const onLocalChange = () => {
      void refreshCounts();
    };
    window.addEventListener('frenyer:offline-changed', onLocalChange);
    return () => window.removeEventListener('frenyer:offline-changed', onLocalChange);
  }, [tenant?.organizationId, tenant?.userId, refreshCounts]);

  const runSyncNow = useCallback(async (): Promise<SyncRunResult | null> => {
    const db = dbRef.current;
    if (!db) return null;
    setSyncing(true);
    try {
      const result = await syncNow(db, { includeFailed: true });
      if (result.ok) {
        setLastSuccessAt(result.finishedAt);
        setLastError(null);
      } else {
        setLastError(result.error || 'No se pudo completar la sincronización.');
      }
      await refreshCounts();
      return result;
    } finally {
      setSyncing(false);
    }
  }, [refreshCounts]);

  const { state, label } = formatState({ isOnline, syncing, counts, lastError });

  // Evita exponer estado engañoso si no hay sesión.
  if (!tenant || !session?.user) {
    return {
      state: isOnline ? 'synced' : 'offline',
      label: isOnline ? 'En línea' : 'Sin conexión',
      counts: EMPTY_COUNTS,
      isOnline,
      lastSuccessAt,
      lastError: null,
      syncNow: async () => null
    };
  }

  return {
    state,
    label,
    counts,
    isOnline,
    lastSuccessAt,
    lastError,
    syncNow: runSyncNow
  };
}
