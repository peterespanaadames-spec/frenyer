# 23 - Cambios aplicados (Etapa 3 continuación)

Fecha: 2026-03-26  
Sin migraciones. Sin cambios de BD. Sin ejecución contra datos reales.

## Cambios adicionales en `api/server.ts`

### P0-4 parcial — Tasa manual refresca memoria
- En `POST /api/bcv/rates/manual`, tras guardar la tasa en `exchange_rates`, se actualiza `lastCertifiedRate`, `bcvExternalCache` y `bcvExternalCachedAt`.
- Objetivo: evitar que el proceso siga usando una tasa vieja/no cargada después de registrar una tasa manual.

## Corrección de informe
- H-009 se corrigió como falso positivo parcial: `/api/reports/process-transactions` sí está detrás de `authRequiredPrefixes` (`api/server.ts:611,1034`). Ver `21_CORRECCION_HALLAZGO_H009.md`.

## Entregable adicional
- `22_PROPUESTA_SQL_VENTA_ATOMICA_NO_APLICADA.md`: diseño de RPC atómica para ventas (no aplicada).

## Validación
- `npx vitest run`: 85/85 OK.
- `npm run lint`: OK.
- `npx tsc -b --pretty false`: OK.