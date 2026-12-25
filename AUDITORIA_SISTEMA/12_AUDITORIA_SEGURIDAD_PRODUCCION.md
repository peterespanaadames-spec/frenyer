# 12 - Auditoría de seguridad y preparación para producción

## Evidencia principal
- `api/server.ts`: CORS, auth, RBAC, rate limit, uploads, rutas públicas, debug, backup, manejo errores.
- `supabase/migrations/0032_enable_rls_security.sql`, `0030_app_sessions_rls_policy.sql`.
- Frontend: sin `dangerouslySetInnerHTML` detectado en `src` (búsqueda estática).

## Hallazgos

### S-001 (CRÍTICA) — Bypass de RLS por diseño (service role) con filtros manuales
- **Evidencia:** `supabaseServer` usa service role (`229-235`), `supabaseRestRequest` usa service role por defecto (`1747-1757`), `authenticatedSupabaseRestRequest` filtra por `organization_id` solo para tablas incluidas (`1904-1953`).
- **Impacto:** cualquier endpoint que olvide filtro o use tabla no cubierta puede exponer/modificar datos cross-tenant.

### S-002 (ALTA) — Endpoints de diagnóstico/mantenimiento expuestos a usuarios autenticados
- **Evidencia:** `/api/debug/bank-movements-check` y `/api/debug/accounts-list` (`5541-5587`) autenticados adminFamily; `/api/quotes/migration-sql` (`4438`) accesible a staff autenticado por prefijo `/api/quotes`; `/api/supabase/migrations-bundle` (`12093`) adminFamily.
- **Impacto:** fuga de información interna (estructura, IDs, huérfanos, SQL de migraciones).

### S-003 (ALTA) — Endpoint sin auth que procesa payload
- **Evidencia:** `/api/reports/process-transactions` (`1533`).
- **Impacto:** abuso de superficie.

### S-004 (MEDIA) — Endpoints públicos con datos/acciones sensibles
- **Evidencia:** `/api/public/receipt/:id` y `/api/verify/sale/:id` exponen datos de venta por ID/UUID (`9170+`, `9880+`); `/api/orders/track/:query` público; `/api/public/product-images/*` y tenant assets públicos; `/api/orders` POST público.
- **Impacto:** enumeración si IDs predecibles o si se filtran enlaces; riesgo de fuga de datos personales en recibos.

### S-005 (MEDIA) — Carga de archivos validada parcialmente
- **Evidencia:** imágenes producto limitan tamaño/extensión/mime y usan storage (`2247-2393`); business profile upload (`10765+`) también. Se observó path traversal prevenido en tenant assets públicos (`3411-3429`).
- **Impacto:** falta revisión completa de todos los uploads (business profile/receipt PDF) para tipo, tamaño, nombre y aislamiento.

### S-006 (MEDIA) — Falta de cabeceras de seguridad y controles CSRF explícitos
- **Evidencia:** no se observó uso de helmet/CSP/HSTS en `api/server.ts`. CORS limitado por allowlist.
- **Impacto:** hardening incompleto. CSRF depende de SameSite cookie (no verificado aquí) y uso de JSON.

### S-007 (MEDIA) — Logs y errores pueden filtrar detalle interno
- **Evidencia:** `console.warn/error` en varios handlers; respuestas devuelven `error.message`/`result.error` en varios casos.
- **Impacto:** fuga de nombres de tablas/columnas/errores SQL al cliente.

### S-008 (MEDIA) — Secretos y configuración
- **Evidencia:** carga credenciales desde env/files en servidor (`120-235`), no se vio exposición al cliente de service role. `/api/supabase/status` devuelve URL y estado (`12055-12091`).
- **Impacto:** exposición de URL/config no es secreto crítico, pero innecesaria públicamente.

### S-009 (BAJA) — Sin evidencia de backup/restore probado
- **Evidencia:** endpoint `/api/backup` genera export JSON/Excel (`14196+`); no hay scripts de restauración ni evidencia de pruebas.
- **Impacto:** riesgo operativo ante pérdida de datos.

### S-010 (MEDIA) — Dependencia de servicios externos sin circuito de degradación completo
- **Evidencia:** BCV scrape y DolarAPI; Cedula API.
- **Impacto:** disponibilidad y costo; cedula lookup gasta créditos.

## Clasificación preliminar
- Críticas: S-001.
- Altas: S-002, S-003, y las de integridad financiera H-001/H-002/H-006/H-007.
- Medias: S-004 a S-010, M-BCV-001/003/004/005/006.
- Bajas: hardening/documentación.
