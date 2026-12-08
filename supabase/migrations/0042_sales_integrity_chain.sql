-- 0042_sales_integrity_chain.sql
-- Sello de integridad encadenado para comprobantes de venta.
-- Cada venta guarda el hash de la anterior de su organización (previous_hash)
-- y su propio hash SHA-256 (integrity_hash) sobre los datos fiscales emitidos.
-- Aditiva e idempotente: las ventas existentes quedan sin sello (NULL) y la
-- cadena arranca con la primera venta emitida después de aplicar la migración.
--
-- Inalterable: un trigger impide cambiar hash_seq, previous_hash o
-- integrity_hash una vez sellados. Los demás datos de la venta siguen su
-- curso normal (por ejemplo, cambiar el estado).

alter table public.sales
    add column if not exists hash_seq bigint;

alter table public.sales
    add column if not exists previous_hash text;

alter table public.sales
    add column if not exists integrity_hash text;

-- Evita dos ventas con el mismo número de secuencia en la misma organización
-- (protege la cadena ante emisiones simultáneas).
create unique index if not exists sales_org_hash_seq_uidx
    on public.sales (organization_id, hash_seq)
    where hash_seq is not null and integrity_hash is not null;

comment on column public.sales.hash_seq is 'Posición de la venta dentro de la cadena de integridad de su organización.';
comment on column public.sales.previous_hash is 'Hash de la venta anterior de la misma organización (NULL en la primera sellada).';
comment on column public.sales.integrity_hash is 'SHA-256 de los datos fiscales de la venta + previous_hash.';

create or replace function public.frenyer_protect_sale_integrity()
returns trigger
language plpgsql
as $$
begin
    if old.integrity_hash is not null and (
        new.integrity_hash is distinct from old.integrity_hash or
        new.previous_hash is distinct from old.previous_hash or
        new.hash_seq is distinct from old.hash_seq
    ) then
        raise exception 'El sello de integridad de la venta es inmutable';
    end if;
    return new;
end;
$$;

drop trigger if exists trg_sales_integrity_guard on public.sales;
create trigger trg_sales_integrity_guard
    before update on public.sales
    for each row
    execute function public.frenyer_protect_sale_integrity();
