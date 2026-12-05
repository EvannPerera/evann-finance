-- Évann Finance v1.0.2 — Non-destructive migration for CODM account reselling
-- Preserves all existing records, defaults them to 'purchased', and guards against
-- older clients converting reselling records into purchased/unsold inventory.

alter table public.codm_accounts
  add column if not exists trade_type text not null default 'purchased';

update public.codm_accounts
  set trade_type = 'purchased'
  where trade_type is null;

alter table public.codm_accounts
  drop constraint if exists codm_accounts_trade_type_check;

alter table public.codm_accounts
  add constraint codm_accounts_trade_type_check
  check (trade_type in ('purchased', 'resold'));

alter table public.codm_accounts
  drop constraint if exists codm_accounts_sold_fields_valid;

alter table public.codm_accounts
  add constraint codm_accounts_sold_fields_valid check (
    (
      trade_type = 'purchased' and (
        (status = 'unsold' and selling_amount_minor is null and sold_at is null)
        or
        (status = 'sold' and selling_amount_minor is not null and sold_at is not null)
      )
    )
    or
    (
      trade_type = 'resold'
      and status = 'sold'
      and selling_amount_minor is not null
      and sold_at is not null
    )
  );

create or replace function public.guard_codm_account_trade_type()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'UPDATE' then
    if old.trade_type = 'resold' and new.trade_type <> 'resold' then
      raise exception 'Cannot downgrade a resold account record to purchased.';
    end if;
    if old.trade_type = 'resold' and new.status <> 'sold' then
      raise exception 'Resold account records cannot be reverted to unsold inventory.';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_guard_codm_account_trade_type on public.codm_accounts;
create trigger trg_guard_codm_account_trade_type
  before update on public.codm_accounts
  for each row
  execute function public.guard_codm_account_trade_type();
