-- ==============================================================================
-- 0049_measure_type_from_unit.sql
-- Deduce el tipo de medida desde la unidad del producto.
-- ==============================================================================
-- Requiere que la migración 0048_measure_units_base.sql esté aplicada.
--
-- Motivo:
--   La 0048 rellenó el tipo de los productos existentes, pero el trigger de
--   sincronía no lo deduce al insertar o editar. Un producto nuevo con unidad
--   «Kilogramo» quedaba como UNIDAD con base_per_unit = 1, por lo que 1 kg se
--   guardaba como 1 g. Esta migración corrige el trigger y los datos afectados.
--
-- Regla:
--   - Unidad de peso (kg, g, kilo, gramo...)  -> measure_type = PESO, base 1000.
--   - Unidad de volumen (L, ml, litro...)     -> measure_type = VOLUMEN, base 1000.
--   - Unidad de longitud (m, mt, metro...)    -> measure_type = LONGITUD, base 1000.
--   - Otra unidad -> se respeta el measure_type informado (o UNIDAD por defecto).
--   - Si el tipo o la base cambian en una edición, stock_base se recalcula desde
--     el stock visible (unidad mayor) para no arrastrar valores de otra escala.
--
-- Estado: PENDIENTE DE APLICAR. Idempotente.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Utilidad: tipo de medida según el texto libre de la unidad
-- ------------------------------------------------------------------------------
create or replace function public.measure_type_from_unit(p_unit text)
returns text
language sql
immutable
as $$
  select case
    when translate(lower(btrim(coalesce(p_unit, ''))), 'áéíóúü', 'aeiouu') in
      ('kg', 'kilo', 'kilos', 'kilogramo', 'kilogramos', 'g', 'gr', 'gramo', 'gramos')
      then 'PESO'
    when translate(lower(btrim(coalesce(p_unit, ''))), 'áéíóúü', 'aeiouu') in
      ('l', 'lt', 'litro', 'litros', 'ml', 'mililitro', 'mililitros')
      then 'VOLUMEN'
    when translate(lower(btrim(coalesce(p_unit, ''))), 'áéíóúü', 'aeiouu') in
      ('m', 'mt', 'mts', 'metro', 'metros')
      then 'LONGITUD'
    else 'UNIDAD'
  end;
$$;

comment on function public.measure_type_from_unit(text) is
  'Devuelve PESO, VOLUMEN, LONGITUD o UNIDAD a partir de la unidad de venta del producto.';

-- ------------------------------------------------------------------------------
-- 2. Trigger de sincronía con deducción de tipo
-- ------------------------------------------------------------------------------
create or replace function public.sync_product_stock_base()
returns trigger
language plpgsql
as $$
declare
  inferred text;
begin
  inferred := public.measure_type_from_unit(new.unit);

  if tg_op = 'INSERT' then
    if inferred <> 'UNIDAD' then
      new.measure_type := inferred;
    elsif new.measure_type is null or new.measure_type not in ('UNIDAD', 'PESO', 'VOLUMEN', 'LONGITUD') then
      new.measure_type := 'UNIDAD';
    end if;

    new.base_per_unit := case
      when new.measure_type in ('PESO', 'VOLUMEN', 'LONGITUD') then 1000
      else 1
    end;

    if coalesce(new.stock_base, 0) = 0 and coalesce(new.stock, 0) <> 0 then
      new.stock_base := round(new.stock * new.base_per_unit)::bigint;
      new.stock := round(new.stock_base::numeric / new.base_per_unit, 4);
    else
      new.stock := round(coalesce(new.stock_base, 0)::numeric / new.base_per_unit, 4);
    end if;

    if coalesce(new.min_stock_base, 0) = 0 and coalesce(new.min_stock, 0) <> 0 then
      new.min_stock_base := round(new.min_stock * new.base_per_unit)::bigint;
      new.min_stock := round(new.min_stock_base::numeric / new.base_per_unit, 4);
    else
      new.min_stock := round(coalesce(new.min_stock_base, 0)::numeric / new.base_per_unit, 4);
    end if;

    return new;
  end if;

  -- UPDATE: si la unidad pasa a peso/volumen, manda la unidad.
  if inferred <> 'UNIDAD' then
    new.measure_type := inferred;
  elsif public.measure_type_from_unit(old.unit) <> 'UNIDAD'
        and new.measure_type is not distinct from old.measure_type then
    -- La unidad dejó de ser fraccionada y el tipo no se cambió a mano.
    new.measure_type := 'UNIDAD';
  end if;

  if new.measure_type is null or new.measure_type not in ('UNIDAD', 'PESO', 'VOLUMEN', 'LONGITUD') then
    new.measure_type := 'UNIDAD';
  end if;

  new.base_per_unit := case
    when new.measure_type in ('PESO', 'VOLUMEN', 'LONGITUD') then 1000
    else 1
  end;

  -- Cambió la escala (tipo o base): se reexpresa el stock desde la unidad mayor.
  if new.measure_type is distinct from old.measure_type
     or new.base_per_unit is distinct from old.base_per_unit then
    new.stock_base := round(coalesce(new.stock, 0) * new.base_per_unit)::bigint;
    new.min_stock_base := round(coalesce(new.min_stock, 0) * new.base_per_unit)::bigint;
    return new;
  end if;

  if new.stock_base is distinct from old.stock_base then
    new.stock := round(new.stock_base::numeric / new.base_per_unit, 4);
  elsif new.stock is distinct from old.stock then
    new.stock_base := round(new.stock * new.base_per_unit)::bigint;
  end if;

  if new.min_stock_base is distinct from old.min_stock_base then
    new.min_stock := round(new.min_stock_base::numeric / new.base_per_unit, 4);
  elsif new.min_stock is distinct from old.min_stock then
    new.min_stock_base := round(new.min_stock * new.base_per_unit)::bigint;
  end if;

  return new;
end;
$$;

-- ------------------------------------------------------------------------------
-- 3. Corrección de productos creados después de la 0048
-- ------------------------------------------------------------------------------
-- El trigger recalcula stock_base al cambiar el tipo.
update public.products
set measure_type = public.measure_type_from_unit(unit)
where public.measure_type_from_unit(unit) <> 'UNIDAD'
  and measure_type is distinct from public.measure_type_from_unit(unit);

update public.products
set base_per_unit = case when measure_type in ('PESO', 'VOLUMEN', 'LONGITUD') then 1000 else 1 end
where base_per_unit is distinct from case
  when measure_type in ('PESO', 'VOLUMEN', 'LONGITUD') then 1000
  else 1
end;

-- ------------------------------------------------------------------------------
-- 4. Verificación rápida (informativa; no modifica datos)
-- ------------------------------------------------------------------------------
-- Ejecutar aparte si se quiere comprobar:
--   select sku, unit, measure_type, base_per_unit, stock, stock_base
--   from public.products
--   where public.measure_type_from_unit(unit) <> 'UNIDAD'
--   order by created_at desc
--   limit 20;
do $$
begin
  if exists (
    select 1
    from public.products
    where public.measure_type_from_unit(unit) <> 'UNIDAD'
      and (
        measure_type <> public.measure_type_from_unit(unit)
        or base_per_unit <> 1000
        or abs(coalesce(stock_base, 0) - round(coalesce(stock, 0) * base_per_unit)) > 1
      )
  ) then
    raise notice 'Quedan productos fraccionados con tipo o stock_base por revisar.';
  else
    raise notice 'Productos fraccionados coherentes: tipo, base y stock_base alineados.';
  end if;
end;
$$;
