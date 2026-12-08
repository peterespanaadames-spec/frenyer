-- ============================================================================
-- 0044_expense_categories_type.sql
-- CLASIFICACIÓN DE LAS CATEGORÍAS DE GASTO (fijo / variable).
--
-- QUÉ HACE
--   Añade la columna `type` a public.expense_categories para que cada rubro
--   sepa si pertenece a los gastos fijos o a los variables. El formulario de
--   gastos solo muestra los rubros del tipo seleccionado.
--
-- VALORES
--   'FIJO'     gastos recurrentes: alquiler, nómina base, servicios básicos,
--              seguros, patente y permisos.
--   'VARIABLE' gastos puntuales: comisiones, fletes, reparaciones, consumibles
--              y combustibles.
--
-- Aditiva e idempotente: no borra ni renombra categorías existentes. Las que
-- ya existen quedan como 'FIJO' salvo los nombres variables conocidos.
-- ============================================================================

alter table public.expense_categories
    add column if not exists type text;

update public.expense_categories
   set type = 'FIJO'
 where type is null;

-- Los rubros variables conocidos se reclasifican antes de hacer la columna obligatoria.
update public.expense_categories
   set type = 'VARIABLE'
 where lower(trim(name)) in (
    'comisiones por venta',
    'fletes / envíos',
    'mantenimiento o reparaciones puntuales',
    'consumibles no ligados a receta',
    'combustibles'
 );

alter table public.expense_categories
    alter column type set default 'FIJO';

alter table public.expense_categories
    alter column type set not null;

do $$
begin
    if not exists (
        select 1
        from pg_constraint
        where conname = 'expense_categories_type_chk'
          and conrelid = 'public.expense_categories'::regclass
    ) then
        alter table public.expense_categories
            add constraint expense_categories_type_chk
            check (type in ('FIJO', 'VARIABLE'));
    end if;
end;
$$;

comment on column public.expense_categories.type is
    'Clasificación contable del rubro: FIJO (recurrente) o VARIABLE (puntual).';
