-- ============================================================================
-- 0045_receipt_types_expenses.sql
-- COMPROBANTES DE GASTOS (registro y pago).
--
-- QUÉ HACE
--   Amplía la restricción de tipos de public.operation_receipts para admitir:
--     GASTO      comprobante emitido al registrar un gasto
--     PAGO_GASTO comprobante emitido al pagar un gasto
--
-- No crea tablas nuevas ni toca los comprobantes existentes. Idempotente.
-- ============================================================================

alter table public.operation_receipts
    drop constraint if exists operation_receipts_type_chk;

alter table public.operation_receipts
    add constraint operation_receipts_type_chk
    check (receipt_type in (
        'COBRO_CXC',
        'PAGO_CXP',
        'ANTICIPO_CLIENTE',
        'APLICACION_ANTICIPO',
        'DEVOLUCION_ANTICIPO',
        'ANULACION_ANTICIPO',
        'GASTO',
        'PAGO_GASTO'
    ));
