# 11 - Auditoría multiusuario y concurrencia

## Alcance
Inspección estática de mecanismos de concurrencia. **No se ejecutaron pruebas concurrentes.**

## Hallazgos

### CC-001 (CRÍTICA) — Venta sin transacción atómica ni bloqueo de stock
- **Evidencia:** `POST /api/sales` (`api/server.ts:8624-9124`) lee stock, valida, inserta venta/items/pagos y luego descuenta stock con PATCH.
- **Riesgo:** doble venta de última unidad, stock negativo lógico, venta parcial registrada.
- **Prueba propuesta:** 2 sesiones cajero vendiendo mismo SKU (stock 1) al mismo tiempo.

### CC-002 (ALTA) — Correlativos generados por lectura `max+1`
- **Evidencia:** cotizaciones (`4469+`), compras (`0013` función SQL sí bloquea por correlativo? revisar en BD), control/seq venta (`8804-8840` con reintento por unique en hash_seq/control_number), doc_number de venta viene del cliente (`8635`).
- **Riesgo:** colisiones de número de documento/control.
- **Prueba:** 20 emisiones concurrentes; validar unicidad.

### CC-003 (ALTA) — Movimientos bancarios fallback compare-and-set por saldo exacto
- **Evidencia:** fallback movimiento actualiza `balance=eq.freshBalance` (`5681-5702`).
- **Riesgo:** reintentos y contención alta; si se combina con inserción movimiento no atómica, descuadre. Mejor que sobrescritura ciega, pero incompleto.
- **Prueba:** 10 retiros concurrentes sobre misma cuenta.

### CC-004 (MEDIA) — Transferencias bancarias: atomicidad depende de RPC
- **Evidencia:** usa RPC `record_bank_transfer`; fallback manual existe.
- **Riesgo:** en fallback, débito/crédito no atómico.

### CC-005 (MEDIA) — Pagos CxC/CxP/anticipos: operaciones de varias tablas
- **Evidencia:** endpoints de pagos CxC/CxP combinan insert pago + update balance + movimiento bancario; anticipos tienen RPC SQL.
- **Riesgo:** doble aplicación por doble clic/reintento HTTP.
- **Prueba:** doble POST mismo pago con misma referencia.

### CC-006 (MEDIA) — Idempotencia insuficiente
- **Evidencia:** no se observan llaves de idempotencia en endpoints críticos (`/api/sales`, pagos, movimientos). Algunos usan reintentos por unique de hash/control.
- **Riesgo:** duplicados por retry de red.

### CC-007 (MEDIA) — Sesiones/rate-limit en memoria
- **Evidencia:** store en proceso.
- **Riesgo:** comportamiento no determinista en múltiples instancias.

## Escenarios solicitados (plan)
1. Gerente y cajero operando simultáneamente: ventas + cambios de precio/configuración.
2. Dos cajeros vendiendo mismo producto.
3. Dos usuarios registrando pagos sobre misma CxC.
4. Dos usuarios consultando misma cuenta mientras otro transfiere.
5. Dos operaciones sobre el mismo producto (venta + ajuste inventario).
6. Actualización simultánea de inventario.
7. Transferencias concurrentes A->B y B->A.

**Todos: NO EJECUTADOS en etapa 1.** Requieren entorno aislado con datos ficticios y logs de evidencia.
