# 04 - Auditoría de monedas y tasa BCV (prioridad crítica)

## Evidencia principal
- `api/server.ts:1047-1153` estado/rules de tasa: `lastCertifiedRate` en memoria, `LEGACY_DEFAULT_RATE=877.90`, tolerancia 20%, `resolveTransactionRate`, `calculateTransactionVES`.
- `api/server.ts:1252-1528` endpoints `/api/bcv/rates`, `/api/exchange-rates/history`, `/api/bcv/rates/manual`.
- `api/server.ts:1533-1558` `/api/reports/process-transactions` (normaliza transacciones recibidas; no persiste).
- Usos de `resolveTransactionRate/calculateTransactionVES`: ventas, cotizaciones, anticipos, pagos CxC/CxP, compras, movimientos/transferencias bancarias. (búsqueda estática).
- Campos de tasa en ventas: `exchange_rate`, `total_usd`, `total_ves` (`8624-9124`, insert sale). Cotizaciones guardan `exchange_rate` (`4464-4490`). Compras guardan `exchange_rate` (`11889-11940`).
- `exchange_rates` tabla en migraciones (`0001/0002` con `rate numeric(24,10)`; manual insert en `1502-1513`).

## Hallazgos

### M-BCV-001 (ALTA) — Aceptación de tasa del cliente dentro de ±20%
- **Estado:** OBSERVACIÓN / RIESGO.
- **Evidencia:** `resolveTransactionRate` devuelve la tasa del cliente si es >1 y la desviación contra la certificada es <=20% (`1119-1127`); si falta o es inválida usa certificada; si no hay certificada lanza `RateUnavailableError` (`1129-1138`).
- **Impacto:** un cliente/API interna comprometida puede fijar una tasa ligeramente desviada (hasta 20%) en operaciones válidas; en escenarios de alta volatilidad puede generar diferencias materiales. También permite registrar tasa manual/futura enviada por cliente si pasa la regla.
- **Prueba propuesta:** enviar venta/cotización/pago con tasa certificada 100 y tasa enviada 119 (aceptada) vs 121 (rechazada/corregida), validar valor guardado.

### M-BCV-002 (ALTA) — Tasa certificada depende de memoria de proceso
- **Estado:** REPROBADO por inspección estática.
- **Evidencia:** `lastCertifiedRate` es variable global en memoria (`1058-1072`). Se actualiza al consultar `/api/bcv/rates` (`1415`) pero **no se actualiza** en `/api/bcv/rates/manual` tras guardar (`1502-1528` solo persiste en DB y responde payload, sin asignar `lastCertifiedRate`).
- **Impacto:** tras reinicio serverless/instancia nueva, no hay tasa certificada hasta consultar BCV o implementar carga desde DB; operaciones pueden fallar con `RATE_UNAVAILABLE` (seguro) o comportarse inconsistente. La tasa manual recién guardada puede no usarse por `resolveTransactionRate` hasta una recarga externa.
- **Prueba propuesta:** en entorno aislado, reiniciar proceso, llamar `POST /api/sales` sin tasa; luego guardar tasa manual y emitir venta sin `exchange_rate`; confirmar qué tasa aplica.

### M-BCV-003 (ALTA) — Regla “tasa futura aplicada” y fecha valor no se persisten en `exchange_rates`
- **Estado:** OBSERVACIÓN.
- **Evidencia:** `/api/bcv/rates` calcula `valueDate`, `isFutureApplied` (`1373-1414`) pero al guardar manualmente solo inserta `rate`, `is_future_rate`, `source`, `observed_at` (`1502-1513`); no guarda `valueDate`, ni `future_rate`, ni `current_rate`, ni marca la tasa BCV externa en DB.
- **Impacto:** auditoría histórica incompleta de la decisión de tasa (qué fecha valor BCV tenía, si era futura). La UI puede mostrarlo en memoria, pero la persistencia histórica queda pobre.

### M-BCV-004 (MEDIA) — Uso de tasa actual para CxC/CxP en dashboard
- **Estado:** OBSERVACIÓN.
- **Evidencia:** `/api/dashboard/summary` usa `getCertifiedRate()` como `activeRate` para convertir CxC/CxP cuando falta tasa (`11240-11257`, `11315-11338`).
- **Impacto:** métricas ejecutivas pueden variar con la tasa actual y no representar equivalente histórico exacto de origen; no altera el registro original, pero sí reportes de gestión.

### M-BCV-005 (MEDIA) — Redondeo mixto y punto flotante JS
- **Estado:** OBSERVACIÓN.
- **Evidencia:** `roundRate` 4 decimales (`1080`), `roundMoney` 2 decimales (`8244`), pero hay cálculos intermedios con `Number`, `parseFloat`, multiplicaciones/divisiones JS (`calculateTransactionVES` usa `Math.round(usd*rate*100)/100`). En anticipos SQL se usa `round(...,2)` y en compras `numeric(18,4)`.
- **Impacto:** riesgo de descuadres de centavos en pagos mixtos/parciales, conversiones ida/vuelta USD↔VES y comisiones. Requiere pruebas de borde.

### M-BCV-006 (MEDIA) — Endpoint BCV público y dependencia externa
- **Estado:** OBSERVACIÓN.
- **Evidencia:** `GET /api/bcv/rates` sin auth (`1252`), hace scraping BCV y fallback DolarAPI (`1270-1351`).
- **Impacto:** disponibilidad depende de terceros; abuso externo posible; no hay firma/integridad de fuente más allá de HTTPS+CA bundle (`bcvTrustedCas`).

### M-BCV-007 (ALTA) — `/api/reports/process-transactions` no autenticado
- **Estado:** REPROBADO por inspección.
- **Evidencia:** `app.post('/api/reports/process-transactions', (req,res)=>...)` en `1533` sin `authenticateSupabaseRequest` ni inclusión en `authRequiredPrefixes`.
- **Impacto:** cualquiera puede enviar payloads y consumir CPU/memoria; no persiste en DB, pero es superficie innecesaria.

## Prueba obligatoria (diseño, NO ejecutada) — Caso Lapicero

**Objetivo:** demostrar que una venta histórica conserva tasa/moneda/equivalente original aunque cambie la tasa posterior.

### Preparación (entorno aislado)
1. Crear organización/sucursal/usuario cajero de prueba.
2. Crear producto “Lapicero prueba BCV” con `price_usd=10.00`, stock suficiente.
3. Asegurar tabla `exchange_rates` limpia para la prueba.
4. Registrar tasa miércoles (manual o fixture controlado): USD/VES = 9.26, `valueDate`/`observed_at` del miércoles.
5. Confirmar que la tasa efectiva usada por backend es 9.26 (consultar `/api/bcv/rates` o historial y sesión de servidor).

### Ejecución miércoles
6. Emitir venta POS por 1 unidad (10 USD), pago contado en USD o Bs según caso de prueba.
7. Capturar respuesta API de `/api/sales` y registro guardado.

### Cambio de tasa sábado
8. Registrar tasa sábado = 10.00 Bs/USD (manual). Reiniciar proceso si aplica para simular serverless.
9. Consultar la venta original por API/DB.

### Aserciones mínimas
- `sales.total_usd` = 10.00.
- `sales.exchange_rate` = 9.26 (o la tasa certificada/aceptada al momento; debe quedar registrada).
- `sales.total_ves` = 92.60.
- `sale_items.total_usd/total_ves` coherentes con 10.00/92.60.
- `payments.exchange_rate` (si aplica) corresponde a la tasa de la operación, no a 10.00.
- `/api/sales/report` y detalle de venta muestran la venta histórica con 9.26/92.60.
- Ningún UPDATE posterior a `exchange_rates` modifica la fila de venta.

### Riesgo actual a validar
- Debido a M-BCV-002 (memoria) y M-BCV-001 (aceptación de tasa cliente ±20%), la prueba debe validar también qué tasa toma el servidor cuando el cliente envía/no envía `exchange_rate` y después de reinicio.

## Cobertura de casos solicitados (inspección)
- Pagos parciales/mixtos: existen campos `amount_usd/amount_ves/exchange_rate` en pagos (`8914-8929`, `9043-9081`), pero falta prueba de consistencia exacta. **NO VERIFICADO funcionalmente**.
- Conversiones entre monedas: presentes en transferencias bancarias y anticipos (`calculateTransactionVES`, RPCs). **OBSERVACIÓN**.
- Redondeos: mezcla de roundMoney/roundRate/JS float. **RIESGO**.
- Devoluciones/anulaciones/notas crédito/débito: hay tipos de documento/estado en código (`doc_type`, `status`, recibos), pero no se vio flujo transaccional completo de reversión financiera/inventario en esta inspección. **NO VERIFICADO / posible faltante**.
- Reportes históricos: ventas usan campos guardados; dashboard/resúmenes usan tasa activa en algunos cálculos. **PARCIAL**.
- Tasas ausentes/duplicadas/fines de semana/feriados/error BCV: hay manejo parcial (`RateUnavailableError`, fallback DolarAPI, cache última tasa, valor futuro por fecha/hora). Feriados BCV no se modelan explícitamente; depende de fecha publicada/valor recibido. **PARCIAL**.
