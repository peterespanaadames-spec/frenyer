# 13 - Hallazgos y clasificación de riesgos

## Resumen
- Críticos: 3
- Altos: 9
- Medios: 13
- Bajos: 4
- No verificados/bloqueados clave: 12

## Hallazgos detallados

| ID | Severidad | Módulo | Hallazgo | Evidencia | Impacto | Recomendación |
|---|---|---|---|---|---|---|
| H-001 | CRÍTICA | Seguridad/DB | Aislamiento multi-tenant depende de service role + filtros manuales; RLS cerrado sin políticas. | `api/server.ts:229-235,1734-1960`; `0032_enable_rls_security.sql` | Fuga/modificación cross-tenant ante bug de filtro. | Centralizar acceso por capa tenant-safe; pruebas automáticas de aislamiento; considerar RLS compatible con backend o doble control. |
| H-002 | CRÍTICA | Ventas/Inventario | Venta POS no atómica (lee stock, inserta, luego descuenta). | `api/server.ts:8624-9124` | Sobreventa, stock inconsistente, documentos parciales. | Mover a RPC/transacción SQL única con `FOR UPDATE` y rollback. |
| H-003 | CRÍTICA | Bancos | Fallback bancario manual no atómico (saldo y movimiento separados). | `api/server.ts:5656-5752` | Saldo descuadrado o movimiento perdido. | Exigir RPC atómica; eliminar fallback en producción o hacerlo transaccional en DB. |
| H-004 | ALTA | Auth/RBAC | Gestión de usuarios permite admin/owner además de gerente. | `api/server.ts:659-716,978-997` | Escalamiento de privilegios interno. | Alinear `canManageUsersSession` con regla “solo gerente”. |
| H-005 | ALTA | Auth/RBAC | Superficie de endpoints con protección inconsistente. | `api/server.ts:608-705,1997-2517` | Bypass futuro o acceso indebido. | Matriz central método+ruta+rol; deny by default. |
| H-006 | ALTA | Monedas/BCV | Tasa manual no refresca `lastCertifiedRate` en memoria. | `api/server.ts:1454-1528` | Operaciones usan tasa vieja/no disponible tras reinicio. | Asignar `lastCertifiedRate` y cache al guardar manual; cargar última tasa desde DB al iniciar. |
| H-007 | ALTA | Monedas/BCV | Se acepta tasa cliente si desvío <=20%. | `api/server.ts:1102-1127` | Desviación financiera controlable por cliente. | Aceptar solo tasa certificada/servidor o lista blanca de tasas vigentes por ID. |
| H-008 | ALTA | Correlativos | Doc/seq/control dependen de lógica app y no UNIQUE completo visible. | `api/server.ts:4469+,8137+,8804-8870`; migraciones | Facturas/pedidos duplicados en concurrencia. | UNIQUE por org+tipo+doc_number/control_number; generación en DB. |
| H-009 | ALTA | Seguridad | `/api/reports/process-transactions` sin auth. | `api/server.ts:1533-1558` | Abuso de superficie. | Exigir auth o eliminar endpoint. |
| H-010 | ALTA | Seguridad/Operación | Endpoints debug/migrations bundle exponen info interna. | `api/server.ts:4438-4450,5541-5587,12093-12118` | Fuga de metadatos/SQL. | Restringir a flag interno + auditoría + rol gerente. |
| H-011 | ALTA | CxC/CxP | Pagos y ajustes multi-tabla sin evidencia de atomicidad completa. | `api/server.ts:9442-10269,11659-11844,7900-8070` | Doble pago/saldo inconsistente. | RPC transaccionales e idempotencia. |
| H-012 | ALTA | Pedidos/Público | Flujos públicos (pedido/tracking/recibo/verificación) con riesgo de enumeración/exposición. | `api/server.ts:2921-3410,4096-4181,9170+,9880+` | Fuga de datos personales/pedidos. | Tokens no adivinables, rate limit, mínimo dato público. |
| H-013 | MEDIA | DB | Cobertura tenant incompleta para tablas hijas. | `api/server.ts:576-599,1904-1953` | IDOR indirecto. | Incluir tablas hijas o exigir join/filtro obligatorio por padre tenant. |
| H-014 | MEDIA | DB/RLS | Deriva de migraciones RLS/permisivas. | `0003,0018,0019,0023,0024,0027,0028,0031,0032` | Estado real incierto. | Baseline de esquema y auditoría de BD viva. |
| H-015 | MEDIA | DB | Falta de UNIQUE críticos visibles. | migraciones | Duplicados. | Agregar constraints e índice único. |
| H-016 | MEDIA | Bancos | Métodos/cuentas bancarias modificables por staff autenticado. | `5208-5503` | Fraude/configuración indebida. | Restringir a gerente/admin según política. |
| H-017 | MEDIA | Reportes | Dashboard valora con tasa activa, no histórica. | `api/server.ts:11213-11395` | KPIs engañosos. | Etiquetar “valoración actual” y separar histórico. |
| H-018 | MEDIA | Reportes | Fallback local mezcla fuentes. | `8171-8238`, stores locales | Inconsistencia de reportes. | Marcar fuente y bloquear fallback en producción. |
| H-019 | MEDIA | Storage/Serverless | Persistencia local en JSON (`/tmp` en serverless). | `api/server.ts:57-111,5332-5410` | Pérdida/divergencia de datos. | Eliminar fallback local en prod o mover a DB durable. |
| H-020 | MEDIA | Seguridad | Errores internos devueltos al cliente. | varios handlers | Fuga de estructura DB. | Mensajes genéricos + log interno correlacionado. |
| H-021 | MEDIA | Seguridad | Sin hardening de headers (helmet/CSP/HSTS). | `api/server.ts` | Mayor superficie XSS/clickjacking/MITM. | Configurar headers en app/proxy. |
| H-022 | MEDIA | Inventario | Modelo stock/stock_base y migración huérfana. | `0048/0049`, `workspace/0019` | Doble descuento o desincronización. | Consolidar migraciones y una sola fuente de stock. |
| H-023 | MEDIA | Backup | Exporta PII/finanzas sin controles adicionales. | `14196-14319` | Exfiltración por cuenta admin comprometida. | Auditar descarga, cifrar artefacto, mínimo privilegio. |
| H-024 | MEDIA | Compras/Gastos | Atomicidad no confirmada. | `7721-8070,11883-12050` | Descuadre inventario/tesorería/CxP. | Pruebas integrales y transacciones DB. |
| H-025 | BAJA | Docs | Documentación desactualizada. | `docs/architecture/*.md` | Operación/soporte erróneo. | Actualizar tras auditoría y fixes. |
| H-026 | BAJA | UX/operación | Endpoints debug y migration SQL en producción. | `4438,5541,12093` | Ruido y riesgo menor. | Quitar o proteger por flag. |
| H-027 | BAJA | Calidad | Cobertura de pruebas insuficiente para finanzas. | `src/lib/*.test.ts` | Regresiones no detectadas. | Añadir pruebas integración/concurrencia. |
| H-028 | BAJA | Datos | Posible duplicidad de clientes/proveedores y estados inconsistentes. | migraciones/clientes endpoints | Reportes y estados de cuenta incorrectos. | Constraints y normalización de estados. |

## Riesgos de negocio
- **Financiero:** cobros/pagos/saldos inventario incorrectos.
- **Fiscal/documental:** facturas/controles duplicados o no trazables.
- **Seguridad:** exposición de datos entre organizaciones o a usuarios con rol insuficiente.
- **Operativo:** dependencia de memoria local/serverless y servicios externos.
- **Reputacional/legal:** fuga de PII por recibos/backup/endpoints públicos.
