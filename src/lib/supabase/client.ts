import type { SupabaseClient } from '@supabase/supabase-js';

const DEFAULT_SUPABASE_URL = 'https://knyqrwpaksawuxoqcayu.supabase.co';

/**
 * El navegador NUNCA recibe una credencial de Supabase.
 * Toda la comunicacion con la base de datos pasa por el servidor (/api/*),
 * que resuelve las claves, valida la sesion y aplica las RLS.
 *
 * El cliente de Supabase que se crea aqui es inerte: se conserva unicamente
 * porque algunos modulos lo usan para detectar capacidades, no para leer datos.
 */
export const hasBrowserSupabaseClient = false;

/** Estado informado por el servidor. Se actualiza con refreshSupabaseStatus(). */
export let isSupabaseConfigured = false;
let SUPABASE_URL = DEFAULT_SUPABASE_URL;

export interface SupabaseServerStatus {
  supabaseConfigured: boolean;
  supabaseConnected: boolean;
  missingTables: string[];
  supabaseUrl: string;
  localAccessEnabled: boolean;
  credentialsSource: string;
}

let supabaseServerStatus: SupabaseServerStatus = {
  supabaseConfigured: false,
  supabaseConnected: false,
  missingTables: [],
  supabaseUrl: '',
  localAccessEnabled: false,
  credentialsSource: 'desconocida'
};

const INERT_CLIENT_ERROR = {
  message: 'El cliente Supabase del navegador es inerte; usa el proxy /api/*',
  details: '',
  hint: '',
  code: 'INERT_CLIENT'
};

const INERT_CLIENT_RESULT = { data: null, error: INERT_CLIENT_ERROR } as const;

/**
 * Constructor de consultas inerte compatible con la API encadenable de
 * Supabase. No importa `@supabase/supabase-js` en el navegador (ahorra ~55 KB
 * gzip en el bundle inicial); cualquier consulta directa se resuelve al
 * instante con un error controlado y los flujos usan el proxy `/api/*`.
 */
function createInertQueryBuilder(): any {
  const resolved = Promise.resolve(INERT_CLIENT_RESULT);
  const builder: any = {
    then: (onFulfilled?: any, onRejected?: any) => resolved.then(onFulfilled, onRejected),
    catch: (onRejected?: any) => resolved.catch(onRejected),
    finally: (onFinally?: any) => resolved.finally(onFinally)
  };
  const chainMethods = [
    'select',
    'insert',
    'update',
    'upsert',
    'delete',
    'eq',
    'neq',
    'gt',
    'gte',
    'lt',
    'lte',
    'like',
    'ilike',
    'is',
    'in',
    'contains',
    'containedBy',
    'overlaps',
    'textSearch',
    'range',
    'order',
    'limit',
    'filter',
    'match',
    'not',
    'or',
    'and',
    'single',
    'maybeSingle',
    'returns',
    'overrideTypes'
  ];
  for (const method of chainMethods) {
    builder[method] = () => builder;
  }
  return builder;
}

function createInertChannel(): any {
  const channel: any = {};
  const chain = () => channel;
  channel.on = chain;
  channel.subscribe = chain;
  channel.unsubscribe = () => Promise.resolve('ok');
  channel.send = () => Promise.resolve('ok');
  channel.track = () => Promise.resolve('ok');
  channel.untrack = () => Promise.resolve('ok');
  return channel;
}

function createInertSupabaseInstance(_url: string): SupabaseClient {
  const inert = {
    from: () => createInertQueryBuilder(),
    rpc: () => createInertQueryBuilder(),
    schema: () => inert,
    channel: () => createInertChannel(),
    removeChannel: () => Promise.resolve('ok'),
    removeAllChannels: () => Promise.resolve([]),
    getChannels: () => [],
    auth: {
      getSession: () => Promise.resolve({ data: { session: null }, error: null }),
      getUser: () => Promise.resolve({ data: { user: null }, error: null }),
      signOut: () => Promise.resolve({ error: null })
    },
    storage: {
      from: () => ({}),
      listBuckets: () => Promise.resolve({ data: [], error: null })
    }
  };
  return inert as unknown as SupabaseClient;
}

export let supabase: SupabaseClient = createInertSupabaseInstance(SUPABASE_URL);

/**
 * Consulta al servidor el estado de la conexion con Supabase.
 * No devuelve claves: solo informacion de estado.
 */
export async function refreshSupabaseStatus(): Promise<SupabaseServerStatus> {
  try {
    const res = await fetch('/api/auth/mode', { credentials: 'include' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    const data = json?.data as SupabaseServerStatus | undefined;
    if (!data) throw new Error('Respuesta sin estado');

    supabaseServerStatus = data;
    isSupabaseConfigured = Boolean(data.supabaseConfigured && data.supabaseConnected);
    SUPABASE_URL = data.supabaseUrl || DEFAULT_SUPABASE_URL;

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('frenyer:supabase-status', { detail: supabaseServerStatus }));
    }

    return supabaseServerStatus;
  } catch {
    supabaseServerStatus = {
      supabaseConfigured: false,
      supabaseConnected: false,
      missingTables: [],
      supabaseUrl: '',
      localAccessEnabled: false,
      credentialsSource: 'sin conexion'
    };
    isSupabaseConfigured = false;
    return supabaseServerStatus;
  }
}


