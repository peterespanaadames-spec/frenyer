-- ============================================================================
-- 0053_offline_sync_preparation.sql
-- Prepara las tablas de catálogo para la sincronización offline con Dexie.
--
-- Contexto:
--   La app usa IndexedDB (Dexie) como base local y sincroniza a través del
--   backend (/api/*), nunca directo desde el navegador. Para hacer un pull
--   incremental por organización se necesitan updated_at y deleted_at en las
--   tablas de catálogo iniciales, además de triggers que mantengan updated_at
--   con la hora del servidor e índices por organización.
--
-- Seguridad:
--   Esta migración NO abre permisos para anon ni authenticated. El backend
--   sigue usando service_role con su propia validación de sesión y tenant.
--   No modifica políticas RLS existentes.
--
-- ES IDEMPOTENTE: se puede ejecutar varias veces sin errores.
-- ============================================================================

create or replace function public.frenyer_touch_updated_at()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

do $$
declare
  table_name text;
  target_tables text[] := array[
    'products',
    'customers',
    'suppliers',
    'bank_accounts',
    'payment_methods',
    'branches'
  ];
begin
  foreach table_name in array target_tables loop
    if to_regclass(format('public.%I', table_name)) is null then
      continue;
    end if;

    execute format(
      'alter table public.%I add column if not exists updated_at timestamptz',
      table_name
    );
    execute format(
      'alter table public.%I add column if not exists deleted_at timestamptz',
      table_name
    );

    -- Rellena filas antiguas antes de exigir NOT NULL.
    execute format(
      'update public.%I set updated_at = coalesce(updated_at, created_at, now()) where updated_at is null',
      table_name
    );
    execute format(
      'alter table public.%I alter column updated_at set default now()',
      table_name
    );
    execute format(
      'alter table public.%I alter column updated_at set not null',
      table_name
    );

    execute format(
      'drop trigger if exists trg_%s_touch_updated_at on public.%I',
      table_name,
      table_name
    );
    execute format(
      'create trigger trg_%s_touch_updated_at before update on public.%I for each row execute function public.frenyer_touch_updated_at()',
      table_name,
      table_name
    );

    -- Cursor de pull incremental por inquilino con desempate estable por id.
    execute format(
      'create index if not exists idx_%s_org_updated_at on public.%I (organization_id, updated_at, id)',
      table_name,
      table_name
    );
    execute format(
      'create index if not exists idx_%s_org_deleted_at on public.%I (organization_id, deleted_at)',
      table_name,
      table_name
    );
  end loop;
end
$$;

comment on function public.frenyer_touch_updated_at() is
  'Actualiza updated_at con la hora del servidor antes de cada UPDATE; usado por la sincronización offline.';

-- ============================================================================
-- Registro idempotente de operaciones push.
--
-- Cada evento aplicado guarda su clave de idempotencia por organización. Si el
-- dispositivo reintenta el mismo evento tras una caída de red, el backend
-- devuelve el resultado almacenado sin volver a escribir la fila.
-- Solo service_role tiene acceso: no hay políticas RLS para anon/authenticated.
-- ============================================================================
create table if not exists public.sync_push_receipts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  idempotency_key text not null,
  operation_id text,
  table_name text not null,
  record_id uuid not null,
  result jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint sync_push_receipts_org_key_unique unique (organization_id, idempotency_key)
);

create index if not exists idx_sync_push_receipts_org_created
  on public.sync_push_receipts (organization_id, created_at);

alter table public.sync_push_receipts enable row level security;
revoke all on table public.sync_push_receipts from anon, authenticated;

comment on table public.sync_push_receipts is
  'Recibos idempotentes de /api/sync/push; acceso exclusivo del backend con service_role.';
