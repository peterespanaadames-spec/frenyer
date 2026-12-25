# 18 - Etapa 3: propuesta de correcciones (SIN aplicar)

Fecha: 2026-03-26  
Estado: **Propuesta documental solamente**. No se aplicó ninguna corrección de código, BD, configuración ni datos.  
Base: hallazgos de Etapa 1 (`13_HALLAZGOS_Y_RIESGOS.md`) y evidencia estática.

## Prioridad P0 (bloqueantes antes de producción)

### P0-1 Aislamiento tenant y seguridad por defecto (H-001, H-013)
**Objetivo:** impedir lectura/escritura cross-tenant aunque falte un filtro en un endpoint.
- Crear una capa única de acceso a datos (repositorio/servicio) que exija `organizationId` y rol para toda operación.
- Prohibir uso directo de `supabaseRestRequest`/`supabaseServiceRestRequest` fuera de esa capa (lint/regla interna).
- Incluir en la cobertura tenant tablas hijas: `sale_items`, `payments`, `receivable_payments`, `payable_payments`, `purchase_items`, `order_items`, `shop_customers`, `customer_wishlist`, `customer_orders`, `audit_logs`.
- Añadir pruebas automatizadas de aislamiento (org A no ve/modifica org B) en sandbox.
- Revisar endpoints que ya usan service REST directo (`debug`, fallbacks CxC/recibos).

### P0-2 Venta POS atómica (H-002, CC-001)
**Objetivo:** una venta se registra completa o no se registra.
- Mover `POST /api/sales` a una RPC/transacción SQL única (`create_sale_atomic`).
- Dentro de la transacción: bloquear filas de producto (`FOR UPDATE`), validar stock, calcular totales, insertar venta/items/pagos, descontar stock, insertar movimientos, crear CxC/abono inicial, generar doc/control/hash.
- Eliminar descuento de stock por PATCH posterior en Node.
- Idempotencia: clave única por `organization_id + doc_type + doc_number` (o idempotency key).
- Responder solo éxito cuando la transacción commit.

### P0-3 Movimientos/transferencias bancarias atómicas (H-003, B-001/B-002)
**Objetivo:** saldo y ledger siempre consistentes.
- Hacer obligatoria la RPC `record_bank_movement`/`record_bank_transfer`; en producción no usar fallback manual.
- Si se mantiene fallback temporal, implementarlo como transacción SQL (no PATCH + insert separados).
- Agregar constraint/índice para evitar movimientos duplicados por referencia+origen cuando aplique.
- Job de reconciliación: `bank_accounts.balance` vs suma de movimientos.

### P0-4 Tasa BCV determinística e histórica (M-BCV-001/002/003)
**Objetivo:** cada operación financiera use una tasa trazable y no mutable.
- Al guardar tasa manual, actualizar `lastCertifiedRate` y cache en memoria.
- Cargar última tasa válida desde `exchange_rates` al iniciar proceso.
- Persistir metadatos: `rate_date/value_date`, `future_rate/current_rate/applied_rate`, `source_details`, `is_future_rate`.
- Definir regla de negocio: aceptar solo tasa certificada por servidor o tasa seleccionada por ID vigente (no tasa libre del cliente ±20%).
- Para transacciones: guardar `exchange_rate_id`/fuente/fecha valor.
- Implementar la prueba Lapicero en CI de sandbox.

### P0-5 RBAC y superficie de endpoints (H-004/H-005/H-009/H-010)
**Objetivo:** acceso mínimo necesario y deny-by-default.
- Corregir gestión de usuarios: solo `gerente` (según regla confirmada).
- Centralizar matriz ruta+método+roles permitidos.
- Proteger o eliminar `/api/reports/process-transactions` (actualmente sin auth).
- Restringir `/api/quotes/migration-sql`, `/api/supabase/migrations-bundle`, `/api/debug/*` a entorno interno/flag o solo gerente con auditoría.
- Revisar `/api/products`, `/api/product-images`, `/api/bank-accounts`, `/api/payment-methods` para rol requerido.

## Prioridad P1 (alta, financiera/operativa)

### P1-1 Correlativos y unicidad
- Agregar UNIQUE en BD (viva, tras verificación): `sales(organization_id, doc_type, doc_number)`, `products(organization_id, sku)`, `orders(organization_id, order_number)`, `purchases(organization_id, doc_number)`.
- Generar correlativos en SQL (secuencia/tabla de contadores por org y tipo) con bloqueo.

### P1-2 Pagos CxC/CxP/gastos atómicos e idempotentes
- Unificar pagos en RPC transaccional: validar saldo pendiente, insertar pago, actualizar balance/estado, insertar movimiento bancario, emitir recibo.
- Idempotency key por pago (`reference` + origen + monto + timestamp/UUID cliente).
- Rechazar sobrepago salvo regla explícita.

### P1-3 Conversión cotización->factura
- Usar una sola vía transaccional (RPC 0011 o endpoint que solo llame RPC).
- Idempotencia: si ya convertida, devolver factura existente.
- Bloqueo de cotización (`FOR UPDATE`) para evitar doble conversión.

### P1-4 Inventario base/decimal
- Definir una sola fuente de verdad: `stock_base` (entero mínimo) y derivar `stock`.
- Alinear ventas, compras, ajustes, movimientos, reportes y triggers 0048/0049.
- Retirar/archivar migración huérfana `workspace/supabase/migrations/0019_auto_deduct_inventory_stock.sql` tras confirmar no aplicada.

### P1-5 Public endpoints y privacidad
- Recibos/verificación/tracking: usar token no adivinable o limitar datos públicos.
- Mantener rate limit y logging de abuso.
- Revisar qué PII muestra `/api/public/receipt/:id` y `/api/verify/sale/:id`.

## Prioridad P2 (hardening y calidad)

### P2-1 DB baseline y gobernanza de migraciones
- Generar baseline real desde BD viva (solo lectura) y comparar con `supabase/schema_completo.sql`.
- Corregir colisión de numeración `0016/0028`.
- Definir carpeta única oficial de migraciones.
- Verificar en BD viva: políticas RLS, grants, funciones SECURITY DEFINER, triggers, índices.

### P2-2 Reportes
- Separar “valor histórico de transacción” vs “valoración a tasa actual”.
- Etiquetar origen de datos (Supabase/local fallback) y deshabilitar fallback local en producción.
- Pruebas de borde de fechas/zona horaria.

### P2-3 Observabilidad y backup
- Logs estructurados sin PII/secrets; errores genéricos al cliente.
- Auditoría de descarga de backup y acceso a endpoints sensibles.
- Procedimiento probado de restauración en sandbox.

### P2-4 Pruebas automatizadas mínimas
- Integración API: venta, pago CxC, pago CxP, movimiento bancario, transferencia, cotización convertida.
- Concurrencia: última unidad, doble pago, doble correlativo.
- Seguridad: matriz RBAC y aislamiento tenant.
- Lapicero BCV como regresión obligatoria.

## Orden sugerido de ejecución (cuando autorices aplicar)
1. P0-5 RBAC/superficie (bajo riesgo funcional, alto impacto seguridad).
2. P0-4 tasa BCV (afecta toda operación financiera).
3. P0-1 capa tenant + pruebas aislamiento.
4. P0-2 venta atómica.
5. P0-3 bancos atómico.
6. P1 pagos/correlativos/cotización/inventario.
7. P2 hardening/reportes/backup.

## Criterio para pasar a Etapa 4
Solo después de aplicar correcciones en sandbox y aprobar:
- P0 completos.
- Lapicero BCV aprobado.
- Reconciliación banco/CxC/CxP/inventario sin diferencias > 0.01.
- Matriz RBAC y tenant sin hallazgos críticos/altos.