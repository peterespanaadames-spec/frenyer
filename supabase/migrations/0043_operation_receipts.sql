-- ============================================================================
-- 0043_operation_receipts.sql
-- COMPROBANTES DE OPERACIÓN (cuentas por cobrar, cuentas por pagar y anticipos).
--
-- QUÉ CREA
--   public.operation_receipts -> comprobante digital e imprimible de una
--   operación ya registrada. Numeración propia por organización de 8 dígitos
--   (00000001) y snapshot JSON de la operación para reimprimir sin cambios
--   aunque el saldo del documento cambie después.
--
-- TIPOS
--   COBRO_CXC           abono o cobro de una cuenta por cobrar
--   PAGO_CXP            abono o pago de una cuenta por pagar
--   ANTICIPO_CLIENTE    anticipo recibido del cliente
--   APLICACION_ANTICIPO anticipo aplicado a una cuenta por cobrar
--   DEVOLUCION_ANTICIPO devolución de saldo a favor del cliente
--   ANULACION_ANTICIPO  anulación de un anticipo sin uso
--
-- SEGURIDAD
--   RLS habilitada sin políticas (mismo criterio que 0032/0033). Solo el
--   backend con service_role emite y consulta los comprobantes; el inquilino
--   lo valida siempre el servidor antes de escribir o leer.
--
-- Aditiva e idempotente: no toca datos históricos ni renumera documentos.
-- ============================================================================

create table if not exists public.operation_receipts (
    id                    uuid primary key default gen_random_uuid(),
    organization_id       uuid not null references public.organizations(id) on delete cascade,
    receipt_seq           bigint not null,
    receipt_number        text not null,
    receipt_type          text not null,
    source_table          text,
    operation_id          uuid,
    party_type            text,
    party_id              uuid,
    party_name            text,
    party_doc             text,
    doc_number            text,
    concept               text,
    amount_usd            numeric(18, 4) not null default 0,
    amount_ves            numeric(18, 4) not null default 0,
    exchange_rate         numeric(18, 4) not null default 1,
    currency              text not null default 'USD',
    payment_method        text,
    reference             text,
    balance_before_usd    numeric(18, 4),
    balance_after_usd     numeric(18, 4),
    status                text not null default 'EMITIDO',
    issued_at             timestamptz not null default now(),
    issued_by             text,
    notes                 text,
    snapshot              jsonb not null default '{}'::jsonb,
    created_at            timestamptz not null default now()
);

-- El número visible del comprobante es siempre de 8 dígitos.
do $$
begin
    if not exists (
        select 1
        from pg_constraint
        where conname = 'operation_receipts_number_format_chk'
          and conrelid = 'public.operation_receipts'::regclass
    ) then
        alter table public.operation_receipts
            add constraint operation_receipts_number_format_chk
            check (receipt_number ~ '^[0-9]{8}$');
    end if;
end;
$$;

do $$
begin
    if not exists (
        select 1
        from pg_constraint
        where conname = 'operation_receipts_type_chk'
          and conrelid = 'public.operation_receipts'::regclass
    ) then
        alter table public.operation_receipts
            add constraint operation_receipts_type_chk
            check (receipt_type in (
                'COBRO_CXC',
                'PAGO_CXP',
                'ANTICIPO_CLIENTE',
                'APLICACION_ANTICIPO',
                'DEVOLUCION_ANTICIPO',
                'ANULACION_ANTICIPO'
            ));
    end if;
end;
$$;

create unique index if not exists operation_receipts_org_seq_uidx
    on public.operation_receipts (organization_id, receipt_seq);

create unique index if not exists operation_receipts_org_number_uidx
    on public.operation_receipts (organization_id, receipt_number);

create index if not exists operation_receipts_org_type_date_idx
    on public.operation_receipts (organization_id, receipt_type, issued_at desc);

create index if not exists operation_receipts_operation_idx
    on public.operation_receipts (organization_id, operation_id);

alter table public.operation_receipts enable row level security;

-- Sin políticas: anon/authenticated no leen ni escriben directamente.
revoke all privileges on table public.operation_receipts from anon, authenticated;
grant all privileges on table public.operation_receipts to service_role;

comment on table public.operation_receipts is
    'Comprobantes digitales e imprimibles de operaciones de CxC, CxP y anticipos. Numeración de 8 dígitos por organización.';
comment on column public.operation_receipts.snapshot is
    'Copia JSON de la operación al momento de emitir: permite reimprimir el comprobante aunque el saldo cambie después.';
comment on column public.operation_receipts.receipt_number is
    'Número visible de 8 dígitos (00000001). Único por organización.';
