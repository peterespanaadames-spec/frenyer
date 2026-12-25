# 03 - Matriz de auditoría (Etapa 1 - inspección estática)

Leyenda estado: APROBADO / REPROBADO / OBSERVACIÓN / NO VERIFICADO / BLOQUEADO POR FALTA DE ACCESO.  
Tipo de verificación en esta etapa: **Inspección estática** (código/migraciones/docs). No se ejecutaron pruebas funcionales, automatizadas ni de integración.

| Módulo | Procedimiento | Archivo/endpoint | Tablas/RPC | Validaciones observadas | Riesgo | Estado | Prueba etapa 2 |
|---|---|---|---|---|---|---|---|
| Auth | Login por clave | `api/server.ts:/api/auth/login` (12678) | `profiles`, auth Supabase | rate limit, validación credenciales (parcial) | bypass fuerza bruta distribuida | OBSERVACIÓN | Intentos fallidos, lockout, sesión válida |
| Auth | OTP/registro/recuperación | `/api/auth/otp/*`, `/api/auth/register`, `/api/auth/recovery/*` (12788-13631) | auth/users/profiles | flujos existen | abuso OTP/recuperación | NO VERIFICADO | Flujo completo con usuario de prueba |
| Auth | Google OAuth | `/api/auth/google*` (13910-13993) | auth | callback existe | configuración redirect/origin | NO VERIFICADO | Login Google en entorno aislado |
| Usuarios/RBAC | Listar/crear/editar usuarios | `/api/users*` 7058-7635; `/api/admin/users/*` 14046-14117 | `profiles`, `organization_members`, auth admin | auth + role checks | admin puede gestionar usuarios (contradice regla) | REPROBADO | Matriz por rol |
| Usuarios/RBAC | Guard frontend | `src/components/auth/ProtectedRoute.tsx`, `AuthContext.tsx`, `router` | n/a | guards UI | bypass solo frontend | OBSERVACIÓN | Navegación directa por rol |
| Monedas/BCV | Obtener tasa BCV | `/api/bcv/rates` 1252 | memoria + externa | cache TTL, fallback | endpoint público, dependencia externa | OBSERVACIÓN | Simular falla BCV/DolarAPI |
| Monedas/BCV | Guardar tasa manual | `/api/bcv/rates/manual` 1454 | `exchange_rates` | rol admin/gerente | no actualiza lastCertifiedRate | REPROBADO | Guardar manual y emitir venta |
| Monedas/BCV | Tasa de transacción | `resolveTransactionRate` 1102 | n/a | rechaza sin tasa; tolera ±20% | desviación aceptada | OBSERVACIÓN | tasas límite 20% |
| Monedas/BCV | Historial tasas | `/api/exchange-rates/history` 1433 | `exchange_rates` | filtro org | incompleto (sin valueDate/future metadata) | OBSERVACIÓN | consultar historial tras manual/BCV |
| Ventas/POS | Emitir venta | `POST /api/sales` 8624 | `sales`,`sale_items`,`payments`,`products`,`inventory_movements`,`accounts_receivable` | valida stock, recalcula totales | no atómica, sobreventa | REPROBADO | concurrencia última unidad |
| Ventas | Reporte ventas | `GET /api/sales/report` 8171 | `sales`,`customers`,`bank_accounts`,`payments`,`sale_items` | usa datos guardados | fallback local mezcla fuentes | OBSERVACIÓN | comparar BD vs reporte |
| Cotizaciones | Crear cotización | `POST /api/quotes` 4452 | `sales`/quotes schema | valida cliente/items, tasa resuelta | correlativo por lectura | OBSERVACIÓN | crear concurrente |
| Cotizaciones | Convertir a factura | `POST /api/quotes/:id/convert` 4629; RPC `0011` | `sales`,`sale_items`,`products`,`accounts_receivable` | RPC existe | idempotencia/doble conversión | NO VERIFICADO | doble click/concurrencia |
| Pedidos | Crear pedido público | `POST /api/orders` 2921 | `orders`, JSON local | rate limit, valida stock, precio servidor | persistencia mixta/local | OBSERVACIÓN | pedido público completo |
| Pedidos | Tracking público | `GET /api/orders/track/:query` 4096 | orders | público | posible fuga datos | NO VERIFICADO | enumeración de códigos |
| Inventario | Ajuste manual | `POST /api/inventory/adjustments` 2668 | `products`,`inventory_movements` | auth vía middleware | concurrencia/validación signo | NO VERIFICADO | ajuste simultáneo |
| Inventario | Kárdex/movimientos | `GET /api/inventory/movements` 2518 | `inventory_movements` | GET protegido por requireAuthForMethods | POST/otros métodos no cubiertos por wrapper? | OBSERVACIÓN | matriz métodos |
| Bancos | Crear/editar cuentas | `/api/bank-accounts` 5208-5410 | `bank_accounts` | auth prefijo | sin RBAC admin/gerente | REPROBADO | cajero crea/edita cuenta |
| Bancos | Movimiento manual | `POST /api/bank-movements` 5588 | `bank_accounts`,`bank_movements`, RPC 0012 | valida monto/tipo | fallback no atómico | REPROBADO | fallo insert movimiento |
| Bancos | Transferencia | `POST /api/bank-transfers` 5754 | `bank_accounts`,`bank_movements`, RPC 0012 | valida cuentas/montos | fallback complejo | NO VERIFICADO | transferencia inter-moneda |
| CxC | Crear cuenta manual | `POST /api/accounts-receivable` 9452 | `accounts_receivable` | auth | validaciones de negocio a confirmar | NO VERIFICADO | crear saldo inicial |
| CxC | Abono | `POST /api/accounts-receivable/:id/payments` 9955 | `accounts_receivable`,`receivable_payments`,`bank_movements` | rate/tasa resuelta | doble pago/parcial inconsistente | NO VERIFICADO | pago parcial y doble POST |
| Anticipos | Crear/aplicar/devolver/anular | `/api/customer-advances*` 10270-10764 | RPC `0033` | SQL transaccional | coordinación app/UI | OBSERVACIÓN | ciclo completo anticipo |
| CxP | Crear/pagar | `/api/accounts-payable*` 11199-11844 | `accounts_payable`,`payable_payments`, RPC 0008 | RPC disponible | fallback manual | NO VERIFICADO | pago parcial proveedor |
| Compras | Registrar compra | `POST /api/purchases` 11883 | `purchases`,`purchase_items`,`products`,`accounts_payable`, RPC 0013 | RPC disponible | doble ingreso stock/CxP | NO VERIFICADO | compra contado/crédito |
| Gastos | Crear/pagar | `/api/expenses*` 7721-8070 | `expenses`,`expense_payments`,`bank_movements` | auth | atomicidad | NO VERIFICADO | gasto USD/VES + pago |
| Reportes | Dashboard resumen | `/api/dashboard/summary` 11213 | varias tablas | auth | usa tasa activa para valoración | OBSERVACIÓN | comparar con histórico |
| Backup | Exportar respaldo | `/api/backup` 14196 | múltiples tablas | adminFamily | expone PII/finanzas, sin auditoría descarga | OBSERVACIÓN | respaldo y restauración en sandbox |
| Seguridad | Migraciones bundle | `/api/supabase/migrations-bundle` 12093 | archivos SQL | adminFamily | fuga info interna | OBSERVACIÓN | acceso admin/no admin |
| Seguridad | Debug bancos | `/api/debug/*` 5541-5587 | bank tables | adminFamily + org filter | superficie innecesaria | OBSERVACIÓN | acceso cajero/admin |
| DB | RLS global | migración `0032` | todas | habilita RLS sin políticas | depende de service role backend | BLOQUEADO POR FALTA DE ACCESO | verificar pg_policies/grants |
| DB | Unicidad SKU/doc_number | migraciones varias | products/sales/orders | no vista | duplicados | NO VERIFICADO | constraints reales BD |
