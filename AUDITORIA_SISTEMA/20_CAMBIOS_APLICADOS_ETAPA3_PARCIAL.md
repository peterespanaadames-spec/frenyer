# 20 - Cambios aplicados (Etapa 3 parcial, autorizada por usuario)

Fecha: 2026-03-26  
Autorización: usuario solicitó aplicar opción 4 (P0-2/P0-3).  
Alcance real aplicado: **mitigación parcial en código** (sin migración SQL ejecutada, sin tocar BD).

## Cambios en código

### 1) `api/server.ts` — Movimientos bancarios: fail-closed (P0-3 parcial)
- Antes: si fallaba RPC `record_bank_movement`, el backend hacía fallback manual no atómico (PATCH saldo + INSERT movimiento + persistencia local JSON).
- Ahora: si falla la RPC, responde `503 BANK_MOVEMENT_RPC_REQUIRED` y no modifica saldo/movimiento por ruta manual.
- Objetivo: evitar descuadre silencioso saldo/ledger.

### 2) `api/server.ts` — Transferencias bancarias: fail-closed (P0-3 parcial)
- Antes: fallback manual no atómico (dos PATCH de saldo + dos inserts + JSON local, sin transacción).
- Ahora: si falla RPC `record_bank_transfer`, responde `503 BANK_TRANSFER_RPC_REQUIRED`.
- Objetivo: evitar débito/crédito parcial.

### 3) `api/server.ts` — Ventas: guardia anti-duplicado por documento (P0-2 parcial)
- Antes: se insertaba venta sin verificación previa de `doc_number` duplicado en la misma organización/tipo.
- Ahora: verificación previa `sales` por `organization_id + doc_type + doc_number`; si existe, responde `409 DUPLICATE_SALE_DOC`.
- Objetivo: reducir duplicados por doble click/reintento.
- **Limitación:** no reemplaza atomicidad transaccional completa; todavía existe ventana de carrera entre la verificación y el insert.

## Validación ejecutada
- `npx vitest run`: 11 archivos, 85 tests aprobados.
- `npm run lint`: OK.
- `npx tsc -b --pretty false`: OK.

## No aplicado (pendiente, requiere migración SQL + sandbox)
- P0-2 completo: RPC/transacción SQL `create_sale_atomic` (bloqueo `FOR UPDATE` de stock, inserción atómica venta/items/pagos/movimientos/CxC, idempotencia real).
- P0-3 completo: validar que 0012 esté aplicada en todos los entornos; eliminar dependencia de fallback en todos los flujos relacionados; reconciliación.
- Pruebas P0 de Etapa 2 en sandbox (Lapicero end-to-end, concurrencia última unidad, falla inducida).

## Riesgos residuales
- Si la migración 0012 no está aplicada en algún entorno, movimientos/transferencias quedarán bloqueados (fail-closed) hasta aplicarla.
- Ventas siguen sin atomicidad total; la guardia anti-duplicado reduce riesgo pero no elimina carrera.
- No se ejecutaron migraciones ni pruebas contra BD.