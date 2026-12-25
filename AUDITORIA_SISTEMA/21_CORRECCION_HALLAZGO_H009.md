# 21 - Corrección de hallazgo H-009

Durante la Etapa 3 se confirmó que `/api/reports/process-transactions` **sí está protegido** por el middleware global `app.use(authRequiredPrefixes, authenticateSupabaseRequest)` porque el prefijo está incluido en `authRequiredPrefixes` (`api/server.ts:611`).

**Corrección al informe inicial:** H-009 queda como **OBSERVACIÓN BAJA / falso positivo parcial** (no es endpoint público). Se mantiene la observación de que el endpoint es de utilidad ambigua y debería revisarse su necesidad.

Evidencia:
- `api/server.ts:608-637` incluye `/api/reports/process-transactions`.
- `api/server.ts:1034` monta `authenticateSupabaseRequest` para `authRequiredPrefixes`.
- `api/server.ts:1533` registra el handler.