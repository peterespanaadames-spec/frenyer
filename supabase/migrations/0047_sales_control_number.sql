-- ============================================================================
-- 0047_sales_control_number.sql
-- NÚMERO DE CONTROL DE LAS FACTURAS.
--
-- QUÉ HACE
--   Añade public.sales.control_number con el formato fiscal "00-0000000"
--   (2 dígitos de serie + 7 dígitos correlativos), independiente del número
--   de factura (doc_number). El servidor lo asigna al emitir cada factura.
--
--   Ejemplo: 00-0000001, 00-0000002, ...
--
-- Aditiva e idempotente: las ventas históricas quedan en NULL y conservan su
-- número de documento original (no se renumeran).
-- ============================================================================

alter table public.sales
    add column if not exists control_number text;

-- Un número de control no puede repetirse dentro de la misma organización.
create unique index if not exists sales_org_control_number_uidx
    on public.sales (organization_id, control_number)
    where control_number is not null;

create index if not exists sales_control_number_idx
    on public.sales (organization_id, control_number);

comment on column public.sales.control_number is
    'Número de control fiscal de la factura con formato 00-0000000. Asignado por el servidor al emitir.';
