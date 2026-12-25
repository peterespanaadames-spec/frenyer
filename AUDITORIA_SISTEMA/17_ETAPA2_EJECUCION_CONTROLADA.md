# 17 - Etapa 2: ejecución controlada (autorizada, alcance limitado seguro)

Fecha: 2026-03-26  
Autorización recibida: “1” / “hazlo” (el usuario autorizó continuar).  
Alcance ejecutado: **Opción A segura (local/aislado, sin tocar Supabase real ni producción)**, porque no se proporcionó un sandbox de BD separado.

## Restricciones respetadas
- No se modificó código, migraciones, configuración, datos, usuarios ni secretos.
- No se ejecutaron migraciones, operaciones financieras contra BD, scripts de tenant-isolation, Playwright contra entorno real ni pruebas destructivas.
- No se usó `.env.local` ni se leyeron secretos.

## Pruebas ejecutadas (controladas)

### T2-001 Pruebas unitarias existentes (Vitest)
- Comando: `npx vitest run`
- Resultado: **APROBADO**
- Evidencia: 11 archivos de prueba, 85 tests passed, 0 failed. Duración 1.04s.
- Cobertura observada: utilidades (`advances`, `otp`, `recovery`, `codeMatching`, `measure`, `productSpreadsheet`, `sales/totals`, `imageCompression`, `paymentReminder`, `reportUtils`, `serverlessImports`).
- Limitación: no cubren API, BD, RBAC end-to-end, concurrencia, ni flujos financieros persistidos.

### T2-002 Simulación matemática Lapicero (solo cálculo local, sin BD)
- Comando (Node local, sin DB): cálculo de redondeo.
- Entrada: `usd=10`, `rateWed=9.26`, `rateSat=10`.
- Resultado: `total_ves_miercoles=92.6` (92,60 Bs), `total_ves_si_se_recalculara_sabado=100`.
- Estado: **OBSERVACIÓN (parcial)**.
- Conclusión: la aritmética esperada es correcta; **NO VERIFICADO** que el sistema persista y preserve estos valores en `sales/sale_items/payments` y reportes al cambiar la tasa real. La prueba obligatoria Lapicero sigue **pendiente en sandbox**.

## Pruebas NO ejecutadas (bloqueadas por falta de sandbox)
- P0-1 Lapicero end-to-end contra API/BD (obligatoria).
- P0-2 Concurrencia de venta última unidad.
- P0-3 Atomicidad de venta con fallo inducido.
- P0-4 Atomicidad bancaria fallback.
- P0-5 Aislamiento tenant con datos reales de BD.
- P1/P2/P3 funcionales, RBAC real, CxC/CxP, transferencias, backup/restore.

Motivo: no hay entorno Supabase sandbox confirmado; ejecutar estas pruebas sobre la BD/config actual podría afectar datos reales.

## Evidencia de riesgo confirmada por inspección (relevante para Etapa 2)
- Venta no atómica: `api/server.ts:8624-9124`.
- Fallback bancario no atómico: `api/server.ts:5656-5752`.
- Tasa manual no refresca memoria: `api/server.ts:1454-1528`.
- Endpoint sin auth: `api/server.ts:1533-1558`.
- RLS cerrado con service role: `supabase/migrations/0032_enable_rls_security.sql`.

## Siguiente paso seguro recomendado
Autorizar **Etapa 2 opción B** con sandbox Supabase aislado (clon/proyecto de pruebas) y datos ficticios. Con eso se puede ejecutar P0 completo, incluyendo Lapicero obligatorio y concurrencia, sin riesgo a producción.