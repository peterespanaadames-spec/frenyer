# 10 - Auditoría de base de datos (migraciones / esquema)

## Evidencia principal
- `supabase/migrations/0001-0051` (54 archivos, con numeración colisionada), `supabase/schema_completo.sql`, `workspace/supabase/migrations/0019_auto_deduct_inventory_stock.sql`.
- Uso en backend: `api/server.ts` consultas PostgREST/RPC y `TENANT_TABLES_WITH_ORG_COLUMN` / `tenantScopedTables`.

## Hallazgos

### DB-001 (CRÍTICA) — Modelo RLS final depende de 0032 y uso exclusivo de service role
- **Evidencia:** `0032_enable_rls_security.sql` habilita RLS en todas las tablas public, elimina todas las políticas y revoca privilegios a anon/authenticated (`1-120`).
- **Impacto:** seguridad real queda en backend. Cualquier acceso directo a DB con service role mal filtrado es bypass total.
- **Estado:** NO VERIFICADO en BD viva (solo migración).

### DB-002 (ALTA) — Deriva histórica de RLS (políticas permisivas previas)
- **Evidencia:** `0003` crea políticas `USING true`; `0018` permite insert/update/select público en orders; `0019` receivable_payments allow_all; `0028` allow_all bank_movements/payment_methods; `0031` parked_invoices allow_all; `0023/0024/0027` deshabilitan RLS en muchas tablas.
- **Impacto:** si 0032 no se aplicó completamente o se aplicó fuera de orden, puede quedar exposición.
- **Estado:** BLOQUEADO POR FALTA DE ACCESO a BD viva.

### DB-003 (ALTA) — Tablas sensibles sin cobertura en filtro automático de tenant
- **Evidencia:** `authenticatedSupabaseRestRequest` solo inyecta filtro org para `TENANT_TABLES_WITH_ORG_COLUMN` (`1904-1953`) y organización en body para `tenantScopedTables` (`576-599`). No incluyen `sale_items`, `payments`, `receivable_payments`, `payable_payments`, `purchase_items`, `order_items`, `shop_customers`, `audit_logs`.
- **Impacto:** depende de que cada endpoint filtre por relación/ids; riesgo de IDOR cross-tenant en endpoints genéricos o futuros.

### DB-004 (ALTA) — Falta de constraints de unicidad críticos (observación por migraciones)
- **Evidencia:** se observa UNIQUE para `parked_invoices (org,control_number)` (`0031`), `suppliers` doc/code (`0020`), `expense_categories` (`0016`), `sales hash_seq` parcial (`0042`), `sales control_number` parcial (`0047`), `operation_receipts` (`0043`). No se observó UNIQUE para `sales(organization_id, doc_number/doc_type)`, `products(organization_id, sku)`, `orders(order_number, organization_id)`, `purchases(doc_number, organization_id)`.
- **Impacto:** duplicados en concurrencia/reintentos.
- **Estado:** NO VERIFICADO en BD viva.

### DB-005 (MEDIA) — Tipos monetarios mixtos numeric/JS float
- **Evidencia:** SQL usa `numeric(18,2/4)` en muchas tablas; backend calcula con JS `Number` y redondea.
- **Impacto:** diferencias de centavo; menor riesgo que float en DB, pero el cálculo en app sigue siendo sensible.

### DB-006 (MEDIA) — Triggers/funciones con SECURITY DEFINER
- **Evidencia:** funciones `SECURITY DEFINER` en migraciones tempranas (`0001 is_org_member`, etc.); `0032` revoca execute a public/anon/authenticated para funciones.
- **Impacto:** si grants no están aplicados como se espera, exposición RPC.

### DB-007 (MEDIA) — Migración huérfana y colisión de versiones
- **Evidencia:** `workspace/supabase/migrations/0019_auto_deduct_inventory_stock.sql` fuera de carpeta oficial; dos `0016_*` y dos `0028_*`.
- **Impacto:** orden de ejecución ambiguo, entornos divergentes.

### DB-008 (MEDIA) — `schema_completo.sql` no confiable como fuente de verdad
- **Evidencia:** archivo grande (185 KB) coexiste con migraciones incrementales; docs advierten deriva.
- **Impacto:** restauraciones/manuales pueden recrear esquema distinto al esperado por código.

### DB-009 (MEDIA) — Integridad de borrado/huérfanos
- **Evidencia:** algunas FKs con restrict/set null/cascade (según migraciones). `receivable_payments`/`payments`/`sale_items` dependen de padre; no se verificó cascada completa.
- **Impacto:** registros huérfanos o bloqueos de borrado.

### DB-010 (BAJA) — Auditoría de actividad incompleta en BD
- **Evidencia:** existe `audit_logs` en esquema inicial, pero no se observó uso sistemático en endpoints críticos; `app_sessions` existe.
- **Impacto:** trazabilidad forense limitada.

## Recomendación de verificación en BD viva (solo lectura)
- Listar políticas RLS reales (`pg_policies`), estado RLS (`pg_class.relrowsecurity`), grants (`information_schema.role_table_grants`).
- Confirmar existencia de constraints UNIQUE/PK/FK/índices en sales, products, orders, purchases, payments, receivable/payable.
- Verificar funciones, `security definer`, `search_path`, owner y grants.
- Verificar secuencias/correlativos y duplicados existentes.
