# 07 - Auditoría de ventas, facturación, POS, cotizaciones, pedidos e inventario

## Evidencia principal
- Ventas POS: `api/server.ts:8624-9124`, verificación pública `9170+`, reporte `8171-8238`.
- Cotizaciones: `4399-5207` (crear/convertir/actualizar/rechazar/eliminar).
- Pedidos: `2877-3410` (list/create/status/track público).
- Inventario: `2421-2876` (stock, movements, adjustments), productos `1997-2517`.
- SQL: `0011_quotes_module.sql`, `0012`, `0013_purchases_module.sql`, `0017_inventory_movements.sql`, `0042_sales_integrity_chain.sql`, `0047_sales_control_number.sql`, `0048/0049`, `workspace/0019_auto_deduct_inventory_stock.sql` (huérfana).

## Hallazgos

### V-001 (CRÍTICA) — Venta no atómica: riesgo de sobreventa e inconsistencia
- **Evidencia:** valida stock leyendo productos (`8642-8691`), luego inserta venta (`8777-8870`), inserta items (`8876-8911`), inserta pagos (`8914-8929`), luego descuenta stock con PATCH por SKU (`8954-9018`) y registra movimientos; finalmente crea CxC (`9020-9110`). No hay transacción SQL única ni bloqueo `FOR UPDATE`.
- **Impacto:** dos cajeros pueden vender la última unidad; puede crearse venta sin descuento de stock completo; puede descontarse stock y fallar registro CxC/pagos/items; warnings se devuelven pero la operación ya quedó parcialmente aplicada.
- **Prueba:** dos ventas concurrentes del mismo SKU con stock=1.

### V-002 (ALTA) — Correlativo/número de control con riesgo de colisión
- **Evidencia:** `getNextSaleControlNumber`/cadena de integridad usan lectura de última secuencia (`8804-8850` lógica visible) y reintentos por duplicado; doc_number viene del cliente (`8635-8637`) y también se consulta último número (`8137-8148`). No se observó UNIQUE en `sales.organization_id + doc_number`.
- **Impacto:** duplicados de factura/control bajo concurrencia o cliente malicioso.
- **Prueba:** emitir dos ventas simultáneas con mismo doc_number/prefijo.

### V-003 (ALTA) — Conversión de cotización a factura: riesgo operacional
- **Evidencia:** endpoint `POST /api/quotes/:id/convert` (`4629+`) existe y también RPC `convert_quote_to_invoice` en SQL `0011`. Debe confirmarse que el endpoint usa RPC atómica y no duplicación manual.
- **Estado:** NO VERIFICADO completamente en endpoint (solo inicio leído).
- **Prueba:** convertir misma cotización dos veces concurrentemente; verificar una sola factura, estado de cotización y stock.

### V-004 (ALTA) — Pedido público confía en flujo con validaciones parciales y side effects
- **Evidencia:** `POST /api/orders` es público (`2921`) con rate limit por IP (`2923-2929`). Valida stock consultando producto por SKU y compara `currentStock < reqQty` (`2995-3024`), usa precios del catálogo servidor (`3031-3038`) — buen control. Pero crea pedido en persistencia local (`loadPersistedOrders`/`save...` zona 3025+) y lógica posterior extensa no auditada completa.
- **Impacto:** DoS lógico, inconsistencia entre pedido local y DB, privacidad de tracking.
- **Prueba:** carga de pedidos concurrentes, pedidos con SKU inexistente, tracking por número.

### V-005 (MEDIA) — Tracking público de pedidos puede exponer datos
- **Evidencia:** `/api/orders/track/:query` es público (`4096+`, lectura parcial). Debe confirmarse qué campos retorna y si requiere token secreto.
- **Estado:** NO VERIFICADO.
- **Prueba:** consultar tracking por número adivinable y evaluar datos expuestos.

### V-006 (MEDIA) — Inventario con dos modelos (stock y stock_base)
- **Evidencia:** migraciones 0048/0049 agregan `stock_base/min_stock_base/quantity_base` y trigger `sync_product_stock_base`. Backend maneja compatibilidad si columnas no existen (`8647-8660`, `8899-9007`).
- **Impacto:** deriva entre stock decimal y base entera; errores de conversión en unidades peso/volumen.
- **Prueba:** producto kg con decimales, venta 0.1 kg, ajuste, compra, reporte kárdex.

### V-007 (MEDIA) — Migración huérfana de descuento automático de stock
- **Evidencia:** `workspace/supabase/migrations/0019_auto_deduct_inventory_stock.sql` existe fuera de `supabase/migrations`.
- **Impacto:** si se aplica manualmente podría duplicar descuento de stock junto con lógica de app; si no se aplica, queda ambigüedad operativa.
- **Estado:** NO VERIFICADO en BD viva.

### V-008 (MEDIA) — Productos: validaciones insuficientes
- **Evidencia:** POST `/api/products` sanea `branch_id` y hace upsert por SKU (`2056-2125`) sin validar precios negativos, stock negativo, campos obligatorios, SKU único por organización en DB (no se observó índice UNIQUE org+sku). PUT/PATCH similar.
- **Impacto:** datos corruptos, duplicados por tenant, márgenes erróneos.

### V-009 (MEDIA) — Imágenes/PDFs públicos por ruta predecible
- **Evidencia:** rutas públicas para imágenes de producto y recibos (`2394-2410`, `3411-3429`, `8402+`, `9880+`). Se valida path traversal en tenant assets (`3411-3429`).
- **Impacto:** exposición de archivos si IDs/rutas son adivinables; riesgo depende de política de privacidad.

### V-010 (BAJA) — Reimpresión/recibo depende de storage y fallback local
- **Evidencia:** `SALE_RECEIPTS_BUCKET`, guardado local `SALE_RECEIPTS_DIR` (`8254-8284+`).
- **Impacto:** en serverless puede perderse respaldo local; URLs públicas deben revisarse.

## Facturación/ventas solicitadas
- Identificador único factura: `doc_number` enviado por cliente; `control_number` y hash de integridad se intentan generar (`8793-8870`). **NO VERIFICADO como constraint DB**.
- Conversión pedido->factura: no se observó endpoint explícito de conversión en rutas listadas; pedido tiene estados de entrega/pago. **POSIBLE FALTANTE**.
- Movimientos inventario/financieros por operación: ventas intentan registrar items/pagos/movimientos/CxC, con warnings en fallos. **PARCIAL / RIESGO**.
- Reimpresiones: existen recibos/PDF. **PARCIAL**.
- Devoluciones/anulaciones/notas crédito-débito: no se halló flujo completo transaccional en esta inspección. **NO VERIFICADO / FALTANTE probable**.
