# 22 - Propuesta SQL: venta atómica (NO aplicada)

**Estado:** propuesta documental. No se creó migración en `supabase/migrations/` ni se ejecutó en BD.

## Objetivo
Reemplazar el flujo no atómico de `POST /api/sales` por una transacción SQL única.

## Diseño propuesto (RPC `create_sale_atomic`)

Entradas (JSON/params):
- organización, usuario, sucursal, cliente, doc_type/doc_number, payment_type, tasa/id de tasa, totales calculados por servidor, notas.
- items: product_id/sku, quantity, quantity_base, unit_price_usd, totals.
- payments: method, amount_usd/ves, rate, bank_account_id, reference.
- idempotency_key (UUID generado por cliente/servidor).

Pasos dentro de una sola transacción:
1. `SET LOCAL` search_path seguro.
2. Validar organización/permiso (`is_org_writer`).
3. Bloquear idempotency key/documento (`INSERT ... ON CONFLICT DO NOTHING` en tabla `sale_idempotency` o UNIQUE `(organization_id, doc_type, doc_number)`).
4. Bloquear productos (`SELECT ... FOR UPDATE`) y validar stock (`stock_base`/`stock`).
5. Calcular y validar totales en SQL (o recibirlos pero revalidarlos).
6. Insertar `sales` (con control_number/hash_seq/previous_hash/integrity_hash).
7. Insertar `sale_items`.
8. Insertar `payments`.
9. Descontar stock y actualizar `stock_base/stock`.
10. Insertar `inventory_movements`.
11. Si crédito: insertar `accounts_receivable` y `receivable_payments` iniciales; actualizar estado.
12. Si pagos a banco: registrar movimientos bancarios en la misma transacción.
13. Retornar sale + warnings estructurados.

## Reglas mínimas
- UNIQUE `(organization_id, doc_type, doc_number)`.
- UNIQUE `(organization_id, control_number)` ya propuesto por 0047.
- UNIQUE idempotency key.
- `FOR UPDATE` en productos y saldo de cuenta bancaria cuando aplique.
- No usar fallback manual en Node.

## Cambio de backend requerido
- `api/server.ts:/api/sales` debe validar payload, resolver tasa y llamar RPC.
- En caso de conflicto de idempotencia, devolver venta existente (200/409 según contrato).
- Eliminar descuento de stock post-insert en Node.

## Pruebas de aceptación (sandbox)
- P0-1 Lapicero.
- P0-2 dos ventas concurrentes última unidad.
- P0-3 fallo inducido en pago/CxC => rollback total.
- Reintento mismo doc_number/idempotency => no duplica.