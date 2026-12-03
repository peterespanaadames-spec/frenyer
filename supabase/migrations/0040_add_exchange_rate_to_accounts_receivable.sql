-- +goose Up
-- SQL in section 'Up' uses standard SQL syntax
-- +goose StatementBegin
alter table public.accounts_receivable
    add column if not exists exchange_rate numeric(18, 4) not null default 1;
-- +goose StatementEnd

-- +goose Down
-- SQL in section 'Down' is executed when this migration is rolled back
-- +goose StatementBegin
alter table public.accounts_receivable
    drop column if exists exchange_rate;
-- +goose StatementEnd