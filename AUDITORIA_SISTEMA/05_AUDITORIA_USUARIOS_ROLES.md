# 05 - Auditoría de usuarios, roles y permisos

## Evidencia principal
- `api/server.ts:21` trust proxy; `262-419` rate limit/login attempts; `608-705` prefijos auth/RBAC; `835-1034` resolución de sesión/rol/`authenticateSupabaseRequest`.
- `api/server.ts:12645-14195` login OTP/registro/recuperación/google/local-login/organización activa; `7058-7635` gestión usuarios; `14046-14117` admin users add/patch.
- Frontend: `src/context/AuthContext.tsx`, `src/components/auth/ProtectedRoute.tsx`, `src/layouts/DashboardLayout.tsx`, `src/app/router/index.tsx`.
- Migraciones RBAC: `0021_rbac_profiles_and_first_user_trigger.sql`, `0029/0030 app_sessions`, `0032`, `0034/0036`.

## Matriz de roles observada (código)

| Rol | Esperado por negocio | Observado backend | Observado frontend | Estado |
|---|---|---|---|---|
| Gerente | Control total, registra admin/cajero | Incluido en `adminFamilyRoles`; puede gestionar usuarios (`canManageUsersSession`). | Rutas/permisos en UI (no verificado en navegador). | PARCIAL |
| Administrador | Permisos específicos, sin funciones exclusivas de gerente | En `adminFamilyRoles` para `/api/users` y `/api/backup` por prefijo adminOnly, pero `/api/users` también pasa por `isGerenteOnlyApiPath` + `canManageUsersSession` que permite admin/gerente/manager/owner. Contradicción con regla “solo gerente administra usuarios”. | Requiere verificación UI. | REPROBADO (riesgo de exceso de privilegio) |
| Cajero | Operaciones de caja autorizadas | Bloqueado de admin-only por rol no adminFamily, pero tiene acceso a prefijos staff amplios (`/api/sales`, `/api/customers`, `/api/products` lectura/handlers, `/api/bank-*` según prefijos). | Requiere verificación UI. | PARCIAL / RIESGO |
| Cliente | Solo portal tienda | Se restringe por `staffRestrictedPrefixes` + excepciones `/api/customer` y `/api/business-profile` GET. | Portal cliente existe. | PARCIAL |

## Hallazgos

### U-001 (ALTA) — Contradicción RBAC para gestión de usuarios
- **Evidencia:** `adminOnlyPrefixes` incluye `/api/users` (`659`); `gerenteOnlyPrefixes` también (`662`); `canManageUsersSession` permite `admin, gerente, manager, propietario, owner` para sesión local y también admin/gerente para remoto (`697-716`). Comentario dice “Gestión de usuarios: exclusiva del Gerente” (`988-996`).
- **Impacto:** Administrador podría administrar usuarios si la sesión se clasifica como admin family/role permitido, contradiciendo la regla de negocio.
- **Prueba:** iniciar sesión como Administrador e intentar GET/POST/PATCH/DELETE `/api/users` y `/api/admin/users/:id`.

### U-002 (ALTA) — Endpoints protegidos de forma inconsistente por montaje
- **Evidencia:** `authRequiredPrefixes` no incluye `/api/products` ni `/api/inventory-movements` general ni `/api/product-images` ni `/api/admin/users` (pero admin users usan `authenticateSupabaseRequest` en handler). `POST/PUT/DELETE /api/products` validan auth en handler (`2056`, `2127`, `2183`); `GET /api/products` no exige auth y puede devolver demo público (`1997-2035`).
- **Impacto:** superficie difícil de razonar; riesgo de bypass futuro al agregar endpoint bajo mismo patrón.
- **Prueba:** matriz de endpoints por método/rol (anónimo, cliente, cajero, admin, gerente).

### U-003 (MEDIA) — Confianza en rol local/profile y fallback
- **Evidencia:** resolución de rol combina membresía, profile, metadata y usuarios locales (`863-934`). Admin interno hardcodeado por correo (`665-667`, `906-908`).
- **Impacto:** complejidad de precedencia puede producir escalamiento o bloqueo inesperado; cuenta admin interna es dependencia sensible.
- **Prueba:** usuario con rol distinto en `profiles` vs `organization_members` vs local users.

### U-004 (MEDIA) — Sesiones en memoria incompatibles con serverless/reinicio
- **Evidencia:** `sessionCache`, `opaqueSessions`, `activeLocalSessionBySub`, rate limit store, inflight maps son memoria de proceso (`249-261`, `12132-12170` visible).
- **Impacto:** pérdida de sesiones/rate-limit tras cold start; comportamiento inconsistente multi-instancia; posible denegación de servicio o bypass de limitación distribuida.

### U-005 (MEDIA) — Rate limit por IP detrás de proxy con `x-forwarded-for` último valor
- **Evidencia:** `app.set('trust proxy', 1)` (`21`); `getClientIp` toma última IP de `x-forwarded-for` (`262-269`).
- **Impacto:** en algunos despliegues puede ser correcto; en otros permite spoofing o agrupa usuarios detrás de NAT/proxy. Debe validarse en Vercel.

### U-006 (BAJA) — CORS permite no-browser/requests sin Origin
- **Evidencia:** `if (!origin) return cb(null, true);` (`35-36`).
- **Impacto:** CORS no es control de autenticación; correcto para server-to-server pero no debe confundirse con protección.

### U-007 (ALTA) — Enumeración/gestión de usuarios depende de `getSupabaseAdminClient()`
- **Evidencia:** múltiples handlers usan `getSupabaseAdminClient()` (`7014`, `7147`, `7388`, `7609`, `13586`).
- **Impacto:** operaciones administrativas dependen de service role; errores de configuración bloquean funciones. También concentra privilegios altos en backend.

## No verificado
- Efectividad real de cookies (Secure/SameSite/Domain) en producción.
- Expiración/rotación de sesión y logout-all en Supabase real.
- Bloqueo de usuario desactivado en todos los flujos (solo visto chequeo en `resolveUserAccess` `872-874`).
- Recuperación OTP/correo y Google OAuth end-to-end.
- Escalamiento de privilegios por UI/API con pruebas reales.
