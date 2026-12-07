-- 0041_sales_discount_surcharge.sql
-- Registra en la facturación el porcentaje de descuento aplicado y los cargos
-- adicionales (motivo + monto), de modo que queden auditables en cada venta.
-- Aditiva e idempotente: no altera datos existentes (default 0 / NULL).

alter table public.sales
    add column if not exists discount_percent numeric(6, 3) not null default 0;

alter table public.sales
    add column if not exists surcharge_usd numeric(18, 4) not null default 0;

alter table public.sales
    add column if not exists surcharge_reason text;

comment on column public.sales.discount_percent is 'Porcentaje de descuento aplicado sobre el subtotal (0-100).';
comment on column public.sales.surcharge_usd is 'Monto total de cargos adicionales aplicados a la venta, en USD.';
comment on column public.sales.surcharge_reason is 'Motivo o descripción del cargo adicional aplicado a la venta.';
