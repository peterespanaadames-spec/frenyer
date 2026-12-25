# 00 - Resumen ejecutivo (Etapa 1: inspección estática)

Fecha de inspección: 2026-03-26  
Repositorio: `C:\Users\usuario\Desktop\dev\app sysfrenyer`  
Rama/commit inspeccionado: `main` / `f71e735` (`Registra publicacion de planilla unica de inventario en frenyer`)  
Alcance: inspección estática de código fuente, migraciones SQL y documentación. **No se ejecutaron pruebas, no se modificó código/datos/configuración, no se ejecutaron migraciones ni operaciones financieras.**

## Dictamen preliminar (etapa 1)

**NO APTO PARA PRODUCCIÓN MULTIUSUARIO EN ESTE MOMENTO (con hallazgos críticos/altos pendientes de validación en entorno y corrección).**

Motivo principal: el modelo real de seguridad depende del backend Node usando `SUPABASE_SERVICE_ROLE_KEY` (bypassa RLS) y de filtros manuales por organización/rol en `api/server.ts`. Existen huecos de autorización por endpoint, rutas públicas/sensibles, y riesgos de consistencia/concurrencia en operaciones financieras (ventas, inventario, pagos, transferencias, correlativos). La base de datos histórica muestra deriva entre migraciones, esquema esperado y código actual.

## Hallazgos más relevantes (prioridad)

| ID | Severidad | Hallazgo | Evidencia |
|---|---|---|---|
| H-001 | CRÍTICA | El servidor usa `SUPABASE_SERVICE_ROLE_KEY` para datos y el aislamiento depende de filtros manuales; si falta filtro o se usa `supabaseRestRequest` directo, se puede leer/escribir fuera de tenant o sin RLS. | `api/server.ts:229-235`, `1734-1799`, `1808-1820`, `1884-1960`; `0032_enable_rls_security.sql` deja RLS sin políticas y revoca anon/authenticated. |
| H-002 | CRÍTICA | POS de venta (`POST /api/sales`) valida stock con lectura previa y descuenta con PATCH sin bloqueo atómico transaccional; hay riesgo de sobreventa, doble descuento y venta parcial inconsistente ante concurrencia/fallo intermedio. | `api/server.ts:8624-9124` (lectura stock 8642-8691, inserta venta 8777+, inserta items 8876+, descuenta stock 8932-9018, CxC 9020-9110). |
| H-003 | ALTA | Endpoints sensibles expuestos o con control insuficiente: `/api/debug/*` usa `supabaseRestRequest` (service role) filtrando por org del usuario pero son endpoints de diagnóstico; `/api/quotes/migration-sql` devuelve SQL de migración sin auth de admin explícita (queda detrás de prefijo `/api/quotes` pero accesible a cualquier usuario autenticado staff); `/api/supabase/migrations-bundle` accesible a familia admin y devuelve todas las migraciones SQL. | `api/server.ts:4438-4450`, `5541-5587`, `12093-12118`, `608-637`, `659-695`. |
| H-004 | ALTA | `/api/reports/process-transactions` no tiene autenticación (no está bajo prefijo protegido) y acepta/transforma payload arbitrario; no escribe DB pero expone superficie innecesaria y posible abuso. | `api/server.ts:1533-1558`; no aparece en `authRequiredPrefixes`. |
| H-005 | ALTA | RBAC por endpoint es inconsistente: `POST/PUT/DELETE /api/products` y `PATCH /api/products/:sku/stock` exigen auth por handler pero no están bajo `authRequiredPrefixes`; GET `/api/products` intenta resolver sesión y si no hay sesión devuelve catálogo demo/legacy sin exigir auth de staff (comportamiento público/ambiguo). `/api/product-images` POST/DELETE solo verifica sesión en handler pero no rol staff/admin. | `api/server.ts:1997-2055`, `2056-2517`, `2304-2393`, `608-637`. |
| H-006 | ALTA | Riesgo de inconsistencia bancaria: existen RPCs atómicas (`record_bank_movement`, `record_bank_transfer`) pero el servidor hace fallback manual no transaccional (lee saldo, calcula, PATCH con compare-and-set y luego inserta movimiento). Si falla el insert del movimiento o hay corrida, puede haber desajuste saldo/movimiento. | `api/server.ts:5588-5752`, `5754-6196` aprox.; `0012_atomic_bank_movements.sql`. |
| H-007 | ALTA | Correlativos de ventas/cotizaciones/pedidos/compras dependen de lecturas `order=...limit=1`/conteos en aplicación y no se observa constraint UNIQUE por organización+doc_number en migraciones inspeccionadas; riesgo de duplicado en concurrencia. | `api/server.ts:4469+` cotizaciones, `8137-8148` last-doc-number, `8598-8616` generación, `8624+` usa doc_number cliente; `0011`/`0013` RPCs; migraciones sin UNIQUE ventas.doc_number observado. |
| H-008 | ALTA | `resolveTransactionRate` acepta tasa del cliente si difiere <=20% de la certificada y >1; una tasa manual/futura/certificada guardada en memoria puede quedar obsoleta tras reinicio serverless. También `lastCertifiedRate` es memoria de proceso; `POST /api/bcv/rates/manual` no actualiza `lastCertifiedRate`/cache externa visible en el código leído. | `api/server.ts:1058-1153`, `1250-1528`, `1454-1528`. |
| H-009 | MEDIA | `GET /api/bcv/rates` es público (sin auth) y hace scraping/fetch externo; riesgo de abuso/latencia/coste de salida. `/api/cedula-lookup` es público y consume créditos externos (tiene rate limit por IP pero no auth). | `api/server.ts:1252-1430`, `1633+`, `1572-1631`. |
| H-010 | MEDIA | Deriva de esquema/RLS: migraciones contienen ciclos de disable/enable RLS y políticas permisivas `USING true` (0003, 0018, 0019, 0027, 0028, 0028 print_settings, 0031); 0032 pretende cerrar todo pero depende de orden de aplicación real. `schema_completo.sql` existe pero no se confirma como fuente viva. | `supabase/migrations/*`, `0032_enable_rls_security.sql`. |
| H-011 | MEDIA | Cobertura multi-tenant incompleta en capa app: `TENANT_TABLES_WITH_ORG_COLUMN`/`tenantScopedTables` no incluyen tablas hijas (`sale_items`, `payments`, `receivable_payments`, `payable_payments`, `purchase_items`, `order_items`, `shop_customers`, `audit_logs`) ni otras; el control depende de endpoints específicos. | `api/server.ts:576-599`, `1904-1953`. |
| H-012 | MEDIA | Reportes y dashboards pueden mezclar fuentes y reglas de tasa: algunos usan `exchange_rate` de transacción (correcto en ventas), otros usan tasa activa/fallback (`getCertifiedRate`/`lastCertifiedRate`) para CxC/CxP/gastos o valoraciones; falta verificación de consistencia histórica total. | `api/server.ts:8108-8238`, `11213-11395`; `docs/architecture/*` desactualizados. |
| H-013 | MEDIA | Backup exporta datos por organización pero incluye PII y datos financieros completos; no se observa control adicional de auditoría de descarga, cifrado, retención ni política de mínimo privilegio más allá de admin family. | `api/server.ts:14196-14319`, `659-667`. |
| H-014 | MEDIA | Persistencia local en disco (`DATA_DIR`, JSON files) se usa como respaldo/fallback (`bank_movements.json`, `payment_methods.json`, `parked-invoices`, `orders`, `receivables`, etc.); en serverless (/tmp) es efímero y puede divergir de Supabase. | `api/server.ts:57-111`, `5332-5410`, `3606+`. |
| H-015 | BAJA | Documentación de arquitectura/seguridad/DB está desactualizada respecto al código (octubre 2026, menciona huecos ya cambiados y otros no reflejados). Riesgo operativo. | `docs/architecture/OVERVIEW.md`, `SECURITY.md`, `DATABASE.md`. |

## Qué se inspeccionó
- Backend principal `api/server.ts` (13.021 líneas, ~150 rutas) y entradas `server.ts`/`api/index.ts`.
- Frontend/módulos en `src/modules/*`, router, auth context, guards y utilidades (`db.ts`, `currency.ts`, `reportUtils.ts`).
- 54 migraciones SQL en `supabase/migrations/`, `supabase/schema_completo.sql`, migración huérfana `workspace/supabase/migrations/0019_auto_deduct_inventory_stock.sql`.
- Tests existentes (11 archivos). No se ejecutaron.

## Lo no verificado (bloqueado / requiere etapa 2)
- Estado real de la BD en Supabase (migraciones aplicadas, constraints/índices efectivos, políticas/grants reales, datos huérfanos).
- Comportamiento real de login, roles, CORS, cookies, rate limit y sesiones en entorno desplegado.
- Ejecución real de la prueba Lapicero y de conversiones/redondeos con datos de prueba.
- Concurrencia real (dos cajeros, doble pago, doble venta de última unidad, transferencias simultáneas).
- Integridad real de respaldos/restauración y logs de producción.

## Entregables generados
Ver archivos `01` a `15` en esta carpeta.

## Regla de etapa
**Se detiene aquí la Etapa 1.** No se ejecutaron pruebas de escritura ni correcciones. La Etapa 2 requiere autorización expresa del usuario y un entorno aislado con datos ficticios.
