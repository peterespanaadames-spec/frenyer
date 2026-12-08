-- ============================================================================
-- 0046_products_wholesale_custom_price.sql
-- PRECIOS ADICIONALES DE LOS PRODUCTOS.
--
-- QUÉ HACE
--   Añade a public.products:
--     price_wholesale_usd -> «Precio al Mayor»
--     price_custom_usd    -> «Precio Personalizado»
--
--   El POS usa el precio de venta normal como «por menor» y permite cambiar
--   cada línea del carrito a mayor o personalizado (este último editable).
--
-- Aditiva e idempotente: no toca los precios existentes (quedan en 0).
-- ============================================================================

alter table public.products
    add column if not exists price_wholesale_usd numeric(18, 4) not null default 0;

alter table public.products
    add column if not exists price_custom_usd numeric(18, 4) not null default 0;

comment on column public.products.price_wholesale_usd is
    'Precio al mayor (USD). 0 = no configurado; el POS usa el precio de venta normal.';
comment on column public.products.price_custom_usd is
    'Precio personalizado (USD). 0 = no configurado; el POS permite editarlo en el carrito.';
