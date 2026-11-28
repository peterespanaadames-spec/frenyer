-- ============================================================================
-- 0039_products_brand_featured.sql
-- Agrega marca/fabricante y destacado a los productos para la tienda pública.
-- Cambio aditivo e idempotente: no modifica columnas existentes ni datos.
-- ============================================================================

alter table public.products
    add column if not exists brand text;

alter table public.products
    add column if not exists is_featured boolean not null default false;

comment on column public.products.brand is
    'Marca o fabricante del producto. Se usa como filtro en la tienda pública.';

comment on column public.products.is_featured is
    'Marca el producto como destacado para mostrarlo con insignia en la tienda pública.';

create index if not exists idx_products_org_featured
    on public.products (organization_id, is_featured)
    where is_featured;
