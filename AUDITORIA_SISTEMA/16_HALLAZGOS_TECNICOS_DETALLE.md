# 16 - Hallazgos técnicos detallados (evidencia rápida)

## Endpoints sensibles observados

| Endpoint | Auth | Rol observado | Riesgo | Evidencia |
|---|---|---|---|---|
| `GET /api/bcv/rates` | No | Público | abuso/dep. externa | `api/server.ts:1252` |
| `POST /api/reports/process-transactions` | No | Público | superficie innecesaria | `1533` |
| `GET /api/cedula-lookup` | No | Público con rate limit | consume créditos externos | `1633` |
| `POST /api/orders` | No | Público con rate limit | spam/fraude de pedidos | `2921` |
| `GET /api/orders/track/:query` | No | Público | exposición de datos por código | `4096` |
| `GET /api/verify/sale/:id` | No | Público | exposición factura por UUID | `9170` |
| `GET /api/public/receipt/:id` | No | Público | exposición recibo por UUID | `9880` |
| `GET /api/quotes/migration-sql` | Auth staff (prefijo `/api/quotes`) | staff | fuga SQL interno | `4438` |
| `GET /api/supabase/migrations-bundle` | Auth + adminFamily | admin/gerente | fuga SQL interno | `12093` |
| `GET /api/debug/bank-movements-check` | Auth + adminFamily | admin/gerente | diagnóstico sensible | `5541` |
| `GET /api/debug/accounts-list` | Auth + adminFamily | admin/gerente | diagnóstico sensible | `5572` |
| `GET /api/backup` | Auth + adminFamily (prefijo) | admin/gerente | exfiltración PII/finanzas | `14196` |

## Hallazgo de integridad: venta
- Validación stock previa: `8642-8691`.
- Cálculo/revalidación totales servidor: `8693-8750`.
- Inserción venta: `8777-8870`.
- Inserción items: `8876-8911`.
- Inserción pagos: `8914-8929`.
- Descuento stock y kardex: `8932-9018` (PATCH + insert movement, no transacción).
- CxC crédito: `9020-9110`.

## Hallazgo de integridad: bancos
- RPC primero: `5656-5674`.
- Fallback compare-and-set saldo: `5678-5702`.
- Movimiento insertado después: `5727-5734`.
- Persistencia local siempre: `5736-5741`.

## Hallazgo de tasa
- `lastCertifiedRate` memoria: `1058`.
- `resolveTransactionRate` acepta cliente ±20%: `1102-1127`.
- `getCertifiedRate` solo memoria: `1089-1092`.
- Manual save no actualiza memoria: `1454-1528`.
- BCV endpoint público: `1252`.

## Hallazgo DB/RLS
- 0032 habilita RLS todas tablas y elimina políticas: `supabase/migrations/0032_enable_rls_security.sql`.
- Políticas permisivas históricas: `0003`, `0018`, `0019`, `0028`, `0031`.
- Deshabilitaciones RLS históricas: `0023/0024/0027`.
- Funciones SECURITY DEFINER: `0001`, `0008`, `0010`, `0011`, `0012` contiene `security invoker` en funciones principales, `0021`, `0033`, `0038`, `0042`, `0048/0049`.

## Puntos no verificados críticos
- Constraints reales en BD viva (UNIQUE doc_number/SKU/order_number).
- Triggers activos reales (incluida huérfana 0019).
- Estado de aplicación de 0032/0033/0048/0049/0051 en entorno real (usuario indicó 0048/0049/0051 aplicadas; no verificado por consulta).
- Comportamiento real de roles en endpoints.
- Consistencia de saldos bancarios vs movimientos en datos reales.