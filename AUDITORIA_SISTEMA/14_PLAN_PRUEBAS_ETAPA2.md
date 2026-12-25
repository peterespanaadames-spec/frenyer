# 14 - Plan de pruebas controladas (Etapa 2) — SOLO con autorización

## Reglas previas (obligatorias)
- Ejecutar únicamente en **entorno aislado** (copia de BD/sandbox) con **datos ficticios**.
- No tocar producción, no ejecutar migraciones destructivas, no borrar datos reales.
- Usar usuarios de prueba por rol: Gerente, Administrador, Cajero, Cliente.
- Registrar evidencia: captura, request/response, timestamp, usuario, ID de registro, consulta SQL de verificación solo lectura.
- No aprobar por “se ve en UI”: confirmar persistencia y efecto contable/inventario.

## P0 — Críticas (primero)

### P0-1 Prueba Lapicero BCV (obligatoria)
- Tipo: funcional + integración + persistencia.
- Datos: producto Lapicero 10 USD; tasa miércoles 9.26; tasa sábado 10.00.
- Pasos:
  1. Fijar tasa miércoles y confirmar tasa efectiva.
  2. Crear venta de 1 Lapicero.
  3. Cambiar tasa a 10.00 sábado.
  4. Consultar venta original (API y BD).
- Esperado: venta conserva `total_usd=10.00`, `exchange_rate=9.26`, `total_ves=92.60`.
- Evidencia: JSON venta, fila `sales`, `sale_items`, `payments`, reporte ventas.

### P0-2 Concurrencia de venta misma última unidad
- Tipo: concurrencia.
- Pasos: stock=1, dos cajeros emiten venta simultánea.
- Esperado: solo una venta confirmada; stock final 0; no venta doble.
- Evidencia: respuestas API, `products.stock/stock_base`, `sales`, `inventory_movements`.

### P0-3 Atomicidad de venta
- Tipo: integración/falla inducida.
- Pasos: simular fallo tras insertar venta antes de completar movimientos/CxC (en sandbox con mecanismo controlado).
- Esperado: rollback total o compensación segura; no quedan registros parciales.
- Evidencia: conteo por sale_id en tablas relacionadas.

### P0-4 Movimiento bancario fallback
- Tipo: integración.
- Pasos: provocar fallo RPC (sandbox) y ejecutar movimiento; simular error insert movimiento.
- Esperado: saldo y ledger consistentes.
- Evidencia: `bank_accounts.balance` vs suma `bank_movements`.

### P0-5 Aislamiento tenant
- Tipo: seguridad/integración.
- Pasos: con usuario org A intentar leer/editar IDs de org B (ventas, clientes, cuentas, productos, pagos).
- Esperado: 403/404 sin fuga.
- Evidencia: requests/responses.

## P1 — Altas

### P1-1 Matriz RBAC por endpoint
- Probar anónimo/cliente/cajero/admin/gerente contra endpoints sensibles (`/api/users`, `/api/backup`, `/api/bank-accounts`, `/api/products`, `/api/debug/*`, `/api/quotes/migration-sql`, `/api/supabase/migrations-bundle`).
- Esperado: acceso solo según matriz aprobada.

### P1-2 Correlativos concurrentes
- Emitir 20 ventas/cotizaciones/pedidos concurrentes.
- Esperado: sin duplicados ni saltos injustificados.

### P1-3 Pagos CxC parciales/mixtos
- Crear CxC USD, registrar pagos parciales USD/VES mixtos.
- Esperado: saldo correcto, pagos aplicados a deuda correcta, tasa histórica preservada.

### P1-4 CxP pago parcial
- Igual para CxP con proveedor.

### P1-5 Transferencia intermoneda
- USD->VES con tasa explícita y comisión.
- Esperado: débito/crédito correctos, movimientos trazables, saldos consistentes.

### P1-6 Conversión cotización->factura
- Convertir una vez, reintentar y concurrente.
- Esperado: una sola factura; cotización cambia estado correcto.

## P2 — Funcionales completas

### P2-1 Ventas
Contado USD, contado VES, crédito, pago mixto, descuento, recargo, IGTF/IVA (si aplica), anulación/devolución/nota (si existe), reimpresión.

### P2-2 Inventario
Crear producto, ajustar entrada/salida, compra, venta, kardex, stock_base kg/L.

### P2-3 CxC
Crear manual, desde venta, abono, saldo cero, vencimiento, recordatorio, estado de cuenta.

### P2-4 CxP
Crear manual, desde compra/gasto, abono, saldo cero, vencimiento.

### P2-5 Gastos
Fijo/variable, USD/VES, pago contado/crédito/parcial, categoría.

### P2-6 Anticipos
Crear USD/VES, aplicar a CxC, devolver, anular, saldo final.

### P2-7 Reportes
Comparar totales con BD para ventas, CxC, CxP, inventario, bancos, flujo caja.

### P2-8 Backup/restore (sandbox)
Generar backup, restaurar en entorno aislado, validar conteos y saldos.

## P3 — Seguridad

- IDOR por IDs en todos los recursos.
- Rate limit login/OTP/pedidos/cedula.
- CORS/origin.
- Uploads maliciosos (tipo/tamaño/path traversal).
- Exposición de datos en recibos públicos/tracking.
- Manejo de errores sin fuga SQL/stack.

## Criterios de aprobación
- 100% P0 aprobadas.
- 0 hallazgos críticos/altos abiertos en módulos financieros.
- Evidencia SQL/API/UI consistente por caso.
- Reconciliación bancaria y de CxC/CxP sin diferencias > 0.01.

## Recursos necesarios
- Entorno Supabase aislado o base clonada.
- Usuarios de prueba por rol.
- Datos semilla: 2 sucursales, 5 productos (unidad/kg/L), 2 clientes, 2 proveedores, 3 cuentas bancarias USD/VES.
- Herramienta para concurrencia (k6/Playwright/paralelo controlado) solo en sandbox.
- Acceso de solo lectura a BD para verificación.
