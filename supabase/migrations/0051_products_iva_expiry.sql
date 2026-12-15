-- 0051_products_iva_expiry.sql
-- Esquema de IVA y fecha de vencimiento opcional por producto.
-- Aditiva e idempotente; los endpoints de productos descartan estas columnas
-- si la migración aún no está aplicada.

alter table public.products
  add column if not exists iva_percent numeric(5,2),
  add column if not exists expiry_date date;

comment on column public.products.iva_percent is
  'Porcentaje de IVA del producto (0, 8 o 16). Nulo si no se definió.';

comment on column public.products.expiry_date is
  'Fecha de vencimiento opcional del producto.';
