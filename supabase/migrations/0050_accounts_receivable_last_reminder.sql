-- 0050_accounts_receivable_last_reminder.sql
-- Fecha y hora del último recordatorio de pago enviado por WhatsApp a la cuenta.
-- Aditiva e idempotente; el frontend y el endpoint toleran que aún no exista.

alter table public.accounts_receivable
  add column if not exists ultimo_recordatorio_at timestamptz;

comment on column public.accounts_receivable.ultimo_recordatorio_at is
  'Fecha y hora del último recordatorio de pago enviado por WhatsApp al cliente.';
