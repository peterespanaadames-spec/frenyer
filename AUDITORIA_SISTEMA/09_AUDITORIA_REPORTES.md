# 09 - Auditoría de reportes y estados de cuenta

## Evidencia principal
- Backend: `/api/dashboard/summary` (`11213-11395`), `/api/sales/report` (`8171-8238`), `/api/sales/rotation` (`8108-8136`), `/api/exchange-rates/history` (`1433-1449`), `/api/reports/process-transactions` (`1533-1558`).
- Frontend: `src/modules/sales/pages/SalesReport.tsx`, `SaleDetailPage.tsx`, `src/modules/finance/pages/AccountsReport.tsx`, `CompanyHealth.tsx`, `ProfitLoss.tsx`, `src/modules/inventory/pages/DailyInventoryReport.tsx`, `src/lib/reportUtils.ts`.

## Hallazgos

### R-001 (ALTA) — `/api/sales/report` usa tasa guardada de venta (bien) pero tiene fallback local mezclado
- **Evidencia:** consulta `sales` y retorna campos originales; arma respuesta con `rate` actual solo como referencia (`8216` usa `lastCertifiedRate?.appliedRate ?? null`), no recalcula ventas. Si falla carga de ventas, cae a `localSales.load(orgId)` (`8218-8223`).
- **Impacto:** puede mezclar fuente local y remota; la UI debe distinguir origen. Riesgo de reporte no confiable en contingencia.

### R-002 (MEDIA) — Dashboard usa tasa activa para valorizar CxC/CxP/gastos
- **Evidencia:** `activeRate = getCertifiedRate()` y conversiones `amount/rate` (`11240-11257`, `11324-11338`).
- **Impacto:** reportes gerenciales cambian con tasa actual; no apto como histórico contable exacto.

### R-003 (MEDIA) — Filtros de fecha/zona horaria no verificados de punta a punta
- **Evidencia:** backend retorna datos y frontend filtra/procesa (`SalesReport.tsx`/`reportUtils.ts` no auditados completamente en esta etapa).
- **Impacto:** riesgo de excluir transacciones en borde de día (00:00/23:59) o por zona horaria.
- **Prueba:** ventas a las 23:59 VET y 00:01, filtro mismo día/rango.

### R-004 (MEDIA) — Reportes sin contrato de “fuente de verdad” único
- **Evidencia:** hay mezcla de Supabase, local JSON fallback y cálculos cliente.
- **Impacto:** diferencias entre pantalla y exportación/BD.

### R-005 (BAJA) — `/api/reports/process-transactions` no protegido y no persiste
- **Evidencia:** `1533-1558`.
- **Impacto:** utilidad ambigua, superficie innecesaria.

## Estado por reporte (inspección)
- Ventas diarias/mensuales/históricas: **PARCIAL** (endpoint ventas existe).
- Compras: **NO VERIFICADO** (no se vio endpoint de reporte específico).
- Inventario/kárdex: **PARCIAL** (movements endpoint y pantallas existen).
- Cuentas bancarias/movimientos: **PARCIAL**.
- CxC/CxP: **PARCIAL**.
- Clientes/proveedores: **PARCIAL**.
- Flujo de caja/financieros: **PARCIAL** (CompanyHealth/ProfitLoss existen, lógica no completamente verificada).
- Estados de cuenta: **NO VERIFICADO**.

## Verificación recomendada en Etapa 2
Comparar para un periodo cerrado:
1. Suma de `sales.total_usd/ves` (BD) vs reporte de ventas.
2. Suma de `payments` vs abonos CxC y movimientos bancarios.
3. Suma de `inventory_movements` vs stock final por producto.
4. Saldos bancarios vs ledger.
5. CxP/CxC abiertas vs pagos aplicados.
