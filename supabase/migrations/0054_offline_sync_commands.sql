-- ============================================================================
-- 0054_offline_sync_commands.sql
-- Recibos idempotentes para comandos offline transaccionales (Fase 6A).
--
-- Contexto:
--   Las ventas/gastos offline no se sincronizan como CRUD de tabla. El cliente
--   encola un comando (por ejemplo sale.create) y el backend lo ejecuta con la
--   lógica canónica (tasa, stock, correlativos, tesorería, CxC). Esta tabla
--   guarda el resultado por clave de idempotencia para que un reintento no
--   duplique la operación.
--
-- Seguridad:
--   Solo service_role accede. No se otorgan permisos a anon/authenticated.
--   No modifica políticas RLS existentes.
-- ============================================================================
create table if not exists public.sync_command_receipts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  idempotency_key text not null,
  command_type text not null,
  local_reference text,
  result jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint sync_command_receipts_org_key_unique unique (organization_id, idempotency_key)
);

create index if not exists idx_sync_command_receipts_org_created
  on public.sync_command_receipts (organization_id, created_at);

alter table public.sync_command_receipts enable row level security;
revoke all on table public.sync_command_receipts from anon, authenticated;

comment on table public.sync_command_receipts is
  'Recibos idempotentes de comandos offline (/api/sync/push command); acceso exclusivo backend service_role.';