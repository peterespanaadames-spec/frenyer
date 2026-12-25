# 19 - Checklist de validación post-corrección (Etapa 4 futura)

Usar solo después de aplicar correcciones en sandbox y con autorización.

## Seguridad / RBAC
- [ ] Anónimo no accede a endpoints internos.
- [ ] Cliente no accede a `/api/sales`, `/api/bank-accounts`, `/api/users`, `/api/backup`, `/api/debug/*`.
- [ ] Cajero no accede a funciones de gerente/admin restringidas.
- [ ] Administrador no gestiona usuarios si la regla final lo prohíbe.
- [ ] Gerente puede administrar usuarios.
- [ ] Ningún endpoint permite leer/modificar datos de otra organización.

## Monedas / BCV (obligatorio)
- [ ] Lapicero: 10 USD × 9,26 = 92,60 Bs (miércoles) se conserva tras cambio de tasa sábado a 10,00.
- [ ] `sales.exchange_rate/total_usd/total_ves` históricos no cambian.
- [ ] Pagos guardan tasa de operación.
- [ ] No se usa tasa actual para recalcular históricos.
- [ ] Tasa manual persiste y se usa correctamente.
- [ ] Sin tasa certificada: la operación falla con error controlado (no guarda tasa 1).

## Ventas / Inventario
- [ ] Dos ventas concurrentes por última unidad: solo una pasa.
- [ ] No hay venta parcial huérfana (venta sin items/pagos/stock consistente).
- [ ] Correlativo/doc_number/control_number no se duplican.
- [ ] Stock y stock_base coinciden.
- [ ] Kárdex refleja cada venta/compra/ajuste.

## CxC / CxP / Anticipos
- [ ] Abono parcial reduce saldo correcto.
- [ ] Doble POST de pago no duplica abono.
- [ ] CxC/CxP llega a saldo 0 y estado correcto.
- [ ] Anticipo crea/aplica/devuelve/anula con saldo correcto y movimiento bancario correcto.

## Bancos
- [ ] `saldo final = saldo inicial + entradas - salidas` (conciliación).
- [ ] Transferencia intermoneda: débito y crédito correctos.
- [ ] No hay movimiento sin efecto en saldo ni saldo sin movimiento (según regla).
- [ ] Falla simulada no descuadra ledger.

## Reportes / Backup
- [ ] Reporte de ventas = suma BD por periodo.
- [ ] CxC/CxP reportes = estados reales.
- [ ] Reporte inventario = movimientos.
- [ ] Backup generado en sandbox se restaura y valida.