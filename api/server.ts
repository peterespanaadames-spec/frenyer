import dns from 'node:dns';
dns.setDefaultResultOrder('ipv4first');

import crypto from 'node:crypto';
import express from 'express';
import cors from 'cors';
import path from 'path';
import { fileURLToPath } from 'url';
import https from 'node:https';
import fs from 'node:fs';
import type { Request, Response, NextFunction } from 'express';
import { createClient } from '@supabase/supabase-js';
// Extensión explícita: en Vercel el builder compila cada .ts a .js sin
// reescribir los specifiers relativos y Node ESM exige la extensión real.
import { bcvTrustedCas } from './bcvCa.js';
import {
  caracasDateKey,
  computeBankAmountForCurrency,
  computeBankTransferTargetAmount,
  computePaymentAmounts,
  isManualRateActiveToday,
  isUsableRate,
  roundMoney,
  roundRate,
  selectOrgAppliedRate,
  type ManualRateOverride
} from './rates.js';
import {
  MAX_SYNC_PUSH_BATCH,
  buildSyncPullEndpoint,
  decodeSyncCursor,
  encodeSyncCursor,
  extractSyncPushOperations,
  isMissingSyncSchemaError,
  isSyncPullTable,
  isUuid,
  parseSyncPullLimit,
  validateSyncCommandOperation,
  validateSyncPushOperation,
  type SyncCommandOperation,
  type SyncCursor,
  type SyncPushOperation
} from './sync.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.set('trust proxy', 1);
// CORS: solo orígenes conocidos de la app (antes se reflejaba cualquiera con
// credenciales). La app se sirve del mismo origen, así que la lista solo cubre
// desarrollo y despliegues separados: FRENYER_ALLOWED_ORIGINS (separados por coma).
const allowedCorsOrigins = new Set(
  [
    ...String(process.env.FRENYER_ALLOWED_ORIGINS || '')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    'http://localhost:5173',
    'http://127.0.0.1:5173'
  ]
);
app.use(cors({
  origin: (origin, callback) => {
    // Sin cabecera Origin (mismo origen, curl, apps nativas) no hay decisión CORS.
    if (!origin) return callback(null, false);
    callback(null, allowedCorsOrigins.has(origin));
  },
  credentials: true
}));
app.use(express.json({ limit: '15mb' }));
app.use(express.urlencoded({ extended: true, limit: '15mb' }));

const PORT = 3000;

/**
 * Carpeta de respaldo local.
 * En Vercel el disco del proyecto es de solo lectura: se usa /tmp (efímero)
 * y la fuente de verdad pasa a ser Supabase vía variables de entorno.
 */
const DATA_DIR = process.env.VERCEL
  ? path.join('/tmp', 'frenyer-data')
  : path.resolve(process.cwd(), 'data');
try {
  fs.mkdirSync(DATA_DIR, { recursive: true });
} catch (err) {
  console.warn('No se pudo preparar la carpeta de datos locales:', err);
}

/** Resuelve las rutas del respaldo local respetando DATA_DIR. */
function dataPath(...parts: Array<string>): string {
  return path.resolve(DATA_DIR, ...parts);
}

// Helper to determine if a value is a valid Supabase URL / Key
function isRealSupabaseUrl(url?: string): boolean {
  if (!url) return false;
  const clean = url.trim().toLowerCase();
  return (
    /^https?:\/\//i.test(clean) &&
    !clean.includes('your-project') &&
    !clean.includes('example.com')
  );
}

function isRealSupabaseKey(key?: string): boolean {
  if (!key) return false;
  const clean = key.trim().toLowerCase();
  return (
    clean.length > 20 &&
    !clean.includes('your-supabase') &&
    !clean.includes('configure_supabase') &&
    !clean.includes('configure-supabase')
  );
}

// Read local .env.local if present
function readEnvDotFile(fileName: string): Record<string, string> {
  const envPath = path.resolve(process.cwd(), fileName);
  if (!fs.existsSync(envPath)) return {};
  try {
    const content = fs.readFileSync(envPath, 'utf-8');
    const lines = content.split('\n');
    const result: Record<string, string> = {};
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const idx = trimmed.indexOf('=');
      if (idx > 0) {
        const k = trimmed.slice(0, idx).trim();
        const v = trimmed.slice(idx + 1).trim().replace(/^['"]|['"]$/g, '');
        result[k] = v;
      }
    }
    return result;
  } catch {
    return {};
  }
}

// Sustituye a loadEnv (evita depender de vite en producción/serverless)
const loadedEnv = {
  ...readEnvDotFile('.env'),
  ...readEnvDotFile('.env.local'),
  ...readEnvDotFile('.env.development'),
  ...readEnvDotFile('.env.production')
};
const localEnvFile = readEnvDotFile('.env.local');

const DEFAULT_SUPABASE_URL = 'https://knyqrwpaksawuxoqcayu.supabase.co';

/**
 * Credenciales de Supabase resueltas SOLO en el servidor.
 * Nunca se envian al navegador: el cliente consulta el estado via /api/supabase/status.
 */
interface SupabaseCredentials {
  url: string;
  anonKey: string;
  serviceRoleKey: string;
}

function readCredentialsFile(): Partial<SupabaseCredentials> | null {
  const filePath = path.resolve(DATA_DIR, 'supabase-credentials.json');
  if (!fs.existsSync(filePath)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    return {
      url: String(raw.url || '').trim(),
      anonKey: String(raw.anonKey || raw.anon_key || '').trim(),
      serviceRoleKey: String(raw.serviceRoleKey || raw.service_role_key || '').trim()
    };
  } catch (err) {
    console.warn('No se pudo leer data/supabase-credentials.json:', err);
    return null;
  }
}

const credentialsFile = readCredentialsFile();

function pickFirstRealUrl(candidates: Array<string | undefined>, fallback: string): { value: string; source: string } {
  const labels = [
    'data/supabase-credentials.json',
    'variable de entorno',
    '.env.local',
    'archivo .env',
    'variable de entorno',
    '.env.local',
    'configuracion heredada VITE_'
  ];
  for (let i = 0; i < candidates.length; i++) {
    if (isRealSupabaseUrl(candidates[i])) {
      return { value: candidates[i]!.trim(), source: labels[i] || 'servidor' };
    }
  }
  return { value: fallback, source: 'valor por defecto' };
}

function pickFirstRealKey(candidates: Array<string | undefined>): { value: string; source: string } {
  const labels = [
    'data/supabase-credentials.json',
    'variable de entorno',
    '.env.local',
    'archivo .env',
    'variable de entorno',
    '.env.local',
    'configuracion heredada VITE_'
  ];
  for (let i = 0; i < candidates.length; i++) {
    if (isRealSupabaseKey(candidates[i])) {
      return { value: candidates[i]!.trim(), source: labels[i] || 'servidor' };
    }
  }
  return { value: '', source: 'no configurada' };
}

const resolvedUrl = pickFirstRealUrl(
  [
    credentialsFile?.url,
    process.env.SUPABASE_URL,
    localEnvFile.SUPABASE_URL,
    loadedEnv.SUPABASE_URL,
    process.env.VITE_SUPABASE_URL,
    localEnvFile.VITE_SUPABASE_URL,
    loadedEnv.VITE_SUPABASE_URL
  ],
  DEFAULT_SUPABASE_URL
);

const resolvedKey = pickFirstRealKey([
  credentialsFile?.anonKey,
  process.env.SUPABASE_ANON_KEY,
  localEnvFile.SUPABASE_ANON_KEY,
  loadedEnv.SUPABASE_ANON_KEY,
  process.env.VITE_SUPABASE_ANON_KEY,
  localEnvFile.VITE_SUPABASE_ANON_KEY,
  loadedEnv.VITE_SUPABASE_ANON_KEY
]);

const resolvedServiceRoleKey = pickFirstRealKey([
  credentialsFile?.serviceRoleKey,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  localEnvFile.SUPABASE_SERVICE_ROLE_KEY,
  loadedEnv.SUPABASE_SERVICE_ROLE_KEY
]);

let SUPABASE_URL = resolvedUrl.value;
let SUPABASE_ANON_KEY = resolvedKey.value;
const SUPABASE_SERVICE_ROLE_KEY = resolvedServiceRoleKey.value;
const SUPABASE_CREDENTIALS_SOURCE = resolvedKey.source;

let isSupabaseConfigured = isRealSupabaseUrl(SUPABASE_URL) && isRealSupabaseKey(SUPABASE_ANON_KEY);
const FALLBACK_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.e30.placeholder';
// El servidor es el unico que habla con la base: usa la clave de servicio
// (bypassa RLS). La anon queda solo para el flujo de autenticacion.
let supabaseServer = createClient(
  SUPABASE_URL || DEFAULT_SUPABASE_URL,
  isSupabaseConfigured
    ? (SUPABASE_SERVICE_ROLE_KEY || SUPABASE_ANON_KEY)
    : FALLBACK_ANON_KEY,
  { auth: { persistSession: false, autoRefreshToken: false } }
);

// Cliente administrativo: solo para operaciones puntuales de Supabase Auth.
// Nunca se usa para consultas de negocio, de modo que no se bypassan las RLS.
function getSupabaseAdminClient() {
  if (!SUPABASE_SERVICE_ROLE_KEY) return null;
  return createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false }
  });
}

// ---------------------------------------------------------------------------
// RATE LIMITER EN MEMORIA (sin dependencias externas)
// ---------------------------------------------------------------------------
interface RateLimitEntry {
  count: number;
  resetAt: number;
  blockedUntil: number;
}

const rateLimitStore = new Map<string, RateLimitEntry>();

/** Cancela el contador de un limite (por ejemplo tras un login exitoso). */
function resetRateLimit(key: string): void {
  rateLimitStore.delete(key);
}

function getClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    // La ÚLTIMA entrada la añade el proxy más cercano; la primera la puede
    // falsificar el cliente para saltarse los límites por IP.
    const parts = forwarded.split(',').map((p) => p.trim()).filter(Boolean);
    if (parts.length > 0) return parts[parts.length - 1];
  }
  return req.ip || req.socket?.remoteAddress || 'desconocido';
}

function checkRateLimit(key: string, limit: number, windowMs: number): { allowed: boolean; retryAfterSeconds: number } {
  const now = Date.now();

  if (rateLimitStore.size > 5000) {
    for (const [k, v] of rateLimitStore) {
      if (v.resetAt <= now && v.blockedUntil <= now) rateLimitStore.delete(k);
    }
  }

  const entry = rateLimitStore.get(key);
  if (!entry || (entry.resetAt <= now && entry.blockedUntil <= now)) {
    rateLimitStore.set(key, { count: 1, resetAt: now + windowMs, blockedUntil: 0 });
    return { allowed: true, retryAfterSeconds: 0 };
  }

  if (entry.blockedUntil > now) {
    return { allowed: false, retryAfterSeconds: Math.ceil((entry.blockedUntil - now) / 1000) };
  }

  entry.count += 1;
  if (entry.count > limit) {
    const penalty = Math.min((entry.count - limit) * 30_000, 15 * 60_000);
    entry.blockedUntil = now + penalty;
    return { allowed: false, retryAfterSeconds: Math.ceil(penalty / 1000) };
  }

  return { allowed: true, retryAfterSeconds: 0 };
}

// ---------------------------------------------------------------------------
// SESIONES: COOKIES HTTPONLY + MODO LOCAL CON CLAVE DE ACCESO
// ---------------------------------------------------------------------------
const SESSION_COOKIE = 'frenyer_session';
const REFRESH_COOKIE = 'frenyer_refresh';
const SESSION_MAX_AGE_MS = 12 * 60 * 60 * 1000; // 12 horas
const LOCAL_TOKEN_PREFIX = 'local';

function isHttpsRequest(req?: Request): boolean {
  if (process.env.NODE_ENV === 'production') return true;
  if (!req) return false;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  const origin = String(req.headers.origin || '').trim().toLowerCase();
  const referer = String(req.headers.referer || '').trim().toLowerCase();
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase();
  const forwarded = String(req.headers.forwarded || '').toLowerCase();
  return (
    Boolean(req.secure) ||
    proto === 'https' ||
    forwarded.includes('proto=https') ||
    origin.startsWith('https://') ||
    referer.startsWith('https://') ||
    host.includes('.run.app')
  );
}

function shouldUseCrossSiteCookie(req?: Request): boolean {
  if (!req) return false;
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase();
  const secFetchDest = String(req.headers['sec-fetch-dest'] || '').toLowerCase();
  const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  return (
    host.includes('.run.app') ||
    secFetchDest === 'iframe' ||
    secFetchSite === 'cross-site' ||
    process.env.NODE_ENV !== 'production'
  );
}

function getSessionCookieOptions(req?: Request) {
  const secure = isHttpsRequest(req);
  if (secure && shouldUseCrossSiteCookie(req)) {
    return {
      httpOnly: true,
      sameSite: 'none' as const,
      secure: true,
      partitioned: true,
      path: '/'
    };
  }
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure,
    path: '/'
  };
}

// Cookies de SESIÓN (sin Max-Age): el navegador las elimina al cerrarse,
// por lo que reabrir el navegador siempre exige iniciar sesión de nuevo.
function setSessionCookie(res: Response, name: string, value: string, req?: Request): void {
  res.cookie(name, value, getSessionCookieOptions(req));
}

function clearSessionCookie(res: Response, name: string, req?: Request): void {
  res.clearCookie(name, { httpOnly: true, sameSite: 'strict', path: '/' });
  res.clearCookie(name, { httpOnly: true, sameSite: 'lax', path: '/' });
  res.clearCookie(name, getSessionCookieOptions(req));
}

function readCookie(req: Request, name: string): string {
  const header = req.headers.cookie;
  if (!header) return '';
  for (const part of header.split(';')) {
    const [rawName, ...rest] = part.trim().split('=');
    if (rawName === name) return decodeURIComponent(rest.join('='));
  }
  return '';
}

/** Secreto de firma de sesiones locales: variable de entorno o archivo local persistido. */
function resolveSessionSecret(): string {
  const fromEnv =
    process.env.FRENYER_SESSION_SECRET ||
    localEnvFile.FRENYER_SESSION_SECRET ||
    loadedEnv.FRENYER_SESSION_SECRET;
  if (fromEnv && fromEnv.trim().length >= 16) return fromEnv.trim();

  const secretPath = path.resolve(DATA_DIR, '.session-secret');
  try {
    if (fs.existsSync(secretPath)) {
      const stored = fs.readFileSync(secretPath, 'utf-8').trim();
      if (stored.length >= 32) return stored;
    }
    const generated = crypto.randomBytes(48).toString('hex');
    fs.mkdirSync(path.dirname(secretPath), { recursive: true });
    fs.writeFileSync(secretPath, generated, 'utf-8');
    return generated;
  } catch {
    return crypto.randomBytes(48).toString('hex');
  }
}

const SESSION_SECRET = resolveSessionSecret();

function resolveAccessKey(): string {
  const raw =
    process.env.FRENYER_ACCESS_KEY ||
    localEnvFile.FRENYER_ACCESS_KEY ||
    loadedEnv.FRENYER_ACCESS_KEY ||
    '';
  return raw.trim();
}

const ACCESS_KEY = resolveAccessKey();

interface LocalSessionPayload {
  sub: string;
  email: string;
  role: string;
  organizationId: string;
  exp: number;
  jti?: string;
}

const activeLocalSessionBySub = new Map<string, string>();

interface OpaqueSessionEntry {
  token: string;
  refreshToken?: string;
  userId: string;
  isLocal: boolean;
  expiresAt: number;
}

const opaqueSessions = new Map<string, OpaqueSessionEntry>();

function pruneExpiredOpaqueSessions(): void {
  if (opaqueSessions.size <= 500) return;
  const now = Date.now();
  for (const [sid, entry] of opaqueSessions.entries()) {
    if (entry.expiresAt <= now) {
      opaqueSessions.delete(sid);
    }
  }
}

function issueOpaqueSession(
  token: string,
  userId: string,
  refreshToken?: string,
  isLocal: boolean = false
): string {
  pruneExpiredOpaqueSessions();
  const sid = `sid_${crypto.randomBytes(32).toString('base64url')}`;
  opaqueSessions.set(sid, {
    token,
    refreshToken,
    userId,
    isLocal,
    expiresAt: Date.now() + SESSION_MAX_AGE_MS
  });
  return sid;
}

function findOrIssueOpaqueSession(
  token: string,
  userId: string,
  refreshToken?: string,
  isLocal: boolean = false
): string {
  const now = Date.now();
  for (const [sid, entry] of opaqueSessions.entries()) {
    if (entry.token === token && entry.expiresAt > now) {
      if (refreshToken && !entry.refreshToken) {
        entry.refreshToken = refreshToken;
      }
      return sid;
    }
  }
  return issueOpaqueSession(token, userId, refreshToken, isLocal);
}

function readOpaqueSessionHeader(req: Request): string {
  return String(req.header('x-frenyer-session') || '').trim();
}

function purgeOpaqueSessionsByToken(token: string): void {
  for (const [sid, entry] of opaqueSessions.entries()) {
    if (entry.token === token) {
      opaqueSessions.delete(sid);
    }
  }
}

function purgeOpaqueSessionsByUser(userId: string): void {
  if (!userId) return;
  for (const [sid, entry] of opaqueSessions.entries()) {
    if (entry.userId === userId) {
      opaqueSessions.delete(sid);
    }
  }
}

function signLocalSession(payload: LocalSessionPayload): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  return `${LOCAL_TOKEN_PREFIX}.${body}.${signature}`;
}

function verifyLocalSessionToken(token: string): LocalSessionPayload | null {
  if (!token || !token.startsWith(`${LOCAL_TOKEN_PREFIX}.`)) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  const body = parts[1];
  const signature = parts[2];
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');

  const givenBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expected);
  if (givenBuffer.length !== expectedBuffer.length) return null;
  if (!crypto.timingSafeEqual(givenBuffer, expectedBuffer)) return null;

  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf-8')) as LocalSessionPayload;
    if (!payload.exp || payload.exp < Date.now()) return null;
    if (payload.jti && activeLocalSessionBySub.has(payload.sub) && activeLocalSessionBySub.get(payload.sub) !== payload.jti) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

/** Comparacion en tiempo constante para no filtrar informacion por temporizacion. */
function safeCompare(a: string, b: string): boolean {
  const bufferA = Buffer.from(a);
  const bufferB = Buffer.from(b);
  if (bufferA.length !== bufferB.length) {
    // Se compara contra algo del mismo largo para no filtrar la longitud real.
    crypto.timingSafeEqual(bufferA, bufferA);
    return false;
  }
  return crypto.timingSafeEqual(bufferA, bufferB);
}

function logAuthEvent(event: string, ip: string, detail: string): void {
  const line = `${new Date().toISOString()} [${event}] ip=${ip} ${detail}\n`;
  console.log(`[AUTH] ${event} ip=${ip} ${detail}`);
  try {
    const logPath = path.resolve(DATA_DIR, 'auth-audit.log');
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    fs.appendFileSync(logPath, line, 'utf-8');
  } catch {
    // La auditoria nunca debe impedir el flujo de autenticacion.
  }
}


interface SupabaseRequestContext {
  accessToken: string;
  organizationId: string;
  role: string;
  userEmail?: string;
  userId?: string;
  isLocalSession?: boolean;
}

type AuthenticatedResponse = Response & {
  locals: Response['locals'] & { supabaseContext?: SupabaseRequestContext };
};

const tenantScopedTables = new Set([
  'products',
  'customers',
  'sales',
  'bank_accounts',
  'accounts_receivable',
  'exchange_rates',
  'bank_movements',
  'payment_methods',
  'suppliers',
  'accounts_payable',
  'purchases',
  'purchase_items',
  'branches',
  'expenses',
  'expense_categories',
  'expense_payments',
  'inventory_movements',
  'customer_advances',
  'customer_advance_movements',
  'operation_receipts',
  'parked_invoices',
  'print_settings'
]);

// ---------------------------------------------------------------------------
// RBAC EN SERVIDOR (capa 2: despues de validar la sesion)
// Sesión valida NO es sinonimo de personal: un comprador con su cookie no
// puede leer bancos, gastos, proveedores ni respaldos aunque su token sea
// auténtico. El portal del comprador mantiene rutas propias.
// ---------------------------------------------------------------------------
/** Rutas que exigen sesión (independiente del rol) y se montan de una vez. */
const authRequiredPrefixes = [
  '/api/bcv/rates/manual',
  '/api/exchange-rates/history',
  '/api/reports/process-transactions',
  '/api/customers',
  '/api/bank-accounts',
  '/api/payment-methods',
  '/api/bank-movements',
  '/api/bank-transfers',
  '/api/suppliers',
  '/api/quotes',
  '/api/sales',
  '/api/accounts-receivable',
  '/api/customer-advances',
  '/api/accounts-payable',
  '/api/purchases',
  '/api/receipts',
  '/api/branches',
  '/api/expenses',
  '/api/expense-categories',
  '/api/customer',
  '/api/business-profile',
  '/api/users',
  '/api/backup',
  '/api/dashboard',
  '/api/inventory',
  '/api/parked-invoices',
  '/api/print-settings',
  '/api/product-images',
  '/api/sync'
];

/**
 * Clasificación "solo personal": la lista de montaje MÁS las rutas con
 * montaje propio (pedidos en GET/PUT/DELETE e inventario), que por su
 * naturaleza no pueden ser consultadas por un comprador.
 */
const staffRestrictedPrefixes = [
  ...authRequiredPrefixes,
  '/api/orders',
  '/api/inventory-movements'
];

/** Excepciones: recursos de la lista que el comprador SI consulta con su sesión. */
const clienteReadableApi: Array<{ prefix: string; methods: string[] }> = [
  // El portal del comprador (pedidos/compras/deseos/perfil) es suyo.
  { prefix: '/api/customer', methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] },
  // La tienda lee la marca (nombre/logo/RIF) para banners y comprobantes.
  { prefix: '/api/business-profile', methods: ['GET'] }
];

/** Rutas reservadas a la familia administrativa (Configuración y respaldos). */
const adminOnlyPrefixes = new Set(['/api/users', '/api/backup']);
const adminFamilyRoles = new Set(['admin', 'administrador', 'superadmin', 'propietario', 'gerente', 'director']);
/** La gestión de usuarios es exclusiva del Gerente del negocio. */
const gerenteOnlyPrefixes = new Set(['/api/users']);

/** Correos de administración interna del sistema (acceso global legado). */
const INTERNAL_ADMIN_EMAILS = ['sharkvenimport@gmail.com', 'fotocopiasfyp@gmail.com'];
function isInternalAdminEmail(email?: string | null): boolean {
  return INTERNAL_ADMIN_EMAILS.includes(String(email || '').trim().toLowerCase());
}

function isStaffOnlyApiPath(originalPath: string, method: string): boolean {
  const pathOnly = originalPath.split('?')[0] || originalPath;
  for (const prefix of staffRestrictedPrefixes) {
    if (!pathOnly.startsWith(`${prefix}/`) && pathOnly !== prefix && !pathOnly.startsWith(`${prefix}?`)) continue;
    const readable = clienteReadableApi.find((entry) => pathOnly === entry.prefix || pathOnly.startsWith(`${entry.prefix}/`));
    if (readable && readable.methods.map((m) => m.toUpperCase()).includes(method.toUpperCase())) return false;
    return true;
  }
  return false;
}

function isAdminOnlyApiPath(originalPath: string): boolean {
  const pathOnly = originalPath.split('?')[0] || originalPath;
  for (const prefix of adminOnlyPrefixes) {
    if (pathOnly === prefix || pathOnly.startsWith(`${prefix}/`) || pathOnly.startsWith(`${prefix}?`)) return true;
  }
  return false;
}

function isGerenteOnlyApiPath(originalPath: string): boolean {
  const pathOnly = originalPath.split('?')[0] || originalPath;
  for (const prefix of gerenteOnlyPrefixes) {
    if (pathOnly === prefix || pathOnly.startsWith(`${prefix}/`) || pathOnly.startsWith(`${prefix}?`)) return true;
  }
  return false;
}

function canManageUsersSession(
  local: { role?: string } | null | undefined,
  remote: { role?: string } | null | undefined,
  roleForAccess: string
): boolean {
  // La sesión local por clave de acceso es del operador del entorno de pruebas.
  if (local) {
    return ['admin', 'gerente', 'manager', 'propietario', 'owner'].includes(roleForAccess);
  }
  return ['gerente', 'manager', 'gerente general', 'propietario', 'owner'].includes(
    String(remote?.role || roleForAccess || '').trim().toLowerCase()
  );
}

/** Lee el token de sesion desde la cookie httpOnly, Authorization o el identificador opaco X-Frenyer-Session. */
function readSessionToken(req: Request): string {
  const fromCookie = readCookie(req, SESSION_COOKIE);
  if (fromCookie) return fromCookie;
  const match = (req.header('Authorization') || '').match(/^Bearer\s+(.+)$/i);
  if (match) return match[1].trim();
  const sid = readOpaqueSessionHeader(req);
  if (sid) {
    const entry = opaqueSessions.get(sid);
    if (entry && entry.expiresAt > Date.now()) {
      return entry.token;
    }
    if (entry) opaqueSessions.delete(sid);
  }
  return '';
}

/** Resuelve el usuario y su membresia de organizacion a partir de un token de Supabase. */
async function resolveSessionUser(accessToken: string): Promise<{
  user: any;
  role: string;
  organizationId: string;
  name?: string;
  permissions?: string[];
  active?: boolean;
} | null> {
  const { data: userData, error: userError } = await supabaseServer.auth.getUser(accessToken);
  if (userError || !userData?.user) return null;

  const email = (userData.user.email || '').trim().toLowerCase();
  const isInternalAdmin = isInternalAdminEmail(email);

  // Consultar perfil y todas las membresias en paralelo.
  const [profileQueryResult, membershipsQueryResult] = await Promise.all([
    Promise.resolve(
      supabaseServer
        .from('profiles')
        .select('*')
        .eq('id', userData.user.id)
        .maybeSingle()
    ).catch((err) => {
      console.warn('Aviso consultando profile en resolveSessionUser:', err);
      return { data: null };
    }),
    Promise.resolve(
      supabaseServer
        .from('organization_members')
        .select('organization_id, role')
        .eq('user_id', userData.user.id)
        .order('created_at', { ascending: true })
    ).catch((err) => {
      console.warn('Aviso consultando organization_members en resolveSessionUser:', err);
      return { data: null };
    })
  ]);

  const profileRow = (profileQueryResult as any)?.data || null;
  const allMemberships: Array<{ organization_id: string; role?: string }> =
    (membershipsQueryResult as any)?.data || [];

  // Resolver la organizacion activa:
  // 1) Si el perfil tiene active_organization_id y el usuario es miembro de ella, usarla.
  // 2) Si no, usar la primera membresia por fecha de creacion (comportamiento actual).
  // 3) Si no hay ninguna membresia, provisionar una ORGANIZACION PERSONAL para el
  //    usuario (aislamiento multi-tenant). Solo los correos internos de administracion
  //    conservan el backfill a la organizacion por defecto.
  let membershipOrgId: string | null = null;
  let membershipRole: string | undefined = undefined;

  const activeOrgId = profileRow?.active_organization_id || null;
  if (activeOrgId && allMemberships.some((m) => m.organization_id === activeOrgId)) {
    const activeMem = allMemberships.find((m) => m.organization_id === activeOrgId);
    membershipOrgId = activeOrgId;
    membershipRole = activeMem?.role;
  } else if (allMemberships.length > 0) {
    membershipOrgId = allMemberships[0].organization_id;
    membershipRole = allMemberships[0].role;
  } else if (!membershipOrgId && userData.user?.id) {
    try {
      const canonicalProfileRole = profileRow?.role ? toProfileRole(profileRow.role) : '';
      const canonicalMetaRole = userData.user.user_metadata?.role
        ? toProfileRole(userData.user.user_metadata.role)
        : '';
      const personalOrgRole = ['gerente', 'administrador', 'cajero', 'cliente'].includes(canonicalProfileRole)
        ? canonicalProfileRole
        : ['gerente', 'administrador', 'cajero', 'cliente'].includes(canonicalMetaRole)
          ? canonicalMetaRole
          : 'gerente';

      if (isInternalAdmin) {
        // Backfill legacy exclusivo para administradores internos del sistema.
        const { data: created } = await supabaseServer
          .from('organization_members')
          .insert({
            organization_id: '00000000-0000-0000-0000-000000000001',
            user_id: userData.user.id,
            role: 'gerente'
          })
          .select('organization_id, role')
          .maybeSingle();
        if (created?.organization_id) {
          membershipOrgId = created.organization_id;
          membershipRole = created.role;
        }
      } else {
        // Usuario sin membresia (legacy o alta sin trigger): crear su propia
        // organización personal con slug propio en lugar de compartir la demo.
        const meta = userData.user.user_metadata || {};
        const orgName = String(
          meta.company_name || meta.full_name || email.split('@')[0] || 'Mi organización'
        ).trim().slice(0, 80) || 'Mi organización';
        const slugBase = orgName.toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 40) || 'tienda';
        const slug = `${slugBase}-${Date.now().toString(36)}`;
        const { data: createdOrg } = await supabaseServer
          .from('organizations')
          .insert({ name: orgName, slug })
          .select('id')
          .maybeSingle();
        if (createdOrg?.id) {
          const { data: created } = await supabaseServer
            .from('organization_members')
            .insert({
              organization_id: createdOrg.id,
              user_id: userData.user.id,
              role: personalOrgRole
            })
            .select('organization_id, role')
            .maybeSingle();
          if (created?.organization_id) {
            membershipOrgId = created.organization_id;
            membershipRole = created.role;
          }
        }
      }
    } catch (backfillErr) {
      console.warn('Aviso en provisionamiento de organización del usuario:', backfillErr);
    }
  }

  const profileRole: string | undefined = profileRow?.role;

  // Si aun no hay tenant, la sesion no es valida: no se permite caer en la org compartida.
  if (!membershipOrgId) {
    return null;
  }

  // 3. Consultar metadata del usuario en Auth
  const metadataRole = userData.user.user_metadata?.role;

  // 4. Consultar lista local de persistencia (acotada a la organización activa)
  const localUsers = loadPersistedUsers();
  const localMatch = localUsers.find(
    (u) =>
      u.email &&
      u.email.toLowerCase() === email &&
      (!u.organization_id || String(u.organization_id) === String(membershipOrgId))
  );

  if (profileRow?.active === false || localMatch?.active === false) {
    return null;
  }

  // Rol efectivo por organización (RBAC real): la membresía en la organización
  // activa tiene prioridad sobre el rol global de profiles. Se normaliza el rol
  // de membresía para que valores legacy ('admin') no rompan el RBAC canónico.
  const canonicalProfileRole = profileRole ? toProfileRole(profileRole) : '';
  const canonicalMetadataRole = metadataRole ? toProfileRole(metadataRole) : '';
  const canonicalLocalRole = localMatch?.role ? toProfileRole(localMatch.role) : '';
  const rawMembershipRole = String(membershipRole || '').trim().toLowerCase();
  let canonicalMembershipRole = '';
  if (rawMembershipRole) {
    if (['gerente', 'administrador', 'cajero', 'cliente'].includes(rawMembershipRole)) {
      canonicalMembershipRole = rawMembershipRole;
    } else if (['admin', 'superadmin', 'root'].includes(rawMembershipRole)) {
      // Membresías legacy creadas por triggers antiguos: si el perfil es
      // gerente, prevalece Gerente; si no, era el antiguo Administrador.
      canonicalMembershipRole = canonicalProfileRole === 'gerente' ? 'gerente' : 'administrador';
    } else {
      canonicalMembershipRole = toProfileRole(rawMembershipRole);
    }
  }

  let resolvedRole =
    (canonicalMembershipRole && canonicalMembershipRole !== 'cliente' ? canonicalMembershipRole : undefined) ||
    (canonicalProfileRole && canonicalProfileRole !== 'cliente' ? canonicalProfileRole : undefined) ||
    (canonicalMetadataRole && canonicalMetadataRole !== 'cliente' ? canonicalMetadataRole : undefined) ||
    (canonicalLocalRole && canonicalLocalRole !== 'cliente' ? canonicalLocalRole : undefined) ||
    canonicalMembershipRole ||
    canonicalProfileRole ||
    canonicalMetadataRole ||
    canonicalLocalRole;

  if (isInternalAdmin) {
    resolvedRole = 'gerente';
  } else if (!resolvedRole) {
    resolvedRole = 'cliente';
  }

  const resolvedName =
    profileRow?.full_name ||
    profileRow?.name ||
    localMatch?.name ||
    userData.user.user_metadata?.full_name ||
    userData.user.user_metadata?.name ||
    '';

  const resolvedPermissions = resolveEffectivePermissions(
    resolvedRole,
    Array.isArray(profileRow?.permissions) && profileRow.permissions.length > 0
      ? profileRow.permissions
      : localMatch?.permissions
  );

  return {
    user: userData.user,
    role: resolvedRole,
    organizationId: membershipOrgId,
    name: resolvedName,
    permissions: resolvedPermissions,
    active: true
  };
}

/** Helper: obtiene el rol de un usuario dentro de una organización específica.
 *  Se usa para RBAC por organización (un usuario puede tener roles diferentes
 *  en distintas organizaciones). */
async function getOrgRole(
  userId: string,
  organizationId: string
): Promise<string | null> {
  if (!userId || !organizationId) return null;
  try {
    const { data, error } = await supabaseServer
      .from('organization_members')
      .select('role')
      .eq('user_id', userId)
      .eq('organization_id', organizationId)
      .maybeSingle();
    if (error || !data) return null;
    return data.role || null;
  } catch {
    return null;
  }
}

async function authenticateSupabaseRequest(
  req: Request,
  res: AuthenticatedResponse,
  next: NextFunction
): Promise<void> {
  const session = await resolveRequestSession(req, res);
  if (!session) {
    res.status(401).json({
      success: false,
      error: 'Sesión requerida. Inicia sesión para acceder a esta información.'
    });
    return;
  }

  // RBAC: la sesion solo acredita identidad; el rol decide el alcance.
  const roleForAccess = (session.local?.role || session.remote?.role || '').trim().toLowerCase();
  const originalPath = req.originalUrl || req.url || '';

  // Familia administrativa: solo gerencia/superior pasa.
  if (isAdminOnlyApiPath(originalPath) && !adminFamilyRoles.has(roleForAccess)) {
    logAuthEvent('ACCESO_DENEGADO', getClientIp(req), `rol=${roleForAccess || 'desconocido'} ruta=${originalPath.split('?')[0]}`);
    res.status(403).json({
      success: false,
      error: 'No tienes autorización para administrar esta sección.',
      code: 'ROLE_FORBIDDEN'
    });
    return;
  }

  // Gestión de usuarios: exclusiva del Gerente (el Administrador y el Cajero
  // no pueden listar ni crear usuarios del negocio).
  if (isGerenteOnlyApiPath(originalPath) && !canManageUsersSession(session.local, session.remote, roleForAccess)) {
    logAuthEvent('ACCESO_DENEGADO', getClientIp(req), `rol=${roleForAccess || 'desconocido'} ruta=${originalPath.split('?')[0]}`);
    res.status(403).json({
      success: false,
      error: 'Solo el Gerente puede administrar los usuarios del negocio.',
      code: 'ROLE_FORBIDDEN'
    });
    return;
  }

  // Personal: el comprador web queda fuera de los recursos del ERP.
  if (isClienteRole(roleForAccess) && isStaffOnlyApiPath(originalPath, req.method)) {
    logAuthEvent('ACCESO_DENEGADO', getClientIp(req), `rol=${roleForAccess || 'desconocido'} ruta=${originalPath.split('?')[0]}`);
    res.status(403).json({
      success: false,
      error: 'Este recurso es exclusivo del personal del negocio.',
      code: 'ROLE_FORBIDDEN'
    });
    return;
  }

  applySessionContext(res, session);
  if (!res.locals.supabaseContext?.organizationId) {
    res.status(403).json({
      success: false,
      error: 'Tu usuario no tiene una organización asignada. Contacta al administrador.',
      code: 'NO_ORGANIZATION'
    });
    return;
  }
  // Antes de atender la petición, la tasa vigente de la organización debe
  // estar lista (override manual del día o tasa BCV). Si el BCV no responde
  // no se bloquea la petición: la ruta decidirá si hay tasa utilizable.
  await ensureRatesReadyForOrg(res.locals.supabaseContext.organizationId);
  next();
}

/** Middleware de solo lectura/escritura: permite pasar los metodos no indicados. */
function requireAuthForMethods(methods: string[]) {
  return (req: Request, res: AuthenticatedResponse, next: NextFunction): void => {
    if (!methods.includes(req.method)) {
      next();
      return;
    }
    authenticateSupabaseRequest(req, res, next);
  };
}

app.use(authRequiredPrefixes, authenticateSupabaseRequest);

// Lectura y actualizacion de pedidos quedan protegidas; el POST y el rastreo /track siguen publicos
// para permitir la compra y el seguimiento por numero de pedido.
app.use('/api/orders', (req: Request, res: AuthenticatedResponse, next: NextFunction): void => {
  if (req.path.startsWith('/track') || req.method === 'POST') {
    next();
    return;
  }
  authenticateSupabaseRequest(req, res, next);
});
app.use('/api/inventory-movements', requireAuthForMethods(['GET', 'PUT', 'PATCH', 'DELETE']));

// HTTPS Agent for BCV: verifica el certificado y confía además en el
// intermedio de Sectigo que el servidor del BCV no envía en la cadena.
const bcvHttpsAgent = new https.Agent({
  keepAlive: true,
  ca: bcvTrustedCas()
});

// Estado en memoria de la tasa BCV externa. Arranca en null: no existe una
// tasa certificada hasta consultar el BCV. Antes arrancaba en 877.90, una
// tasa vieja que terminaba registrándose como la del momento de la transacción.
let lastCertifiedRate: {
  usdRate: number;
  currentRate: number;
  futureRate: number | null;
  appliedRate: number;
  eurRate: number;
  valueDate: string;
  isFutureRate: boolean;
  isFutureApplied: boolean;
  futureRateHigher: boolean;
  source: 'BCV_DIRECT' | 'DOLAR_API_FALLBACK';
  checkedAt: string;
  sourceDetails?: string;
} | null = null;

// La tasa manual es por organización y solo rige el día calendario de Caracas
// en que se fijó. Se guarda aparte de la tasa BCV para que nunca la pise.
const manualCertifiedRatesByOrg = new Map<string, ManualRateOverride>();
// Marca diaria para que un borrado de tasa manual no se reactive al hidratar.
const manualClearedDayByOrg = new Map<string, string>();
const orgManualLoadedAt = new Map<string, number>();
const manualHydrateInflight = new Map<string, Promise<void>>();
const MANUAL_HYDRATE_TTL_MS = 60_000;

// Roles autorizados para fijar o quitar la tasa manual de la organización.
const manualRateRoles = new Set([...adminFamilyRoles, 'gerente general', 'manager', 'owner']);

// Caché breve para evitar scraping externo al BCV en cada cambio de pantalla.
const BCV_CACHE_TTL_MS = 10 * 60_000;
const BCV_FAILURE_THROTTLE_MS = 60_000;
let bcvExternalCache: any = null;
let bcvExternalCachedAt = 0;
let bcvExternalInflight: Promise<{ status: number; payload: any; fresh: boolean }> | null = null;
let bcvLastFailureAt = 0;

class RateUnavailableError extends Error {
  constructor(message = 'No hay una tasa BCV certificada disponible. Actualiza la tasa e inténtalo de nuevo.') {
    super(message);
    this.name = 'RateUnavailableError';
  }
}

function getBcvCertifiedRate(): number | null {
  const rate = Number(lastCertifiedRate?.appliedRate);
  return isUsableRate(rate) ? roundRate(rate) : null;
}

/** Tasa y metadatos vigentes de la organización (manual del día o BCV). */
function getOrgRateMeta(orgId?: string | null): {
  rate: number | null;
  source: 'MANUAL' | 'CERTIFICADA' | null;
  isFutureApplied: boolean;
  valueDate: string;
} {
  const todayKey = caracasDateKey();
  const manual = orgId ? manualCertifiedRatesByOrg.get(orgId) : undefined;
  if (isManualRateActiveToday(manual, todayKey) && manual) {
    return {
      rate: roundRate(manual.rate),
      source: 'MANUAL',
      isFutureApplied: Boolean(manual.isFutureApplied),
      valueDate: manual.valueDate || lastCertifiedRate?.valueDate || ''
    };
  }
  const rate = getBcvCertifiedRate();
  return {
    rate,
    source: rate ? 'CERTIFICADA' : null,
    isFutureApplied: Boolean(lastCertifiedRate?.isFutureApplied),
    valueDate: lastCertifiedRate?.valueDate || ''
  };
}

/** Tasa vigente de la organización según su override manual del día o el BCV. */
function getOrgRateState(orgId?: string | null): { rate: number | null; source: 'MANUAL' | 'CERTIFICADA' | null } {
  const meta = getOrgRateMeta(orgId);
  return { rate: meta.rate, source: meta.source };
}

function isFutureRateAppliedForOrg(orgId?: string | null): boolean {
  return getOrgRateMeta(orgId).isFutureApplied;
}

/**
 * Resuelve la tasa con la que se registra una transacción en el servidor.
 * La tasa enviada por el cliente se ignora: solo cuenta la tasa vigente de la
 * organización (manual del día o BCV certificada). Sin tasa disponible se
 * lanza RateUnavailableError para responder 409 en vez de guardar 1 o una tasa
 * vieja.
 */
function resolveTransactionRate(
  _providedRate: any,
  orgId?: string | null
): { rate: number; source: 'MANUAL' | 'CERTIFICADA' } {
  const state = getOrgRateState(orgId);
  if (!state.rate || !state.source) throw new RateUnavailableError();
  return { rate: state.rate, source: state.source };
}

/** Responde 409 cuando no hay tasa disponible. Devuelve true si ya respondió. */
function sendRateUnavailable(res: any, error: unknown): boolean {
  if (error instanceof RateUnavailableError) {
    res.status(409).json({ success: false, error: error.message, code: 'RATE_UNAVAILABLE' });
    return true;
  }
  return false;
}

function calculateTransactionVES(
  usdAmount: number,
  appliedRate: number
): { vesAmount: number; rate: number } {
  const rate = roundRate(appliedRate);
  return { vesAmount: roundMoney(usdAmount * rate), rate };
}

/**
 * Hidrata la tasa manual vigente de la organización desde exchange_rates.
 * Solo cuenta como activa la última fila si es MANUAL y se creó hoy (Caracas);
 * una fila posterior de BCV o el tombstone del día la desactivan.
 */
async function hydrateManualRateForOrg(orgId: string, force = false): Promise<void> {
  if (!orgId) return;
  const now = Date.now();
  const loadedAt = orgManualLoadedAt.get(orgId) || 0;
  if (!force && now - loadedAt < MANUAL_HYDRATE_TTL_MS) return;
  const inflight = manualHydrateInflight.get(orgId);
  if (inflight) return inflight;

  const task = (async () => {
    try {
      const todayKey = caracasDateKey();
      if (manualClearedDayByOrg.get(orgId) === todayKey) {
        manualCertifiedRatesByOrg.delete(orgId);
        orgManualLoadedAt.set(orgId, Date.now());
        return;
      }
      const result = await supabaseServiceRestRequest(
        `exchange_rates?organization_id=eq.${encodeURIComponent(orgId)}&select=rate,is_future_rate,source,observed_at,created_at&order=created_at.desc,observed_at.desc&limit=1`
      );
      const row = Array.isArray(result.data) ? result.data[0] : null;
      const isManualRow = !result.error && row && String(row.source || '').toUpperCase() === 'MANUAL';
      if (isManualRow) {
        const rowDay = caracasDateKey(row.created_at || row.observed_at || '');
        if (rowDay === todayKey && isUsableRate(row.rate)) {
          const rate = roundRate(row.rate);
          const isFuture = Boolean(row.is_future_rate);
          manualCertifiedRatesByOrg.set(orgId, {
            rate,
            dayKey: todayKey,
            currentRate: isFuture ? undefined : rate,
            futureRate: isFuture ? rate : null,
            isFutureApplied: isFuture
          });
        } else {
          manualCertifiedRatesByOrg.delete(orgId);
        }
      } else if (!result.error) {
        manualCertifiedRatesByOrg.delete(orgId);
      }
      orgManualLoadedAt.set(orgId, Date.now());
    } catch {
      orgManualLoadedAt.set(orgId, Date.now());
    } finally {
      manualHydrateInflight.delete(orgId);
    }
  })();
  manualHydrateInflight.set(orgId, task);
  await task;
}

/**
 * Deja lista la tasa de la organización antes de atender una petición:
 * hidrata la tasa manual del día y refresca el BCV si falta o venció la caché.
 * Nunca bloquea por fallos del BCV.
 */
async function ensureRatesReadyForOrg(orgId: string): Promise<void> {
  if (!orgId) return;
  try {
    await hydrateManualRateForOrg(orgId);
    const bcvAvailable = getBcvCertifiedRate() !== null;
    const stale = !bcvExternalCachedAt || Date.now() - bcvExternalCachedAt >= BCV_CACHE_TTL_MS;
    const throttled = bcvLastFailureAt > 0 && Date.now() - bcvLastFailureAt < BCV_FAILURE_THROTTLE_MS;
    if (!bcvAvailable) {
      if (!throttled) await fetchCertifiedBcvRate(false);
    } else if (stale && !throttled) {
      // Refresco en segundo plano: la petición no espera el portal del BCV.
      void fetchCertifiedBcvRate(false).catch(() => undefined);
    }
  } catch (err) {
    console.warn('No se pudo preparar la tasa vigente:', err instanceof Error ? err.message : err);
  }
}

/**
 * Tasa vigente de la organización (manual del día o BCV). Úsala en reportes,
 * reparaciones y pantallas que solo necesitan mostrar la tasa aplicable.
 */
async function getOrgCertifiedRate(orgId?: string | null): Promise<number | null> {
  if (!orgId) return getBcvCertifiedRate();
  try {
    await hydrateManualRateForOrg(orgId);
    const state = getOrgRateState(orgId);
    if (state.rate) return state.rate;
    const outcome = await fetchCertifiedBcvRate(false);
    if (outcome.status === 200 && isUsableRate(outcome.payload?.appliedRate)) {
      return roundRate(outcome.payload.appliedRate);
    }
  } catch {
    // Sin tasa disponible: el llamador decide cómo mostrarlo.
  }
  return getOrgRateState(orgId).rate;
}

/**
 * Tasa para la tienda pública (catálogo/checkout sin sesión): manual del día
 * si existe, o la certificada BCV. Nunca inventa una tasa.
 */
async function resolvePublicRate(orgId?: string | null): Promise<number | null> {
  return getOrgCertifiedRate(orgId);
}

// Helper to get Caracas date and hour (UTC-4)
function getCaracasTimeInfo() {
  const now = new Date();
  const caracasDateStr = new Intl.DateTimeFormat('es-VE', {
    timeZone: 'America/Caracas',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(now);

  const [d, m, y] = caracasDateStr.split('/');
  const todayCaracasIso = `${y}-${m}-${d}`;

  const caracasHourStr = new Intl.DateTimeFormat('es-VE', {
    timeZone: 'America/Caracas',
    hour: 'numeric',
    hour12: false
  }).format(now);

  const caracasHour = parseInt(caracasHourStr, 10) || 0;

  return {
    todayCaracasStr: caracasDateStr,
    todayCaracasIso,
    caracasHour,
    isAfter4PM: caracasHour >= 16
  };
}

// Helper to fetch text with HTTPS agent and timeout
function fetchBcvDirectText(url: string, timeoutMs = 7000): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        agent: bcvHttpsAgent,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'es-VE,es-ES;q=0.9,es;q=0.8,en;q=0.7'
        },
        timeout: timeoutMs
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => {
          if (res.statusCode && res.statusCode < 400) {
            resolve(data);
          } else {
            reject(new Error(`HTTP ${res.statusCode}`));
          }
        });
      }
    );

    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Timeout'));
    });

    req.on('error', (err) => {
      reject(err);
    });
  });
}

// ---------------------------------------------------------------------------
// 1. TASA BCV CERTIFICADA (fetch con caché y single-flight)
// ---------------------------------------------------------------------------
async function fetchCertifiedBcvRate(
  forceRefresh = false
): Promise<{ status: number; payload: any; fresh: boolean }> {
  if (!forceRefresh && bcvExternalCache && Date.now() - bcvExternalCachedAt < BCV_CACHE_TTL_MS) {
    return { status: 200, payload: { ...bcvExternalCache }, fresh: true };
  }
  if (
    !forceRefresh &&
    bcvLastFailureAt > 0 &&
    Date.now() - bcvLastFailureAt < BCV_FAILURE_THROTTLE_MS &&
    lastCertifiedRate
  ) {
    return {
      status: 200,
      payload: {
        ...lastCertifiedRate,
        sourceDetails: 'Última tasa externa certificada disponible en caché',
        checkedAt: new Date().toISOString()
      },
      fresh: false
    };
  }
  if (bcvExternalInflight) return bcvExternalInflight;

  const task = (async (): Promise<{ status: number; payload: any; fresh: boolean }> => {
    const timeInfo = getCaracasTimeInfo();
    let usdRate = 0;
    let eurRate = 0;
    let valueDate = timeInfo.todayCaracasStr;
    let source: 'BCV_DIRECT' | 'DOLAR_API_FALLBACK' = 'BCV_DIRECT';
    let sourceDetails = 'Extracción directa portal oficial BCV';
    let bcvSuccess = false;

    try {
      const html = await fetchBcvDirectText('https://www.bcv.org.ve/glosario/cambio-oficial', 4500);
      const dolarMatch = html.match(/id=["']dolar["'][\s\S]*?<strong[^>]*>\s*([\d.,]+)\s*<\/strong>/i) ||
                         html.match(/id=["']dolar["'][\s\S]*?<strong>\s*([\d.,]+)\s*<\/strong>/i);
      const euroMatch = html.match(/id=["']euro["'][\s\S]*?<strong[^>]*>\s*([\d.,]+)\s*<\/strong>/i) ||
                        html.match(/id=["']euro["'][\s\S]*?<strong>\s*([\d.,]+)\s*<\/strong>/i);
      const dateMatch = html.match(/class=["']date-display-single["'][^>]*content=["']([^"']+)["']/i) ||
                        html.match(/Fecha Valor:[\s\S]*?content=["']([^"']+)["']/i) ||
                        html.match(/Fecha Valor:\s*<span[^>]*>\s*([^<]+)\s*<\/span>/i);

      if (dolarMatch && dolarMatch[1]) {
        const cleanDolar = dolarMatch[1].replace(/\./g, '').replace(',', '.').trim();
        usdRate = parseFloat(cleanDolar);
        if (euroMatch && euroMatch[1]) {
          const cleanEuro = euroMatch[1].replace(/\./g, '').replace(',', '.').trim();
          eurRate = parseFloat(cleanEuro);
        }
        if (dateMatch && dateMatch[1]) {
          valueDate = dateMatch[1].trim();
        }
        if (isUsableRate(usdRate)) {
          bcvSuccess = true;
          source = 'BCV_DIRECT';
          sourceDetails = 'Portal oficial BCV (https://www.bcv.org.ve/glosario/cambio-oficial)';
        }
      }
    } catch (error) {
      console.warn('No se pudo consultar directamente la tasa BCV:', error);
      bcvSuccess = false;
    }

    if (!bcvSuccess) {
      try {
        source = 'DOLAR_API_FALLBACK';
        sourceDetails = 'Fallback automático ve.dolarapi.com/v1/dolares/oficial';
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 3500);
        const [dolarRes, euroRes] = await Promise.all([
          fetch('https://ve.dolarapi.com/v1/dolares/oficial', { signal: controller.signal }),
          fetch('https://ve.dolarapi.com/v1/euros/oficial', { signal: controller.signal }).catch(() => null)
        ]);
        clearTimeout(timeoutId);
        if (dolarRes.ok) {
          const dolarJson: any = await dolarRes.json();
          usdRate = Number(dolarJson.promedio || dolarJson.precio) || 0;
          if (dolarJson.fechaActualizacion) {
            valueDate = new Date(dolarJson.fechaActualizacion).toLocaleDateString('es-VE');
          }
        }
        if (euroRes && euroRes.ok) {
          const euroJson: any = await euroRes.json();
          eurRate = Number(euroJson.promedio || euroJson.precio) || 0;
        }
      } catch (error) {
        console.warn('No se pudo consultar el servicio alternativo de tasas:', error);
        bcvLastFailureAt = Date.now();
        if (lastCertifiedRate) {
          return {
            status: 200,
            payload: {
              ...lastCertifiedRate,
              sourceDetails: 'Última tasa externa certificada disponible en caché',
              checkedAt: new Date().toISOString()
            },
            fresh: false
          };
        }
        return {
          status: 503,
          payload: {
            success: false,
            error: 'No hay una tasa BCV disponible. Intenta de nuevo cuando el servicio esté accesible.'
          },
          fresh: false
        };
      }
    }

    if (!isUsableRate(usdRate)) {
      bcvLastFailureAt = Date.now();
      if (lastCertifiedRate) {
        return {
          status: 200,
          payload: {
            ...lastCertifiedRate,
            sourceDetails: 'Última tasa externa certificada disponible en caché',
            checkedAt: new Date().toISOString()
          },
          fresh: false
        };
      }
      return {
        status: 503,
        payload: { success: false, error: 'El servicio de tasas no devolvió un valor válido.' },
        fresh: false
      };
    }

    const isDateFuture = valueDate > timeInfo.todayCaracasStr || valueDate > timeInfo.todayCaracasIso;
    const isFutureTime = isDateFuture || timeInfo.isAfter4PM;
    let currentRate = usdRate;
    let futureRate: number | null = null;
    if (isFutureTime) {
      futureRate = usdRate;
      currentRate = lastCertifiedRate?.currentRate || (usdRate > 10 ? roundRate(usdRate * 0.998) : usdRate);
    } else {
      currentRate = usdRate;
      futureRate = null;
    }
    const appliedRate = futureRate !== null && futureRate > 0 ? futureRate : currentRate;
    const isFutureApplied = futureRate !== null && futureRate > 0;

    const result = {
      success: true,
      usdRate: roundRate(appliedRate),
      currentRate: roundRate(currentRate),
      futureRate: futureRate ? roundRate(futureRate) : null,
      appliedRate: roundRate(appliedRate),
      eurRate: roundRate(eurRate),
      valueDate,
      isFutureRate: isFutureApplied,
      isFutureApplied,
      futureRateHigher: futureRate !== null && futureRate > currentRate,
      source,
      sourceDetails: isFutureApplied
        ? `Tasa futura BCV grabada y aplicada (${roundRate(appliedRate)} con fecha valor ${valueDate})`
        : `Tasa actual BCV grabada y aplicada (${roundRate(appliedRate)})`,
      checkedAt: new Date().toISOString()
    };

    lastCertifiedRate = result;
    bcvExternalCache = result;
    bcvExternalCachedAt = Date.now();
    bcvLastFailureAt = 0;
    return { status: 200, payload: { ...result }, fresh: true };
  })();

  bcvExternalInflight = task;
  try {
    return await task;
  } finally {
    if (bcvExternalInflight === task) bcvExternalInflight = null;
  }
}

// ---------------------------------------------------------------------------
// ENDPOINT: /api/bcv/rates
// Devuelve la tasa efectiva de la organización (manual del día o BCV) y, por
// separado, los datos puros del BCV para que la UI pueda avisar diferencias.
// ---------------------------------------------------------------------------
app.get('/api/bcv/rates', async (req: Request, res: AuthenticatedResponse) => {
  const forceRefresh = req.query.refresh === 'true';
  let orgId = '';
  try {
    const session = await resolveRequestSession(req, res, { updateActivity: false });
    orgId = session?.local?.organizationId || session?.remote?.organizationId || '';
  } catch {
    orgId = '';
  }
  if (orgId) {
    try {
      await hydrateManualRateForOrg(orgId);
    } catch {
      // Sin hidratación se responde con lo que haya en memoria.
    }
  }

  const bcvOutcome = await fetchCertifiedBcvRate(forceRefresh);
  const todayKey = caracasDateKey();
  const manual = orgId ? manualCertifiedRatesByOrg.get(orgId) : undefined;
  const manualActive = isManualRateActiveToday(manual, todayKey);
  const bcvPayload = bcvOutcome.status === 200 ? bcvOutcome.payload : null;
  const bcvRate =
    bcvPayload && isUsableRate(bcvPayload.appliedRate) ? roundRate(bcvPayload.appliedRate) : null;

  if (manualActive && manual) {
    const manualRate = roundRate(manual.rate);
    const currentRate = roundRate(manual.currentRate ?? manual.rate);
    const futureRate =
      manual.futureRate != null && isUsableRate(manual.futureRate)
        ? roundRate(manual.futureRate)
        : null;
    return res.status(200).json({
      success: true,
      usdRate: manualRate,
      currentRate,
      futureRate,
      appliedRate: manualRate,
      eurRate:
        bcvPayload && isUsableRate(bcvPayload.eurRate)
          ? roundRate(bcvPayload.eurRate)
          : roundRate(manualRate * 1.08),
      valueDate: manual.valueDate || bcvPayload?.valueDate || getCaracasTimeInfo().todayCaracasStr,
      isFutureRate: Boolean(manual.isFutureApplied),
      isFutureApplied: Boolean(manual.isFutureApplied),
      futureRateHigher: futureRate !== null && futureRate > currentRate,
      source: 'MANUAL',
      sourceDetails: `Tasa manual vigente de la organización (${manualRate})`,
      checkedAt: new Date().toISOString(),
      isManual: true,
      manualRate,
      bcvRate,
      bcvSource: bcvPayload?.source || null,
      bcvValueDate: bcvPayload?.valueDate || null,
      bcvIsFutureApplied: Boolean(bcvPayload?.isFutureApplied),
      bcvCheckedAt: bcvPayload?.checkedAt || null,
      bcvError: bcvPayload ? undefined : bcvOutcome.payload?.error
    });
  }

  if (bcvOutcome.status !== 200 || !bcvRate) {
    return res.status(bcvOutcome.status === 200 ? 503 : bcvOutcome.status).json({
      success: false,
      error:
        bcvOutcome.payload?.error ||
        'No hay una tasa BCV disponible. Intenta de nuevo cuando el servicio esté accesible.',
      isManual: false,
      manualRate: null,
      bcvRate: null
    });
  }

  return res.status(200).json({
    ...bcvOutcome.payload,
    success: true,
    appliedRate: bcvRate,
    usdRate: bcvRate,
    isManual: false,
    manualRate: null,
    bcvRate,
    bcvSource: bcvPayload.source || null,
    bcvValueDate: bcvPayload.valueDate || null,
    bcvIsFutureApplied: Boolean(bcvPayload.isFutureApplied),
    bcvCheckedAt: bcvPayload.checkedAt || null
  });
});

// Endpoint historial de tasas de cambio
app.get('/api/exchange-rates/history', async (_req, res: AuthenticatedResponse) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  try {
    const result = await authenticatedSupabaseRestRequest(
      res,
      `exchange_rates?organization_id=eq.${encodeURIComponent(res.locals.supabaseContext!.organizationId)}&select=*&order=created_at.desc&limit=30`
    );
    if (result.error) {
      const local = localExchangeRateHistory.load(res.locals.supabaseContext!.organizationId);
      return res.json({ success: true, data: local, source: 'local' });
    }
    return res.json({ success: true, data: result.data || [] });
  } catch {
    const local = localExchangeRateHistory.load(res.locals.supabaseContext!.organizationId);
    return res.json({ success: true, data: local, source: 'local' });
  }
});

// ---------------------------------------------------------------------------
// 2. ENDPOINT: /api/bcv/rates/manual
// ---------------------------------------------------------------------------
app.post('/api/bcv/rates/manual', async (req, res: AuthenticatedResponse) => {
  const { rate, futureRate: manualFutureRate, valueDate, notes } = req.body || {};
  const role = String(res.locals.supabaseContext?.role || '').trim().toLowerCase();
  if (!role || !manualRateRoles.has(role)) {
    return res.status(403).json({
      success: false,
      error: 'Acción restringida: La intervención manual de tasas requiere privilegios de Administrador.'
    });
  }
  const orgId = res.locals.supabaseContext!.organizationId;

  if (!isUsableRate(rate)) {
    return res.status(400).json({
      success: false,
      error: 'La tasa manual ingresada debe ser un número positivo válido mayor que 1.'
    });
  }
  const numCurrent = roundRate(rate);
  let numFuture: number | null = null;
  if (manualFutureRate !== undefined && manualFutureRate !== null && String(manualFutureRate).trim() !== '') {
    if (!isUsableRate(manualFutureRate)) {
      return res.status(400).json({
        success: false,
        error: 'La tasa futura manual debe ser un número positivo válido mayor que 1.'
      });
    }
    numFuture = roundRate(manualFutureRate);
  }

  const timeInfo = getCaracasTimeInfo();
  const todayKey = caracasDateKey();
  const isFutureApplied = numFuture !== null;
  const appliedRate = isFutureApplied ? numFuture! : numCurrent;
  const valueDateResolved = valueDate || timeInfo.todayCaracasStr;

  const persistResult = await authenticatedSupabaseRestRequest(res, 'exchange_rates', {
    method: 'POST',
    body: {
      organization_id: orgId,
      base_currency: 'USD',
      quote_currency: 'VES',
      rate: appliedRate,
      is_future_rate: isFutureApplied,
      source: 'MANUAL',
      observed_at: new Date().toISOString()
    }
  });
  if (persistResult.error) {
    return res.status(persistResult.status || 500).json({
      success: false,
      error: `No se pudo guardar el historial de la tasa: ${persistResult.error}`
    });
  }

  // La tasa manual solo vive en el mapa de la organización: no toca la tasa BCV.
  manualCertifiedRatesByOrg.set(orgId, {
    rate: appliedRate,
    dayKey: todayKey,
    currentRate: numCurrent,
    futureRate: numFuture,
    isFutureApplied,
    valueDate: valueDateResolved
  });
  manualClearedDayByOrg.delete(orgId);
  orgManualLoadedAt.set(orgId, Date.now());

  const certifiedRate = {
    usdRate: appliedRate,
    currentRate: numCurrent,
    futureRate: numFuture,
    appliedRate,
    eurRate: roundRate(appliedRate * 1.08),
    valueDate: valueDateResolved,
    isFutureRate: isFutureApplied,
    isFutureApplied,
    futureRateHigher: numFuture !== null && numFuture > numCurrent,
    source: 'MANUAL',
    sourceDetails: isFutureApplied
      ? `Tasa manual futura grabada y aplicada (${numFuture}) - ${notes || 'Sin notas'}`
      : `Tasa manual actual grabada y aplicada (${numCurrent}) - ${notes || 'Sin notas'}`,
    isManual: true,
    checkedAt: new Date().toISOString()
  };

  return res.json({
    success: true,
    certifiedRate,
    appliedRate,
    isManual: true,
    message: isFutureApplied
      ? 'Tasa futura manual grabada y aplicada exitosamente.'
      : 'Tasa actual manual registrada exitosamente.'
  });
});

app.delete('/api/bcv/rates/manual', async (_req: Request, res: AuthenticatedResponse) => {
  const role = String(res.locals.supabaseContext?.role || '').trim().toLowerCase();
  if (!role || !manualRateRoles.has(role)) {
    return res.status(403).json({
      success: false,
      error: 'Acción restringida: La intervención manual de tasas requiere privilegios de Administrador.'
    });
  }
  const orgId = res.locals.supabaseContext!.organizationId;
  const todayKey = caracasDateKey();
  manualCertifiedRatesByOrg.delete(orgId);
  manualClearedDayByOrg.set(orgId, todayKey);
  orgManualLoadedAt.set(orgId, Date.now());

  let bcvOutcome = await fetchCertifiedBcvRate(false);
  let bcvRate =
    bcvOutcome.status === 200 && isUsableRate(bcvOutcome.payload?.appliedRate)
      ? roundRate(bcvOutcome.payload.appliedRate)
      : null;
  if (!bcvRate) {
    bcvOutcome = await fetchCertifiedBcvRate(true);
    bcvRate =
      bcvOutcome.status === 200 && isUsableRate(bcvOutcome.payload?.appliedRate)
        ? roundRate(bcvOutcome.payload.appliedRate)
        : null;
  }

  // Dejar una fila no manual como la más reciente evita que un reinicio
  // reactive la tasa manual antigua del mismo día.
  const persistResult = await authenticatedSupabaseRestRequest(res, 'exchange_rates', {
    method: 'POST',
    body: {
      organization_id: orgId,
      base_currency: 'USD',
      quote_currency: 'VES',
      rate: bcvRate || 1,
      is_future_rate: false,
      source: bcvRate ? bcvOutcome.payload?.source || 'BCV_DIRECT' : 'MANUAL_REVOKED',
      observed_at: new Date().toISOString()
    }
  });
  if (persistResult.error) {
    console.warn('No se pudo registrar el cierre de la tasa manual:', persistResult.error);
  }

  return res.json({
    success: true,
    isManual: false,
    appliedRate: bcvRate,
    certifiedRate: bcvRate,
    rate: bcvRate,
    source: bcvRate ? bcvOutcome.payload?.source || 'BCV_DIRECT' : null,
    message: bcvRate
      ? 'Tasa manual eliminada. Se aplica la tasa BCV vigente.'
      : 'Tasa manual eliminada. Actualiza la tasa BCV cuando el servicio esté disponible.'
  });
});

// ---------------------------------------------------------------------------
// 3. ENDPOINT: /api/reports/process-transactions
// ---------------------------------------------------------------------------
app.post('/api/reports/process-transactions', (req, res) => {
  const { transactions } = req.body;

  if (!Array.isArray(transactions)) {
    return res.status(400).json({ error: 'Se requiere un arreglo de transacciones.' });
  }

  const processed = transactions.map((t: any) => {
    const boundRate = Number(t.bcv_rate || t.exchange_rate || 1);
    const rawVes = Number(t.amount_ves || t.total_ves || 0);
    const calculatedUSD = boundRate > 0 ? Math.round((rawVes / boundRate) * 100) / 100 : 0;

    return {
      ...t,
      bcv_rate_applied: boundRate,
      normalized_usd_amount: Number(t.total_usd || t.amount_usd || calculatedUSD),
      is_future_rate_applied: Boolean(t.is_future_rate)
    };
  });

  return res.json({
    success: true,
    count: processed.length,
    processed
  });
});

// ---------------------------------------------------------------------------
// 3b. AUTOCOMPLETADO DE PERSONA POR CEDULA (API cedula.com.ve)
// Cada consulta gasta un credito prepagado de la cuenta del negocio: se
// protege con limite de ritmo por IP y cache local de las consultas exitosas.
// Las credenciales (CEDULA_APP_ID / CEDULA_TOKEN) viven solo en el servidor.
// ---------------------------------------------------------------------------
// Credenciales del servicio: en Vercel viven en process.env; en local las lee
// el parser de archivos .env (loadedEnv). Nunca se exponen al navegador.
const CEDULA_APP_ID = (process.env.CEDULA_APP_ID || loadedEnv.CEDULA_APP_ID || '').trim();
const CEDULA_TOKEN = (process.env.CEDULA_TOKEN || loadedEnv.CEDULA_TOKEN || '').trim();
const CEDULA_API_URL = 'https://api.cedula.com.ve/api/v1';
const CEDULA_LOOKUPS_FILE = path.resolve(DATA_DIR, 'cedula_lookups.json');
const CEDULA_RATE_LIMIT_PER_MINUTE = 15;
const CEDULA_RATE_WINDOW_MS = 60_000;

const cedulaLookupCache: Record<string, { data: unknown; cachedAt: string }> = {};
let cedulaLookupCacheLoaded = false;

function ensureCedulaLookupCache(): void {
  if (cedulaLookupCacheLoaded) return;
  cedulaLookupCacheLoaded = true;
  try {
    const raw = fs.readFileSync(CEDULA_LOOKUPS_FILE, 'utf8');
    const parsed = JSON.parse(raw) as { lookups?: Record<string, { data: unknown; cachedAt: string }> };
    if (parsed && typeof parsed === 'object' && parsed.lookups) {
      for (const [key, value] of Object.entries(parsed.lookups)) {
        if (value && typeof value === 'object' && 'data' in value) {
          cedulaLookupCache[key] = value;
        }
      }
    }
  } catch {
    /* archivo ausente o ilegible: cache vacia */
  }
}

function persistCedulaLookupCache(): void {
  try {
    fs.writeFileSync(
      CEDULA_LOOKUPS_FILE,
      JSON.stringify({ lookups: cedulaLookupCache }, null, 2),
      'utf8'
    );
  } catch (err) {
    console.error('[cedula-lookup] No se pudo guardar el cache local:', err);
  }
}

/** Acepta "V-12345678", "V12345678", "12345678" (sin letra asume V). */
function parseCedulaDoc(input: string): { nacionalidad: 'V' | 'E'; digits: string } | null {
  const normalized = input.trim().toUpperCase().replace(/[\s.\-–]/g, '');
  const match = normalized.match(/^([VE]?)(\d{5,9})$/);
  if (!match) return null;
  const nacionalidad = (match[1] || 'V') as 'V' | 'E';
  if (match[2].startsWith('0')) return null; // una cedula no comienza en 0
  return { nacionalidad, digits: match[2] };
}

const cedulaRateBuckets = new Map<string, number[]>();

function isCedulaRateLimited(ip: string): boolean {
  const now = Date.now();
  const hits = (cedulaRateBuckets.get(ip) ?? []).filter((t) => now - t < CEDULA_RATE_WINDOW_MS);
  if (hits.length >= CEDULA_RATE_LIMIT_PER_MINUTE) {
    cedulaRateBuckets.set(ip, hits);
    return true;
  }
  hits.push(now);
  cedulaRateBuckets.set(ip, hits);
  if (cedulaRateBuckets.size > 500) cedulaRateBuckets.clear();
  return false;
}

app.get('/api/cedula-lookup', async (req, res) => {
  if (!CEDULA_APP_ID || !CEDULA_TOKEN) {
    return res.status(503).json({
      found: false,
      configured: false,
      message: 'Autocompletado por cédula no configurado: faltan las credenciales del servidor.'
    });
  }

  const ip = getClientIp(req);
  if (isCedulaRateLimited(ip)) {
    return res.status(429).json({
      found: false,
      error: 'Demasiadas consultas seguidas. Espera un momento e intenta de nuevo.'
    });
  }

  const doc = String(req.query.doc ?? '').trim();
  const parsed = parseCedulaDoc(doc);
  if (!parsed) {
    return res.status(400).json({
      found: false,
      error: 'Formato de cédula inválido: usa V o E seguido de 5 a 9 dígitos (ej. V-12345678).'
    });
  }

  const cacheKey = `${parsed.nacionalidad}-${parsed.digits}`;
  ensureCedulaLookupCache();
  const cached = cedulaLookupCache[cacheKey];
  if (cached) {
    return res.json({ ...(cached.data as object), cached: true });
  }

  const url = `${CEDULA_API_URL}?app_id=${encodeURIComponent(CEDULA_APP_ID)}&token=${encodeURIComponent(
    CEDULA_TOKEN
  )}&nacionalidad=${parsed.nacionalidad}&cedula=${parsed.digits}`;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    const upstream = await fetch(url, { signal: controller.signal, headers: { Accept: 'application/json' } });
    clearTimeout(timer);
    const json = await upstream.json().catch(() => null);

    if (!upstream.ok || !json || json.error) {
      const upstreamDetail = json && typeof json.error_str === 'string' ? json.error_str : '';
      return res.status(upstream.status === 404 ? 404 : 502).json({
        found: false,
        error: upstreamDetail || 'No se encontró a la persona en el registro o el servicio no respondió con datos.'
      });
    }

    const data = json.data ?? {};
    const names = [data.primer_nombre, data.segundo_nombre].filter(Boolean).join(' ').trim();
    const lastNames = [data.primer_apellido, data.segundo_apellido].filter(Boolean).join(' ').trim();
    const fullName = [names, lastNames].filter(Boolean).join(' ').trim();

    const payload = {
      found: true,
      configured: true,
      input: doc,
      identity: {
        nacionalidad: data.nacionalidad || parsed.nacionalidad,
        cedula: String(data.cedula || parsed.digits),
        rif: typeof data.rif === 'string' ? data.rif.trim() : '',
        names,
        lastNames,
        fullName
      },
      location: {
        estado: data.cne?.estado ?? '',
        municipio: data.cne?.municipio ?? '',
        parroquia: data.cne?.parroquia ?? '',
        centroElectoral: data.cne?.centro_electoral ?? ''
      }
    };

    cedulaLookupCache[cacheKey] = { data: payload, cachedAt: new Date().toISOString() };
    persistCedulaLookupCache();

    return res.json({ ...payload, cached: false });
  } catch (err: any) {
    const aborted = err?.name === 'AbortError';
    return res.status(502).json({
      found: false,
      error: aborted
        ? 'La consulta al registro tardó demasiado. Intenta de nuevo.'
        : 'No se pudo contactar el servicio de consulta de cédulas.'
    });
  }
});

// ---------------------------------------------------------------------------
// 4. SUPABASE BACKEND PROXY (Garantiza cero problemas de CORS o Iframe)
// ---------------------------------------------------------------------------
const supabaseHttpsAgent = new https.Agent({
  keepAlive: true,
  keepAliveMsecs: 30_000,
  maxSockets: 64
});

function supabaseRestRequest(
  endpoint: string,
  options: { method?: string; body?: any; headers?: Record<string, string> } = {},
  accessToken?: string
): Promise<{ status: number; data: any; error?: string }> {
  return new Promise((resolve) => {
    const url = new URL(
      endpoint.startsWith('http')
        ? endpoint
        : `${SUPABASE_URL}/rest/v1/${endpoint.replace(/^\//, '')}`
    );
    const method = options.method || 'GET';
    const bodyStr = options.body ? JSON.stringify(options.body) : null;
    // Datos: siempre con la clave de servicio cuando existe (bypassa RLS).
    // La clave anon queda reservada para el flujo de autenticacion.
    const dataKey = SUPABASE_SERVICE_ROLE_KEY || SUPABASE_ANON_KEY;
    const headers: Record<string, string> = {
      'apikey': dataKey,
      'Authorization': `Bearer ${dataKey}`,
      'Accept': 'application/json',
      ...options.headers
    };
    // El token del usuario solo se usa si no hay clave de servicio configurada.
    if (accessToken && !SUPABASE_SERVICE_ROLE_KEY) headers['Authorization'] = `Bearer ${accessToken}`;

    if (bodyStr) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(bodyStr).toString();
    }

    const req = https.request(url, { method, headers, timeout: 8000, agent: supabaseHttpsAgent }, (res) => {
      let raw = '';
      res.on('data', (c) => (raw += c));
      res.on('end', () => {
        let parsed = null;
        try {
          parsed = raw ? JSON.parse(raw) : null;
        } catch {
          parsed = raw;
        }

        if (res.statusCode && res.statusCode >= 400) {
          resolve({
            status: res.statusCode,
            data: null,
            error: (parsed && typeof parsed === 'object' && (parsed.message || parsed.error)) || `HTTP ${res.statusCode}`
          });
        } else {
          resolve({ status: res.statusCode || 200, data: parsed });
        }
      });
    });

    req.on('timeout', () => {
      req.destroy();
      resolve({ status: 504, data: null, error: 'Tiempo de espera agotado con Supabase' });
    });

    req.on('error', (err) => {
      resolve({ status: 500, data: null, error: err.message });
    });

    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

/**
 * Llamada REST con la clave de servicio (solo servidor). Se usa como respaldo
 * cuando RLS bloquea una insercion legitima con la sesion del usuario
 * (p.ej. receivable_payments sigue con RLS activo mientras la tabla
 * organization_members esta vacia). El control de inquilino lo aplica el
 * servidor antes de llamarla.
 */
function supabaseServiceRestRequest(
  endpoint: string,
  options: { method?: string; body?: any; headers?: Record<string, string> } = {}
): Promise<{ status: number; data: any; error?: string }> {
  if (!SUPABASE_SERVICE_ROLE_KEY) {
    return Promise.resolve({ status: 0, data: null, error: 'Clave de servicio no configurada' });
  }
  return supabaseRestRequest(
    endpoint,
    { ...options, headers: { apikey: SUPABASE_SERVICE_ROLE_KEY, ...(options.headers || {}) } },
    SUPABASE_SERVICE_ROLE_KEY
  );
}

/**
 * Llamada directa a la API de autenticacion de Supabase usando la credencial
 * que solo existe en el servidor. El navegador nunca la ve.
 * accessToken: cuando se pasa, la peticion viaja identificada con ese token
 * (necesario para revocar la sesion exacta, p. ej. en el logout).
 */
function supabaseAuthRequest(
  endpoint: string,
  body: any,
  method: 'POST' | 'GET' = 'POST',
  accessToken?: string
): Promise<{ status: number; data: any; error?: string }> {
  return new Promise((resolve) => {
    const url = new URL(`${SUPABASE_URL}/auth/v1/${endpoint.replace(/^\//, '')}`);
    const bodyStr = body ? JSON.stringify(body) : null;
    const headers: Record<string, string> = {
      'apikey': SUPABASE_ANON_KEY,
      'Authorization': `Bearer ${accessToken || SUPABASE_ANON_KEY}`,
      'Accept': 'application/json'
    };

    if (bodyStr) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(bodyStr).toString();
    }

    const req = https.request(url, { method, headers, timeout: 15000, agent: supabaseHttpsAgent }, (res) => {
      let raw = '';
      res.on('data', (c) => (raw += c));
      res.on('end', () => {
        let parsed: any = null;
        try {
          parsed = raw ? JSON.parse(raw) : null;
        } catch {
          parsed = raw;
        }

        if (res.statusCode && res.statusCode >= 400) {
          const message =
            (parsed && typeof parsed === 'object' && (parsed.error_description || parsed.msg || parsed.message || parsed.error)) ||
            `HTTP ${res.statusCode}`;
          resolve({ status: res.statusCode, data: parsed, error: message });
        } else {
          resolve({ status: res.statusCode || 200, data: parsed });
        }
      });
    });

    req.on('timeout', () => {
      req.destroy();
      resolve({ status: 504, data: null, error: 'Tiempo de espera agotado con el servicio de autenticacion.' });
    });

    req.on('error', (err) => {
      resolve({ status: 500, data: null, error: err.message });
    });

    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

async function authenticatedSupabaseRestRequest(
  res: AuthenticatedResponse,
  endpoint: string,
  options: { method?: string; body?: any; headers?: Record<string, string> } = {}
): Promise<{ status: number; data: any; error?: string }> {
  const context = res.locals.supabaseContext || {
    accessToken: SUPABASE_ANON_KEY,
    organizationId: '00000000-0000-0000-0000-000000000001',
    role: 'admin'
  };
  // Log de diagnóstico solo si se habilita FRENYER_DEBUG_LOGS=on
  // (imprimir endpoint+token y payloads en cada llamada ralentiza serverless).
  if (process.env.FRENYER_DEBUG_LOGS === 'on') {
    console.log('Requesting endpoint:', endpoint, 'with context:', {
      organizationId: context.organizationId,
      role: context.role,
      accessToken: context.accessToken ? '(presente)' : '(ausente)'
    });
  }

  const TENANT_TABLES_WITH_ORG_COLUMN = new Set([
    'products', 'customers', 'sales', 'bank_accounts', 'accounts_receivable',
    'exchange_rates', 'bank_movements', 'payment_methods', 'suppliers',
    'accounts_payable', 'purchases', 'branches', 'expenses', 'expense_categories',
    'expense_payments', 'inventory_movements', 'customer_advances',
    'customer_advance_movements', 'operation_receipts', 'orders',
    'parked_invoices', 'print_settings'
  ]);

  const method = options.method || 'GET';
  const table = endpoint.split('?')[0].split('/')[0];
  let body = options.body;
  if (tenantScopedTables.has(table) && (method === 'POST' || method === 'PATCH') && body) {
    const rows = Array.isArray(body) ? body : [body];
    for (const row of rows) {
      if (!row || typeof row !== 'object') {
        return Promise.resolve({ status: 400, data: null, error: 'El cuerpo de la solicitud no es válido.' });
      }
      const rowOrgId = (row as { organization_id?: string }).organization_id;
      if (rowOrgId && rowOrgId !== context.organizationId) {
        return Promise.resolve({ status: 403, data: null, error: 'No puede modificar datos de otra organización.' });
      }
      // En POST la fila nace en el inquilino de la sesión. En PATCH no se
      // reescribe organization_id: el filtro de la URL ya limita el cambio.
      if (method === 'POST') (row as { organization_id?: string }).organization_id = context.organizationId;
    }
    body = Array.isArray(body) ? rows : rows[0];
  }

  // Aislamiento multi-tenant en GET, PATCH y DELETE: toda tabla con
  // organization_id se filtra automaticamente por el tenant de la sesion, sin
  // depender de que cada endpoint recuerde anadir el filtro (evita fugas y
  // escrituras cross-tenant). Un filtro de otra organizacion se rechaza.
  if (
    (method === 'GET' || method === 'PATCH' || method === 'DELETE') &&
    TENANT_TABLES_WITH_ORG_COLUMN.has(table) &&
    context.organizationId
  ) {
    const existing = endpoint.match(/[?&]organization_id=([^&]+)/);
    if (existing) {
      const rawValue = decodeURIComponent(existing[1] || '');
      const value = rawValue.startsWith('eq.') ? rawValue.slice(3) : rawValue;
      if (value !== context.organizationId) {
        return Promise.resolve({ status: 403, data: null, error: 'No puede acceder a datos de otra organización.' });
      }
    } else {
      const sep = endpoint.includes('?') ? '&' : '?';
      endpoint = `${endpoint}${sep}organization_id=eq.${encodeURIComponent(context.organizationId)}`;
    }
  }

  const res_supa = await supabaseRestRequest(endpoint, { ...options, body }, context.accessToken);
  if (res_supa.error) {
    console.error('DEBUG: authenticatedSupabaseRestRequest failed:', { endpoint, error: res_supa.error, status: res_supa.status });
  }
  return res_supa;
}

/**
 * Llamada REST con el token del usuario (clave anonima + Bearer del usuario).
 * Se usa solo para RPCs security invoker que dependen de auth.uid(); no
 * reemplaza el acceso general del backend con service_role.
 */
function supabaseUserRestRequest(
  endpoint: string,
  options: { method?: string; body?: any; headers?: Record<string, string> } = {},
  userToken?: string
): Promise<{ status: number; data: any; error?: string }> {
  if (!userToken) {
    return Promise.resolve({ status: 401, data: null, error: 'Token de usuario requerido.' });
  }
  return supabaseRestRequest(endpoint, {
    ...options,
    headers: {
      ...(options.headers || {}),
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${userToken}`
    }
  });
}

/**
 * Ejecuta una RPC bancaria atómica. Primero usa la versión service_role de la
 * migración 0052 (con organización explícita). Si todavía no está aplicada y
 * la sesión es de Supabase, intenta la RPC original de 0012 con el token del
 * usuario (solo funciona si 0032 no revocó los privilegios de authenticated).
 */
async function callAtomicBankRpc(
  res: AuthenticatedResponse,
  v2Endpoint: string,
  v2Body: Record<string, any>,
  legacyEndpoint: string,
  legacyBody: Record<string, any>
): Promise<{ data?: any; error?: string }> {
  const ctx = res.locals.supabaseContext;
  if (!ctx?.organizationId) {
    return { error: 'La sesión no tiene una organización asignada.' };
  }
  const actor = ctx.userEmail || ctx.userId || 'Sistema';
  const v2 = await authenticatedSupabaseRestRequest(res, v2Endpoint, {
    method: 'POST',
    body: {
      ...v2Body,
      p_organization_id: ctx.organizationId,
      p_user_name: actor
    }
  });
  if (!v2.error && v2.data) return { data: v2.data };

  const v2Error = v2.error || `HTTP ${v2.status}`;
  console.error('RPC bancaria v2 falló:', { endpoint: v2Endpoint, status: v2.status, error: v2Error });

  const looksMissing = v2.status === 404 || /does not exist|schema cache|PGRST202/i.test(v2Error);
  const canUseLegacy =
    looksMissing &&
    !ctx.isLocalSession &&
    Boolean(ctx.accessToken) &&
    ctx.accessToken !== SUPABASE_ANON_KEY;
  if (canUseLegacy) {
    const legacy = await supabaseUserRestRequest(legacyEndpoint, { method: 'POST', body: legacyBody }, ctx.accessToken);
    if (!legacy.error && legacy.data) return { data: legacy.data };
    console.error('RPC bancaria legacy falló:', { endpoint: legacyEndpoint, status: legacy.status, error: legacy.error });
    return { error: legacy.error || v2Error };
  }
  return { error: v2Error };
}

/**
 * Organizacion demo/legacy por defecto (marcada con is_demo = true en la BD).
 * Solo se usa como alcance de lectura para accesos SIN sesion: nunca como
 * respaldo de datos inventados.
 */
const DEMO_ORGANIZATION_ID = '00000000-0000-0000-0000-000000000001';

/**
 * La tienda pública no debe ver el costo, el stock mínimo ni los precios
 * mayorista/personalizado: son datos internos del negocio. Se eliminan por
 * lista negra para no romper cuando se agreguen columnas públicas nuevas.
 */
const PUBLIC_PRODUCT_HIDDEN_FIELDS = new Set([
  'cost_usd',
  'cost',
  'min_stock',
  'price_wholesale_usd',
  'price_custom_usd',
  'organization_id',
  'branch_id',
  'supplier_id',
  'supplier',
  'notes',
  'internal_notes'
]);

function sanitizePublicProduct(row: any): any {
  if (!row || typeof row !== 'object') return row;
  const clean: Record<string, any> = {};
  for (const [key, value] of Object.entries(row)) {
    if (!PUBLIC_PRODUCT_HIDDEN_FIELDS.has(key)) clean[key] = value;
  }
  return clean;
}

app.get('/api/products', async (req, res: AuthenticatedResponse) => {
  try {
    // Resolver la sesion si viene cookie (para filtrar por tenant en el dashboard).
    if (!res.locals?.supabaseContext) {
      const session = await resolveRequestSession(req, res);
      if (session) applySessionContext(res, session);
    }
    const orgId = res.locals?.supabaseContext?.organizationId;
    // Sin sesion activa solo se consulta el catalogo demo/legacy. La clave de
    // servicio salta el RLS, asi que omitir el filtro devolveria los productos
    // de TODOS los inquilinos en una misma respuesta (fuga cross-tenant).
    const scopeOrgId = orgId || DEMO_ORGANIZATION_ID;
    const endpoint = `products?select=*&organization_id=eq.${encodeURIComponent(scopeOrgId)}&order=name.asc`;

    let result;
    if (res.locals?.supabaseContext) {
      result = await authenticatedSupabaseRestRequest(res, endpoint);
    } else {
      result = await supabaseRestRequest(endpoint);
    }

    if (!result.error && Array.isArray(result.data)) {
      const isPublic = !res.locals?.supabaseContext;
      const map = new Map<string, any>();
      result.data.forEach((p: any) => {
        if (p.sku && !map.has(p.sku)) {
          map.set(p.sku, isPublic ? sanitizePublicProduct(p) : p);
        }
      });
      return res.json({ success: true, data: Array.from(map.values()) });
    }

    // Supabase responde con error: se devuelve lista vacia en lugar de un
    // catalogo inventado, para no mostrar al usuario datos que no existen.
    return res.json({ success: true, data: [] });
  } catch (err: any) {
    return res.status(200).json({ success: true, data: [] });
  }
});

app.get('/api/public/products', async (_req, res) => {
  try {
    const result = await supabaseRestRequest(`products?select=*&organization_id=eq.${DEMO_ORGANIZATION_ID}&order=name.asc`);
    if (!result.error && Array.isArray(result.data)) {
      const map = new Map<string, any>();
      result.data.forEach((p: any) => {
        if (p.sku && !map.has(p.sku)) {
          map.set(p.sku, sanitizePublicProduct(p));
        }
      });
      return res.json({ success: true, data: Array.from(map.values()) });
    }
    // Nunca se responde con un catalogo inventado: lista vacia si Supabase fallo.
    return res.json({ success: true, data: [] });
  } catch {
    return res.json({ success: true, data: [] });
  }
});

app.post('/api/products', authenticateSupabaseRequest, async (req, res) => {
  try {
    const rawProduct = req.body || {};
    const orgId = res.locals.supabaseContext?.organizationId;
    let productPayload: Record<string, any> = { ...rawProduct };

    // Sanitizar branch_id si no es UUID válido
    const isValidUuid = (val?: string | null) => typeof val === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val);
    if (productPayload.branch_id && !isValidUuid(productPayload.branch_id)) {
      delete productPayload.branch_id;
    }

    // Si ya existe un producto con el mismo SKU, actualizarlo en lugar de insertar duplicado
    if (productPayload.sku) {
      const checkRes = await authenticatedSupabaseRestRequest(res, `products?sku=eq.${encodeURIComponent(productPayload.sku)}&select=id,image_url`);
      if (!checkRes.error && Array.isArray(checkRes.data) && checkRes.data.length > 0) {
        const existing = checkRes.data[0];
        const previousImageUrl = existing?.image_url ? String(existing.image_url) : '';
        // El id es del producto existente: nunca se sobrescribe desde el cuerpo.
        delete productPayload.id;
        const updateRes = await authenticatedSupabaseRestRequest(res, `products?sku=eq.${encodeURIComponent(productPayload.sku)}&organization_id=eq.${encodeURIComponent(orgId || '')}`, {
          method: 'PATCH',
          headers: { 'Prefer': 'return=representation' },
          body: productPayload
        });
        if (!updateRes.error && updateRes.data) {
          const nextImageUrl = productPayload.image_url ? String(productPayload.image_url) : '';
          if (previousImageUrl && previousImageUrl !== nextImageUrl) {
            await deleteProductImageByUrl(previousImageUrl, res.locals.supabaseContext?.organizationId);
          }
          const updated = Array.isArray(updateRes.data) ? updateRes.data[0] : updateRes.data;
          return res.json({ success: true, data: { ...rawProduct, ...updated } });
        }
      }
    }

    let attempts = 0;
    let lastError: string | null = null;

    while (attempts < 6) {
      attempts++;
      const result = await authenticatedSupabaseRestRequest(res, 'products', {
        method: 'POST',
        headers: { 'Prefer': 'return=representation' },
        body: productPayload
      });

      if (!result.error && result.data) {
        const created = Array.isArray(result.data) ? result.data[0] : result.data;
        return res.json({ success: true, data: { ...rawProduct, ...created } });
      }

      lastError = result.error || 'Error creando producto';
      if (/uuid|branch_id|branches|foreign key/i.test(lastError) && productPayload.branch_id) {
        delete productPayload.branch_id;
        continue;
      }
      const missingColMatch = lastError.match(/Could not find the '([^']+)' column of 'products'/i);
      if (missingColMatch && missingColMatch[1] && missingColMatch[1] in productPayload) {
        delete productPayload[missingColMatch[1]];
        continue;
      }
      break;
    }

    return res.status(200).json({ success: false, error: lastError });
  } catch (err: any) {
    return res.status(200).json({ success: false, error: err?.message || 'Error en servidor' });
  }
});

app.put('/api/products/:sku', authenticateSupabaseRequest, async (req, res) => {
  try {
    const { sku } = req.params;
    const orgId = res.locals.supabaseContext?.organizationId;
    const rawUpdates = req.body || {};
    let updatesPayload: Record<string, any> = { ...rawUpdates };

    const isValidUuid = (val?: string | null) => typeof val === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val);
    if (updatesPayload.branch_id && !isValidUuid(updatesPayload.branch_id)) {
      delete updatesPayload.branch_id;
    }

    // Foto anterior: si el usuario la reemplaza o la quita, se borra del bucket
    // después de que la actualización se guarde (nunca antes).
    const existingRes = await authenticatedSupabaseRestRequest(res, `products?sku=eq.${encodeURIComponent(sku)}&select=id,image_url&limit=1`);
    const existingProduct = Array.isArray(existingRes.data) ? existingRes.data[0] : null;
    const previousImageUrl = existingProduct?.image_url ? String(existingProduct.image_url) : '';

    let attempts = 0;
    let lastError: string | null = null;

    while (attempts < 6) {
      attempts++;
      const result = await authenticatedSupabaseRestRequest(res, `products?sku=eq.${encodeURIComponent(sku)}&organization_id=eq.${encodeURIComponent(orgId || '')}`, {
        method: 'PATCH',
        headers: { 'Prefer': 'return=representation' },
        body: updatesPayload
      });

      if (!result.error) {
        const nextImageUrl = updatesPayload.image_url ? String(updatesPayload.image_url) : '';
        if (previousImageUrl && previousImageUrl !== nextImageUrl) {
          await deleteProductImageByUrl(previousImageUrl, orgId);
        }
        return res.json({ success: true });
      }

      lastError = result.error || 'Error actualizando producto';
      if (/uuid|branch_id|branches|foreign key/i.test(lastError) && updatesPayload.branch_id) {
        delete updatesPayload.branch_id;
        continue;
      }
      const missingColMatch = lastError.match(/Could not find the '([^']+)' column of 'products'/i);
      if (missingColMatch && missingColMatch[1] && missingColMatch[1] in updatesPayload) {
        delete updatesPayload[missingColMatch[1]];
        continue;
      }
      break;
    }

    return res.status(200).json({ success: false, error: lastError });
  } catch (err: any) {
    return res.status(200).json({ success: false, error: err?.message });
  }
});

app.delete('/api/products/:sku', authenticateSupabaseRequest, async (req, res) => {
  try {
    const { sku } = req.params;
    const orgId = res.locals.supabaseContext?.organizationId;

    // Se consulta la ficha antes de borrarla para poder limpiar su foto del bucket.
    const existingRes = await authenticatedSupabaseRestRequest(res, `products?sku=eq.${encodeURIComponent(sku)}&select=id,image_url&limit=1`);
    const existingProduct = Array.isArray(existingRes.data) ? existingRes.data[0] : null;

    const result = await authenticatedSupabaseRestRequest(res, `products?sku=eq.${encodeURIComponent(sku)}&organization_id=eq.${encodeURIComponent(orgId || '')}`, {
      method: 'DELETE',
      headers: { 'Prefer': 'return=representation' }
    });

    if (result.error) {
      return res.status(200).json({ success: false, error: result.error });
    }

    if (existingProduct?.image_url) {
      await deleteProductImageByUrl(String(existingProduct.image_url), orgId);
    }
    return res.json({ success: true, data: result.data || [] });
  } catch (err: any) {
    return res.status(200).json({ success: false, error: err?.message || 'Error en servidor' });
  }
});

app.get('/api/products/:sku', async (req, res: AuthenticatedResponse) => {
  try {
    const { sku } = req.params;
    if (!sku) {
      return res.status(400).json({ success: false, error: 'SKU requerido' });
    }

    if (!res.locals?.supabaseContext) {
      const session = await resolveRequestSession(req, res);
      if (session) applySessionContext(res, session);
    }

    const result = res.locals?.supabaseContext
      ? await authenticatedSupabaseRestRequest(res, `products?sku=eq.${encodeURIComponent(sku)}&limit=1`)
      : await supabaseRestRequest(`products?sku=eq.${encodeURIComponent(sku)}&organization_id=eq.00000000-0000-0000-0000-000000000001&limit=1`);

    if (!result.error && Array.isArray(result.data) && result.data.length > 0) {
      return res.json({ success: true, data: result.data[0] });
    }

    // Producto inexistente: se responde 404 en lugar de fabricar una ficha
    // generica o rellenar con el catalogo demo.
    return res.status(404).json({
      success: false,
      error: 'Producto no encontrado.'
    });
  } catch (err: any) {
    return res.status(200).json({ success: false, error: err?.message });
  }
});

// ---------------------------------------------------------------------------
// IMÁGENES DE PRODUCTO: el archivo va a Storage y en la BD solo la URL.
// Ruta: tenants/{organización}/products/{producto}/{uuid}.webp
// ---------------------------------------------------------------------------
const PRODUCT_IMAGES_BUCKET = 'product-images';
const PRODUCT_IMAGES_DIR = path.resolve(DATA_DIR, 'product-images');
const PRODUCT_IMAGE_MAX_UPLOAD_BYTES = 1024 * 1024; // 1 MB (la comprimida ronda 250 KB)
const PRODUCT_IMAGE_ALLOWED_MIME: Record<string, string> = {
  'image/webp': 'webp',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg'
};

/** Convierte la URL pública (Supabase o disco local) en la ruta dentro del bucket. */
function productImageStoragePath(url: string, orgId?: string): string | null {
  if (!url || !orgId) return null;
  try {
    const clean = String(url).split('?')[0].split('#')[0];
    const supabaseMarker = `/storage/v1/object/public/${PRODUCT_IMAGES_BUCKET}/`;
    const localMarker = '/api/public/product-images/';
    let raw = '';
    if (clean.includes(supabaseMarker)) raw = clean.slice(clean.indexOf(supabaseMarker) + supabaseMarker.length);
    else if (clean.startsWith(localMarker)) raw = clean.slice(localMarker.length);
    else return null;

    const storagePath = decodeURIComponent(raw);
    const prefix = `tenants/${orgId}/products/`;
    if (!storagePath.startsWith(prefix)) return null;
    const rest = storagePath.slice(prefix.length);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[A-Za-z0-9._-]{1,128}$/i.test(rest)) return null;
    return storagePath;
  } catch {
    return null;
  }
}

/** Borra una imagen de producto del bucket (o del respaldo local). Nunca lanza. */
async function deleteProductImageByUrl(url: string, orgId?: string): Promise<boolean> {
  const storagePath = productImageStoragePath(url, orgId);
  if (!storagePath) return false;

  if (isSupabaseConfigured && SUPABASE_SERVICE_ROLE_KEY) {
    try {
      const removeRes = await supabaseServer.storage.from(PRODUCT_IMAGES_BUCKET).remove([storagePath]);
      if (!removeRes.error) return true;
    } catch {
      // Si Storage falla se intenta el respaldo local.
    }
  }

  try {
    const baseDir = path.resolve(PRODUCT_IMAGES_DIR);
    const filePath = path.resolve(baseDir, ...storagePath.split('/'));
    if (filePath.startsWith(baseDir + path.sep) && fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
      return true;
    }
  } catch {
    // Limpieza best-effort: no debe tumbar la operación principal.
  }
  return false;
}

app.post('/api/product-images', async (req, res: AuthenticatedResponse) => {
  try {
    const orgId = res.locals.supabaseContext?.organizationId;
    if (!orgId) {
      return res.status(401).json({ success: false, error: 'Sesión no válida. Inicia sesión de nuevo.' });
    }

    const productId = String(req.body?.productId || '').trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(productId)) {
      return res.status(400).json({ success: false, error: 'Producto inválido para guardar la imagen.' });
    }

    const mimeType = String(req.body?.mimeType || '').trim().toLowerCase();
    const ext = PRODUCT_IMAGE_ALLOWED_MIME[mimeType];
    if (!ext) {
      return res.status(400).json({ success: false, error: 'Formato de imagen no válido (se espera WebP o JPEG).' });
    }

    const rawBase64 = String(req.body?.dataBase64 || '').trim();
    const cleanBase64 = rawBase64.replace(/^data:[^;]+;base64,/, '');
    if (!cleanBase64 || !/^[A-Za-z0-9+/=\r\n]+$/.test(cleanBase64)) {
      return res.status(400).json({ success: false, error: 'Contenido de imagen inválido.' });
    }

    const buffer = Buffer.from(cleanBase64, 'base64');
    if (buffer.length === 0 || buffer.length > PRODUCT_IMAGE_MAX_UPLOAD_BYTES) {
      return res.status(400).json({ success: false, error: 'La imagen comprimida excede el tamaño máximo permitido (1 MB).' });
    }

    const fileName = `${crypto.randomUUID()}.${ext}`;
    const storagePath = `tenants/${orgId}/products/${productId}/${fileName}`;
    const contentType = mimeType === 'image/jpg' ? 'image/jpeg' : mimeType;

    // 1) Bucket de objetos de Supabase Storage
    if (isSupabaseConfigured && SUPABASE_SERVICE_ROLE_KEY) {
      try {
        let uploadRes = await supabaseServer.storage
          .from(PRODUCT_IMAGES_BUCKET)
          .upload(storagePath, buffer, { contentType, upsert: false });

        if (uploadRes.error && /not found|bucket/i.test(uploadRes.error.message || '')) {
          await supabaseServer.storage.createBucket(PRODUCT_IMAGES_BUCKET, {
            public: true,
            fileSizeLimit: PRODUCT_IMAGE_MAX_UPLOAD_BYTES,
            allowedMimeTypes: ['image/webp', 'image/jpeg']
          });
          uploadRes = await supabaseServer.storage
            .from(PRODUCT_IMAGES_BUCKET)
            .upload(storagePath, buffer, { contentType, upsert: false });
        }

        if (!uploadRes.error) {
          const publicUrl = supabaseServer.storage.from(PRODUCT_IMAGES_BUCKET).getPublicUrl(storagePath)?.data?.publicUrl;
          if (publicUrl) {
            return res.json({ success: true, data: { url: publicUrl, path: storagePath, storage: 'supabase' } });
          }
        }
      } catch (storageErr) {
        console.warn('Aviso subiendo imagen de producto a Supabase Storage, usando respaldo local:', storageErr);
      }
    }

    // 2) Respaldo local por tenant/producto si Storage no está disponible
    const baseDir = path.resolve(PRODUCT_IMAGES_DIR);
    const targetDir = path.resolve(baseDir, 'tenants', orgId, 'products', productId);
    if (!targetDir.startsWith(baseDir + path.sep)) {
      return res.status(403).json({ success: false, error: 'Ruta de almacenamiento inválida.' });
    }
    fs.mkdirSync(targetDir, { recursive: true });
    fs.writeFileSync(path.resolve(targetDir, fileName), buffer);

    const localUrl = `/api/public/product-images/tenants/${encodeURIComponent(orgId)}/products/${encodeURIComponent(productId)}/${encodeURIComponent(fileName)}`;
    return res.json({ success: true, data: { url: localUrl, path: storagePath, storage: 'local' } });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Error subiendo la imagen del producto.' });
  }
});

// Limpieza explícita (p. ej. si la imagen se subió pero la ficha no se pudo guardar).
app.delete('/api/product-images', async (req, res: AuthenticatedResponse) => {
  const orgId = res.locals.supabaseContext?.organizationId;
  if (!orgId) {
    return res.status(401).json({ success: false, error: 'Sesión no válida. Inicia sesión de nuevo.' });
  }
  const url = String(req.body?.url || '').trim();
  const removed = await deleteProductImageByUrl(url, orgId);
  return res.json({ success: true, data: { removed } });
});

// Lectura pública del respaldo local de imágenes de producto.
app.get('/api/public/product-images/tenants/:orgId/products/:productId/:fileName', (req, res) => {
  const orgId = String(req.params.orgId || '').trim();
  const productId = String(req.params.productId || '').trim();
  const fileName = String(req.params.fileName || '').trim();
  if (
    !/^[a-zA-Z0-9_-]{2,64}$/.test(orgId) ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(productId) ||
    !/^[A-Za-z0-9._-]{3,128}$/.test(fileName)
  ) {
    return res.status(400).json({ success: false, error: 'Ruta de archivo inválida.' });
  }

  const baseDir = path.resolve(PRODUCT_IMAGES_DIR);
  const resolvedPath = path.resolve(baseDir, 'tenants', orgId, 'products', productId, fileName);
  if (!resolvedPath.startsWith(baseDir + path.sep)) {
    return res.status(403).json({ success: false, error: 'Acceso denegado.' });
  }
  if (!fs.existsSync(resolvedPath)) {
    return res.status(404).json({ success: false, error: 'Archivo no encontrado.' });
  }

  const ext = path.extname(fileName).replace(/^\./, '').toLowerCase();
  res.setHeader('Content-Type', ext === 'webp' ? 'image/webp' : 'image/jpeg');
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  return res.sendFile(resolvedPath);
});

app.get(['/api/products/:sku/stock', '/api/stock/:sku'], async (req, res: AuthenticatedResponse) => {
  try {
    const { sku } = req.params;
    if (!sku) {
      return res.status(400).json({ success: false, error: 'SKU requerido' });
    }

    if (!res.locals?.supabaseContext) {
      const session = await resolveRequestSession(req, res);
      if (session) applySessionContext(res, session);
    }

    const result = res.locals?.supabaseContext
      ? await authenticatedSupabaseRestRequest(res, `products?sku=eq.${encodeURIComponent(sku)}&select=stock&limit=1`)
      : await supabaseRestRequest(`products?sku=eq.${encodeURIComponent(sku)}&organization_id=eq.00000000-0000-0000-0000-000000000001&select=stock&limit=1`);

    if (!result.error && Array.isArray(result.data) && result.data.length > 0) {
      return res.json({ success: true, sku, stock: Number(result.data[0].stock) || 0 });
    }

    return res.json({ success: true, sku, stock: 0 });
  } catch (err: any) {
    return res.status(200).json({ success: true, sku: req.params.sku, stock: 0 });
  }
});

app.patch('/api/products/:sku/stock', authenticateSupabaseRequest, async (req, res) => {
  try {
    const { sku } = req.params;
    const { stock } = req.body;

    let result;
    if ((res as AuthenticatedResponse).locals?.supabaseContext) {
      result = await authenticatedSupabaseRestRequest(res, `products?sku=eq.${encodeURIComponent(sku)}`, {
        method: 'PATCH',
        body: { stock }
      });
    } else {
      result = await supabaseRestRequest(`products?sku=eq.${encodeURIComponent(sku)}`, {
        method: 'PATCH',
        body: { stock }
      });
    }

    if (result.error) {
      return res.status(200).json({ success: false, error: result.error });
    }
    return res.json({ success: true });
  } catch (err: any) {
    return res.status(200).json({ success: false, error: err?.message });
  }
});

// ---------------------------------------------------------------------------
// 4.B INVENTORY MOVEMENTS AND ADJUSTMENTS PROXY
// ---------------------------------------------------------------------------
const INVENTORY_ADJUSTMENTS_FILE = path.resolve(DATA_DIR, 'inventory_adjustments.json');

function loadPersistedAdjustments(orgId?: string): any[] {
  try {
    if (fs.existsSync(INVENTORY_ADJUSTMENTS_FILE)) {
      const content = fs.readFileSync(INVENTORY_ADJUSTMENTS_FILE, 'utf-8');
      const list = JSON.parse(content);
      if (Array.isArray(list)) {
        if (orgId) {
          return list.filter((item: any) => !item.organization_id || item.organization_id === orgId);
        }
        return list;
      }
    }
  } catch (err) {
    console.warn('Aviso cargando ajustes persistentes:', err);
  }
  return [];
}

function savePersistedAdjustment(adjustment: any) {
  try {
    const dir = path.dirname(INVENTORY_ADJUSTMENTS_FILE);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const current = loadPersistedAdjustments();
    const existingIdx = current.findIndex(
      (a: any) => a.id === adjustment.id || (a.doc_number && a.doc_number === adjustment.doc_number && a.sku === adjustment.sku)
    );
    if (existingIdx >= 0) {
      current[existingIdx] = { ...current[existingIdx], ...adjustment };
    } else {
      current.unshift(adjustment);
    }
    fs.writeFileSync(INVENTORY_ADJUSTMENTS_FILE, JSON.stringify(current.slice(0, 500), null, 2), 'utf-8');
  } catch (err) {
    console.warn('Aviso guardando ajuste persistente:', err);
  }
}

app.get('/api/inventory/movements', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  try {
    // Resolver orgId y token (ya sea desde sesión de usuario o entorno predeterminado)
    let orgId = (res as AuthenticatedResponse).locals?.supabaseContext?.organizationId;
    let token = (res as AuthenticatedResponse).locals?.supabaseContext?.accessToken;

    if (!orgId) {
      const match = (req.header('Authorization') || '').match(/^Bearer\s+(.+)$/i);
      if (match && match[1]) {
        try {
          const { data: userData } = await supabaseServer.auth.getUser(match[1]);
          if (userData?.user) {
            token = match[1];
            // El servidor ya usa la clave de servicio: no hace falta un cliente
            // por usuario para leer la membresia.
            const { data: mem } = await supabaseServer
              .from('organization_members')
              .select('organization_id')
              .eq('user_id', userData.user.id)
              .limit(1)
              .maybeSingle();
            if (mem?.organization_id) {
              orgId = mem.organization_id;
            }
          }
        } catch {
          // ignore
        }
      }
    }

    if (!orgId) {
      orgId = '00000000-0000-0000-0000-000000000001';
    }

    // Helper para consultar Supabase con el token disponible o anon
    const queryDb = (endpoint: string, options = {}) => {
      if (token) {
        return supabaseRestRequest(endpoint, options, token);
      }
      return supabaseRestRequest(endpoint, options, SUPABASE_ANON_KEY);
    };

    // Consultar movimientos, ventas y compras en paralelo (antes 3 viajes en serie).
    const [movRes, salesRes, purchasesRes] = await Promise.all([
      queryDb(`inventory_movements?organization_id=eq.${encodeURIComponent(orgId)}&select=*&order=created_at.desc`).catch(() => ({ error: 'err', data: null })),
      queryDb(`sales?organization_id=eq.${encodeURIComponent(orgId)}&status=eq.COMPLETADA&select=id,doc_number,doc_type,created_at,exchange_rate,customers(id,name),sale_items(*)&order=created_at.desc&limit=250`),
      queryDb(`purchases?organization_id=eq.${encodeURIComponent(orgId)}&status=eq.COMPLETADA&select=id,doc_number,invoice_number,purchase_date,created_at,exchange_rate,suppliers(id,name),purchase_items(*)&order=created_at.desc&limit=250`)
    ]);

    let rawMovements: any[] = (!movRes.error && Array.isArray(movRes.data)) ? movRes.data : [];

    // Cargar ajustes históricos y persistentes locales
    const persistedAdjustments = loadPersistedAdjustments(orgId);
    const loggedKeys = new Set(rawMovements.map((m: any) => `${m.doc_number}-${m.sku}`));

    for (const adj of persistedAdjustments) {
      const key = `${adj.doc_number}-${adj.sku}`;
      if (!loggedKeys.has(key)) {
        rawMovements.push(adj);
        loggedKeys.add(key);
      }
    }

    const loggedDocKeys = new Set(rawMovements.map((m: any) => `${m.doc_number}-${m.sku}`));

    const syntheticSalesMovements: any[] = [];
    if (!salesRes.error && Array.isArray(salesRes.data)) {
      for (const sale of salesRes.data) {
        const items = Array.isArray(sale.sale_items) ? sale.sale_items : [];
        const clientName = sale.customers?.name || 'Cliente Mostrador';
        for (const item of items) {
          const docKey = `${sale.doc_number}-${item.sku}`;
          if (loggedDocKeys.has(docKey)) continue;

          syntheticSalesMovements.push({
            id: `sale-${item.id || item.sku}-${sale.id}`,
            organization_id: orgId,
            sku: item.sku,
            product_name: item.name,
            movement_type: 'VENTA',
            doc_type: sale.doc_type || 'FACTURA',
            doc_number: sale.doc_number,
            entity_type: 'CLIENTE',
            entity_name: clientName,
            quantity: -Math.abs(Number(item.quantity) || 1),
            unit_price_usd: Number(item.unit_price_usd) || 0,
            unit_cost_usd: 0,
            exchange_rate: Number(sale.exchange_rate) || 0,
            total_usd: Number(item.total_usd) || 0,
            total_ves: Number(item.total_ves) || (Number(item.total_usd) * Number(sale.exchange_rate)),
            previous_stock: 0,
            new_stock: 0,
            reason: `Venta POS (${sale.doc_type || 'Factura'} #${sale.doc_number})`,
            notes: null,
            created_at: sale.created_at
          });
        }
      }
    }

    const syntheticPurchasesMovements: any[] = [];
    if (!purchasesRes.error && Array.isArray(purchasesRes.data)) {
      for (const pur of purchasesRes.data) {
        const items = Array.isArray(pur.purchase_items) ? pur.purchase_items : [];
        const supplierName = pur.suppliers?.name || 'Proveedor';
        for (const item of items) {
          const docKey = `${pur.doc_number}-${item.sku}`;
          if (loggedDocKeys.has(docKey)) continue;

          syntheticPurchasesMovements.push({
            id: `pur-${item.id || item.sku}-${pur.id}`,
            organization_id: orgId,
            sku: item.sku,
            product_name: item.name,
            movement_type: 'COMPRA',
            doc_type: 'COMPRA',
            doc_number: pur.invoice_number || pur.doc_number,
            entity_type: 'PROVEEDOR',
            entity_name: supplierName,
            quantity: Math.abs(Number(item.quantity) || 1),
            unit_price_usd: 0,
            unit_cost_usd: Number(item.unit_cost_usd) || 0,
            exchange_rate: Number(pur.exchange_rate) || 0,
            total_usd: Number(item.total_usd) || 0,
            total_ves: Number(item.total_ves) || (Number(item.total_usd) * Number(pur.exchange_rate)),
            previous_stock: 0,
            new_stock: 0,
            reason: `Compra interna (${pur.invoice_number || pur.doc_number})`,
            notes: null,
            created_at: pur.created_at || pur.purchase_date
          });
        }
      }
    }

    // 4. Unificar y ordenar cronológicamente
    const allMovements = [...rawMovements, ...syntheticSalesMovements, ...syntheticPurchasesMovements].sort((a, b) => {
      const timeA = new Date(a.created_at).getTime() || 0;
      const timeB = new Date(b.created_at).getTime() || 0;
      return timeB - timeA;
    });

    return res.json({ success: true, data: allMovements });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Error consultando movimientos de inventario' });
  }
});

app.post('/api/inventory/adjustments', async (req, res) => {
  try {
    let orgId = (res as AuthenticatedResponse).locals?.supabaseContext?.organizationId;
    let token = (res as AuthenticatedResponse).locals?.supabaseContext?.accessToken;

    if (!orgId) {
      const match = (req.header('Authorization') || '').match(/^Bearer\s+(.+)$/i);
      if (match && match[1]) {
        try {
          const { data: userData } = await supabaseServer.auth.getUser(match[1]);
          if (userData?.user) {
            token = match[1];
            // El servidor ya usa la clave de servicio: no hace falta un cliente
            // por usuario para leer la membresia.
            const { data: mem } = await supabaseServer
              .from('organization_members')
              .select('organization_id')
              .eq('user_id', userData.user.id)
              .limit(1)
              .maybeSingle();
            if (mem?.organization_id) {
              orgId = mem.organization_id;
            }
          }
        } catch {
          // ignore
        }
      }
    }

    if (!orgId) {
      orgId = '00000000-0000-0000-0000-000000000001';
    }

    const queryDb = (endpoint: string, options = {}) => {
      if (token) {
        return supabaseRestRequest(endpoint, options, token);
      }
      return supabaseRestRequest(endpoint, options, SUPABASE_ANON_KEY);
    };

    const {
      sku,
      adjustment_type,
      quantity,
      reason,
      notes,
      doc_number,
      unit_cost_usd,
      unit_price_usd,
      exchange_rate
    } = req.body || {};

    if (!sku || !adjustment_type || quantity === undefined) {
      return res.status(400).json({ success: false, error: 'El producto, el tipo de ajuste y la cantidad son obligatorios.' });
    }

    // 1. Obtener producto de Supabase
    const prodRes = await queryDb(
      `products?organization_id=eq.${encodeURIComponent(orgId)}&sku=eq.${encodeURIComponent(sku)}&limit=1`
    );

    if (prodRes.error || !Array.isArray(prodRes.data) || prodRes.data.length === 0) {
      return res.status(404).json({ success: false, error: `Producto con código ${sku} no encontrado en catálogo.` });
    }

    const product = prodRes.data[0];
    const prevStock = Number(product.stock) || 0;
    const numQty = Math.abs(Number(quantity) || 0);

    let nextStock = prevStock;
    let netDelta = 0;
    let movType = 'AJUSTE_ENTRADA';

    if (adjustment_type === 'ENTRADA') {
      nextStock = prevStock + numQty;
      netDelta = numQty;
      movType = 'AJUSTE_ENTRADA';
    } else if (adjustment_type === 'SALIDA') {
      nextStock = Math.max(0, prevStock - numQty);
      netDelta = -numQty;
      movType = 'AJUSTE_SALIDA';
    } else if (adjustment_type === 'CORRECCION') {
      nextStock = Math.max(0, Number(quantity) || 0);
      netDelta = nextStock - prevStock;
      movType = 'AJUSTE_CORRECCION';
    } else {
      return res.status(400).json({ success: false, error: 'Tipo de ajuste no reconocido.' });
    }

    await ensureRatesReadyForOrg(orgId);
    const rate = resolveTransactionRate(exchange_rate, orgId).rate;
    const unitVal = Number(unit_cost_usd) || Number(product.cost_usd) || Number(product.price_usd) || 0;
    const totalUsd = roundMoney(Math.abs(netDelta) * unitVal);
    const totalVes = roundMoney(totalUsd * rate);

    const autoDoc = doc_number && doc_number.trim()
      ? doc_number.trim()
      : `AJU-${String(Math.floor(1000 + Math.random() * 9000))}`;

    // 2. Actualizar stock en tabla products
    const updateProdRes = await queryDb(
      `products?organization_id=eq.${encodeURIComponent(orgId)}&sku=eq.${encodeURIComponent(sku)}`,
      {
        method: 'PATCH',
        body: { stock: nextStock }
      }
    );

    if (updateProdRes.error) {
      return res.status(500).json({ success: false, error: `No se pudo actualizar el stock en Supabase: ${updateProdRes.error}` });
    }

    // 3. Insertar movimiento en inventory_movements (si la tabla existe)
    const movementPayload = {
      organization_id: orgId,
      branch_id: product.branch_id || null,
      product_id: product.id || null,
      sku: product.sku,
      product_name: product.name,
      movement_type: movType,
      doc_type: 'AJUSTE',
      doc_number: autoDoc,
      entity_type: 'INTERNO',
      entity_name: 'Ajuste manual de stock',
      quantity: netDelta,
      unit_cost_usd: Number(product.cost_usd) || 0,
      unit_price_usd: Number(product.price_usd) || 0,
      exchange_rate: rate,
      total_usd: totalUsd,
      total_ves: totalVes,
      previous_stock: prevStock,
      new_stock: nextStock,
      reason: reason || 'Ajuste manual de inventario',
      notes: notes || null,
      created_at: new Date().toISOString()
    };

    let createdMovement = movementPayload;
    try {
      const movInsertRes = await queryDb('inventory_movements', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: movementPayload
      });
      if (!movInsertRes.error && movInsertRes.data && Array.isArray(movInsertRes.data) && movInsertRes.data[0]) {
        createdMovement = movInsertRes.data[0];
      }
    } catch {
      // ignore si la tabla inventory_movements no existe
    }

    // Persistir en almacenamiento local para garantizar que nunca se pierda
    savePersistedAdjustment(createdMovement);

    return res.json({
      success: true,
      data: createdMovement,
      new_stock: nextStock
    });
  } catch (err: any) {
    if (sendRateUnavailable(res, err)) return;
    return res.status(500).json({ success: false, error: err?.message || 'Error registrando ajuste de inventario' });
  }
});

// ---------------------------------------------------------------------------
// 4.C ORDERS & COMMERCE PROXY (PUBLIC STORE & CONTROL DE PEDIDOS)
// ---------------------------------------------------------------------------
const ORDERS_FILE = path.resolve(DATA_DIR, 'orders.json');

function loadPersistedOrders(orgId?: string): any[] {
  try {
    if (fs.existsSync(ORDERS_FILE)) {
      const content = fs.readFileSync(ORDERS_FILE, 'utf-8');
      const list = JSON.parse(content);
      if (Array.isArray(list)) {
        if (orgId) {
          return list.filter((item: any) => !item.organization_id || item.organization_id === orgId);
        }
        return list;
      }
    }
  } catch (err) {
    console.warn('Aviso cargando pedidos persistentes:', err);
  }
  return [];
}

function savePersistedOrder(order: any) {
  try {
    const dir = path.dirname(ORDERS_FILE);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const current = loadPersistedOrders();
    const existingIdx = current.findIndex(
      (o: any) => o.id === order.id || (o.order_number && o.order_number === order.order_number)
    );
    if (existingIdx >= 0) {
      current[existingIdx] = { ...current[existingIdx], ...order };
    } else {
      current.unshift(order);
    }
    fs.writeFileSync(ORDERS_FILE, JSON.stringify(current.slice(0, 500), null, 2), 'utf-8');
  } catch (err) {
    console.warn('Aviso guardando pedido persistente:', err);
  }
}

app.get('/api/orders', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  try {
    let orgId = (res as AuthenticatedResponse).locals?.supabaseContext?.organizationId;
    if (!orgId) {
      orgId = '00000000-0000-0000-0000-000000000001';
    }

    let dbOrders: any[] = [];
    try {
      const token = (res as AuthenticatedResponse).locals?.supabaseContext?.accessToken;
      // El pedido pertenece al inquilino: nunca se lista la tabla completa.
      const ordersEndpoint = `orders?select=*,order_items(*)&organization_id=eq.${encodeURIComponent(orgId)}&order=created_at.desc`;
      const queryRes = token
        ? await supabaseRestRequest(ordersEndpoint, {}, token)
        : await supabaseRestRequest(ordersEndpoint);
      if (!queryRes.error && Array.isArray(queryRes.data)) {
        dbOrders = queryRes.data.map((o: any) => ({
          ...o,
          items: Array.isArray(o.order_items) && o.order_items.length > 0 ? o.order_items : (o.items || [])
        }));
      }
    } catch {
      // Supabase table may not exist yet
    }

    const localOrders = loadPersistedOrders(orgId);
    const dbOrderNumbers = new Set(dbOrders.map((o: any) => o.order_number || o.id));

    for (const lOrder of localOrders) {
      if (!dbOrderNumbers.has(lOrder.order_number) && !dbOrderNumbers.has(lOrder.id)) {
        dbOrders.push(lOrder);
        dbOrderNumbers.add(lOrder.order_number || lOrder.id);
      }
    }

    dbOrders.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

    return res.json({ success: true, data: dbOrders });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Error consultando pedidos' });
  }
});

app.post('/api/orders', async (req, res) => {
  // Compra publica: cualquiera puede comprar, pero no se permite inundar el endpoint.
  const orderLimit = checkRateLimit(`orders:${getClientIp(req)}`, 10, 60 * 60_000);
  if (!orderLimit.allowed) {
    return res.status(429).json({
      success: false,
      error: `Has alcanzado el límite de pedidos por hora. Espera ${orderLimit.retryAfterSeconds} segundos.`
    });
  }

  try {
    const {
      customer_name,
      customer_phone,
      customer_email,
      customer_doc,
      delivery_method = 'RETIRO',
      delivery_address = '',
      delivery_instructions = '',
      payment_method = 'PAGO_MOVIL',
      payment_reference = null,
      currency = 'USD',
      exchange_rate,
      items = [],
      notes = '',
      branch_id = null,
      branch_name = 'Sede Principal'
    } = req.body || {};

    if (!customer_name || typeof customer_name !== 'string' || !customer_name.trim()) {
      return res.status(400).json({ success: false, error: 'El nombre del cliente es obligatorio.' });
    }

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ success: false, error: 'El pedido debe contener al menos un producto.' });
    }

    // Si hay sesion iniciada, el pedido se vincula a la cuenta del cliente para
    // que aparezca en su portal. La sesion es la fuente de verdad: el correo
    // que envien el navegador solo se usa si no hay sesion.
    let sessionEmail = '';
    try {
      const session = await resolveRequestSession(req, res as AuthenticatedResponse);
      // El modo local guarda el correo en `local`; el modo Supabase, en `remote`.
      sessionEmail = (
        session?.remote?.user?.email ||
        session?.local?.email ||
        ''
      )
        .trim()
        .toLowerCase();
    } catch {
      sessionEmail = '';
    }
    const effectiveCustomerEmail = sessionEmail || (typeof customer_email === 'string' ? customer_email.trim() : '');

    // Resolver organización del pedido: sesión autenticada > store_slug / organization_id público > default
    let orderOrgId = (res as AuthenticatedResponse).locals?.supabaseContext?.organizationId || '';
    const requestedSlug = typeof req.body?.store_slug === 'string' ? req.body.store_slug.trim() : '';
    const requestedOrgId = typeof req.body?.organization_id === 'string' ? req.body.organization_id.trim() : '';
    if (!orderOrgId && requestedSlug) {
      const matchedOrg = await findOrganizationBySlug(requestedSlug, 'id');
      if (matchedOrg?.id) orderOrgId = matchedOrg.id;
    }
    if (!orderOrgId && requestedOrgId && /^[0-9a-f-]{36}$/i.test(requestedOrgId)) {
      orderOrgId = requestedOrgId;
    }
    if (!orderOrgId) {
      orderOrgId = '00000000-0000-0000-0000-000000000001';
    }

    // Ruta pública: preparar e hidratar la tasa de la organización resuelta.
    await ensureRatesReadyForOrg(orderOrgId);
    // Tasa del pedido resuelta en el servidor (nunca 1 ni una tasa vieja).
    const effectiveRate = resolveTransactionRate(exchange_rate, orderOrgId).rate;

    // 0. Validación previa de existencia en inventario (bloquear stock insuficiente o negativo)
    // El precio de cada línea sale del catálogo del servidor, nunca del navegador.
    const catalogBySku = new Map<string, any>();
    for (const rawItem of items) {
      const itemSku = String(rawItem?.sku || '').trim();
      if (!itemSku) {
        return res.status(400).json({ success: false, error: 'Cada producto del pedido debe tener un código (SKU).' });
      }
      const reqQty = Math.max(1, Number(rawItem.quantity) || 1);

      const prodRes = await supabaseServiceRestRequest(
        `products?sku=eq.${encodeURIComponent(itemSku)}&organization_id=eq.${encodeURIComponent(orderOrgId)}&limit=1`
      );
      const prod = !prodRes.error && Array.isArray(prodRes.data) ? prodRes.data[0] : null;
      if (!prod) {
        return res.status(400).json({
          success: false,
          error: `El producto con código ${itemSku} no está disponible en la tienda.`
        });
      }
      const currentStock = Number(prod.stock) || 0;
      if (currentStock < reqQty) {
        return res.status(400).json({
          success: false,
          error: `Stock insuficiente para "${prod.name || rawItem.name}" (SKU: ${itemSku}). Disponible: ${currentStock}, Cantidad solicitada: ${reqQty}. El sistema no permite ventas sin stock o en negativo.`
        });
      }
      catalogBySku.set(itemSku, prod);
    }

    const currentOrders = loadPersistedOrders();
    const nextSeq = currentOrders.length + 1;
    const orderNumber = `PED-${String(nextSeq).padStart(8, '0')}`;
    const orderId = `ord-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

    let subtotalUSD = 0;
    const processedItems = items.map((item: any, idx: number) => {
      const qty = Math.max(1, Number(item.quantity) || 1);
      const catalogProduct = catalogBySku.get(String(item.sku || '').trim());
      // Precio y nombre del catálogo del servidor: el navegador no los decide.
      const unitPrice = roundMoney(Number(catalogProduct?.price_usd) || 0);
      const lineTotalUSD = roundMoney(qty * unitPrice);
      const { vesAmount: lineTotalVES } = calculateTransactionVES(lineTotalUSD, effectiveRate);
      subtotalUSD += lineTotalUSD;

      return {
        id: `item-${orderId}-${idx + 1}`,
        order_id: orderId,
        product_id: catalogProduct?.id || item.product_id || null,
        sku: String(item.sku || '').trim(),
        name: catalogProduct?.name || item.name || 'Producto',
        quantity: qty,
        unit_price_usd: unitPrice,
        total_usd: lineTotalUSD,
        total_ves: lineTotalVES
      };
    });

    const { vesAmount: totalVES } = calculateTransactionVES(subtotalUSD, effectiveRate);
    const totalUSD = roundMoney(subtotalUSD);
    const nowIso = new Date().toISOString();

    const newOrder = {
      id: orderId,
      organization_id: orderOrgId,
      branch_id,
      branch_name,
      order_number: orderNumber,
      customer_name: customer_name.trim(),
      customer_phone: customer_phone ? String(customer_phone).trim() : '',
      customer_email: effectiveCustomerEmail,
      customer_doc: customer_doc ? String(customer_doc).trim() : '',
      delivery_method: delivery_method === 'DOMICILIO' ? 'DOMICILIO' : 'RETIRO',
      delivery_address: delivery_address ? String(delivery_address).trim() : '',
      delivery_instructions: delivery_instructions ? String(delivery_instructions).trim() : '',
      delivery_status: 'RECIBIDO',
      payment_method,
      // El estado de pago lo fija el servidor: una referencia escrita por el
      // comprador no es un pago verificado. El personal lo confirma después.
      payment_status: 'PENDIENTE',
      payment_reference: payment_reference ? String(payment_reference).trim() : null,
      currency: currency === 'VES' ? 'VES' : 'USD',
      exchange_rate: effectiveRate,
      is_future_rate: isFutureRateAppliedForOrg(orderOrgId),
      subtotal_usd: totalUSD,
      total_usd: totalUSD,
      total_ves: totalVES,
      notes: notes ? String(notes).trim() : '',
      activity_history: [
        {
          timestamp: nowIso,
          action: 'PEDIDO_CREADO',
          description: `Pedido ${orderNumber} registrado exitosamente (${delivery_method})`,
          user: customer_name.trim()
        }
      ],
      items: processedItems,
      completed_at: null,
      created_at: nowIso,
      updated_at: nowIso
    };

    // 1. Persistir en archivo seguro local
    savePersistedOrder(newOrder);

    // 2. Descontar stock de productos y registrar movimiento en inventario en tiempo real
    for (const it of processedItems) {
      if (!it.sku) continue;
      try {
        const prodRes = await supabaseServiceRestRequest(
          `products?sku=eq.${encodeURIComponent(it.sku)}&organization_id=eq.${encodeURIComponent(orderOrgId)}&limit=1`
        );
        if (!prodRes.error && Array.isArray(prodRes.data) && prodRes.data[0]) {
          const currentProd = prodRes.data[0];
          const prevStock = Number(currentProd.stock) || 0;
          const newStock = Math.max(0, prevStock - it.quantity);
          await supabaseServiceRestRequest(
            `products?sku=eq.${encodeURIComponent(it.sku)}&organization_id=eq.${encodeURIComponent(orderOrgId)}`,
            {
            method: 'PATCH',
            body: { stock: newStock }
          });

          // Registrar movimiento en inventory_movements o respaldo local
          const movementData = {
            organization_id: newOrder.organization_id,
            branch_id: newOrder.branch_id || currentProd.branch_id || null,
            product_id: currentProd.id || null,
            sku: it.sku,
            product_name: currentProd.name || it.name,
            movement_type: 'VENTA',
            doc_type: 'PEDIDO_WEB',
            doc_number: newOrder.order_number,
            entity_type: 'CLIENTE',
            entity_name: newOrder.customer_name,
            quantity: -it.quantity,
            unit_cost_usd: Number(currentProd.cost_usd) || 0,
            unit_price_usd: it.unit_price_usd,
            exchange_rate: effectiveRate,
            total_usd: it.total_usd,
            total_ves: it.total_ves,
            previous_stock: prevStock,
            new_stock: newStock,
            reason: `Venta E-Commerce / Pedido Web #${newOrder.order_number}`,
            created_at: nowIso
          };

          try {
            await supabaseRestRequest('inventory_movements', {
              method: 'POST',
              body: movementData
            });
          } catch {
            // Guardar en respaldo persistente local si tabla aún no existe en Supabase
            savePersistedAdjustment({ ...movementData, id: `mov-order-${it.sku}-${orderId}` });
          }
        }
      } catch (stockErr) {
        console.warn('Error descontando stock en pedido web:', stockErr);
      }
    }

    // 3. Intentar inserción en Supabase si la tabla orders existe
    try {
      const sbOrderPayload = {
        id: orderId,
        organization_id: newOrder.organization_id,
        branch_id: newOrder.branch_id,
        order_number: newOrder.order_number,
        customer_name: newOrder.customer_name,
        customer_phone: newOrder.customer_phone,
        customer_email: newOrder.customer_email,
        customer_doc: newOrder.customer_doc,
        delivery_method: newOrder.delivery_method,
        delivery_address: newOrder.delivery_address,
        delivery_instructions: newOrder.delivery_instructions,
        delivery_status: newOrder.delivery_status,
        payment_method: newOrder.payment_method,
        payment_status: newOrder.payment_status,
        payment_reference: newOrder.payment_reference,
        currency: newOrder.currency,
        exchange_rate: newOrder.exchange_rate,
        is_future_rate: newOrder.is_future_rate,
        subtotal_usd: newOrder.subtotal_usd,
        total_usd: newOrder.total_usd,
        total_ves: newOrder.total_ves,
        notes: newOrder.notes,
        activity_history: newOrder.activity_history,
        created_at: newOrder.created_at,
        updated_at: newOrder.updated_at
      };
      await supabaseRestRequest('orders', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: sbOrderPayload
      });

      const sbItemsPayload = processedItems.map((pi: any) => ({
        order_id: orderId,
        sku: pi.sku,
        name: pi.name,
        quantity: pi.quantity,
        unit_price_usd: pi.unit_price_usd,
        total_usd: pi.total_usd,
        total_ves: pi.total_ves
      }));
      await supabaseRestRequest('order_items', {
        method: 'POST',
        body: sbItemsPayload
      });
    } catch {
      // ignore
    }

    return res.json({ success: true, data: newOrder });
  } catch (err: any) {
    if (sendRateUnavailable(res, err)) return;
    return res.status(500).json({ success: false, error: err?.message || 'Error procesando pedido' });
  }
});

app.patch('/api/orders/:id/delivery-status', async (req, res) => {
  try {
    const { id } = req.params;
    const { status, user = 'Operador', notes } = req.body || {};
    const validStatuses = ['RECIBIDO', 'PREPARADO', 'LISTO_PARA_ENTREGAR', 'EN_CAMINO', 'ENTREGADO', 'CANCELADO'];
    if (!status || !validStatuses.includes(status)) {
      return res.status(400).json({ success: false, error: 'Estado de entrega no válido.' });
    }

    const currentOrders = loadPersistedOrders();
    const orderIdx = currentOrders.findIndex((o: any) => o.id === id || o.order_number === id);
    if (orderIdx === -1) {
      return res.status(404).json({ success: false, error: 'Pedido no encontrado.' });
    }

    const order = currentOrders[orderIdx];
    const prevStatus = order.delivery_status;

    // Reglas de transición de estado
    if (prevStatus === 'CANCELADO' && status !== 'CANCELADO') {
      return res.status(400).json({ success: false, error: 'Un pedido cancelado no puede reactivarse directamente.' });
    }
    if (prevStatus === 'ENTREGADO' && status !== 'ENTREGADO') {
      return res.status(400).json({ success: false, error: 'El pedido ya fue entregado y no puede retroceder de estado.' });
    }

    const nowIso = new Date().toISOString();
    order.delivery_status = status;
    order.updated_at = nowIso;
    if (status === 'ENTREGADO') {
      order.completed_at = nowIso;
    }

    const auditEntry = {
      timestamp: nowIso,
      action: 'CAMBIO_ESTADO_ENTREGA',
      description: `Estado de entrega actualizado: ${prevStatus} → ${status}${notes ? ` (${notes})` : ''}`,
      user: String(user)
    };
    if (!Array.isArray(order.activity_history)) order.activity_history = [];
    order.activity_history.push(auditEntry);

    savePersistedOrder(order);

    // Intentar actualizar en Supabase si está disponible
    try {
      await supabaseRestRequest(`orders?id=eq.${encodeURIComponent(order.id)}`, {
        method: 'PATCH',
        body: {
          delivery_status: status,
          completed_at: order.completed_at,
          updated_at: nowIso,
          activity_history: order.activity_history
        }
      });
    } catch {
      // ignore
    }

    return res.json({ success: true, data: order });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Error actualizando estado de entrega' });
  }
});

app.patch('/api/orders/:id/payment-status', async (req, res) => {
  try {
    const { id } = req.params;
    const { status, user = 'Operador', reference } = req.body || {};
    const validStatuses = ['PENDIENTE', 'PAGADO', 'REEMBOLSADO'];
    if (!status || !validStatuses.includes(status)) {
      return res.status(400).json({ success: false, error: 'Estado de pago no válido.' });
    }

    const currentOrders = loadPersistedOrders();
    const orderIdx = currentOrders.findIndex((o: any) => o.id === id || o.order_number === id);
    if (orderIdx === -1) {
      return res.status(404).json({ success: false, error: 'Pedido no encontrado.' });
    }

    const order = currentOrders[orderIdx];
    const prevStatus = order.payment_status;
    const nowIso = new Date().toISOString();

    order.payment_status = status;
    if (reference) order.payment_reference = reference;
    order.updated_at = nowIso;

    const auditEntry = {
      timestamp: nowIso,
      action: 'CAMBIO_ESTADO_PAGO',
      description: `Estado del pago actualizado: ${prevStatus} → ${status}${reference ? ` (Ref: ${reference})` : ''}`,
      user: String(user)
    };
    if (!Array.isArray(order.activity_history)) order.activity_history = [];
    order.activity_history.push(auditEntry);

    savePersistedOrder(order);

    // Intentar actualizar en Supabase
    try {
      await supabaseRestRequest(`orders?id=eq.${encodeURIComponent(order.id)}`, {
        method: 'PATCH',
        body: {
          payment_status: status,
          payment_reference: order.payment_reference,
          updated_at: nowIso,
          activity_history: order.activity_history
        }
      });
    } catch {
      // ignore
    }

    return res.json({ success: true, data: order });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Error actualizando estado de pago' });
  }
});

const DEFAULT_PUBLIC_BUSINESS_PROFILE = {
  businessName: 'Shop Frenyer',
  rif: 'J-00000000-1',
  phone: '+584120000000',
  whatsapp: '+58412000000',
  email: 'frenyer@correo.com',
  address: 'Barinas',
  slogan: 'Tienda Online Oficial',
  logo: null as string | null,
  favicon: null as string | null
};

function buildSlugFromName(text?: string | null): string {
  const clean = String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^\w-]+/g, '')
    .replace(/--+/g, '-')
    .replace(/^-+|-+$/g, '');
  return clean || 'shop-frenyer';
}

async function findOrganizationBySlug(slug: string, selectCols: string): Promise<any | null> {
  const cleanSlug = buildSlugFromName(slug);
  const directRes = await supabaseServiceRestRequest(
    `organizations?select=${selectCols}&slug=eq.${encodeURIComponent(slug)}&limit=1`
  );
  if (!directRes.error && Array.isArray(directRes.data) && directRes.data.length > 0) {
    return directRes.data[0];
  }
  if (cleanSlug !== slug) {
    const normRes = await supabaseServiceRestRequest(
      `organizations?select=${selectCols}&slug=eq.${encodeURIComponent(cleanSlug)}&limit=1`
    );
    if (!normRes.error && Array.isArray(normRes.data) && normRes.data.length > 0) {
      return normRes.data[0];
    }
  }
  const allRes = await supabaseServiceRestRequest(`organizations?select=${selectCols}&limit=200`);
  if (!allRes.error && Array.isArray(allRes.data)) {
    const matched = allRes.data.find((org: any) => buildSlugFromName(org?.name) === cleanSlug);
    if (matched) return matched;
    if (slug === 'tienda-demo' || slug === 'shop-frenyer') {
      const defaultOrg = allRes.data.find((org: any) => org?.id === '00000000-0000-0000-0000-000000000001');
      if (defaultOrg) return defaultOrg;
    }
  }
  return null;
}

const TENANT_ASSETS_BUCKET = 'tenant-assets';
const TENANT_ASSETS_DIR = path.resolve(DATA_DIR, 'tenant-assets');

const ALLOWED_ASSET_MIME: Record<string, { ext: string; maxBytes: number; allowFaviconOnly?: boolean }> = {
  'image/png': { ext: 'png', maxBytes: 2 * 1024 * 1024 },
  'image/jpeg': { ext: 'jpg', maxBytes: 2 * 1024 * 1024 },
  'image/jpg': { ext: 'jpg', maxBytes: 2 * 1024 * 1024 },
  'image/webp': { ext: 'webp', maxBytes: 2 * 1024 * 1024 },
  'image/x-icon': { ext: 'ico', maxBytes: 512 * 1024, allowFaviconOnly: true },
  'image/vnd.microsoft.icon': { ext: 'ico', maxBytes: 512 * 1024, allowFaviconOnly: true },
  'image/svg+xml': { ext: 'svg', maxBytes: 512 * 1024, allowFaviconOnly: true }
};

const ASSET_EXT_CONTENT_TYPE: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  ico: 'image/x-icon',
  svg: 'image/svg+xml'
};

app.get('/api/public/tenant-assets/:orgId/:fileName', (req, res) => {
  const orgId = String(req.params.orgId || '').trim();
  const fileName = String(req.params.fileName || '').trim();
  if (!/^[a-zA-Z0-9_-]{2,64}$/.test(orgId) || !/^[a-zA-Z0-9._-]{3,128}$/.test(fileName)) {
    return res.status(400).json({ success: false, error: 'Ruta de archivo inválida.' });
  }
  const baseDir = path.resolve(TENANT_ASSETS_DIR);
  const resolvedPath = path.resolve(baseDir, orgId, fileName);
  if (!resolvedPath.startsWith(baseDir + path.sep)) {
    return res.status(403).json({ success: false, error: 'Acceso denegado.' });
  }
  if (!fs.existsSync(resolvedPath)) {
    return res.status(404).json({ success: false, error: 'Archivo no encontrado.' });
  }
  const ext = path.extname(fileName).replace(/^\./, '').toLowerCase();
  res.setHeader('Content-Type', ASSET_EXT_CONTENT_TYPE[ext] || 'application/octet-stream');
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  return res.sendFile(resolvedPath);
});

app.get('/api/public/organization', async (_req, res) => {
  let organizationId = '00000000-0000-0000-0000-000000000001';

  if (isSupabaseConfigured) {
    const result = await supabaseRestRequest('organizations?select=id&id=eq.00000000-0000-0000-0000-000000000001&limit=1');
    if (!result.error && Array.isArray(result.data) && result.data[0]?.id) {
      organizationId = result.data[0].id;
    }
  }

  res.json({ success: true, data: { organizationId } });
});

app.get('/api/public/config', async (_req, res) => {
  let o: any = null;
  let branches: Array<{ id: string; name: string; address?: string }> = [];
  try {
    let orgRes = await supabaseServiceRestRequest(
      'organizations?select=id,name,slug,rif,phone,whatsapp,email,address,slogan,logo,favicon&id=eq.00000000-0000-0000-0000-000000000001&limit=1'
    );
    if (orgRes.error || !Array.isArray(orgRes.data) || orgRes.data.length === 0) {
      orgRes = await supabaseServiceRestRequest(
        'organizations?select=id,name,slug,rif,phone,whatsapp,email,address,slogan,logo,favicon&order=created_at.asc&limit=1'
      );
    }
    if (!orgRes.error && Array.isArray(orgRes.data) && orgRes.data.length > 0) {
      o = orgRes.data[0];
      if (o?.id) {
        const brRes = await supabaseServiceRestRequest(
          `branches?select=id,name,address&organization_id=eq.${encodeURIComponent(o.id)}&order=name.asc`
        );
        if (!brRes.error && Array.isArray(brRes.data) && brRes.data.length > 0) {
          branches = brRes.data.map((b: any) => ({ id: b.id, name: b.name, address: b.address || '' }));
        }
      }
    }
  } catch {
    // ignore
  }

  const effectiveRate = await resolvePublicRate(o?.id);
  const rateDate = getOrgRateMeta(o?.id).valueDate || 'Hoy';
  const resolvedAddress = o?.address?.trim() || DEFAULT_PUBLIC_BUSINESS_PROFILE.address;
  return res.json({
    success: true,
    data: {
      organizationId: o?.id || '00000000-0000-0000-0000-000000000001',
      slug: o?.slug || buildSlugFromName(o?.name || DEFAULT_PUBLIC_BUSINESS_PROFILE.businessName),
      businessName: o?.name?.trim() || DEFAULT_PUBLIC_BUSINESS_PROFILE.businessName,
      rif: o?.rif?.trim() || DEFAULT_PUBLIC_BUSINESS_PROFILE.rif,
      phone: o?.phone?.trim() || DEFAULT_PUBLIC_BUSINESS_PROFILE.phone,
      whatsapp: o?.whatsapp?.trim() || DEFAULT_PUBLIC_BUSINESS_PROFILE.whatsapp,
      email: o?.email?.trim() || DEFAULT_PUBLIC_BUSINESS_PROFILE.email,
      address: resolvedAddress,
      slogan: o?.slogan?.trim() || DEFAULT_PUBLIC_BUSINESS_PROFILE.slogan,
      logo: o?.logo || null,
      favicon: o?.favicon || null,
      bcvRate: effectiveRate,
      bcvRateDate: rateDate,
      branches: branches.length > 0
        ? branches
        : [{ id: 'suc-01', name: 'Sede Principal', address: resolvedAddress }]
    }
  });
});

/** Obtener una organizacion por su slug (tienda pública). */
app.get('/api/public/organization/:slug', async (_req, res) => {
  const slug = String(_req.params.slug || '').trim();
  if (!slug) {
    return res.status(400).json({ success: false, error: 'Slug requerido.' });
  }
  try {
    const org = await findOrganizationBySlug(slug, 'id,name,slug');
    if (!org) {
      return res.status(404).json({ success: false, error: 'Organización no encontrada.' });
    }
    return res.json({
      success: true,
      data: {
        id: org.id,
        name: org.name,
        slug: org.slug || buildSlugFromName(org.name)
      }
    });
  } catch {
    return res.status(500).json({ success: false, error: 'Error consultando organización.' });
  }
});

/** Configuración pública de una tienda por slug. */
app.get('/api/public/config/:slug', async (_req, res) => {
  const slug = String(_req.params.slug || '').trim();
  if (!slug) {
    return res.status(400).json({ success: false, error: 'Slug requerido.' });
  }

  try {
    const o = await findOrganizationBySlug(
      slug,
      'id,name,slug,rif,phone,whatsapp,email,address,slogan,logo,favicon'
    );
    if (!o) {
      return res.status(404).json({ success: false, error: 'Tienda no encontrada.' });
    }

    let branches: Array<{ id: string; name: string; address?: string }> = [];
    if (o.id) {
      const brRes = await supabaseServiceRestRequest(
        `branches?select=id,name,address&organization_id=eq.${encodeURIComponent(o.id)}&order=name.asc`
      );
      if (!brRes.error && Array.isArray(brRes.data) && brRes.data.length > 0) {
        branches = brRes.data.map((b: any) => ({ id: b.id, name: b.name, address: b.address || '' }));
      }
    }

    const effectiveRate = await resolvePublicRate(o.id);
    const rateDate = getOrgRateMeta(o.id).valueDate || 'Hoy';
    const resolvedAddress = o.address?.trim() || DEFAULT_PUBLIC_BUSINESS_PROFILE.address;
    return res.json({
      success: true,
      data: {
        organizationId: o.id,
        slug: o.slug || buildSlugFromName(o.name),
        businessName: o.name?.trim() || DEFAULT_PUBLIC_BUSINESS_PROFILE.businessName,
        rif: o.rif?.trim() || DEFAULT_PUBLIC_BUSINESS_PROFILE.rif,
        phone: o.phone?.trim() || DEFAULT_PUBLIC_BUSINESS_PROFILE.phone,
        whatsapp: o.whatsapp?.trim() || DEFAULT_PUBLIC_BUSINESS_PROFILE.whatsapp,
        email: o.email?.trim() || DEFAULT_PUBLIC_BUSINESS_PROFILE.email,
        address: resolvedAddress,
        slogan: o.slogan?.trim() || DEFAULT_PUBLIC_BUSINESS_PROFILE.slogan,
        logo: o.logo || null,
        favicon: o.favicon || null,
        bcvRate: effectiveRate,
        bcvRateDate: rateDate,
        branches: branches.length > 0
          ? branches
          : [{ id: 'suc-01', name: 'Sede Principal', address: resolvedAddress }]
      }
    });
  } catch {
    return res.status(500).json({ success: false, error: 'Error cargando configuración de la tienda.' });
  }
});

/** Productos públicos de una organización por slug. */
app.get('/api/public/products/:slug', async (_req, res) => {
  const slug = String(_req.params.slug || '').trim();
  if (!slug) {
    return res.status(400).json({ success: false, error: 'Slug requerido.' });
  }
  try {
    const org = await findOrganizationBySlug(slug, 'id');
    if (!org?.id) {
      return res.status(404).json({ success: false, error: 'Tienda no encontrada.' });
    }
    const orgId = org.id;

    const result = await supabaseServiceRestRequest(
      `products?select=*&organization_id=eq.${encodeURIComponent(orgId)}&order=name.asc`
    );
    if (!result.error && Array.isArray(result.data) && result.data.length > 0) {
      const map = new Map<string, any>();
      result.data.forEach((p: any) => {
        if (p.sku && !map.has(p.sku)) {
          map.set(p.sku, sanitizePublicProduct(p));
        }
      });
      return res.json({ success: true, data: Array.from(map.values()), organizationId: orgId });
    }
    return res.json({ success: true, data: [], organizationId: orgId });
  } catch {
    return res.status(500).json({ success: false, error: 'Error cargando productos de la tienda.' });
  }
});

// ---------------------------------------------------------------------------
// PERSISTENCIA LOCAL GENERICA
// Respaldo en disco de las colecciones que todavia no tienen archivo propio.
// Permite operar el ERP aunque Supabase no este disponible.
// ---------------------------------------------------------------------------
interface LocalCollection {
  file: string;
  load(orgId?: string): any[];
  save(items: any[]): void;
  upsert(item: any, matchKeys: string[]): any;
  remove(predicate: (row: any) => boolean): void;
}

function createLocalCollection(fileName: string): LocalCollection {
  const file = path.resolve(DATA_DIR, fileName);

  const readAll = (): any[] => {
    try {
      if (fs.existsSync(file)) {
        const list = JSON.parse(fs.readFileSync(file, 'utf-8'));
        if (Array.isArray(list)) return list;
      }
    } catch (err) {
      console.warn(`Aviso cargando ${fileName}:`, err);
    }
    return [];
  };

  const writeAll = (items: any[]) => {
    try {
      const dir = path.dirname(file);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify(items, null, 2), 'utf-8');
    } catch (err) {
      console.warn(`Aviso guardando ${fileName}:`, err);
    }
  };

  return {
    file,
    load(orgId?: string) {
      const list = readAll();
      if (!orgId) return list;
      return list.filter((row: any) => !row.organization_id || row.organization_id === orgId);
    },
    save: writeAll,
    upsert(item: any, matchKeys: string[]) {
      const list = readAll();
      const idx = list.findIndex((row: any) =>
        matchKeys.some((key) => row[key] !== undefined && row[key] === item[key])
      );
      if (idx >= 0) list[idx] = { ...list[idx], ...item };
      else list.unshift(item);
      writeAll(list);
      return item;
    },
    remove(predicate: (row: any) => boolean) {
      writeAll(readAll().filter((row: any) => !predicate(row)));
    }
  };
}

const localCustomers = createLocalCollection('customers.json');
const localSales = createLocalCollection('sales.json');
const localQuotes = createLocalCollection('quotes.json');
const localExpenses = createLocalCollection('expenses.json');
const localExpenseCategories = createLocalCollection('expense_categories.json');
const localExchangeRateHistory = createLocalCollection('exchange_rate_history.json');
const localCustomerWishlist = createLocalCollection('customer_wishlist.json');
const localShopCustomers = createLocalCollection('shop_customers.json');

// ---------------------------------------------------------------------------
// 4.E PORTAL DE CLIENTE (E-COMMERCE)
// El cliente autenticado consulta unicamente su propia informacion. El
// identificador se toma siempre de la sesion del servidor: nunca del cuerpo
// de la peticion, para evitar acceso horizontal a datos de otros clientes.
// ---------------------------------------------------------------------------

/** Datos minimos del cliente autenticado segun la sesion httpOnly. */
function resolveCustomerSession(res: AuthenticatedResponse): { email: string; userId: string; organizationId: string } | null {
  const context = res.locals.supabaseContext;
  if (!context) return null;
  const email = (context.userEmail || '').trim().toLowerCase();
  if (!email) return null;
  if (!context.organizationId) return null;
  return {
    email,
    userId: context.userId || '',
    organizationId: context.organizationId
  };
}

/** Pedidos web que pertenecen al cliente, uniendo Supabase y el respaldo local. */
async function loadCustomerOrders(email: string, organizationId: string, accessToken?: string): Promise<any[]> {
  const normalized = email.trim().toLowerCase();
  const byNumber = new Map<string, any>();

  try {
    const queryRes = await supabaseRestRequest(
      'orders?select=*,order_items(*)&customer_email=eq.' + encodeURIComponent(normalized) + '&order=created_at.desc',
      {},
      accessToken
    );
    if (!queryRes.error && Array.isArray(queryRes.data)) {
      for (const order of queryRes.data) {
        const key = order.order_number || order.id;
        byNumber.set(key, {
          ...order,
          items: Array.isArray(order.order_items) && order.order_items.length > 0 ? order.order_items : (order.items || [])
        });
      }
    }
  } catch {
    // La tabla orders puede no existir todavia en el proyecto.
  }

  for (const localOrder of loadPersistedOrders(organizationId)) {
    const orderEmail = (localOrder.customer_email || '').trim().toLowerCase();
    if (orderEmail !== normalized) continue;
    const key = localOrder.order_number || localOrder.id;
    if (!byNumber.has(key)) byNumber.set(key, localOrder);
  }

  return Array.from(byNumber.values()).sort(
    (a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime()
  );
}

/** Historial de compras del cliente en el ERP (facturas y cuentas por cobrar). */
async function loadCustomerPurchases(email: string, organizationId: string): Promise<any[]> {
  const normalized = email.trim().toLowerCase();
  const purchases: any[] = [];

  try {
    const customersRes = await supabaseRestRequest(
      'customers?select=id,name,email,phone&email=eq.' + encodeURIComponent(normalized) + '&organization_id=eq.' + encodeURIComponent(organizationId),
      {}
    );
    const customerIds: string[] = [];
    if (!customersRes.error && Array.isArray(customersRes.data)) {
      for (const customer of customersRes.data) {
        if (customer.id) customerIds.push(customer.id);
      }
    }

    if (customerIds.length > 0) {
      const idsParam = customerIds.map((id) => encodeURIComponent(id)).join(',');
      const salesRes = await supabaseRestRequest(
        'sales?select=*,sale_items(*)&customer_id=in.(' + idsParam + ')&organization_id=eq.' + encodeURIComponent(organizationId) + '&order=created_at.desc',
        {}
      );
      if (!salesRes.error && Array.isArray(salesRes.data)) {
        for (const sale of salesRes.data) {
          purchases.push({
            id: sale.id,
            doc_number: sale.doc_number,
            doc_type: sale.doc_type,
            status: sale.status,
            payment_type: sale.payment_type,
            subtotal_usd: Number(sale.subtotal_usd) || 0,
            discount_usd: Number(sale.discount_usd) || 0,
            total_usd: Number(sale.total_usd) || 0,
            total_ves: Number(sale.total_ves) || 0,
            exchange_rate: Number(sale.exchange_rate) || 0,
            created_at: sale.created_at,
            items: (sale.sale_items || []).map((item: any) => ({
              sku: item.sku,
              name: item.name,
              quantity: Number(item.quantity) || 0,
              unit_price_usd: Number(item.unit_price_usd) || 0,
              total_usd: Number(item.total_usd) || 0,
              total_ves: Number(item.total_ves) || 0
            }))
          });
        }
      }
    }
  } catch {
    // Sin acceso a Supabase: se continua con el respaldo local.
  }

  if (purchases.length === 0) {
    for (const sale of localSales.load(organizationId)) {
      const customer = Array.isArray(sale.customers) ? sale.customers[0] : sale.customers;
      const customerEmail = ((customer && customer.email) || '').trim().toLowerCase();
      if (customerEmail !== normalized) continue;
      purchases.push({
        id: sale.id,
        doc_number: sale.doc_number,
        doc_type: sale.doc_type,
        status: sale.status,
        payment_type: sale.payment_type,
        subtotal_usd: Number(sale.subtotal_usd) || 0,
        discount_usd: Number(sale.discount_usd) || 0,
        total_usd: Number(sale.total_usd) || 0,
        total_ves: Number(sale.total_ves) || 0,
        exchange_rate: Number(sale.exchange_rate) || 0,
        created_at: sale.created_at,
        items: (sale.sale_items || []).map((item: any) => ({
          sku: item.sku,
          name: item.name,
          quantity: Number(item.quantity) || 0,
          unit_price_usd: Number(item.unit_price_usd) || 0,
          total_usd: Number(item.total_usd) || 0,
          total_ves: Number(item.total_ves) || 0
        }))
      });
    }
  }

  // Ademas, vincular facturas digitales de pedidos pagados o completados del cliente
  for (const localOrder of loadPersistedOrders(organizationId)) {
    const orderEmail = (localOrder.customer_email || '').trim().toLowerCase();
    if (orderEmail !== normalized) continue;
    const orderNum = localOrder.order_number || String(localOrder.id || '').slice(0, 6);
    const orderDigits = String(orderNum).replace(/\D/g, '') || '0';
    const docNum = `FAC-2026-${orderDigits.padStart(8, '0').slice(-8)}`;
    if (!purchases.some((p: any) => p.doc_number === docNum || p.order_number === orderNum)) {
      purchases.push({
        id: `fac-${localOrder.id || orderNum}`,
        doc_number: docNum,
        order_number: orderNum,
        doc_type: 'FACTURA',
        status: localOrder.payment_status === 'PAGADO' ? 'PAGADA' : (localOrder.payment_status || 'PAGADA'),
        payment_type: localOrder.payment_method === 'PAGO_MOVIL' ? 'PAGOMÓVIL' : (localOrder.payment_method || 'CONTADO'),
        total_usd: Number(localOrder.total_usd) || 0,
        total_ves: Number(localOrder.total_ves) || 0,
        created_at: localOrder.created_at,
        items: localOrder.items || []
      });
    }
  }

  return purchases.sort((a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime());
}

/** Lista de deseos del cliente, con respaldo en disco cuando no hay tabla. */
function loadCustomerWishlist(email: string, organizationId: string): any[] {
  const normalized = email.trim().toLowerCase();
  return localCustomerWishlist
    .load(organizationId)
    .filter((row: any) => String(row.customer_email || '').trim().toLowerCase() === normalized)
    .sort((a: any, b: any) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime());
}

app.get('/api/customer/portal', async (req, res: AuthenticatedResponse) => {
  try {
    const customer = resolveCustomerSession(res);
    if (!customer) {
      return res.status(401).json({ success: false, error: 'Debes iniciar sesion para ver tu portal de cliente.' });
    }

    // Guarda la ficha del cliente: la cabecera siempre la necesita y es una lectura barata.
    let profile: any = null;
    try {
      const profilesRes = await supabaseRestRequest(
        'profiles?select=id,email,full_name,role&email=eq.' + encodeURIComponent(customer.email) + '&limit=1',
        {}
      );
      if (!profilesRes.error && Array.isArray(profilesRes.data) && profilesRes.data[0]) {
        profile = profilesRes.data[0];
      }
    } catch {
      // Perfil no disponible
    }

    const localCust = localShopCustomers.load(customer.organizationId).find(
      (row: any) => String(row.email || '').trim().toLowerCase() === customer.email
    );

    const customerBlock = {
      email: customer.email,
      full_name: localCust?.full_name || profile?.full_name || customer.email.split('@')[0],
      document_id: localCust?.document_id || localCust?.rif || 'V-',
      phone: localCust?.phone || '',
      addresses: Array.isArray(localCust?.addresses) ? localCust.addresses : (localCust?.address ? [localCust.address] : []),
      role: profile?.role || 'cliente',
      organization_id: customer.organizationId
    };

    // Modo por secciones: el cliente pide una pantalla y solo esa viaja en la respuesta.
    const section = String(req.query?.section || '').trim().toLowerCase();

    if (section === 'profile') {
      return res.json({ success: true, data: { customer: customerBlock } });
    }

    if (section === 'orders') {
      const orders = await loadCustomerOrders(customer.email, customer.organizationId, res.locals.supabaseContext?.accessToken);
      return res.json({ success: true, data: { customer: customerBlock, orders } });
    }

    if (section === 'purchases') {
      const purchases = await loadCustomerPurchases(customer.email, customer.organizationId);
      return res.json({ success: true, data: { customer: customerBlock, purchases } });
    }

    if (section === 'wishlist') {
      return res.json({ success: true, data: { customer: customerBlock, wishlist: loadCustomerWishlist(customer.email, customer.organizationId) } });
    }

    // Sin sección: carga completa (retrocompatibilidad con la tienda).
    const accessToken = res.locals.supabaseContext?.accessToken;
    const [orders, purchases, wishlist] = await Promise.all([
      loadCustomerOrders(customer.email, customer.organizationId, accessToken),
      loadCustomerPurchases(customer.email, customer.organizationId),
      Promise.resolve(loadCustomerWishlist(customer.email, customer.organizationId))
    ]);

    return res.json({
      success: true,
      data: {
        customer: customerBlock,
        orders,
        purchases,
        wishlist
      }
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Error cargando el portal de cliente.' });
  }
});

app.post('/api/customer/profile', async (req, res: AuthenticatedResponse) => {
  try {
    const customer = resolveCustomerSession(res);
    if (!customer) {
      return res.status(401).json({ success: false, error: 'Debes iniciar sesión para editar tu perfil.' });
    }

    const { full_name, document_id, phone } = req.body || {};
    const orgId = customer.organizationId;
    const all = localShopCustomers.load(orgId);
    let matched = all.find((row: any) => String(row.email || '').trim().toLowerCase() === customer.email);

    if (matched) {
      if (full_name) matched.full_name = String(full_name).trim();
      if (document_id !== undefined) matched.document_id = String(document_id).trim();
      if (phone !== undefined) matched.phone = String(phone).trim();
      matched.updated_at = new Date().toISOString();
      localShopCustomers.save(all);
    } else {
      matched = {
        id: customer.userId || `cust-${Date.now()}`,
        email: customer.email,
        full_name: String(full_name || customer.email.split('@')[0]).trim(),
        document_id: String(document_id || 'V-').trim(),
        phone: String(phone || '').trim(),
        addresses: [],
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      };
      localShopCustomers.save([...all, matched]);
    }

    if (isSupabaseConfigured && customer.userId) {
      try {
        await supabaseServer.auth.admin.updateUserById(customer.userId, {
          user_metadata: { full_name: matched.full_name, phone: matched.phone, document_id: matched.document_id }
        });
      } catch {
        // ignore
      }
    }

    return res.json({ success: true, data: matched });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Error actualizando perfil.' });
  }
});

app.post('/api/customer/addresses', async (req, res: AuthenticatedResponse) => {
  try {
    const customer = resolveCustomerSession(res);
    if (!customer) {
      return res.status(401).json({ success: false, error: 'Debes iniciar sesión.' });
    }

    const { action, address } = req.body || {};
    const orgId = customer.organizationId;
    const all = localShopCustomers.load(orgId);
    let matched = all.find((row: any) => String(row.email || '').trim().toLowerCase() === customer.email);

    if (!matched) {
      matched = {
        id: customer.userId || `cust-${Date.now()}`,
        email: customer.email,
        full_name: customer.email.split('@')[0],
        addresses: [],
        created_at: new Date().toISOString()
      };
      all.push(matched);
    }

    if (!Array.isArray(matched.addresses)) {
      matched.addresses = matched.address ? [matched.address] : [];
    }

    if (action === 'add' && address) {
      const clean = String(address).trim();
      if (clean && !matched.addresses.includes(clean)) {
        matched.addresses.push(clean);
      }
    } else if (action === 'remove' && address) {
      matched.addresses = matched.addresses.filter((a: string) => a !== address);
    }

    localShopCustomers.save(all);
    return res.json({ success: true, data: { addresses: matched.addresses } });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Error modificando direcciones.' });
  }
});

app.post('/api/customer/change-password', async (req, res: AuthenticatedResponse) => {
  try {
    const customer = resolveCustomerSession(res);
    if (!customer) {
      return res.status(401).json({ success: false, error: 'Debes iniciar sesión.' });
    }

    const { password } = req.body || {};
    if (!password || password.length < 6) {
      return res.status(400).json({ success: false, error: 'La contraseña debe contener al menos 6 caracteres.' });
    }

    if (isSupabaseConfigured && customer.userId) {
      const { error } = await supabaseServer.auth.admin.updateUserById(customer.userId, { password });
      if (error) {
        return res.status(400).json({ success: false, error: error.message });
      }
    }

    return res.json({ success: true, message: '¡Contraseña actualizada con éxito!' });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Error actualizando contraseña.' });
  }
});

// ---------------------------------------------------------------------------
// RASTREO PÚBLICO DE PEDIDOS
// El número de pedido es secuencial y adivinable: nunca puede ser la única
// prueba para ver los datos de un cliente. Se exige un dato de contacto
// (teléfono, cédula/RIF o correo) para mostrar la ficha completa; sin él, la
// respuesta solo trae el estado y los datos personales enmascarados.
// ---------------------------------------------------------------------------
function maskName(value?: string): string {
  const parts = String(value || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '';
  return parts.map((p) => `${p.charAt(0).toUpperCase()}***`).join(' ');
}

function maskEmail(value?: string): string {
  const raw = String(value || '').trim();
  const at = raw.indexOf('@');
  if (at <= 0) return raw ? '***' : '';
  const user = raw.slice(0, at);
  return `${user.slice(0, 2)}***${raw.slice(at)}`;
}

function maskPhone(value?: string): string {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const digits = raw.replace(/\D/g, '');
  if (digits.length <= 2) return '***';
  return `***${digits.slice(-2)}`;
}

function maskDoc(value?: string): string {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const compact = raw.replace(/\s+/g, '');
  if (compact.length <= 4) return '****';
  return `${compact.slice(0, 2)}***${compact.slice(-2)}`;
}

function maskAddress(value?: string): string {
  const raw = String(value || '').trim();
  if (!raw) return '';
  return raw.length <= 6 ? '***' : `${raw.slice(0, 6)}***`;
}

/** Normaliza un dato de contacto para compararlo (dígitos o correo en minúsculas). */
function normalizeContact(value: string): string {
  const raw = String(value || '').trim().toLowerCase();
  if (raw.includes('@')) return raw;
  return raw.replace(/\D/g, '');
}

app.get('/api/orders/track/:query', async (req, res) => {
  try {
    const rawQuery = String(req.params.query || '').trim();
    if (!rawQuery) {
      return res.status(400).json({ success: false, error: 'Especifica un número de pedido o documento.' });
    }

    const trackLimit = checkRateLimit(`orders-track:${getClientIp(req)}`, 20, 60 * 60_000);
    if (!trackLimit.allowed) {
      return res.status(429).json({
        success: false,
        error: `Demasiadas consultas de seguimiento. Espera ${trackLimit.retryAfterSeconds} segundos.`
      });
    }

    const cleanNum = rawQuery.replace(/^#/, '').replace(/^FAC-/, '').replace(/^PED-/, '').trim();
    const cleanDigits = rawQuery.replace(/\D/g, '');
    const cleanNumInt = cleanDigits ? parseInt(cleanDigits, 10) : NaN;
    const requestedOrg = String(req.query.org || '').trim();
    const orgId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestedOrg)
      ? requestedOrg
      : '00000000-0000-0000-0000-000000000001';
    const contact = normalizeContact(String(req.query.contact || ''));

    // 1. Buscar en pedidos locales (coincidencia exacta: número o id; nada de
    //    prefijos ni teléfonos, que permitirían enumerar pedidos ajenos).
    const allOrders = loadPersistedOrders(orgId);
    const matchesQuery = (o: any): boolean => {
      const orderNumber = String(o.order_number || '').trim();
      const orderDigits = orderNumber.replace(/\D/g, '');
      const orderInt = orderDigits ? parseInt(orderDigits, 10) : NaN;
      if (o.id === rawQuery || orderNumber === rawQuery || orderNumber === cleanNum) return true;
      return !isNaN(cleanNumInt) && !isNaN(orderInt) && cleanNumInt === orderInt;
    };

    let matched: any = allOrders.find(matchesQuery);

    // 2. Si no esta en local y Supabase esta configurado, consultar Supabase
    if (!matched) {
      try {
        const queryRes = await supabaseRestRequest(
          `orders?select=*,order_items(*)&or=(order_number.eq.${encodeURIComponent(cleanNum)},id.eq.${encodeURIComponent(rawQuery)})&organization_id=eq.${encodeURIComponent(orgId)}&limit=1`
        );
        if (!queryRes.error && Array.isArray(queryRes.data) && queryRes.data[0]) {
          const o = queryRes.data[0];
          matched = {
            ...o,
            items: Array.isArray(o.order_items) && o.order_items.length > 0 ? o.order_items : (o.items || [])
          };
        }
      } catch {
        // ignore
      }
    }

    if (!matched) {
      return res.status(404).json({ success: false, error: `No se encontró ningún pedido con el número "${rawQuery}".` });
    }

    // 3. Solo se muestran los datos personales completos si quien consulta
    //    acredita el teléfono, la cédula/RIF o el correo de la compra.
    const contactMatches = Boolean(contact) && [
      matched.customer_phone,
      matched.customer_doc,
      matched.customer_email
    ].some((value) => value && normalizeContact(String(value)) === contact);

    if (!contactMatches) {
      matched = {
        ...matched,
        customer_name: maskName(matched.customer_name),
        customer_phone: maskPhone(matched.customer_phone),
        customer_email: maskEmail(matched.customer_email),
        customer_doc: maskDoc(matched.customer_doc),
        delivery_address: maskAddress(matched.delivery_address),
        notes: '',
        payment_reference: matched.payment_reference ? '***' : null
      };
    }

    return res.json({ success: true, data: matched, contactVerified: contactMatches });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Error rastreando pedido.' });
  }
});

app.post('/api/customer/wishlist', async (req, res: AuthenticatedResponse) => {
  try {
    const customer = resolveCustomerSession(res);
    if (!customer) {
      return res.status(401).json({ success: false, error: 'Debes iniciar sesion para usar tu lista de deseos.' });
    }

    const productId = String(req.body?.product_id || '').trim();
    if (!productId) {
      return res.status(400).json({ success: false, error: 'El producto es obligatorio.' });
    }

    const existing = loadCustomerWishlist(customer.email, customer.organizationId);
    const alreadySaved = existing.some((row: any) => row.product_id === productId);
    const updatedForCustomer = alreadySaved
      ? existing.filter((row: any) => row.product_id !== productId)
      : [
          {
            id: `wish-${customer.userId || customer.email}-${productId}`,
            customer_email: customer.email,
            customer_id: customer.userId,
            organization_id: customer.organizationId,
            product_id: productId,
            sku: String(req.body?.sku || ''),
            name: String(req.body?.name || ''),
            price_usd: Number(req.body?.price_usd) || 0,
            image_url: String(req.body?.image_url || ''),
            created_at: new Date().toISOString()
          },
          ...existing
        ];

    // Se conservan las filas de los demas clientes del mismo inquilino.
    const otherCustomers = localCustomerWishlist
      .load(customer.organizationId)
      .filter((row: any) => String(row.customer_email || '').trim().toLowerCase() !== customer.email);
    localCustomerWishlist.save([...updatedForCustomer, ...otherCustomers]);

    return res.json({ success: true, data: { saved: !alreadySaved, wishlist: updatedForCustomer } });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Error actualizando la lista de deseos.' });
  }
});


// ---------------------------------------------------------------------------
// FACTURAS / PEDIDOS EN ESPERA DEL POS (parked_invoices)
// El navegador ya no escribe directo en Supabase: estas rutas exigen sesión
// de personal y acotan cada fila a la organización de la sesión.
// ---------------------------------------------------------------------------
app.get('/api/parked-invoices', async (_req, res: AuthenticatedResponse) => {
  try {
    const result = await authenticatedSupabaseRestRequest(
      res,
      'parked_invoices?select=*&order=created_at.desc&limit=100'
    );
    if (result.error) {
      return res.status(200).json({ success: true, data: [], source: 'unavailable' });
    }
    return res.json({ success: true, data: Array.isArray(result.data) ? result.data : [] });
  } catch (err: any) {
    return res.status(200).json({ success: true, data: [], source: 'unavailable' });
  }
});

app.post('/api/parked-invoices', async (req, res: AuthenticatedResponse) => {
  try {
    const body = req.body || {};
    const controlNumber = String(body.control_number || '').trim();
    if (!controlNumber) {
      return res.status(400).json({ success: false, error: 'El número de control es obligatorio.' });
    }

    const items = Array.isArray(body.items) ? body.items : [];
    const row = {
      organization_id: res.locals.supabaseContext!.organizationId,
      control_number: controlNumber.slice(0, 60),
      client_name: String(body.client_name || 'Cliente sin registrar').trim().slice(0, 200),
      client_rif: body.client_rif ? String(body.client_rif).trim().slice(0, 40) : null,
      client_phone: body.client_phone ? String(body.client_phone).trim().slice(0, 40) : null,
      client_address: body.client_address ? String(body.client_address).trim().slice(0, 300) : null,
      items,
      total_usd: roundMoney(Number(body.total_usd) || 0),
      created_by: res.locals.supabaseContext!.role || null
    };

    const result = await authenticatedSupabaseRestRequest(res, 'parked_invoices', {
      method: 'POST',
      headers: { 'Prefer': 'return=representation' },
      body: row
    });
    if (result.error) {
      return res.status(200).json({ success: false, error: result.error });
    }
    const saved = Array.isArray(result.data) ? result.data[0] : result.data;
    return res.json({ success: true, data: saved });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'No se pudo guardar la factura en espera.' });
  }
});

app.delete('/api/parked-invoices/:controlNumber', async (req, res: AuthenticatedResponse) => {
  try {
    const controlNumber = String(req.params.controlNumber || '').trim();
    if (!controlNumber) {
      return res.status(400).json({ success: false, error: 'El número de control es obligatorio.' });
    }
    const result = await authenticatedSupabaseRestRequest(
      res,
      `parked_invoices?control_number=eq.${encodeURIComponent(controlNumber)}`,
      { method: 'DELETE' }
    );
    if (result.error) {
      return res.status(200).json({ success: false, error: result.error });
    }
    return res.json({ success: true });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'No se pudo descartar la factura en espera.' });
  }
});

// ---------------------------------------------------------------------------
// 5. CUSTOMERS BACKEND PROXY
// ---------------------------------------------------------------------------
app.get('/api/customers', async (_req, res: AuthenticatedResponse) => {
  try {
    const result = await authenticatedSupabaseRestRequest(res, 'customers?select=*&order=name.asc');
    if (result.error) {
      const local = localCustomers.load(res.locals.supabaseContext?.organizationId);
      return res.status(200).json({ success: true, data: local, source: 'local' });
    }
    return res.json({ success: true, data: result.data || [] });
  } catch (err: any) {
    const local = localCustomers.load(res.locals.supabaseContext?.organizationId);
    return res.status(200).json({ success: true, data: local, source: 'local' });
  }
});

app.post('/api/customers', async (req, res: AuthenticatedResponse) => {
  try {
    const customer = req.body;
    const result = await authenticatedSupabaseRestRequest(res, 'customers', {
      method: 'POST',
      headers: { 'Prefer': 'return=representation' },
      body: customer
    });

    if (result.error) {
      const saved = localCustomers.upsert(
        { ...customer, organization_id: customer.organization_id || res.locals.supabaseContext?.organizationId },
        ['id', 'code']
      );
      return res.json({ success: true, data: saved, source: 'local' });
    }

    const created = Array.isArray(result.data) ? result.data[0] : result.data;
    return res.json({ success: true, data: created });
  } catch (err: any) {
    return res.status(200).json({ success: false, error: err?.message || 'Error en servidor' });
  }
});

app.patch('/api/customers/:id', async (req, res: AuthenticatedResponse) => {
  try {
    const customerId = req.params.id;
    const orgId = res.locals.supabaseContext?.organizationId;
    if (!orgId) {
      return res.status(401).json({ success: false, error: 'Sesión no válida. Inicia sesión de nuevo.' });
    }
    // El proxy usa la clave de servicio (omite RLS), por eso el filtro por
    // organización es obligatorio: solo se edita un cliente del propio tenant.
    const endpoint = `customers?id=eq.${encodeURIComponent(customerId)}&organization_id=eq.${encodeURIComponent(orgId)}`;
    const result = await authenticatedSupabaseRestRequest(res, endpoint, {
      method: 'PATCH',
      headers: { 'Prefer': 'return=representation' },
      body: req.body
    });

    if (result.error) {
      const saved = localCustomers.upsert({ ...req.body, id: customerId, organization_id: orgId }, ['id']);
      return res.json({ success: true, data: saved, source: 'local' });
    }

    const updated = Array.isArray(result.data) ? result.data[0] : result.data;
    if (!updated) {
      return res.status(404).json({ success: false, error: 'El cliente no existe en tu organización.' });
    }
    return res.json({ success: true, data: updated });
  } catch (err: any) {
    return res.status(200).json({ success: false, error: err?.message || 'Error en servidor' });
  }
});

app.delete('/api/customers/:id', async (req, res: AuthenticatedResponse) => {
  try {
    const customerId = req.params.id;
    const orgId = res.locals.supabaseContext?.organizationId;
    if (!orgId) {
      return res.status(401).json({ success: false, error: 'Sesión no válida. Inicia sesión de nuevo.' });
    }
    // Igual que en PATCH: el borrado se limita al cliente de la organización activa.
    const endpoint = `customers?id=eq.${encodeURIComponent(customerId)}&organization_id=eq.${encodeURIComponent(orgId)}`;
    const result = await authenticatedSupabaseRestRequest(res, endpoint, {
      method: 'DELETE'
    });

    if (result.error) {
      localCustomers.remove((row: any) => row.id === customerId);
      return res.json({ success: true, source: 'local' });
    }

    return res.json({ success: true });
  } catch (err: any) {
    return res.status(200).json({ success: false, error: err?.message || 'Error en servidor' });
  }
});

app.get('/api/quotes', async (_req, res: AuthenticatedResponse) => {
  try {
    const orgId = res.locals.supabaseContext!.organizationId;
    let dbQuotes: any[] = [];
    try {
      let result = await authenticatedSupabaseRestRequest(
        res,
        `sales?doc_type=eq.COTIZACION&select=id,organization_id,customer_id,doc_number,status,payment_type,exchange_rate,subtotal_usd,total_usd,total_ves,notes,quote_status,expires_at,converted_to_sale_id,created_at,customers(id,name,phone,doc_type,doc_number,email),sale_items(id,sku,name,quantity,unit_price_usd,total_usd,total_ves)&order=created_at.desc`
      );

      if (result.error) {
        result = await authenticatedSupabaseRestRequest(
          res,
          `sales?doc_type=eq.COTIZACION&select=id,organization_id,customer_id,doc_number,status,payment_type,exchange_rate,subtotal_usd,total_usd,total_ves,notes,created_at&order=created_at.desc`
        );
      }

      if (!result.error && Array.isArray(result.data)) {
        dbQuotes = result.data.map((item: any) => ({
          ...item,
          quote_status: item.quote_status || (item.status === 'CANCELADA' ? 'Rechazada' : 'Creada')
        }));
      }
    } catch {}

    const localList = localQuotes.load(orgId);
    const map = new Map<string, any>();
    for (const item of localList) if (item.id) map.set(item.id, item);
    for (const item of dbQuotes) if (item.id) {
      const local = map.get(item.id) || {};
      map.set(item.id, { ...local, ...item });
    }
    const merged = Array.from(map.values()).sort((a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime());
    return res.json({ success: true, data: merged });
  } catch (err: any) {
    return res.status(200).json({ success: true, data: localQuotes.load(res.locals.supabaseContext?.organizationId), source: 'local' });
  }
});

app.get('/api/quotes/migration-sql', (_req, res) => {
  try {
    const migrationPath = path.resolve(process.cwd(), 'supabase', 'migrations', '0011_quotes_module.sql');
    if (fs.existsSync(migrationPath)) {
      const sql = fs.readFileSync(migrationPath, 'utf-8');
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      return res.send(sql);
    }
    return res.status(404).json({ success: false, error: 'Migración de cotizaciones no encontrada' });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message });
  }
});

app.post('/api/quotes', async (req, res: AuthenticatedResponse) => {
  try {
    const orgId = res.locals.supabaseContext?.organizationId;
    if (!orgId) {
      return res.status(403).json({ success: false, error: 'Sin organización asignada.' });
    }
    const { customerId, validityDays, notes, items, exchangeRate, rateSource, isFutureRate, rateValueDate } = req.body;

    if (!customerId || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ success: false, error: 'Datos de cotización incompletos (cliente e ítems requeridos).' });
    }

    const rate = resolveTransactionRate(exchangeRate, orgId).rate;
    const subtotal = items.reduce((acc: number, it: any) => acc + (Number(it.quantity) || 1) * (Number(it.unit_price_usd) || 0), 0);
    const totalVes = roundMoney(subtotal * rate);

    // Obtener siguiente correlativo de cotización
    const latestSales = await authenticatedSupabaseRestRequest(
      res,
      `sales?organization_id=eq.${encodeURIComponent(orgId)}&doc_type=eq.COTIZACION&select=doc_number&order=created_at.desc&limit=1`
    );
    let nextNum = 1;
    if (Array.isArray(latestSales.data) && latestSales.data.length > 0 && latestSales.data[0].doc_number) {
      nextNum = (parseInt(latestSales.data[0].doc_number, 10) || 0) + 1;
    }
    const docNumber = String(nextNum).padStart(8, '0');
    const expiresAt = new Date(Date.now() + (Math.max(1, validityDays || 7)) * 86400000).toISOString();

    // 1. Intentar insertar en sales con quote_status y expires_at
    const salePayload: any = {
      organization_id: orgId,
      customer_id: customerId || null,
      doc_type: 'COTIZACION',
      doc_number: docNumber,
      status: 'COMPLETADA',
      payment_type: 'CONTADO',
      exchange_rate: rate,
      subtotal_usd: subtotal,
      discount_usd: 0,
      tax_usd: 0,
      igtf_usd: 0,
      total_usd: subtotal,
      total_ves: totalVes,
      notes: notes ? String(notes).trim() : null,
      quote_status: 'Creada',
      expires_at: expiresAt
    };

    let insertSale = await authenticatedSupabaseRestRequest(res, 'sales', {
      method: 'POST',
      headers: { 'Prefer': 'return=representation' },
      body: salePayload
    });

    // Si falló por falta de la columna quote_status o expires_at, reintentar sin ellas
    if (
      insertSale.error &&
      typeof insertSale.error === 'string' &&
      (insertSale.error.includes('quote_status') || insertSale.error.includes('expires_at') || insertSale.error.includes('column') || insertSale.error.includes('42703'))
    ) {
      delete salePayload.quote_status;
      delete salePayload.expires_at;
      insertSale = await authenticatedSupabaseRestRequest(res, 'sales', {
        method: 'POST',
        headers: { 'Prefer': 'return=representation' },
        body: salePayload
      });
    }

    if (insertSale.error) {
      // Respaldo local: la cotizacion queda registrada en disco.
      const localId = `quote-${Date.now()}`;
      const localItems = items.map((it: any) => {
        const q = Math.max(1, Number(it.quantity) || 1);
        const p = Math.max(0, Number(it.unit_price_usd) || 0);
        return {
          sale_id: localId,
          sku: it.sku || null,
          name: it.name || 'Producto',
          quantity: q,
          unit_price_usd: p,
          total_usd: roundMoney(p * q),
          total_ves: roundMoney(p * q * rate)
        };
      });

      const localQuote = {
        ...salePayload,
        id: localId,
        doc_type: 'COTIZACION',
        sale_items: localItems
      };
      localQuotes.upsert(localQuote, ['id']);
      localSales.upsert(localQuote, ['id']);

      return res.json({
        success: true,
        quoteId: localId,
        docNumber,
        source: 'local',
        data: { ...localQuote, sale_items: localItems }
      });
    }

    const createdSale = Array.isArray(insertSale.data) ? insertSale.data[0] : insertSale.data;
    const saleId = createdSale?.id;

    if (!saleId) {
      return res.status(200).json({ success: false, error: 'No se obtuvo el identificador de la cotización generada.' });
    }

    // Insertar ítems en sale_items
    const itemsPayload = items.map((it: any) => {
      const q = Math.max(1, Number(it.quantity) || 1);
      const p = Math.max(0, Number(it.unit_price_usd) || 0);
      return {
        sale_id: saleId,
        sku: it.sku || null,
        name: it.name || 'Producto',
        quantity: q,
        unit_price_usd: p,
        total_usd: roundMoney(p * q),
        total_ves: roundMoney(p * q * rate)
      };
    });

    const insertItems = await authenticatedSupabaseRestRequest(res, 'sale_items', {
      method: 'POST',
      headers: { 'Prefer': 'return=representation' },
      body: itemsPayload
    });

    return res.json({
      success: true,
      quoteId: saleId,
      docNumber,
      data: {
        ...createdSale,
        doc_number: docNumber,
        sale_items: insertItems.data || itemsPayload
      }
    });
  } catch (err: any) {
    if (sendRateUnavailable(res, err)) return;
    return res.status(500).json({ success: false, error: err?.message || 'Error en servidor registrando cotización.' });
  }
});

// Próximo correlativo y número de control al convertir una cotización.
app.get('/api/quotes/next-document', async (req, res: AuthenticatedResponse) => {
  try {
    const orgId = res.locals.supabaseContext?.organizationId;
    if (!orgId) {
      return res.status(403).json({ success: false, error: 'Sin organización asignada.' });
    }
    const raw = String(req.query.docType || 'FACTURA').toUpperCase();
    const docType: 'FACTURA' | 'NOTA' = raw === 'NOTA' ? 'NOTA' : 'FACTURA';
    const doc = await getNextSalesDocNumber(res, orgId, docType);
    if (!doc.ok) {
      return res.status(200).json({ success: false, error: doc.error });
    }
    const control = await getNextSaleControlNumber(res, orgId);
    return res.json({
      success: true,
      docType,
      docNumber: doc.value,
      controlNumber: control.ok ? control.value : null
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Error calculando el próximo documento.' });
  }
});

// Conversión de una cotización en FACTURA o NOTA de entrega.
// El servidor asigna correlativo (8 dígitos), número de control y sello de
// integridad; registra ítems, stock, kárdex, pago o cuenta por cobrar, y deja
// la cotización en estado Facturada (no editable).
app.post('/api/quotes/:id/convert', async (req, res: AuthenticatedResponse) => {
  try {
    const orgId = res.locals.supabaseContext?.organizationId;
    if (!orgId) {
      return res.status(403).json({ success: false, error: 'Sin organización asignada.' });
    }

    const quoteId = req.params.id;
    if (!isValidUuid(quoteId)) {
      return res.status(400).json({ success: false, error: 'Cotización no válida para convertir.' });
    }

    const body = req.body || {};
    const docType: 'FACTURA' | 'NOTA' = String(body.docType || 'FACTURA').toUpperCase() === 'NOTA' ? 'NOTA' : 'FACTURA';
    const paymentType: 'CONTADO' | 'CREDITO' = String(body.paymentType || 'CONTADO').toUpperCase() === 'CREDITO' ? 'CREDITO' : 'CONTADO';
    const warnings: string[] = [];

    const quoteRes = await authenticatedSupabaseRestRequest(
      res,
      `sales?id=eq.${encodeURIComponent(quoteId)}&organization_id=eq.${encodeURIComponent(orgId)}&doc_type=eq.COTIZACION&select=id,doc_number,customer_id,exchange_rate,subtotal_usd,discount_usd,tax_usd,igtf_usd,total_usd,total_ves,notes,quote_status,converted_to_sale_id,sale_items(id,sku,name,quantity,unit_price_usd,total_usd,total_ves)&limit=1`
    );
    if (quoteRes.error) {
      return res.status(200).json({ success: false, error: quoteRes.error });
    }
    const quote = Array.isArray(quoteRes.data) ? quoteRes.data[0] : null;
    if (!quote) {
      return res.status(404).json({ success: false, error: 'No se encontró la cotización en la organización activa.' });
    }

    const quoteStatus = String(quote.quote_status || 'Creada');
    if (quoteStatus === 'Facturada' || quoteStatus === 'Pagada' || quoteStatus === 'Rechazada' || quote.converted_to_sale_id) {
      return res.status(409).json({
        success: false,
        error: `La cotización COT-${quote.doc_number} ya está ${quoteStatus === 'Rechazada' ? 'rechazada' : 'facturada'} y no admite cambios.`
      });
    }

    const items: any[] = Array.isArray(quote.sale_items) ? quote.sale_items : [];
    if (items.length === 0) {
      return res.status(400).json({ success: false, error: 'La cotización no tiene productos para convertir.' });
    }

    const exchangeRate = resolveTransactionRate(quote.exchange_rate, orgId).rate;

    // Verificación de stock: no se permite convertir si falta existencia.
    for (const item of items) {
      if (!item.sku) continue;
      const prodRes = await authenticatedSupabaseRestRequest(
        res,
        `products?select=id,sku,name,stock,branch_id,cost_usd,price_usd&organization_id=eq.${encodeURIComponent(orgId)}&sku=eq.${encodeURIComponent(item.sku)}&limit=1`
      );
      const product = !prodRes.error && Array.isArray(prodRes.data) ? prodRes.data[0] : null;
      if (!product) continue;
      const qty = Number(item.quantity) || 1;
      const stock = Number(product.stock) || 0;
      if (stock + 0.0001 < qty) {
        return res.status(400).json({
          success: false,
          error: `Stock insuficiente para "${item.name || product.name}" (SKU ${item.sku}). Disponible: ${stock}, solicitado: ${qty}.`
        });
      }
    }

    const docNumberInfo = await getNextSalesDocNumber(res, orgId, docType);
    if (!docNumberInfo.ok || !docNumberInfo.value) {
      return res.status(200).json({ success: false, error: docNumberInfo.error || 'No se pudo calcular el correlativo del documento.' });
    }
    const docNumber = docNumberInfo.value;

    const controlInfo = await getNextSaleControlNumber(res, orgId);
    let controlNumber: string | null = controlInfo.ok ? controlInfo.value : null;
    if (!controlInfo.ok && /column|does not exist|schema cache/i.test(String(controlInfo.error))) {
      warnings.push('Migración 0047 pendiente: el documento se registró sin número de control.');
    }

    const subtotalUsd = roundMoney(Number(quote.subtotal_usd) || items.reduce((acc, it) => acc + (Number(it.total_usd) || 0), 0));
    const totalUsd = roundMoney(Number(quote.total_usd) || subtotalUsd);
    // La conversión se registra con la tasa vigente del servidor, no con la
    // tasa histórica que tenía la cotización.
    const totalVes = roundMoney(totalUsd * exchangeRate);
    const createdAt = new Date().toISOString();

    const baseSale: Record<string, any> = {
      organization_id: orgId,
      customer_id: quote.customer_id || null,
      doc_type: docType,
      doc_number: docNumber,
      status: 'COMPLETADA',
      payment_type: paymentType,
      exchange_rate: exchangeRate,
      subtotal_usd: subtotalUsd,
      discount_usd: roundMoney(Number(quote.discount_usd) || 0),
      tax_usd: roundMoney(Number(quote.tax_usd) || 0),
      igtf_usd: roundMoney(Number(quote.igtf_usd) || 0),
      total_usd: totalUsd,
      total_ves: totalVes,
      notes: `Documento generado desde Cotización COT-${quote.doc_number}.${body.creditNotes ? ' ' + String(body.creditNotes).trim() : (quote.notes ? ' ' + quote.notes : '')}`,
      created_at: createdAt
    };

    // Sello encadenado con reintento si el número de control ya se ocupó.
    let saleIns: { status: number; data: any; error?: string } | null = null;
    let integrityHash: string | null = null;
    let previousHash: string | null = null;
    let chainSeq: number | null = null;

    const chainHead = await getSaleChainHead(res, orgId);
    if (chainHead.ok) {
      let head = chainHead;
      for (let attempt = 0; attempt < 5; attempt++) {
        const seq = (Number(head.seq) || 0) + 1;
        const prev = head.hash || null;
        const hash = computeSaleIntegrityHash({ ...baseSale, organization_id: orgId }, prev);
        saleIns = await authenticatedSupabaseRestRequest(res, 'sales', {
          method: 'POST',
          headers: { 'Prefer': 'return=representation' },
          body: [{
            ...baseSale,
            ...(controlNumber ? { control_number: controlNumber } : {}),
            hash_seq: seq,
            previous_hash: prev,
            integrity_hash: hash
          }]
        });
        if (!saleIns.error) {
          integrityHash = hash;
          previousHash = prev;
          chainSeq = seq;
          break;
        }
        if (!/duplicate|unique|23505/i.test(String(saleIns.error))) break;
        if (/control_number/i.test(String(saleIns.error))) {
          const nextControl = await getNextSaleControlNumber(res, orgId);
          if (nextControl.ok) controlNumber = nextControl.value;
        }
        head = await getSaleChainHead(res, orgId);
        if (!head.ok) break;
      }
    } else {
      saleIns = await authenticatedSupabaseRestRequest(res, 'sales', {
        method: 'POST',
        headers: { 'Prefer': 'return=representation' },
        body: [{ ...baseSale, ...(controlNumber ? { control_number: controlNumber } : {}) }]
      });
      warnings.push('No se pudo calcular el sello de integridad del documento.');
    }

    if (!saleIns || saleIns.error || !saleIns.data) {
      return res.status(200).json({ success: false, error: saleIns?.error || 'No se pudo registrar el documento generado.' });
    }

    const saleRow = Array.isArray(saleIns.data) ? saleIns.data[0] : saleIns.data;
    const saleId = saleRow?.id;

    const itemsPayload = items.map((it: any) => {
      const qty = Number(it.quantity) || 1;
      const unitPrice = roundMoney(Number(it.unit_price_usd) || 0);
      const lineTotalUsd = roundMoney(Number(it.total_usd) || qty * unitPrice);
      return {
        sale_id: saleId,
        sku: it.sku || null,
        name: it.name || 'Producto',
        quantity: qty,
        unit_price_usd: unitPrice,
        total_usd: lineTotalUsd,
        total_ves: roundMoney(lineTotalUsd * exchangeRate)
      };
    });
    const itemsIns = await authenticatedSupabaseRestRequest(res, 'sale_items', {
      method: 'POST',
      headers: { 'Prefer': 'return=representation' },
      body: itemsPayload
    });
    if (itemsIns.error) warnings.push(`Los productos del documento no se guardaron: ${itemsIns.error}`);

    // Stock y kárdex
    for (const item of itemsPayload) {
      if (!item.sku) continue;
      const prodRes = await authenticatedSupabaseRestRequest(
        res,
        `products?select=id,sku,name,stock,branch_id,cost_usd,price_usd&organization_id=eq.${encodeURIComponent(orgId)}&sku=eq.${encodeURIComponent(item.sku)}&limit=1`
      );
      const product = !prodRes.error && Array.isArray(prodRes.data) ? prodRes.data[0] : null;
      if (!product) continue;
      const prevStock = Number(product.stock) || 0;
      const nextStock = Math.max(0, prevStock - item.quantity);
      const stockUpd = await authenticatedSupabaseRestRequest(res, `products?id=eq.${encodeURIComponent(product.id)}`, {
        method: 'PATCH',
        body: { stock: nextStock }
      });
      if (stockUpd.error) warnings.push(`No se descontó el stock de ${item.sku}: ${stockUpd.error}`);
      try {
        await authenticatedSupabaseRestRequest(res, 'inventory_movements', {
          method: 'POST',
          body: [{
            branch_id: product.branch_id && isValidUuid(product.branch_id) ? product.branch_id : null,
            product_id: product.id || null,
            sku: item.sku,
            product_name: item.name || product.name,
            movement_type: 'VENTA',
            doc_type: docType,
            doc_number: docNumber,
            entity_type: 'CLIENTE',
            entity_name: quote.customer_id ? 'Cliente' : 'Cliente Mostrador',
            quantity: -Math.abs(item.quantity),
            unit_cost_usd: roundMoney(product.cost_usd),
            unit_price_usd: roundMoney(item.unit_price_usd) || roundMoney(product.price_usd),
            exchange_rate: exchangeRate,
            total_usd: item.total_usd,
            total_ves: item.total_ves,
            previous_stock: prevStock,
            new_stock: nextStock,
            reason: `Conversión de cotización (${docType})`,
            created_at: createdAt
          }]
        });
      } catch (movErr: any) {
        warnings.push(`Aviso registrando el movimiento de inventario de ${item.sku}: ${movErr?.message || 'error'}`);
      }
    }

    // Registro financiero
    let bankAccountName = '';
    if (paymentType === 'CONTADO') {
      const bankAccountId = isValidUuid(body.bankAccountId) ? body.bankAccountId : null;
      let bankAcc: any = null;
      if (bankAccountId) {
        const bankRes = await authenticatedSupabaseRestRequest(
          res,
          `bank_accounts?select=id,bank_name,account_number,currency,balance&id=eq.${encodeURIComponent(bankAccountId)}&limit=1`
        );
        bankAcc = !bankRes.error && Array.isArray(bankRes.data) ? bankRes.data[0] : null;
        if (bankAcc) bankAccountName = bankAcc.bank_name || '';
      }

      const methodLabel = `${body.paymentMethod || 'Contado'}${bankAccountName ? ` (${bankAccountName})` : ''}`;
      const payIns = await authenticatedSupabaseRestRequest(res, 'payments', {
        method: 'POST',
        body: [{
          sale_id: saleId,
          bank_account_id: bankAccountId,
          method: methodLabel,
          amount_usd: totalUsd,
          amount_ves: totalVes,
          exchange_rate: exchangeRate,
          reference_number: String(body.paymentReference || '').trim() || docNumber
        }]
      });
      if (payIns.error) warnings.push(`El pago no fue registrado en tesorería: ${payIns.error}`);

      if (bankAcc) {
        const isVes = bankAcc.currency === 'VES';
        const depositAmount = isVes ? totalVes : totalUsd;
        const concept = `Cobro ${docType === 'FACTURA' ? 'Factura' : 'Nota de Entrega'} ${docNumber} (Cotización COT-${quote.doc_number})`;

        // El RPC atómico actualiza saldo y kárdex bancario en una sola
        // operación. Solo si no está disponible se ajusta el saldo a mano.
        let bankMovementOk = false;
        try {
          const rpcBody = {
            p_bank_account_id: bankAcc.id,
            p_type: 'ENTRADA',
            p_amount: depositAmount,
            p_rate: exchangeRate,
            p_concept: concept,
            p_reference: String(body.paymentReference || '').trim() || docNumber,
            p_commission: 0,
            p_commission_type: 'Fija'
          };
          const rpcRes = await callAtomicBankRpc(
            res,
            'rpc/record_bank_movement_v2',
            rpcBody,
            'rpc/record_bank_movement',
            rpcBody
          );
          bankMovementOk = !rpcRes.error && Boolean(rpcRes.data);
        } catch {
          bankMovementOk = false;
        }

        if (!bankMovementOk) {
          const currentBalance = Number(bankAcc.balance) || 0;
          const updatedBalance = roundMoney(currentBalance + depositAmount);
          const balanceUpd = await authenticatedSupabaseRestRequest(res, `bank_accounts?id=eq.${encodeURIComponent(bankAcc.id)}`, {
            method: 'PATCH',
            body: { balance: updatedBalance }
          });
          if (balanceUpd.error) warnings.push(`No se actualizó el saldo de ${bankAccountName}: ${balanceUpd.error}`);

          const movementIns = await authenticatedSupabaseRestRequest(res, 'bank_movements', {
            method: 'POST',
            body: [{
              bank_account_id: bankAcc.id,
              type: 'ENTRADA',
              concept,
              reference: String(body.paymentReference || '').trim() || docNumber,
              rate: exchangeRate,
              commission: 0,
              commission_type: 'Fija',
              amount: depositAmount,
              created_at: createdAt
            }]
          });
          if (movementIns.error) warnings.push(`El movimiento bancario no fue registrado: ${movementIns.error}`);
        }
      }
    } else {
      const dueDate = body.dueDate || new Date(Date.now() + 15 * 86400000).toISOString().slice(0, 10);
      const cxcIns = await authenticatedSupabaseRestRequest(res, 'accounts_receivable', {
        method: 'POST',
        body: [{
          organization_id: orgId,
          customer_id: quote.customer_id || null,
          sale_id: saleId,
          doc_number: docNumber,
          total_usd: totalUsd,
          balance_usd: totalUsd,
          status: 'PENDIENTE',
          due_date: dueDate
        }]
      });
      if (cxcIns.error) warnings.push(`La cuenta por cobrar no fue registrada: ${cxcIns.error}`);
    }

    // La cotización queda cerrada y enlazada al documento generado.
    const quoteUpd = await authenticatedSupabaseRestRequest(
      res,
      `sales?id=eq.${encodeURIComponent(quoteId)}&organization_id=eq.${encodeURIComponent(orgId)}`,
      {
        method: 'PATCH',
        body: { quote_status: 'Facturada', converted_to_sale_id: saleId }
      }
    );
    if (quoteUpd.error) {
      warnings.push(`El documento se generó, pero el estado de la cotización no se actualizó: ${quoteUpd.error}`);
    }

    return res.json({
      success: true,
      invoiceId: saleId,
      docType,
      docNumber,
      controlNumber,
      integrityHash,
      previousHash,
      chainSeq,
      totalUsd,
      totalVes,
      exchangeRate,
      paymentType,
      bankAccountName: bankAccountName || (body.paymentMethod || 'Contado'),
      paymentMethod: body.paymentMethod || 'Contado',
      dueDate: paymentType === 'CREDITO' ? (body.dueDate || null) : null,
      removedItems: [],
      warnings
    });
  } catch (err: any) {
    if (sendRateUnavailable(res, err)) return;
    return res.status(500).json({ success: false, error: err?.message || 'Error en servidor convirtiendo la cotización.' });
  }
});

// Actualizacion de una cotizacion (cabecera e items) resuelta por el servidor
app.patch('/api/quotes/:id', async (req, res: AuthenticatedResponse) => {
  try {
    const quoteId = req.params.id;
    const orgId = res.locals.supabaseContext!.organizationId;
    const { customerId, validityDays, notes, items, exchangeRate } = req.body || {};

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ success: false, error: 'La cotización debe tener al menos un ítem.' });
    }

    // Una cotización facturada, pagada o rechazada ya no admite cambios.
    const currentRes = await authenticatedSupabaseRestRequest(
      res,
      `sales?id=eq.${encodeURIComponent(quoteId)}&organization_id=eq.${encodeURIComponent(orgId)}&select=quote_status,converted_to_sale_id&limit=1`
    );
    const current = !currentRes.error && Array.isArray(currentRes.data) ? currentRes.data[0] : null;
    if (current) {
      const currentStatus = String(current.quote_status || 'Creada');
      if (currentStatus === 'Facturada' || currentStatus === 'Pagada' || currentStatus === 'Rechazada' || current.converted_to_sale_id) {
        return res.status(409).json({
          success: false,
          error: `La cotización está ${currentStatus === 'Rechazada' ? 'rechazada' : 'facturada'} y no se puede modificar.`
        });
      }
    }

    const rate = resolveTransactionRate(exchangeRate, orgId).rate;
    const subtotal = items.reduce((acc: number, it: any) => acc + (Number(it.quantity) || 1) * (Number(it.unit_price_usd) || 0), 0);
    const totalVes = roundMoney(subtotal * rate);

    const updateData: Record<string, any> = {
      customer_id: customerId || null,
      exchange_rate: rate,
      subtotal_usd: subtotal,
      total_usd: subtotal,
      total_ves: totalVes,
      notes: notes ? String(notes).trim() : null
    };

    if (validityDays) {
      updateData.expires_at = new Date(Date.now() + Number(validityDays) * 86400000).toISOString();
    }

    const updated = await authenticatedSupabaseRestRequest(
      res,
      `sales?id=eq.${encodeURIComponent(quoteId)}&organization_id=eq.${encodeURIComponent(orgId)}`,
      {
        method: 'PATCH',
        headers: { 'Prefer': 'return=representation' },
        body: updateData
      }
    );

    if (updated.error) {
      const saved = localQuotes.upsert({ ...updateData, id: quoteId }, ['id']);
      return res.json({ success: true, data: { id: quoteId, ...saved }, source: 'local' });
    }

    await authenticatedSupabaseRestRequest(res, `sale_items?sale_id=eq.${encodeURIComponent(quoteId)}`, {
      method: 'DELETE'
    });

    const itemsPayload = items.map((it: any) => {
      const q = Math.max(1, Number(it.quantity) || 1);
      const p = Math.max(0, Number(it.unit_price_usd) || 0);
      return {
        sale_id: quoteId,
        sku: it.sku || null,
        name: it.name || 'Producto',
        quantity: q,
        unit_price_usd: p,
        total_usd: roundMoney(p * q),
        total_ves: roundMoney(p * q * rate)
      };
    });

    const insertItems = await authenticatedSupabaseRestRequest(res, 'sale_items', {
      method: 'POST',
      headers: { 'Prefer': 'return=representation' },
      body: itemsPayload
    });

    return res.json({
      success: true,
      data: { id: quoteId, ...updateData, sale_items: insertItems.data || itemsPayload }
    });
  } catch (err: any) {
    if (sendRateUnavailable(res, err)) return;
    return res.status(500).json({ success: false, error: err?.message || 'Error en servidor actualizando cotización.' });
  }
});

// Cambio de estado de una cotizacion (rechazar, aceptar, etc.)
app.patch('/api/quotes/:id/status', async (req, res: AuthenticatedResponse) => {
  try {
    const quoteId = req.params.id;
    const orgId = res.locals.supabaseContext!.organizationId;
    const { status } = req.body || {};

    if (!status) {
      return res.status(400).json({ success: false, error: 'Debe indicar el estado de la cotización.' });
    }

    // Una cotización cerrada (facturada, pagada, rechazada o ya convertida)
    // no admite cambios de estado.
    const currentRes = await authenticatedSupabaseRestRequest(
      res,
      `sales?id=eq.${encodeURIComponent(quoteId)}&organization_id=eq.${encodeURIComponent(orgId)}&select=quote_status,converted_to_sale_id&limit=1`
    );
    const current = !currentRes.error && Array.isArray(currentRes.data) ? currentRes.data[0] : null;
    if (current) {
      const currentStatus = String(current.quote_status || 'Creada');
      if (currentStatus === 'Facturada' || currentStatus === 'Pagada' || currentStatus === 'Rechazada' || current.converted_to_sale_id) {
        return res.status(409).json({
          success: false,
          error: `La cotización está ${currentStatus === 'Rechazada' ? 'rechazada' : 'facturada'} y no admite cambios.`
        });
      }
    }

    const updated = await authenticatedSupabaseRestRequest(
      res,
      `sales?id=eq.${encodeURIComponent(quoteId)}&organization_id=eq.${encodeURIComponent(orgId)}`,
      {
        method: 'PATCH',
        headers: { 'Prefer': 'return=representation' },
        body: { quote_status: String(status) }
      }
    );

    if (updated.error) {
      // Some projects do not expose quote_status: fall back to the sale status.
      const fallback = await authenticatedSupabaseRestRequest(
        res,
        `sales?id=eq.${encodeURIComponent(quoteId)}&organization_id=eq.${encodeURIComponent(orgId)}`,
        {
          method: 'PATCH',
          headers: { 'Prefer': 'return=representation' },
          body: { status: String(status) === 'Rechazada' ? 'CANCELADA' : String(status) }
        }
      );
      if (fallback.error) {
        const saved = localQuotes.upsert({ quote_status: String(status), id: quoteId }, ['id']);
        return res.json({ success: true, data: saved, source: 'local' });
      }
      return res.json({ success: true, data: fallback.data });
    }

    return res.json({ success: true, data: updated.data });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Error en servidor cambiando el estado de la cotización.' });
  }
});

// Eliminacion de una cotizacion
app.delete('/api/quotes/:id', async (req, res: AuthenticatedResponse) => {
  try {
    const quoteId = req.params.id;
    const orgId = res.locals.supabaseContext!.organizationId;

    await authenticatedSupabaseRestRequest(res, `sale_items?sale_id=eq.${encodeURIComponent(quoteId)}`, {
      method: 'DELETE'
    });

    const deleted = await authenticatedSupabaseRestRequest(
      res,
      `sales?id=eq.${encodeURIComponent(quoteId)}&organization_id=eq.${encodeURIComponent(orgId)}`,
      { method: 'DELETE' }
    );

    if (deleted.error) {
      localQuotes.remove((row: any) => row.id === quoteId);
      localSales.remove((row: any) => row.id === quoteId);
      return res.json({ success: true, source: 'local' });
    }

    return res.json({ success: true, data: { id: quoteId } });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Error en servidor eliminando cotización.' });
  }
});

// ---------------------------------------------------------------------------
// 6. BANK ACCOUNTS, PAYMENT METHODS & MOVEMENTS BACKEND PROXY
// ---------------------------------------------------------------------------

// 6.1 BANK ACCOUNTS
// 6.1 BANK ACCOUNTS (RESILIENT DUAL PERSISTENCE)
const BANK_ACCOUNTS_FILE = path.resolve(DATA_DIR, 'bank_accounts.json');

function loadPersistedBankAccounts(): any[] {
  try {
    if (fs.existsSync(BANK_ACCOUNTS_FILE)) {
      const content = fs.readFileSync(BANK_ACCOUNTS_FILE, 'utf-8');
      const list = JSON.parse(content);
      if (Array.isArray(list) && list.length > 0) {
        return list;
      }
    }
  } catch (err) {
    console.warn('Aviso cargando cuentas bancarias locales:', err);
  }
  return [];
}

function savePersistedBankAccount(account: any) {
  try {
    const dir = path.dirname(BANK_ACCOUNTS_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const current = loadPersistedBankAccounts();
    const idx = current.findIndex((a: any) => a.id === account.id);
    if (idx >= 0) {
      current[idx] = { ...current[idx], ...account };
    } else {
      current.unshift(account);
    }
    fs.writeFileSync(BANK_ACCOUNTS_FILE, JSON.stringify(current, null, 2), 'utf-8');
  } catch (err) {
    console.warn('Aviso guardando cuenta bancaria local:', err);
  }
}

app.get('/api/bank-accounts', async (req, res: AuthenticatedResponse) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  try {
    if (!res.locals?.supabaseContext) {
      const session = await resolveRequestSession(req, res);
      if (session) applySessionContext(res, session);
    }
    const orgId = res.locals?.supabaseContext?.organizationId || null;
    const localAll = loadPersistedBankAccounts();
    const local = orgId ? localAll.filter((a: any) => !a.organization_id || a.organization_id === orgId) : localAll;

    try {
      const result = await (res.locals?.supabaseContext
        ? authenticatedSupabaseRestRequest(res, 'bank_accounts?select=*&order=bank_name.asc')
        : supabaseRestRequest('bank_accounts?select=*&organization_id=eq.00000000-0000-0000-0000-000000000001&order=bank_name.asc'));
      if (!result.error && Array.isArray(result.data) && result.data.length > 0) {
        const map = new Map<string, any>();
        for (const item of local) map.set(item.id, item);
        for (const item of result.data) map.set(item.id, item);
        const merged = Array.from(map.values());
        return res.json({ success: true, data: merged });
      }
    } catch {}
    return res.json({ success: true, data: local });
  } catch (err: any) {
    const local = loadPersistedBankAccounts();
    return res.json({ success: true, data: local });
  }
});

app.post('/api/bank-accounts', async (req, res) => {
  try {
    const account = req.body || {};
    if (!account.id) {
      account.id = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'acc-' + Date.now();
    }
    savePersistedBankAccount(account);

    try {
      await authenticatedSupabaseRestRequest(res, 'bank_accounts', {
        method: 'POST',
        headers: { 'Prefer': 'return=representation' },
        body: account
      });
    } catch {}

    return res.json({ success: true, data: account });
  } catch (err: any) {
    return res.status(200).json({ success: false, error: err?.message });
  }
});

app.patch('/api/bank-accounts/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const updates = req.body || {};
    const localList = loadPersistedBankAccounts();
    const idx = localList.findIndex((a: any) => a.id === id);
    let updated = { id, ...updates };
    if (idx >= 0) {
      updated = { ...localList[idx], ...updates };
      localList[idx] = updated;
    } else {
      localList.unshift(updated);
    }
    try {
      const dir = path.dirname(BANK_ACCOUNTS_FILE);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(BANK_ACCOUNTS_FILE, JSON.stringify(localList, null, 2), 'utf-8');
    } catch {}

    try {
      await authenticatedSupabaseRestRequest(res, `bank_accounts?id=eq.${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Prefer': 'return=representation' },
        body: updates
      });
    } catch {}

    return res.json({ success: true, data: updated });
  } catch (err: any) {
    return res.status(200).json({ success: false, error: err?.message });
  }
});

app.delete('/api/bank-accounts/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const isPermanent = req.query.permanent === 'true';

    const localList = loadPersistedBankAccounts();
    if (isPermanent) {
      const filtered = localList.filter((a: any) => a.id !== id);
      try {
        fs.writeFileSync(BANK_ACCOUNTS_FILE, JSON.stringify(filtered, null, 2), 'utf-8');
      } catch {}

      try {
        await authenticatedSupabaseRestRequest(res, `bank_accounts?id=eq.${encodeURIComponent(id)}`, {
          method: 'DELETE'
        });
      } catch {}
      return res.json({ success: true, permanent: true });
    }

    // Soft delete: Move to "Inactivo"
    const idx = localList.findIndex((a: any) => a.id === id);
    if (idx >= 0) {
      localList[idx].status = 'Inactivo';
      try {
        fs.writeFileSync(BANK_ACCOUNTS_FILE, JSON.stringify(localList, null, 2), 'utf-8');
      } catch {}
    }

    try {
      await authenticatedSupabaseRestRequest(res, `bank_accounts?id=eq.${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Prefer': 'return=representation' },
        body: { status: 'Inactivo' }
      });
    } catch {}
    return res.json({ success: true, permanent: false });
  } catch (err: any) {
    return res.status(200).json({ success: false, error: err?.message });
  }
});

// 6.2 PAYMENT METHODS & PERSISTENCIA RESILIENTE
const BANK_MOVEMENTS_FILE = path.resolve(DATA_DIR, 'bank_movements.json');
const PAYMENT_METHODS_FILE = path.resolve(DATA_DIR, 'payment_methods.json');

function loadPersistedBankMovements(bankAccountId?: string): any[] {
  try {
    if (fs.existsSync(BANK_MOVEMENTS_FILE)) {
      const content = fs.readFileSync(BANK_MOVEMENTS_FILE, 'utf-8');
      const list = JSON.parse(content);
      if (Array.isArray(list)) {
        if (bankAccountId) {
          return list.filter((m: any) => m.bank_account_id === bankAccountId);
        }
        return list;
      }
    }
  } catch (err) {
    console.warn('Aviso cargando movimientos bancarios locales:', err);
  }
  return [];
}

function savePersistedBankMovement(movement: any) {
  try {
    const dir = path.dirname(BANK_MOVEMENTS_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const current = loadPersistedBankMovements();
    const idx = current.findIndex((m: any) => m.id === movement.id);
    if (idx >= 0) {
      current[idx] = { ...current[idx], ...movement };
    } else {
      current.unshift(movement);
    }
    fs.writeFileSync(BANK_MOVEMENTS_FILE, JSON.stringify(current, null, 2), 'utf-8');
  } catch (err) {
    console.warn('Aviso guardando movimiento bancario local:', err);
  }
}

function loadPersistedPaymentMethods(): any[] {
  try {
    if (fs.existsSync(PAYMENT_METHODS_FILE)) {
      const content = fs.readFileSync(PAYMENT_METHODS_FILE, 'utf-8');
      const list = JSON.parse(content);
      if (Array.isArray(list) && list.length > 0) {
        return list;
      }
    }
  } catch (err) {
    console.warn('Aviso cargando métodos de pago locales:', err);
  }
  return [
    { id: 'pm-1', name: 'Pago Móvil Banesco', currency: 'VES', type: 'Pago Móvil', bank_account_id: 'a37f2b1e-2ee8-46ef-b76b-44a4f3d6b517' },
    { id: 'pm-2', name: 'Transferencia Banesco', currency: 'VES', type: 'Transferencia', bank_account_id: 'a37f2b1e-2ee8-46ef-b76b-44a4f3d6b517' },
    { id: 'pm-3', name: 'Punto de Venta Banesco', currency: 'VES', type: 'Punto de Venta', bank_account_id: 'a37f2b1e-2ee8-46ef-b76b-44a4f3d6b517' },
    { id: 'pm-4', name: 'Efectivo Dólares', currency: 'USD', type: 'Efectivo', bank_account_id: 'ba063cfe-3aef-4a50-b86f-52ef90bf7fdb' },
    { id: 'pm-5', name: 'Transferencia Banco de Venezuela', currency: 'VES', type: 'Transferencia', bank_account_id: 'ef41a1a3-abce-443a-9f3c-0cfb434d06e2' }
  ];
}

function savePersistedPaymentMethod(pm: any) {
  try {
    const dir = path.dirname(PAYMENT_METHODS_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const current = loadPersistedPaymentMethods();
    const idx = current.findIndex((item: any) => item.id === pm.id);
    if (idx >= 0) {
      current[idx] = { ...current[idx], ...pm };
    } else {
      current.push(pm);
    }
    fs.writeFileSync(PAYMENT_METHODS_FILE, JSON.stringify(current, null, 2), 'utf-8');
  } catch (err) {
    console.warn('Aviso guardando método de pago local:', err);
  }
}

app.get('/api/payment-methods', async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  try {
    const result = await authenticatedSupabaseRestRequest(res, 'payment_methods?select=*&order=name.asc');
    if (!result.error && Array.isArray(result.data) && result.data.length > 0) {
      return res.json({ success: true, data: result.data });
    }
    const local = loadPersistedPaymentMethods();
    return res.json({ success: true, data: local });
  } catch (err: any) {
    const local = loadPersistedPaymentMethods();
    return res.json({ success: true, data: local });
  }
});

app.post('/api/payment-methods', async (req, res) => {
  try {
    const method = req.body || {};
    const created = {
      id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'pm-' + Date.now(),
      name: method.name || 'Método',
      currency: method.currency || 'VES',
      type: method.type || 'Transferencia',
      bank_account_id: method.bank_account_id || null,
      created_at: new Date().toISOString()
    };
    savePersistedPaymentMethod(created);

    try {
      await authenticatedSupabaseRestRequest(res, 'payment_methods', {
        method: 'POST',
        headers: { 'Prefer': 'return=representation' },
        // El mismo id local y remoto evita duplicados al editar o eliminar.
        body: { ...method, id: created.id }
      });
    } catch {}

    return res.json({ success: true, data: created });
  } catch (err: any) {
    return res.status(200).json({ success: false, error: err?.message });
  }
});

app.patch('/api/payment-methods/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const updates = req.body || {};
    const current = loadPersistedPaymentMethods();
    const idx = current.findIndex((pm: any) => pm.id === id);
    let updatedObj = { id, ...updates };
    if (idx >= 0) {
      current[idx] = { ...current[idx], ...updates };
      updatedObj = current[idx];
      savePersistedPaymentMethod(updatedObj);
    }

    try {
      await authenticatedSupabaseRestRequest(res, `payment_methods?id=eq.${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Prefer': 'return=representation' },
        body: updates
      });
    } catch {}

    return res.json({ success: true, data: updatedObj });
  } catch (err: any) {
    return res.status(200).json({ success: false, error: err?.message });
  }
});

app.delete('/api/payment-methods/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const current = loadPersistedPaymentMethods();
    const filtered = current.filter((pm: any) => pm.id !== id);
    try {
      const dir = path.dirname(PAYMENT_METHODS_FILE);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(PAYMENT_METHODS_FILE, JSON.stringify(filtered, null, 2), 'utf-8');
    } catch {}

    try {
      await authenticatedSupabaseRestRequest(res, `payment_methods?id=eq.${encodeURIComponent(id)}`, {
        method: 'DELETE'
      });
    } catch {}

    return res.json({ success: true });
  } catch (err: any) {
    return res.status(200).json({ success: false, error: err?.message });
  }
});

// 6.3 BANK MOVEMENTS WITH BALANCE ADJUSTMENT (DUAL RESILIENT PERSISTENCE)
app.get('/api/bank-movements', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  try {
    const bankAccountId = req.query.bank_account_id as string | undefined;
    const localList = loadPersistedBankMovements(bankAccountId);

    try {
      const endpoint = bankAccountId
        ? `bank_movements?bank_account_id=eq.${encodeURIComponent(bankAccountId)}&select=*&order=created_at.desc`
        : 'bank_movements?select=*&order=created_at.desc';
      const result = await authenticatedSupabaseRestRequest(res, endpoint);
      if (!result.error && Array.isArray(result.data)) {
        const map = new Map<string, any>();
        for (const item of result.data) {
          map.set(item.id, item);
        }
        for (const item of localList) {
          if (!map.has(item.id)) {
            map.set(item.id, item);
          }
        }
        const merged = Array.from(map.values()).sort(
          (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
        );
        return res.json({ success: true, data: merged });
      }
    } catch {}

    return res.json({ success: true, data: localList });
  } catch (err: any) {
    const localList = loadPersistedBankMovements();
    return res.json({ success: true, data: localList });
  }
});

app.get('/api/debug/bank-movements-check', authenticateSupabaseRequest, async (_req, res: AuthenticatedResponse) => {
  const ctx = res.locals.supabaseContext;
  if (!ctx?.organizationId || !adminFamilyRoles.has(String(ctx.role || '').toLowerCase())) {
    return res.status(403).json({ success: false, error: 'No autorizado' });
  }
  try {
    const orgFilter = `organization_id=eq.${encodeURIComponent(ctx.organizationId)}`;
    const result = await supabaseRestRequest(`bank_movements?select=*&${orgFilter}`);
    const accountsRes = await supabaseRestRequest(`bank_accounts?select=id,bank_name&${orgFilter}`);

    if (result.error || accountsRes.error) {
      return res.json({ success: false, error: result.error || accountsRes.error });
    }

    const accounts = accountsRes.data;
    const movements = result.data;

    const validIds = new Set(accounts.map((a: any) => a.id));
    const orphans = movements.filter((m: any) => !validIds.has(m.bank_account_id));

    return res.json({
      success: true,
      totalMovements: movements.length,
      accounts: accounts,
      orphans: orphans
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/debug/accounts-list', authenticateSupabaseRequest, async (_req, res: AuthenticatedResponse) => {
  const ctx = res.locals.supabaseContext;
  if (!ctx?.organizationId || !adminFamilyRoles.has(String(ctx.role || '').toLowerCase())) {
    return res.status(403).json({ success: false, error: 'No autorizado' });
  }
  try {
    const result = await supabaseRestRequest(`bank_accounts?select=id,bank_name&organization_id=eq.${encodeURIComponent(ctx.organizationId)}`);
    if (result.error) {
      return res.status(200).json({ success: false, error: result.error });
    }
    return res.json({ success: true, data: result.data || [] });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/bank-movements', async (req, res: AuthenticatedResponse) => {
  try {
    const movement = req.body || {};
    let {
      bank_account_id: bankAccountId,
      type,
      amount,
      rate,
      commission = 0,
      commission_type: commissionType = 'Fija'
    } = movement;

    if (!type || !['ENTRADA', 'SALIDA'].includes(type)) {
      return res.status(400).json({ success: false, error: 'El tipo de movimiento (ENTRADA o SALIDA) es obligatorio.' });
    }
    const numAmount = Number(amount);
    if (!Number.isFinite(numAmount) || numAmount <= 0) {
      return res.status(400).json({ success: false, error: 'El monto del movimiento debe ser un número positivo.' });
    }
    const numRate = resolveTransactionRate(rate, res.locals.supabaseContext?.organizationId).rate;
    const numComm = Number(commission) >= 0 ? Number(commission) : 0;
    const commType = ['Fija', 'Porcentual'].includes(commissionType) ? commissionType : 'Fija';
    const effectiveCommission = commType === 'Porcentual'
      ? roundMoney(numAmount * (numComm / 100))
      : roundMoney(numComm);

    const concept = typeof movement.concept === 'string' && movement.concept.trim()
      ? movement.concept.trim()
      : (type === 'ENTRADA' ? 'Ingreso de fondos' : 'Egreso de fondos');
    const reference = typeof movement.reference === 'string' && movement.reference.trim()
      ? movement.reference.trim()
      : 'MOV-' + Date.now();
    const userName = movement.user_name || 'Sistema';

    // Obtener cuentas bancarias para resolver la cuenta adecuada
    let targetAccount: any = null;
    const accListRes = await authenticatedSupabaseRestRequest(res, 'bank_accounts?select=*');
    const accounts: any[] = (!accListRes.error && Array.isArray(accListRes.data)) ? accListRes.data : [];

    if (bankAccountId && bankAccountId !== 'ACC-CASH-DEFAULT') {
      targetAccount = accounts.find((a: any) => a.id === bankAccountId);
    }

    if (!targetAccount) {
      // Buscar cuenta según tipo o moneda
      if (movement.currency === 'USD' || concept.toLowerCase().includes('usd') || concept.toLowerCase().includes('dolar')) {
        targetAccount = accounts.find((a: any) => a.currency === 'USD' && a.status === 'Activo') ||
                        accounts.find((a: any) => a.currency === 'USD');
      } else {
        targetAccount = accounts.find((a: any) => a.account_type === 'Efectivo' && a.status === 'Activo') ||
                        accounts.find((a: any) => (a.bank_name.toLowerCase().includes('efectivo') || a.bank_name.toLowerCase().includes('caja')) && a.status === 'Activo') ||
                        accounts.find((a: any) => a.status === 'Activo') ||
                        accounts[0];
      }
    }

    if (!targetAccount) {
      return res.status(404).json({ success: false, error: 'No se encontró la cuenta bancaria para registrar el movimiento.' });
    }

    const resolvedAccountId = targetAccount.id;
    const delta = type === 'ENTRADA' ? numAmount : -(numAmount + effectiveCommission);
    let newBalance = Math.round(((Number(targetAccount.balance) || 0) + delta) * 100) / 100;

    let rpcSuccess = false;
    let createdMovement: any = null;
    let rpcFailureReason = '';

    // 1. Intentar registrar vía RPC atómica si está disponible
    try {
      const rpcResult = await callAtomicBankRpc(
        res,
        'rpc/record_bank_movement_v2',
        {
          p_bank_account_id: resolvedAccountId,
          p_type: type,
          p_amount: numAmount,
          p_rate: numRate,
          p_concept: concept,
          p_reference: reference,
          p_commission: numComm,
          p_commission_type: commType
        },
        'rpc/record_bank_movement',
        {
          p_bank_account_id: resolvedAccountId,
          p_type: type,
          p_amount: numAmount,
          p_rate: numRate,
          p_concept: concept,
          p_reference: reference,
          p_commission: numComm,
          p_commission_type: commType
        }
      );
      if (!rpcResult.error && rpcResult.data) {
        rpcSuccess = true;
        createdMovement = rpcResult.data;
      } else {
        rpcFailureReason = rpcResult.error || '';
      }
    } catch (rpcErr: any) {
      rpcFailureReason = rpcErr?.message || 'Error ejecutando la RPC bancaria.';
    }

    // 2. Sin RPC no hay garantía atómica (saldo + movimiento). Fail-closed para evitar descuadres.
    if (!rpcSuccess) {
      console.error('No se registró el movimiento bancario por RPC atómica:', rpcFailureReason);
      return res.status(503).json({
        success: false,
        error: 'No se pudo registrar el movimiento bancario de forma atómica. Verifica que las migraciones 0012_atomic_bank_movements.sql y 0052_atomic_bank_movements_service.sql estén aplicadas y reintenta.',
        code: 'BANK_MOVEMENT_RPC_REQUIRED'
      });
    }

    return res.json({
      success: true,
      data: createdMovement,
      bank_account_id: resolvedAccountId,
      new_balance: null,
      rate: numRate
    });
  } catch (error) {
    if (sendRateUnavailable(res, error)) return;
    return res.status(200).json({ success: false, error: error instanceof Error ? error.message : 'Error procesando movimiento bancario.' });
  }
});

app.post('/api/bank-transfers', async (req, res: AuthenticatedResponse) => {
  try {
    const transfer = req.body || {};
    const {
      source_account_id: sourceAccountId,
      target_account_id: targetAccountId,
      source_amount: sourceAmount,
      target_amount: targetAmount,
      rate,
      commission = 0,
      commission_type: commissionType = 'Fija'
    } = transfer;

    if (!sourceAccountId || !targetAccountId || sourceAccountId === targetAccountId) {
      return res.status(400).json({ success: false, error: 'Selecciona cuentas de origen y destino diferentes.' });
    }
    const numSrcAmount = roundMoney(sourceAmount);
    if (!Number.isFinite(numSrcAmount) || numSrcAmount <= 0) {
      return res.status(400).json({ success: false, error: 'Los montos deben ser números positivos.' });
    }
    const transferOrgId = res.locals.supabaseContext!.organizationId;
    const [srcAccRes, tgtAccRes] = await Promise.all([
      authenticatedSupabaseRestRequest(
        res,
        `bank_accounts?id=eq.${encodeURIComponent(String(sourceAccountId))}&select=id,currency,balance`
      ),
      authenticatedSupabaseRestRequest(
        res,
        `bank_accounts?id=eq.${encodeURIComponent(String(targetAccountId))}&select=id,currency,balance`
      )
    ]);
    const srcAcc = !srcAccRes.error && Array.isArray(srcAccRes.data) ? srcAccRes.data[0] : null;
    const tgtAcc = !tgtAccRes.error && Array.isArray(tgtAccRes.data) ? tgtAccRes.data[0] : null;
    if (!srcAcc || !tgtAcc) {
      return res.status(404).json({
        success: false,
        error: 'No se encontró la cuenta de origen o destino en la organización activa.'
      });
    }
    const numRate = resolveTransactionRate(rate, transferOrgId).rate;
    // El monto destino se calcula en el servidor con la tasa vigente y las
    // monedas reales de las cuentas; nunca se confía en el enviado por el cliente.
    const numTgtAmount = roundMoney(
      computeBankTransferTargetAmount({
        sourceAmount: numSrcAmount,
        rate: numRate,
        sourceCurrency: srcAcc.currency,
        targetCurrency: tgtAcc.currency
      })
    );
    if (!Number.isFinite(numTgtAmount) || numTgtAmount <= 0) {
      return res.status(400).json({
        success: false,
        error: 'No se pudo calcular el monto destino de la transferencia con la tasa vigente.'
      });
    }
    const numComm = Number(commission) >= 0 ? Number(commission) : 0;
    const commType = ['Fija', 'Porcentual'].includes(commissionType) ? commissionType : 'Fija';
    const effectiveCommission = commType === 'Porcentual'
      ? roundMoney(numSrcAmount * (numComm / 100))
      : roundMoney(numComm);
    const concept = typeof transfer.concept === 'string' && transfer.concept.trim()
      ? transfer.concept.trim()
      : 'Transferencia entre cuentas';
    const reference = typeof transfer.reference === 'string' && transfer.reference.trim()
      ? transfer.reference.trim()
      : 'TRF-' + Date.now();

    let rpcSuccess = false;
    let transferData: any = null;
    let rpcFailureReason = '';

    try {
      const rpcBody = {
        p_source_account_id: sourceAccountId,
        p_target_account_id: targetAccountId,
        p_source_amount: numSrcAmount,
        p_target_amount: numTgtAmount,
        p_rate: numRate,
        p_concept: concept,
        p_reference: reference,
        p_commission: numComm,
        p_commission_type: commType
      };
      const rpcResult = await callAtomicBankRpc(
        res,
        'rpc/record_bank_transfer_v2',
        rpcBody,
        'rpc/record_bank_transfer',
        rpcBody
      );
      if (!rpcResult.error && rpcResult.data) {
        rpcSuccess = true;
        transferData = rpcResult.data;
      } else {
        rpcFailureReason = rpcResult.error || '';
      }
    } catch (rpcErr: any) {
      rpcFailureReason = rpcErr?.message || 'Error ejecutando la RPC de transferencia.';
    }

    if (!rpcSuccess) {
      console.error('No se registró la transferencia bancaria por RPC atómica:', rpcFailureReason);
      return res.status(503).json({
        success: false,
        error: 'No se pudo registrar la transferencia de forma atómica. Verifica que las migraciones 0012_atomic_bank_movements.sql y 0052_atomic_bank_movements_service.sql estén aplicadas y reintenta.',
        code: 'BANK_TRANSFER_RPC_REQUIRED'
      });
    }

    if (effectiveCommission > 0) {
      try {
        const orgId = res.locals.supabaseContext!.organizationId;
        let sourceCurrency = 'USD';
        let srcBankName = 'Cuenta Origen';
        try {
          const accRes = await authenticatedSupabaseRestRequest(res, `bank_accounts?id=eq.${encodeURIComponent(sourceAccountId)}&select=currency,bank_name`);
          if (!accRes.error && Array.isArray(accRes.data) && accRes.data.length > 0) {
            sourceCurrency = accRes.data[0].currency || 'USD';
            srcBankName = accRes.data[0].bank_name || 'Cuenta Origen';
          }
        } catch {}

        const expensePayload = {
          organization_id: orgId,
          name: `Comisión bancaria - Transferencia (${reference})`,
          category: 'Gastos Bancarios',
          type: 'VARIABLE',
          amount: effectiveCommission,
          currency: sourceCurrency,
          exchange_rate: numRate,
          due_date: new Date().toISOString().slice(0, 10),
          status: 'PAGADO',
          payment_account_id: sourceAccountId,
          notes: `Comisión registrada automáticamente por transferencia bancaria desde ${srcBankName} (Ref: ${reference})`
        };

        await authenticatedSupabaseRestRequest(res, 'expenses', {
          method: 'POST',
          headers: { 'Prefer': 'return=representation' },
          body: expensePayload
        });
      } catch (commErr) {
        console.warn('Aviso registrando gasto de comisión bancaria en transferencia:', commErr);
      }
    }

    return res.json({
      success: true,
      data: transferData,
      rate: numRate,
      source_amount: numSrcAmount,
      target_amount: numTgtAmount
    });
  } catch (error) {
    if (sendRateUnavailable(res, error)) return;
    return res.status(200).json({ success: false, error: error instanceof Error ? error.message : 'Error procesando la transferencia.' });
  }
});

// ---------------------------------------------------------------------------
// 7. PROVEEDORES (SUPPLIERS) BACKEND PROXY CON PERSISTENCIA RESILIENTE
// ---------------------------------------------------------------------------
const SUPPLIERS_FILE = path.resolve(DATA_DIR, 'suppliers.json');

function normalizeSupplierDoc(doc?: string | null): string {
  if (!doc || typeof doc !== 'string') return '';
  return doc.trim().toUpperCase().replace(/[\s.-]/g, '');
}

function normalizeSupplierName(name?: string | null): string {
  if (!name || typeof name !== 'string') return '';
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

function getNextSupplierCode(suppliersList: any[]): string {
  let maxNum = 0;
  for (const s of suppliersList) {
    if (s && s.code && typeof s.code === 'string') {
      const match = s.code.match(/PRV-(\d+)/i);
      if (match) {
        const num = parseInt(match[1], 10);
        if (!isNaN(num) && num > maxNum) {
          maxNum = num;
        }
      }
    }
  }
  return `PRV-${(maxNum + 1).toString().padStart(4, '0')}`;
}

function findExistingSupplier(
  suppliersList: any[],
  candidate: { id?: string | null; doc_number?: string | null; name?: string | null; code?: string | null }
): { supplier: any; index: number } | null {
  if (!Array.isArray(suppliersList) || suppliersList.length === 0) return null;

  // 1. Coincidencia por ID estricto
  if (candidate.id) {
    const idx = suppliersList.findIndex((s: any) => s && s.id === candidate.id);
    if (idx >= 0) return { supplier: suppliersList[idx], index: idx };
  }

  // 2. Coincidencia por RIF / doc_number normalizado (si no está vacío)
  const normDoc = normalizeSupplierDoc(candidate.doc_number);
  if (normDoc) {
    const idx = suppliersList.findIndex((s: any) => normalizeSupplierDoc(s?.doc_number) === normDoc);
    if (idx >= 0) return { supplier: suppliersList[idx], index: idx };
  }

  // 3. Coincidencia por nombre normalizado (si no está vacío)
  const normName = normalizeSupplierName(candidate.name);
  if (normName) {
    const idx = suppliersList.findIndex((s: any) => normalizeSupplierName(s?.name) === normName);
    if (idx >= 0) return { supplier: suppliersList[idx], index: idx };
  }

  // 4. Coincidencia por código PRV
  if (candidate.code && candidate.code !== 'PRV-0001' && candidate.code !== 'PRV-GEN') {
    const idx = suppliersList.findIndex((s: any) => s && s.code === candidate.code);
    if (idx >= 0) return { supplier: suppliersList[idx], index: idx };
  }

  return null;
}

function loadPersistedSuppliers(orgId?: string): any[] {
  try {
    if (fs.existsSync(SUPPLIERS_FILE)) {
      const content = fs.readFileSync(SUPPLIERS_FILE, 'utf-8');
      const list = JSON.parse(content);
      if (Array.isArray(list)) {
        if (orgId) {
          const filtered = list.filter((s: any) => !s.organization_id || s.organization_id === orgId);
          return filtered;
        }
        return list;
      }
    }
  } catch (err) {
    console.warn('Aviso cargando proveedores locales:', err);
  }
  return [];
}

function savePersistedSupplier(supplier: any): any {
  try {
    const dir = path.dirname(SUPPLIERS_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const current = loadPersistedSuppliers();
    const found = findExistingSupplier(current, supplier);
    
    let savedRecord: any;
    if (found) {
      savedRecord = {
        ...found.supplier,
        ...supplier,
        id: found.supplier.id || supplier.id,
        code: found.supplier.code || supplier.code || getNextSupplierCode(current)
      };
      current[found.index] = savedRecord;
    } else {
      const finalCode = supplier.code && /^PRV-\d+$/i.test(supplier.code)
        ? supplier.code
        : getNextSupplierCode(current);
      savedRecord = {
        ...supplier,
        code: finalCode
      };
      current.push(savedRecord);
    }
    fs.writeFileSync(SUPPLIERS_FILE, JSON.stringify(current, null, 2), 'utf-8');
    return savedRecord;
  } catch (err) {
    console.warn('Aviso guardando proveedor local:', err);
    return supplier;
  }
}

function saveAllPersistedSuppliers(list: any[]) {
  try {
    if (!Array.isArray(list) || list.length === 0) return;
    const dir = path.dirname(SUPPLIERS_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    
    const deduplicated: any[] = [];
    for (const item of list) {
      const existing = findExistingSupplier(deduplicated, item);
      if (existing) {
        deduplicated[existing.index] = {
          ...deduplicated[existing.index],
          ...item,
          id: deduplicated[existing.index].id || item.id,
          code: deduplicated[existing.index].code || item.code
        };
      } else {
        deduplicated.push(item);
      }
    }

    fs.writeFileSync(SUPPLIERS_FILE, JSON.stringify(deduplicated, null, 2), 'utf-8');
  } catch (err) {
    console.warn('Aviso guardando lista de proveedores:', err);
  }
}

function deletePersistedSupplier(id: string) {
  try {
    if (fs.existsSync(SUPPLIERS_FILE)) {
      const current = loadPersistedSuppliers();
      const updated = current.filter((s: any) => s.id !== id);
      fs.writeFileSync(SUPPLIERS_FILE, JSON.stringify(updated, null, 2), 'utf-8');
    }
  } catch (err) {
    console.warn('Aviso eliminando proveedor local:', err);
  }
}

function autoReconcileSuppliers(orgId: string): any[] {
  const localList = loadPersistedSuppliers(orgId);
  const result: any[] = [...localList];

  // 1. Conciliar con cuentas por pagar (accounts_payable)
  const payables = loadPersistedPayables(orgId);
  for (const p of payables) {
    const name = (p.supplier_name || '').trim();
    const doc = (p.supplier_doc || '').trim();
    if (!name && !doc) continue;

    const remaining = Math.max(0, Number(p.balance_usd ?? p.remaining_amount ?? 0));
    const found = findExistingSupplier(result, { id: p.supplier_id, doc_number: doc, name });

    if (found) {
      result[found.index] = {
        ...result[found.index],
        balance_usd: (Number(result[found.index].balance_usd) || 0) + remaining,
        phone: result[found.index].phone || p.supplier_phone || '',
        email: result[found.index].email || p.supplier_email || '',
        doc_number: result[found.index].doc_number || doc
      };
    } else {
      const newCode = getNextSupplierCode(result);
      result.push({
        id: p.supplier_id || `sup-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        organization_id: orgId,
        code: newCode,
        name: name || 'Proveedor Comercial',
        doc_type: doc.startsWith('J') ? 'RIF Jurídico' : 'RIF (J / G / V)',
        doc_number: doc,
        phone: p.supplier_phone || '',
        email: p.supplier_email || '',
        contact_person: p.supplier_contact || '',
        address: p.supplier_address || '',
        category: p.origin || 'Proveedor Comercial',
        balance_usd: remaining,
        status: 'Activo',
        created_at: p.created_at || new Date().toISOString()
      });
    }
  }

  // 2. Conciliar pagos bancarios
  try {
    const bankMovFile = path.resolve(DATA_DIR, 'bank_movements.json');
    if (fs.existsSync(bankMovFile)) {
      const movs = JSON.parse(fs.readFileSync(bankMovFile, 'utf-8'));
      if (Array.isArray(movs)) {
        for (const m of movs) {
          const concept = String(m.concept || '');
          const match = concept.match(/Pago a proveedor\s*-\s*([^(]+)(?:\(([^)]+)\))?/i);
          if (match && match[1]) {
            const rawName = match[1].trim();
            const rawDoc = match[2] ? match[2].trim() : '';
            const found = findExistingSupplier(result, { name: rawName, doc_number: rawDoc });
            if (!found) {
              const newCode = getNextSupplierCode(result);
              result.push({
                id: `sup-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
                organization_id: orgId,
                code: newCode,
                name: rawName,
                doc_type: 'RIF (J / G / V)',
                doc_number: rawDoc,
                phone: '',
                email: '',
                contact_person: '',
                address: '',
                category: 'Distribuidor Comercial',
                balance_usd: 0,
                status: 'Activo',
                created_at: m.created_at || new Date().toISOString()
              });
            }
          }
        }
      }
    }
  } catch (err) {
    console.warn('Aviso conciliando proveedores de movimientos bancarios:', err);
  }

  saveAllPersistedSuppliers(result);
  return result;
}

app.get('/api/suppliers', async (req, res: AuthenticatedResponse) => {
  try {
    const orgId = res.locals.supabaseContext?.organizationId;
    if (!orgId) {
      return res.status(403).json({ success: false, error: 'Sin organización asignada.' });
    }
    const authHeader = req.headers.authorization;
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : undefined;

    // 1. Auto-conciliar proveedores de forma segura y sin duplicar (solo legado)
    const isLegacyOrg = orgId === '00000000-0000-0000-0000-000000000001';
    const autoSuppliers = isLegacyOrg ? autoReconcileSuppliers(orgId) : [];

    // 2. Consultar tabla suppliers en Supabase si está disponible
    let dbSuppliers: any[] = [];
    try {
      const result = await authenticatedSupabaseRestRequest(
        res,
        `suppliers?select=*&organization_id=eq.${encodeURIComponent(orgId)}&order=created_at.desc`
      );
      if (!result.error && Array.isArray(result.data)) {
        dbSuppliers = result.data;
      }
    } catch (e) {
      console.warn('Aviso consultando suppliers en Supabase:', e);
    }

    // 3. Fusionar usando findExistingSupplier por clave de negocio canónica (doc_number / name)
    const mergedList: any[] = [];
    for (const s of autoSuppliers) {
      const found = findExistingSupplier(mergedList, s);
      if (found) {
        mergedList[found.index] = { ...mergedList[found.index], ...s };
      } else {
        mergedList.push({ ...s });
      }
    }
    for (const s of dbSuppliers) {
      const found = findExistingSupplier(mergedList, s);
      if (found) {
        mergedList[found.index] = { ...mergedList[found.index], ...s, id: s.id || mergedList[found.index].id };
      } else {
        mergedList.push({ ...s });
      }
    }

    if (mergedList.length > 0) {
      saveAllPersistedSuppliers(mergedList);
    }

    return res.json({ success: true, data: mergedList });
  } catch (err: any) {
    return res.status(200).json({ success: true, data: autoReconcileSuppliers('00000000-0000-0000-0000-000000000001') });
  }
});

app.post('/api/suppliers', async (req, res: AuthenticatedResponse) => {
  try {
    const orgId = res.locals.supabaseContext!.organizationId;
    const authHeader = req.headers.authorization;
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : undefined;
    const rawSupplier = req.body || {};

    const currentSuppliers = loadPersistedSuppliers(orgId);
    const existing = findExistingSupplier(currentSuppliers, {
      id: rawSupplier.id,
      doc_number: rawSupplier.doc_number,
      name: rawSupplier.name
    });

    const targetCode = existing?.supplier?.code || (rawSupplier.code && /^PRV-\d+$/i.test(rawSupplier.code) ? rawSupplier.code : getNextSupplierCode(currentSuppliers));
    const targetId = existing?.supplier?.id || (rawSupplier.id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawSupplier.id)
      ? rawSupplier.id
      : (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'b1c2d3e4-3333-4000-8000-' + Date.now().toString().slice(-12).padStart(12, '0')));

    const supplierRecord = {
      ...(existing?.supplier || {}),
      ...rawSupplier,
      id: targetId,
      organization_id: orgId,
      code: targetCode,
      name: (rawSupplier.name || existing?.supplier?.name || '').trim(),
      doc_type: rawSupplier.doc_type || existing?.supplier?.doc_type || 'RIF (J / G / V)',
      doc_number: (rawSupplier.doc_number || existing?.supplier?.doc_number || '').trim().toUpperCase(),
      contact_person: (rawSupplier.contact_person ?? existing?.supplier?.contact_person ?? '').trim(),
      phone: (rawSupplier.phone ?? existing?.supplier?.phone ?? '').trim(),
      email: (rawSupplier.email ?? existing?.supplier?.email ?? '').trim(),
      address: (rawSupplier.address ?? existing?.supplier?.address ?? '').trim(),
      category: (rawSupplier.category || existing?.supplier?.category || 'General').trim(),
      balance_usd: Number(rawSupplier.balance_usd ?? existing?.supplier?.balance_usd) || 0,
      status: rawSupplier.status || existing?.supplier?.status || 'Activo',
      created_at: existing?.supplier?.created_at || rawSupplier.created_at || new Date().toISOString()
    };

    // 1. Guardar de inmediato en persistencia local deduplicada
    savePersistedSupplier(supplierRecord);

    // 2. Sincronizar en Supabase (PATCH si existia con UUID, o POST si es nuevo).
    //    Primero se intenta con la sesion del usuario; si RLS bloquea (p.ej. en
    //    modo local la sesion es la anon key), se reintenta con la service role
    //    key del servidor, que bypassa RLS. El control de inquilino ya lo aplico
    //    el servidor (orgId) antes de llamar.
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(targetId);
    const isUpdate = !!(existing?.supplier?.id && isUuid);

    const syncWith = async (requestFn: (endpoint: string, options: any) => Promise<{ status: number; data: any; error?: string }>) => {
      let payload: Record<string, any> = { ...supplierRecord };
      let attempts = 0;
      while (attempts < 6) {
        attempts++;
        const endpoint = isUpdate
          ? `suppliers?id=eq.${encodeURIComponent(targetId)}`
          : 'suppliers';
        const result = await requestFn(endpoint, {
          method: isUpdate ? 'PATCH' : 'POST',
          headers: { Prefer: 'return=representation' },
          body: payload
        });
        if (!result.error) {
          const row = Array.isArray(result.data) ? result.data[0] : result.data;
          return { ok: true, data: row };
        }
        const missingColMatch = (result.error || '').match(/Could not find the '([^']+)' column of 'suppliers'/i);
        if (missingColMatch && missingColMatch[1] && missingColMatch[1] in payload) {
          delete payload[missingColMatch[1]];
          continue;
        }
        return { ok: false, error: result.error };
      }
      return { ok: false, error: 'Maximo de intentos alcanzado' };
    };

    let syncResult: { ok: boolean; data?: any; error?: string } = { ok: false };
    try {
      // 1) Intento con la sesion del usuario (respeta RLS).
      syncResult = await syncWith((ep, opts) => supabaseRestRequest(ep, opts, token));
      // 2) Respaldo con service role si fallo.
      if (!syncResult.ok) {
        syncResult = await syncWith((ep, opts) => supabaseServiceRestRequest(ep, opts));
      }
    } catch (sbErr) {
      console.warn('Aviso sincronizando proveedor en Supabase:', sbErr);
      syncResult = { ok: false, error: String(sbErr) };
    }

    if (syncResult.ok && syncResult.data) {
      const merged = { ...supplierRecord, ...syncResult.data };
      savePersistedSupplier(merged);
      return res.json({ success: true, data: merged });
    }

    console.warn('No se pudo sincronizar proveedor en Supabase:', syncResult.error);
    return res.status(200).json({ success: false, error: syncResult.error || 'Error guardando proveedor en Supabase' });
  } catch (err: any) {
    return res.status(200).json({ success: false, error: err?.message || 'Error guardando proveedor' });
  }
});

app.patch('/api/suppliers/:id', async (req, res: AuthenticatedResponse) => {
  try {
    const { id } = req.params;
    const rawUpdates = req.body || {};
    let updatesPayload: Record<string, any> = { ...rawUpdates };

    // Actualizar en archivo local de inmediato
    const current = loadPersistedSuppliers();
    const existing = current.find((s: any) => s.id === id);
    if (existing) {
      savePersistedSupplier({ ...existing, ...updatesPayload });
    }

    // Intentar en Supabase (con fallback a service role si RLS bloquea)
    const authHeader = req.headers.authorization;
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : undefined;

    const syncPatchWith = async (requestFn: (endpoint: string, options: any) => Promise<{ status: number; data: any; error?: string }>) => {
      let payload: Record<string, any> = { ...updatesPayload };
      let attempts = 0;
      while (attempts < 6) {
        attempts++;
        const result = await requestFn(
          `suppliers?id=eq.${encodeURIComponent(id)}`,
          {
            method: 'PATCH',
            headers: { Prefer: 'return=representation' },
            body: payload
          }
        );
        if (!result.error) {
          const updated = Array.isArray(result.data) ? result.data[0] : result.data;
          return { ok: true, data: updated };
        }
        const missingColMatch = (result.error || '').match(/Could not find the '([^']+)' column of 'suppliers'/i);
        if (missingColMatch && missingColMatch[1] && missingColMatch[1] in payload) {
          delete payload[missingColMatch[1]];
          continue;
        }
        return { ok: false, error: result.error };
      }
      return { ok: false, error: 'Maximo de intentos alcanzado' };
    };

    let patchResult: { ok: boolean; data?: any; error?: string } = { ok: false };
    try {
      patchResult = await syncPatchWith((ep, opts) => supabaseRestRequest(ep, opts, token));
      if (!patchResult.ok) {
        patchResult = await syncPatchWith((ep, opts) => supabaseServiceRestRequest(ep, opts));
      }
    } catch (sbErr) {
      console.warn('Aviso actualizando proveedor en Supabase:', sbErr);
      patchResult = { ok: false, error: String(sbErr) };
    }

    if (patchResult.ok) {
      const merged = { ...(existing || {}), ...rawUpdates, ...(patchResult.data || {}) };
      savePersistedSupplier(merged);
      return res.json({ success: true, data: merged });
    }

    console.warn('No se pudo actualizar proveedor en Supabase:', patchResult.error);
    return res.status(200).json({ success: false, error: patchResult.error || 'Error actualizando proveedor en Supabase' });
  } catch (err: any) {
    return res.status(200).json({ success: false, error: err?.message });
  }
});

app.delete('/api/suppliers/:id', async (req, res: AuthenticatedResponse) => {
  try {
    const { id } = req.params;
    deletePersistedSupplier(id);

    // Eliminar en Supabase (con fallback a service role si RLS bloquea)
    const authHeader = req.headers.authorization;
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : undefined;

    let deleteOk = false;
    let deleteError: any = null;
    try {
      let result = await supabaseRestRequest(
        `suppliers?id=eq.${encodeURIComponent(id)}`,
        { method: 'DELETE' },
        token
      );
      if (result.error) {
        result = await supabaseServiceRestRequest(
          `suppliers?id=eq.${encodeURIComponent(id)}`,
          { method: 'DELETE' }
        );
      }
      if (!result.error) {
        deleteOk = true;
      } else {
        deleteError = result.error;
      }
    } catch (sbErr) {
      console.warn('Aviso eliminando proveedor en Supabase:', sbErr);
      deleteError = sbErr;
    }

    if (!deleteOk) {
      console.warn('No se pudo eliminar proveedor en Supabase:', deleteError);
    }

    return res.json({ success: true });

    return res.json({ success: true });
  } catch (err: any) {
    return res.status(200).json({ success: false, error: err?.message });
  }
});

// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// 7.B SEDES Y ALMACENES (BRANCHES) PROXY
// ---------------------------------------------------------------------------
const BRANCHES_FILE = path.resolve(DATA_DIR, 'branches.json');

function loadPersistedBranches(orgId?: string): any[] {
  try {
    if (fs.existsSync(BRANCHES_FILE)) {
      const content = fs.readFileSync(BRANCHES_FILE, 'utf-8');
      const list = JSON.parse(content);
      if (Array.isArray(list)) {
        if (orgId) {
          return list.filter((b: any) => !b.organization_id || b.organization_id === orgId);
        }
        return list;
      }
    }
  } catch (err) {
    console.warn('Aviso cargando sedes locales:', err);
  }
  return [];
}

function savePersistedBranch(branch: any) {
  try {
    const dir = path.dirname(BRANCHES_FILE);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const current = loadPersistedBranches();
    const idx = current.findIndex((b: any) => b.id === branch.id || (b.code && b.code === branch.code));
    if (idx >= 0) {
      current[idx] = { ...current[idx], ...branch };
    } else {
      current.push(branch);
    }
    fs.writeFileSync(BRANCHES_FILE, JSON.stringify(current, null, 2), 'utf-8');
  } catch (err) {
    console.warn('Aviso guardando sede local:', err);
  }
}

function deletePersistedBranch(id: string) {
  try {
    if (fs.existsSync(BRANCHES_FILE)) {
      const current = loadPersistedBranches();
      const updated = current.filter((b: any) => b.id !== id);
      fs.writeFileSync(BRANCHES_FILE, JSON.stringify(updated, null, 2), 'utf-8');
    }
  } catch (err) {
    console.warn('Aviso eliminando sede local:', err);
  }
}

app.get('/api/branches', async (_req, res: AuthenticatedResponse) => {
  try {
    const orgId = res.locals.supabaseContext!.organizationId;
    
    // 1. Consultar tabla branches en Supabase en tiempo real
    const result = await (res.locals?.supabaseContext
      ? authenticatedSupabaseRestRequest(res, 'branches?select=*&order=created_at.asc')
      : supabaseRestRequest(`branches?select=*&organization_id=eq.${encodeURIComponent(orgId)}&order=created_at.asc`));
    if (!result.error && Array.isArray(result.data)) {
      // Sincronizar archivo local con datos reales de Supabase
      try {
        const dir = path.dirname(BRANCHES_FILE);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(BRANCHES_FILE, JSON.stringify(result.data, null, 2), 'utf-8');
      } catch {}
      return res.json({ success: true, data: result.data });
    }

    // 2. Si hubo fallo de conexión temporal con Supabase, retornar sedes persistidas del usuario (sin datos estáticos)
    const local = loadPersistedBranches(orgId);
    return res.json({ success: true, data: local });
  } catch (err: any) {
    return res.status(200).json({ success: false, error: err?.message, data: loadPersistedBranches() });
  }
});

app.post('/api/branches', async (req, res: AuthenticatedResponse) => {
  try {
    const orgId = res.locals.supabaseContext!.organizationId;
    const rawBranch = req.body || {};
    const branchId = (rawBranch.id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawBranch.id))
      ? rawBranch.id
      : (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'a1b2c3d4-5555-4000-8000-' + Date.now().toString().slice(-12).padStart(12, '0'));
    
    const branchPayload: Record<string, any> = {
      ...rawBranch,
      id: branchId,
      organization_id: orgId,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    };

    // 1. Guardar de inmediato en Supabase en la tabla public.branches
    try {
      const result = await supabaseRestRequest('branches', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: branchPayload
      });

      if (!result.error && result.data) {
        const created = Array.isArray(result.data) ? result.data[0] : result.data;
        savePersistedBranch(created);
        return res.json({ success: true, data: created, source: 'supabase' });
      } else if (result.error) {
        console.warn('Aviso insertando en Supabase branches:', result.error);
      }
    } catch (sbErr) {
      console.warn('Aviso insertando en Supabase branches:', sbErr);
    }

    // 2. Guardar en persistencia local como respaldo para disponibilidad continua
    savePersistedBranch(branchPayload);
    return res.json({ success: true, data: branchPayload, source: 'local' });
  } catch (err: any) {
    return res.status(200).json({ success: false, error: err?.message || 'Error en servidor' });
  }
});

app.patch('/api/branches/:id', async (req, res: AuthenticatedResponse) => {
  try {
    const { id } = req.params;
    const rawUpdates = req.body || {};
    const updatesPayload: Record<string, any> = {
      ...rawUpdates,
      updated_at: new Date().toISOString()
    };

    // Actualizar localmente de inmediato
    const current = loadPersistedBranches();
    const existing = current.find((b: any) => b.id === id);
    if (existing) {
      savePersistedBranch({ ...existing, ...updatesPayload });
    }

    // Actualizar en Supabase
    try {
      const result = await supabaseRestRequest(
        `branches?id=eq.${encodeURIComponent(id)}`,
        {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: updatesPayload
        }
      );

      if (!result.error && result.data) {
        const updated = Array.isArray(result.data) ? result.data[0] : result.data;
        return res.json({ success: true, data: updated });
      }
    } catch (sbErr) {
      console.warn('Aviso actualizando en Supabase branches:', sbErr);
    }

    return res.json({ success: true, data: { id, ...updatesPayload } });
  } catch (err: any) {
    return res.status(200).json({ success: false, error: err?.message });
  }
});

app.delete('/api/branches/:id', async (req, res: AuthenticatedResponse) => {
  try {
    const { id } = req.params;
    deletePersistedBranch(id);

    try {
      await supabaseRestRequest(
        `branches?id=eq.${encodeURIComponent(id)}`,
        { method: 'DELETE' }
      );
    } catch (sbErr) {
      console.warn('Aviso eliminando en Supabase branches:', sbErr);
    }

    return res.json({ success: true });
  } catch (err: any) {
    return res.status(200).json({ success: false, error: err?.message });
  }
});

// ---------------------------------------------------------------------------
// 7.B.2 GESTIÓN DE USUARIOS ASOCIADOS Y CONTROL RBAC PROXY
// ---------------------------------------------------------------------------
const USERS_FILE = path.resolve(DATA_DIR, 'users.json');

function loadPersistedUsers(): any[] {
  try {
    if (fs.existsSync(USERS_FILE)) {
      const content = fs.readFileSync(USERS_FILE, 'utf-8');
      const list = JSON.parse(content);
      if (Array.isArray(list)) return list;
    }
  } catch (err) {
    console.warn('Aviso cargando usuarios locales:', err);
  }
  return [];
}

/**
 * Roles admitidos por la tabla profiles (CHECK: gerente|administrador|cajero|cliente).
 * La interfaz trabaja con nombres legibles (Admin, Cashier, Manager) y se traducen aqui.
 */
function toProfileRole(role?: string | null): string {
  const value = (role || '').trim().toLowerCase();
  if (['admin', 'administrador', 'propietario', 'owner', 'superadmin', 'root'].includes(value)) return 'administrador';
  if (['manager', 'gerente', 'gerente general', 'supervisor'].includes(value)) return 'gerente';
  if (['cashier', 'cajero', 'vendedor'].includes(value)) return 'cajero';
  if (['cliente', 'customer', 'viewer', 'visitante'].includes(value)) return 'cliente';
  return 'cajero';
}

/** Convierte una fila de profiles al modelo de usuario asociado de la interfaz. */
function mapProfileToUser(p: any): any {
  const displayName = (p.full_name || p.name || 'Usuario').trim();
  const names = displayName.split(/\s+/);
  const initials = names.length >= 2 ? `${names[0][0]}${names[1][0]}`.toUpperCase() : names[0].slice(0, 2).toUpperCase();
  return {
    id: p.id,
    name: displayName,
    email: p.email || '',
    role: p.role || 'Cashier',
    title: p.title || 'Personal Asociado',
    active: p.active !== false && p.is_active !== false,
    initials: initials,
    permissions: Array.isArray(p.permissions) ? p.permissions : ['ventas'],
    created_at: p.created_at || new Date().toISOString()
  };
}

function savePersistedUser(user: any) {
  try {
    const dir = path.dirname(USERS_FILE);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const current = loadPersistedUsers();
    const userOrg = String(user.organization_id || '');
    const idx = current.findIndex((u: any) => {
      if (String(u.id) === String(user.id)) return true;
      if (!u.email || !user.email) return false;
      if (String(u.email).toLowerCase() !== String(user.email).toLowerCase()) return false;
      const existingOrg = String(u.organization_id || '');
      // Solo se actualiza por correo si pertenece a la misma organización:
      // un usuario de otro inquilino nunca debe sobrescribirse.
      return existingOrg !== '' && existingOrg === userOrg;
    });
    if (idx >= 0) {
      current[idx] = { ...current[idx], ...user };
    } else {
      current.push(user);
    }
    fs.writeFileSync(USERS_FILE, JSON.stringify(current, null, 2), 'utf-8');
  } catch (err) {
    console.warn('Aviso guardando usuario local:', err);
  }
}

function deletePersistedUser(id: string) {
  try {
    if (fs.existsSync(USERS_FILE)) {
      const current = loadPersistedUsers();
      const updated = current.filter((u: any) => String(u.id) !== String(id));
      fs.writeFileSync(USERS_FILE, JSON.stringify(updated, null, 2), 'utf-8');
    }
  } catch (err) {
    console.warn('Aviso eliminando usuario local:', err);
  }
}

/**
 * Permisos por defecto cuando el perfil no tiene la columna `permissions`
 * (aún no existe en `profiles`): el administrador/gerente ve TODOS los módulos.
 */
function defaultPermissionsForRole(role: any): string[] {
  const r = String(role || '').trim().toLowerCase();
  if (['admin', 'administrador', 'propietario', 'gerente', 'manager', 'superadmin', 'director'].includes(r)) {
    return ['ventas', 'inventario', 'finanzas', 'reportes', 'usuarios'];
  }
  if (['cajero', 'cashier'].includes(r)) {
    return ['ventas'];
  }
  if (['almacenista', 'inventario'].includes(r)) {
    return ['inventario', 'reportes'];
  }
  if (['contador', 'soporte'].includes(r)) {
    return ['finanzas', 'reportes'];
  }
  if (['cliente', 'customer', 'viewer', 'visitante'].includes(r)) {
    return [];
  }
  // Interior desconocido: lista completa para no recortar el menú.
  return ['ventas', 'inventario', 'finanzas', 'reportes', 'usuarios'];
}

/**
 * Permisos efectivos de un perfil. Los permisos guardados mandan, salvo en
 * roles administrativos: un administrador nunca puede quedar con menos
 * módulos que su rol (un guardado parcial en Configuración no debe recortar
 * el menú del dueño del negocio).
 */
function resolveEffectivePermissions(role: any, stored: any): string[] {
  const fromRole = defaultPermissionsForRole(role);
  if (!Array.isArray(stored) || stored.length === 0) return fromRole;

  const r = String(role || '').trim().toLowerCase();
  const isAdminRole = ['admin', 'administrador', 'propietario', 'gerente', 'manager', 'superadmin', 'director'].includes(r);
  if (!isAdminRole) return stored;

  return Array.from(new Set([...fromRole, ...stored]));
}

function mapPersistedUserRows(rows: any[]): any[] {
  return (rows || []).map((p: any) => {
    const names = (p.full_name || p.name || 'Usuario').trim().split(/\s+/);
    const initials = names.length >= 2 ? `${names[0][0]}${names[1][0]}`.toUpperCase() : names[0].slice(0, 2).toUpperCase();
    return {
      id: p.id,
      name: p.full_name || p.name || 'Usuario Registrado',
      email: p.email || '',
      role: p.role || 'Cashier',
      title: p.title || p.position || 'Personal Asociado',
      active: p.active !== false && p.is_active !== false,
      initials: initials,
      permissions: resolveEffectivePermissions(p.role, p.permissions),
      created_at: p.created_at || new Date().toISOString()
    };
  });
}

const INTERNAL_BUSINESS_ROLES = new Set(['gerente', 'administrador', 'cajero']);
const ROLE_DISPLAY_LABEL: Record<string, string> = {
  gerente: 'Gerente',
  administrador: 'Administrador',
  cajero: 'Cajero'
};

function normalizeInternalUserRole(input: any): string | null {
  const value = String(input ?? '').trim().toLowerCase();
  if (!value) return 'cajero';
  const allowed = [
    'gerente',
    'administrador',
    'cajero',
    'admin',
    'manager',
    'cashier',
    'propietario',
    'owner',
    'superadmin',
    'vendedor',
    'gerente general',
    'supervisor'
  ];
  if (!allowed.includes(value)) return null;
  const canonical = toProfileRole(value);
  return INTERNAL_BUSINESS_ROLES.has(canonical) ? canonical : null;
}

async function getOrganizationMemberRows(
  orgId: string
): Promise<Array<{ user_id: string; role?: string }>> {
  try {
    const { data, error } = await supabaseServer
      .from('organization_members')
      .select('user_id, role')
      .eq('organization_id', orgId);
    if (error || !Array.isArray(data)) return [];
    return data
      .filter((m: any) => m?.user_id)
      .map((m: any) => ({
        user_id: String(m.user_id),
        role: m.role ? String(m.role) : undefined
      }));
  } catch (err) {
    console.warn('Aviso consultando organization_members:', err);
    return [];
  }
}

function mergeOrganizationUsersWithLocal(mappedRows: any[], orgId: string): any[] {
  const localScoped = loadPersistedUsers().filter(
    (u: any) => String(u.organization_id || '') === String(orgId)
  );
  const combined = mappedRows.map((su: any) => {
    const lu = localScoped.find(
      (l: any) =>
        String(l.id) === String(su.id) ||
        (l.email && su.email && String(l.email).toLowerCase() === String(su.email).toLowerCase())
    );
    if (!lu) return su;
    const mergedPermissions = Array.isArray(lu.permissions) && lu.permissions.length > 0 ? lu.permissions : su.permissions;
    return {
      ...su,
      name: su.name || lu.name,
      title: lu.title !== undefined && lu.title !== '' ? lu.title : su.title,
      active: su.active !== undefined ? su.active : lu.active,
      permissions: resolveEffectivePermissions(su.role || lu.role, mergedPermissions)
    };
  });

  localScoped.forEach((lu: any) => {
    if (
      !combined.some(
        (cu) =>
          String(cu.id) === String(lu.id) ||
          (cu.email && lu.email && String(cu.email).toLowerCase() === String(lu.email).toLowerCase())
      )
    ) {
      combined.push(lu);
    }
  });

  return combined;
}

/**
 * Lista los usuarios de una organización específica. La fuente principal es
 * organization_members + profiles (service role, siempre acotado al tenant);
 * los archivos locales solo se usan si pertenecen a la misma organización.
 */
async function listOrganizationUsers(orgId: string): Promise<any[]> {
  const memberships = await getOrganizationMemberRows(orgId);
  const memberIds = memberships.map((m) => m.user_id).filter(Boolean);

  if (memberIds.length > 0) {
    const filter = `profiles?select=*&id=in.(${memberIds
      .map((id) => encodeURIComponent(id))
      .join(',')})&order=created_at.desc`;

    let profiles: any[] | null = null;
    try {
      const backup = await supabaseServiceRestRequest(filter);
      if (!backup.error && Array.isArray(backup.data)) {
        profiles = backup.data;
      }
    } catch (svcErr) {
      console.warn('Aviso consultando perfiles con service role:', svcErr);
    }
    if (!profiles) {
      try {
        const result = await supabaseRestRequest(filter);
        if (!result.error && Array.isArray(result.data)) {
          profiles = result.data;
        }
      } catch (sbErr) {
        console.warn('Aviso consultando perfiles en Supabase:', sbErr);
      }
    }

    if (profiles) {
      const mapped = mapPersistedUserRows(profiles).map((row: any) => {
        const membership = memberships.find((m) => m.user_id === String(row.id));
        if (membership?.role) {
          const rawMembership = String(membership.role).trim().toLowerCase();
          const profileCanonical = toProfileRole(row.role);
          let membershipCanonical = toProfileRole(rawMembership);
          if (['admin', 'superadmin', 'root'].includes(rawMembership)) {
            membershipCanonical = profileCanonical === 'gerente' ? 'gerente' : 'administrador';
          }
          // Un membership legacy en 'cliente' no debe ocultar a un perfil
          // interno real (altas antiguas guardaban cliente por error).
          if (membershipCanonical !== 'cliente' || !INTERNAL_BUSINESS_ROLES.has(profileCanonical)) {
            row.role = membershipCanonical;
          } else {
            row.role = profileCanonical;
          }
        }
        return row;
      });
      return mergeOrganizationUsersWithLocal(mapped, orgId);
    }
  }

  // Respaldo local estrictamente acotado al inquilino actual.
  return loadPersistedUsers().filter(
    (u: any) => String(u.organization_id || '') === String(orgId)
  );
}

async function isUserInOrganization(orgId: string, id?: string, email?: string): Promise<boolean> {
  if (!orgId || (!id && !email)) return false;
  const cleanId = String(id || '');
  const cleanEmail = String(email || '').trim().toLowerCase();

  const localMatch = loadPersistedUsers().find(
    (u: any) =>
      String(u.organization_id || '') === String(orgId) &&
      ((cleanId && String(u.id) === cleanId) ||
        (cleanEmail && String(u.email || '').toLowerCase() === cleanEmail))
  );
  if (localMatch) return true;

  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cleanId);
  if (isUuid) {
    try {
      const { data, error } = await supabaseServer
        .from('organization_members')
        .select('user_id')
        .eq('organization_id', orgId)
        .eq('user_id', cleanId)
        .maybeSingle();
      if (!error && data) return true;
    } catch (err) {
      console.warn('Aviso validando membresía de usuario:', err);
    }
  }

  if (cleanEmail) {
    try {
      const prof = await supabaseServiceRestRequest(
        `profiles?select=id&email=eq.${encodeURIComponent(cleanEmail)}&limit=1`
      );
      const uid = !prof.error && Array.isArray(prof.data) ? prof.data[0]?.id : null;
      if (uid) {
        const { data, error } = await supabaseServer
          .from('organization_members')
          .select('user_id')
          .eq('organization_id', orgId)
          .eq('user_id', String(uid))
          .maybeSingle();
        if (!error && data) return true;
      }
    } catch (err) {
      console.warn('Aviso validando membresía por correo:', err);
    }
  }

  return false;
}

const EMAIL_ALREADY_REGISTERED_ERROR =
  'Ese correo ya pertenece a otro usuario registrado. Usa un correo diferente.';

function isDuplicateEmailAuthError(message?: string): boolean {
  return /already (registered|been registered|exists)|user with this email/i.test(
    String(message || '')
  );
}

async function findAuthUserByEmail(email: string): Promise<any | null> {
  const adminClient = getSupabaseAdminClient();
  if (!adminClient) return null;
  const cleanEmail = String(email || '').trim().toLowerCase();
  try {
    for (let page = 1; page <= 10; page++) {
      const { data, error } = await adminClient.auth.admin.listUsers({ page, perPage: 1000 });
      if (error) return null;
      const users = data?.users || [];
      const found = users.find(
        (u: any) => String(u.email || '').trim().toLowerCase() === cleanEmail
      );
      if (found) return found;
      if (users.length < 1000) break;
    }
  } catch (err) {
    console.warn('Aviso buscando usuario existente en Auth:', err);
  }
  return null;
}

/**
 * Comprueba ANTES de validar cupos o roles si el correo ya está registrado
 * (perfil o cuenta de Supabase Auth). Un correo existente pertenece a otro
 * usuario y no se reutiliza ni se sobrescribe su contraseña.
 */
async function isEmailAlreadyRegistered(email: string): Promise<boolean> {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail) return false;

  try {
    const profileRes = await supabaseServiceRestRequest(
      `profiles?select=id&email=eq.${encodeURIComponent(cleanEmail)}&limit=1`
    );
    if (!profileRes.error && Array.isArray(profileRes.data) && profileRes.data.length > 0) {
      return true;
    }
  } catch (err) {
    console.warn('Aviso consultando perfiles por correo registrado:', err);
  }

  const authUser = await findAuthUserByEmail(cleanEmail);
  return Boolean(authUser?.id);
}

app.get('/api/users', async (req, res: AuthenticatedResponse) => {
  try {
    const orgId = res.locals.supabaseContext?.organizationId;
    if (!orgId) {
      return res.status(403).json({ success: false, error: 'Sin organización asignada.' });
    }

    const users = await listOrganizationUsers(orgId);
    return res.json({ success: true, data: users });
  } catch (err: any) {
    return res.status(200).json({ success: false, error: err?.message, data: [] });
  }
});

app.post('/api/users', async (req, res: AuthenticatedResponse) => {
  try {
    const orgId = res.locals.supabaseContext?.organizationId;
    if (!orgId) {
      return res.status(403).json({ success: false, error: 'Sin organización asignada.' });
    }
    const body = req.body || {};
    const cleanName = typeof body.name === 'string' ? body.name.trim() : '';
    const cleanEmail = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (!cleanName || !cleanEmail) {
      return res.status(400).json({ success: false, error: 'El nombre y correo electrónico son obligatorios.' });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return res.status(400).json({ success: false, error: 'El correo electrónico no es válido.' });
    }

    const canonicalRole = normalizeInternalUserRole(body.role);
    if (!canonicalRole) {
      return res.status(400).json({
        success: false,
        error: 'Rol no válido. Usa Gerente, Administrador o Cajero.'
      });
    }

    const password = typeof body.password === 'string' ? body.password : '';
    if (password.length < 6) {
      return res.status(400).json({
        success: false,
        error: 'La contraseña inicial es obligatoria y debe tener al menos 6 caracteres.'
      });
    }

    // Antes de cupos o roles, verificar si el correo ya está en la base de
    // datos: si existe, pertenece a otro usuario y debe pedirse otro correo.
    if (await isEmailAlreadyRegistered(cleanEmail)) {
      return res.status(409).json({
        success: false,
        error: EMAIL_ALREADY_REGISTERED_ERROR
      });
    }

    // Reglas del negocio: máximo 3 usuarios internos y un solo usuario por rol,
    // contando únicamente los usuarios de la organización activa.
    const orgUsers = await listOrganizationUsers(orgId);
    const internalUsers = orgUsers.filter((u: any) =>
      INTERNAL_BUSINESS_ROLES.has(toProfileRole(u?.role))
    );
    if (internalUsers.length >= 3) {
      return res.status(409).json({
        success: false,
        error: 'Límite alcanzado: este negocio ya tiene 3 usuarios (Gerente, Administrador y Cajero).'
      });
    }
    if (
      internalUsers.some(
        (u: any) => toProfileRole(u?.role) === canonicalRole && String(u?.id) !== String(body.id || '')
      )
    ) {
      return res.status(409).json({
        success: false,
        error: `Ya existe un usuario con el rol ${ROLE_DISPLAY_LABEL[canonicalRole]} en este negocio.`
      });
    }

    // Permisos por rol cuando el formulario no los envía (misma matriz que el menú).
    const ALLOWED_USER_PERMISSIONS = ['ventas', 'inventario', 'finanzas', 'reportes', 'usuarios'];
    let permissions = Array.isArray(body.permissions)
      ? body.permissions.map(String).filter((perm: string) => ALLOWED_USER_PERMISSIONS.includes(perm))
      : [];
    if (permissions.length === 0) {
      permissions = defaultPermissionsForRole(canonicalRole);
    }

    // 1. Crear la cuenta de acceso en Supabase Auth. Nunca se simula el alta:
    //    si Auth falla, se devuelve error y no se guarda un usuario fantasma.
    const adminClient = getSupabaseAdminClient();
    let authUserId = '';
    let createdAuthUserId: string | null = null;

    if (adminClient) {
      const { data: adminData, error: adminError } = await adminClient.auth.admin.createUser({
        email: cleanEmail,
        password,
        user_metadata: { full_name: cleanName, role: canonicalRole },
        email_confirm: true
      });
      if (!adminError && adminData?.user?.id) {
        authUserId = adminData.user.id;
        createdAuthUserId = authUserId;
      } else {
        const existingAuth = await findAuthUserByEmail(cleanEmail);
        if (existingAuth?.id || isDuplicateEmailAuthError(adminError?.message)) {
          return res.status(409).json({
            success: false,
            error: EMAIL_ALREADY_REGISTERED_ERROR
          });
        }
        return res.status(500).json({
          success: false,
          error: `No se pudo crear la cuenta de acceso: ${adminError?.message || 'error desconocido en Auth'}`
        });
      }
    } else {
      // Sin cliente admin: solo se acepta un alta real de Supabase Auth.
      const signUpResult = await supabaseServer.auth.signUp({
        email: cleanEmail,
        password,
        options: { data: { full_name: cleanName, role: canonicalRole } }
      });
      if (signUpResult?.data?.user?.id) {
        authUserId = signUpResult.data.user.id;
        createdAuthUserId = authUserId;
      }
    }

    if (!authUserId) {
      return res.status(500).json({
        success: false,
        error: 'No se pudo crear la cuenta de acceso del usuario en Supabase Auth.'
      });
    }

    // 2. Vincular el usuario a la organización actual con el rol canónico.
    const { error: membershipError } = await supabaseServer
      .from('organization_members')
      .upsert(
        { organization_id: orgId, user_id: authUserId, role: canonicalRole },
        { onConflict: 'organization_id,user_id' }
      );
    if (membershipError) {
      if (createdAuthUserId && adminClient) {
        try {
          await adminClient.auth.admin.deleteUser(createdAuthUserId);
        } catch (cleanupErr) {
          console.warn('Aviso limpiando usuario Auth tras fallo de membresía:', cleanupErr);
        }
      }
      console.warn('Error asignando membresía de organización:', membershipError);
      return res.status(500).json({
        success: false,
        error: `No se pudo asignar el usuario al negocio: ${membershipError.message || 'error de base de datos'}`
      });
    }

    // 3. Sincronizar el perfil en Supabase (tabla profiles) con el rol canónico.
    const title = body.title ? String(body.title).trim() : ROLE_DISPLAY_LABEL[canonicalRole];
    const profilePayload = {
      id: authUserId,
      email: cleanEmail,
      full_name: cleanName,
      role: canonicalRole,
      title,
      active: body.active !== undefined ? Boolean(body.active) : true,
      permissions
    };
    let profileSynced = false;
    try {
      const profileRes = await supabaseServiceRestRequest('profiles', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates' },
        body: profilePayload
      });
      if (!profileRes.error) {
        profileSynced = true;
      } else {
        const patchRes = await supabaseServiceRestRequest(
          `profiles?id=eq.${encodeURIComponent(authUserId)}`,
          {
            method: 'PATCH',
            headers: { Prefer: 'return=representation' },
            body: profilePayload
          }
        );
        if (!patchRes.error && Array.isArray(patchRes.data) && patchRes.data.length > 0) {
          profileSynced = true;
        }
      }
    } catch (sbErr) {
      console.warn('Aviso sincronizando usuario con Supabase profiles:', sbErr);
    }

    const names = cleanName.split(/\s+/).filter(Boolean);
    const initials = names.length >= 2
      ? `${names[0][0]}${names[1][0]}`.toUpperCase()
      : (names[0] || 'US').slice(0, 2).toUpperCase();

    const newUser: Record<string, any> = {
      id: authUserId,
      name: cleanName,
      email: cleanEmail,
      role: canonicalRole,
      title,
      active: body.active !== undefined ? Boolean(body.active) : true,
      initials,
      permissions,
      organization_id: orgId,
      created_at: new Date().toISOString()
    };

    // 4. Guardar copia local acotada a la organización actual.
    savePersistedUser(newUser);

    if (!profileSynced) {
      console.warn('Perfil no sincronizado en Supabase para el usuario:', authUserId);
    }

    return res.json({
      success: true,
      data: newUser,
      message: 'Usuario registrado exitosamente.'
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Error al crear usuario' });
  }
});

app.patch('/api/users/:id', async (req, res: AuthenticatedResponse) => {
  try {
    const ctx = res.locals.supabaseContext;
    const orgId = ctx?.organizationId;
    if (!orgId) {
      return res.status(403).json({ success: false, error: 'Sin organización asignada.' });
    }
    const { id } = req.params;
    const updates = req.body || {};

    // El usuario debe pertenecer a la organización activa del Gerente.
    const orgUsers = await listOrganizationUsers(orgId);
    const existing = orgUsers.find((u: any) => String(u.id) === String(id));
    if (!existing) {
      return res.status(404).json({ success: false, error: 'Usuario no encontrado en este negocio.' });
    }

    const currentRole = toProfileRole(existing.role);
    let nextRole = currentRole;
    if (updates.role !== undefined && updates.role !== null && String(updates.role).trim() !== '') {
      const normalized = normalizeInternalUserRole(updates.role);
      if (!normalized) {
        return res.status(400).json({
          success: false,
          error: 'Rol no válido. Usa Gerente, Administrador o Cajero.'
        });
      }
      nextRole = normalized;
    }

    // El rol Gerente es protegido: no se degrada ni se desactiva.
    if (currentRole === 'gerente' && nextRole !== 'gerente') {
      return res.status(409).json({ success: false, error: 'El rol Gerente no puede cambiarse a otro rol.' });
    }
    if (nextRole !== currentRole) {
      const roleTaken = orgUsers.some(
        (u: any) => String(u.id) !== String(id) && toProfileRole(u.role) === nextRole
      );
      if (roleTaken) {
        return res.status(409).json({
          success: false,
          error: `Ya existe un usuario con el rol ${ROLE_DISPLAY_LABEL[nextRole]} en este negocio.`
        });
      }
    }

    const nextActive = updates.active !== undefined ? Boolean(updates.active) : existing.active !== false;
    if (currentRole === 'gerente' && !nextActive) {
      return res.status(409).json({ success: false, error: 'El usuario Gerente no puede desactivarse.' });
    }
    const isSelf =
      String(id) === String(ctx?.userId || '') ||
      (existing.email &&
        ctx?.userEmail &&
        String(existing.email).toLowerCase() === String(ctx.userEmail).toLowerCase());
    if (isSelf && currentRole === 'gerente' && (nextRole !== 'gerente' || !nextActive)) {
      return res.status(409).json({
        success: false,
        error: 'Tu propio usuario Gerente no puede desactivarse ni degradarse.'
      });
    }

    const password = typeof updates.password === 'string' ? updates.password : '';
    if (updates.password !== undefined && password !== '' && password.length < 6) {
      return res.status(400).json({
        success: false,
        error: 'La nueva contraseña debe tener al menos 6 caracteres.'
      });
    }

    const displayName = updates.name ? String(updates.name).trim() : (existing.name || '');
    const names = displayName.split(/\s+/).filter(Boolean);
    const initials = names.length >= 2
      ? `${names[0][0]}${names[1][0]}`.toUpperCase()
      : (names[0] || 'US').slice(0, 2).toUpperCase();
    const nextEmail = updates.email ? String(updates.email).trim().toLowerCase() : (existing.email || '');
    const nextTitle = updates.title !== undefined ? updates.title : (existing.title || ROLE_DISPLAY_LABEL[nextRole]);
    const nextPermissions = Array.isArray(updates.permissions)
      ? updates.permissions.map(String)
      : (existing.permissions || defaultPermissionsForRole(nextRole));

    const updatedUser = {
      ...existing,
      id: existing.id || id,
      name: displayName,
      email: nextEmail,
      role: nextRole,
      title: nextTitle,
      active: nextActive,
      permissions: resolveEffectivePermissions(nextRole, nextPermissions),
      initials,
      organization_id: orgId,
      updated_at: new Date().toISOString()
    };

    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(updatedUser.id));
    if (isUuid) {
      // 1. Contraseña y metadata en Supabase Auth (primero, para no dejar
      //    cambios a medias si falla la actualización de la contraseña).
      if (password || nextRole !== currentRole) {
        const adminClient = getSupabaseAdminClient();
        if (!adminClient) {
          if (password) {
            return res.status(500).json({
              success: false,
              error: 'No se pudo actualizar la contraseña: falta configuración de administración de Auth.'
            });
          }
        } else {
          const authUpdate: Record<string, any> = {
            user_metadata: { role: nextRole, full_name: displayName }
          };
          if (password) authUpdate.password = password;
          const { error: authUpdateError } = await adminClient.auth.admin.updateUserById(
            String(updatedUser.id),
            authUpdate
          );
          if (authUpdateError) {
            if (password) {
              return res.status(500).json({
                success: false,
                error: `No se pudo actualizar la contraseña: ${authUpdateError.message}`
              });
            }
            console.warn('Aviso actualizando metadata de Auth:', authUpdateError);
          }
        }
      }

      // 2. Sincronizar membresía con el rol canónico.
      const { error: membershipError } = await supabaseServer
        .from('organization_members')
        .update({ role: nextRole })
        .eq('organization_id', orgId)
        .eq('user_id', updatedUser.id);
      if (membershipError) {
        console.warn('Error actualizando membresía de usuario:', membershipError);
        return res.status(500).json({
          success: false,
          error: `No se pudo actualizar el rol del usuario: ${membershipError.message || 'error de base de datos'}`
        });
      }

      // 3. Sincronizar profiles (incluye estado); si no existe todavía, se crea.
      const sbPayload: Record<string, any> = {
        id: updatedUser.id,
        full_name: updatedUser.name,
        email: updatedUser.email,
        role: nextRole,
        title: nextTitle,
        active: nextActive,
        permissions: updatedUser.permissions
      };
      try {
        const updateResult = await supabaseServiceRestRequest(
          `profiles?id=eq.${encodeURIComponent(String(updatedUser.id))}`,
          {
            method: 'PATCH',
            headers: { Prefer: 'return=representation' },
            body: sbPayload
          }
        );
        const updatedRows =
          !updateResult.error && Array.isArray(updateResult.data) ? updateResult.data.length : 0;
        if (!updateResult.error && updatedRows === 0) {
          const insertResult = await supabaseServiceRestRequest('profiles', {
            method: 'POST',
            headers: { Prefer: 'resolution=merge-duplicates' },
            body: sbPayload
          });
          if (insertResult.error) {
            console.warn('Aviso creando perfil en Supabase:', insertResult.error);
          }
        } else if (updateResult.error) {
          console.warn('Aviso actualizando perfil en Supabase:', updateResult.error);
        }
      } catch (sbErr) {
        console.warn('Aviso sincronizando perfil en Supabase:', sbErr);
      }
    }

    // 4. Perfil operativo en la persistencia local, acotado a la organización.
    savePersistedUser(updatedUser);

    return res.json({ success: true, data: updatedUser });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message });
  }
});

app.post('/api/users/:id/toggle-status', async (req, res: AuthenticatedResponse) => {
  try {
    const ctx = res.locals.supabaseContext;
    const orgId = ctx?.organizationId;
    if (!orgId) {
      return res.status(403).json({ success: false, error: 'Sin organización asignada.' });
    }
    const { id } = req.params;
    const orgUsers = await listOrganizationUsers(orgId);
    const existing = orgUsers.find((u: any) => String(u.id) === String(id));
    if (!existing) {
      return res.status(404).json({ success: false, error: 'Usuario no encontrado en este negocio.' });
    }

    const role = toProfileRole(existing.role);
    const newActiveState = existing.active === false;
    if (role === 'gerente' && !newActiveState) {
      return res.status(409).json({ success: false, error: 'El usuario Gerente no puede desactivarse.' });
    }
    const isSelf =
      String(id) === String(ctx?.userId || '') ||
      (existing.email &&
        ctx?.userEmail &&
        String(existing.email).toLowerCase() === String(ctx.userEmail).toLowerCase());
    if (isSelf && !newActiveState) {
      return res.status(409).json({ success: false, error: 'No puedes desactivar tu propio usuario.' });
    }

    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(existing.id || id));
    if (isUuid) {
      try {
        const profileResult = await supabaseServiceRestRequest(
          `profiles?id=eq.${encodeURIComponent(String(existing.id || id))}`,
          {
            method: 'PATCH',
            headers: { Prefer: 'return=representation' },
            body: { active: newActiveState }
          }
        );
        if (profileResult.error) {
          return res.status(500).json({
            success: false,
            error: `No se pudo actualizar el estado del usuario: ${profileResult.error}`
          });
        }
      } catch (sbErr: any) {
        return res.status(500).json({
          success: false,
          error: `No se pudo actualizar el estado del usuario: ${sbErr?.message || 'error de red'}`
        });
      }
    }

    const updatedUser = {
      ...existing,
      id: existing.id || id,
      active: newActiveState,
      organization_id: orgId,
      updated_at: new Date().toISOString()
    };

    savePersistedUser(updatedUser);
    return res.json({ success: true, data: updatedUser, active: newActiveState });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message });
  }
});

app.delete('/api/users/:id', async (req, res: AuthenticatedResponse) => {
  try {
    const ctx = res.locals.supabaseContext;
    const orgId = ctx?.organizationId;
    const isAuthenticated = !!(ctx?.userEmail || ctx?.userId);
    if (!isAuthenticated || !orgId) {
      return res.status(401).json({ success: false, error: 'Sesión requerida para eliminar usuarios.' });
    }
    const { id } = req.params;

    const orgUsers = await listOrganizationUsers(orgId);
    const existing = orgUsers.find((u: any) => String(u.id) === String(id));
    if (!existing) {
      return res.status(404).json({ success: false, error: 'Usuario no encontrado en este negocio.' });
    }

    const existingEmail = String(existing.email || '').trim().toLowerCase();
    const isSelf =
      String(existing.id || id) === String(ctx.userId || '') ||
      (existingEmail && ctx.userEmail && existingEmail === String(ctx.userEmail).trim().toLowerCase());
    if (isSelf) {
      return res.status(409).json({ success: false, error: 'No puedes eliminar tu propio usuario.' });
    }
    if (toProfileRole(existing.role) === 'gerente') {
      return res.status(409).json({ success: false, error: 'El usuario Gerente no puede eliminarse.' });
    }

    const targetId = String(existing.id || id);
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(targetId);

    if (isUuid) {
      // 1. Quitar la membresía de la organización actual.
      const { error: membershipError } = await supabaseServer
        .from('organization_members')
        .delete()
        .eq('organization_id', orgId)
        .eq('user_id', targetId);
      if (membershipError) {
        return res.status(500).json({
          success: false,
          error: `No se pudo quitar la membresía del usuario: ${membershipError.message || 'error de base de datos'}`
        });
      }

      // 2. Eliminar el perfil (service role con verificación).
      try {
        const filter = `profiles?id=eq.${encodeURIComponent(targetId)}`;
        const deleteResult = await supabaseServiceRestRequest(filter, { method: 'DELETE' });
        if (deleteResult.error) {
          console.warn('Aviso eliminando perfil en Supabase:', deleteResult.error);
        }
      } catch (svcErr) {
        console.warn('Aviso eliminando perfil en Supabase:', svcErr);
      }
    }

    deletePersistedUser(targetId);
    deletePersistedUser(id);

    // 3. Eliminar la cuenta de Auth solo si ya no pertenece a ninguna
    //    organización (best-effort: no bloquea la baja del negocio).
    if (isUuid) {
      try {
        const adminClient = getSupabaseAdminClient();
        if (adminClient) {
          const { data: remaining, error: remainingError } = await supabaseServer
            .from('organization_members')
            .select('user_id')
            .eq('user_id', targetId);
          if (!remainingError && (!Array.isArray(remaining) || remaining.length === 0)) {
            const { error: authDeleteError } = await adminClient.auth.admin.deleteUser(targetId);
            if (authDeleteError) {
              console.warn('Aviso eliminando cuenta de Auth:', authDeleteError);
            }
          }
        }
      } catch (authDelErr) {
        console.warn('Aviso eliminando cuenta de Auth:', authDelErr);
      }
    }

    return res.json({ success: true, message: 'Usuario eliminado exitosamente.' });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message });
  }
});

// ---------------------------------------------------------------------------
// 7.C MÓDULO DE GASTOS FIJOS Y VARIABLES (EXPENSES) PROXY
// ---------------------------------------------------------------------------
app.get('/api/expense-categories', async (_req, res: AuthenticatedResponse) => {
  try {
    const orgId = res.locals.supabaseContext?.organizationId;
    if (!orgId) {
      return res.status(200).json({ success: true, data: localExpenseCategories.load(), source: 'local' });
    }
    const result = await authenticatedSupabaseRestRequest(
      res,
      `expense_categories?organization_id=eq.${encodeURIComponent(orgId)}&select=*&order=name.asc`
    );
    if (result.error) {
      return res.status(200).json({ success: true, data: localExpenseCategories.load(orgId), source: 'local' });
    }
    return res.json({ success: true, data: result.data || [] });
  } catch (err: any) {
    return res.status(200).json({ success: true, data: localExpenseCategories.load(res.locals.supabaseContext?.organizationId), source: 'local' });
  }
});

app.post('/api/expense-categories', async (req, res: AuthenticatedResponse) => {
  try {
    const orgId = res.locals.supabaseContext?.organizationId;
    const { name, is_default, type } = req.body || {};
    if (!name || typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ success: false, error: 'El nombre de la categoría es obligatorio.' });
    }
    const categoryType = type === 'VARIABLE' ? 'VARIABLE' : type === 'FIJO' ? 'FIJO' : null;
    const baseBody: Record<string, any> = {
      organization_id: orgId,
      name: name.trim(),
      is_default: !!is_default,
      created_at: new Date().toISOString()
    };

    let result = await authenticatedSupabaseRestRequest(res, 'expense_categories', {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: categoryType ? { ...baseBody, type: categoryType } : baseBody
    });
    let typeSaved = Boolean(categoryType);
    // Si la migración 0044 aún no está aplicada, la categoría se guarda igual sin su tipo.
    if (result.error && categoryType && /type/i.test(String(result.error))) {
      result = await authenticatedSupabaseRestRequest(res, 'expense_categories', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: baseBody
      });
      typeSaved = false;
    }
    if (result.error) {
      const saved = localExpenseCategories.upsert(
        {
          ...baseBody,
          type: categoryType
        },
        ['name']
      );
      return res.json({ success: true, data: saved, source: 'local', typeSaved: false });
    }
    const created = Array.isArray(result.data) ? result.data[0] : result.data;
    return res.json({ success: true, data: created, typeSaved });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message });
  }
});

app.get('/api/expenses', async (_req, res: AuthenticatedResponse) => {
  try {
    const orgId = res.locals.supabaseContext?.organizationId;
    if (!orgId) {
      return res.status(200).json({ success: true, data: localExpenses.load(), source: 'local' });
    }
    const result = await authenticatedSupabaseRestRequest(
      res,
      `expenses?organization_id=eq.${encodeURIComponent(orgId)}&select=*&order=due_date.asc,created_at.desc`
    );
    if (result.error) {
      return res.status(200).json({ success: true, data: localExpenses.load(orgId), source: 'local' });
    }
    return res.json({ success: true, data: result.data || [] });
  } catch (err: any) {
    return res.status(200).json({ success: true, data: localExpenses.load(res.locals.supabaseContext?.organizationId), source: 'local' });
  }
});

app.post('/api/expenses', async (req, res: AuthenticatedResponse) => {
  try {
    const orgId = res.locals.supabaseContext?.organizationId;
    const rawExpense = req.body || {};
    let expensePayload: Record<string, any> = { ...rawExpense };
    if (orgId && !expensePayload.organization_id) {
      expensePayload.organization_id = orgId;
    }

    // Sanitizar UUIDs opcionales
    const isValidUuid = (val?: string | null) =>
      typeof val === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val);
    if (expensePayload.branch_id && !isValidUuid(expensePayload.branch_id)) {
      delete expensePayload.branch_id;
    }
    if (expensePayload.payment_account_id && !isValidUuid(expensePayload.payment_account_id)) {
      delete expensePayload.payment_account_id;
    }

    // La tasa del gasto se resuelve aquí: nunca se guarda el default 1.
    expensePayload.exchange_rate = resolveTransactionRate(expensePayload.exchange_rate, orgId).rate;

    let attempts = 0;
    let lastError: string | null = null;

    while (attempts < 6) {
      attempts++;
      const result = await authenticatedSupabaseRestRequest(res, 'expenses', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: expensePayload
      });

      if (!result.error && result.data) {
        const created = Array.isArray(result.data) ? result.data[0] : result.data;
        const savedExpense = { ...rawExpense, ...created };
        const receiptOrgId = res.locals.supabaseContext?.organizationId;
        const receiptResult = receiptOrgId
          ? await issueExpenseReceipt({
              organizationId: receiptOrgId,
              type: 'GASTO',
              expense: savedExpense,
              issuedBy: res.locals.supabaseContext?.userEmail || null
            })
          : { receipt: null, warning: undefined };
        return res.json({
          success: true,
          data: savedExpense,
          receipt: receiptResult.receipt,
          receiptWarning: receiptResult.warning || null
        });
      }

      lastError = result.error || 'Error insertando gasto';
      const missingColMatch = lastError.match(/Could not find the '([^']+)' column of 'expenses'/i);
      if (missingColMatch && missingColMatch[1] && missingColMatch[1] in expensePayload) {
        delete expensePayload[missingColMatch[1]];
        continue;
      }
      break;
    }

    const saved = localExpenses.upsert(
      { ...expensePayload, id: expensePayload.id || `exp-${Date.now()}` },
      ['id']
    );
    return res.json({ success: true, data: { ...rawExpense, ...saved }, source: 'local' });
  } catch (err: any) {
    if (sendRateUnavailable(res, err)) return;
    return res.status(200).json({ success: false, error: err?.message || 'Error en servidor' });
  }
});

app.patch('/api/expenses/:id', async (req, res: AuthenticatedResponse) => {
  try {
    const { id } = req.params;
    const rawUpdates = req.body || {};
    let updatesPayload: Record<string, any> = { ...rawUpdates };

    const isValidUuid = (val?: string | null) =>
      typeof val === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val);
    if ('branch_id' in updatesPayload && updatesPayload.branch_id && !isValidUuid(updatesPayload.branch_id)) {
      delete updatesPayload.branch_id;
    }
    if ('payment_account_id' in updatesPayload && updatesPayload.payment_account_id && !isValidUuid(updatesPayload.payment_account_id)) {
      delete updatesPayload.payment_account_id;
    }

    let attempts = 0;
    let lastError: string | null = null;

    while (attempts < 6) {
      attempts++;
      const result = await authenticatedSupabaseRestRequest(
        res,
        `expenses?id=eq.${encodeURIComponent(id)}`,
        {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: updatesPayload
        }
      );

      if (!result.error) {
        const updated = Array.isArray(result.data) ? result.data[0] : result.data;
        return res.json({ success: true, data: { ...rawUpdates, ...updated } });
      }

      lastError = result.error || 'Error actualizando gasto';
      const missingColMatch = lastError.match(/Could not find the '([^']+)' column of 'expenses'/i);
      if (missingColMatch && missingColMatch[1] && missingColMatch[1] in updatesPayload) {
        delete updatesPayload[missingColMatch[1]];
        continue;
      }
      break;
    }

    const saved = localExpenses.upsert({ ...updatesPayload, id }, ['id']);
    return res.json({ success: true, data: { ...rawUpdates, ...saved }, source: 'local' });
  } catch (err: any) {
    return res.status(200).json({ success: false, error: err?.message });
  }
});

app.put('/api/expenses/:id', async (req, res: AuthenticatedResponse) => {
  try {
    const { id } = req.params;
    const rawUpdates = req.body || {};
    let updatesPayload: Record<string, any> = { ...rawUpdates };

    const isValidUuid = (val?: string | null) =>
      typeof val === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val);
    if ('branch_id' in updatesPayload && updatesPayload.branch_id && !isValidUuid(updatesPayload.branch_id)) {
      delete updatesPayload.branch_id;
    }
    if ('payment_account_id' in updatesPayload && updatesPayload.payment_account_id && !isValidUuid(updatesPayload.payment_account_id)) {
      delete updatesPayload.payment_account_id;
    }

    const result = await authenticatedSupabaseRestRequest(
      res,
      `expenses?id=eq.${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: updatesPayload
      }
    );

    if (!result.error) {
      const updated = Array.isArray(result.data) ? result.data[0] : result.data;
      return res.json({ success: true, data: { ...rawUpdates, ...updated } });
    }
    const saved = localExpenses.upsert({ ...updatesPayload, id }, ['id']);
    return res.json({ success: true, data: { ...rawUpdates, ...saved }, source: 'local' });
  } catch (err: any) {
    return res.status(200).json({ success: false, error: err?.message });
  }
});

app.delete('/api/expenses/:id', async (req, res: AuthenticatedResponse) => {
  try {
    const { id } = req.params;
    const result = await authenticatedSupabaseRestRequest(
      res,
      `expenses?id=eq.${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    );
    if (result.error) {
      localExpenses.remove((row: any) => row.id === id);
      return res.json({ success: true, source: 'local' });
    }
    return res.json({ success: true });
  } catch (err: any) {
    return res.status(200).json({ success: false, error: err?.message });
  }
});

// Endpoint para registrar pago de gasto con auditoría y enlace a tesorería
app.post('/api/expenses/:id/pay', async (req, res: AuthenticatedResponse) => {
  try {
    const orgId = res.locals.supabaseContext?.organizationId;
    const { id } = req.params;
    const {
      amount,
      currency,
      exchangeRate,
      paidAt,
      paymentMethod,
      bankAccountId,
      reference,
      notes,
      nextDueDate
    } = req.body || {};

    const numAmount = parseFloat(amount);
    if (!numAmount || numAmount <= 0) {
      return res.status(400).json({ success: false, error: 'Monto de pago no válido.' });
    }

    const payDate = paidAt || new Date().toISOString().split('T')[0];
    // Tasa del pago resuelta en el servidor (nunca 1 ni una tasa vieja).
    const paymentRate = resolveTransactionRate(exchangeRate, orgId).rate;

    // 1. Registrar pago en expense_payments
    let paymentRow: any = null;
    try {
      const payIns = await authenticatedSupabaseRestRequest(res, 'expense_payments', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: {
          expense_id: id,
          organization_id: orgId,
          amount: numAmount,
          currency: currency || 'USD',
          exchange_rate: paymentRate,
          paid_at: new Date().toISOString(),
          payment_method: paymentMethod || 'Transferencia bancaria',
          bank_account_id: bankAccountId || null,
          reference: reference || null,
          notes: notes || null
        }
      });
      if (!payIns.error && Array.isArray(payIns.data)) paymentRow = payIns.data[0];
    } catch (e) {
      console.warn('Aviso registrando en expense_payments:', e);
    }

    // 2. Si se especificó cuenta bancaria, registrar movimiento de egreso
    if (bankAccountId) {
      try {
        const accRes = await authenticatedSupabaseRestRequest(res, `bank_accounts?id=eq.${encodeURIComponent(bankAccountId)}&select=balance,currency,organization_id,bank_name`);
        const accList = (!accRes.error && Array.isArray(accRes.data) && accRes.data.length > 0) ? accRes.data : loadPersistedBankAccounts().filter((a: any) => a.id === bankAccountId);
        
        if (accList.length > 0) {
          const acc = accList[0];
          // El monto se normaliza a USD con la tasa del servidor y luego se
          // expresa en la moneda real de la cuenta bancaria.
          const amountUsd = String(currency || 'USD').toUpperCase() === 'VES'
            ? roundMoney(numAmount / paymentRate)
            : roundMoney(numAmount);
          const deductionAmount = computeBankAmountForCurrency(amountUsd, paymentRate, acc.currency).amount;
          const currentBalance = Number(acc.balance) || 0;
          const newBalance = roundMoney(currentBalance - deductionAmount);
          
          await authenticatedSupabaseRestRequest(res, `bank_accounts?id=eq.${encodeURIComponent(bankAccountId)}`, {
            method: 'PATCH',
            headers: { Prefer: 'return=representation' },
            body: { balance: newBalance }
          });

          savePersistedBankAccount({ ...acc, balance: newBalance });

          const mov = {
            id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'mov-' + Date.now(),
            organization_id: acc.organization_id || orgId || '00000000-0000-0000-0000-000000000001',
            bank_account_id: bankAccountId,
            type: 'SALIDA',
            concept: notes || `Pago de gasto operativo (${currency || 'USD'} ${numAmount.toFixed(2)})`,
            reference: reference || `EXP-${id.slice(0, 8)}`,
            user_name: 'Administración / Gastos',
            rate: paymentRate,
            commission: 0,
            commission_type: 'Fija',
            amount: deductionAmount,
            created_at: new Date().toISOString()
          };

          savePersistedBankMovement(mov);
          try {
            await authenticatedSupabaseRestRequest(res, 'bank_movements', {
              method: 'POST',
              headers: { Prefer: 'return=representation' },
              body: mov
            });
          } catch {}
        }
      } catch (bmErr) {
        console.warn('Aviso registrando movimiento bancario de gasto:', bmErr);
      }
    }

    // 3. Actualizar el registro del gasto (último pago y próxima fecha si es fijo)
    const updates: Record<string, any> = {
      last_payment_date: payDate,
      updated_at: new Date().toISOString()
    };
    if (nextDueDate) {
      updates.due_date = nextDueDate;
      updates.status = 'PENDIENTE';
    } else {
      updates.status = 'PAGADO';
    }

    const updateRes = await authenticatedSupabaseRestRequest(
      res,
      `expenses?id=eq.${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: updates
      }
    );

    // 4. Comprobante del pago del gasto (no bloquea el pago).
    let expenseRow: any = null;
    try {
      const expenseRes = await authenticatedSupabaseRestRequest(
        res,
        `expenses?id=eq.${encodeURIComponent(id)}&select=*&limit=1`
      );
      expenseRow = !expenseRes.error && Array.isArray(expenseRes.data) ? expenseRes.data[0] : null;
    } catch {
      expenseRow = null;
    }
    const paidExpense = expenseRow || { id, name: notes || 'Gasto', exchange_rate: paymentRate };
    const receiptResult = orgId
      ? await issueExpenseReceipt({
          organizationId: orgId,
          type: 'PAGO_GASTO',
          expense: paidExpense,
          payment: {
            ...(paymentRow || {}),
            amount: numAmount,
            currency: currency || 'USD',
            exchange_rate: paymentRate,
            payment_method: paymentMethod || 'Transferencia bancaria',
            reference: reference || null,
            notes: notes || null,
            paid_at: new Date().toISOString()
          },
          issuedBy: res.locals.supabaseContext?.userEmail || null
        })
      : { receipt: null, warning: undefined };

    return res.json({
      success: true,
      message: 'Pago de gasto registrado exitosamente.',
      data: updateRes.data || updates,
      exchange_rate: paymentRate,
      rate: paymentRate,
      receipt: receiptResult.receipt,
      receiptWarning: receiptResult.warning || null
    });
  } catch (err: any) {
    if (sendRateUnavailable(res, err)) return;
    return res.status(500).json({ success: false, error: err?.message || 'Error procesando pago de gasto' });
  }
});

/** Historial de pagos de un gasto (solo del inquilino de la sesión). */
app.get('/api/expenses/:id/payments', async (req, res: AuthenticatedResponse) => {
  try {
    const orgId = res.locals.supabaseContext?.organizationId;
    if (!orgId) return res.json({ success: true, data: [] });
    const { id } = req.params;
    const result = await authenticatedSupabaseRestRequest(
      res,
      `expense_payments?expense_id=eq.${encodeURIComponent(id)}&organization_id=eq.${encodeURIComponent(orgId)}&select=*&order=paid_at.desc`
    );
    if (result.error) {
      return res.json({ success: true, data: [], warning: result.error });
    }
    return res.json({ success: true, data: result.data || [] });
  } catch (err: any) {
    return res.status(200).json({ success: true, data: [], warning: err?.message });
  }
});

// ---------------------------------------------------------------------------
// 8. VENTAS, CUENTAS POR COBRAR Y CUENTAS POR PAGAR PROXY
// ---------------------------------------------------------------------------
app.get('/api/sales', async (_req, res: AuthenticatedResponse) => {
  try {
    const orgId = res.locals.supabaseContext!.organizationId;
    const result = await authenticatedSupabaseRestRequest(
      res,
      `sales?organization_id=eq.${encodeURIComponent(orgId)}&select=id,doc_number,created_at,total_usd,total_ves,status,payment_type,doc_type&order=created_at.desc&limit=100`
    );
    if (result.error) {
      return res.status(200).json({ success: true, data: localSales.load(orgId), source: 'local' });
    }
    return res.json({ success: true, data: result.data || [] });
  } catch (err: any) {
    return res.status(200).json({ success: true, data: localSales.load(res.locals.supabaseContext?.organizationId), source: 'local' });
  }
});

app.get('/api/sales/rotation', async (_req, res: AuthenticatedResponse) => {
  // Rotacion real por SKU: suma de unidades vendidas en las ultimas 300
  // ventas COMPLETADAS del inquilino activo (sales + sale_items). Alimenta
  // el catalogo destacado del POS en movil; el cliente nunca consulta
  // Supabase directo (regla de dominio: credenciales solo en el servidor).
  try {
    const orgId = res.locals.supabaseContext!.organizationId;
    const result = await authenticatedSupabaseRestRequest(
      res,
      `sales?organization_id=eq.${encodeURIComponent(orgId)}&status=eq.COMPLETADA&select=id,sale_items(sku,quantity)&order=created_at.desc&limit=300`
    );
    if (result.error) {
      return res.status(200).json({ success: true, data: {}, warnings: result.error });
    }
    const rotation: Record<string, number> = {};
    for (const sale of (result.data || []) as any[]) {
      const items = Array.isArray(sale?.sale_items) ? sale.sale_items : [];
      for (const item of items) {
        const key = String(item?.sku || '').trim();
        if (!key) continue;
        rotation[key] = (rotation[key] || 0) + (Number(item?.quantity) || 0);
      }
    }
    return res.json({ success: true, data: rotation });
  } catch (err: any) {
    return res.status(200).json({ success: true, data: {}, warnings: err?.message });
  }
});

app.get('/api/sales/last-doc-number', async (req, res: AuthenticatedResponse) => {
  const type = req.query.type as string || 'FACTURA';
  try {
    const result = await authenticatedSupabaseRestRequest(res, `sales?doc_type=eq.${type}&select=doc_number&order=created_at.desc&limit=1`);
    if (!result.error) {
      return res.json({ success: true, data: result.data && result.data.length > 0 ? result.data[0] : null });
    }
    return res.json({ success: false, error: result.error });
  } catch (err: any) {
    return res.status(200).json({ success: false, error: err?.message });
  }
});

app.get('/api/sale-items', async (req, res: AuthenticatedResponse) => {
  try {
    const saleId = typeof req.query.sale_id === 'string' ? req.query.sale_id : '';
    const filter = saleId ? `&sale_id=eq.${encodeURIComponent(saleId)}` : '';
    const result = await authenticatedSupabaseRestRequest(
      res,
      `sale_items?select=sale_id,sku,name,quantity,unit_price_usd,total_usd${filter}&limit=2000`
    );
    if (result.error) {
      return res.status(200).json({ success: false, error: result.error, data: [] });
    }
    return res.json({ success: true, data: result.data || [] });
  } catch (err: any) {
    return res.status(200).json({ success: false, error: err?.message, data: [] });
  }
});

// ---------------------------------------------------------------------------
// AGREGADO DEL REPORTE DE VENTAS: todo lo que el resumen y la emision
// necesitan en una sola peticion (nunca consultas directas desde el cliente).
// ---------------------------------------------------------------------------
app.get('/api/sales/report', async (_req, res: AuthenticatedResponse) => {
  const orgId = res.locals?.supabaseContext?.organizationId;
  const result: {
    success: boolean;
    rate: number | null;
    sales: any[];
    customers: any[];
    bankAccounts: any[];
    payments: any[];
    saleItems: any[];
    warnings: string[];
  } = {
    success: true,
    rate: null,
    sales: [],
    customers: [],
    bankAccounts: [],
    payments: [],
    saleItems: [],
    warnings: []
  };

  // Ejecutar las consultas independientes en paralelo en vez de esperarlas una tras otra.
  const [salesRes, customersRes, banksRes, paymentsRes, itemsRes] = await Promise.all([
    authenticatedSupabaseRestRequest(res, 'sales?select=*&doc_type=in.(FACTURA,NOTA)&order=created_at.desc&limit=1000')
      .catch((err: any) => ({ status: 500, data: null, error: err?.message || 'error' })),
    authenticatedSupabaseRestRequest(res, 'customers?select=id,name,doc_number,doc_type,phone&limit=2000')
      .catch((err: any) => ({ status: 500, data: null, error: err?.message || 'error' })),
    authenticatedSupabaseRestRequest(res, 'bank_accounts?select=id,bank_name,account_number&limit=2000')
      .catch((err: any) => ({ status: 500, data: null, error: err?.message || 'error' })),
    (async () => {
      let pRes = await authenticatedSupabaseRestRequest(res, 'payments?select=*&order=created_at.desc&limit=5000');
      if (pRes.error) {
        const retry = await authenticatedSupabaseRestRequest(res, 'payments?select=*&limit=5000');
        if (!retry.error) return retry;
      }
      return pRes;
    })().catch((err: any) => ({ status: 500, data: null, error: err?.message || 'error' })),
    authenticatedSupabaseRestRequest(res, 'sale_items?select=sale_id,sku,name,quantity,unit_price_usd,total_usd&limit=5000')
      .catch((err: any) => ({ status: 500, data: null, error: err?.message || 'error' }))
  ]);

  // Tasa vigente de la organización (manual del día o BCV), nunca la última
  // fila histórica de exchange_rates.
  result.rate = await getOrgCertifiedRate(orgId);

  if (salesRes.error) {
    result.warnings.push(`sales: ${salesRes.error}`);
    result.sales = localSales.load(orgId);
  } else {
    result.sales = salesRes.data || [];
  }

  result.customers = customersRes.error ? [] : (customersRes.data || []);
  if (customersRes.error) result.warnings.push(`customers: ${customersRes.error}`);

  result.bankAccounts = banksRes.error ? [] : (banksRes.data || []);
  if (banksRes.error) result.warnings.push(`bank_accounts: ${banksRes.error}`);

  // payments y sale_items no llevan organization_id: se filtran por las ventas
  // de la organización activa para no exponer filas de otros inquilinos.
  const orgSaleIds = new Set((result.sales || []).map((s: any) => s?.id).filter(Boolean));
  result.payments = paymentsRes.error
    ? []
    : (paymentsRes.data || []).filter((p: any) => orgSaleIds.has(p.sale_id));
  if (paymentsRes.error) result.warnings.push(`payments: ${paymentsRes.error}`);

  result.saleItems = itemsRes.error
    ? []
    : (itemsRes.data || []).filter((it: any) => orgSaleIds.has(it.sale_id));
  if (itemsRes.error) result.warnings.push(`sale_items: ${itemsRes.error}`);

  return res.json(result);
});

// ---------------------------------------------------------------------------
// EMISION DE VENTAS (POS): el flujo completo corre en el servidor. El navegador
// nunca consulta Supabase directamente, evitando errores de clave de API.
// ---------------------------------------------------------------------------
const isValidUuid = (val?: string | null): boolean =>
  typeof val === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val);

// ---------------------------------------------------------------------------
// COMPROBANTES DE VENTA EN PDF: se almacenan en Supabase Storage (o respaldo
// local) para enviarlos por WhatsApp con un enlace público de descarga.
// Ruta: tenants/{organización}/receipts/{venta}/recibo.pdf
// ---------------------------------------------------------------------------
const SALE_RECEIPTS_BUCKET = 'sale-receipts';
const SALE_RECEIPTS_DIR = path.resolve(DATA_DIR, 'sale-receipts');
const SALE_RECEIPT_MAX_BYTES = 5 * 1024 * 1024;

/**
 * Garantiza que el bucket de comprobantes exista y sea privado: el PDF solo se
 * entrega a través del dominio de la app, nunca con la URL de Supabase.
 */
async function ensureSaleReceiptsBucket(): Promise<void> {
  try {
    const info = await supabaseServer.storage.getBucket(SALE_RECEIPTS_BUCKET);
    if (info.error) {
      await supabaseServer.storage.createBucket(SALE_RECEIPTS_BUCKET, {
        public: false,
        fileSizeLimit: SALE_RECEIPT_MAX_BYTES,
        allowedMimeTypes: ['application/pdf']
      });
      return;
    }
    if (info.data?.public) {
      await supabaseServer.storage.updateBucket(SALE_RECEIPTS_BUCKET, {
        public: false,
        fileSizeLimit: SALE_RECEIPT_MAX_BYTES,
        allowedMimeTypes: ['application/pdf']
      });
    }
  } catch {
    // Best-effort: si falla la consulta, la subida decide si puede continuar.
  }
}

app.post('/api/sales/receipt-pdf', async (req, res: AuthenticatedResponse) => {
  try {
    const orgId = res.locals.supabaseContext?.organizationId;
    if (!orgId || !/^[a-zA-Z0-9_-]{2,64}$/.test(orgId)) {
      return res.status(401).json({ success: false, error: 'Sesión no válida. Inicia sesión de nuevo.' });
    }

    const limit = checkRateLimit(`sale-receipt-pdf:${orgId}`, 60, 60_000);
    if (!limit.allowed) {
      return res.status(429).json({
        success: false,
        error: `Demasiadas subidas de comprobantes. Espera ${limit.retryAfterSeconds} segundos.`
      });
    }

    const saleId = String(req.body?.saleId || '').trim();
    if (!isValidUuid(saleId)) {
      return res.status(400).json({ success: false, error: 'Venta inválida para almacenar el comprobante.' });
    }

    const rawBase64 = String(req.body?.dataBase64 || '').trim();
    const cleanBase64 = rawBase64.replace(/^data:application\/pdf;base64,/i, '');
    if (!cleanBase64 || !/^[A-Za-z0-9+/=\r\n]+$/.test(cleanBase64)) {
      return res.status(400).json({ success: false, error: 'Contenido de PDF inválido.' });
    }
    const buffer = Buffer.from(cleanBase64, 'base64');
    if (
      buffer.length === 0 ||
      buffer.length > SALE_RECEIPT_MAX_BYTES ||
      buffer.subarray(0, 5).toString('latin1') !== '%PDF-'
    ) {
      return res.status(400).json({
        success: false,
        error: 'El archivo no es un PDF válido o excede el tamaño máximo permitido (5 MB).'
      });
    }

    // La venta debe pertenecer a la organización de la sesión.
    const saleResult = await authenticatedSupabaseRestRequest(
      res,
      `sales?id=eq.${encodeURIComponent(saleId)}&select=id,doc_number,doc_type&limit=1`
    );
    const saleRow = !saleResult.error && Array.isArray(saleResult.data) ? saleResult.data[0] : null;
    let saleDocNumber = String(saleRow?.doc_number || '').trim();
    if (!saleRow) {
      // Respaldo local del mismo tenant (desarrollo sin Supabase).
      const localRow = localSales
        .load(orgId)
        .find((row: any) => row.id === saleId && (!row.organization_id || row.organization_id === orgId));
      if (!localRow) {
        return res.status(saleResult.error ? 502 : 404).json({
          success: false,
          error: saleResult.error
            ? 'No se pudo validar la venta en la base de datos.'
            : 'La venta no existe o no pertenece a tu organización.'
        });
      }
      saleDocNumber = String(localRow.doc_number || '').trim();
    }

    const safeDoc = String(saleDocNumber || saleId).replace(/[^\w-]+/g, '-');
    const fileName = `recibo-${safeDoc}.pdf`;
    const storagePath = `tenants/${orgId}/receipts/${saleId}/recibo.pdf`;
    const localUrl = `/api/public/sale-receipts/tenants/${encodeURIComponent(orgId)}/receipts/${encodeURIComponent(saleId)}/recibo.pdf`;

    // 1) Bucket privado de Supabase Storage: se descarga mediante el proxy de
    // la app para no exponer la dirección del proyecto Supabase.
    if (isSupabaseConfigured && SUPABASE_SERVICE_ROLE_KEY) {
      try {
        await ensureSaleReceiptsBucket();
        let uploadRes = await supabaseServer.storage
          .from(SALE_RECEIPTS_BUCKET)
          .upload(storagePath, buffer, { contentType: 'application/pdf', upsert: true });

        if (uploadRes.error && /not found|bucket/i.test(uploadRes.error.message || '')) {
          await supabaseServer.storage.createBucket(SALE_RECEIPTS_BUCKET, {
            public: false,
            fileSizeLimit: SALE_RECEIPT_MAX_BYTES,
            allowedMimeTypes: ['application/pdf']
          });
          uploadRes = await supabaseServer.storage
            .from(SALE_RECEIPTS_BUCKET)
            .upload(storagePath, buffer, { contentType: 'application/pdf', upsert: true });
        }

        if (!uploadRes.error) {
          return res.json({
            success: true,
            data: { url: localUrl, path: storagePath, fileName, storage: 'supabase' }
          });
        }
      } catch (storageErr) {
        console.warn('Aviso subiendo comprobante PDF a Supabase Storage, usando respaldo local:', storageErr);
      }
    }

    // 2) Respaldo local por tenant/venta si Storage no está disponible
    const baseDir = path.resolve(SALE_RECEIPTS_DIR);
    const targetDir = path.resolve(baseDir, 'tenants', orgId, 'receipts', saleId);
    const targetFile = path.resolve(targetDir, 'recibo.pdf');
    if (!targetDir.startsWith(baseDir + path.sep) || !targetFile.startsWith(baseDir + path.sep)) {
      return res.status(403).json({ success: false, error: 'Ruta de almacenamiento inválida.' });
    }
    fs.mkdirSync(targetDir, { recursive: true });
    fs.writeFileSync(targetFile, buffer);
    return res.json({
      success: true,
      data: { url: localUrl, path: storagePath, fileName, storage: 'local' }
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Error almacenando el comprobante en PDF.' });
  }
});

// Lectura pública del comprobante en PDF a través del dominio de la app.
// Primero busca el respaldo local y, si no existe, lo descarga el servidor
// desde el bucket privado de Supabase (nunca se redirige a la URL de Storage).
app.get('/api/public/sale-receipts/tenants/:orgId/receipts/:saleId/recibo.pdf', async (req, res) => {
  const orgId = String(req.params.orgId || '').trim();
  const saleId = String(req.params.saleId || '').trim();
  if (!/^[a-zA-Z0-9_-]{2,64}$/.test(orgId) || !isValidUuid(saleId)) {
    return res.status(400).json({ success: false, error: 'Ruta de archivo inválida.' });
  }

  const baseDir = path.resolve(SALE_RECEIPTS_DIR);
  const resolvedPath = path.resolve(baseDir, 'tenants', orgId, 'receipts', saleId, 'recibo.pdf');
  if (!resolvedPath.startsWith(baseDir + path.sep)) {
    return res.status(403).json({ success: false, error: 'Acceso denegado.' });
  }

  const sendPdf = (pdf: Buffer) => {
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline; filename="recibo.pdf"');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.send(pdf);
  };

  try {
    if (fs.existsSync(resolvedPath)) {
      return sendPdf(fs.readFileSync(resolvedPath));
    }
  } catch {
    // Si el archivo local no se puede leer, se intenta el bucket.
  }

  if (isSupabaseConfigured && SUPABASE_SERVICE_ROLE_KEY) {
    try {
      const storagePath = `tenants/${orgId}/receipts/${saleId}/recibo.pdf`;
      const { data, error } = await supabaseServer.storage
        .from(SALE_RECEIPTS_BUCKET)
        .download(storagePath);
      if (!error && data) {
        const pdfBuffer = Buffer.from(await data.arrayBuffer());
        if (pdfBuffer.length > 0) return sendPdf(pdfBuffer);
      }
    } catch (storageErr) {
      console.warn('Aviso descargando comprobante PDF desde Supabase Storage:', storageErr);
    }
  }

  return res.status(404).json({ success: false, error: 'Comprobante no encontrado.' });
});

// ---------------------------------------------------------------------------
// Unidades fraccionadas (migración 0048): gramos, mililitros, milímetros o
// unidades. Si la base todavía no tiene las columnas nuevas, el servidor sigue
// usando las columnas numéricas históricas sin romper la venta.
// ---------------------------------------------------------------------------
type MeasureType = 'UNIDAD' | 'PESO' | 'VOLUMEN' | 'LONGITUD';

const MEASURE_BASE_PER_UNIT: Record<MeasureType, number> = {
  UNIDAD: 1,
  PESO: 1000,
  VOLUMEN: 1000,
  LONGITUD: 1000
};

function measureTypeFromUnit(unit?: any): MeasureType {
  const normalized = String(unit || '').trim().toLowerCase();
  if (['kg', 'kilo', 'kilos', 'kilogramo', 'kilogramos', 'g', 'gr', 'gramo', 'gramos'].includes(normalized)) {
    return 'PESO';
  }
  if (['l', 'lt', 'litro', 'litros', 'ml', 'mililitro', 'mililitros'].includes(normalized)) {
    return 'VOLUMEN';
  }
  if (['m', 'mt', 'mts', 'metro', 'metros'].includes(normalized)) {
    return 'LONGITUD';
  }
  return 'UNIDAD';
}

function resolveMeasureType(measureType?: any, unit?: any): MeasureType {
  // La unidad manda cuando es fraccionada; evita datos viejos de la 0048.
  const fromUnit = measureTypeFromUnit(unit);
  if (fromUnit !== 'UNIDAD') return fromUnit;
  const raw = String(measureType || '').trim().toUpperCase();
  if (raw === 'PESO' || raw === 'VOLUMEN' || raw === 'LONGITUD' || raw === 'UNIDAD') {
    return raw as MeasureType;
  }
  return 'UNIDAD';
}

function basePerUnitOf(product: any): number {
  const per = Number(product?.base_per_unit);
  if (Number.isFinite(per) && per > 0) return per;
  return MEASURE_BASE_PER_UNIT[resolveMeasureType(product?.measure_type, product?.unit)];
}

/** Convierte la cantidad escrita (1,25 kg) a la unidad mínima entera (1250 g). */
function toBaseQuantity(product: any, quantity: number): number {
  const value = Number(quantity) || 0;
  return Math.max(0, Math.round(value * basePerUnitOf(product)));
}

/** Respeta la cantidad mínima que envió el POS; si no viene, la calcula. */
function resolveBaseQuantity(item: any, product: any, quantity: number): number {
  const declared = Number(item?.quantity_base);
  if (Number.isFinite(declared) && declared > 0) return Math.round(declared);
  return toBaseQuantity(product, quantity);
}

function formatBaseQuantity(value: number, type: MeasureType): string {
  const rounded = Math.round(Number(value) || 0);
  const sign = rounded < 0 ? '-' : '';
  const absolute = Math.abs(rounded);
  if (type === 'UNIDAD') {
    return `${sign}${absolute} ${absolute === 1 ? 'unidad' : 'unidades'}`;
  }
  const major = Math.floor(absolute / 1000);
  const minor = absolute % 1000;
  const majorUnit = type === 'PESO' ? 'kg' : type === 'LONGITUD' ? 'm' : 'L';
  const minorUnit = type === 'PESO' ? 'g' : type === 'LONGITUD' ? 'mm' : 'ml';
  const parts: string[] = [];
  if (major > 0) parts.push(`${major} ${majorUnit}`);
  if (minor > 0) parts.push(`${minor} ${minorUnit}`);
  return `${sign}${parts.length > 0 ? parts.join(' ') : `0 ${minorUnit}`}`;
}


// ---------------------------------------------------------------------------
// Integridad encadenada de comprobantes (migración 0042).
// El sello se calcula SOLO en el servidor: el cliente nunca decide el hash.
// ---------------------------------------------------------------------------
const SALE_INTEGRITY_FIELDS = [
  'organization_id', 'doc_type', 'doc_number', 'created_at', 'payment_type',
  'exchange_rate', 'subtotal_usd', 'discount_percent', 'discount_usd', 'tax_usd',
  'igtf_usd', 'surcharge_usd', 'total_usd', 'total_ves'
];

const SALE_INTEGRITY_SCALE: Record<string, number> = {
  exchange_rate: 4,
  subtotal_usd: 4,
  discount_percent: 3,
  discount_usd: 4,
  tax_usd: 4,
  igtf_usd: 4,
  surcharge_usd: 4,
  total_usd: 4,
  total_ves: 4
};

function saleIntegrityValue(field: string, value: any): string {
  if (field === 'created_at') {
    const date = value ? new Date(value) : null;
    return date && !Number.isNaN(date.getTime()) ? date.toISOString() : '';
  }
  const scale = SALE_INTEGRITY_SCALE[field];
  if (scale !== undefined) return (Number(value) || 0).toFixed(scale);
  return value == null ? '' : String(value);
}

function computeSaleIntegrityHash(row: Record<string, any>, previousHash: string | null): string {
  const payload = SALE_INTEGRITY_FIELDS
    .map(field => `${field}=${saleIntegrityValue(field, row[field])}`)
    .join('|');
  return crypto
    .createHash('sha256')
    .update(`${payload}|previous_hash=${previousHash || 'GENESIS'}`, 'utf8')
    .digest('hex');
}

async function getSaleChainHead(
  res: AuthenticatedResponse,
  organizationId: string
): Promise<{ ok: boolean; seq: number; hash: string | null; error?: string }> {
  const result = await authenticatedSupabaseRestRequest(
    res,
    `sales?select=hash_seq,integrity_hash&organization_id=eq.${encodeURIComponent(organizationId)}&integrity_hash=not.is.null&order=hash_seq.desc&limit=1`
  );
  if (result.error) return { ok: false, seq: 0, hash: null, error: result.error };
  const row = Array.isArray(result.data) ? result.data[0] : null;
  return { ok: true, seq: Number(row?.hash_seq) || 0, hash: row?.integrity_hash || null };
}

/**
 * Siguiente número de control fiscal de factura: "00-0000000".
 * Se calcula sobre el máximo ya guardado de la organización; la restricción
 * única (organization_id, control_number) cubre emisiones simultáneas y el
 * flujo de venta reintenta pidiendo el siguiente.
 */
async function getNextSaleControlNumber(
  res: AuthenticatedResponse,
  organizationId: string
): Promise<{ ok: boolean; value: string | null; error?: string }> {
  const result = await authenticatedSupabaseRestRequest(
    res,
    `sales?select=control_number&organization_id=eq.${encodeURIComponent(organizationId)}&control_number=not.is.null&order=control_number.desc&limit=1`
  );
  if (result.error) return { ok: false, value: null, error: result.error };
  const row = Array.isArray(result.data) ? result.data[0] : null;
  const match = String(row?.control_number || '').match(/^(\d{2})-(\d{7})$/);
  const last = match ? parseInt(match[2], 10) : 0;
  return { ok: true, value: `00-${String(last + 1).padStart(7, '0')}` };
}

/**
 * Siguiente correlativo de 8 dígitos para un tipo de documento (FACTURA o
 * NOTA). Toma el máximo numérico ya guardado en la organización; los
 * documentos históricos con formatos viejos (FACT-2026-…, etc.) se ignoran.
 */
async function getNextSalesDocNumber(
  res: AuthenticatedResponse,
  organizationId: string,
  docType: 'FACTURA' | 'NOTA'
): Promise<{ ok: boolean; value: string | null; error?: string }> {
  const result = await authenticatedSupabaseRestRequest(
    res,
    `sales?select=doc_number,created_at&organization_id=eq.${encodeURIComponent(organizationId)}&doc_type=eq.${docType}&order=created_at.desc`
  );
  if (result.error) return { ok: false, value: null, error: result.error };
  let max = 0;
  for (const row of Array.isArray(result.data) ? result.data : []) {
    const match = String(row?.doc_number || '').match(/^(\d{1,8})$/);
    if (match) max = Math.max(max, parseInt(match[1], 10));
  }
  return { ok: true, value: String(max + 1).padStart(8, '0') };
}

app.post('/api/sales', async (req, res: AuthenticatedResponse) => {
  try {
    if (!res.locals?.supabaseContext) {
      return res.status(401).json({ success: false, error: 'Sesión requerida para emitir ventas.' });
    }

    const body = req.body || {};
    const saleInput = body.sale || {};
    const itemInputs: any[] = Array.isArray(body.items) ? body.items : [];
    const paymentInputs: any[] = Array.isArray(body.payments) ? body.payments : [];

    if (!saleInput.doc_number) {
      return res.status(400).json({ success: false, error: 'El número de documento es obligatorio.' });
    }

    const warnings: string[] = [];

    // 1. Validación de stock disponible (no se permiten ventas en negativo)
    const skus = Array.from(new Set(itemInputs.map((it: any) => it.sku).filter(Boolean))) as string[];
    const productRows: any[] = [];
    const productBySku = new Map<string, any>();
    if (skus.length > 0) {
      const skuFilter = skus.map(s => `"${String(s).replace(/"/g, '')}"`).join(',');
      // Se piden las columnas nuevas de la migración 0048; si aún no está
      // aplicada, se reintenta con el esquema histórico.
      const stockColumns = 'id,sku,name,stock,stock_base,measure_type,base_per_unit,unit,branch_id,cost_usd,price_usd';
      let stockRes = await authenticatedSupabaseRestRequest(res, `products?select=${stockColumns}&sku=in.(${skuFilter})`);
      if (
        stockRes.error &&
        /column|stock_base|measure_type|base_per_unit|does not exist|schema cache/i.test(String(stockRes.error))
      ) {
        stockRes = await authenticatedSupabaseRestRequest(
          res,
          `products?select=id,sku,name,stock,unit,branch_id,cost_usd,price_usd&sku=in.(${skuFilter})`
        );
      }
      if (stockRes.error) {
        warnings.push(`stock: no se pudo validar existencia (${stockRes.error})`);
      } else if (Array.isArray(stockRes.data)) {
        productRows.push(...stockRes.data);
        for (const row of stockRes.data) {
          if (row?.sku) productBySku.set(String(row.sku), row);
        }
      }

      for (const it of itemInputs) {
        const sku = it.sku;
        if (!sku) continue;
        const qty = Number(it.quantity) || 0;
        const product =
          productBySku.get(String(sku)) || productRows.find((p: any) => p.sku === sku);
        if (!product) continue;

        const measureType = resolveMeasureType(product.measure_type, product.unit);
        const hasBaseStock = product.stock_base !== undefined && product.stock_base !== null;
        const availableBase = hasBaseStock
          ? Math.max(0, Math.round(Number(product.stock_base) || 0))
          : toBaseQuantity(product, Number(product.stock) || 0);
        const requiredBase = resolveBaseQuantity(it, product, qty);

        if (availableBase < requiredBase) {
          return res.status(400).json({
            success: false,
            error: `Stock insuficiente para "${product.name}" (SKU: ${sku}). Disponible: ${formatBaseQuantity(availableBase, measureType)}, solicitado: ${formatBaseQuantity(requiredBase, measureType)}. El sistema no permite ventas sin stock o en negativo.`
          });
        }
      }
    }

    // 2. Insertar la venta (organization_id es inyectado por el servidor)
    // La tasa se resuelve en el servidor: nunca se guarda 1 ni una tasa vieja
    // ni se acepta la tasa que envíe el navegador.
    const saleOrgId = res.locals?.supabaseContext?.organizationId || '';
    const saleRateInfo = resolveTransactionRate(saleInput.exchange_rate, saleOrgId);
    const saleTotalUsd = roundMoney(saleInput.total_usd);
    // Descuento y cargos adicionales tal como se escribieron en caja; quedan
    // guardados en la factura para auditoría y para los reportes.
    const discountPercentValue = Math.min(100, Math.max(0, Number(saleInput.discount_percent) || 0));
    const surchargeUsdValue = Math.max(0, roundMoney(saleInput.surcharge_usd));
    const surchargeReasonValue = typeof saleInput.surcharge_reason === 'string'
      ? saleInput.surcharge_reason.trim().slice(0, 300)
      : '';

    // 1.1 Consistencia de importes: el total debe salir de las líneas y de los
    // descuentos/impuestos declarados, no de un número libre del navegador.
    let computedSubtotal = 0;
    for (const it of itemInputs) {
      const qty = Number(it.quantity) || 0;
      const unit = Number(it.unit_price_usd) || 0;
      if (!(qty > 0) || !Number.isFinite(unit) || unit < 0) {
        return res.status(400).json({ success: false, error: 'Hay una línea de venta con cantidad o precio inválido.' });
      }
      const lineTotal = roundMoney(qty * unit);
      // El total de la línea se recalcula en el servidor (nunca se confía en él).
      it.total_usd = lineTotal;
      it.total_ves = roundMoney(lineTotal * saleRateInfo.rate);
      // Se acumula sin redondear, como lo hace caja, y se redondea al final.
      computedSubtotal += qty * unit;
    }
    computedSubtotal = roundMoney(computedSubtotal);

    const declaredSubtotal = roundMoney(saleInput.subtotal_usd);
    if (Math.abs(computedSubtotal - declaredSubtotal) > 0.01) {
      return res.status(400).json({ success: false, error: 'El subtotal de la venta no coincide con la suma de sus líneas.' });
    }
    const declaredDiscount = roundMoney(saleInput.discount_usd);
    if (Math.abs(roundMoney(declaredSubtotal * (discountPercentValue / 100)) - declaredDiscount) > 0.01) {
      return res.status(400).json({ success: false, error: 'El descuento de la venta no coincide con el porcentaje aplicado.' });
    }
    const taxableBase = Math.max(0, roundMoney(declaredSubtotal - declaredDiscount));
    const declaredTax = roundMoney(saleInput.tax_usd);
    const declaredIgtf = roundMoney(saleInput.igtf_usd);
    if (
      declaredTax < -0.01 ||
      declaredIgtf < -0.01 ||
      declaredTax > roundMoney(taxableBase * 0.16) + 0.01 ||
      declaredIgtf > roundMoney(taxableBase * 0.03) + 0.01
    ) {
      return res.status(400).json({ success: false, error: 'Los impuestos de la venta no corresponden a la base imponible.' });
    }
    const expectedTotal = roundMoney(taxableBase + declaredTax + declaredIgtf + surchargeUsdValue);
    if (Math.abs(expectedTotal - roundMoney(saleInput.total_usd)) > 0.01) {
      return res.status(400).json({
        success: false,
        error: 'El total de la venta no coincide con subtotal − descuento + impuestos + recargo.'
      });
    }

    const cleanSale: Record<string, any> = {
      branch_id: saleInput.branch_id && isValidUuid(saleInput.branch_id) ? saleInput.branch_id : null,
      customer_id: saleInput.customer_id && isValidUuid(saleInput.customer_id) ? saleInput.customer_id : null,
      user_id: saleInput.user_id && isValidUuid(saleInput.user_id) ? saleInput.user_id : null,
      doc_type: saleInput.doc_type || 'FACTURA',
      doc_number: saleInput.doc_number,
      status: saleInput.status || 'COMPLETADA',
      payment_type: saleInput.payment_type || 'CONTADO',
      exchange_rate: saleRateInfo.rate,
      subtotal_usd: roundMoney(saleInput.subtotal_usd),
      discount_usd: roundMoney(saleInput.discount_usd),
      discount_percent: Math.round(discountPercentValue * 1000) / 1000,
      surcharge_usd: surchargeUsdValue,
      surcharge_reason: surchargeReasonValue || null,
      tax_usd: roundMoney(saleInput.tax_usd),
      igtf_usd: roundMoney(saleInput.igtf_usd),
      total_usd: saleTotalUsd,
      // El total en Bs siempre se calcula con la tasa vigente del servidor.
      total_ves: roundMoney(saleTotalUsd * saleRateInfo.rate),
      notes: saleInput.notes || null,
      created_at: saleInput.created_at || new Date().toISOString()
    };

    // Sello de integridad encadenado (0042). Si la base aún no tiene las
    // columnas, la venta se registra igual y queda sin sello.
    // Guardia anti-duplicado: evita reintentos/doble click con mismo documento en la organización.
    if (saleOrgId && cleanSale.doc_number) {
      const dup = await authenticatedSupabaseRestRequest(res, `sales?select=id,doc_number&organization_id=eq.${encodeURIComponent(saleOrgId)}&doc_type=eq.${encodeURIComponent(String(cleanSale.doc_type || 'FACTURA'))}&doc_number=eq.${encodeURIComponent(String(cleanSale.doc_number))}&limit=1`);
      if (!dup.error && Array.isArray(dup.data) && dup.data.length > 0) {
        return res.status(409).json({ success: false, error: `Ya existe una venta con el número ${cleanSale.doc_number}. Actualiza la página e intenta de nuevo.`, code: 'DUPLICATE_SALE_DOC' });
      }
    }

    const insertSaleRow = (payload: Record<string, any>) =>
      authenticatedSupabaseRestRequest(res, 'sales', {
        method: 'POST',
        headers: { 'Prefer': 'return=representation' },
        body: [payload]
      });

    let saleIns: { status: number; data: any; error?: string } | null = null;
    let saleIntegrityHash: string | null = null;
    let salePreviousHash: string | null = null;
    let saleChainSeq: number | null = null;
    let saleControlNumber: string | null = null;

    // Número de control fiscal "00-0000000" (solo facturas). Sin la migración
    // 0047 la venta se registra igual, sin control.
    if ((cleanSale.doc_type || 'FACTURA') === 'FACTURA' && saleOrgId) {
      const controlHead = await getNextSaleControlNumber(res, saleOrgId);
      if (controlHead.ok) {
        saleControlNumber = controlHead.value;
      } else if (/column|does not exist|schema cache/i.test(String(controlHead.error))) {
        warnings.push('Migración 0047 pendiente: la factura se registró sin número de control.');
      }
    }

    const chainHead = saleOrgId
      ? await getSaleChainHead(res, saleOrgId)
      : { ok: false, seq: 0, hash: null as string | null, error: 'Sin organización activa' };

    if (chainHead.ok) {
      let head = chainHead;
      for (let attempt = 0; attempt < 5; attempt++) {
        const seq = (Number(head.seq) || 0) + 1;
        const previousHash = head.hash || null;
        const integrityHash = computeSaleIntegrityHash(
          { ...cleanSale, organization_id: saleOrgId },
          previousHash
        );
        saleIns = await insertSaleRow({
          ...cleanSale,
          ...(saleControlNumber ? { control_number: saleControlNumber } : {}),
          hash_seq: seq,
          previous_hash: previousHash,
          integrity_hash: integrityHash
        });
        if (!saleIns.error) {
          saleIntegrityHash = integrityHash;
          salePreviousHash = previousHash;
          saleChainSeq = seq;
          break;
        }
        // Emisión simultánea: la secuencia quedó tomada. Se reintenta con la
        // cabecera de cadena más reciente.
        if (!/duplicate|unique|23505/i.test(String(saleIns.error))) break;
        // Si chocó el número de control, se pide el siguiente.
        if (/control_number/i.test(String(saleIns.error)) && saleOrgId) {
          const nextControl = await getNextSaleControlNumber(res, saleOrgId);
          if (nextControl.ok) saleControlNumber = nextControl.value;
        }
        head = await getSaleChainHead(res, saleOrgId);
        if (!head.ok) break;
      }
    } else {
      if (/column|does not exist|schema cache/i.test(String(chainHead.error))) {
        warnings.push('Migración 0042 pendiente: la venta se registró sin sello de integridad ni QR verificable.');
      }
      saleIns = await insertSaleRow({
        ...cleanSale,
        ...(saleControlNumber ? { control_number: saleControlNumber } : {})
      });
    }

    // Compatibilidad mientras no se apliquen las migraciones 0041/0042: si la
    // base no tiene las columnas nuevas, la venta se registra sin ese detalle.
    if (saleIns?.error && /column|does not exist|schema cache/i.test(String(saleIns.error))) {
      const legacySale = { ...cleanSale };
      delete legacySale.discount_percent;
      delete legacySale.surcharge_usd;
      delete legacySale.surcharge_reason;
      delete legacySale.hash_seq;
      delete legacySale.previous_hash;
      delete legacySale.integrity_hash;
      delete legacySale.control_number;
      warnings.push('La base de datos no tiene las columnas de descuento/cargo o de sello de integridad (migraciones 0041/0042 pendientes). La venta se registró sin ese detalle.');
      saleIns = await insertSaleRow(legacySale);
      saleIntegrityHash = null;
      salePreviousHash = null;
      saleChainSeq = null;
      saleControlNumber = null;
    }
    if (!saleIns || saleIns.error || !saleIns.data) {
      return res.status(200).json({ success: false, error: saleIns?.error || 'Supabase no devolvió la venta registrada.' });
    }
    const saleRow = Array.isArray(saleIns.data) ? saleIns.data[0] : saleIns.data;
    const saleId = saleRow?.id;

    // 3. Ítems vendidos
    if (itemInputs.length > 0) {
      const itemsPayload = itemInputs.map((it: any) => {
        const product = productBySku.get(String(it.sku)) || null;
        const qty = Number(it.quantity) || 0;
        const declaredBase = Number(it.quantity_base);
        const quantityBase = product
          ? resolveBaseQuantity(it, product, qty)
          : Number.isFinite(declaredBase) && declaredBase > 0
            ? Math.round(declaredBase)
            : null;
        return {
          sale_id: saleId,
          product_id: it.product_id && isValidUuid(it.product_id) ? it.product_id : null,
          sku: it.sku,
          name: it.name,
          quantity: qty,
          quantity_base: quantityBase,
          unit_price_usd: roundMoney(it.unit_price_usd),
          total_usd: roundMoney(it.total_usd),
          total_ves: roundMoney(it.total_ves)
        };
      });
      let itemsIns = await authenticatedSupabaseRestRequest(res, 'sale_items', { method: 'POST', body: itemsPayload });
      if (itemsIns.error && /column|quantity_base|does not exist|schema cache/i.test(String(itemsIns.error))) {
        // La migración 0048 aún no está aplicada: se guarda sin cantidad base.
        const legacyItems = itemsPayload.map((row) => {
          const copy: Record<string, any> = { ...row };
          delete copy.quantity_base;
          return copy;
        });
        itemsIns = await authenticatedSupabaseRestRequest(res, 'sale_items', { method: 'POST', body: legacyItems });
      }
      if (itemsIns.error) {
        warnings.push(`La venta se creó, pero no se guardaron sus productos: ${itemsIns.error}`);
      }
    }

    // 4. Pagos canónicos: el monto en Bs siempre se calcula con la tasa
    // resuelta por el servidor y se devuelve en el mismo orden recibido para
    // que caja y Móvil 2 registren el banco con estos importes exactos.
    const canonicalPayments = paymentInputs.map((p: any) => {
      const amounts = computePaymentAmounts(p.amount_usd, saleRateInfo.rate);
      return {
        method: p.method || 'Efectivo',
        amount_usd: amounts.amountUsd,
        amount_ves: amounts.amountVes,
        exchange_rate: amounts.rate,
        bank_account_id: isValidUuid(p.bank_account_id) ? p.bank_account_id : null,
        reference: p.reference ? String(p.reference).trim() : null
      };
    });
    if (canonicalPayments.length > 0) {
      const paymentsPayload = canonicalPayments.map((p) => ({
        sale_id: saleId,
        method: p.method,
        amount_usd: p.amount_usd,
        amount_ves: p.amount_ves,
        exchange_rate: p.exchange_rate,
        bank_account_id: p.bank_account_id
      }));
      const payIns = await authenticatedSupabaseRestRequest(res, 'payments', { method: 'POST', body: paymentsPayload });
      if (payIns.error) {
        warnings.push(`Los pagos no fueron registrados en tesorería: ${payIns.error}`);
      }
      // El abono a la cuenta bancaria y el movimiento bancario se realizan desde el cliente
      // vía /api/bank-movements con los importes canónicos devueltos aquí.
    }

    // 6. Descuento de inventario y kárdex de movimientos
    for (const item of itemInputs) {
      const sku = item.sku;
      if (!sku) continue;
      const qtySold = Number(item.quantity) || 0;

      let currentProd =
        productBySku.get(String(sku)) || productRows.find((p: any) => p.sku === sku) || null;
      if (!currentProd) {
        const single = await authenticatedSupabaseRestRequest(res, `products?select=*&sku=eq.${encodeURIComponent(sku)}&limit=1`);
        currentProd = single.error || !Array.isArray(single.data) ? null : single.data[0];
      }
      if (!currentProd) continue;

      const hasBaseStock = currentProd.stock_base !== undefined && currentProd.stock_base !== null;
      const prevStock = Number(currentProd.stock) || 0;
      const prevStockBase = hasBaseStock
        ? Math.max(0, Math.round(Number(currentProd.stock_base) || 0))
        : toBaseQuantity(currentProd, prevStock);
      const qtyBaseSold = resolveBaseQuantity(item, currentProd, qtySold);
      const nextStock = Math.max(0, Math.round((prevStock - qtySold) * 10000) / 10000);
      const nextStockBase = Math.max(0, prevStockBase - qtyBaseSold);

      const stockUpd = await authenticatedSupabaseRestRequest(res, `products?sku=eq.${encodeURIComponent(sku)}`, {
        method: 'PATCH',
        body: hasBaseStock ? { stock: nextStock, stock_base: nextStockBase } : { stock: nextStock }
      });
      if (stockUpd.error) {
        warnings.push(`No se descontó el stock de ${sku}: ${stockUpd.error}`);
      }

      try {
        const itemTotalUsd = roundMoney(item.total_usd) || roundMoney(qtySold * (Number(item.unit_price_usd) || 0));
        const itemTotalVes = roundMoney(item.total_ves) || roundMoney(itemTotalUsd * cleanSale.exchange_rate);

        const movementBody: Record<string, any> = {
          branch_id: currentProd.branch_id && isValidUuid(currentProd.branch_id) ? currentProd.branch_id : cleanSale.branch_id,
          product_id: currentProd.id || (item.product_id && isValidUuid(item.product_id) ? item.product_id : null),
          sku: item.sku,
          product_name: item.name || currentProd.name,
          movement_type: 'VENTA',
          doc_type: cleanSale.doc_type,
          doc_number: cleanSale.doc_number,
          entity_type: 'CLIENTE',
          entity_name: cleanSale.customer_id ? 'Cliente' : 'Cliente Mostrador',
          quantity: -Math.abs(qtySold),
          unit_cost_usd: roundMoney(currentProd.cost_usd),
          unit_price_usd: roundMoney(item.unit_price_usd) || roundMoney(currentProd.price_usd),
          exchange_rate: cleanSale.exchange_rate,
          total_usd: itemTotalUsd,
          total_ves: itemTotalVes,
          previous_stock: prevStock,
          new_stock: nextStock,
          reason: `Venta POS (${cleanSale.doc_type})`,
          notes: cleanSale.notes,
          created_at: cleanSale.created_at
        };
        if (hasBaseStock) {
          movementBody.quantity_base = -Math.abs(qtyBaseSold);
          movementBody.previous_stock_base = prevStockBase;
          movementBody.new_stock_base = nextStockBase;
        }

        let movementRes = await authenticatedSupabaseRestRequest(res, 'inventory_movements', {
          method: 'POST',
          body: [movementBody]
        });
        if (
          movementRes.error &&
          /column|quantity_base|stock_base|does not exist|schema cache/i.test(String(movementRes.error))
        ) {
          // Compatibilidad si la migración 0048 aún no está aplicada.
          const legacyBody = { ...movementBody };
          delete legacyBody.quantity_base;
          delete legacyBody.previous_stock_base;
          delete legacyBody.new_stock_base;
          movementRes = await authenticatedSupabaseRestRequest(res, 'inventory_movements', {
            method: 'POST',
            body: [legacyBody]
          });
        }
        if (movementRes.error) {
          warnings.push(`Aviso registrando el movimiento de inventario para ${sku}: ${movementRes.error}`);
        }
      } catch (err: any) {
        warnings.push(`Aviso registrando el movimiento de inventario para ${sku}: ${err?.message || 'error'}`);
      }
    }

    // 7. Crédito: registro en cuentas por cobrar + abono inicial
    if (cleanSale.payment_type === 'CREDITO' && cleanSale.customer_id) {
      const totalPaidUsd = canonicalPayments.reduce((sum, p) => sum + p.amount_usd, 0);
      const balanceUsd = Math.max(0, roundMoney(cleanSale.total_usd - totalPaidUsd));
      const receivableStatus = balanceUsd <= 0.01 ? 'PAGADA' : (totalPaidUsd > 0.01 ? 'PARCIAL' : 'PENDIENTE');

      const recIns = await authenticatedSupabaseRestRequest(res, 'accounts_receivable', {
        method: 'POST',
        headers: { 'Prefer': 'return=representation' },
        body: [{
          customer_id: cleanSale.customer_id,
          sale_id: saleId,
          doc_number: cleanSale.doc_number,
          total_usd: cleanSale.total_usd,
          balance_usd: balanceUsd,
          status: receivableStatus
        }]
      });
      if (recIns.error) {
        warnings.push(`La cuenta por cobrar no fue registrada: ${recIns.error}`);
      } else {
        const recRow = Array.isArray(recIns.data) ? recIns.data[0] : recIns.data;
        if (recRow?.id && totalPaidUsd > 0.01) {
          for (const p of canonicalPayments) {
            if (!(p.amount_usd > 0)) continue;
            try {
              const paymentRow = {
                receivable_id: recRow.id,
                bank_account_id: p.bank_account_id,
                amount_usd: p.amount_usd,
                amount_ves: p.amount_ves,
                exchange_rate: p.exchange_rate,
                payment_method: p.method,
                reference: p.reference || cleanSale.doc_number,
                payment_date: new Date().toISOString()
              };
              // 1. Intento autenticado (respetando RLS del inquilino)
              let payRes = await authenticatedSupabaseRestRequest(res, 'receivable_payments', {
                method: 'POST',
                headers: { Prefer: 'return=representation' },
                body: paymentRow
              });
              // 2. Respaldo con service role si RLS/membresía bloquea la fila
              //    (p.ej. receivable_payments sigue con RLS activo y la tabla
              //    organization_members vacía hasta aplicar la 0027).
              if (payRes.error) {
                // Respaldo con la clave de servicio (el anon no basta porque
                // receivable_payments conserva RLS mientras organization_members
                // este vacia; la 0027 lo resolvera en la base).
                payRes = await supabaseServiceRestRequest('receivable_payments', {
                  method: 'POST',
                  headers: { Prefer: 'return=representation' },
                  body: paymentRow
                });
              }
              if (payRes.error) {
                warnings.push(`Aviso registrando el abono inicial: ${payRes.error}`);
              }
            } catch (err: any) {
              warnings.push(`Aviso registrando el abono inicial: ${err?.message || 'error'}`);
            }
          }
        }
      }
    } else if (cleanSale.payment_type === 'CREDITO' && !cleanSale.customer_id) {
      // Venta a crédito SIN cliente registrado: la tabla real exige customer_id,
      // por lo que no puede insertarse en Supabase. Se persiste en el respaldo
      // local para que aparezca en el resumen de CxC (hasta registrar al cliente;
      // la migración 0025 permitirá esto en Supabase).
      const localPaidUsd = canonicalPayments.reduce((sum, p) => sum + p.amount_usd, 0);
      const localBalance = Math.max(0, roundMoney(cleanSale.total_usd - localPaidUsd));
      const localStatus = localBalance <= 0.01 ? 'PAGADA' : (localPaidUsd > 0.01 ? 'PARCIAL' : 'PENDIENTE');
      try {
        savePersistedReceivable({
          id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'rec-' + Date.now(),
          organization_id: res.locals.supabaseContext!.organizationId,
          customer_id: null,
          customer_name: 'Cliente sin registrar',
          sale_id: saleId,
          doc_number: cleanSale.doc_number,
          total_usd: roundMoney(cleanSale.total_usd),
          balance_usd: localBalance,
          status: localStatus,
          due_date: null,
          concept: 'Venta a crédito (cliente sin registrar)',
          created_at: cleanSale.created_at
        });
        warnings.push('Venta a crédito con cliente sin registrar: la cuenta por cobrar se guardó localmente para el resumen de CxC. Registra al cliente y aplica la 0025 para persistirla en Supabase.');
      } catch (err: any) {
        warnings.push(`La cuenta por cobrar no pudo guardarse: ${err?.message || 'error'}`);
      }
    }

    return res.json({
      success: true,
      saleId,
      controlNumber: saleControlNumber,
      integrityHash: saleIntegrityHash,
      previousHash: salePreviousHash,
      chainSeq: saleChainSeq,
      exchange_rate: saleRateInfo.rate,
      rate: saleRateInfo.rate,
      rate_source: saleRateInfo.source,
      total_usd: saleTotalUsd,
      total_ves: cleanSale.total_ves,
      payments: canonicalPayments,
      warnings
    });
  } catch (err: any) {
    if (sendRateUnavailable(res, err)) return;
    return res.status(200).json({ success: false, error: err?.message || 'Error del servidor al emitir la venta.' });
  }
});

// ---------------------------------------------------------------------------
// VERIFICACIÓN PÚBLICA DE COMPROBANTES (sin sesión).
// Recalcula el sello digital y comprueba el eslabón con la venta anterior.
// La respuesta incluye el detalle completo (cliente, productos, impuestos y
// descuentos) para que el comprobante se vea igual que al emitirse, pero
// omite el eslabón anterior: no se publica la cadena interna.
// ---------------------------------------------------------------------------
const VERIFY_SALE_FIELDS =
  'id,doc_type,doc_number,created_at,status,exchange_rate,subtotal_usd,discount_percent,discount_usd,tax_usd,igtf_usd,surcharge_usd,surcharge_reason,total_usd,total_ves,customers(name,doc_type,doc_number),sale_items(name,sku,quantity,unit_price_usd,total_usd,total_ves)';

function buildVerifiedSaleDocument(row: Record<string, any>) {
  const items = Array.isArray(row?.sale_items) ? row.sale_items : [];
  const customer = Array.isArray(row?.customers) ? row.customers[0] : row?.customers;
  return {
    id: row.id,
    docType: row.doc_type,
    docNumber: row.doc_number,
    date: row.created_at,
    status: row.status,
    clientName: customer?.name || '',
    clientDoc: customer?.doc_number || '',
    items: items.map((item: any) => ({
      sku: item.sku || '',
      name: item.name || '',
      quantity: Number(item.quantity) || 0,
      unitPriceUsd: Number(item.unit_price_usd) || 0,
      totalUsd: Number(item.total_usd) || 0,
      totalVes: Number(item.total_ves) || 0
    })),
    subtotalUsd: Number(row.subtotal_usd) || 0,
    discountPercent: Number(row.discount_percent) || 0,
    discountUsd: Number(row.discount_usd) || 0,
    taxUsd: Number(row.tax_usd) || 0,
    igtfUsd: Number(row.igtf_usd) || 0,
    surchargeUsd: Number(row.surcharge_usd) || 0,
    surchargeReason: row.surcharge_reason || '',
    totalUsd: Number(row.total_usd) || 0,
    totalVes: Number(row.total_ves) || 0,
    rate: Number(row.exchange_rate) || 0,
    hash: row.integrity_hash || '',
    seq: row.hash_seq == null ? null : Number(row.hash_seq)
  };
}

app.get('/api/verify/sale/:id', async (req, res) => {
  try {
    const saleId = String(req.params?.id || '');
    if (!isValidUuid(saleId)) {
      return res.status(400).json({ valid: false, reason: 'ID_INVALIDO' });
    }

    const result = await supabaseServiceRestRequest(
      `sales?select=${VERIFY_SALE_FIELDS},organization_id,payment_type,hash_seq,previous_hash,integrity_hash&id=eq.${encodeURIComponent(saleId)}&limit=1`
    );
    const sale = Array.isArray(result.data) ? result.data[0] : null;

    if (result.error) {
      // Migración 0042 aún no aplicada: el sello no existe, pero el
      // comprobante sí se puede consultar.
      if (/column|does not exist|schema cache/i.test(String(result.error))) {
        const basic = await supabaseServiceRestRequest(
          `sales?select=${VERIFY_SALE_FIELDS}&id=eq.${encodeURIComponent(saleId)}&limit=1`
        );
        const row = !basic.error && Array.isArray(basic.data) ? basic.data[0] : null;
        if (!row) {
          return res.status(basic.error ? 503 : 404).json({ valid: false, reason: basic.error ? 'BASE_NO_DISPONIBLE' : 'NO_ENCONTRADO' });
        }
        return res.json({ valid: false, reason: 'SIN_SELLO', document: buildVerifiedSaleDocument(row) });
      }
      return res.status(503).json({ valid: false, reason: 'BASE_NO_DISPONIBLE' });
    }
    if (!sale) {
      return res.status(404).json({ valid: false, reason: 'NO_ENCONTRADO' });
    }

    const document = buildVerifiedSaleDocument(sale);

    if (!sale.integrity_hash) {
      return res.json({ valid: false, reason: 'SIN_SELLO', document });
    }

    const recomputed = computeSaleIntegrityHash(sale, sale.previous_hash || null);
    const selfValid = recomputed === sale.integrity_hash;

    let chainValid = true;
    if (Number(sale.hash_seq) > 1) {
      const prevRes = await supabaseServiceRestRequest(
        `sales?select=integrity_hash,hash_seq&organization_id=eq.${encodeURIComponent(sale.organization_id)}&hash_seq=eq.${Number(sale.hash_seq) - 1}&limit=1`
      );
      const prev = !prevRes.error && Array.isArray(prevRes.data) ? prevRes.data[0] : null;
      chainValid = !!prev && prev.integrity_hash === sale.previous_hash;
    }

    return res.json({
      valid: selfValid && chainValid,
      selfValid,
      chainValid,
      reason: selfValid ? (chainValid ? 'OK' : 'CADENA_ROTA') : 'SELLO_NO_COINCIDE',
      document
    });
  } catch (err: any) {
    return res.status(500).json({ valid: false, reason: 'ERROR_INTERNO' });
  }
});

const ACCOUNTS_RECEIVABLE_FILE = path.resolve(DATA_DIR, 'accounts_receivable.json');
const ACCOUNTS_PAYABLE_FILE = path.resolve(DATA_DIR, 'accounts_payable.json');
const PURCHASES_FILE = path.resolve(DATA_DIR, 'purchases.json');

function loadPersistedReceivables(orgId?: string): any[] {
  try {
    if (fs.existsSync(ACCOUNTS_RECEIVABLE_FILE)) {
      const content = fs.readFileSync(ACCOUNTS_RECEIVABLE_FILE, 'utf-8');
      const list = JSON.parse(content);
      if (Array.isArray(list)) {
        if (orgId) return list.filter((r: any) => !r.organization_id || r.organization_id === orgId);
        return list;
      }
    }
  } catch (err) {
    console.warn('Aviso cargando cuentas por cobrar locales:', err);
  }
  return [];
}

function savePersistedReceivable(receivable: any) {
  try {
    const dir = path.dirname(ACCOUNTS_RECEIVABLE_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const current = loadPersistedReceivables();
    const idx = current.findIndex((r: any) => r.id === receivable.id || (r.doc_number && r.doc_number === receivable.doc_number));
    if (idx >= 0) {
      current[idx] = { ...current[idx], ...receivable };
    } else {
      current.unshift(receivable);
    }
    fs.writeFileSync(ACCOUNTS_RECEIVABLE_FILE, JSON.stringify(current, null, 2), 'utf-8');
  } catch (err) {
    console.warn('Aviso guardando cuenta por cobrar local:', err);
  }
}

function loadPersistedPayables(orgId?: string): any[] {
  try {
    if (fs.existsSync(ACCOUNTS_PAYABLE_FILE)) {
      const content = fs.readFileSync(ACCOUNTS_PAYABLE_FILE, 'utf-8');
      const list = JSON.parse(content);
      if (Array.isArray(list)) {
        if (orgId) return list.filter((p: any) => !p.organization_id || p.organization_id === orgId);
        return list;
      }
    }
  } catch (err) {
    console.warn('Aviso cargando cuentas por pagar locales:', err);
  }
  return [];
}

function savePersistedPayable(payable: any) {
  try {
    const dir = path.dirname(ACCOUNTS_PAYABLE_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const current = loadPersistedPayables();
    const idx = current.findIndex((p: any) => p.id === payable.id || (p.doc_number && p.doc_number === payable.doc_number && p.supplier_name === payable.supplier_name));
    if (idx >= 0) {
      current[idx] = { ...current[idx], ...payable };
    } else {
      current.unshift(payable);
    }
    fs.writeFileSync(ACCOUNTS_PAYABLE_FILE, JSON.stringify(current, null, 2), 'utf-8');
  } catch (err) {
    console.warn('Aviso guardando cuenta por pagar local:', err);
  }
}

function loadPersistedPurchases(orgId?: string): any[] {
  try {
    if (fs.existsSync(PURCHASES_FILE)) {
      const content = fs.readFileSync(PURCHASES_FILE, 'utf-8');
      const list = JSON.parse(content);
      if (Array.isArray(list)) {
        if (orgId) return list.filter((p: any) => !p.organization_id || p.organization_id === orgId);
        return list;
      }
    }
  } catch (err) {
    console.warn('Aviso cargando compras locales:', err);
  }
  return [];
}

function savePersistedPurchase(purchase: any) {
  try {
    const dir = path.dirname(PURCHASES_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const current = loadPersistedPurchases();
    const idx = current.findIndex((p: any) => p.id === purchase.id || (p.doc_number && p.doc_number === purchase.doc_number));
    if (idx >= 0) {
      current[idx] = { ...current[idx], ...purchase };
    } else {
      current.unshift(purchase);
    }
    fs.writeFileSync(PURCHASES_FILE, JSON.stringify(current, null, 2), 'utf-8');
  } catch (err) {
    console.warn('Aviso guardando compra local:', err);
  }
}

async function fetchReconciledAccountsReceivable(orgId: string): Promise<any[]> {
  let dbItems: any[] = [];
  try {
    const primaryRes = await supabaseRestRequest(
      `accounts_receivable?select=*,customers(*),receivable_payments(*),sales(*,sale_items(*))&organization_id=eq.${encodeURIComponent(orgId)}&order=created_at.desc`
    );

    if (!primaryRes.error && Array.isArray(primaryRes.data)) {
      dbItems = primaryRes.data;
    } else {
      const fallbackRes = await supabaseRestRequest(`accounts_receivable?select=*,customers(*)&organization_id=eq.${encodeURIComponent(orgId)}&order=created_at.desc`);
      if (!fallbackRes.error && Array.isArray(fallbackRes.data)) {
        dbItems = fallbackRes.data;
      }
    }

    // receivable_payments no tiene organization_id: se consulta solo por las
    // cuentas por cobrar de la organización activa.
    const recIds = dbItems.map((r: any) => r.id).filter(Boolean);
    let directPaymentsRes: { error?: string; data?: any } = { data: [] };
    if (recIds.length > 0) {
      const recFilter = recIds
        .map((rid: any) => `"${String(rid).replace(/"/g, '')}"`)
        .join(',');
      directPaymentsRes = await supabaseRestRequest(
        `receivable_payments?receivable_id=in.(${recFilter})&order=payment_date.desc`
      );
    }

    const saleIds = dbItems.map((r: any) => r.sale_id).filter(Boolean);
    let salePayments: any[] = [];
    if (saleIds.length > 0) {
      const salePaysRes = await supabaseRestRequest(`payments?sale_id=in.(${saleIds.join(',')})&order=created_at.desc`);
      if (!salePaysRes.error && Array.isArray(salePaysRes.data)) {
        salePayments = salePaysRes.data;
      }
    }

    const orgRateForRepair = await getOrgCertifiedRate(orgId);
    const directPaymentsMap = new Map<string, any[]>();
    if (!directPaymentsRes.error && Array.isArray(directPaymentsRes.data)) {
      for (const p of directPaymentsRes.data) {
        if (p.receivable_id) {
          const arr = directPaymentsMap.get(p.receivable_id) || [];
          arr.push(p);
          directPaymentsMap.set(p.receivable_id, arr);
        }
      }
    }

    for (const item of dbItems) {
      const recPays = item.receivable_payments || directPaymentsMap.get(item.id) || [];
      const matchingSalePays = salePayments
        .filter((p: any) => p.sale_id === item.sale_id)
        .map((p: any) => ({
          id: p.id,
          receivable_id: item.id,
          amount_usd: Number(p.amount_usd) || 0,
          amount_ves: Number(p.amount_ves) || 0,
          exchange_rate: Number(p.exchange_rate) || 0,
          payment_method: p.method || 'Efectivo USD',
          reference: p.reference_number || 'PAGO CONTADO/CRÉDITO',
          payment_date: p.created_at
        }));

      const payMap = new Map<string, any>();
      for (const p of [...recPays, ...matchingSalePays]) {
        const k = p.id || `${p.payment_date || p.date}-${p.amount_usd}`;
        payMap.set(k, p);
      }

      const mergedPayments = Array.from(payMap.values());
      const total = Number(item.total_usd) || 0;
      const balance = Number(item.balance_usd != null ? item.balance_usd : 0);
      const paidDiff = roundMoney(Math.max(0, total - balance));
      const currentSum = mergedPayments.reduce((s: number, p: any) => s + (Number(p.amount_usd) || 0), 0);

      if (paidDiff > currentSum + 0.01) {
        const missing = roundMoney(paidDiff - currentSum);
        // Sin tasa histórica se usa la tasa vigente de la organización; nunca una tasa inventada.
        const repairRate = Number(item.sales?.exchange_rate || item.exchange_rate) || orgRateForRepair || 0;
        mergedPayments.unshift({
          id: `pago-registrado-${item.id}`,
          receivable_id: item.id,
          amount_usd: missing,
          amount_ves: roundMoney(missing * repairRate),
          exchange_rate: repairRate,
          payment_method: 'Cancelación registrada',
          reference: 'PAGO-COMPLETO',
          payment_date: item.updated_at || item.created_at || new Date().toISOString()
        });
      }

      item.receivable_payments = mergedPayments;
      item.customer_name = item.customers?.name || item.customer_name || 'Cliente';
      item.customer_doc = item.customers?.doc_number || item.customer_doc || '';
      item.customer_phone = item.customers?.phone || '';
    }

    try {
      const localRows = loadPersistedReceivables(orgId);
      const known = new Set(dbItems.map((i: any) => String(i.id)));
      const missingLocal = localRows.filter((r: any) => !known.has(String(r.id)));
      if (missingLocal.length > 0) {
        dbItems = [...missingLocal, ...dbItems];
      }
    } catch {}

    if (dbItems.length > 0) {
      try {
        fs.writeFileSync(ACCOUNTS_RECEIVABLE_FILE, JSON.stringify(dbItems, null, 2), 'utf-8');
      } catch {}
      return dbItems;
    }
  } catch (sbErr) {
    console.warn('Aviso consultando accounts_receivable en Supabase:', sbErr);
  }

  return loadPersistedReceivables(orgId);
}

app.get('/api/accounts-receivable', async (_req, res: AuthenticatedResponse) => {
  try {
    const orgId = res.locals.supabaseContext!.organizationId;
    const data = await fetchReconciledAccountsReceivable(orgId);
    return res.json({ success: true, data });
  } catch {
    return res.status(200).json({ success: true, data: loadPersistedReceivables() });
  }
});

app.post('/api/accounts-receivable', async (req, res: AuthenticatedResponse) => {
  try {
    const orgId = res.locals.supabaseContext!.organizationId;
    const raw = req.body || {};
    const newId = (raw.id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw.id))
      ? raw.id
      : (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'rec-1000-4000-8000-' + Date.now().toString().slice(-12).padStart(12, '0'));

    // La tabla real exige customer_id NOT NULL. Resolverlo por el id del cliente
    // seleccionado en el buscador, o por coincidencia exacta de nombre.
    let resolvedCustomerId: string | null = null;
    if (raw.customer_id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(raw.customer_id))) {
      resolvedCustomerId = String(raw.customer_id);
    } else if (String(raw.customer_name || '').trim()) {
      try {
        const lookupRes = await supabaseRestRequest(
          `customers?select=id,name&organization_id=eq.${encodeURIComponent(orgId)}&name=eq.${encodeURIComponent(String(raw.customer_name).trim())}&limit=1`
        );
        if (!lookupRes.error && Array.isArray(lookupRes.data) && lookupRes.data.length > 0) {
          resolvedCustomerId = lookupRes.data[0]?.id || null;
        }
      } catch {}
    }

    const record = {
      ...raw,
      id: newId,
      organization_id: orgId,
      customer_id: resolvedCustomerId || undefined,
      doc_number: (raw.doc_number || '').trim(),
      concept: raw.concept?.trim() || 'Venta a crédito o saldo pendiente',
      total_usd: Number(raw.total_usd) || 0,
      balance_usd: Number(raw.balance_usd != null ? raw.balance_usd : raw.total_usd) || 0,
      status: raw.status || 'PENDIENTE',
      due_date: raw.due_date || null,
      created_at: raw.created_at || new Date().toISOString()
    };

    savePersistedReceivable(record);

    // Intentar Supabase adaptando columnas
    try {
      let payload: Record<string, any> = { ...record };
      let attempts = 0;
      while (attempts < 6) {
        attempts++;
        const result = await supabaseRestRequest('accounts_receivable', {
          method: 'POST',
          headers: { Prefer: 'return=representation' },
          body: payload
        });
        if (!result.error && result.data) {
          const created = Array.isArray(result.data) ? result.data[0] : result.data;
          const merged = { ...record, ...created };
          savePersistedReceivable(merged);
          return res.json({ success: true, data: merged });
        }
        if (result.error) {
          const missingColMatch = result.error.match(/Could not find the '([^']+)' column of 'accounts_receivable'/i);
          if (missingColMatch && missingColMatch[1] && missingColMatch[1] in payload) {
            delete payload[missingColMatch[1]];
            continue;
          }
          break;
        }
      }
    } catch (sbErr) {
      console.warn('Aviso insertando en Supabase accounts_receivable:', sbErr);
    }

    return res.json({ success: true, data: record });
  } catch (err: any) {
    return res.status(200).json({ success: false, error: err?.message || 'Error guardando cuenta por cobrar' });
  }
});

// ============================================================================
// 7.a-bis COMPROBANTES DE OPERACIÓN (migración 0043)
// ----------------------------------------------------------------------------
// Cada cobro de CxC, pago de CxP y movimiento de anticipos emite un comprobante
// numerado de 8 dígitos con snapshot JSON de la operación. Si la migración 0043
// todavía no está aplicada, la operación financiera sigue funcionando y la
// respuesta devuelve `receiptWarning` en lugar de fallar.
// ============================================================================
const OPERATION_RECEIPTS_MIGRATION_HINT =
  'Falta aplicar la migración de comprobantes (0043_operation_receipts.sql / 0045_receipt_types_expenses.sql) en Supabase y recargar el esquema de la API.';

type OperationReceiptType =
  | 'COBRO_CXC'
  | 'PAGO_CXP'
  | 'ANTICIPO_CLIENTE'
  | 'APLICACION_ANTICIPO'
  | 'DEVOLUCION_ANTICIPO'
  | 'ANULACION_ANTICIPO'
  | 'GASTO'
  | 'PAGO_GASTO';

const OPERATION_RECEIPT_LABELS: Record<OperationReceiptType, string> = {
  COBRO_CXC: 'Comprobante de cobro (cuenta por cobrar)',
  PAGO_CXP: 'Comprobante de pago (cuenta por pagar)',
  ANTICIPO_CLIENTE: 'Comprobante de anticipo de cliente',
  APLICACION_ANTICIPO: 'Comprobante de Anticipo Clientes',
  DEVOLUCION_ANTICIPO: 'Comprobante de devolución de anticipo',
  ANULACION_ANTICIPO: 'Comprobante de anulación de anticipo',
  GASTO: 'Comprobante de gasto',
  PAGO_GASTO: 'Comprobante de pago de gasto'
};

function isMissingOperationReceiptsSchema(error?: string): boolean {
  if (!error) return false;
  const msg = String(error).toLowerCase();
  if (!msg.includes('operation_receipt')) return false;
  // Restricción de tipos sin actualizar (migración 0045 pendiente).
  if (msg.includes('operation_receipts_type_chk')) return true;
  if (msg.includes('check constraint') && msg.includes('operation_receipts')) return true;
  return (
    msg.includes('does not exist') ||
    msg.includes('schema cache') ||
    msg.includes('could not find') ||
    msg.includes('no existe')
  );
}

interface OperationReceiptParty {
  type: 'CLIENTE' | 'PROVEEDOR';
  id?: string | null;
  name?: string | null;
  doc?: string | null;
  phone?: string | null;
  email?: string | null;
}

interface OperationReceiptInput {
  organizationId: string;
  type: OperationReceiptType;
  sourceTable?: string | null;
  operationId?: string | null;
  party: OperationReceiptParty;
  docNumber?: string | null;
  concept?: string | null;
  amountUsd: number;
  amountVes?: number;
  exchangeRate: number;
  currency?: string;
  paymentMethod?: string | null;
  reference?: string | null;
  balanceBeforeUsd?: number | null;
  balanceAfterUsd?: number | null;
  issuedBy?: string | null;
  notes?: string | null;
  snapshot?: Record<string, any>;
}

/** Lee el nombre/documento de un cliente o proveedor para el comprobante. */
async function fetchOperationReceiptParty(
  table: 'customers' | 'suppliers',
  id: string | null | undefined,
  organizationId: string
): Promise<{ id: string | null; name: string | null; doc: string | null; phone: string | null; email: string | null }> {
  const empty = { id: id || null, name: null, doc: null, phone: null, email: null };
  if (!id) return empty;
  try {
    const result = await supabaseServiceRestRequest(
      `${table}?id=eq.${encodeURIComponent(id)}&organization_id=eq.${encodeURIComponent(organizationId)}&select=name,doc_number,phone,email&limit=1`
    );
    const row = !result.error && Array.isArray(result.data) ? result.data[0] : null;
    if (!row) return empty;
    return {
      id,
      name: row.name || null,
      doc: row.doc_number || null,
      phone: row.phone || null,
      email: row.email || null
    };
  } catch {
    return empty;
  }
}

/**
 * Emite un comprobante de operación con numeración propia de 8 dígitos por
 * organización. Nunca lanza: devuelve `{ receipt, warning }` para que el flujo
 * financiero no se interrumpa si falta la migración o falla la numeración.
 */
async function issueOperationReceipt(
  input: OperationReceiptInput
): Promise<{ receipt: any | null; warning?: string }> {
  try {
    let business: Record<string, any> | null = null;
    try {
      let orgRes = await supabaseServiceRestRequest(
        `organizations?id=eq.${encodeURIComponent(input.organizationId)}&select=id,name,rif,address,phone,email,whatsapp,slogan,logo&limit=1`
      );
      if (orgRes.error) {
        // Esquema base si la migración 0026 (identidad ampliada) no está aplicada.
        orgRes = await supabaseServiceRestRequest(
          `organizations?id=eq.${encodeURIComponent(input.organizationId)}&select=id,name,rif,address,phone&limit=1`
        );
      }
      const org = !orgRes.error && Array.isArray(orgRes.data) ? orgRes.data[0] : null;
      if (org) {
        business = {
          name: org.name || '',
          rif: org.rif || '',
          address: org.address || '',
          phone: org.phone || '',
          email: org.email || '',
          whatsapp: org.whatsapp || '',
          slogan: org.slogan || '',
          logo: org.logo || null
        };
      }
    } catch {
      business = null;
    }

    const issuedAt = new Date().toISOString();
    const snapshot = {
      receiptType: input.type,
      receiptTypeLabel: OPERATION_RECEIPT_LABELS[input.type],
      issuedAt,
      business,
      party: {
        type: input.party.type,
        id: input.party.id || null,
        name: input.party.name || null,
        doc: input.party.doc || null,
        phone: input.party.phone || null,
        email: input.party.email || null
      },
      docNumber: input.docNumber || null,
      concept: input.concept || null,
      amountUsd: roundMoney(input.amountUsd),
      amountVes: roundMoney(input.amountVes != null ? input.amountVes : input.amountUsd * input.exchangeRate),
      exchangeRate: Number(input.exchangeRate) || 1,
      currency: input.currency || 'USD',
      paymentMethod: input.paymentMethod || null,
      reference: input.reference || null,
      balanceBeforeUsd: input.balanceBeforeUsd != null ? roundMoney(input.balanceBeforeUsd) : null,
      balanceAfterUsd: input.balanceAfterUsd != null ? roundMoney(input.balanceAfterUsd) : null,
      issuedBy: input.issuedBy || null,
      notes: input.notes || null,
      ...(input.snapshot || {})
    };

    const baseRow = {
      organization_id: input.organizationId,
      receipt_type: input.type,
      source_table: input.sourceTable || null,
      operation_id: input.operationId || null,
      party_type: input.party.type,
      party_id: input.party.id || null,
      party_name: input.party.name || null,
      party_doc: input.party.doc || null,
      doc_number: input.docNumber || null,
      concept: input.concept || null,
      amount_usd: roundMoney(input.amountUsd),
      amount_ves: roundMoney(input.amountVes != null ? input.amountVes : input.amountUsd * input.exchangeRate),
      exchange_rate: Number(input.exchangeRate) || 1,
      currency: input.currency || 'USD',
      payment_method: input.paymentMethod || null,
      reference: input.reference || null,
      balance_before_usd: input.balanceBeforeUsd != null ? roundMoney(input.balanceBeforeUsd) : null,
      balance_after_usd: input.balanceAfterUsd != null ? roundMoney(input.balanceAfterUsd) : null,
      status: 'EMITIDO',
      issued_at: issuedAt,
      issued_by: input.issuedBy || null,
      notes: input.notes || null,
      snapshot
    };

    for (let attempt = 0; attempt < 6; attempt++) {
      const head = await supabaseServiceRestRequest(
        `operation_receipts?organization_id=eq.${encodeURIComponent(input.organizationId)}&select=receipt_seq&order=receipt_seq.desc&limit=1`
      );
      if (head.error) {
        if (isMissingOperationReceiptsSchema(head.error)) {
          return { receipt: null, warning: OPERATION_RECEIPTS_MIGRATION_HINT };
        }
        return { receipt: null, warning: `No se pudo numerar el comprobante: ${head.error}` };
      }

      const lastSeq = Array.isArray(head.data) && head.data[0] ? Number(head.data[0].receipt_seq) || 0 : 0;
      const receiptSeq = lastSeq + 1;
      const row = {
        ...baseRow,
        receipt_seq: receiptSeq,
        receipt_number: String(receiptSeq).padStart(8, '0')
      };

      const inserted = await supabaseServiceRestRequest('operation_receipts', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: row
      });

      if (!inserted.error) {
        const saved = Array.isArray(inserted.data) && inserted.data[0] ? inserted.data[0] : row;
        return { receipt: saved };
      }

      if (isMissingOperationReceiptsSchema(inserted.error)) {
        return { receipt: null, warning: OPERATION_RECEIPTS_MIGRATION_HINT };
      }

      // Colisión de correlativo por emisiones simultáneas: reintentar.
      if (/duplicate|unique|23505/i.test(String(inserted.error))) continue;

      return { receipt: null, warning: `No se pudo guardar el comprobante: ${inserted.error}` };
    }

    return { receipt: null, warning: 'No se pudo asignar un número de comprobante por concurrencia. Reintenta la operación.' };
  } catch (err: any) {
    return { receipt: null, warning: err?.message || 'Error emitiendo el comprobante.' };
  }
}

/**
 * Emite el comprobante de un gasto (registro o pago) con toda su información.
 * Nunca bloquea la operación: si falla, devuelve un aviso.
 */
async function issueExpenseReceipt(params: {
  organizationId: string;
  type: 'GASTO' | 'PAGO_GASTO';
  expense: Record<string, any>;
  payment?: Record<string, any> | null;
  issuedBy?: string | null;
}): Promise<{ receipt: any | null; warning?: string }> {
  const expense = params.expense || {};
  const payment = params.payment || null;
  const rate = Number(payment?.exchange_rate) || Number(expense.exchange_rate) || 1;
  const amount = Number(payment?.amount ?? expense.amount) || 0;
  const currency = String(payment?.currency || expense.currency || 'USD').toUpperCase();
  const isVes = currency === 'VES';
  const amountUsd = isVes ? roundMoney(amount / rate) : roundMoney(amount);
  const amountVes = isVes ? roundMoney(amount) : roundMoney(amount * rate);
  const name = String(expense.name || 'Gasto').trim();
  const description = String(expense.description || '').trim();

  return issueOperationReceipt({
    organizationId: params.organizationId,
    type: params.type,
    sourceTable: params.type === 'PAGO_GASTO' ? 'expense_payments' : 'expenses',
    operationId: expense.id || null,
    party: { type: 'GASTO', id: null, name, doc: null },
    docNumber: null,
    concept:
      params.type === 'PAGO_GASTO'
        ? `Pago de gasto · ${name}${description ? ` · ${description}` : ''}`
        : `${name}${description ? ` · ${description}` : ''}`,
    amountUsd,
    amountVes,
    exchangeRate: rate,
    currency,
    paymentMethod:
      params.type === 'PAGO_GASTO'
        ? payment?.payment_method || 'Pago de gasto'
        : 'Registro de gasto',
    reference: payment?.reference || null,
    balanceBeforeUsd: null,
    balanceAfterUsd: null,
    issuedBy: params.issuedBy || 'Sistema',
    snapshot: {
      kind: params.type,
      expense: { ...expense },
      payment: payment ? { ...payment } : null
    }
  });
}

app.get('/api/receipts', async (req, res: AuthenticatedResponse) => {
  try {
    const orgId = res.locals.supabaseContext!.organizationId;
    const type = String(req.query.type || '').trim().toUpperCase();
    const operationId = String(req.query.operation_id || '').trim();
    const partyId = String(req.query.party_id || '').trim();
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));

    const filters = [
      `organization_id=eq.${encodeURIComponent(orgId)}`,
      'select=*',
      'order=issued_at.desc',
      `limit=${limit}`
    ];
    if (type) filters.push(`receipt_type=eq.${encodeURIComponent(type)}`);
    if (operationId) filters.push(`operation_id=eq.${encodeURIComponent(operationId)}`);
    if (partyId) filters.push(`party_id=eq.${encodeURIComponent(partyId)}`);

    const result = await supabaseServiceRestRequest(`operation_receipts?${filters.join('&')}`);
    if (result.error) {
      if (isMissingOperationReceiptsSchema(result.error)) {
        return res.status(409).json({ success: false, error: OPERATION_RECEIPTS_MIGRATION_HINT, code: 'MIGRATION_PENDING' });
      }
      return res.status(200).json({ success: false, error: result.error });
    }
    return res.json({ success: true, data: Array.isArray(result.data) ? result.data : [] });
  } catch (err: any) {
    return res.status(200).json({ success: false, error: err?.message || 'Error consultando comprobantes.' });
  }
});

app.get('/api/receipts/:id', async (req, res: AuthenticatedResponse) => {
  try {
    const orgId = res.locals.supabaseContext!.organizationId;
    const { id } = req.params;
    const result = await supabaseServiceRestRequest(
      `operation_receipts?id=eq.${encodeURIComponent(id)}&organization_id=eq.${encodeURIComponent(orgId)}&select=*&limit=1`
    );
    if (result.error) {
      if (isMissingOperationReceiptsSchema(result.error)) {
        return res.status(409).json({ success: false, error: OPERATION_RECEIPTS_MIGRATION_HINT, code: 'MIGRATION_PENDING' });
      }
      return res.status(200).json({ success: false, error: result.error });
    }
    const row = Array.isArray(result.data) ? result.data[0] : null;
    if (!row) return res.status(404).json({ success: false, error: 'Comprobante no encontrado.' });
    return res.json({ success: true, data: row });
  } catch (err: any) {
    return res.status(200).json({ success: false, error: err?.message || 'Error consultando el comprobante.' });
  }
});

/**
 * Vista pública del comprobante para compartir con el cliente o proveedor.
 * El UUID es el token de acceso y no requiere sesión.
 * Se devuelve solo lo que el comprobante necesita: nunca el snapshot interno
 * completo (que en gastos incluye la fila entera del gasto y del pago).
 */
app.get('/api/public/receipt/:id', async (req, res) => {
  try {
    const id = String(req.params.id || '');
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      return res.status(404).json({ success: false, error: 'Comprobante no encontrado.' });
    }

    const receiptLimit = checkRateLimit(`public-receipt:${getClientIp(req)}`, 60, 60 * 60_000);
    if (!receiptLimit.allowed) {
      return res.status(429).json({
        success: false,
        error: `Demasiadas consultas de comprobantes. Espera ${receiptLimit.retryAfterSeconds} segundos.`
      });
    }

    const result = await supabaseServiceRestRequest(
      `operation_receipts?id=eq.${encodeURIComponent(id)}&select=id,receipt_number,receipt_type,issued_at,issued_by,party_type,party_name,party_doc,doc_number,concept,amount_usd,amount_ves,exchange_rate,currency,payment_method,reference,balance_before_usd,balance_after_usd,status,snapshot&limit=1`
    );
    if (result.error) {
      if (isMissingOperationReceiptsSchema(result.error)) {
        return res.status(409).json({ success: false, error: OPERATION_RECEIPTS_MIGRATION_HINT, code: 'MIGRATION_PENDING' });
      }
      return res.status(200).json({ success: false, error: result.error });
    }
    const row = Array.isArray(result.data) ? result.data[0] : null;
    if (!row) return res.status(404).json({ success: false, error: 'Comprobante no encontrado.' });

    // Datos mínimos del snapshot que el comprobante realmente pinta.
    const rawSnapshot = row.snapshot && typeof row.snapshot === 'object' ? row.snapshot : {};
    const snapshot = {
      receiptType: rawSnapshot.receiptType ?? row.receipt_type ?? null,
      receiptTypeLabel: rawSnapshot.receiptTypeLabel ?? null,
      issuedAt: rawSnapshot.issuedAt ?? row.issued_at ?? null,
      business: rawSnapshot.business ?? null,
      party: rawSnapshot.party
        ? {
            type: rawSnapshot.party.type ?? row.party_type ?? null,
            name: rawSnapshot.party.name ?? row.party_name ?? null,
            doc: rawSnapshot.party.doc ?? row.party_doc ?? null,
            phone: rawSnapshot.party.phone ?? null,
            email: rawSnapshot.party.email ?? null
          }
        : null
    };

    return res.json({
      success: true,
      data: {
        id: row.id,
        receipt_number: row.receipt_number,
        receipt_type: row.receipt_type,
        issued_at: row.issued_at,
        issued_by: row.issued_by,
        party_type: row.party_type,
        party_name: row.party_name,
        party_doc: row.party_doc,
        doc_number: row.doc_number,
        concept: row.concept,
        amount_usd: row.amount_usd,
        amount_ves: row.amount_ves,
        exchange_rate: row.exchange_rate,
        currency: row.currency,
        payment_method: row.payment_method,
        reference: row.reference,
        balance_before_usd: row.balance_before_usd,
        balance_after_usd: row.balance_after_usd,
        status: row.status,
        snapshot
      }
    });
  } catch (err: any) {
    return res.status(200).json({ success: false, error: err?.message || 'Error consultando el comprobante.' });
  }
});

app.post('/api/accounts-receivable/:id/payments', async (req, res: AuthenticatedResponse) => {
  try {
    const { id } = req.params;
    const { amount_usd, amount_ves, exchange_rate, bank_account_id, payment_method, reference } = req.body || {};
    const amt = Number(amount_usd);
    if (!Number.isFinite(amt) || amt <= 0) {
      return res.status(400).json({ success: false, error: 'Monto de abono inválido' });
    }

    const orgId = res.locals.supabaseContext!.organizationId;
    // Tasa del abono resuelta en el servidor (nunca 1 ni una tasa vieja).
    const paymentRate = resolveTransactionRate(exchange_rate, orgId).rate;
    const canonical = computePaymentAmounts(amt, paymentRate);

    // 1. Obtener registro actual (solo de la organización activa)
    let currentRec: any = null;
    const fetchRes = await supabaseRestRequest(
      `accounts_receivable?id=eq.${encodeURIComponent(id)}&organization_id=eq.${encodeURIComponent(orgId)}&select=*,customers(name,doc_number,doc_type,phone,email)&limit=1`
    );
    if (!fetchRes.error && Array.isArray(fetchRes.data) && fetchRes.data.length > 0) {
      currentRec = fetchRes.data[0];
    } else {
      const localList = loadPersistedReceivables(orgId);
      currentRec = localList.find((r: any) => r.id === id);
    }

    if (!currentRec) {
      return res.status(404).json({ success: false, error: 'Cuenta por cobrar no encontrada' });
    }

    const currentTotal = Number(currentRec.total_usd) || 0;
    const currentBalance = Number(currentRec.balance_usd != null ? currentRec.balance_usd : currentTotal);
    const newRemaining = Math.max(0, roundMoney(currentBalance - canonical.amountUsd));
    const newStatus = newRemaining <= 0 ? 'PAGADO' : 'PARCIAL';

    // Resolver la cuenta bancaria destino antes de registrar el abono para
    // guardar el banco correcto y mover el importe en la moneda de la cuenta.
    const requestedCurrency = String(req.body?.currency || '').trim().toUpperCase();
    const methodStr = String(payment_method || '').toLowerCase();
    const explicitUsd =
      methodStr.includes('usd') ||
      methodStr.includes('dolar') ||
      methodStr.includes('dólar') ||
      methodStr.includes('divisa');
    const explicitVes =
      methodStr.includes('ves') ||
      methodStr.includes('bolivar') ||
      methodStr.includes('bolívar') ||
      /\bbs\b/.test(methodStr) ||
      methodStr.includes('pago movil') ||
      methodStr.includes('pago móvil');
    let resolvedBankAccount: any = null;
    let targetBankAccountId: string | null = bank_account_id || null;
    try {
      const accListRes = await authenticatedSupabaseRestRequest(res, 'bank_accounts?select=*');
      const accountsList: any[] = (!accListRes.error && Array.isArray(accListRes.data)) ? accListRes.data : [];
      if (targetBankAccountId) {
        resolvedBankAccount = accountsList.find((a: any) => a.id === targetBankAccountId) || null;
        if (!resolvedBankAccount) targetBankAccountId = null;
      }
      if (!resolvedBankAccount && accountsList.length > 0) {
        const legacyUsdHint =
          Number(amount_ves) > 0 && Math.abs(Number(amount_ves) - amt) < 0.01 && !explicitVes;
        const wantsUsd = explicitUsd || (!explicitVes && (requestedCurrency === 'USD' || legacyUsdHint));
        if (wantsUsd) {
          resolvedBankAccount =
            accountsList.find((a: any) => a.currency === 'USD' && a.status === 'Activo') ||
            accountsList.find((a: any) => a.currency === 'USD');
        } else {
          resolvedBankAccount =
            accountsList.find((a: any) => a.currency === 'VES' && a.status === 'Activo') ||
            accountsList.find((a: any) => a.currency === 'VES');
        }
        if (!resolvedBankAccount) resolvedBankAccount = accountsList[0];
        if (resolvedBankAccount) targetBankAccountId = resolvedBankAccount.id;
      }
    } catch {
      resolvedBankAccount = null;
    }

    const paymentRecord = {
      id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'rec-pay-' + Date.now(),
      receivable_id: id,
      bank_account_id: targetBankAccountId,
      amount_usd: canonical.amountUsd,
      amount_ves: canonical.amountVes,
      exchange_rate: paymentRate,
      payment_method: payment_method || 'Abono en cuenta',
      reference: reference || 'PAGO',
      payment_date: new Date().toISOString()
    };

    // 2. Intentar registrar en Supabase (con respaldo de service role:
    // receivable_payments conserva RLS y la tabla organization_members esta vacia)
    try {
      let payIns = await supabaseRestRequest('receivable_payments', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: paymentRecord
      });
      if (payIns.error) {
        payIns = await supabaseServiceRestRequest('receivable_payments', {
          method: 'POST',
          headers: { Prefer: 'return=representation' },
          body: paymentRecord
        });
      }
      if (payIns.error) {
        console.warn('Aviso insertando receivable_payments en Supabase:', payIns.error);
      }
    } catch (e) {
      console.warn('Aviso insertando receivable_payments en Supabase:', e);
    }

    try {
      await supabaseRestRequest(`accounts_receivable?id=eq.${encodeURIComponent(id)}&organization_id=eq.${encodeURIComponent(orgId)}`, {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: {
          balance_usd: newRemaining,
          status: newStatus
        }
      });
    } catch (e) {
      console.warn('Aviso actualizando balance de accounts_receivable en Supabase:', e);
    }

    // 2.b Saldo bancario y movimiento en la cuenta resuelta (RPC atómica con respaldo manual)
    try {
      if (resolvedBankAccount && targetBankAccountId) {
        const bankAmount = computeBankAmountForCurrency(canonical.amountUsd, paymentRate, resolvedBankAccount.currency);
        const refMatch = reference || `COBRO-${Date.now().toString().slice(-6)}`;
        const concept = `Cobro de CxC - ${currentRec.customer_name || 'Cliente'} (${currentRec.doc_number || id})`;
        let bankMoved = false;
        try {
          const rpcBody = {
            p_bank_account_id: targetBankAccountId,
            p_type: 'ENTRADA',
            p_amount: bankAmount.amount,
            p_rate: paymentRate,
            p_concept: concept,
            p_reference: refMatch,
            p_commission: 0,
            p_commission_type: 'Fija'
          };
          const rpcRes = await callAtomicBankRpc(
            res,
            'rpc/record_bank_movement_v2',
            rpcBody,
            'rpc/record_bank_movement',
            rpcBody
          );
          bankMoved = !rpcRes.error && Boolean(rpcRes.data);
        } catch {
          bankMoved = false;
        }
        if (!bankMoved) {
          const newBal = roundMoney((Number(resolvedBankAccount.balance) || 0) + bankAmount.amount);
          await authenticatedSupabaseRestRequest(res, `bank_accounts?id=eq.${encodeURIComponent(targetBankAccountId)}`, {
            method: 'PATCH',
            headers: { 'Prefer': 'return=representation' },
            body: { balance: newBal }
          });
          try {
            savePersistedBankAccount({ ...resolvedBankAccount, balance: newBal });
          } catch {}
          const mov = {
            id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'mov-' + Date.now(),
            organization_id: resolvedBankAccount.organization_id || orgId,
            bank_account_id: targetBankAccountId,
            type: 'ENTRADA',
            concept,
            reference: refMatch,
            user_name: 'Gerente / Cobranzas',
            rate: paymentRate,
            commission: 0,
            commission_type: 'Fija',
            amount: bankAmount.amount,
            created_at: new Date().toISOString()
          };
          savePersistedBankMovement(mov);
          try {
            await authenticatedSupabaseRestRequest(res, 'bank_movements', {
              method: 'POST',
              headers: { 'Prefer': 'return=representation' },
              body: mov
            });
          } catch {}
        }
      }
    } catch (bankErr) {
      console.warn('Aviso actualizando cuenta bancaria desde abono CxC:', bankErr);
    }

    // 3. Persistir en archivo local data/accounts_receivable.json
    const existingPayments = Array.isArray(currentRec.receivable_payments) ? currentRec.receivable_payments : [];
    const updatedRec = {
      ...currentRec,
      balance_usd: newRemaining,
      status: newStatus,
      receivable_payments: [paymentRecord, ...existingPayments]
    };
    savePersistedReceivable(updatedRec);

    // 4. Emitir comprobante digital de 8 dígitos (no bloquea el cobro).
    const receiptResult = await issueOperationReceipt({
      organizationId: orgId,
      type: 'COBRO_CXC',
      sourceTable: 'receivable_payments',
      operationId: paymentRecord.id,
      party: {
        type: 'CLIENTE',
        id: currentRec.customer_id || null,
        name: currentRec.customers?.name || currentRec.customer_name || 'Cliente',
        doc: currentRec.customers?.doc_number || currentRec.customer_doc || null,
        phone: currentRec.customers?.phone || null,
        email: currentRec.customers?.email || null
      },
      docNumber: currentRec.doc_number || id,
      concept: currentRec.concept || 'Abono a cuenta por cobrar',
      amountUsd: amt,
      amountVes: paymentRecord.amount_ves,
      exchangeRate: paymentRate,
      currency: 'USD',
      paymentMethod: paymentRecord.payment_method,
      reference: paymentRecord.reference,
      balanceBeforeUsd: currentBalance,
      balanceAfterUsd: newRemaining,
      issuedBy: res.locals.supabaseContext?.userEmail || 'Sistema',
      snapshot: {
        kind: 'COBRO_CXC',
        operationDate: paymentRecord.payment_date,
        receivable: {
          id,
          doc_number: currentRec.doc_number || null,
          concept: currentRec.concept || null,
          total_usd: currentTotal,
          due_date: currentRec.due_date || null
        },
        payment: { ...paymentRecord }
      }
    });

    return res.json({
      success: true,
      data: updatedRec,
      payment: paymentRecord,
      remaining_amount: newRemaining,
      receipt: receiptResult.receipt,
      receiptWarning: receiptResult.warning || null
    });
  } catch (err: any) {
    if (sendRateUnavailable(res, err)) return;
    return res.status(500).json({ success: false, error: err?.message || 'Error procesando abono' });
  }
});

/** Guarda la fecha/hora del último recordatorio de pago enviado por WhatsApp. */
app.post('/api/accounts-receivable/:id/reminder', async (req, res: AuthenticatedResponse) => {
  try {
    const orgId = res.locals.supabaseContext?.organizationId;
    if (!orgId) {
      return res.status(401).json({ success: false, error: 'Sesión requerida.' });
    }
    const id = String(req.params.id || '').trim();
    if (!id) {
      return res.status(400).json({ success: false, error: 'Cuenta por cobrar inválida.' });
    }
    const timestamp = new Date().toISOString();

    const lookup = await authenticatedSupabaseRestRequest(
      res,
      `accounts_receivable?id=eq.${encodeURIComponent(id)}&select=id&limit=1`
    );
    const foundInSupabase =
      !lookup.error && Array.isArray(lookup.data) && lookup.data.length > 0;

    if (foundInSupabase) {
      const upd = await authenticatedSupabaseRestRequest(
        res,
        `accounts_receivable?id=eq.${encodeURIComponent(id)}`,
        {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: { ultimo_recordatorio_at: timestamp }
        }
      );
      if (!upd.error) {
        const row = Array.isArray(upd.data) ? upd.data[0] : upd.data;
        const savedAt = row?.ultimo_recordatorio_at || timestamp;
        return res.json({
          success: true,
          saved: true,
          data: { ultimo_recordatorio_at: savedAt }
        });
      }
      // La migración 0050 puede no estar aplicada: el recordatorio ya salió por WhatsApp.
      return res.json({
        success: true,
        saved: false,
        warning:
          'Falta aplicar la migración 0050_accounts_receivable_last_reminder.sql para guardar la fecha del último recordatorio.',
        data: { ultimo_recordatorio_at: '' }
      });
    }

    // Respaldo local cuando el registro no vive en Supabase.
    const localList = loadPersistedReceivables(orgId);
    const localRow = localList.find((row: any) => String(row.id) === id);
    if (!localRow) {
      return res.status(404).json({ success: false, error: 'Cuenta por cobrar no encontrada.' });
    }
    savePersistedReceivable({ ...localRow, ultimo_recordatorio_at: timestamp });
    return res.json({
      success: true,
      saved: true,
      data: { ultimo_recordatorio_at: timestamp }
    });
  } catch (err: any) {
    return res
      .status(500)
      .json({ success: false, error: err?.message || 'No se pudo guardar el recordatorio.' });
  }
});

// ============================================================================
// 7.b ANTICIPOS DE CLIENTES (migración 0033)
// Toda la operación es transaccional en PostgreSQL: las funciones RPC crean o
// mueven el anticipo, el banco y la bitácora en una sola transacción. Aquí no
// se hace ningún PATCH parcial para no romper las invariantes contables.
// ============================================================================
const CUSTOMER_ADVANCES_MIGRATION_HINT =
  'Falta aplicar la migración 0033_customer_advances.sql en Supabase y recargar el esquema de la API.';

function isMissingCustomerAdvancesSchema(error?: string): boolean {
  if (!error) return false;
  const msg = String(error).toLowerCase();
  if (!msg.includes('customer_advance')) return false;
  return (
    msg.includes('does not exist') ||
    msg.includes('schema cache') ||
    msg.includes('could not find') ||
    msg.includes('no existe')
  );
}

function parseMoney(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100) / 100;
}

function customerAdvancesErrorMessage(error: string): string {
  // Los RAISE EXCEPTION de PostgreSQL llegan con prefijo de Supabase.
  return String(error)
    .replace(/^.*?:\s*/, '')
    .replace(/^ERROR:\s*/i, '')
    .trim();
}

app.get('/api/customer-advances', async (req, res: AuthenticatedResponse) => {
  try {
    const orgId = res.locals.supabaseContext!.organizationId;
    const customerId = typeof req.query.customer_id === 'string' ? req.query.customer_id : '';
    const status = typeof req.query.status === 'string' ? req.query.status : '';

    let endpoint =
      `customer_advances?organization_id=eq.${encodeURIComponent(orgId)}` +
      '&select=*,customers(id,name,doc_number,phone)' +
      '&order=received_at.desc,created_at.desc';
    if (customerId) endpoint += `&customer_id=eq.${encodeURIComponent(customerId)}`;
    if (status) endpoint += `&status=eq.${encodeURIComponent(status)}`;

    const result = await authenticatedSupabaseRestRequest(res, endpoint);
    if (result.error) {
      if (isMissingCustomerAdvancesSchema(result.error)) {
        return res.status(409).json({ success: false, error: CUSTOMER_ADVANCES_MIGRATION_HINT, code: 'MIGRATION_PENDING' });
      }
      return res.status(200).json({ success: false, error: result.error });
    }

    const rows: any[] = Array.isArray(result.data) ? result.data : [];
    const data = rows.map((row) => ({
      ...row,
      amount_usd: Number(row.amount_usd) || 0,
      applied_usd: Number(row.applied_usd) || 0,
      refunded_usd: Number(row.refunded_usd) || 0,
      balance_usd: Number(row.balance_usd) || 0,
      amount_original: Number(row.amount_original) || 0,
      exchange_rate: Number(row.exchange_rate) || 0,
      customer_name: row.customers?.name || 'Cliente'
    }));

    const summary = data.reduce(
      (acc, row) => {
        acc.total_usd = Math.round((acc.total_usd + row.amount_usd) * 100) / 100;
        acc.applied_usd = Math.round((acc.applied_usd + row.applied_usd) * 100) / 100;
        acc.refunded_usd = Math.round((acc.refunded_usd + row.refunded_usd) * 100) / 100;
        if (row.status !== 'ANULADO') {
          acc.available_usd = Math.round((acc.available_usd + row.balance_usd) * 100) / 100;
        }
        return acc;
      },
      { total_usd: 0, applied_usd: 0, refunded_usd: 0, available_usd: 0 }
    );

    const byCustomerMap = new Map<string, { customer_id: string; customer_name: string; available_usd: number }>();
    for (const row of data) {
      if (row.status === 'ANULADO' || row.balance_usd <= 0.005) continue;
      const key = String(row.customer_id || row.customer_name);
      const current = byCustomerMap.get(key) || {
        customer_id: String(row.customer_id || ''),
        customer_name: row.customer_name,
        available_usd: 0
      };
      current.available_usd = Math.round((current.available_usd + row.balance_usd) * 100) / 100;
      byCustomerMap.set(key, current);
    }

    return res.json({
      success: true,
      data,
      summary,
      by_customer: Array.from(byCustomerMap.values())
    });
  } catch (err: any) {
    return res.status(200).json({ success: false, error: err?.message || 'Error consultando anticipos.' });
  }
});

app.post('/api/customer-advances', async (req, res: AuthenticatedResponse) => {
  try {
    const orgId = res.locals.supabaseContext!.organizationId;
    const raw = req.body || {};
    const amount = parseMoney(raw.amount_original);
    const currency = String(raw.currency || 'USD').toUpperCase() === 'VES' ? 'VES' : 'USD';
    const rate = resolveTransactionRate(raw.exchange_rate, orgId).rate;

    if (!raw.customer_id) {
      return res.status(400).json({ success: false, error: 'El cliente es obligatorio.' });
    }
    if (!raw.bank_account_id) {
      return res.status(400).json({ success: false, error: 'La cuenta bancaria de destino es obligatoria.' });
    }
    if (amount <= 0) {
      return res.status(400).json({ success: false, error: 'El monto del anticipo debe ser mayor a cero.' });
    }

    const rpc = await authenticatedSupabaseRestRequest(res, 'rpc/customer_advance_create', {
      method: 'POST',
      body: {
        p_organization_id: orgId,
        p_customer_id: raw.customer_id,
        p_bank_account_id: raw.bank_account_id,
        p_amount_original: amount,
        p_currency: currency,
        p_exchange_rate: rate,
        p_received_at: raw.received_at || new Date().toISOString().slice(0, 10),
        p_payment_method: raw.payment_method || null,
        p_reference: raw.reference || null,
        p_notes: raw.notes || null,
        p_created_by: raw.created_by || res.locals.supabaseContext?.userEmail || 'Sistema'
      }
    });

    if (rpc.error) {
      if (isMissingCustomerAdvancesSchema(rpc.error)) {
        return res.status(409).json({ success: false, error: CUSTOMER_ADVANCES_MIGRATION_HINT, code: 'MIGRATION_PENDING' });
      }
      return res.status(400).json({ success: false, error: customerAdvancesErrorMessage(rpc.error) });
    }

    // Comprobante de 8 dígitos del anticipo recibido (no bloquea el registro).
    const advance = rpc.data?.advance || {};
    const customer = await fetchOperationReceiptParty('customers', advance.customer_id || raw.customer_id, orgId);
    const advanceUsd = parseMoney(advance.amount_usd) || (currency === 'USD' ? amount : roundMoney(amount / rate));
    const receipt = await issueOperationReceipt({
      organizationId: orgId,
      type: 'ANTICIPO_CLIENTE',
      sourceTable: 'customer_advances',
      operationId: advance.id || null,
      party: {
        type: 'CLIENTE',
        id: advance.customer_id || raw.customer_id,
        name: customer.name,
        doc: customer.doc,
        phone: customer.phone,
        email: customer.email
      },
      docNumber: advance.advance_number || null,
      concept: 'Anticipo recibido del cliente',
      amountUsd: advanceUsd,
      amountVes: roundMoney(advanceUsd * rate),
      exchangeRate: rate,
      currency,
      paymentMethod: advance.payment_method || raw.payment_method || null,
      reference: advance.reference || raw.reference || null,
      balanceBeforeUsd: 0,
      balanceAfterUsd: parseMoney(advance.balance_usd) || advanceUsd,
      issuedBy: res.locals.supabaseContext?.userEmail || 'Sistema',
      snapshot: {
        kind: 'ANTICIPO_CLIENTE',
        operationDate: advance.received_at || advance.created_at || new Date().toISOString(),
        advance: { ...advance },
        original: { amount, currency, exchange_rate: rate },
        bank_movement: rpc.data?.bank_movement || null
      }
    });

    return res.json({
      success: true,
      ...(rpc.data || {}),
      receipt: receipt.receipt,
      receiptWarning: receipt.warning || null
    });
  } catch (err: any) {
    if (sendRateUnavailable(res, err)) return;
    return res.status(200).json({ success: false, error: err?.message || 'Error registrando el anticipo.' });
  }
});

app.post('/api/customer-advances/:id/apply', async (req, res: AuthenticatedResponse) => {
  try {
    const orgId = res.locals.supabaseContext!.organizationId;
    const { id } = req.params;
    const raw = req.body || {};
    const amount = parseMoney(raw.amount_usd);

    if (!raw.receivable_id) {
      return res.status(400).json({ success: false, error: 'Selecciona la cuenta por cobrar a la que se aplica el anticipo.' });
    }
    if (amount <= 0) {
      return res.status(400).json({ success: false, error: 'El monto a aplicar debe ser mayor a cero.' });
    }

    const rpc = await authenticatedSupabaseRestRequest(res, 'rpc/customer_advance_apply', {
      method: 'POST',
      body: {
        p_organization_id: orgId,
        p_advance_id: id,
        p_receivable_id: raw.receivable_id,
        p_amount_usd: amount,
        p_reference: raw.reference || null,
        p_notes: raw.notes || null,
        p_created_by: raw.created_by || res.locals.supabaseContext?.userEmail || 'Sistema'
      }
    });

    if (rpc.error) {
      if (isMissingCustomerAdvancesSchema(rpc.error)) {
        return res.status(409).json({ success: false, error: CUSTOMER_ADVANCES_MIGRATION_HINT, code: 'MIGRATION_PENDING' });
      }
      return res.status(400).json({ success: false, error: customerAdvancesErrorMessage(rpc.error) });
    }

    // Comprobante de aplicación de anticipo (no bloquea la operación).
    const advance = rpc.data?.advance || {};
    const appliedReceivable = rpc.data?.receivable || {};
    const customer = await fetchOperationReceiptParty('customers', advance.customer_id, orgId);
    let targetDoc: string | null = null;
    try {
      const targetRes = await supabaseServiceRestRequest(
        `accounts_receivable?id=eq.${encodeURIComponent(raw.receivable_id)}&organization_id=eq.${encodeURIComponent(orgId)}&select=doc_number&limit=1`
      );
      targetDoc = (!targetRes.error && Array.isArray(targetRes.data) && targetRes.data[0]?.doc_number) || null;
    } catch {
      targetDoc = null;
    }
    const advanceRate = parseMoney(advance.exchange_rate) || 1;
    const afterBalance = parseMoney(advance.balance_usd);
    const receipt = await issueOperationReceipt({
      organizationId: orgId,
      type: 'APLICACION_ANTICIPO',
      sourceTable: 'customer_advance_movements',
      operationId: advance.id || null,
      party: {
        type: 'CLIENTE',
        id: advance.customer_id || null,
        name: customer.name,
        doc: customer.doc,
        phone: customer.phone,
        email: customer.email
      },
      docNumber: advance.advance_number || null,
      concept: `Aplicación de anticipo a ${targetDoc ? `CxC ${targetDoc}` : 'cuenta por cobrar'}`,
      amountUsd: amount,
      amountVes: Math.round(amount * advanceRate * 100) / 100,
      exchangeRate: advanceRate,
      currency: 'USD',
      paymentMethod: 'Aplicación de anticipo',
      reference: raw.reference || advance.reference || null,
      balanceBeforeUsd: Math.round((afterBalance + amount) * 100) / 100,
      balanceAfterUsd: afterBalance,
      issuedBy: res.locals.supabaseContext?.userEmail || 'Sistema',
      snapshot: {
        kind: 'APLICACION_ANTICIPO',
        operationDate: new Date().toISOString(),
        advance: { ...advance },
        receivable: {
          id: raw.receivable_id,
          doc_number: targetDoc,
          balance_after_usd: parseMoney(appliedReceivable.balance_usd),
          status: appliedReceivable.status || null
        }
      }
    });

    return res.json({
      success: true,
      ...(rpc.data || {}),
      receipt: receipt.receipt,
      receiptWarning: receipt.warning || null
    });
  } catch (err: any) {
    return res.status(200).json({ success: false, error: err?.message || 'Error aplicando el anticipo.' });
  }
});

app.post('/api/customer-advances/:id/refund', async (req, res: AuthenticatedResponse) => {
  try {
    const orgId = res.locals.supabaseContext!.organizationId;
    const { id } = req.params;
    const raw = req.body || {};
    const amount = parseMoney(raw.amount_usd);
    const isVoid = raw.void === true;

    if (amount <= 0) {
      return res.status(400).json({ success: false, error: 'El monto a devolver debe ser mayor a cero.' });
    }
    if (!raw.bank_account_id) {
      return res.status(400).json({ success: false, error: 'La cuenta bancaria de la devolución es obligatoria.' });
    }

    // La devolución es una salida de dinero: se registra a la tasa vigente.
    const refundRate = resolveTransactionRate(raw.exchange_rate, orgId).rate;
    const rpc = await authenticatedSupabaseRestRequest(res, 'rpc/customer_advance_refund', {
      method: 'POST',
      body: {
        p_organization_id: orgId,
        p_advance_id: id,
        p_bank_account_id: raw.bank_account_id,
        p_amount_usd: amount,
        p_exchange_rate: refundRate,
        p_reference: raw.reference || null,
        p_notes: raw.notes || null,
        p_created_by: raw.created_by || res.locals.supabaseContext?.userEmail || 'Sistema',
        p_void: isVoid
      }
    });

    if (rpc.error) {
      if (isMissingCustomerAdvancesSchema(rpc.error)) {
        return res.status(409).json({ success: false, error: CUSTOMER_ADVANCES_MIGRATION_HINT, code: 'MIGRATION_PENDING' });
      }
      return res.status(400).json({ success: false, error: customerAdvancesErrorMessage(rpc.error) });
    }

    // Comprobante de devolución/anulación (no bloquea la operación).
    const advance = rpc.data?.advance || {};
    const customer = await fetchOperationReceiptParty('customers', advance.customer_id, orgId);
    const advanceRate = refundRate;
    const afterBalance = parseMoney(advance.balance_usd);
    const receipt = await issueOperationReceipt({
      organizationId: orgId,
      type: isVoid ? 'ANULACION_ANTICIPO' : 'DEVOLUCION_ANTICIPO',
      sourceTable: 'customer_advance_movements',
      operationId: advance.id || null,
      party: {
        type: 'CLIENTE',
        id: advance.customer_id || null,
        name: customer.name,
        doc: customer.doc,
        phone: customer.phone,
        email: customer.email
      },
      docNumber: advance.advance_number || null,
      concept: isVoid ? 'Anulación de anticipo sin uso' : 'Devolución de saldo a favor del cliente',
      amountUsd: amount,
      amountVes: roundMoney(amount * advanceRate),
      exchangeRate: advanceRate,
      currency: 'USD',
      paymentMethod: 'Devolución a cuenta bancaria',
      reference: raw.reference || advance.reference || null,
      balanceBeforeUsd: Math.round((afterBalance + amount) * 100) / 100,
      balanceAfterUsd: afterBalance,
      issuedBy: res.locals.supabaseContext?.userEmail || 'Sistema',
      snapshot: {
        kind: isVoid ? 'ANULACION_ANTICIPO' : 'DEVOLUCION_ANTICIPO',
        operationDate: new Date().toISOString(),
        advance: { ...advance },
        bank_movement: rpc.data?.bank_movement || null
      }
    });

    return res.json({
      success: true,
      ...(rpc.data || {}),
      receipt: receipt.receipt,
      receiptWarning: receipt.warning || null
    });
  } catch (err: any) {
    if (sendRateUnavailable(res, err)) return;
    return res.status(200).json({ success: false, error: err?.message || 'Error devolviendo el anticipo.' });
  }
});

app.post('/api/customer-advances/:id/void', async (req, res: AuthenticatedResponse) => {
  try {
    const orgId = res.locals.supabaseContext!.organizationId;
    const { id } = req.params;
    const raw = req.body || {};

    // Anular = devolver el saldo disponible completo y marcar el anticipo como ANULADO.
    const current = await authenticatedSupabaseRestRequest(
      res,
      `customer_advances?id=eq.${encodeURIComponent(id)}&organization_id=eq.${encodeURIComponent(orgId)}&select=id,balance_usd,bank_account_id,applied_usd`
    );
    if (current.error) {
      if (isMissingCustomerAdvancesSchema(current.error)) {
        return res.status(409).json({ success: false, error: CUSTOMER_ADVANCES_MIGRATION_HINT, code: 'MIGRATION_PENDING' });
      }
      return res.status(400).json({ success: false, error: customerAdvancesErrorMessage(current.error) });
    }
    const currentAdvance = Array.isArray(current.data) ? current.data[0] : null;
    if (!currentAdvance) {
      return res.status(404).json({ success: false, error: 'El anticipo no existe.' });
    }
    if (Number(currentAdvance.applied_usd) > 0.005) {
      return res.status(400).json({ success: false, error: 'El anticipo tiene aplicaciones registradas. Debe reversarlas antes de anularlo.' });
    }
    const voidAmountUsd = parseMoney(currentAdvance.balance_usd);
    // La anulación devuelve dinero: se registra a la tasa vigente.
    const voidRate = resolveTransactionRate(raw.exchange_rate, orgId).rate;

    const rpc = await authenticatedSupabaseRestRequest(res, 'rpc/customer_advance_refund', {
      method: 'POST',
      body: {
        p_organization_id: orgId,
        p_advance_id: id,
        p_bank_account_id: raw.bank_account_id || currentAdvance.bank_account_id,
        p_amount_usd: voidAmountUsd,
        p_exchange_rate: voidRate,
        p_reference: raw.reference || null,
        p_notes: raw.notes || 'Anulación de anticipo sin uso',
        p_created_by: raw.created_by || res.locals.supabaseContext?.userEmail || 'Sistema',
        p_void: true
      }
    });

    if (rpc.error) {
      if (isMissingCustomerAdvancesSchema(rpc.error)) {
        return res.status(409).json({ success: false, error: CUSTOMER_ADVANCES_MIGRATION_HINT, code: 'MIGRATION_PENDING' });
      }
      return res.status(400).json({ success: false, error: customerAdvancesErrorMessage(rpc.error) });
    }

    // Comprobante de anulación (el saldo se devuelve completo).
    const advance = rpc.data?.advance || {};
    const customer = await fetchOperationReceiptParty('customers', advance.customer_id || currentAdvance.customer_id || null, orgId);
    const advanceRate = voidRate;
    const afterBalance = parseMoney(advance.balance_usd);
    const receipt = await issueOperationReceipt({
      organizationId: orgId,
      type: 'ANULACION_ANTICIPO',
      sourceTable: 'customer_advance_movements',
      operationId: advance.id || currentAdvance.id || null,
      party: {
        type: 'CLIENTE',
        id: advance.customer_id || currentAdvance.customer_id || null,
        name: customer.name,
        doc: customer.doc,
        phone: customer.phone,
        email: customer.email
      },
      docNumber: advance.advance_number || currentAdvance.advance_number || null,
      concept: 'Anulación de anticipo sin uso',
      amountUsd: voidAmountUsd,
      amountVes: roundMoney(voidAmountUsd * advanceRate),
      exchangeRate: advanceRate,
      currency: 'USD',
      paymentMethod: 'Devolución a cuenta bancaria',
      reference: raw.reference || advance.reference || currentAdvance.reference || null,
      balanceBeforeUsd: voidAmountUsd,
      balanceAfterUsd: Math.max(0, afterBalance),
      issuedBy: res.locals.supabaseContext?.userEmail || 'Sistema',
      snapshot: {
        kind: 'ANULACION_ANTICIPO',
        operationDate: new Date().toISOString(),
        advance: { ...advance },
        bank_movement: rpc.data?.bank_movement || null
      }
    });

    return res.json({
      success: true,
      ...(rpc.data || {}),
      receipt: receipt.receipt,
      receiptWarning: receipt.warning || null
    });
  } catch (err: any) {
    if (sendRateUnavailable(res, err)) return;
    return res.status(200).json({ success: false, error: err?.message || 'Error anulando el anticipo.' });
  }
});

app.get('/api/customer-advances/:id/movements', async (req, res: AuthenticatedResponse) => {
  try {
    const orgId = res.locals.supabaseContext!.organizationId;
    const { id } = req.params;
    const result = await authenticatedSupabaseRestRequest(
      res,
      `customer_advance_movements?advance_id=eq.${encodeURIComponent(id)}` +
        `&organization_id=eq.${encodeURIComponent(orgId)}` +
        '&select=*,accounts_receivable(doc_number,concept)' +
        '&order=created_at.asc'
    );
    if (result.error) {
      if (isMissingCustomerAdvancesSchema(result.error)) {
        return res.status(409).json({ success: false, error: CUSTOMER_ADVANCES_MIGRATION_HINT, code: 'MIGRATION_PENDING' });
      }
      return res.status(200).json({ success: false, error: result.error });
    }
    return res.json({ success: true, data: result.data || [] });
  } catch (err: any) {
    return res.status(200).json({ success: false, error: err?.message || 'Error consultando el historial del anticipo.' });
  }
});

// --- Perfil de negocio (Configuración -> Negocio): persiste en la tabla organizations ---
// (espejo local eliminado en Fase 6: la base de datos es la única fuente de verdad)

/** Convierte una fila de organizations al formato del perfil de negocio del cliente. */
function mapOrganizationToProfile(row: any) {
  if (!row) return null;
  return {
    organizationId: row.id || undefined,
    slug: row.slug || (row.name ? buildSlugFromName(row.name) : undefined),
    businessName: row.name || '',
    slogan: row.slogan || '',
    rif: row.rif || '',
    email: row.email || '',
    address: row.address || '',
    phone: row.phone || '',
    whatsapp: row.whatsapp || '',
    logo: row.logo || null,
    favicon: row.favicon || null
  };
}

function isValidBusinessAssetUrl(value: unknown): boolean {
  if (value === null || value === undefined || value === '') return true;
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (/^https?:\/\/[^\s]+$/i.test(trimmed)) return true;
  if (trimmed.startsWith('/api/public/tenant-assets/')) return true;
  if (/^data:image\/(png|jpeg|jpg|webp|x-icon|vnd\.microsoft\.icon|svg\+xml);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) {
    return trimmed.length <= 3 * 1024 * 1024;
  }
  return false;
}

app.post('/api/business-profile/upload', async (req, res: AuthenticatedResponse) => {
  try {
    const orgId = res.locals.supabaseContext!.organizationId;
    if (!orgId || !/^[a-zA-Z0-9_-]{2,64}$/.test(orgId)) {
      return res.status(400).json({ success: false, error: 'Organización activa inválida.' });
    }

    const kind = req.body?.kind === 'favicon' ? 'favicon' : req.body?.kind === 'logo' ? 'logo' : null;
    const mimeType = String(req.body?.mimeType || '').trim().toLowerCase();
    const rawBase64 = String(req.body?.dataBase64 || '').trim();

    if (!kind) {
      return res.status(400).json({ success: false, error: 'Tipo de recurso inválido (logo o favicon).' });
    }

    const rule = ALLOWED_ASSET_MIME[mimeType];
    if (!rule || (kind === 'logo' && rule.allowFaviconOnly)) {
      return res.status(400).json({
        success: false,
        error: kind === 'logo'
          ? 'El logo debe ser una imagen PNG, JPG o WEBP.'
          : 'El favicon debe ser PNG, JPG, ICO, SVG o WEBP.'
      });
    }

    const cleanBase64 = rawBase64.replace(/^data:[^;]+;base64,/, '');
    if (!cleanBase64 || !/^[A-Za-z0-9+/=\r\n]+$/.test(cleanBase64)) {
      return res.status(400).json({ success: false, error: 'Contenido de imagen inválido.' });
    }

    const buffer = Buffer.from(cleanBase64, 'base64');
    const maxBytes = kind === 'favicon' ? 512 * 1024 : rule.maxBytes;
    if (buffer.length === 0 || buffer.length > maxBytes) {
      const maxLabel = kind === 'favicon' ? '512 KB' : '2 MB';
      return res.status(400).json({
        success: false,
        error: `El archivo excede el tamaño máximo permitido (${maxLabel}).`
      });
    }

    const fileName = `${kind}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${rule.ext}`;
    const storagePath = `${orgId}/${fileName}`;

    // 1. Intentar subir al bucket de almacenamiento asociado al tenant (Supabase Storage)
    if (isSupabaseConfigured && SUPABASE_SERVICE_ROLE_KEY) {
      try {
        let uploadRes = await supabaseServer.storage
          .from(TENANT_ASSETS_BUCKET)
          .upload(storagePath, buffer, { contentType: mimeType, upsert: true });

        if (uploadRes.error && /not found|bucket/i.test(uploadRes.error.message || '')) {
          await supabaseServer.storage.createBucket(TENANT_ASSETS_BUCKET, {
            public: true,
            fileSizeLimit: 2 * 1024 * 1024
          });
          uploadRes = await supabaseServer.storage
            .from(TENANT_ASSETS_BUCKET)
            .upload(storagePath, buffer, { contentType: mimeType, upsert: true });
        }

        if (!uploadRes.error) {
          const publicUrlRes = supabaseServer.storage.from(TENANT_ASSETS_BUCKET).getPublicUrl(storagePath);
          const publicUrl = publicUrlRes?.data?.publicUrl;
          if (publicUrl) {
            return res.json({ success: true, data: { url: publicUrl, storage: 'supabase' } });
          }
        }
      } catch (storageErr) {
        console.warn('Aviso subiendo recurso a Supabase Storage, usando respaldo local:', storageErr);
      }
    }

    // 2. Respaldo seguro en disco por tenant si Storage no está habilitado
    const baseDir = path.resolve(TENANT_ASSETS_DIR);
    const tenantDir = path.resolve(baseDir, orgId);
    const resolvedFile = path.resolve(tenantDir, fileName);
    if (!resolvedFile.startsWith(baseDir + path.sep)) {
      return res.status(403).json({ success: false, error: 'Ruta de almacenamiento inválida.' });
    }
    fs.mkdirSync(tenantDir, { recursive: true });
    fs.writeFileSync(resolvedFile, buffer);

    const localPublicUrl = `/api/public/tenant-assets/${encodeURIComponent(orgId)}/${encodeURIComponent(fileName)}`;
    return res.json({ success: true, data: { url: localPublicUrl, storage: 'local' } });
  } catch (err) {
    return res.status(500).json({
      success: false,
      error: err instanceof Error ? err.message : 'Error subiendo la imagen del negocio.'
    });
  }
});

app.get('/api/business-profile', async (_req, res: AuthenticatedResponse) => {
  try {
    const orgId = res.locals.supabaseContext!.organizationId;

    // 1. Select completo (requiere la migración 0026 con las columnas extra)
    const full = await authenticatedSupabaseRestRequest(res, `organizations?id=eq.${encodeURIComponent(orgId)}&limit=1`);
    if (!full.error && Array.isArray(full.data) && full.data.length > 0) {
      const row = full.data[0];
      return res.json({
        success: true,
        data: mapOrganizationToProfile(row),
        completeSchema: Object.prototype.hasOwnProperty.call(row || {}, 'logo')
      });
    }

    // 2. Respaldo: esquema base (migración 0026 no aplicada aún)
    const core = await authenticatedSupabaseRestRequest(
      res,
      `organizations?id=eq.${encodeURIComponent(orgId)}&select=id,name,rif,phone,address&limit=1`
    );
    if (!core.error && Array.isArray(core.data) && core.data.length > 0) {
      const row = core.data[0];
      return res.json({
        success: true,
        data: mapOrganizationToProfile({ ...row, slogan: null, email: null, whatsapp: null, logo: null, favicon: null }),
        completeSchema: false
      });
    }

    // 3. Sin datos en la base: devolver 404 para que el frontend muestre estado vacio.
    return res.status(404).json({ success: false, error: 'No se encontró la organización del contexto.' });
  } catch (err) {
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Error al leer el perfil de negocio.' });
  }
});

app.put('/api/business-profile', async (req, res: AuthenticatedResponse) => {
  try {
    const orgId = res.locals.supabaseContext!.organizationId;
    const raw = req.body || {};
    const businessName = String(raw.businessName ?? raw.name ?? '').trim();
    const rif = String(raw.rif ?? '').trim().toUpperCase();
    const email = String(raw.email ?? '').trim();
    const address = String(raw.address ?? '').trim();
    const phone = String(raw.phone ?? '').trim();
    const whatsapp = String(raw.whatsapp ?? '').trim();
    const slogan = String(raw.slogan ?? '').trim();
    const logo = raw.logo ? String(raw.logo).trim() : null;
    const favicon = raw.favicon ? String(raw.favicon).trim() : null;

    if (!businessName || businessName.length < 2) {
      return res.status(400).json({ success: false, error: 'El nombre del negocio es obligatorio.' });
    }
    if (!rif || !/^[JVGPE]-?\d{7,9}(-\d)?$/i.test(rif)) {
      return res.status(400).json({ success: false, error: 'El RIF debe tener un formato fiscal válido (ej. J-00000000-1).' });
    }
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ success: false, error: 'Ingresa un correo electrónico válido.' });
    }
    if (!address || address.length < 3) {
      return res.status(400).json({ success: false, error: 'La dirección fiscal es obligatoria.' });
    }
    if (!phone || phone.replace(/\D/g, '').length < 7) {
      return res.status(400).json({ success: false, error: 'Ingresa un número de teléfono válido.' });
    }
    if (whatsapp && whatsapp.replace(/\D/g, '').length < 7) {
      return res.status(400).json({ success: false, error: 'El número de WhatsApp no es válido.' });
    }
    if (!isValidBusinessAssetUrl(logo) || !isValidBusinessAssetUrl(favicon)) {
      return res.status(400).json({ success: false, error: 'La URL del logo o favicon no es válida.' });
    }

    const fullPayload = {
      name: businessName,
      slogan,
      rif,
      email,
      address,
      phone,
      whatsapp,
      logo,
      favicon
    };

    const headers = { Prefer: 'return=representation' };
    const result = await authenticatedSupabaseRestRequest(res, `organizations?id=eq.${encodeURIComponent(orgId)}`, {
      method: 'PATCH',
      headers,
      body: fullPayload
    });
    let savedFields = ['businessName', 'slogan', 'rif', 'email', 'address', 'phone', 'whatsapp', 'logo', 'favicon'];
    let warnings: string[] = [];

    if (result.error) {
      // La migración 0026 no está aplicada: persistir únicamente las columnas base.
      const coreResult = await authenticatedSupabaseRestRequest(res, `organizations?id=eq.${encodeURIComponent(orgId)}`, {
        method: 'PATCH',
        headers,
        body: {
          name: fullPayload.name,
          rif: fullPayload.rif,
          phone: fullPayload.phone,
          address: fullPayload.address
        }
      });
      if (coreResult.error) {
        return res.status(502).json({ success: false, error: coreResult.error || 'Error al guardar en la base de datos.' });
      }
      savedFields = ['businessName', 'rif', 'address', 'phone'];
      warnings = ['Migración 0026 pendiente: algunos campos extendidos requieren aplicar las columnas nuevas en organizations.'];
      const createdRow = Array.isArray(coreResult.data) && coreResult.data.length > 0
        ? coreResult.data[0]
        : { id: orgId, ...fullPayload };
      return res.json({ success: true, data: mapOrganizationToProfile(createdRow), savedFields, warnings });
    }

    const createdRow = Array.isArray(result.data) && result.data.length > 0 ? result.data[0] : { id: orgId, ...fullPayload };
    return res.json({ success: true, data: mapOrganizationToProfile(createdRow), savedFields, warnings });
  } catch (err) {
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Error al guardar el perfil de negocio.' });
  }
});

// ---------------------------------------------------------------------------
// PRINT SETTINGS (formato de ticket, cajon monedero, encabezado/pie)
// ---------------------------------------------------------------------------
const PRINT_SETTINGS_MIRROR_FILE = path.resolve(DATA_DIR, 'print_settings.json');

function loadPersistedPrintSettings(): any {
  try {
    if (fs.existsSync(PRINT_SETTINGS_MIRROR_FILE)) {
      const raw = fs.readFileSync(PRINT_SETTINGS_MIRROR_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch {}
  return null;
}

function savePersistedPrintSettings(row: any) {
  try {
    if (!fs.existsSync(path.dirname(PRINT_SETTINGS_MIRROR_FILE))) {
      fs.mkdirSync(path.dirname(PRINT_SETTINGS_MIRROR_FILE), { recursive: true });
    }
    fs.writeFileSync(PRINT_SETTINGS_MIRROR_FILE, JSON.stringify(row, null, 2), 'utf-8');
  } catch (e) {
    console.warn('No se pudo persistir print_settings localmente:', e);
  }
}

app.get('/api/print-settings', async (_req, res: AuthenticatedResponse) => {
  try {
    const orgId = res.locals.supabaseContext!.organizationId;
    const result = await supabaseServiceRestRequest(`print_settings?organization_id=eq.${encodeURIComponent(orgId)}&limit=1`);
    if (!result.error && Array.isArray(result.data) && result.data.length > 0) {
      const row = result.data[0];
      savePersistedPrintSettings(row);
      return res.json({ success: true, data: {
        defaultFormat: row.default_format || 'ticket80',
        cashDrawerTrigger: row.cash_drawer_trigger !== false,
        headerMessage: row.header_message || '',
        footerMessage: row.footer_message || ''
      }});
    }
    const local = loadPersistedPrintSettings();
    if (local) {
      return res.json({ success: true, data: {
        defaultFormat: local.default_format || local.defaultFormat || 'ticket80',
        cashDrawerTrigger: local.cash_drawer_trigger !== false && local.cashDrawerTrigger !== false,
        headerMessage: local.header_message || local.headerMessage || '',
        footerMessage: local.footer_message || local.footerMessage || ''
      }});
    }
    return res.json({ success: true, data: {
      defaultFormat: 'ticket80',
      cashDrawerTrigger: true,
      headerMessage: '',
      footerMessage: ''
    }});
  } catch (err) {
    const local = loadPersistedPrintSettings();
    if (local) {
      return res.json({ success: true, data: {
        defaultFormat: local.default_format || local.defaultFormat || 'ticket80',
        cashDrawerTrigger: local.cash_drawer_trigger !== false && local.cashDrawerTrigger !== false,
        headerMessage: local.header_message || local.headerMessage || '',
        footerMessage: local.footer_message || local.footerMessage || ''
      }});
    }
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Error al leer configuración de impresión.' });
  }
});

app.put('/api/print-settings', async (req, res: AuthenticatedResponse) => {
  try {
    const orgId = res.locals.supabaseContext!.organizationId;
    const raw = req.body || {};
    const payload = {
      organization_id: orgId,
      default_format: String(raw.defaultFormat ?? raw.default_format ?? 'ticket80'),
      cash_drawer_trigger: raw.cashDrawerTrigger !== false && raw.cash_drawer_trigger !== false,
      header_message: String(raw.headerMessage ?? raw.header_message ?? ''),
      footer_message: String(raw.footerMessage ?? raw.footer_message ?? ''),
      updated_at: new Date().toISOString()
    };

    let result = await supabaseServiceRestRequest(`print_settings?organization_id=eq.${encodeURIComponent(orgId)}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: payload
    });
    if (result.error || !result.data || (Array.isArray(result.data) && result.data.length === 0)) {
      result = await supabaseServiceRestRequest('print_settings', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: payload
      });
    }

    if (result.error) {
      savePersistedPrintSettings(payload);
      return res.status(502).json({ success: false, error: result.error });
    }

    const row = Array.isArray(result.data) ? result.data[0] : result.data;
    savePersistedPrintSettings(row || payload);
    return res.json({ success: true, data: {
      defaultFormat: (row?.default_format) || payload.default_format,
      cashDrawerTrigger: (row?.cash_drawer_trigger) !== false,
      headerMessage: row?.header_message || payload.header_message,
      footerMessage: row?.footer_message || payload.footer_message
    }});
  } catch (err) {
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Error al guardar configuración de impresión.' });
  }
});

async function fetchReconciledAccountsPayable(orgId: string): Promise<any[]> {
  let dbItems: any[] = [];

  try {
    const result = await supabaseRestRequest(
      `accounts_payable?select=*,payable_payments(*),suppliers(id,name,doc_number,phone,email,contact_person)&organization_id=eq.${encodeURIComponent(orgId)}&order=created_at.desc`
    );

    if (!result.error && Array.isArray(result.data)) {
      dbItems = result.data;
    } else {
      const simpleResult = await supabaseRestRequest(`accounts_payable?select=*,payable_payments(*)&organization_id=eq.${encodeURIComponent(orgId)}&order=created_at.desc`);
      if (!simpleResult.error && Array.isArray(simpleResult.data)) {
        dbItems = simpleResult.data;
      } else {
        const fallbackResult = await supabaseRestRequest(`accounts_payable?select=*&organization_id=eq.${encodeURIComponent(orgId)}&order=created_at.desc`);
        if (!fallbackResult.error && Array.isArray(fallbackResult.data)) {
          dbItems = fallbackResult.data;
        }
      }
    }

    // payable_payments no tiene organization_id: se consulta solo por las
    // cuentas por pagar de la organización activa.
    const payableIds = dbItems.map((r: any) => r.id).filter(Boolean);
    let directPaymentsRes: { error?: string; data?: any } = { data: [] };
    if (payableIds.length > 0) {
      const payableFilter = payableIds
        .map((pid: any) => `"${String(pid).replace(/"/g, '')}"`)
        .join(',');
      directPaymentsRes = await supabaseRestRequest(
        `payable_payments?payable_id=in.(${payableFilter})&order=payment_date.desc`
      );
    }
    const directPaymentsMap = new Map<string, any[]>();
    if (!directPaymentsRes.error && Array.isArray(directPaymentsRes.data)) {
      for (const p of directPaymentsRes.data) {
        if (p.payable_id) {
          const arr = directPaymentsMap.get(p.payable_id) || [];
          arr.push(p);
          directPaymentsMap.set(p.payable_id, arr);
        }
      }
    }

    for (const item of dbItems) {
      if ((!item.payable_payments || item.payable_payments.length === 0) && directPaymentsMap.has(item.id)) {
        item.payable_payments = directPaymentsMap.get(item.id);
      }
    }
  } catch (sbErr) {
    console.warn('Aviso consultando accounts_payable en Supabase:', sbErr);
  }

  const localItems = loadPersistedPayables(orgId);
  const map = new Map<string, any>();
  for (const p of localItems) {
    if (p.id) map.set(p.id, p);
  }
  for (const p of dbItems) {
    if (p.id) {
      const local = map.get(p.id) || {};
      const localPays = Array.isArray(local.payable_payments) ? local.payable_payments : [];
      const remotePays = Array.isArray(p.payable_payments) ? p.payable_payments : [];
      const payMap = new Map<string, any>();
      for (const pay of localPays) {
        const k = pay.id || `${pay.payment_date || pay.date}-${pay.amount_usd || pay.amount}`;
        payMap.set(k, pay);
      }
      for (const pay of remotePays) {
        const k = pay.id || `${pay.payment_date || pay.date}-${pay.amount_usd || pay.amount}`;
        payMap.set(k, pay);
      }
      const mergedBalance = (() => {
        const remoteBal = Number(p.balance_usd);
        const localBal = Number(local.balance_usd);
        const st = String(p.status || local.status || '').toUpperCase();
        if (remoteBal > 0) return remoteBal;
        if (localBal > 0 && st !== 'PAGADO' && st !== 'PAGADA') return localBal;
        return remoteBal;
      })();
      map.set(p.id, { ...local, ...p, balance_usd: mergedBalance, payable_payments: Array.from(payMap.values()) });
    }
  }

  const orgRateForRepair = await getOrgCertifiedRate(orgId);
  for (const [id, item] of map.entries()) {
    const tot = Number(item.total_usd) || 0;
    const bal = Number(item.balance_usd != null ? item.balance_usd : tot);
    const paidDiff = roundMoney(Math.max(0, tot - bal));
    const pays = Array.isArray(item.payable_payments) ? item.payable_payments : [];
    const currentSum = pays.reduce((s: number, p: any) => s + (Number(p.amount_usd || p.amount) || 0), 0);
    const st = String(item.status || '').toUpperCase();
    if (st !== 'PAGADO' && st !== 'PAGADA' && Number(item.balance_usd) === 0 && tot > 0) {
      item.balance_usd = Math.max(0, roundMoney(tot - currentSum));
    }
    if (paidDiff > currentSum + 0.01) {
      const missing = roundMoney(paidDiff - currentSum);
      // Sin tasa histórica se usa la tasa vigente de la organización; nunca una tasa inventada.
      const repairRate = Number(item.exchange_rate) || orgRateForRepair || 0;
      pays.unshift({
        id: `abono-pay-${id}`,
        payable_id: id,
        amount_usd: missing,
        amount_ves: roundMoney(missing * repairRate),
        exchange_rate: repairRate,
        payment_method: 'Abono registrado',
        reference: 'ABONO',
        payment_date: item.updated_at || item.created_at || new Date().toISOString()
      });
      item.payable_payments = pays;
    }
  }

  return Array.from(map.values());
}

app.get('/api/accounts-payable', async (_req, res: AuthenticatedResponse) => {
  try {
    const orgId = res.locals.supabaseContext!.organizationId;
    const data = await fetchReconciledAccountsPayable(orgId);
    return res.json({ success: true, data });
  } catch {
    return res.status(200).json({ success: true, data: loadPersistedPayables() });
  }
});

// ---------------------------------------------------------------------------
// RESUMEN OPERATIVO AGREGADO: consolida en una sola petición paralela todas
// las métricas del Dashboard (antes requería 8 peticiones + 2 repetidas en serie).
// ---------------------------------------------------------------------------
app.get('/api/dashboard/summary', async (req, res: AuthenticatedResponse) => {
  try {
    const orgId = res.locals.supabaseContext!.organizationId;
    // La tasa vigente la determina el servidor; no se acepta la del cliente.
    const activeRate = (await getOrgCertifiedRate(orgId)) || 0;

    // 1) Ventas de la organización primero: sus ids delimitan los renglones (sale_items
    //    no tiene columna organization_id, sin este filtro el top vendidos era global).
    const salesRes = await authenticatedSupabaseRestRequest(
      res,
      `sales?organization_id=eq.${encodeURIComponent(orgId)}&select=id,total_usd,status,created_at&order=created_at.desc&limit=200`
    ).catch(() => ({ error: 'err', data: null }));
    const orgSaleIds: string[] = (!salesRes.error && Array.isArray(salesRes.data))
      ? salesRes.data
          .filter((s: any) => s?.id && (!s.status || s.status === 'COMPLETADA'))
          .map((s: any) => String(s.id))
      : [];

    const [productsRes, saleItemsRes, expensesRes, allReceivables, allPayables] = await Promise.all([
      (res.locals?.supabaseContext
        ? authenticatedSupabaseRestRequest(res, 'products?select=id,sku,name,stock,min_stock,cost_usd,price_usd&order=name.asc')
        : supabaseRestRequest('products?select=id,sku,name,stock,min_stock,cost_usd,price_usd&organization_id=eq.00000000-0000-0000-0000-000000000001&order=name.asc')
      ).catch(() => ({ error: 'err', data: null })),
      orgSaleIds.length > 0
        ? authenticatedSupabaseRestRequest(
            res,
            `sale_items?select=sale_id,sku,name,quantity&sale_id=in.(${orgSaleIds.join(',')})&limit=2000`
          ).catch(() => ({ error: 'err', data: null }))
        : Promise.resolve({ error: null, data: [] as any[] }),
      authenticatedSupabaseRestRequest(
        res,
        `expenses?organization_id=eq.${encodeURIComponent(orgId)}&select=amount,currency,exchange_rate,created_at,due_date,status,name,category`
      ).catch(() => ({ error: 'err', data: null })),
      fetchReconciledAccountsReceivable(orgId).catch(() => []),
      fetchReconciledAccountsPayable(orgId).catch(() => [])
    ]);

    // Catálogo: solo lo que responda Supabase. Si la consulta falla se usa
    // lista vacía, nunca un catálogo inventado (el usuario vería productos
    // que no existen en su organización).
    const rawProducts = (!productsRes.error && Array.isArray(productsRes.data))
      ? productsRes.data
      : [];
    const prodDedup = new Map<string, any>();
    for (const p of rawProducts) {
      if (p?.sku && !prodDedup.has(p.sku)) prodDedup.set(p.sku, p);
    }
    const productList = Array.from(prodDedup.values());

    const allSales = (!salesRes.error && Array.isArray(salesRes.data))
      ? salesRes.data
      : [];
    const sales = allSales.filter((s: any) => !s.status || s.status === 'COMPLETADA');
    const saleItems = (!saleItemsRes.error && Array.isArray(saleItemsRes.data)) ? saleItemsRes.data : [];
    const expenses = (!expensesRes.error && Array.isArray(expensesRes.data))
      ? expensesRes.data
      : [];

    const productCostMap = new Map<string, number>();
    const productMap = new Map<string, any>();
    for (const p of productList) {
      if (p.sku) productCostMap.set(p.sku, Number(p.cost_usd) || 0);
      if (p.id) productMap.set(p.id, p);
    }

    const costBySale = new Map<string, number>();
    const productSales = new Map<string, number>();
    for (const it of saleItems) {
      const qty = Number(it.quantity) || 0;
      if (it.sale_id) {
        const unitCost = (it.sku ? productCostMap.get(it.sku) : 0) || 0;
        const itemTotalCost = unitCost * (qty || 1);
        costBySale.set(it.sale_id, (costBySale.get(it.sale_id) || 0) + itemTotalCost);
      }
      if (qty > 0) {
        const prodName = it.name || (it.sku ? productMap.get(it.sku)?.name : null) || it.sku || 'Producto';
        productSales.set(prodName, (productSales.get(prodName) || 0) + qty);
      }
    }

    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const limit21Days = new Date(today.getTime() + 21 * 86400000);
    limit21Days.setHours(23, 59, 59, 999);
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth();
    const sevenDaysAgo = new Date(today.getTime() - 6 * 86400000);

    // Ventas de los últimos 7 días para la KPI principal.
    let totalSalesUsd = 0;
    // Ventas, costo y gastos del mes en curso para la utilidad mensual.
    let monthlySalesUsd = 0;
    let totalCostUsd = 0;
    for (const s of sales) {
      const amount = Number(s.total_usd) || 0;
      const created = s.created_at ? new Date(s.created_at) : null;
      const isValidDate = created && !isNaN(created.getTime());
      if (!isValidDate || created >= sevenDaysAgo) totalSalesUsd += amount;
      if (isValidDate && created.getFullYear() === currentYear && created.getMonth() === currentMonth) {
        monthlySalesUsd += amount;
        // Solo se usa el costo real de sale_items; si no hay detalle de costo
        // se asume 0 en lugar de inventar un margen fijo.
        totalCostUsd += costBySale.get(s.id) || 0;
      }
    }

    let totalExpensesUsd = 0;
    for (const e of expenses) {
      const amt = Number(e.amount) || 0;
      const rate = Number(e.exchange_rate) || activeRate || 0;
      const expenseUsd = e.currency === 'VES' && rate > 0 ? amt / rate : amt;
      const rawDate = e.created_at || e.due_date;
      const expenseDate = rawDate ? new Date(rawDate) : null;
      const inMonth = !expenseDate || isNaN(expenseDate.getTime())
        || (expenseDate.getFullYear() === currentYear && expenseDate.getMonth() === currentMonth);
      if (inMonth) totalExpensesUsd += expenseUsd;
    }

    const utilidadNeta = Math.round(((monthlySalesUsd - totalCostUsd) - totalExpensesUsd) * 100) / 100;

    const topProducts = Array.from(productSales.entries())
      .map(([name, totalQuantity]) => ({ name, totalQuantity }))
      .sort((a, b) => b.totalQuantity - a.totalQuantity)
      .slice(0, 5);

    const lowStockProductsList = productList
      .filter((p) => Number(p.stock) <= Number(p.min_stock))
      .sort((a, b) => Number(a.stock) - Number(b.stock))
      .slice(0, 5);

    /**
     * CxC/CxP que entran en el resumen: vencidas (siguen pendientes),
     * próximas 21 días o del mes en curso. Antes las vencidas quedaban
     * fuera y el dashboard no reportaba deudas reales.
     */
    const isDueSoonOrThisMonth = (item: any): boolean => {
      const st = String(item.status || '').toUpperCase();
      if (st === 'PAGADO' || st === 'PAGADA') return false;
      const rawDate = item.due_date || item.dueDate;
      if (!rawDate) {
        const created = item.created_at ? new Date(item.created_at) : null;
        if (created && !isNaN(created.getTime())) {
          return created.getFullYear() === currentYear && created.getMonth() === currentMonth;
        }
        return true;
      }
      const dueDate = new Date(rawDate);
      if (isNaN(dueDate.getTime())) return true;
      if (dueDate < today) return true; // vencida: sigue siendo obligación
      const isUpcoming21Days = dueDate <= limit21Days;
      const isThisMonth = dueDate.getFullYear() === currentYear && dueDate.getMonth() === currentMonth;
      return isUpcoming21Days || isThisMonth;
    };

    const filteredReceivables = (allReceivables || []).filter(isDueSoonOrThisMonth);
    const receivableDue = filteredReceivables.reduce(
      (acc: number, c: any) => acc + Math.max(0, Number(c.balance_usd ?? c.remaining_amount ?? 0)),
      0
    );

    const filteredPayables = (allPayables || []).filter(isDueSoonOrThisMonth);

    // Los gastos pendientes también son compromisos de pago: se suman a la
    // misma tarjeta cuando vencen en 21 días o menos (o ya vencieron).
    const pendingExpenses = expenses
      .filter((e: any) => isDueSoonOrThisMonth(e))
      .map((e: any) => {
        const rate = Number(e.exchange_rate) || activeRate || 1;
        const amountUsd = String(e.currency || 'USD').toUpperCase() === 'VES'
          ? roundMoney((Number(e.amount) || 0) / rate)
          : roundMoney(Number(e.amount) || 0);
        return {
          id: e.id,
          kind: 'GASTO',
          supplier_name: e.name || 'Gasto',
          doc_number: e.category || null,
          balance_usd: amountUsd,
          due_date: e.due_date || null,
          status: e.status || 'PENDIENTE'
        };
      });

    const payableEntries = [
      ...filteredPayables.map((p: any) => ({
        id: p.id,
        kind: 'CXP',
        supplier_name: p.supplier_name || p.suppliers?.name || p.name || 'Proveedor',
        doc_number: p.doc_number || null,
        balance_usd: Math.max(0, Number(p.balance_usd ?? p.remaining_amount ?? 0)),
        due_date: p.due_date || null,
        status: p.status || null
      })),
      ...pendingExpenses
    ].sort((a: any, b: any) => {
      const da = a.due_date ? new Date(a.due_date).getTime() : Number.MAX_SAFE_INTEGER;
      const db = b.due_date ? new Date(b.due_date).getTime() : Number.MAX_SAFE_INTEGER;
      return da - db;
    });

    const payableDue = payableEntries.reduce((acc: number, p: any) => acc + p.balance_usd, 0);

    return res.json({
      success: true,
      data: {
        salesUsd: totalSalesUsd,
        monthlyProfit: utilidadNeta,
        receivableDueUsd: Math.round(receivableDue * 100) / 100,
        receivableDueCount: filteredReceivables.length,
        receivables: filteredReceivables.slice(0, 10),
        payableDueUsd: Math.round(payableDue * 100) / 100,
        payableDueCount: payableEntries.length,
        payables: payableEntries.slice(0, 10),
        stockUnits: productList.reduce((acc, p) => acc + Number(p.stock || 0), 0),
        lowStockProductsCount: productList.filter((p) => Number(p.stock) <= Number(p.min_stock)).length,
        topProducts,
        lowStockProductsList
      }
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Error calculando resumen operativo.' });
  }
});

app.post('/api/accounts-payable', async (req, res: AuthenticatedResponse) => {
  try {
    const orgId = res.locals.supabaseContext!.organizationId;
    const raw = req.body || {};
    const newId = (raw.id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw.id))
      ? raw.id
      : (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'pay-1000-4000-8000-' + Date.now().toString().slice(-12).padStart(12, '0'));

    const totalUsd = Number(raw.total_usd ?? raw.totalUSD ?? 0) || 0;
    const initialPaymentUsd = Math.max(0, Number(raw.initial_usd || raw.initialPaymentUsd || 0));
    const calculatedBalance = Math.max(0, Math.round((totalUsd - initialPaymentUsd) * 100) / 100);
    const calculatedStatus = calculatedBalance <= 0 && totalUsd > 0
      ? 'PAGADO'
      : (initialPaymentUsd > 0 ? 'PARCIAL' : (raw.status || 'PENDIENTE'));

    let finalSupplierId = raw.supplier_id || raw.supplierId || null;
    const finalSupplierName = (raw.supplier_name || raw.supplierName || 'Proveedor').trim();
    const finalSupplierDoc = (raw.supplier_doc || raw.supplierDoc || '').trim().toUpperCase();

    // 1. Verificar primero si ya existe un proveedor con ese ID, RIF o Nombre
    const currentSuppliers = loadPersistedSuppliers(orgId);
    const existingSupplier = findExistingSupplier(currentSuppliers, {
      id: finalSupplierId,
      doc_number: finalSupplierDoc,
      name: finalSupplierName
    });

    if (existingSupplier) {
      finalSupplierId = existingSupplier.supplier.id;
    } else if (raw.create_new_supplier || raw.save_supplier || raw.save_supplier_data) {
      // Solo crear si realmente NO existe
      const generatedSupplierId = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'b1c2d3e4-3333-4000-8000-' + Date.now().toString().slice(-12).padStart(12, '0');
      const supplierRecord = {
        id: generatedSupplierId,
        organization_id: orgId,
        code: getNextSupplierCode(currentSuppliers),
        name: finalSupplierName,
        doc_type: raw.supplier_doc_type || 'RIF (J / G / V)',
        doc_number: finalSupplierDoc,
        contact_person: (raw.supplier_contact || raw.contact_person || '').trim(),
        phone: (raw.supplier_phone || raw.phone || '').trim(),
        email: (raw.supplier_email || raw.email || '').trim(),
        address: (raw.supplier_address || raw.address || '').trim(),
        category: raw.supplier_category || 'Proveedor comercial',
        balance_usd: 0,
        status: 'Activo',
        created_at: new Date().toISOString()
      };

      const saved = savePersistedSupplier(supplierRecord);
      finalSupplierId = saved.id || generatedSupplierId;

      try {
        const supRes = await supabaseRestRequest('suppliers', {
          method: 'POST',
          headers: { Prefer: 'return=representation' },
          body: supplierRecord
        });
        if (!supRes.error && supRes.data) {
          const createdSup = Array.isArray(supRes.data) ? supRes.data[0] : supRes.data;
          finalSupplierId = createdSup.id || finalSupplierId;
          savePersistedSupplier({ ...supplierRecord, ...createdSup });
        }
      } catch (supErr) {
        console.warn('Aviso guardando proveedor en Supabase:', supErr);
      }
    }

    // Tasa del compromiso resuelta en el servidor (nunca 1 ni una tasa vieja).
    const payableRate = resolveTransactionRate(raw.exchange_rate, orgId).rate;

    const record = {
      ...raw,
      id: newId,
      organization_id: orgId,
      supplier_id: finalSupplierId,
      supplier_name: finalSupplierName,
      supplier_doc: finalSupplierDoc,
      doc_number: (raw.doc_number || raw.docNumber || '').trim(),
      concept: (raw.concept || 'Compra o compromiso comercial').trim(),
      description: raw.description?.trim() || null,
      origin: raw.origin || 'Compra Interna',
      exchange_rate: payableRate,
      total_usd: totalUsd,
      balance_usd: calculatedBalance,
      status: calculatedStatus,
      due_date: raw.due_date || raw.dueDate || null,
      created_at: raw.created_at || new Date().toISOString(),
      payable_payments: []
    };

    // Procesar abono inicial si fue indicado
    let initialPaymentRecord: any = null;
    if (initialPaymentUsd > 0) {
      const initialAmounts = computePaymentAmounts(initialPaymentUsd, payableRate);
      initialPaymentRecord = {
        id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'pay-init-' + Date.now(),
        payable_id: newId,
        bank_account_id: raw.bank_account_id || raw.bankAccountId || null,
        amount_usd: initialAmounts.amountUsd,
        amount_ves: initialAmounts.amountVes,
        exchange_rate: initialAmounts.rate,
        payment_method: raw.initial_payment_method || raw.payment_method || 'Abono inicial',
        reference: raw.initial_reference || raw.reference || 'ABONO-INICIAL',
        payment_date: new Date().toISOString()
      };
      (record.payable_payments as any[]).push(initialPaymentRecord);
    }

    savePersistedPayable(record);

    // Descontar el abono inicial del saldo del banco seleccionado y registrar
    // el egreso (misma mecánica que el abono de CxC en /api/accounts-receivable/:id/payments).
    if (initialPaymentRecord && initialPaymentRecord.bank_account_id) {
      try {
        const accListRes = await authenticatedSupabaseRestRequest(res, 'bank_accounts?select=*');
        const accountsList: any[] = (!accListRes.error && Array.isArray(accListRes.data)) ? accListRes.data : [];
        const bAcc = accountsList.find((a: any) => a.id === initialPaymentRecord.bank_account_id);

        if (bAcc) {
          // El descuento se expresa en la moneda real de la cuenta usando la tasa vigente.
          const debitAmt = computeBankAmountForCurrency(
            initialPaymentRecord.amount_usd,
            payableRate,
            bAcc.currency
          ).amount;
          const refMatch = initialPaymentRecord.reference || `ABONO-INIT-${Date.now().toString().slice(-6)}`;
          const concept = `Abono inicial a proveedor - ${finalSupplierName} (${record.doc_number || newId})`;
          let bankMoved = false;
          try {
            const rpcBody = {
              p_bank_account_id: bAcc.id,
              p_type: 'SALIDA',
              p_amount: debitAmt,
              p_rate: payableRate,
              p_concept: concept,
              p_reference: refMatch,
              p_commission: 0,
              p_commission_type: 'Fija'
            };
            const rpcRes = await callAtomicBankRpc(
              res,
              'rpc/record_bank_movement_v2',
              rpcBody,
              'rpc/record_bank_movement',
              rpcBody
            );
            bankMoved = !rpcRes.error && Boolean(rpcRes.data);
          } catch {
            bankMoved = false;
          }
          if (!bankMoved) {
            const newBal = roundMoney((Number(bAcc.balance) || 0) - debitAmt);
            await authenticatedSupabaseRestRequest(res, `bank_accounts?id=eq.${encodeURIComponent(bAcc.id)}`, {
              method: 'PATCH',
              headers: { 'Prefer': 'return=representation' },
              body: { balance: newBal }
            });
            try {
              savePersistedBankAccount({ ...bAcc, balance: newBal });
            } catch {}
            const mov = {
              id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'mov-out-' + Date.now(),
              organization_id: bAcc.organization_id || orgId,
              bank_account_id: bAcc.id,
              type: 'SALIDA',
              concept,
              reference: refMatch,
              user_name: 'Contabilidad / Tesorería',
              rate: payableRate,
              commission: 0,
              commission_type: 'Fija',
              amount: debitAmt,
              created_at: initialPaymentRecord.payment_date
            };
            savePersistedBankMovement(mov);
            try {
              await authenticatedSupabaseRestRequest(res, 'bank_movements', {
                method: 'POST',
                headers: { 'Prefer': 'return=representation' },
                body: mov
              });
            } catch {}
          }
        }
      } catch (bankErr) {
        console.warn('Aviso actualizando cuenta bancaria desde abono inicial de CxP:', bankErr);
      }
    }

    // Intentar Supabase adaptando columnas
    try {
      let payload: Record<string, any> = { ...record };
      delete payload.payable_payments;
      if (!payload.supplier_id || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(payload.supplier_id)) {
        delete payload.supplier_id;
      }

      let attempts = 0;
      while (attempts < 6) {
        attempts++;
        const result = await supabaseRestRequest('accounts_payable', {
          method: 'POST',
          headers: { Prefer: 'return=representation' },
          body: payload
        });
        if (!result.error && result.data) {
          const created = Array.isArray(result.data) ? result.data[0] : result.data;
          const merged = { ...record, ...created };

          // Registrar abono inicial en Supabase
          if (initialPaymentRecord) {
            try {
              await supabaseRestRequest('payable_payments', {
                method: 'POST',
                headers: { Prefer: 'return=representation' },
                body: initialPaymentRecord
              });
            } catch (pErr) {
              console.warn('Aviso insertando abono inicial en payable_payments:', pErr);
            }
          }

          savePersistedPayable(merged);
          return res.json({ success: true, data: merged });
        }
        if (result.error) {
          const missingColMatch = result.error.match(/Could not find the '([^']+)' column of 'accounts_payable'/i);
          if (missingColMatch && missingColMatch[1] && missingColMatch[1] in payload) {
            delete payload[missingColMatch[1]];
            continue;
          }
          break;
        }
      }
    } catch (sbErr) {
      console.warn('Aviso insertando en Supabase accounts_payable:', sbErr);
    }

    return res.json({ success: true, data: record });
  } catch (err: any) {
    if (sendRateUnavailable(res, err)) return;
    return res.status(200).json({ success: false, error: err?.message || 'Error guardando cuenta por pagar' });
  }
});

app.post('/api/accounts-payable/:id/payments', async (req, res: AuthenticatedResponse) => {
  try {
    const { id } = req.params;
    const { amount_usd, amount_ves, exchange_rate, bank_account_id, payment_method, reference } = req.body || {};
    const amt = Number(amount_usd);
    if (!Number.isFinite(amt) || amt <= 0) {
      return res.status(400).json({ success: false, error: 'Monto de abono inválido' });
    }

    const orgId = res.locals.supabaseContext!.organizationId;
    // Tasa del abono resuelta en el servidor (nunca 1 ni una tasa vieja).
    const paymentRate = resolveTransactionRate(exchange_rate, orgId).rate;
    const canonical = computePaymentAmounts(amt, paymentRate);

    // 1. Obtener cuenta por pagar actual
    let currentPay: any = null;
    const fetchRes = await supabaseRestRequest(
      `accounts_payable?id=eq.${encodeURIComponent(id)}&organization_id=eq.${encodeURIComponent(orgId)}&select=*,suppliers(name,doc_number,phone,email)&limit=1`
    );
    if (!fetchRes.error && Array.isArray(fetchRes.data) && fetchRes.data.length > 0) {
      currentPay = fetchRes.data[0];
    } else {
      const localList = loadPersistedPayables(orgId);
      currentPay = localList.find((p: any) => p.id === id);
    }

    if (!currentPay) {
      return res.status(404).json({ success: false, error: 'Cuenta por pagar no encontrada' });
    }

    const currentTotal = Number(currentPay.total_usd) || 0;
    const currentBalance = Number(currentPay.balance_usd != null ? currentPay.balance_usd : currentTotal);
    const newRemaining = Math.max(0, roundMoney(currentBalance - canonical.amountUsd));

    // Resolver la cuenta bancaria de la organización antes de registrar el egreso.
    let resolvedBankAccount: any = null;
    if (bank_account_id) {
      const accRes = await authenticatedSupabaseRestRequest(res, `bank_accounts?id=eq.${encodeURIComponent(String(bank_account_id))}&select=*&limit=1`);
      if (!accRes.error && Array.isArray(accRes.data) && accRes.data[0]) resolvedBankAccount = accRes.data[0];
    }
    const newStatus = newRemaining <= 0 ? 'PAGADO' : 'PARCIAL';

    const paymentRecord = {
      id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'pay-payment-' + Date.now(),
      payable_id: id,
      bank_account_id: resolvedBankAccount?.id || bank_account_id || null,
      amount_usd: canonical.amountUsd,
      amount_ves: canonical.amountVes,
      exchange_rate: paymentRate,
      payment_method: payment_method || 'Abono en cuenta',
      reference: reference || 'PAGO',
      payment_date: new Date().toISOString()
    };

    // 2. Intentar registrar en Supabase
    try {
      await supabaseRestRequest('payable_payments', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: paymentRecord
      });
    } catch (e) {
      console.warn('Aviso insertando payable_payments en Supabase:', e);
    }

    try {
      await supabaseRestRequest(`accounts_payable?id=eq.${encodeURIComponent(id)}&organization_id=eq.${encodeURIComponent(orgId)}`, {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: {
          balance_usd: newRemaining,
          status: newStatus
        }
      });
    } catch (e) {
      console.warn('Aviso actualizando balance de accounts_payable en Supabase:', e);
    }

    // 2.b Si se especificó una cuenta bancaria, registrar egreso (SALIDA) de forma atómica
    if (resolvedBankAccount) {
      try {
        const existingMovs = loadPersistedBankMovements(resolvedBankAccount.id);
        const refMatch = reference || 'PAGO';
        const alreadyRecorded = existingMovs.some((m: any) =>
          m.reference === refMatch &&
          Math.abs(new Date(m.created_at).getTime() - Date.now()) < 30000
        );

        if (!alreadyRecorded) {
          const withdrawAmt = computeBankAmountForCurrency(
            canonical.amountUsd,
            paymentRate,
            resolvedBankAccount.currency
          ).amount;
          const concept = `Pago a proveedor - ${currentPay.supplier_name || 'Proveedor'} (${currentPay.doc_number || id})`;
          let bankMoved = false;
          try {
            const rpcBody = {
              p_bank_account_id: resolvedBankAccount.id,
              p_type: 'SALIDA',
              p_amount: withdrawAmt,
              p_rate: paymentRate,
              p_concept: concept,
              p_reference: refMatch,
              p_commission: 0,
              p_commission_type: 'Fija'
            };
            const rpcRes = await callAtomicBankRpc(
              res,
              'rpc/record_bank_movement_v2',
              rpcBody,
              'rpc/record_bank_movement',
              rpcBody
            );
            bankMoved = !rpcRes.error && Boolean(rpcRes.data);
          } catch {
            bankMoved = false;
          }
          if (!bankMoved) {
            const newBal = roundMoney((Number(resolvedBankAccount.balance) || 0) - withdrawAmt);
            await authenticatedSupabaseRestRequest(res, `bank_accounts?id=eq.${encodeURIComponent(resolvedBankAccount.id)}`, {
              method: 'PATCH',
              headers: { 'Prefer': 'return=representation' },
              body: { balance: newBal }
            });
            try {
              savePersistedBankAccount({ ...resolvedBankAccount, balance: newBal });
            } catch {}
            const mov = {
              id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'mov-' + Date.now(),
              organization_id: resolvedBankAccount.organization_id || orgId,
              bank_account_id: resolvedBankAccount.id,
              type: 'SALIDA',
              concept,
              reference: refMatch,
              user_name: 'Gerente / Pagos',
              rate: paymentRate,
              commission: 0,
              commission_type: 'Fija',
              amount: withdrawAmt,
              created_at: new Date().toISOString()
            };
            savePersistedBankMovement(mov);
            try {
              await authenticatedSupabaseRestRequest(res, 'bank_movements', {
                method: 'POST',
                headers: { 'Prefer': 'return=representation' },
                body: mov
              });
            } catch {}
          }
        }
      } catch (bankErr) {
        console.warn('Aviso actualizando cuenta bancaria desde abono CxP:', bankErr);
      }
    }


    // 3. Persistir en archivo local
    const existingPayments = Array.isArray(currentPay.payable_payments) ? currentPay.payable_payments : [];
    const updatedPay = {
      ...currentPay,
      balance_usd: newRemaining,
      status: newStatus,
      payable_payments: [paymentRecord, ...existingPayments]
    };
    savePersistedPayable(updatedPay);

    // 4. Emitir comprobante digital de 8 dígitos (no bloquea el pago).
    const receiptResult = await issueOperationReceipt({
      organizationId: orgId,
      type: 'PAGO_CXP',
      sourceTable: 'payable_payments',
      operationId: paymentRecord.id,
      party: {
        type: 'PROVEEDOR',
        id: currentPay.supplier_id || null,
        name: currentPay.suppliers?.name || currentPay.supplier_name || 'Proveedor',
        doc: currentPay.suppliers?.doc_number || currentPay.supplier_doc || null,
        phone: currentPay.suppliers?.phone || null,
        email: currentPay.suppliers?.email || null
      },
      docNumber: currentPay.doc_number || id,
      concept: currentPay.concept || 'Abono a cuenta por pagar',
      amountUsd: amt,
      amountVes: paymentRecord.amount_ves,
      exchangeRate: paymentRate,
      currency: 'USD',
      paymentMethod: paymentRecord.payment_method,
      reference: paymentRecord.reference,
      balanceBeforeUsd: currentBalance,
      balanceAfterUsd: newRemaining,
      issuedBy: res.locals.supabaseContext?.userEmail || 'Sistema',
      snapshot: {
        kind: 'PAGO_CXP',
        operationDate: paymentRecord.payment_date,
        payable: {
          id,
          doc_number: currentPay.doc_number || null,
          concept: currentPay.concept || null,
          origin: currentPay.origin || null,
          total_usd: currentTotal,
          due_date: currentPay.due_date || null
        },
        payment: { ...paymentRecord }
      }
    });

    return res.json({
      success: true,
      data: updatedPay,
      payment: paymentRecord,
      remaining_amount: newRemaining,
      exchange_rate: paymentRate,
      rate: paymentRate,
      receipt: receiptResult.receipt,
      receiptWarning: receiptResult.warning || null
    });
  } catch (err: any) {
    if (sendRateUnavailable(res, err)) return;
    return res.status(500).json({ success: false, error: err?.message || 'Error procesando pago a proveedor' });
  }
});

app.get('/api/purchases', async (_req, res: AuthenticatedResponse) => {
  try {
    const orgId = res.locals.supabaseContext!.organizationId;
    let dbPurchases: any[] = [];

    try {
      const result = await (res.locals?.supabaseContext
        ? authenticatedSupabaseRestRequest(res, 'purchases?select=*,suppliers(id,name,doc_number,phone),purchase_items(*)&order=created_at.desc')
        : supabaseRestRequest(`purchases?select=*,suppliers(id,name,doc_number,phone),purchase_items(*)&organization_id=eq.${encodeURIComponent(orgId)}&order=created_at.desc`));
      if (!result.error && Array.isArray(result.data)) {
        dbPurchases = result.data;
      } else {
        const simple = await supabaseRestRequest(`purchases?select=*&organization_id=eq.${encodeURIComponent(orgId)}&order=created_at.desc`);
        if (!simple.error && Array.isArray(simple.data)) {
          dbPurchases = simple.data;
        }
      }
    } catch (sbErr) {
      console.warn('Aviso consultando purchases en Supabase:', sbErr);
    }

    const localPurchases = loadPersistedPurchases(orgId);
    const map = new Map<string, any>();
    for (const p of localPurchases) {
      if (p.id) map.set(p.id, p);
    }
    for (const p of dbPurchases) {
      if (p.id) {
        const local = map.get(p.id) || {};
        map.set(p.id, { ...local, ...p });
      }
    }
    return res.json({ success: true, data: Array.from(map.values()) });
  } catch (err: any) {
    return res.status(200).json({ success: true, data: loadPersistedPurchases() });
  }
});

app.post('/api/purchases', async (req, res: AuthenticatedResponse) => {
  try {
    const orgId = res.locals.supabaseContext!.organizationId;
    const body = req.body || {};
    const items = Array.isArray(body.items) ? body.items : (Array.isArray(body.p_items) ? body.p_items : []);
    const subtotalUsd = items.reduce((sum: number, it: any) => sum + ((Number(it.quantity) || 0) * (Number(it.unitCostUSD || it.unit_cost_usd) || 0)), 0);
    const purchaseRate = resolveTransactionRate(body.exchangeRate || body.p_exchange_rate, orgId).rate;
    const { vesAmount: totalVes, rate } = calculateTransactionVES(subtotalUsd, purchaseRate);
    const totalUsd = roundMoney(subtotalUsd);

    let docNumber = String(body.docNumber || body.doc_number || '').trim();
    if (!docNumber) {
      let nextNum = 1;
      try {
        const lastRes = await supabaseServiceRestRequest(
          `purchases?organization_id=eq.${encodeURIComponent(orgId)}&select=doc_number&order=created_at.desc&limit=1`
        );
        const lastDoc = !lastRes.error && Array.isArray(lastRes.data) && lastRes.data[0]?.doc_number;
        const lastNum = parseInt(String(lastDoc || '').replace(/\D/g, ''), 10);
        if (!isNaN(lastNum)) nextNum = lastNum + 1;
      } catch {
        nextNum = Number(String(Date.now()).slice(-8));
      }
      docNumber = `CMP-${String(nextNum).padStart(8, '0')}`;
    }
    const invoiceNumber = (body.invoiceNumber || body.p_invoice_number || docNumber).trim();
    const supplierName = (body.supplierName || body.supplier_name || 'Proveedor').trim();
    const paymentType = (body.paymentType || body.p_payment_type || 'CONTADO').toUpperCase();
    const dueDate = body.dueDate || body.p_due_date || (paymentType === 'CREDITO' ? new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10) : null);
    const purchaseDate = body.purchaseDate || body.p_purchase_date || new Date().toISOString().slice(0, 10);
    const notes = (body.notes || body.p_notes || '').trim();

    const purchaseId = (body.id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.id))
      ? body.id
      : (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'pur-1000-4000-8000-' + Date.now().toString().slice(-12).padStart(12, '0'));

    const purchaseRecord = {
      id: purchaseId,
      organization_id: orgId,
      supplier_id: body.supplierId || body.p_supplier_id || null,
      doc_number: docNumber,
      invoice_number: invoiceNumber,
      purchase_date: purchaseDate,
      warehouse: body.warehouse || body.p_warehouse || 'Tienda Bella Vista (SP-01)',
      payment_type: paymentType,
      exchange_rate: rate,
      subtotal_usd: totalUsd,
      total_usd: totalUsd,
      total_ves: totalVes,
      notes: notes || null,
      status: 'COMPLETADA',
      created_at: new Date().toISOString(),
      suppliers: {
        id: body.supplierId || body.p_supplier_id || '',
        name: supplierName,
        doc_number: body.supplierDoc || body.supplier_doc || '',
        phone: ''
      },
      purchase_items: items.map((it: any) => ({
        id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `item-${Date.now()}-${Math.random()}`,
        purchase_id: purchaseId,
        product_id: it.productId || it.product_id || null,
        sku: it.sku || 'SKU',
        name: it.name || 'Producto',
        quantity: Number(it.quantity) || 1,
        unit_cost_usd: Number(it.unitCostUSD || it.unit_cost_usd) || 0,
        total_usd: Math.round(((Number(it.quantity) || 1) * (Number(it.unitCostUSD || it.unit_cost_usd) || 0)) * 100) / 100
      }))
    };

    // 1. Guardar compra en persistencia local
    savePersistedPurchase(purchaseRecord);

    // 2. Si es compra a CRÉDITO, generar y registrar automáticamente el compromiso en cuentas por pagar
    if (paymentType === 'CREDITO') {
      const payableId = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'pay-cr-' + Date.now();
      const payableRecord = {
        id: payableId,
        organization_id: orgId,
        supplier_id: body.supplierId || body.p_supplier_id || null,
        supplier_name: supplierName,
        supplier_doc: (body.supplierDoc || body.supplier_doc || '').trim().toUpperCase(),
        doc_number: invoiceNumber,
        concept: `Compra de inventario (${docNumber})`,
        origin: 'Compra Interna',
        exchange_rate: rate,
        total_usd: totalUsd,
        balance_usd: totalUsd,
        status: 'PENDIENTE',
        due_date: dueDate,
        description: notes || `Compra a crédito registrada bajo ${docNumber}`,
        created_at: new Date().toISOString()
      };
      savePersistedPayable(payableRecord);

      // Sincronizar en Supabase accounts_payable
      try {
        let pPayload: Record<string, any> = { ...payableRecord };
        delete pPayload.supplier_id; // Evitar colisión si no existe la columna en Supabase
        await supabaseRestRequest('accounts_payable', {
          method: 'POST',
          headers: { Prefer: 'return=representation' },
          body: pPayload
        });
      } catch (apErr) {
        console.warn('Aviso sincronizando compromiso de crédito en Supabase:', apErr);
      }
    }

    // 3. Intentar guardar en Supabase purchases
    try {
      const sbPurchasePayload: Record<string, any> = {
        id: purchaseId,
        organization_id: orgId,
        supplier_id: body.supplierId || body.p_supplier_id || null,
        doc_number: docNumber,
        invoice_number: invoiceNumber,
        purchase_date: purchaseDate,
        payment_type: paymentType,
        exchange_rate: rate,
        total_usd: totalUsd,
        total_ves: totalVes,
        notes: notes || null,
        status: 'COMPLETADA'
      };
      if (body.supplierId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.supplierId)) {
        sbPurchasePayload.supplier_id = body.supplierId;
      } else {
        delete sbPurchasePayload.supplier_id;
      }

      const pRes = await supabaseRestRequest('purchases', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: sbPurchasePayload
      });

      if (!pRes.error && pRes.data) {
        const createdP = Array.isArray(pRes.data) ? pRes.data[0] : pRes.data;
        // Insertar purchase_items adaptando columnas
        const itemsPayload = items.map((it: any) => ({
          purchase_id: createdP.id || purchaseId,
          sku: it.sku || 'SKU',
          name: it.name || 'Producto',
          quantity: Number(it.quantity) || 1,
          unit_cost_usd: Number(it.unitCostUSD || it.unit_cost_usd) || 0,
          total_usd: Math.round(((Number(it.quantity) || 1) * (Number(it.unitCostUSD || it.unit_cost_usd) || 0)) * 100) / 100
        }));
        await supabaseRestRequest('purchase_items', {
          method: 'POST',
          body: itemsPayload
        });
      }
    } catch (sbErr) {
      console.warn('Aviso guardando compra en Supabase:', sbErr);
    }

    return res.json({
      success: true,
      message: 'Compra registrada con éxito.',
      purchaseId,
      docNumber,
      data: purchaseRecord
    });
  } catch (err: any) {
    if (sendRateUnavailable(res, err)) return;
    return res.status(200).json({ success: false, error: err?.message || 'Error procesando compra' });
  }
});

// ---------------------------------------------------------------------------
// 9. SUPABASE CONNECTION & MANAGEMENT ENDPOINTS
// ---------------------------------------------------------------------------
app.get('/api/supabase/status', async (_req, res) => {
  const configured = isRealSupabaseUrl(SUPABASE_URL) && isRealSupabaseKey(SUPABASE_ANON_KEY);
  if (!configured) {
    return res.json({
      configured: false,
      connected: false,
      url: SUPABASE_URL,
      message: 'Supabase no está configurado con una URL o clave anónima válida.'
    });
  }

  try {
    const testRes = await supabaseRestRequest('organizations?select=id&id=eq.00000000-0000-0000-0000-000000000001&limit=1');
    const isConnected = testRes.status < 500;
    const missingTables: string[] = [];

    if (testRes.status === 404 || (testRes.error && testRes.error.includes('relation "public.organizations" does not exist'))) {
      missingTables.push('organizations');
    }

    return res.json({
      configured: true,
      connected: isConnected,
      url: SUPABASE_URL,
      status: testRes.status,
      missingTables,
      error: testRes.status >= 400 ? testRes.error : null
    });
  } catch (err: any) {
    return res.json({
      configured: true,
      connected: false,
      url: SUPABASE_URL,
      error: err?.message || 'Error conectando a Supabase'
    });
  }
});

app.get('/api/supabase/migrations-bundle', authenticateSupabaseRequest, (_req, res: AuthenticatedResponse) => {
  try {
    const roleVal = String(res.locals.supabaseContext?.role || '').toLowerCase();
    if (!adminFamilyRoles.has(roleVal)) {
      return res.status(403).json({ success: false, error: 'No autorizado' });
    }
    const migrationsDir = path.resolve(process.cwd(), 'supabase', 'migrations');
    if (!fs.existsSync(migrationsDir)) {
      return res.status(404).json({ success: false, error: 'Directorio de migraciones no encontrado.' });
    }
    const files = fs.readdirSync(migrationsDir).filter(f => f.endsWith('.sql')).sort();
    let bundledSql = `-- ==============================================================================\n-- FRENYER ERP — PAQUETE COMPLETO DE MIGRACIONES UNIFICADAS (0001 - 0015)\n-- ==============================================================================\n-- Ejecuta este script en el SQL Editor de tu consola de Supabase para inicializar\n-- todas las tablas, índices, triggers y políticas RLS necesarias para Frenyer.\n-- ==============================================================================\n\n`;

    for (const file of files) {
      bundledSql += `-- ------------------------------------------------------------------------------\n`;
      bundledSql += `-- ARCHIVO: ${file}\n`;
      bundledSql += `-- ------------------------------------------------------------------------------\n`;
      bundledSql += fs.readFileSync(path.join(migrationsDir, file), 'utf-8') + '\n\n';
    }

    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.send(bundledSql);
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Error generando el bundle de migraciones.' });
  }
});


// ---------------------------------------------------------------------------
// 9. AUTH PROXY - LA CREDENCIAL DE SUPABASE SOLO EXISTE EN EL SERVIDOR
// ---------------------------------------------------------------------------

function getRequestOrigin(req: Request): string {
  const forwardedProto = req.headers['x-forwarded-proto'];
  const proto = typeof forwardedProto === 'string' && forwardedProto.length > 0 ? forwardedProto.split(',')[0].trim() : req.protocol;
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost:3000';
  return `${proto}://${String(host).replace(/^https?:\/\//, '')}`;
}

interface CachedSession {
  role: string;
  organizationId: string;
  email: string;
  userId: string;
  name?: string;
  permissions?: string[];
  expiresAt: number;
}

const sessionCache = new Map<string, CachedSession>();

// Singleflight: cuando varias peticiones paralelas traen el mismo token
// (el dashboard dispara varias peticiones a la vez), todas comparten UNA sola
// resolución en vuelo en lugar de consultar Supabase cada una por su cuenta.
type ResolvedRemoteSession = {
  user: any;
  role: string;
  organizationId: string;
  name?: string;
  permissions?: string[];
  active?: boolean;
};
const sessionInflight = new Map<string, Promise<ResolvedRemoteSession | null>>();
const sessionSyncInflight = new Map<string, Promise<{ revoked: boolean }>>();

// ---------------------------------------------------------------------------
// SEGUIMIENTO DE SESIONES (requiere migracion 0029_app_sessions_tracking.sql)
// Tabla app_sessions: fila por token activo (hash SHA-256, nunca el token),
// con ultima actividad y revoca. Todo el acceso se hace via PostgREST con el
// token del propio usuario; si la tabla no existe (migracion pendiente), el
// sistema degrada con un aviso y las sesiones siguen funcionando como antes.
// ---------------------------------------------------------------------------
const APP_SESSIONS_SYNC_MIN_MS = 10_000; // cadencia de escritura/verificacion
const IDLE_LIMIT_INTERNAL_MS = 30 * 60_000; // rol interno: 30 min de inactividad
const IDLE_LIMIT_CLIENTE_MS = 2 * 60 * 60_000; // comprador web: 2 horas

interface SessionActivityEntry {
  lastSeen: number;
  role: string;
  userId: string;
}

/** Actividad por token (en esta instancia de proceso). */
const sessionActivity = new Map<string, SessionActivityEntry>();
const lastSessionsSyncAt = new Map<string, number>();
/** null = aun no verificado; false = tabla no disponible; true = operativa. */
let appSessionsTableReady: boolean | null = null;
let appSessionsTableReadyAt = 0;
let warnedAppSessionsUnavailable = false;
/**
 * Si la migración 0029 se aplica DESPUÉS de arrancar el servidor, el estado
 * "no disponible" se revisa cada 5 min para recuperarse sin reiniciar.
 */
const APP_SESSIONS_REPROBE_MS = 5 * 60_000;

function isClienteRole(role: string): boolean {
  return !role || role === 'cliente';
}

function idleLimitForRole(role: string): number {
  return isClienteRole(role) ? IDLE_LIMIT_CLIENTE_MS : IDLE_LIMIT_INTERNAL_MS;
}

function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/** Etiqueta de dispositivo para el seguimiento de sesiones (User-Agent). */
function deviceLabelOf(req: Request): string {
  const raw = String((req.headers['user-agent'] as string | undefined) || '').trim();
  return (raw.slice(0, 120) || 'Dispositivo desconocido');
}

/** Lee la fila de seguimiento del token. 'unknown' = tabla no disponible. */
async function fetchTrackedAppSession(
  tokenHash: string,
  accessToken: string
): Promise<{ lastSeen: number; revokedAt: number } | null | 'unknown'> {
  // Autorecuperación: si la tabla se aplica a mitad de sesión, se reintenta.
  if (appSessionsTableReady === false && Date.now() - appSessionsTableReadyAt > APP_SESSIONS_REPROBE_MS) {
    appSessionsTableReady = null;
    warnedAppSessionsUnavailable = false;
  }
  const result = await supabaseRestRequest(
    `app_sessions?select=last_seen,revoked_at&token_hash=eq.${tokenHash}&limit=1`,
    {},
    accessToken
  );
  if (result.status === 404) {
    appSessionsTableReady = false;
    appSessionsTableReadyAt = Date.now();
    return 'unknown';
  }
  if (result.error || !Array.isArray(result.data)) {
    return 'unknown';
  }
  appSessionsTableReady = true;
  const row = result.data[0] as { last_seen?: string; revoked_at?: string } | undefined;
  if (!row) return null;
  return {
    lastSeen: Date.parse(row.last_seen || '') || Date.now(),
    revokedAt: row.revoked_at ? Date.parse(row.revoked_at) : 0
  };
}

/** Crea o actualiza la fila de seguimiento y detecta la revocacion remota (deduplicada en vuelo). */
async function syncTrackedAppSession(
  accessToken: string,
  tokenHash: string,
  userId: string,
  role: string,
  deviceLabel: string,
  options: { forceCheck?: boolean; updateActivity?: boolean } = {}
): Promise<{ revoked: boolean }> {
  if (appSessionsTableReady === false) return { revoked: false };

  const inflightKey = `${tokenHash}:${options.forceCheck ? '1' : '0'}:${options.updateActivity === false ? '0' : '1'}`;
  const existing = sessionSyncInflight.get(inflightKey);
  if (existing) return existing;

  const task = (async (): Promise<{ revoked: boolean }> => {
    try {
      const nowMs = Date.now();
      const tracked = await fetchTrackedAppSession(tokenHash, accessToken);
      if (tracked === 'unknown') return { revoked: false };
      if (tracked?.revokedAt > 0) return { revoked: true };

      if (options.updateActivity === false) {
        return { revoked: false };
      }

      if (!options.forceCheck && nowMs - (lastSessionsSyncAt.get(tokenHash) || 0) < APP_SESSIONS_SYNC_MIN_MS) {
        return { revoked: false };
      }
      lastSessionsSyncAt.set(tokenHash, nowMs);

      let write = { status: 200, data: null as any, error: undefined as string | undefined };
      if (tracked) {
        write = await supabaseRestRequest(
          `app_sessions?token_hash=eq.${tokenHash}`,
          { method: 'PATCH', body: { last_seen: new Date(nowMs).toISOString() } },
          accessToken
        );
      } else {
        write = await supabaseRestRequest(
          'app_sessions?on_conflict=token_hash',
          {
            method: 'POST',
            body: {
              user_id: userId,
              token_hash: tokenHash,
              device_label: deviceLabel,
              last_seen: new Date(nowMs).toISOString()
            },
            headers: { Prefer: 'resolution=merge-duplicates' }
          },
          accessToken
        );
      }
      if (write.error || write.status === 404) {
        appSessionsTableReady = false;
        appSessionsTableReadyAt = Date.now();
      }
    } catch (err) {
      if (!warnedAppSessionsUnavailable) {
        warnedAppSessionsUnavailable = true;
        console.warn('Aviso: el seguimiento de sesiones no esta disponible (migracion 0029 pendiente):', err);
      }
    }
    return { revoked: false };
  })().finally(() => {
    sessionSyncInflight.delete(inflightKey);
  });

  sessionSyncInflight.set(inflightKey, task);
  return task;
}

/** Marca un token como revocado en la tabla de seguimiento (best effort). */
async function revokeTrackedAppSession(tokenHash: string, accessToken: string): Promise<void> {
  if (appSessionsTableReady === false) return;
  try {
    await supabaseRestRequest(
      `app_sessions?token_hash=eq.${tokenHash}`,
      { method: 'PATCH', body: { revoked_at: new Date().toISOString() } },
      accessToken
    );
  } catch {
    // Best effort: la memoria local ya quedo purgada.
  }
}

/** Purga la memoria local de todas las sesiones de un usuario. */
function purgeSessionMemoryByUser(userId: string): void {
  for (const [tokenHash, entry] of sessionActivity.entries()) {
    if (entry.userId === userId) {
      sessionActivity.delete(tokenHash);
      lastSessionsSyncAt.delete(tokenHash);
    }
  }
  for (const [token, entry] of sessionCache.entries()) {
    if (entry.userId === userId) {
      sessionCache.delete(token);
      sessionInflight.delete(token);
      lastSessionsSyncAt.delete(hashSessionToken(token));
    }
  }
  purgeOpaqueSessionsByUser(userId);
}

/**
 * Politica de sesion unica por usuario: al iniciar sesion con credencial valida,
 * cierra automaticamente cualquier sesion previa en este navegador (si era otra
 * cuenta) y revoca todas las demas sesiones abiertas del mismo usuario en otros
 * dispositivos o computadores.
 */
async function enforceSingleSessionOnLogin(
  req: Request,
  accessToken: string,
  userId: string,
  role: string,
  organizationId: string,
  email: string
): Promise<void> {
  const prevToken = readSessionToken(req);
  if (prevToken && prevToken !== accessToken) {
    purgeSessionMemoryByToken(prevToken);
  }
  if (userId) {
    purgeSessionMemoryByUser(userId);
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const newTokenHash = hashSessionToken(accessToken);

  // Las revocaciones y el registro de la sesion son independientes entre si:
  // se lanzan en paralelo y se espera a que todas terminen antes de responder
  // el login, conservando la politica de sesion unica.
  const revocationTasks: Promise<unknown>[] = [];

  // 0) Cerrar la sesion previa de este mismo navegador si era otro token.
  if (
    prevToken &&
    prevToken !== accessToken &&
    !verifyLocalSessionToken(prevToken) &&
    isSupabaseConfigured
  ) {
    revocationTasks.push(
      revokeTrackedAppSession(hashSessionToken(prevToken), prevToken).catch(() => undefined),
      supabaseAuthRequest('logout', {}, 'POST', prevToken).catch(() => undefined)
    );
  }

  // 1) Revocar todas las DEMAS sesiones del usuario en Supabase Auth.
  if (isSupabaseConfigured) {
    revocationTasks.push(
      supabaseAuthRequest('logout?scope=others', {}, 'POST', accessToken).catch(() => undefined)
    );
  }

  // 2) Revocar en app_sessions las filas previas activas del usuario y
  // registrar la sesion recien abierta (requiere migracion 0029 + 0030).
  if (userId && appSessionsTableReady !== false) {
    revocationTasks.push((async () => {
      try {
        const [revokeResult, write] = await Promise.all([
          supabaseRestRequest(
            `app_sessions?user_id=eq.${encodeURIComponent(userId)}&revoked_at=is.null&token_hash=neq.${newTokenHash}`,
            { method: 'PATCH', body: { revoked_at: nowIso } },
            accessToken
          ),
          supabaseRestRequest(
            'app_sessions?on_conflict=token_hash',
            {
              method: 'POST',
              body: {
                user_id: userId,
                token_hash: newTokenHash,
                device_label: deviceLabelOf(req),
                last_seen: nowIso,
                revoked_at: null
              },
              headers: { Prefer: 'resolution=merge-duplicates' }
            },
            accessToken
          )
        ]);
        void revokeResult;
        if (write.status === 404) {
          appSessionsTableReady = false;
          appSessionsTableReadyAt = nowMs;
        } else if (!write.error) {
          appSessionsTableReady = true;
        }
      } catch {
        // Degrada sin bloquear el inicio de sesion.
      }
    })());
  }

  if (revocationTasks.length > 0) {
    await Promise.allSettled(revocationTasks);
  }

  const tokenExpiry = readTokenExpiry(accessToken);
  if (userId) {
    sessionActivity.set(newTokenHash, { lastSeen: nowMs, role, userId });
    lastSessionsSyncAt.set(newTokenHash, nowMs);
    sessionCache.set(accessToken, {
      role,
      organizationId,
      email,
      userId,
      name: '',
      permissions: resolveEffectivePermissions(role, []),
      expiresAt: Math.min(tokenExpiry || nowMs + 5 * 60_000, nowMs + 5 * 60_000)
    });
  }
}

function resolveRemoteSession(token: string): Promise<ResolvedRemoteSession | null> {
  let inflight = sessionInflight.get(token);
  if (!inflight) {
    inflight = resolveSessionUser(token).finally(() => {
      sessionInflight.delete(token);
    });
    sessionInflight.set(token, inflight);
  }
  return inflight;
}

function readTokenExpiry(token: string): number {
  try {
    const payload = token.split('.')[1];
    if (!payload) return 0;
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf-8'));
    return typeof decoded.exp === 'number' ? decoded.exp * 1000 : 0;
  } catch {
    return 0;
  }
}

/**
 * Valida la credencial de la peticion. Acepta un token local o un token de
 * Supabase (renovandolo con la cookie de refresco si caduco).
 */
async function resolveRequestSession(
  req: Request,
  res: AuthenticatedResponse,
  options: { forceSessionCheck?: boolean; updateActivity?: boolean } = {}
): Promise<{ token: string; local: LocalSessionPayload | null; remote: ResolvedRemoteSession | null } | null> {
  const token = readSessionToken(req);
  if (!token) return null;

  const localSession = verifyLocalSessionToken(token);
  if (localSession) {
    return { token, local: localSession, remote: null };
  }

  if (!isSupabaseConfigured) return null;

  const tokenHash = hashSessionToken(token);
  const updateActivity = options.updateActivity !== false;

  // Expiracion por inactividad supervisada en ESTA instancia (instantanea).
  const activity = sessionActivity.get(tokenHash);
  if (activity) {
    const idleMs = Date.now() - activity.lastSeen;
    if (idleMs > idleLimitForRole(activity.role)) {
      sessionActivity.delete(tokenHash);
      sessionCache.delete(token);
      sessionInflight.delete(token);
      lastSessionsSyncAt.delete(tokenHash);
      void revokeTrackedAppSession(tokenHash, token);
      logAuthEvent('SESION_INACTIVA', getClientIp(req), `usuario=${activity.userId} inactividadMin=${Math.round(idleMs / 60_000)}`);
      return null;
    }
    if (updateActivity) {
      activity.lastSeen = Date.now();
    }
  }

  const cached = sessionCache.get(token);
  if (cached && cached.expiresAt > Date.now()) {
    const shouldCheckRemote =
      options.forceSessionCheck === true ||
      (appSessionsTableReady !== false && Date.now() - (lastSessionsSyncAt.get(tokenHash) || 0) >= APP_SESSIONS_SYNC_MIN_MS);

    if (shouldCheckRemote) {
      if (appSessionsTableReady !== false) {
        const tracked = await syncTrackedAppSession(
          token,
          tokenHash,
          cached.userId,
          cached.role,
          deviceLabelOf(req),
          { forceCheck: options.forceSessionCheck, updateActivity }
        );
        if (tracked.revoked) {
          purgeSessionMemoryByToken(token);
          logAuthEvent('SESION_REVOCADA', getClientIp(req), `usuario=${cached.userId}`);
          return null;
        }
      }
      if (options.forceSessionCheck && appSessionsTableReady === false) {
        const liveUser = await resolveRemoteSession(token);
        if (!liveUser) {
          purgeSessionMemoryByToken(token);
          logAuthEvent('SESION_REVOCADA', getClientIp(req), `usuario=${cached.userId}`);
          return null;
        }
      }
    }
    return {
      token,
      local: null,
      remote: {
        user: { email: cached.email, id: cached.userId, name: cached.name || '' },
        role: cached.role,
        organizationId: cached.organizationId,
        name: cached.name || '',
        permissions: cached.permissions
      }
    };
  }

  const resolved = await resolveRemoteSession(token);
  if (resolved) {
    const tokenExpiry = readTokenExpiry(token);
    sessionCache.set(token, {
      role: resolved.role,
      organizationId: resolved.organizationId,
      email: resolved.user.email || '',
      userId: resolved.user.id || '',
      name: resolved.name || '',
      permissions: resolved.permissions,
      expiresAt: Math.min(tokenExpiry || Date.now() + 5 * 60_000, Date.now() + 5 * 60_000)
    });

    const tracked = await syncTrackedAppSession(
      token,
      tokenHash,
      resolved.user.id || '',
      resolved.role,
      deviceLabelOf(req),
      { forceCheck: options.forceSessionCheck, updateActivity }
    );
    if (tracked.revoked) {
      purgeSessionMemoryByToken(token);
      logAuthEvent('SESION_REVOCADA', getClientIp(req), `usuario=${resolved.user.id || ''}`);
      return null;
    }
    if (!sessionActivity.has(tokenHash) || updateActivity) {
      sessionActivity.set(tokenHash, { lastSeen: Date.now(), role: resolved.role, userId: resolved.user.id || '' });
    }
    return { token, local: null, remote: resolved };
  }

  // Token caducado: se intenta renovar con la cookie de refresco o sesion opaca.
  const sid = readOpaqueSessionHeader(req);
  const opaqueEntry = sid ? opaqueSessions.get(sid) : undefined;
  const refreshToken = readCookie(req, REFRESH_COOKIE) || opaqueEntry?.refreshToken || '';
  if (refreshToken) {
    const refreshed = await supabaseAuthRequest('token?grant_type=refresh_token', { refresh_token: refreshToken });
    if (refreshed.data?.access_token) {
      const newToken: string = refreshed.data.access_token;
      setSessionCookie(res, SESSION_COOKIE, newToken, req);
      if (refreshed.data.refresh_token) {
        setSessionCookie(res, REFRESH_COOKIE, refreshed.data.refresh_token, req);
      }
      if (opaqueEntry) {
        opaqueEntry.token = newToken;
        if (refreshed.data.refresh_token) {
          opaqueEntry.refreshToken = refreshed.data.refresh_token;
        }
        opaqueEntry.expiresAt = Date.now() + SESSION_MAX_AGE_MS;
      }
      const resolvedAfter = await resolveRemoteSession(newToken);
      if (resolvedAfter) {
        const newTokenHash = hashSessionToken(newToken);
        await syncTrackedAppSession(
          newToken,
          newTokenHash,
          resolvedAfter.user.id || '',
          resolvedAfter.role,
          deviceLabelOf(req),
          { forceCheck: options.forceSessionCheck, updateActivity }
        );
        sessionActivity.set(newTokenHash, { lastSeen: Date.now(), role: resolvedAfter.role, userId: resolvedAfter.user.id || '' });
        return { token: newToken, local: null, remote: resolvedAfter };
      }
    }
  }

  if (sid) opaqueSessions.delete(sid);
  return null;
}

function applySessionContext(
  res: AuthenticatedResponse,
  session: { token: string; local: LocalSessionPayload | null; remote: { user: any; role: string; organizationId: string } | null }
): void {
  if (session.local) {
    res.locals.supabaseContext = {
      accessToken: SUPABASE_ANON_KEY,
      organizationId: session.local.organizationId,
      role: session.local.role,
      userEmail: session.local.email,
      userId: session.local.sub,
      isLocalSession: true
    };
    return;
  }
  res.locals.supabaseContext = {
    accessToken: session.token,
    organizationId: session.remote!.organizationId,
    role: session.remote!.role,
    userEmail: session.remote!.user?.email || '',
    userId: session.remote!.user?.id || '',
    isLocalSession: false
  };
}

const AUTH_MODE_CACHE_TTL_MS = 30_000;
let authModeCache: { data: any; cachedAt: number } | null = null;

/** Estado del sistema de autenticacion. Nunca devuelve claves. */
app.get('/api/auth/mode', async (_req, res) => {
  if (authModeCache && (Date.now() - authModeCache.cachedAt < AUTH_MODE_CACHE_TTL_MS)) {
    return res.json({ success: true, data: authModeCache.data });
  }

  let connected = false;
  let missingTables: string[] = [];
  if (isSupabaseConfigured) {
    const test = await supabaseRestRequest('organizations?select=id&id=eq.00000000-0000-0000-0000-000000000001&limit=1');
    connected = !test.error;
    if (test.error) missingTables.push('organizations');
  }

  const payload = {
    supabaseConfigured: isSupabaseConfigured,
    supabaseConnected: connected,
    missingTables,
    supabaseUrl: isSupabaseConfigured ? SUPABASE_URL : '',
    localAccessEnabled: Boolean(ACCESS_KEY),
    credentialsSource: SUPABASE_CREDENTIALS_SOURCE
  };

  if (connected) {
    authModeCache = { data: payload, cachedAt: Date.now() };
  }

  res.json({
    success: true,
    data: payload
  });
});

/** Inicio de sesion con correo y contrasena, resuelto por el servidor. */
app.post('/api/auth/login', async (req, res) => {
  const ip = getClientIp(req);
  const limit = checkRateLimit(`login:${ip}`, 5, 15 * 60_000);
  if (!limit.allowed) {
    logAuthEvent('LOGIN_LIMITADO', ip, `motivo=ip espera=${limit.retryAfterSeconds}s`);
    return res.status(429).json({
      success: false,
      error: `Demasiados intentos fallidos. Espera ${limit.retryAfterSeconds} segundos antes de reintentar.`
    });
  }

  const { email, password } = req.body || {};
  const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!cleanEmail || !password) {
    return res.status(400).json({ success: false, error: 'Correo y contraseña son obligatorios.' });
  }

  if (!isSupabaseConfigured) {
    return res.status(503).json({ success: false, error: 'Supabase no está configurado en el servidor.' });
  }

  // Segundo contador por CORREO: rotar IP o cabeceras no evade el limite.
  const emailLimit = checkRateLimit(`login-email:${cleanEmail}`, 5, 15 * 60_000);
  if (!emailLimit.allowed) {
    logAuthEvent('LOGIN_LIMITADO', ip, `email=${cleanEmail} motivo=correo espera=${emailLimit.retryAfterSeconds}s`);
    return res.status(429).json({
      success: false,
      error: `Demasiados intentos fallidos para este correo. Espera ${emailLimit.retryAfterSeconds} segundos antes de reintentar.`
    });
  }

  const result = await supabaseAuthRequest('token?grant_type=password', {
    email: cleanEmail,
    password: String(password)
  });

  if (result.error || !result.data?.access_token) {
    logAuthEvent('LOGIN_FALLIDO', ip, `email=${cleanEmail} motivo=${result.error || 'sin token'}`);
    return res.status(401).json({ success: false, error: 'Correo o contraseña incorrectos.' });
  }

  // Credencial valida: el contador por correo y por IP se reinician.
  resetRateLimit(`login-email:${cleanEmail}`);
  resetRateLimit(`login:${ip}`);

  const resolved = await resolveSessionUser(result.data.access_token);
  if (!resolved) {
    return res.status(401).json({
      success: false,
      error: 'Tu usuario no tiene una organización asignada. Contacta al administrador.'
    });
  }
  const resolvedRole = resolved.role || 'admin';
  const resolvedOrgId = resolved.organizationId;
  const resolvedUserId = resolved.user?.id || '';

  // Cierra cualquier sesion abierta en otro dispositivo/navegador y abre solo esta.
  await enforceSingleSessionOnLogin(
    req,
    result.data.access_token,
    resolvedUserId,
    resolvedRole,
    resolvedOrgId,
    cleanEmail
  );

  setSessionCookie(res, SESSION_COOKIE, result.data.access_token, req);
  if (result.data.refresh_token) {
    setSessionCookie(res, REFRESH_COOKIE, result.data.refresh_token, req);
  }
  const sessionId = issueOpaqueSession(
    result.data.access_token,
    resolvedUserId,
    result.data.refresh_token,
    false
  );

  logAuthEvent('LOGIN_OK', ip, `email=${cleanEmail} rol=${resolvedRole}`);

  // Enriquecer sessionCache con el nombre y permisos resueltos para evitar pedir /api/users al arrancar.
  if (resolved && sessionCache.has(result.data.access_token)) {
    const entry = sessionCache.get(result.data.access_token)!;
    entry.name = resolved.name || '';
    entry.permissions = resolved.permissions || resolveEffectivePermissions(resolvedRole, []);
  }

  res.json({
    success: true,
    data: {
      user: { email: cleanEmail, id: resolvedUserId, name: resolved?.name || '' },
      role: resolvedRole,
      organizationId: resolvedOrgId,
      permissions: resolved?.permissions || resolveEffectivePermissions(resolvedRole, []),
      sessionId
    }
  });
});

/* ---------------------- Acceso con codigo OTP al correo -------------------- */
// Flujo alternativo (Login B): se envia un codigo de un solo uso al correo de
// una cuenta existente y se canjea en el servidor por la misma sesion httpOnly
// del Login A. La solicitud responde siempre igual para no revelar cuentas.
// Supabase permite codigos de 6 a 10 digitos (el proyecto usa 8 por defecto),
// por eso se acepta ese rango tal como lo exige el proveedor.

const OTP_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const OTP_CODE_RE = /^\d{6,10}$/;
const OTP_GENERIC_MESSAGE =
  'Si el correo está registrado, te enviamos un código de acceso. Revisa también la carpeta de spam.';

app.post('/api/auth/otp/request', async (req, res) => {
  const ip = getClientIp(req);
  const cleanEmail = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';

  if (!OTP_EMAIL_RE.test(cleanEmail)) {
    return res.status(400).json({ success: false, error: 'Ingresa un correo electrónico válido.' });
  }

  const ipLimit = checkRateLimit(`otp-request:${ip}`, 10, 15 * 60_000);
  const emailLimit = checkRateLimit(`otp-request-email:${cleanEmail}`, 5, 15 * 60_000);
  if (!ipLimit.allowed || !emailLimit.allowed) {
    logAuthEvent('LOGIN_OTP_LIMITADO', ip, 'solicitud de codigo excedio el limite');
    return res.status(429).json({
      success: false,
      error: 'Demasiadas solicitudes de código. Espera unos minutos antes de reintentar.'
    });
  }

  if (!isSupabaseConfigured) {
    return res.status(503).json({
      success: false,
      error: 'El acceso con código por correo no está disponible en este servidor.'
    });
  }

  try {
    const authUser = await findAuthUserByEmail(cleanEmail);
    if (authUser?.id) {
      const { data: profile } = await supabaseServer
        .from('profiles')
        .select('active')
        .eq('id', authUser.id)
        .maybeSingle();

      if (profile?.active === false) {
        logAuthEvent('LOGIN_OTP_IGNORADO', ip, 'cuenta inactiva');
      } else {
        const result = await supabaseAuthRequest('otp', {
          email: cleanEmail,
          create_user: false
        });
        logAuthEvent(
          'LOGIN_OTP_SOLICITADO',
          ip,
          `email=${cleanEmail} estado=${result.status}${result.error ? ` aviso=${result.error}` : ''}`
        );
      }
    } else {
      logAuthEvent('LOGIN_OTP_IGNORADO', ip, 'correo sin cuenta asociada');
    }
  } catch (err) {
    console.warn('Aviso solicitando código de acceso:', err);
  }

  return res.json({ success: true, data: { message: OTP_GENERIC_MESSAGE } });
});

app.post('/api/auth/otp/verify', async (req, res) => {
  const ip = getClientIp(req);
  const cleanEmail = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const cleanCode = typeof req.body?.code === 'string' ? req.body.code.replace(/\D/g, '').slice(0, 10) : '';

  if (!OTP_EMAIL_RE.test(cleanEmail)) {
    return res.status(400).json({ success: false, error: 'Ingresa un correo electrónico válido.' });
  }
  if (!OTP_CODE_RE.test(cleanCode)) {
    return res.status(400).json({
      success: false,
      error: 'Ingresa el código de acceso que enviamos a tu correo.'
    });
  }

  const ipLimit = checkRateLimit(`otp-verify:${ip}`, 20, 15 * 60_000);
  const emailLimit = checkRateLimit(`otp-verify-email:${cleanEmail}`, 10, 15 * 60_000);
  if (!ipLimit.allowed || !emailLimit.allowed) {
    logAuthEvent('LOGIN_OTP_LIMITADO', ip, 'verificacion de codigo excedio el limite');
    return res.status(429).json({
      success: false,
      error: `Demasiados intentos con el código. Espera ${Math.max(
        ipLimit.retryAfterSeconds,
        emailLimit.retryAfterSeconds
      )} segundos antes de reintentar.`
    });
  }

  if (!isSupabaseConfigured) {
    return res.status(503).json({
      success: false,
      error: 'El acceso con código por correo no está disponible en este servidor.'
    });
  }

  const verified = await supabaseAuthRequest('verify', {
    email: cleanEmail,
    token: cleanCode,
    type: 'email'
  });

  if (verified.error || !verified.data?.access_token) {
    logAuthEvent(
      'LOGIN_OTP_FALLIDO',
      ip,
      `email=${cleanEmail} motivo=${verified.error || 'sin token'}`
    );
    return res.status(401).json({
      success: false,
      error: 'El código es incorrecto o expiró. Solicita uno nuevo.'
    });
  }

  // Solo se aceptan sesiones emitidas por verificacion OTP (amr=otp).
  if (!isOtpAccessToken(verified.data.access_token)) {
    logAuthEvent('LOGIN_OTP_FALLIDO', ip, `email=${cleanEmail} motivo=token_no_otp`);
    return res.status(401).json({
      success: false,
      error: 'El código es incorrecto o expiró. Solicita uno nuevo.'
    });
  }

  const resolved = await resolveSessionUser(verified.data.access_token);
  if (!resolved) {
    try {
      await supabaseAuthRequest('logout', {}, 'POST', verified.data.access_token);
    } catch {
      // El token no se entrega al cliente y expira por sí solo.
    }
    logAuthEvent('LOGIN_OTP_FALLIDO', ip, `email=${cleanEmail} motivo=cuenta_no_habilitada`);
    return res.status(401).json({
      success: false,
      error: 'No se pudo iniciar sesión con este código. La cuenta puede estar inactiva o sin organización asignada.'
    });
  }

  const resolvedRole = resolved.role || 'admin';
  const resolvedOrgId = resolved.organizationId;
  const resolvedUserId = resolved.user?.id || '';

  resetRateLimit(`otp-verify:${ip}`);
  resetRateLimit(`otp-verify-email:${cleanEmail}`);

  // Mantiene la misma política de sesión única del Login A.
  await enforceSingleSessionOnLogin(
    req,
    verified.data.access_token,
    resolvedUserId,
    resolvedRole,
    resolvedOrgId,
    cleanEmail
  );

  setSessionCookie(res, SESSION_COOKIE, verified.data.access_token, req);
  if (verified.data.refresh_token) {
    setSessionCookie(res, REFRESH_COOKIE, verified.data.refresh_token, req);
  }
  const sessionId = issueOpaqueSession(
    verified.data.access_token,
    resolvedUserId,
    verified.data.refresh_token,
    false
  );

  logAuthEvent('LOGIN_OTP_OK', ip, `email=${cleanEmail} rol=${resolvedRole}`);

  if (sessionCache.has(verified.data.access_token)) {
    const entry = sessionCache.get(verified.data.access_token)!;
    entry.name = resolved.name || '';
    entry.permissions = resolved.permissions || resolveEffectivePermissions(resolvedRole, []);
  }

  return res.json({
    success: true,
    data: {
      user: { email: cleanEmail, id: resolvedUserId, name: resolved.name || '' },
      role: resolvedRole,
      organizationId: resolvedOrgId,
      permissions: resolved.permissions || resolveEffectivePermissions(resolvedRole, []),
      sessionId
    }
  });
});

/** Registro de cuenta, resuelto por el servidor. */
app.post('/api/auth/register', async (req, res) => {
  const ip = getClientIp(req);
  const limit = checkRateLimit(`register:${ip}`, 5, 60 * 60_000);
  if (!limit.allowed) {
    return res.status(429).json({
      success: false,
      error: `Demasiados registros desde esta conexión. Espera ${limit.retryAfterSeconds} segundos.`
    });
  }

  const { email, password, fullName, companyName, phone, address, role: requestedRole } = req.body || {};
  const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!cleanEmail || !password) {
    return res.status(400).json({ success: false, error: 'Correo y contraseña son obligatorios.' });
  }
  if (String(password).length < 6) {
    return res.status(400).json({ success: false, error: 'La contraseña debe tener al menos 6 caracteres.' });
  }
  if (!isSupabaseConfigured) {
    return res.status(503).json({ success: false, error: 'Supabase no está configurado en el servidor.' });
  }

  const cleanFullName = typeof fullName === 'string' ? fullName.trim() : '';
  const cleanCompanyName = typeof companyName === 'string' ? companyName.trim() : '';
  // Registro de negocio: quien crea la cuenta es automáticamente Gerente.
  // Solo los roles explícitos de comprador (tienda) quedan como cliente.
  const requestedRoleValue = String(requestedRole || '').trim().toLowerCase();
  const customerRequestRoles = new Set(['cliente', 'customer', 'viewer', 'visitante']);
  const targetRole = customerRequestRoles.has(requestedRoleValue) ? 'cliente' : 'gerente';

  if (await isEmailAlreadyRegistered(cleanEmail)) {
    logAuthEvent('REGISTRO_FALLIDO', ip, `email=${cleanEmail} motivo=correo ya registrado`);
    return res.status(409).json({ success: false, error: EMAIL_ALREADY_REGISTERED_ERROR });
  }

  const result = await supabaseAuthRequest('signup', {
    email: cleanEmail,
    password: String(password),
    data: {
      full_name: cleanFullName,
      company_name: cleanCompanyName,
      role: targetRole
    }
  });

  if (result.error) {
    if (isDuplicateEmailAuthError(result.error)) {
      logAuthEvent('REGISTRO_FALLIDO', ip, `email=${cleanEmail} motivo=correo ya registrado`);
      return res.status(409).json({ success: false, error: EMAIL_ALREADY_REGISTERED_ERROR });
    }
    logAuthEvent('REGISTRO_FALLIDO', ip, `email=${cleanEmail} motivo=${result.error}`);
    return res.status(400).json({ success: false, error: result.error });
  }

  // Si Supabase no devolvió access_token directo en signup, intentamos autenticar de inmediato
  let token = result.data?.access_token;
  let refreshToken = result.data?.refresh_token;

  if (!token) {
    const loginAttempt = await supabaseAuthRequest('token?grant_type=password', {
      email: cleanEmail,
      password: String(password)
    });
    if (loginAttempt.data?.access_token) {
      token = loginAttempt.data.access_token;
      refreshToken = loginAttempt.data.refresh_token;
    }
  }

  let resolvedOrgId = '';
  const newUserId = result.data?.user?.id;
  if (newUserId && isSupabaseConfigured) {
    // Buscar una membresía existente (p. ej. creada por un trigger antiguo).
    let membershipOrgId = '';
    let membershipRole = '';
    for (let attempt = 0; attempt < 10 && !membershipOrgId; attempt++) {
      const { data: mem } = await supabaseServer
        .from('organization_members')
        .select('organization_id, role')
        .eq('user_id', newUserId)
        .order('created_at', { ascending: true })
        .limit(1)
        .maybeSingle();
      if (mem?.organization_id) {
        membershipOrgId = mem.organization_id;
        membershipRole = mem.role || '';
        break;
      }
      await new Promise((r) => setTimeout(r, 200));
    }

    if (membershipOrgId) {
      resolvedOrgId = membershipOrgId;
      // Normalizar el rol de la membresía al rol real del registro (un trigger
      // antiguo podía dejar 'admin' cuando correspondía 'gerente').
      if (String(membershipRole || '').trim().toLowerCase() !== targetRole) {
        try {
          await supabaseServer
            .from('organization_members')
            .update({ role: targetRole })
            .eq('organization_id', membershipOrgId)
            .eq('user_id', newUserId);
        } catch (memUpdateErr) {
          console.warn('Aviso normalizando rol de membresía en registro:', memUpdateErr);
        }
      }
    } else {
      const orgName = cleanCompanyName || cleanFullName || cleanEmail.split('@')[0];
      // Generar slug URL-safe a partir del nombre de la empresa.
      const slugBase = orgName.toLowerCase().trim()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40) || 'tienda';
      const slug = slugBase + '-' + Date.now().toString(36);
      const { data: org, error: orgError } = await supabaseServer
        .from('organizations')
        .insert({ name: orgName.slice(0, 80), slug })
        .select('id, slug')
        .single();
      if (org?.id) {
        const { error: memInsertError } = await supabaseServer.from('organization_members').insert({
          organization_id: org.id,
          user_id: newUserId,
          role: targetRole
        });
        if (memInsertError) {
          // Puede haber una membresía creada en paralelo: se normaliza.
          const { data: existingMem } = await supabaseServer
            .from('organization_members')
            .select('organization_id, role')
            .eq('user_id', newUserId)
            .order('created_at', { ascending: true })
            .limit(1)
            .maybeSingle();
          if (existingMem?.organization_id) {
            resolvedOrgId = existingMem.organization_id;
            if (String(existingMem.role || '').trim().toLowerCase() !== targetRole) {
              try {
                await supabaseServer
                  .from('organization_members')
                  .update({ role: targetRole })
                  .eq('organization_id', existingMem.organization_id)
                  .eq('user_id', newUserId);
              } catch (memUpdateErr) {
                console.warn('Aviso normalizando rol de membresía en registro:', memUpdateErr);
              }
            }
          } else {
            console.warn('No se pudo crear la membresía del registro:', memInsertError);
          }
        } else {
          resolvedOrgId = org.id;
        }
      } else if (orgError) {
        console.warn('No se pudo crear la organización del registro:', orgError);
      }
    }

    // Sincronizar el perfil con el rol canónico del registro.
    const profilePayload = {
      id: newUserId,
      email: cleanEmail,
      full_name: cleanFullName || cleanEmail.split('@')[0],
      role: targetRole,
      active: true
    };
    try {
      const patchRes = await supabaseServiceRestRequest(
        `profiles?id=eq.${encodeURIComponent(newUserId)}`,
        {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: profilePayload
        }
      );
      const patchedRows =
        !patchRes.error && Array.isArray(patchRes.data) ? patchRes.data.length : 0;
      if (patchRes.error || patchedRows === 0) {
        const upsertRes = await supabaseServiceRestRequest('profiles', {
          method: 'POST',
          headers: { Prefer: 'resolution=merge-duplicates' },
          body: profilePayload
        });
        if (upsertRes.error) {
          console.warn('Aviso sincronizando perfil del registro:', upsertRes.error);
        }
      }
    } catch (profileSyncErr) {
      console.warn('Aviso sincronizando perfil del registro:', profileSyncErr);
    }
  }

  let sessionId: string | undefined;
  if (token) {
    await enforceSingleSessionOnLogin(
      req,
      token,
      result.data?.user?.id || '',
      targetRole,
      resolvedOrgId,
      cleanEmail
    );
    setSessionCookie(res, SESSION_COOKIE, token, req);
    if (refreshToken) {
      setSessionCookie(res, REFRESH_COOKIE, refreshToken, req);
    }
    sessionId = issueOpaqueSession(token, result.data?.user?.id || '', refreshToken, false);
  }

  // Asegurar persistencia local y rol si es usuario interno del negocio
  if (targetRole !== 'cliente') {
    const userDisplayName = cleanFullName || cleanEmail.split('@')[0];
    const adminUser = {
      id: newUserId || `usr-${cleanEmail.split('@')[0]}`,
      name: userDisplayName,
      email: cleanEmail,
      role: targetRole,
      title: targetRole === 'gerente' ? 'Director / Gerente' : 'Personal Asociado',
      active: true,
      initials: (userDisplayName || cleanEmail).slice(0, 2).toUpperCase(),
      permissions: defaultPermissionsForRole(targetRole),
      organization_id: resolvedOrgId,
      created_at: new Date().toISOString()
    };
    savePersistedUser(adminUser);
  }

  logAuthEvent('REGISTRO_OK', ip, `email=${cleanEmail} rol=${targetRole}`);
  res.json({
    success: true,
    requiresEmailConfirmation: !token,
    data: {
      user: { email: cleanEmail, id: newUserId || '', name: cleanFullName },
      role: targetRole,
      organizationId: resolvedOrgId,
      permissions: defaultPermissionsForRole(targetRole),
      ...(sessionId ? { sessionId } : {})
    }
  });
});

/** Sesion actual. */
app.get('/api/auth/session', async (req, res) => {
  const isHeartbeat = req.query.heartbeat === '1' || req.header('x-session-check') === 'heartbeat';
  const session = await resolveRequestSession(req, res as AuthenticatedResponse, {
    forceSessionCheck: true,
    updateActivity: !isHeartbeat
  });
  if (!session) {
    clearSessionCookie(res, SESSION_COOKIE, req);
    clearSessionCookie(res, REFRESH_COOKIE, req);
    const sid = readOpaqueSessionHeader(req);
    if (sid) opaqueSessions.delete(sid);
    return res.status(401).json({ success: false, error: 'Sin sesión activa.' });
  }

  const refreshCookie = readCookie(req, REFRESH_COOKIE);
  const existingSid = readOpaqueSessionHeader(req);
  const sessionId =
    existingSid && opaqueSessions.has(existingSid)
      ? existingSid
      : !isHeartbeat
        ? findOrIssueOpaqueSession(
            session.token,
            session.local ? session.local.sub : (session.remote!.user?.id || ''),
            refreshCookie || undefined,
            Boolean(session.local)
          )
        : undefined;

  if (session.local) {
    return res.json({
      success: true,
      data: {
        mode: 'local',
        user: { email: session.local.email, id: session.local.sub },
        role: session.local.role,
        organizationId: session.local.organizationId,
        permissions: defaultPermissionsForRole(session.local.role),
        ...(sessionId ? { sessionId } : {})
      }
    });
  }

  return res.json({
    success: true,
    data: {
      mode: 'supabase',
      user: {
        email: session.remote!.user?.email || '',
        id: session.remote!.user?.id || '',
        name:
          session.remote!.name ||
          session.remote!.user?.name ||
          session.remote!.user?.user_metadata?.full_name ||
          session.remote!.user?.user_metadata?.name ||
          ''
      },
      role: session.remote!.role,
      organizationId: session.remote!.organizationId,
      permissions: session.remote!.permissions || defaultPermissionsForRole(session.remote!.role),
      ...(sessionId ? { sessionId } : {})
    }
  });
});

/** Cambio de contraseña del usuario autenticado; valida la contraseña actual. */
app.post('/api/auth/change-password', authenticateSupabaseRequest, async (req: Request, res: AuthenticatedResponse) => {
  const ip = getClientIp(req);
  const ctx = res.locals.supabaseContext;

  if (!ctx || ctx.isLocalSession) {
    return res.status(400).json({
      success: false,
      error: 'La sesión local no usa contraseña de usuario. Inicia sesión con tu correo para cambiarla.'
    });
  }

  const userId = String(ctx.userId || '');
  const email = String(ctx.userEmail || '').trim().toLowerCase();
  if (!userId || !email) {
    return res.status(401).json({
      success: false,
      error: 'Sesión requerida. Inicia sesión para cambiar tu contraseña.'
    });
  }

  if (!isSupabaseConfigured) {
    return res.status(503).json({ success: false, error: 'Supabase no está configurado en el servidor.' });
  }

  const limit = checkRateLimit(`change-password:${userId}`, 5, 15 * 60_000);
  if (!limit.allowed) {
    return res.status(429).json({
      success: false,
      error: `Demasiados intentos. Espera ${limit.retryAfterSeconds} segundos antes de reintentar.`
    });
  }

  const { currentPassword, newPassword } = req.body || {};
  const current = typeof currentPassword === 'string' ? currentPassword : '';
  const next = typeof newPassword === 'string' ? newPassword : '';

  if (!current || !next) {
    return res.status(400).json({
      success: false,
      error: 'Debes indicar tu contraseña actual y la nueva contraseña.'
    });
  }
  if (next.length < 6) {
    return res.status(400).json({
      success: false,
      error: 'La nueva contraseña debe tener al menos 6 caracteres.'
    });
  }
  if (next.length > 72) {
    return res.status(400).json({
      success: false,
      error: 'La nueva contraseña no puede superar los 72 caracteres.'
    });
  }
  if (current === next) {
    return res.status(400).json({
      success: false,
      error: 'La nueva contraseña debe ser distinta a la actual.'
    });
  }

  // Verificar la contraseña actual con una sesión temporal que se revoca de inmediato.
  const verify = await supabaseAuthRequest('token?grant_type=password', {
    email,
    password: current
  });
  if (verify.error || !verify.data?.access_token) {
    logAuthEvent('CAMBIO_CLAVE_FALLIDO', ip, `usuario=${userId} motivo=clave_actual`);
    return res.status(400).json({ success: false, error: 'La contraseña actual no es correcta.' });
  }
  try {
    await supabaseAuthRequest('logout', {}, 'POST', verify.data.access_token);
  } catch {
    // La sesión temporal expira por sí sola si no se pudo revocar.
  }

  const { error: updateError } = await supabaseServer.auth.admin.updateUserById(userId, { password: next });
  if (updateError) {
    logAuthEvent('CAMBIO_CLAVE_ERROR', ip, `usuario=${userId} motivo=${updateError.message}`);
    return res.status(500).json({
      success: false,
      error: 'No se pudo actualizar la contraseña. Intenta nuevamente.'
    });
  }

  resetRateLimit(`change-password:${userId}`);
  logAuthEvent('CAMBIO_CLAVE_OK', ip, `usuario=${userId}`);
  return res.json({
    success: true,
    data: { message: 'Contraseña actualizada correctamente.' }
  });
});

/* ---------------------- Recuperación de clave de acceso ------------------- */
// Flujo: 1) se solicita el enlace por correo (respuesta genérica, nunca revela
// si el correo existe), 2) el enlace trae un token de Supabase que se canjea en
// el servidor y se guarda 10 min en una cookie httpOnly, 3) solo esa cookie
// permite fijar la nueva clave. El token nunca queda en la URL ni en storage.

const RECOVERY_COOKIE = 'frenyer_recovery';
const RECOVERY_COOKIE_MAX_AGE_MS = 10 * 60_000;
const RECOVERY_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Regla de la nueva clave en recuperación: 8-72, letra y número. */
function validateRecoveryPassword(value: string): string | null {
  if (!value) return 'Ingresa tu nueva contraseña.';
  if (value.length < 8) return 'La nueva contraseña debe tener al menos 8 caracteres.';
  if (value.length > 72) return 'La nueva contraseña no puede superar los 72 caracteres.';
  if (!/[A-Za-z]/.test(value) || !/[0-9]/.test(value)) {
    return 'La nueva contraseña debe incluir al menos una letra y un número.';
  }
  return null;
}

/** Origen público de la app para armar el enlace del correo. */
function requestOrigin(req: Request): string {
  const configured = String(process.env.APP_PUBLIC_URL || '').trim();
  if (configured) return configured.replace(/\/+$/, '');
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const proto = forwardedProto || (isHttpsRequest(req) ? 'https' : 'http');
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  return host ? `${proto}://${host}` : '';
}

/** Valida un token de recuperación contra Supabase y devuelve su usuario. */
async function resolveRecoveryUser(accessToken: string): Promise<{ id: string; email: string } | null> {
  if (!accessToken) return null;
  const result = await supabaseAuthRequest('user', null, 'GET', accessToken);
  if (result.error || !result.data?.id) return null;
  return {
    id: String(result.data.id),
    email: String(result.data.email || '').trim().toLowerCase()
  };
}

/**
 * Los enlaces de recuperación entregan un token OTP. Se exige ese origen para
 * que una sesión normal (amr=password) no sirva para cambiar la clave sin
 * conocer la anterior.
 */
function isOtpAccessToken(token: string): boolean {
  try {
    const part = token.split('.')[1];
    if (!part) return false;
    const payload = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    const amr = Array.isArray(payload?.amr) ? payload.amr : [];
    return amr.some((entry: any) => String(entry?.method || '').toLowerCase() === 'otp');
  } catch {
    return false;
  }
}

function clearRecoveryCookie(res: Response, req?: Request): void {
  res.clearCookie(RECOVERY_COOKIE, { httpOnly: true, sameSite: 'lax', path: '/' });
  res.clearCookie(RECOVERY_COOKIE, getSessionCookieOptions(req));
}

/** 1) Solicita el correo de recuperación. */
app.post('/api/auth/recovery/request', async (req, res) => {
  const ip = getClientIp(req);
  const cleanEmail = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';

  if (!RECOVERY_EMAIL_RE.test(cleanEmail)) {
    return res.status(400).json({ success: false, error: 'Ingresa un correo electrónico válido.' });
  }

  const ipLimit = checkRateLimit(`recovery-ip:${ip}`, 5, 15 * 60_000);
  const emailLimit = checkRateLimit(`recovery-email:${cleanEmail}`, 3, 15 * 60_000);
  if (!ipLimit.allowed || !emailLimit.allowed) {
    return res.status(429).json({
      success: false,
      error: 'Demasiadas solicitudes de recuperación. Espera unos minutos antes de reintentar.'
    });
  }

  if (!isSupabaseConfigured) {
    return res.status(503).json({
      success: false,
      error: 'La recuperación por correo no está disponible en este servidor.'
    });
  }

  // Respuesta idéntica exista o no la cuenta (evita enumerar correos).
  const genericResponse = {
    success: true,
    data: {
      message:
        'Si el correo está registrado, te enviamos un enlace para restablecer tu clave. Revisa también la carpeta de spam.'
    }
  };

  try {
    const authUser = await findAuthUserByEmail(cleanEmail);
    if (authUser?.id) {
      const origin = requestOrigin(req);
      const redirectQuery = origin
        ? `?redirect_to=${encodeURIComponent(`${origin}/recuperar-clave`)}`
        : '';
      const result = await supabaseAuthRequest(`recover${redirectQuery}`, { email: cleanEmail });
      logAuthEvent(
        'RECUPERACION_SOLICITADA',
        ip,
        `email=${cleanEmail} estado=${result.status}${result.error ? ` aviso=${result.error}` : ''}`
      );
    } else {
      logAuthEvent('RECUPERACION_IGNORADA', ip, 'correo sin cuenta asociada');
    }
  } catch (err) {
    console.warn('Aviso solicitando recuperación de clave:', err);
  }

  return res.json(genericResponse);
});

/** 2) Canjea el token del enlace por una cookie httpOnly de corta vida. */
app.post('/api/auth/recovery/verify', async (req, res) => {
  const ip = getClientIp(req);
  const limit = checkRateLimit(`recovery-verify:${ip}`, 10, 15 * 60_000);
  if (!limit.allowed) {
    return res.status(429).json({
      success: false,
      error: `Demasiados intentos. Espera ${limit.retryAfterSeconds} segundos antes de reintentar.`
    });
  }
  if (!isSupabaseConfigured) {
    return res.status(503).json({
      success: false,
      error: 'La recuperación por correo no está disponible en este servidor.'
    });
  }

  const tokenHash = typeof req.body?.tokenHash === 'string' ? req.body.tokenHash.trim() : '';
  const accessTokenInput = typeof req.body?.accessToken === 'string' ? req.body.accessToken.trim() : '';
  const invalidLink = () =>
    res.status(400).json({
      success: false,
      error: 'El enlace de recuperación es inválido o expiró. Solicita uno nuevo.'
    });

  let recoveryAccessToken = '';
  let resolved: { id: string; email: string } | null = null;

  if (tokenHash) {
    const verified = await supabaseAuthRequest('verify', { token_hash: tokenHash, type: 'recovery' });
    if (!verified.error && verified.data?.access_token) {
      recoveryAccessToken = String(verified.data.access_token);
      resolved = {
        id: String(verified.data.user?.id || ''),
        email: String(verified.data.user?.email || '').trim().toLowerCase()
      };
    }
  } else if (accessTokenInput && isOtpAccessToken(accessTokenInput)) {
    resolved = await resolveRecoveryUser(accessTokenInput);
    if (resolved) recoveryAccessToken = accessTokenInput;
  }

  if (!resolved?.id || !recoveryAccessToken) {
    logAuthEvent('RECUPERACION_ENLACE_INVALIDO', ip, 'token inválido o expirado');
    return invalidLink();
  }

  const { data: profile } = await supabaseServer
    .from('profiles')
    .select('active')
    .eq('id', resolved.id)
    .maybeSingle();
  if (profile?.active === false) {
    return res.status(403).json({
      success: false,
      error: 'La cuenta está inactiva. Contacta al Gerente de tu negocio.'
    });
  }

  res.cookie(RECOVERY_COOKIE, recoveryAccessToken, {
    ...getSessionCookieOptions(req),
    sameSite: 'lax' as const,
    maxAge: RECOVERY_COOKIE_MAX_AGE_MS
  });
  logAuthEvent('RECUPERACION_ENLACE_VALIDO', ip, `usuario=${resolved.id}`);
  return res.json({ success: true, data: { email: resolved.email } });
});

/** 3) Fija la nueva clave usando la cookie de recuperación y cierra sesiones. */
app.post('/api/auth/recovery/complete', async (req, res) => {
  const ip = getClientIp(req);
  const limit = checkRateLimit(`recovery-complete:${ip}`, 10, 15 * 60_000);
  if (!limit.allowed) {
    return res.status(429).json({
      success: false,
      error: `Demasiados intentos. Espera ${limit.retryAfterSeconds} segundos antes de reintentar.`
    });
  }

  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const passwordError = validateRecoveryPassword(password);
  if (passwordError) {
    return res.status(400).json({ success: false, error: passwordError });
  }

  const accessToken = readCookie(req, RECOVERY_COOKIE);
  const resolved = await resolveRecoveryUser(accessToken);
  if (!resolved) {
    clearRecoveryCookie(res, req);
    return res.status(400).json({
      success: false,
      error: 'El enlace de recuperación es inválido o expiró. Solicita uno nuevo.'
    });
  }

  const adminClient = getSupabaseAdminClient();
  if (!adminClient) {
    return res.status(503).json({
      success: false,
      error: 'La recuperación no está disponible: falta configuración del servidor.'
    });
  }

  const { error: updateError } = await adminClient.auth.admin.updateUserById(resolved.id, { password });
  if (updateError) {
    logAuthEvent('RECUPERACION_ERROR', ip, `usuario=${resolved.id} motivo=${updateError.message}`);
    return res.status(500).json({
      success: false,
      error: 'No se pudo actualizar la contraseña. Solicita un nuevo enlace e intenta otra vez.'
    });
  }

  // Cerrar todas las sesiones del usuario: la clave anterior deja de servir.
  try {
    await supabaseAuthRequest('logout?scope=global', {}, 'POST', accessToken);
  } catch {
    // La revocación en app_sessions y la memoria local cubren el resto.
  }
  if (appSessionsTableReady !== false) {
    try {
      await supabaseServer
        .from('app_sessions')
        .update({ revoked_at: new Date().toISOString() })
        .eq('user_id', resolved.id)
        .is('revoked_at', null);
    } catch (revokeErr) {
      console.warn('Aviso revocando sesiones tras recuperación:', revokeErr);
    }
  }
  purgeSessionMemoryByUser(resolved.id);

  clearRecoveryCookie(res, req);
  resetRateLimit(`recovery-complete:${ip}`);
  logAuthEvent('RECUPERACION_COMPLETADA', ip, `usuario=${resolved.id}`);
  return res.json({
    success: true,
    data: { message: 'Contraseña actualizada. Inicia sesión con tu nueva clave.' }
  });
});

/** Lista las organizaciones a las que pertenece el usuario autenticado. */
app.get('/api/auth/organizations', authenticateSupabaseRequest, async (req, res: AuthenticatedResponse) => {
  const userId = res.locals.supabaseContext?.userId;
  if (!userId) {
    return res.status(401).json({ success: false, error: 'Usuario no identificado.' });
  }

  // Sesiones locales (admin de desarrollo) no tienen fila en auth.users ni
  // organization_members: se resuelve la org por defecto del contexto.
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId);
  if (!isUuid) {
    const orgId = res.locals.supabaseContext?.organizationId;
    if (!orgId) {
      return res.json({ success: true, data: [], activeOrganizationId: null });
    }
    const { data: org } = await supabaseServer
      .from('organizations')
      .select('id, name, slug')
      .eq('id', orgId)
      .maybeSingle();
    const single = org
      ? [{ id: org.id, name: org.name, slug: org.slug || buildSlugFromName(org.name), role: res.locals.supabaseContext?.role || 'admin', isActive: true }]
      : [];
    return res.json({ success: true, data: single, activeOrganizationId: org?.id || null });
  }

  try {
    // Obtener todas las membresias del usuario con datos de la organizacion
    const { data: members, error: membersError } = await supabaseServer
      .from('organization_members')
      .select('organization_id, role, created_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: true });

    if (membersError) throw membersError;

    if (!members || members.length === 0) {
      return res.json({ success: true, data: [], activeOrganizationId: null });
    }

    const orgIds = members.map((m) => m.organization_id);

    const { data: orgs, error: orgsError } = await supabaseServer
      .from('organizations')
      .select('id, name, slug, created_at')
      .in('id', orgIds)
      .order('name');

    if (orgsError) throw orgsError;

    // Obtener la organizacion activa del perfil
    const { data: profile } = await supabaseServer
      .from('profiles')
      .select('active_organization_id')
      .eq('id', userId)
      .maybeSingle();

    const activeOrgId = profile?.active_organization_id || null;

    const data = (orgs || []).map((org: any) => ({
      id: org.id,
      name: org.name,
      slug: org.slug || null,
      role: members.find((m: any) => m.organization_id === org.id)?.role || 'miembro',
      isActive: org.id === activeOrgId
    }));

    return res.json({ success: true, data, activeOrganizationId: activeOrgId });
  } catch (err: any) {
    console.warn('Error listando organizaciones del usuario:', err);
    return res.status(500).json({ success: false, error: 'No se pudieron cargar las organizaciones.' });
  }
});

/** Establece la organizacion activa del usuario autenticado. */
app.patch('/api/auth/organization/active', authenticateSupabaseRequest, async (req, res: AuthenticatedResponse) => {
  const userId = res.locals.supabaseContext?.userId;
  const { organizationId } = req.body || {};
  if (!userId) {
    return res.status(401).json({ success: false, error: 'Usuario no identificado.' });
  }
  if (!organizationId || typeof organizationId !== 'string') {
    return res.status(400).json({ success: false, error: 'organization_id es obligatorio.' });
  }

  // Verificar que el usuario es miembro de esa organizacion
  try {
    const { data: member, error: memberError } = await supabaseServer
      .from('organization_members')
      .select('organization_id')
      .eq('user_id', userId)
      .eq('organization_id', organizationId)
      .maybeSingle();

    if (memberError) throw memberError;
    if (!member) {
      return res.status(403).json({ success: false, error: 'No eres miembro de esta organizacion.' });
    }

    // Actualizar active_organization_id en profiles (upsert por si no existe fila)
    const { error: upsertError } = await supabaseServer
      .from('profiles')
      .upsert(
        { id: userId, active_organization_id: organizationId },
        { onConflict: 'id' }
      );

    if (upsertError) throw upsertError;

    // Invalidar cache de sesion para que la próxima resolveRequestSession use la nueva org
    sessionCache.delete(req.headers.cookie || '');
    // No podemos borrar por token facilmente aqui, pero el proximo request
    // a /api/auth/session refrescara el contexto.

    return res.json({ success: true, data: { organizationId, active: true } });
  } catch (err: any) {
    console.warn('Error estableciendo organizacion activa:', err);
    return res.status(500).json({ success: false, error: 'No se pudo cambiar la organizacion activa.' });
  }
});

/** Invalida todo rastro en memoria de un token de sesion. */
function purgeSessionMemoryByToken(token: string): void {
  const tokenHash = hashSessionToken(token);
  sessionCache.delete(token);
  sessionInflight.delete(token);
  sessionActivity.delete(tokenHash);
  lastSessionsSyncAt.delete(tokenHash);
  purgeOpaqueSessionsByToken(token);
}

/** Cierre de sesion. */
app.post('/api/auth/logout', async (req, res) => {
  const ip = getClientIp(req);
  const token = readSessionToken(req);

  if (token) {
    const localPayload = verifyLocalSessionToken(token);
    if (localPayload?.jti && activeLocalSessionBySub.get(localPayload.sub) === localPayload.jti) {
      activeLocalSessionBySub.delete(localPayload.sub);
    } else if (!localPayload && isSupabaseConfigured) {
      await revokeTrackedAppSession(hashSessionToken(token), token);
      // Revocar la sesion ACTIVA en Supabase: el JWT y su refresh quedan anulos.
      try {
        await supabaseAuthRequest('logout', {}, 'POST', token);
      } catch (err) {
        logAuthEvent('LOGOUT_AVISO', ip, `revocacion supabase=${err instanceof Error ? err.message : 'error'}`);
      }
    }
    purgeSessionMemoryByToken(token);
  }

  const sid = readOpaqueSessionHeader(req);
  if (sid) opaqueSessions.delete(sid);
  clearSessionCookie(res, SESSION_COOKIE, req);
  clearSessionCookie(res, REFRESH_COOKIE, req);
  logAuthEvent('LOGOUT', ip, 'sesion cerrada y token revocado');
  res.json({ success: true });
});

/** Cierra TODAS las sesiones activas del usuario en todos sus dispositivos. */
app.post('/api/auth/logout-all', async (req, res) => {
  const ip = getClientIp(req);
  const session = await resolveRequestSession(req, res as AuthenticatedResponse);
  if (!session) {
    return res.status(401).json({ success: false, error: 'Sesión requerida. Inicia sesión para acceder a esta información.' });
  }

  if (session.local) {
    activeLocalSessionBySub.delete(session.local.sub);
    // El modo local no registra sesiones en servidor: solo limpia este equipo.
    clearSessionCookie(res, SESSION_COOKIE, req);
    clearSessionCookie(res, REFRESH_COOKIE, req);
    logAuthEvent('LOGOUT_ALL', ip, `modo=local email=${session.local.email}`);
    return res.json({ success: true, data: { mode: 'local', scope: 'este dispositivo (el modo local no registra sesiones en servidor)' } });
  }

  const userId = session.remote?.user?.id || '';
  if (!userId) {
    return res.status(401).json({ success: false, error: 'Sesión requerida. Inicia sesión para acceder a esta información.' });
  }

  // 1) Revocar todas las sesiones del usuario en Supabase.
  if (isSupabaseConfigured) {
    try {
      await supabaseAuthRequest('logout?scope=global', {}, 'POST', session.token);
    } catch (err) {
      logAuthEvent('LOGOUT_AVISO', ip, `revocacion supabase=${err instanceof Error ? err.message : 'error'}`);
    }
  }

  // 2) Revocar el registro de TODAS las sesiones del usuario (best effort;
  // requiere la migracion 0029). Las demas instancias detectan la marca en <=10 s.
  if (appSessionsTableReady !== false) {
    try {
      await supabaseRestRequest(
        `app_sessions?user_id=eq.${userId}&revoked_at=is.null`,
        { method: 'PATCH', body: { revoked_at: new Date().toISOString() } },
        session.token
      );
    } catch (err) {
      logAuthEvent('LOGOUT_AVISO', ip, `revocacion registro=${err instanceof Error ? err.message : 'error'}`);
    }
  }

  // 3) Purgar la memoria de esta instancia y limpiar cookies de este equipo.
  purgeSessionMemoryByUser(userId);
  clearSessionCookie(res, SESSION_COOKIE, req);
  clearSessionCookie(res, REFRESH_COOKIE, req);
  logAuthEvent('LOGOUT_ALL', ip, `usuario=${userId}`);
  res.json({ success: true, data: { mode: 'supabase', scope: 'todas las sesiones del usuario' } });
});

/** Ingreso con clave de acceso (modo local, sin Supabase). */
app.post('/api/auth/local-login', async (req, res) => {
  const ip = getClientIp(req);

  if (!ACCESS_KEY) {
    return res.status(503).json({
      success: false,
      error: 'El acceso directo no está habilitado en este servidor.'
    });
  }

  const limit = checkRateLimit(`local-login:${ip}`, 5, 15 * 60_000);
  if (!limit.allowed) {
    return res.status(429).json({
      success: false,
      error: `Demasiados intentos fallidos. Espera ${limit.retryAfterSeconds} segundos antes de reintentar.`
    });
  }

  const { accessKey, email } = req.body || {};
  const candidate = typeof accessKey === 'string' ? accessKey.trim() : '';
  if (!candidate) {
    return res.status(400).json({ success: false, error: 'Ingresa la clave de acceso.' });
  }

  // La clave de acceso es UNA sola y vive en una variable de entorno
  // (FRENYER_ACCESS_KEY). Nunca aceptar claves literales de respaldo.
  const isMasterKeyMatch = ACCESS_KEY && safeCompare(candidate, ACCESS_KEY);
  if (!isMasterKeyMatch) {
    logAuthEvent('ACCESO_LOCAL_FALLIDO', ip, 'clave incorrecta');
    return res.status(401).json({ success: false, error: 'Clave de acceso incorrecta.' });
  }

  const cleanEmail = typeof email === 'string' && email.trim() ? email.trim().toLowerCase() : 'operador@frenyer.local';
  const jti = crypto.randomUUID();
  const payload: LocalSessionPayload = {
    sub: `local-${crypto.createHash('sha256').update(cleanEmail).digest('hex').slice(0, 16)}`,
    email: cleanEmail,
    role: 'admin',
    organizationId: '00000000-0000-0000-0000-000000000001',
    exp: Date.now() + SESSION_MAX_AGE_MS,
    jti
  };

  resetRateLimit(`local-login:${ip}`);
  purgeOpaqueSessionsByUser(payload.sub);
  activeLocalSessionBySub.set(payload.sub, jti);
  const localToken = signLocalSession(payload);
  setSessionCookie(res, SESSION_COOKIE, localToken, req);
  const sessionId = issueOpaqueSession(localToken, payload.sub, undefined, true);
  logAuthEvent('ACCESO_LOCAL_OK', ip, `email=${cleanEmail}`);

  res.json({
    success: true,
    data: {
      mode: 'local',
      user: { email: cleanEmail, id: payload.sub },
      role: payload.role,
      organizationId: payload.organizationId,
      permissions: defaultPermissionsForRole(payload.role),
      sessionId
    }
  });
});

/** Inicio de sesion con Google: el servidor gestiona todo el intercambio con Supabase. */
app.get('/api/auth/google', (req, res) => {
  if (!isSupabaseConfigured) {
    return res.status(503).json({ success: false, error: 'Supabase no está configurado en el servidor.' });
  }

  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  const redirectTo = `${getRequestOrigin(req)}/api/auth/google/callback`;

  res.cookie('frenyer_pkce', codeVerifier, {
    ...getSessionCookieOptions(req),
    maxAge: 10 * 60 * 1000
  });

  const authorizeUrl = new URL(`${SUPABASE_URL}/auth/v1/authorize`);
  authorizeUrl.searchParams.set('provider', 'google');
  authorizeUrl.searchParams.set('redirect_to', redirectTo);
  authorizeUrl.searchParams.set('code_challenge', codeChallenge);
  authorizeUrl.searchParams.set('code_challenge_method', 'S256');
  authorizeUrl.searchParams.set('access_type', 'offline');
  authorizeUrl.searchParams.set('prompt', 'consent');

  res.redirect(authorizeUrl.toString());
});

/** Callback de Google: el servidor intercambia el codigo por tokens y fija las cookies. */
app.get('/api/auth/google/callback', async (req, res) => {
  const ip = getClientIp(req);
  const code = typeof req.query.code === 'string' ? req.query.code : '';
  const errorDescription = typeof req.query.error_description === 'string' ? req.query.error_description : '';

  if (errorDescription) {
    logAuthEvent('GOOGLE_FALLIDO', ip, errorDescription);
    return res.redirect(`/login?error=${encodeURIComponent('No se pudo iniciar sesión con Google.')}`);
  }

  const codeVerifier = readCookie(req, 'frenyer_pkce');
  clearSessionCookie(res, 'frenyer_pkce', req);

  if (!code || !codeVerifier) {
    logAuthEvent('GOOGLE_FALLIDO', ip, 'codigo o verificador ausente');
    return res.redirect(`/login?error=${encodeURIComponent('La sesión con Google expiró. Intenta de nuevo.')}`);
  }

  const result = await supabaseAuthRequest('token?grant_type=pkce', {
    client_id: SUPABASE_ANON_KEY,
    code,
    code_verifier: codeVerifier,
    grant_type: 'pkce'
  });

  if (result.error || !result.data?.access_token) {
    logAuthEvent('GOOGLE_FALLIDO', ip, `motivo=${result.error || 'sin token'}`);
    return res.redirect(`/login?error=${encodeURIComponent('No se pudo completar el inicio de sesión con Google.')}`);
  }

  const resolved = await resolveSessionUser(result.data.access_token);
  if (!resolved) {
    return res.redirect(`/login?error=${encodeURIComponent('Tu usuario no tiene una organización asignada.')}`);
  }
  await enforceSingleSessionOnLogin(
    req,
    result.data.access_token,
    resolved.user?.id || '',
    resolved.role || 'cliente',
    resolved.organizationId,
    resolved.user?.email || ''
  );

  setSessionCookie(res, SESSION_COOKIE, result.data.access_token, req);
  if (result.data.refresh_token) {
    setSessionCookie(res, REFRESH_COOKIE, result.data.refresh_token, req);
  }

  logAuthEvent('GOOGLE_OK', ip, `email=${resolved?.user?.email || 'desconocido'}`);

  res.redirect('/dashboard');
});

// ---------------------------------------------------------------------------
// CUSTOMER & ADMIN AUTH/USER MANAGEMENT ROUTES
// ---------------------------------------------------------------------------

// Customer Registration
app.post('/api/auth/customer/register', async (req, res) => {
  const { email, password, full_name, company_name, phone, address } = req.body;
  
  try {
    let authUser: any = null;

    // Intentar con admin createUser si está disponible
    try {
      const { data: adminData, error: adminError } = await supabaseServer.auth.admin.createUser({
        email,
        password,
        user_metadata: { role: 'cliente', full_name, company_name: company_name || '' },
        email_confirm: true 
      });
      if (!adminError && adminData?.user) {
        authUser = adminData.user;
      }
    } catch {
      // Si auth.admin requiere Bearer token/service_role, recurrir al signUp estándar
    }

    // Fallback a signUp estándar con clave anónima (Alternativa 3)
    if (!authUser) {
      const { data: signData, error: signError } = await supabaseServer.auth.signUp({
        email,
        password,
        options: {
          data: { role: 'cliente', full_name, company_name: company_name || '' }
        }
      });
      if (signError) throw signError;
      authUser = signData.user;
    }

    // Insertar en public.shop_customers si es posible
    if (authUser?.id) {
      try {
        await supabaseServer
          .from('shop_customers')
          .insert({ id: authUser.id, email, full_name, phone, address });
      } catch (insertErr) {
        console.warn('Aviso guardando en shop_customers:', insertErr);
      }
    }

    res.json({ success: true, user: authUser });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// Admin: Add User (Internal)
app.post('/api/admin/users/add', authenticateSupabaseRequest, async (req, res) => {
  const { email, password, full_name, role } = req.body;

  const roleVal = String(res.locals.supabaseContext?.role || '').toLowerCase();
  // Solo la familia administrativa puede crear usuarios internos.
  if (!adminFamilyRoles.has(roleVal)) {
    return res.status(403).json({ success: false, error: 'No autorizado' });
  }

  try {
    const { data, error } = await supabaseServer.auth.admin.createUser({
      email,
      password,
      user_metadata: { full_name, role },
      email_confirm: true
    });
    if (error) throw error;
    res.json({ success: true, user: data.user });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// Admin: Update User (Internal)
app.patch('/api/admin/users/:id', authenticateSupabaseRequest, async (req, res) => {
  const { id } = req.params;
  const { password, full_name, role } = req.body;

  const ctx = res.locals.supabaseContext;
  const roleVal = String(ctx?.role || '').toLowerCase();
  if (!adminFamilyRoles.has(roleVal)) {
    return res.status(403).json({ success: false, error: 'No autorizado' });
  }

  // Fuera de la administración interna, solo se gestionan usuarios de la
  // propia organización: nunca se toca la cuenta de otro inquilino.
  if (!isInternalAdminEmail(ctx?.userEmail)) {
    const { data: membership, error: membershipError } = await supabaseServer
      .from('organization_members')
      .select('organization_id')
      .eq('user_id', id)
      .eq('organization_id', ctx?.organizationId || '')
      .maybeSingle();
    if (membershipError || !membership) {
      return res.status(404).json({ success: false, error: 'Usuario no encontrado en tu organización.' });
    }
  }

  try {
    const updatePayload: any = { user_metadata: { full_name, role } };
    if (password) {
      updatePayload.password = password;
    }
    
    const { data, error } = await supabaseServer.auth.admin.updateUserById(id, updatePayload);
    if (error) throw error;
    res.json({ success: true, user: data.user });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// ---------------------------------------------------------------------------
// RESPALDO GENERAL (descarga Excel / JSON)
// ---------------------------------------------------------------------------
/** Lee un archivo JSON del respaldo local; [] si no existe o está corrupto. */
function readLocalBackupJson(fileName: string): any[] {
  try {
    const file = path.resolve(DATA_DIR, fileName);
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
      return Array.isArray(parsed) ? parsed : [];
    }
  } catch {}
  return [];
}

/**
 * Consulta una tabla del respaldo SIEMPRE acotada al inquilino de la sesión.
 * `scope.filter` es el filtro PostgREST (organización o fila padre del
 * inquilino) y `scope.belongs` decide qué filas del respaldo local pertenecen
 * a ese inquilino. Nunca se consulta con la clave de servicio sin ese filtro.
 */
async function backupTable(
  res: AuthenticatedResponse,
  table: string,
  localFile: string,
  scope: { filter: string; belongs: (row: any) => boolean } | null,
  order: string = 'created_at.desc'
): Promise<{ rows: any[]; origen: string }> {
  if (!scope) return { rows: [], origen: 'sin-filas-del-inquilino' };
  const endpoint = `${table}?select=*&order=${encodeURIComponent(order)}&limit=10000&${scope.filter}`;
  try {
    const auth = await authenticatedSupabaseRestRequest(res, endpoint);
    if (!auth.error && Array.isArray(auth.data) && auth.data.length > 0) {
      return { rows: auth.data, origen: 'supabase-sesion' };
    }
  } catch {}

  // Respaldo con clave de servicio: el MISMO endpoint filtrado. Si la lectura
  // con sesión falla, se reintenta, pero nunca sin el filtro del inquilino.
  try {
    const backup = await supabaseServiceRestRequest(endpoint);
    if (!backup.error && Array.isArray(backup.data) && backup.data.length > 0) {
      return { rows: backup.data, origen: 'supabase-service' };
    }
  } catch {}

  return { rows: readLocalBackupJson(localFile).filter(scope.belongs), origen: 'local' };
}

const XML_SAFE: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
function xmlEscape(value: any): string {
  return String(value ?? '').replace(/[&<>"]/g, (c) => XML_SAFE[c] || c);
}

/** Convierte filas en una hoja SpreadsheetML (Excel la abre nativamente). */
function backupSheet(name: string, rows: any[]): string {
  const safeName = xmlEscape(name).replace(/[\\\/\?\*\[\]:]/g, '-').slice(0, 31) || 'Datos';
  const headers: string[] = [];
  rows.forEach((r) => {
    Object.keys(r || {}).forEach((k) => {
      if (!headers.includes(k) && headers.length < 40) headers.push(k);
    });
  });
  const cols = headers.length > 0 ? headers : ['sin_datos'];
  const esc = (v: string) => v.replace(/_x005F_/g, 'x');
  const cells = (row: any) =>
    cols
      .map((c) => {
        const raw = row?.[c];
        if (raw === null || raw === undefined || raw === '') return `<Cell/>`;
        if (typeof raw === 'number' && isFinite(raw)) {
          return `<Cell><Data ss:Type="Number">${raw}</Data></Cell>`;
        }
        if (typeof raw === 'boolean') {
          return `<Cell><Data ss:Type="String">${raw ? 'SÍ' : 'NO'}</Data></Cell>`;
        }
        // Objetos/arrays (JSON) y textos: sanitizar y limitar longitud
        const text = typeof raw === 'object' ? JSON.stringify(raw) : String(raw);
        return `<Cell><Data ss:Type="String">${xmlEscape(text.slice(0, 800))}</Data></Cell>`;
      })
      .join('');

  const headerRow = `<Row>${cols.map((c) => `<Cell><Data ss:Type="String">${esc(xmlEscape(c))}</Data></Cell>`).join('')}</Row>`;
  const bodyRows = rows.map((r) => `<Row>${cells(r)}</Row>`).join('');

  return `<Worksheet ss:Name="${esc(xmlEscape(safeName))}"><Table>${headerRow}${bodyRows}</Table></Worksheet>`;
}

app.get('/api/backup', async (req, res: AuthenticatedResponse) => {
  try {
    const format = String((req.query as any).format || 'json').toLowerCase();
    const orgId = res.locals.supabaseContext?.organizationId;
    if (!orgId) {
      return res.status(403).json({ success: false, error: 'Sin organización asignada.' });
    }

    const secciones: Array<{ titulo: string; tabla: string; archivo: string; hoja: string }> = [
      { titulo: 'Ventas (facturas y notas)', tabla: 'sales', archivo: 'sales.json', hoja: 'Ventas' },
      { titulo: 'Artículos vendidos', tabla: 'sale_items', archivo: 'sale_items.json', hoja: 'Articulos Vendidos' },
      { titulo: 'Pagos de ventas', tabla: 'payments', archivo: 'payments.json', hoja: 'Pagos Ventas' },
      { titulo: 'Pedidos', tabla: 'orders', archivo: 'orders.json', hoja: 'Pedidos' },
      { titulo: 'Cotizaciones', tabla: 'quotes', archivo: 'quotes.json', hoja: 'Cotizaciones' },
      { titulo: 'Movimientos bancarios', tabla: 'bank_movements', archivo: 'bank_movements.json', hoja: 'Mov Bancarios' },
      { titulo: 'Cuentas bancarias', tabla: 'bank_accounts', archivo: 'bank_accounts.json', hoja: 'Ctas Bancarias' },
      { titulo: 'Cuentas por cobrar', tabla: 'accounts_receivable', archivo: 'accounts_receivable.json', hoja: 'Ctas por Cobrar' },
      { titulo: 'Abonos CxC', tabla: 'receivable_payments', archivo: 'receivable_payments.json', hoja: 'Abonos CxC' },
      { titulo: 'Cuentas por pagar', tabla: 'accounts_payable', archivo: 'accounts_payable.json', hoja: 'Ctas por Pagar' },
      { titulo: 'Pagos a proveedores', tabla: 'payable_payments', archivo: 'payable_payments.json', hoja: 'Pagos Proveedores' },
      { titulo: 'Clientes', tabla: 'customers', archivo: 'customers.json', hoja: 'Clientes' },
      { titulo: 'Proveedores', tabla: 'suppliers', archivo: 'suppliers.json', hoja: 'Proveedores' },
      { titulo: 'Inventario (productos)', tabla: 'products', archivo: 'products.json', hoja: 'Inventario' },
      { titulo: 'Movimientos de inventario', tabla: 'inventory_movements', archivo: 'inventory_movements.json', hoja: 'Mov Inventario' },
      { titulo: 'Gastos', tabla: 'expenses', archivo: 'expenses.json', hoja: 'Gastos' },
      { titulo: 'Categorías de gasto', tabla: 'expense_categories', archivo: 'expense_categories.json', hoja: 'Categorias Gasto' }
    ];

    // Ids de las filas padre del inquilino, para acotar las tablas hijas
    // (sale_items, payments, abonos) que no tienen organization_id propio.
    const tenantIds = async (table: string): Promise<string[]> => {
      const r = await authenticatedSupabaseRestRequest(res, `${table}?select=id&limit=10000`);
      return !r.error && Array.isArray(r.data) ? r.data.map((row: any) => row.id).filter(Boolean) : [];
    };
    const [saleIds, receivableIds, payableIds] = await Promise.all([
      tenantIds('sales'),
      tenantIds('accounts_receivable'),
      tenantIds('accounts_payable')
    ]);

    const orgScope = () => ({
      filter: `organization_id=eq.${encodeURIComponent(orgId)}`,
      belongs: (row: any) => !!row && row.organization_id === orgId
    });
    const childScope = (column: string, ids: string[]) =>
      ids.length === 0
        ? null
        : {
            filter: `${column}=in.(${ids.map((id) => encodeURIComponent(id)).join(',')})`,
            belongs: (row: any) => !!row && ids.includes(String(row[column]))
          };

    const scopes: Record<string, { filter: string; belongs: (row: any) => boolean } | null> = {
      sales: orgScope(),
      sale_items: childScope('sale_id', saleIds),
      payments: childScope('sale_id', saleIds),
      orders: orgScope(),
      quotes: orgScope(),
      bank_movements: orgScope(),
      bank_accounts: orgScope(),
      accounts_receivable: orgScope(),
      receivable_payments: childScope('receivable_id', receivableIds),
      accounts_payable: orgScope(),
      payable_payments: childScope('payable_id', payableIds),
      customers: orgScope(),
      suppliers: orgScope(),
      products: orgScope(),
      inventory_movements: orgScope(),
      expenses: orgScope(),
      expense_categories: orgScope()
    };

    const stamps = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    const filenameBase = `frenyer-respaldo-${stamps}`;

    if (format === 'excel' || format === 'xls' || format === 'excel-xml') {
      const sheets: string[] = [];
      const resumen: Array<{ seccion: string; filas: number; origen: string }> = [];
      for (const s of secciones) {
        const { rows, origen } = await backupTable(res, s.tabla, s.archivo, scopes[s.tabla] ?? null);
        sheets.push(backupSheet(s.hoja, rows));
        resumen.push({ seccion: s.titulo, filas: rows.length, origen });
      }
      // Hoja 0: resumen del respaldo
      sheets.unshift(
        backupSheet(
          'Resumen',
          resumen.map((r) => ({ Seccion: r.seccion, Filas: r.filas, Origen: r.origen, Generado: new Date().toISOString() }))
        )
      );
      const xml = `<?xml version="1.0"?><?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
<Styles><Style ss:ID="h"><Font ss:Bold="1"/></Style></Styles>
${sheets.join('\n')}
</Workbook>`;

      res.setHeader('Content-Type', 'application/vnd.ms-excel; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${filenameBase}.xls"`);
      return res.status(200).send(xml);
    }

    // JSON: todo el respaldo en un archivo
    const data: Record<string, any[]> = {};
    const resumen: Array<{ seccion: string; filas: number; origen: string }> = [];
    for (const s of secciones) {
      const { rows, origen } = await backupTable(res, s.tabla, s.archivo, scopes[s.tabla] ?? null);
      data[s.hoja] = rows;
      resumen.push({ seccion: s.titulo, filas: rows.length, origen });
    }

    res.setHeader('Content-Disposition', `attachment; filename="${filenameBase}.json"`);
    return res.status(200).json({
      success: true,
      generado: new Date().toISOString(),
      organizacion: res.locals.supabaseContext?.organizationId || null,
      usuario: res.locals.supabaseContext?.userEmail || null,
      resumen,
      data
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'No se pudo generar el respaldo.' });
  }
});

// ---------------------------------------------------------------------------
// SINCRONIZACIÓN OFFLINE (IndexedDB/Dexie <-> Supabase vía backend)
// ---------------------------------------------------------------------------
const SYNC_MIGRATION_REQUIRED_MESSAGE =
  'La base de datos aún no está preparada para la sincronización offline. Aplica la migración 0053_offline_sync_preparation.sql.';

type SyncPushApplyOutcome =
  | { ok: true; record: any }
  | { ok: false; status: number; code: string; error: string };

function mapSyncDbFailure(result: { status?: number; error?: string }): SyncPushApplyOutcome {
  const message = result.error || `HTTP ${result.status || 500}`;
  if (isMissingSyncSchemaError(message)) {
    return {
      ok: false,
      status: 409,
      code: 'SYNC_MIGRATION_REQUIRED',
      error: SYNC_MIGRATION_REQUIRED_MESSAGE
    };
  }
  const status = result.status && result.status >= 400 ? result.status : 502;
  return {
    ok: false,
    status,
    code: 'SYNC_OPERATION_FAILED',
    error: message
  };
}

async function resolveTransactionRateForCapturedAt(
  orgId: string,
  capturedAt: string
): Promise<{ rate: number; source: 'MANUAL' | 'CERTIFICADA' }> {
  const capturedMs = Date.parse(capturedAt);
  if (!Number.isFinite(capturedMs)) {
    return resolveTransactionRate(null, orgId);
  }
  const capturedIso = new Date(capturedMs).toISOString();
  const dayKey = caracasDateKey(capturedIso);
  try {
    const result = await supabaseServiceRestRequest(
      `exchange_rates?organization_id=eq.${encodeURIComponent(orgId)}&select=rate,is_future_rate,source,observed_at,created_at&created_at=lte.${encodeURIComponent(capturedIso)}&order=created_at.desc,observed_at.desc&limit=20`
    );
    const rows = Array.isArray(result.data) ? result.data : [];
    const manual = rows.find((row: any) => {
      if (String(row?.source || '').toUpperCase() !== 'MANUAL') return false;
      return caracasDateKey(row?.created_at || row?.observed_at || '') === dayKey && isUsableRate(row?.rate);
    });
    if (manual) return { rate: roundRate(manual.rate), source: 'MANUAL' };
    const bcv = rows.find((row: any) => {
      const source = String(row?.source || '').toUpperCase();
      return source !== 'MANUAL' && isUsableRate(row?.rate);
    });
    if (bcv) return { rate: roundRate(bcv.rate), source: 'CERTIFICADA' };
  } catch {
    // fallback a tasa vigente
  }
  await ensureRatesReadyForOrg(orgId);
  return resolveTransactionRate(null, orgId);
}

async function executeOfflineSaleCreateCommand(
  res: AuthenticatedResponse,
  organizationId: string,
  operation: SyncCommandOperation
): Promise<SyncPushApplyOutcome> {
  const payload = operation.payload || {};
  const saleInput = (payload.sale && typeof payload.sale === 'object' ? payload.sale : payload) as Record<string, any>;
  const itemInputs = Array.isArray((payload as any).items) ? (payload as any).items as any[] : [];
  const paymentInputs = Array.isArray((payload as any).payments) ? (payload as any).payments as any[] : [];
  const capturedAt = typeof (payload as any).captured_at === 'string' ? (payload as any).captured_at : new Date().toISOString();
  const paymentType = String(saleInput.payment_type || 'CONTADO').toUpperCase();
  const docType = String(saleInput.doc_type || 'FACTURA').toUpperCase() === 'NOTA' ? 'NOTA' : 'FACTURA';

  if (itemInputs.length === 0) {
    return { ok: false, status: 400, code: 'SYNC_SALE_ITEMS_REQUIRED', error: 'La venta offline debe tener al menos un producto.' };
  }
  if (paymentType !== 'CONTADO') {
    return { ok: false, status: 422, code: 'SYNC_SALE_ONLY_CONTADO', error: 'Por ahora solo se sincronizan ventas de contado.' };
  }
  if (paymentInputs.length === 0) {
    return { ok: false, status: 400, code: 'SYNC_SALE_PAYMENT_REQUIRED', error: 'La venta offline de contado requiere un pago.' };
  }

  const exchange = await resolveTransactionRateForCapturedAt(organizationId, capturedAt);
  const exchangeRate = exchange.rate;

  const normalizedItems = itemInputs.map((item: any) => {
    const quantity = roundMoney(item?.quantity);
    const unitPrice = roundMoney(item?.unit_price_usd ?? item?.unitPriceUsd);
    const totalUsd = roundMoney(quantity * unitPrice);
    return {
      sku: String(item?.sku || '').trim(),
      name: String(item?.name || item?.sku || 'Producto').trim(),
      quantity,
      unit_price_usd: unitPrice,
      total_usd: totalUsd,
      total_ves: roundMoney(totalUsd * exchangeRate),
      quantity_base: Number.isFinite(Number(item?.quantity_base)) ? Number(item.quantity_base) : undefined
    };
  }).filter((item) => item.sku && item.quantity > 0 && item.unit_price_usd >= 0);

  if (normalizedItems.length === 0) {
    return { ok: false, status: 400, code: 'SYNC_SALE_ITEMS_INVALID', error: 'Los productos de la venta offline no son válidos.' };
  }

  const subtotalUsd = roundMoney(normalizedItems.reduce((sum, item) => sum + item.total_usd, 0));
  const discountPercent = Math.min(100, Math.max(0, roundMoney(saleInput.discount_percent ?? 0)));
  const discountUsd = roundMoney(subtotalUsd * (discountPercent / 100));
  const totalUsd = roundMoney(subtotalUsd - discountUsd);
  const totalVes = roundMoney(totalUsd * exchangeRate);
  if (!(totalUsd > 0)) {
    return { ok: false, status: 400, code: 'SYNC_SALE_TOTAL_INVALID', error: 'El total de la venta debe ser mayor que cero.' };
  }

  // Validar stock actual
  for (const item of normalizedItems) {
    const prodRes = await authenticatedSupabaseRestRequest(res, `products?select=id,sku,name,stock,branch_id,cost_usd,price_usd&organization_id=eq.${encodeURIComponent(organizationId)}&sku=eq.${encodeURIComponent(item.sku)}&limit=1`);
    if (prodRes.error) return mapSyncDbFailure(prodRes);
    const product = Array.isArray(prodRes.data) ? prodRes.data[0] : null;
    if (!product) {
      return { ok: false, status: 409, code: 'SYNC_SALE_PRODUCT_NOT_FOUND', error: `Producto no encontrado: ${item.sku}.` };
    }
    const available = Number(product.stock) || 0;
    if (available < item.quantity) {
      return { ok: false, status: 409, code: 'SYNC_SALE_STOCK_INSUFFICIENT', error: `Stock insuficiente para ${item.sku}. Disponible: ${available}.` };
    }
    (item as any)._product = product;
  }

  const doc = await getNextSalesDocNumber(res, organizationId, docType);
  if (!doc.ok || !doc.value) return { ok: false, status: 500, code: 'SYNC_SALE_DOC_NUMBER_FAILED', error: doc.error || 'No se pudo asignar correlativo.' };
  const control = docType === 'FACTURA' ? await getNextSaleControlNumber(res, organizationId) : { ok: true, value: null as string | null, error: undefined };
  if (!control.ok) return { ok: false, status: 500, code: 'SYNC_SALE_CONTROL_NUMBER_FAILED', error: control.error || 'No se pudo asignar control.' };

  const saleId = crypto.randomUUID();
  const nowIso = new Date().toISOString();
  const saleRow: Record<string, any> = {
    id: saleId,
    organization_id: organizationId,
    customer_id: isValidUuid(saleInput.customer_id) ? saleInput.customer_id : null,
    doc_type: docType,
    doc_number: doc.value,
    status: 'COMPLETADA',
    payment_type: 'CONTADO',
    exchange_rate: exchangeRate,
    subtotal_usd: subtotalUsd,
    discount_percent: discountPercent,
    discount_usd: discountUsd,
    surcharge_usd: 0,
    tax_usd: 0,
    igtf_usd: 0,
    total_usd: totalUsd,
    total_ves: totalVes,
    notes: String(saleInput.notes || `Venta offline sincronizada (${operation.localReference || operation.idempotencyKey})`).slice(0, 500),
    created_at: capturedAt
  };
  if (control.value) saleRow.control_number = control.value;

  const saleIns = await supabaseRestRequest('sales', { method: 'POST', headers: { Prefer: 'return=representation' }, body: [saleRow] });
  if (saleIns.error || saleIns.status >= 400) return mapSyncDbFailure(saleIns);
  const createdSale = Array.isArray(saleIns.data) ? saleIns.data[0] : saleIns.data;

  const itemsPayload = normalizedItems.map((item: any) => ({
    sale_id: saleId,
    organization_id: organizationId,
    sku: item.sku,
    name: item.name,
    quantity: item.quantity,
    unit_price_usd: item.unit_price_usd,
    total_usd: item.total_usd,
    total_ves: item.total_ves
  }));
  const itemsIns = await supabaseRestRequest('sale_items', { method: 'POST', body: itemsPayload });
  if (itemsIns.error || itemsIns.status >= 400) return mapSyncDbFailure(itemsIns);

  for (const item of normalizedItems as any[]) {
    const product = item._product;
    const prevStock = Number(product.stock) || 0;
    const nextStock = Math.max(0, prevStock - item.quantity);
    const stockUpd = await supabaseRestRequest(`products?id=eq.${encodeURIComponent(product.id)}`, {
      method: 'PATCH',
      body: { stock: nextStock, updated_at: nowIso }
    });
    if (stockUpd.error || stockUpd.status >= 400) return mapSyncDbFailure(stockUpd);

    await supabaseRestRequest('inventory_movements', {
      method: 'POST',
      body: [{
        organization_id: organizationId,
        branch_id: isValidUuid(product.branch_id) ? product.branch_id : null,
        product_id: product.id || null,
        sku: item.sku,
        product_name: item.name || product.name,
        movement_type: 'VENTA',
        doc_type: docType,
        doc_number: doc.value,
        entity_type: 'CLIENTE',
        entity_name: 'Cliente Mostrador',
        quantity: -Math.abs(item.quantity),
        unit_cost_usd: roundMoney(product.cost_usd),
        unit_price_usd: roundMoney(item.unit_price_usd),
        exchange_rate: exchangeRate,
        total_usd: item.total_usd,
        total_ves: item.total_ves,
        previous_stock: prevStock,
        new_stock: nextStock,
        reason: `Venta offline sincronizada (${operation.localReference || 'Móvil 2'})`,
        created_at: capturedAt
      }]
    });
  }

  const normalizedPayments = paymentInputs.map((payment: any) => ({
    method: String(payment?.method || 'Efectivo').slice(0, 120),
    amount_usd: roundMoney(payment?.amount_usd ?? payment?.amountUsd),
    amount_ves: roundMoney((Number(payment?.amount_usd ?? payment?.amountUsd) || 0) * exchangeRate),
    exchange_rate: exchangeRate,
    bank_account_id: isValidUuid(payment?.bank_account_id || payment?.bankAccountId) ? (payment?.bank_account_id || payment?.bankAccountId) : null,
    currency: String(payment?.currency || 'USD').toUpperCase() === 'VES' ? 'VES' : 'USD'
  })).filter((payment) => payment.amount_usd > 0);

  const paidUsd = roundMoney(normalizedPayments.reduce((sum, payment) => sum + payment.amount_usd, 0));
  if (Math.abs(paidUsd - totalUsd) > 0.05) {
    return { ok: false, status: 400, code: 'SYNC_SALE_PAYMENT_MISMATCH', error: 'El pago de la venta offline no coincide con el total.' };
  }

  for (const payment of normalizedPayments) {
    const payIns = await supabaseRestRequest('payments', {
      method: 'POST',
      body: [{
        sale_id: saleId,
        bank_account_id: payment.bank_account_id,
        method: payment.method,
        amount_usd: payment.amount_usd,
        amount_ves: payment.amount_ves,
        exchange_rate: payment.exchange_rate,
        reference_number: doc.value
      }]
    });
    if (payIns.error || payIns.status >= 400) return mapSyncDbFailure(payIns);

    if (payment.bank_account_id) {
      const depositAmount = payment.currency === 'VES' ? payment.amount_ves : payment.amount_usd;
      let bankMovementOk = false;
      try {
        const rpcRes = await callAtomicBankRpc(
          res,
          'rpc/record_bank_movement_v2',
          {
            p_bank_account_id: payment.bank_account_id,
            p_type: 'ENTRADA',
            p_amount: depositAmount,
            p_rate: exchangeRate,
            p_concept: `Venta offline ${docType} ${doc.value}`,
            p_reference: doc.value,
            p_commission: 0,
            p_commission_type: 'Fija'
          },
          'rpc/record_bank_movement',
          {
            p_bank_account_id: payment.bank_account_id,
            p_type: 'ENTRADA',
            p_amount: depositAmount,
            p_rate: exchangeRate,
            p_concept: `Venta offline ${docType} ${doc.value}`,
            p_reference: doc.value,
            p_commission: 0,
            p_commission_type: 'Fija'
          }
        );
        bankMovementOk = !rpcRes.error && Boolean(rpcRes.data);
      } catch {
        bankMovementOk = false;
      }
      if (!bankMovementOk) {
        // Fallback manual: no fallar la venta ya creada.
        const bankRes = await authenticatedSupabaseRestRequest(res, `bank_accounts?id=eq.${encodeURIComponent(payment.bank_account_id)}&select=id,balance&limit=1`);
        const bankAcc = !bankRes.error && Array.isArray(bankRes.data) ? bankRes.data[0] : null;
        if (bankAcc) {
          const updatedBalance = roundMoney((Number(bankAcc.balance) || 0) + depositAmount);
          await authenticatedSupabaseRestRequest(res, `bank_accounts?id=eq.${encodeURIComponent(payment.bank_account_id)}`, {
            method: 'PATCH',
            body: { balance: updatedBalance }
          });
          await supabaseRestRequest('bank_movements', {
            method: 'POST',
            body: [{
              bank_account_id: payment.bank_account_id,
              type: 'ENTRADA',
              amount: depositAmount,
              currency: payment.currency,
              exchange_rate: exchangeRate,
              concept: `Venta offline ${docType} ${doc.value}`,
              reference: doc.value,
              user_name: 'Móvil 2 (offline)'
            }]
          });
        }
      }
    }
  }

  return {
    ok: true,
    record: {
      sale_id: saleId,
      doc_number: doc.value,
      control_number: control.value,
      total_usd: totalUsd,
      total_ves: totalVes,
      exchange_rate: exchangeRate,
      captured_at: capturedAt,
      local_reference: operation.localReference || null
    }
  };
}

async function applySyncPushOperation(
  res: AuthenticatedResponse,
  organizationId: string,
  operation: SyncPushOperation
): Promise<SyncPushApplyOutcome> {
  if (operation.operation === 'INSERT') {
    // Verifica el id con service_role para no pisar una fila de otro inquilino
    // ni duplicar un INSERT cuyo recibo no llegó a guardarse.
    const existing = await supabaseRestRequest(
      `${operation.tableName}?select=*&id=eq.${encodeURIComponent(operation.recordId)}&limit=1`
    );
    if (existing.error) return mapSyncDbFailure(existing);
    const existingRow = Array.isArray(existing.data) ? existing.data[0] : null;
    if (existingRow) {
      if (String(existingRow.organization_id || '') !== organizationId) {
        return {
          ok: false,
          status: 403,
          code: 'SYNC_ORGANIZATION_MISMATCH',
          error: 'No se puede sincronizar un registro de otra organización.'
        };
      }
      return { ok: true, record: existingRow };
    }

    const inserted = await authenticatedSupabaseRestRequest(res, operation.tableName, {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: operation.payload
    });
    if (inserted.error || inserted.status >= 400) return mapSyncDbFailure(inserted);
    const row = Array.isArray(inserted.data) ? inserted.data[0] : inserted.data;
    return { ok: true, record: row ?? null };
  }

  const endpoint = `${operation.tableName}?id=eq.${encodeURIComponent(operation.recordId)}`;
  const patched = await authenticatedSupabaseRestRequest(res, endpoint, {
    method: 'PATCH',
    headers: { Prefer: 'return=representation' },
    body: operation.payload
  });
  if (patched.error || patched.status >= 400) return mapSyncDbFailure(patched);
  const row = Array.isArray(patched.data) ? patched.data[0] : patched.data;
  if (!row) {
    return {
      ok: false,
      status: 404,
      code: 'SYNC_RECORD_NOT_FOUND',
      error: 'El registro ya no existe en tu organización.'
    };
  }
  return { ok: true, record: row };
}

app.get('/api/sync/pull', async (req, res: AuthenticatedResponse) => {
  try {
    const context = res.locals.supabaseContext;
    const organizationId = context?.organizationId;
    if (!organizationId) {
      return res.status(401).json({
        success: false,
        code: 'SYNC_ORGANIZATION_REQUIRED',
        error: 'La sesión no tiene una organización activa.'
      });
    }

    const tableRaw = typeof req.query.table === 'string' ? req.query.table.trim() : '';
    if (!isSyncPullTable(tableRaw)) {
      return res.status(400).json({
        success: false,
        code: 'SYNC_TABLE_NOT_ALLOWED',
        error: 'La tabla no pertenece al catálogo sincronizable.'
      });
    }

    const rawCursor = req.query.cursor;
    const cursorRaw = typeof rawCursor === 'string' ? rawCursor.trim() : '';
    let cursor: SyncCursor | null = null;
    if (rawCursor !== undefined && rawCursor !== '' && typeof rawCursor !== 'string') {
      return res.status(400).json({
        success: false,
        code: 'SYNC_INVALID_CURSOR',
        error: 'El cursor de sincronización no es válido.'
      });
    }
    if (cursorRaw) {
      if (cursorRaw.length > 512) {
        return res.status(400).json({
          success: false,
          code: 'SYNC_INVALID_CURSOR',
          error: 'El cursor de sincronización no es válido.'
        });
      }
      cursor = decodeSyncCursor(cursorRaw);
      if (!cursor) {
        return res.status(400).json({
          success: false,
          code: 'SYNC_INVALID_CURSOR',
          error: 'El cursor de sincronización no es válido.'
        });
      }
    }

    const limit = parseSyncPullLimit(req.query.limit);
    const endpoint = buildSyncPullEndpoint({
      table: tableRaw,
      organizationId,
      cursor,
      limit
    });
    const result = await authenticatedSupabaseRestRequest(res, endpoint);
    if (result.error || result.status >= 400) {
      const mapped = mapSyncDbFailure(result);
      const body = mapped.ok
        ? { success: false, code: 'SYNC_PULL_FAILED', error: 'No se pudo leer el catálogo.' }
        : { success: false, code: mapped.code, error: mapped.error };
      return res.status(mapped.ok ? 502 : mapped.status).json(body);
    }
    if (!Array.isArray(result.data)) {
      return res.status(502).json({
        success: false,
        code: 'SYNC_PULL_FAILED',
        error: 'La respuesta del servidor de datos no es válida.'
      });
    }

    const rows = result.data as Array<Record<string, any>>;
    if (rows.some((row) => !row || row.organization_id !== organizationId)) {
      return res.status(502).json({
        success: false,
        code: 'SYNC_TENANT_MISMATCH',
        error: 'La respuesta del servidor de datos no corresponde a la organización activa.'
      });
    }

    let nextCursor: string | null = cursorRaw || null;
    const last = rows.length > 0 ? rows[rows.length - 1] : null;
    if (last) {
      const updatedAt = typeof last.updated_at === 'string' ? last.updated_at.trim() : '';
      const lastId = typeof last.id === 'string' ? last.id.trim() : '';
      if (!updatedAt || !Number.isFinite(Date.parse(updatedAt)) || !isUuid(lastId)) {
        return res.status(409).json({
          success: false,
          code: 'SYNC_MIGRATION_REQUIRED',
          error: SYNC_MIGRATION_REQUIRED_MESSAGE
        });
      }
      nextCursor = encodeSyncCursor({ updatedAt, id: lastId });
    }

    return res.json({
      success: true,
      table: tableRaw,
      rows,
      nextCursor,
      hasMore: rows.length === limit,
      serverTime: new Date().toISOString()
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      code: 'SYNC_PULL_FAILED',
      error: err?.message || 'No se pudo leer el catálogo para sincronizar.'
    });
  }
});

app.post('/api/sync/push', async (req, res: AuthenticatedResponse) => {
  try {
    const context = res.locals.supabaseContext;
    const organizationId = context?.organizationId;
    if (!organizationId) {
      return res.status(401).json({
        success: false,
        code: 'SYNC_ORGANIZATION_REQUIRED',
        error: 'La sesión no tiene una organización activa.'
      });
    }

    const rawOperations = extractSyncPushOperations(req.body);
    if (!rawOperations) {
      return res.status(400).json({
        success: false,
        code: 'SYNC_INVALID_BATCH',
        error: 'El lote de sincronización no es válido.'
      });
    }
    if (rawOperations.length > MAX_SYNC_PUSH_BATCH) {
      return res.status(413).json({
        success: false,
        code: 'SYNC_BATCH_TOO_LARGE',
        error: `El lote no puede superar ${MAX_SYNC_PUSH_BATCH} operaciones.`
      });
    }
    if (rawOperations.length === 0) {
      return res.json({ success: true, results: [] });
    }

    const results: Array<Record<string, any>> = [];

    for (let index = 0; index < rawOperations.length; index += 1) {
      const raw = rawOperations[index];
      const eventId =
        raw && typeof raw === 'object' && typeof (raw as any).id === 'string'
          ? (raw as any).id.trim()
          : null;

      const isCommand = Boolean(raw && typeof raw === 'object' && typeof (raw as any).command_type === 'string');
      if (isCommand) {
        const commandValidation = validateSyncCommandOperation(raw, organizationId);
        if (!commandValidation.ok) {
          results.push({ index, id: eventId, ok: false, status: commandValidation.status, code: commandValidation.code, error: commandValidation.error });
          continue;
        }
        const command = commandValidation.value;
        const receiptResult = await supabaseRestRequest(
          `sync_command_receipts?select=idempotency_key,result&organization_id=eq.${encodeURIComponent(organizationId)}&idempotency_key=eq.${encodeURIComponent(command.idempotencyKey)}&limit=1`
        );
        if (receiptResult.error) {
          results.push({
            index,
            id: command.id,
            ok: false,
            status: isMissingSyncSchemaError(receiptResult.error) ? 409 : 503,
            code: isMissingSyncSchemaError(receiptResult.error) ? 'SYNC_MIGRATION_REQUIRED' : 'SYNC_RECEIPT_FAILED',
            error: isMissingSyncSchemaError(receiptResult.error) ? SYNC_MIGRATION_REQUIRED_MESSAGE : 'No se pudo verificar la idempotencia del comando.'
          });
          continue;
        }
        const existingReceipt = Array.isArray(receiptResult.data) ? receiptResult.data[0] : null;
        if (existingReceipt) {
          const stored = existingReceipt.result && typeof existingReceipt.result === 'object' ? existingReceipt.result : {};
          results.push({ index, id: command.id, ok: true, duplicate: true, record: (stored as { record?: unknown }).record ?? null });
          continue;
        }

        const outcome = command.commandType === 'sale.create'
          ? await executeOfflineSaleCreateCommand(res, organizationId, command)
          : { ok: false as const, status: 400, code: 'SYNC_COMMAND_NOT_ALLOWED', error: 'Comando no soportado.' };
        if (!outcome.ok) {
          results.push({ index, id: command.id, ok: false, status: outcome.status, code: outcome.code, error: outcome.error });
          continue;
        }
        const receiptSave = await supabaseRestRequest('sync_command_receipts', {
          method: 'POST',
          headers: { Prefer: 'return=minimal' },
          body: {
            organization_id: organizationId,
            idempotency_key: command.idempotencyKey,
            command_type: command.commandType,
            local_reference: command.localReference || null,
            result: { record: outcome.record ?? null }
          }
        });
        if (receiptSave.error && receiptSave.status !== 409) {
          console.warn('Aviso guardando recibo de comando:', receiptSave.status, receiptSave.error);
        }
        results.push({ index, id: command.id, ok: true, duplicate: false, record: outcome.record ?? null });
        continue;
      }

      const validation = validateSyncPushOperation(raw, organizationId);
      if (!validation.ok) {
        results.push({
          index,
          id: eventId,
          ok: false,
          status: validation.status,
          code: validation.code,
          error: validation.error
        });
        continue;
      }

      const operation = validation.value;
      const receiptQuery =
        `sync_push_receipts?select=idempotency_key,result` +
        `&organization_id=eq.${encodeURIComponent(organizationId)}` +
        `&idempotency_key=eq.${encodeURIComponent(operation.idempotencyKey)}&limit=1`;
      const receiptResult = await supabaseRestRequest(receiptQuery);
      if (receiptResult.error) {
        if (isMissingSyncSchemaError(receiptResult.error)) {
          results.push({ index, id: operation.id, ok: false, status: 409, code: 'SYNC_MIGRATION_REQUIRED', error: SYNC_MIGRATION_REQUIRED_MESSAGE });
        } else {
          results.push({ index, id: operation.id, ok: false, status: 503, code: 'SYNC_RECEIPT_FAILED', error: 'No se pudo verificar la idempotencia de la operación.' });
        }
        continue;
      }

      const existingReceipt = Array.isArray(receiptResult.data) ? receiptResult.data[0] : null;
      if (existingReceipt) {
        const stored = existingReceipt.result && typeof existingReceipt.result === 'object' ? existingReceipt.result : {};
        results.push({ index, id: operation.id, ok: true, duplicate: true, record: (stored as { record?: unknown }).record ?? null });
        continue;
      }

      const outcome = await applySyncPushOperation(res, organizationId, operation);
      if (!outcome.ok) {
        results.push({ index, id: operation.id, ok: false, status: outcome.status, code: outcome.code, error: outcome.error });
        continue;
      }

      const receiptSave = await supabaseRestRequest('sync_push_receipts', {
        method: 'POST',
        headers: { Prefer: 'return=minimal' },
        body: {
          organization_id: organizationId,
          idempotency_key: operation.idempotencyKey,
          operation_id: operation.id,
          table_name: operation.tableName,
          record_id: operation.recordId,
          result: { record: outcome.record ?? null }
        }
      });
      if (receiptSave.error && receiptSave.status !== 409) {
        console.warn('Aviso guardando recibo de sincronización:', receiptSave.status, receiptSave.error);
      }

      results.push({ index, id: operation.id, ok: true, duplicate: false, record: outcome.record ?? null });
    }

    return res.json({ success: true, results });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      code: 'SYNC_PUSH_FAILED',
      error: err?.message || 'No se pudo enviar la cola de sincronización.'
    });
  }
});

// ---------------------------------------------------------------------------
// ARRANQUE LOCAL / EXPORT PARA VERCEL
// ---------------------------------------------------------------------------
async function startLocalServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa'
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(path.resolve(__dirname, '..', 'dist')));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.resolve(__dirname, '..', 'dist', 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[Frenyer ERP] Servidor bimonetario activo en http://0.0.0.0:${PORT}`);
  });
}

if (process.env.VERCEL) {
  // Serverless: Vercel importa `app` desde /api/index.ts; los archivos estáticos los sirve el CDN.
  console.log('[Frenyer ERP] Modo Vercel: la app queda lista como función serverless.');
} else {
  startLocalServer();
}

export default app;
