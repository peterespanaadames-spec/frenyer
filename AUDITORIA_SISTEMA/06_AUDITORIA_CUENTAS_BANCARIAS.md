# 06 - Auditoría de cuentas bancarias y tesorería

## Evidencia principal
- API: `api/server.ts:5208-5410` cuentas/métodos de pago; `5506-5752` movimientos; `5754-6196` transferencias; `5541-5587` debug.
- RPCs: `supabase/migrations/0012_atomic_bank_movements.sql` (`record_bank_movement`, `record_bank_transfer`).
- Persistencia local: `load/savePersistedBankMovements`, `load/savePersistedPaymentMethods` (`5332-5410`).
- Integraciones: ventas crédito registran pagos (`8914-8929`, `9043-9081`), anticipos llaman RPCs SQL, gastos/compras/pagos CxP/CxC crean movimientos bancarios.

## Hallazgos

### B-001 (CRÍTICA) — Fallback manual de movimientos no transaccional
- **Evidencia:** `/api/bank-movements` intenta RPC `record_bank_movement` (`5656-5674`); si falla, hace loop de lectura saldo + PATCH compare-and-set por `balance=eq.actual` (`5678-5710`) y luego inserta movimiento (`5727-5734`) y guarda local (`5736-5741`).
- **Impacto:** si el PATCH aplica pero falla el insert del movimiento, el saldo cambia sin movimiento auditable; si el insert aplica y falla persistencia local/otra etapa, hay divergencia. No es atómico.
- **Prueba:** simular fallo de insert movimiento tras PATCH (entorno aislado) y comparar `bank_accounts.balance` vs suma de `bank_movements`.

### B-002 (ALTA) — Transferencia también tiene fallback complejo/manual
- **Evidencia:** `/api/bank-transfers` usa RPC primero (`5792+` en zona leída) y contiene lógica de fallback posterior (archivo muy extenso, no completamente auditado línea a línea en esta etapa).
- **Impacto:** riesgo de débito sin crédito, doble comisión, o descuadre por fallo parcial.
- **Estado:** NO VERIFICADO completamente; requiere revisión detallada de líneas 5805+ y prueba de integración.

### B-003 (ALTA) — Endpoints de bancos/métodos de pago no validan rol ni payload robustamente
- **Evidencia:** `/api/bank-accounts` POST/PATCH/DELETE (`5238-5350`) y `/api/payment-methods` (`5427-5503`) no muestran validación de rol admin/gerente; están bajo `authRequiredPrefixes` (staff autenticado). POST inserta cuerpo casi directo (`created = {id:...}` y también envía `...method` a Supabase).
- **Impacto:** cajero u otro staff podría crear/modificar/eliminar cuentas o métodos de pago; riesgo de fraude/configuración indebida.
- **Prueba:** como cajero crear cuenta bancaria y método de pago, luego usarla en movimiento.

### B-004 (MEDIA) — Uso de `supabaseServiceRestRequest` / `supabaseRestRequest` directo
- **Evidencia:** debug endpoints usan `supabaseRestRequest` con filtro manual org (`5548-5579`). Fallback de pagos CxC usa `supabaseServiceRestRequest` para `receivable_payments` (`9068-9074`).
- **Impacto:** bypass de capa `authenticatedSupabaseRestRequest` (aunque aquí hay filtro manual). Patrón peligroso si se replica sin filtro.

### B-005 (MEDIA) — Persistencia local de movimientos y métodos puede divergir
- **Evidencia:** movimientos GET mezcla Supabase + local (`5510-5535`); POST guarda local siempre (`5736`); métodos de pago usan archivo local por defecto y seed hardcodeado (`5374-5393`).
- **Impacto:** en serverless `/tmp` se pierde; en local puede mostrar movimientos no existentes en DB o duplicar vista.
- **Prueba:** crear movimiento, reiniciar entorno, comparar vista UI/API/DB.

### B-006 (MEDIA) — Conciliación saldo = inicial + entradas - salidas no verificable automáticamente
- **Evidencia:** no se observó endpoint/job de reconciliación; fallback manual calcula delta y redondea a 2 decimales (`5649-5651`, `5688`).
- **Impacto:** descuadres silenciosos.
- **Prueba:** reconstruir saldo por suma de movimientos confirmados y comparar con `bank_accounts.balance`.

### B-007 (BAJA) — Debug endpoints exponen metadatos operativos
- **Evidencia:** `/api/debug/bank-movements-check` y `/api/debug/accounts-list` (`5541-5587`) requieren auth y rol adminFamily, retornan ids, nombres de cuentas y huérfanos.
- **Impacto:** superficie de diagnóstico innecesaria en producción; útil para soporte pero debe estar detrás de flag.

## Comprobaciones solicitadas (estado)
- Creación de cuentas/saldos iniciales: **PARCIAL** (endpoints existen, validación de negocio no exhaustiva).
- Ingresos/retiros/transferencias: **PARCIAL**.
- Débitos/créditos/movimientos: **PARCIAL**.
- Transferencias entre monedas con tasa explícita: **PARCIAL** (RPC 0012 exige rate>0; fallback usa rate resuelta).
- No movimientos duplicados: **NO VERIFICADO**.
- No pérdida de operaciones: **RIESGO ALTO** por fallback no atómico.
- Saldos consistentes: **NO VERIFICADO**.
- Trazabilidad: **PARCIAL** (campos concept/reference/user_name/rate existen).
- Fórmula saldo final: **NO VERIFICADO** (requiere reconciliación en BD real).
