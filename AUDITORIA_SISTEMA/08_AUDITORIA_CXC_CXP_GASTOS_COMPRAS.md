# 08 - Auditoría de CxC, CxP, anticipos, gastos y compras

## Evidencia principal
- CxC: `api/server.ts:9442-10269` (listado/creación/pagos/recordatorio/recibos).
- Anticipos: `10270-10764`; RPC SQL `0033_customer_advances.sql`.
- CxP: `11199-11844`; RPC SQL `0008_accounts_payable_supplier_link.sql`.
- Gastos: `7636-8091`.
- Compras: `11845-12050`; RPC `0013_purchases_module.sql`.
- Proveedores/clientes: `6198-6523`, `4306-4398`.

## Hallazgos

### C-001 (ALTA) — CxC/abonos con lógica extensa y múltiples rutas de fallback
- **Evidencia:** creación de CxC y pagos en `/api/accounts-receivable` y `/api/accounts-receivable/:id/payments` (`9442-10269`), con fallback `supabaseServiceRestRequest` para `receivable_payments` (`9068-9074` en ventas; pagos CxC también extensos).
- **Impacto:** riesgo de doble pago, saldo inconsistente, aplicación parcial si falla actualización de saldo tras insertar pago.
- **Estado:** NO VERIFICADO completamente por tamaño del bloque; requiere prueba transaccional.

### C-002 (ALTA) — Anticipos bien modelados en SQL pero dependen de ejecución RPC y coordinación app
- **Evidencia:** `0033` define tablas, constraints, `balance_usd` generado, bloqueo `FOR UPDATE`, secuencia, y funciones `create/apply/refund/void` con grants solo a `service_role` (`0033:1-120`, 125-260+).
- **Impacto positivo:** diseño SQL sólido para atomicidad de anticipos.
- **Riesgo:** si app hace pasos fuera de RPC o mezcla con CxC manual, puede desincronizar. Requiere prueba end-to-end.

### C-003 (ALTA) — CxP usa RPC y también fallback manual
- **Evidencia:** `0008` define `record_payable_payment` transaccional; endpoint pagos CxP (`11659+`) menciona fallback/manual similar a CxC.
- **Impacto:** mismo patrón de riesgo que bancos: inconsistencia ante fallos parciales.

### C-004 (MEDIA) — Estados de CxC/CxP potencialmente inconsistentes
- **Evidencia:** en ventas crédito se usan `PAGADA/PARCIAL/PENDIENTE` (`9024`); en otros módulos se observan variantes (`PAGADO`/`PAGADA` en consultas/historial). 
- **Impacto:** reportes/filtros pueden omitir registros por mismatch de estado.
- **Prueba:** listar CxC/CxP pagadas y comparar con estados reales.

### C-005 (MEDIA) — Compras: RPC existe pero endpoint tiene lógica extensa
- **Evidencia:** `0013` crea `record_internal_purchase`; endpoint `POST /api/purchases` (`11883-12050`) calcula totales y maneja respuesta.
- **Impacto:** riesgo de doble ingreso de inventario/CxP si endpoint no usa RPC de forma exclusiva o si hay reintentos.
- **Estado:** NO VERIFICADO.

### C-006 (MEDIA) — Gastos con pagos y movimientos bancarios
- **Evidencia:** `/api/expenses` CRUD y `/api/expenses/:id/pay` (`7721-8070`).
- **Impacto:** validar atomicidad gasto->pago->movimiento banco->cuenta por pagar; riesgo de pago registrado sin egreso bancario o viceversa.
- **Estado:** NO VERIFICADO.

### C-007 (MEDIA) — Eliminación de proveedores/clientes con obligaciones
- **Evidencia:** hay `DELETE /api/suppliers/:id` y `DELETE /api/customers/:id` (`6424`, `4375`). FKs/restricts existen en algunas tablas (`customer_advances.customer_id` restrict, purchases/payables referencias).
- **Impacto:** borrado puede fallar o dejar datos huérfanos según tabla; UI puede mostrar error técnico.
- **Prueba:** intentar borrar cliente/proveedor con ventas/CxC/CxP/anticipos.

### C-008 (BAJA) — Duplicidad de proveedores/clientes
- **Evidencia:** migración `0020_suppliers_dedup_and_unique_constraint.sql` existe; clientes no muestran constraint equivalente en revisión rápida.
- **Impacto:** duplicados afectan estados de cuenta y selección en POS.

## Casos obligatorios
- Pago aplicado a deuda correcta: **NO VERIFICADO** (requiere prueba).
- No desaparición de deudas por actualización: **NO VERIFICADO**.
- Abonos/parciales/cancelaciones/saldos/vencimientos/historial: **PARCIAL**.
- Proveedores/compras/facturas pendientes/abonos/vencimientos: **PARCIAL**.
- Pago reduce obligación correspondiente: **NO VERIFICADO**.
