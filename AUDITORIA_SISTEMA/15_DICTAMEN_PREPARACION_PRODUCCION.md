# 15 - Dictamen preliminar de preparación para producción

## Dictamen
**NO APROBADO para producción multiusuario** (Etapa 1, inspección estática).

## Justificación
1. **Integridad financiera no garantizada bajo concurrencia:** la venta POS y varios flujos bancarios/pagos tienen lógica multi-paso no atómica con fallback manual. Riesgo de sobreventa, saldos descuadrados y registros parciales.
2. **Seguridad dependiente de filtros manuales:** el backend opera con service role y RLS cerrado sin políticas; un error de filtro puede romper aislamiento multi-tenant.
3. **Control de acceso inconsistente:** hay endpoints sensibles con protección desigual o exposición innecesaria (debug/migration SQL/reports process-transactions/RBAC usuarios).
4. **Trazabilidad monetaria incompleta en puntos clave:** la regla de tasa está parcialmente protegida, pero depende de memoria de proceso y acepta desviación del cliente dentro del 20%; la prueba obligatoria Lapicero no fue ejecutada.
5. **Base de datos con deriva histórica:** migraciones con políticas permisivas históricas, colisiones de numeración y migración huérfana; estado real de BD viva no verificado.

## Condiciones mínimas para reconsiderar
- Corregir P0: atomicidad de ventas, movimientos bancarios y pagos; aislamiento tenant verificado; RBAC corregido.
- Ejecutar Etapa 2 completa en sandbox con evidencia.
- Verificar BD viva: RLS/grants/constraints/índices/duplicados.
- Aprobar prueba Lapicero y reconciliaciones (saldo banco, CxC, CxP, inventario).
- Ejecutar auditoría post-corrección (Etapa 4).

## Qué sí se observa positivo
- Existe intención clara de multi-tenant y RBAC en backend.
- Hay RPCs transaccionales para bancos, compras, CxP y anticipos (buen patrón a extender).
- Ventas recalculan totales en servidor y usan tasa resuelta por servidor en varios casos.
- Se implementó cadena de integridad/hash para ventas y número de control (0042/0047).
- RLS fue cerrado por migración 0032 (modelo defense-in-depth parcial, aunque depende del backend).

## Estado final de etapa 1
Inspección completada sin modificaciones. Pendiente autorización expresa para Etapa 2 (pruebas controladas en entorno aislado).