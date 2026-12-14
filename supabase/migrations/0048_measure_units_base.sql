-- ==============================================================================
-- 0048_measure_units_base.sql
-- Unidades fraccionadas por peso (kg/g) y volumen (L/ml).
-- ==============================================================================
-- Objetivo:
--   Guardar el stock y las cantidades vendidas en la unidad mínima entera:
--   gramos (PESO), mililitros (VOLUMEN), milímetros (LONGITUD) o unidades
--   (UNIDAD) en columnas BIGINT,
--   manteniendo el precio base por unidad mayor (1 kg, 1 L o 1 unidad).
--
-- Diseño compatible:
--   La migración es ADITIVA. No elimina ni renombra columnas. Los triggers
--   mantienen sincronizadas las columnas numéricas históricas (stock, quantity,
--   previous_stock, new_stock) para que reportes, compras, tienda, cotizaciones
--   y las pantallas actuales sigan funcionando sin cambios.
--
-- Estado: PENDIENTE DE APLICAR. Ejecutar en el proyecto de Supabase cuando el
-- equipo lo autorice. Es idempotente: puede correrse dos veces sin duplicar.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Productos: tipo de medida y stock en unidad mínima
-- ------------------------------------------------------------------------------
alter table public.products
  add column if not exists measure_type text not null default 'UNIDAD',
  add column if not exists base_per_unit integer not null default 1,
  add column if not exists stock_base bigint not null default 0,
  add column if not exists min_stock_base bigint not null default 0;

alter table public.products drop constraint if exists products_measure_type_check;
alter table public.products
  add constraint products_measure_type_check
  check (measure_type in ('UNIDAD', 'PESO', 'VOLUMEN', 'LONGITUD'));

comment on column public.products.measure_type is
  'Tipo de medida: UNIDAD (unidades), PESO (kg/g), VOLUMEN (L/ml) o LONGITUD (m/mm).';
comment on column public.products.base_per_unit is
  'Unidades mínimas por unidad mayor: 1000 para PESO (g/kg), VOLUMEN (ml/L) y LONGITUD (mm/m), 1 para UNIDAD.';
comment on column public.products.stock_base is
  'Stock en unidad mínima entera: gramos, mililitros o unidades.';
comment on column public.products.min_stock_base is
  'Stock mínimo de alerta en unidad mínima entera.';

-- ------------------------------------------------------------------------------
-- 2. Detalle de venta y kárdex: cantidad en unidad mínima
-- ------------------------------------------------------------------------------
alter table public.sale_items
  add column if not exists quantity_base bigint;

alter table public.inventory_movements
  add column if not exists quantity_base bigint,
  add column if not exists previous_stock_base bigint,
  add column if not exists new_stock_base bigint;

comment on column public.sale_items.quantity_base is
  'Cantidad vendida en unidad mínima entera (g, ml o unidades).';
comment on column public.inventory_movements.quantity_base is
  'Movimiento en unidad mínima entera; positivo entra, negativo sale.';
comment on column public.inventory_movements.previous_stock_base is
  'Existencia previa en unidad mínima entera.';
comment on column public.inventory_movements.new_stock_base is
  'Existencia resultante en unidad mínima entera.';

-- ------------------------------------------------------------------------------
-- 3. Relleno de datos existentes
-- ------------------------------------------------------------------------------
-- Tipo de medida según la unidad que ya usa el catálogo.
update public.products
set measure_type = case
  when lower(trim(coalesce(unit, ''))) in
    ('kg', 'kilo', 'kilos', 'kilogramo', 'kilogramos', 'g', 'gr', 'gramo', 'gramos')
    then 'PESO'
  when lower(trim(coalesce(unit, ''))) in
    ('l', 'lt', 'litro', 'litros', 'ml', 'mililitro', 'mililitros')
    then 'VOLUMEN'
  when lower(trim(coalesce(unit, ''))) in
    ('m', 'mt', 'mts', 'metro', 'metros')
    then 'LONGITUD'
  else 'UNIDAD'
end
where measure_type = 'UNIDAD';

update public.products
set base_per_unit = case when measure_type in ('PESO', 'VOLUMEN', 'LONGITUD') then 1000 else 1 end;

-- Stock existente: el numérico está en unidad mayor (kg/L/unidad).
update public.products
set stock_base = round(stock * base_per_unit)::bigint
where stock_base = 0 and stock <> 0;

update public.products
set min_stock_base = round(min_stock * base_per_unit)::bigint
where min_stock_base = 0 and min_stock <> 0;

-- Cantidades históricas vendidas, tomando el tipo del producto por SKU.
-- Nota: la tabla destino de un UPDATE no puede citarse en el ON del FROM;
-- por eso el tipo se resuelve en una subconsulta correlacionada.
update public.sale_items si
set quantity_base = round(
  si.quantity * greatest(
    coalesce((
      select p.base_per_unit
      from public.sales s
      join public.products p
        on p.sku = si.sku
       and p.organization_id = s.organization_id
      where s.id = si.sale_id
      limit 1
    ), 1),
    1
  )
)::bigint
where si.quantity_base is null;

update public.sale_items
set quantity_base = round(quantity)::bigint
where quantity_base is null;

-- Movimientos históricos de inventario.
update public.inventory_movements im
set quantity_base = round(im.quantity * greatest(p.base_per_unit, 1))::bigint,
    previous_stock_base = round(coalesce(im.previous_stock, 0) * greatest(p.base_per_unit, 1))::bigint,
    new_stock_base = round(coalesce(im.new_stock, 0) * greatest(p.base_per_unit, 1))::bigint
from public.products p
where p.sku = im.sku
  and p.organization_id = im.organization_id
  and im.quantity_base is null;

update public.inventory_movements
set quantity_base = round(quantity)::bigint
where quantity_base is null;

update public.inventory_movements
set previous_stock_base = round(coalesce(previous_stock, 0))::bigint
where previous_stock_base is null;

update public.inventory_movements
set new_stock_base = round(coalesce(new_stock, 0))::bigint
where new_stock_base is null;

-- ------------------------------------------------------------------------------
-- 4. Sincronía entre la unidad mínima (BIGINT) y las columnas numéricas
-- ------------------------------------------------------------------------------
-- Regla:
--   - Si cambia stock_base, se recalcula stock (unidad mayor, 4 decimales).
--   - Si cambia stock (código histórico), se recalcula stock_base.
--   - En un INSERT se respeta el valor que venga informado.
create or replace function public.sync_product_stock_base()
returns trigger
language plpgsql
as $$
begin
  if new.base_per_unit is null or new.base_per_unit <= 0 then
    new.base_per_unit := case
      when new.measure_type in ('PESO', 'VOLUMEN', 'LONGITUD') then 1000
      else 1
    end;
  end if;

  if tg_op = 'INSERT' then
    if coalesce(new.stock_base, 0) = 0 and coalesce(new.stock, 0) <> 0 then
      new.stock_base := round(new.stock * new.base_per_unit)::bigint;
    else
      new.stock := round((coalesce(new.stock_base, 0)::numeric / new.base_per_unit), 4);
    end if;

    if coalesce(new.min_stock_base, 0) = 0 and coalesce(new.min_stock, 0) <> 0 then
      new.min_stock_base := round(new.min_stock * new.base_per_unit)::bigint;
    end if;

    return new;
  end if;

  if new.stock_base is distinct from old.stock_base then
    new.stock := round((new.stock_base::numeric / new.base_per_unit), 4);
  elsif new.stock is distinct from old.stock then
    new.stock_base := round(new.stock * new.base_per_unit)::bigint;
  end if;

  if new.min_stock_base is distinct from old.min_stock_base then
    new.min_stock := round((new.min_stock_base::numeric / new.base_per_unit), 4);
  elsif new.min_stock is distinct from old.min_stock then
    new.min_stock_base := round(new.min_stock * new.base_per_unit)::bigint;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_sync_product_stock_base on public.products;
create trigger trg_sync_product_stock_base
before insert or update on public.products
for each row execute function public.sync_product_stock_base();

-- ------------------------------------------------------------------------------
-- 5. Índices de consulta
-- ------------------------------------------------------------------------------
create index if not exists idx_products_measure_type on public.products(measure_type);
create index if not exists idx_sale_items_quantity_base on public.sale_items(quantity_base);
