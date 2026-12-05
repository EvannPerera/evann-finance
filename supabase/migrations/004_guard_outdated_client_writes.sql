-- Évann Finance v1.0.2 — Prevent outdated cached PWA clients from overwriting,
-- misclassifying, hard-deleting, or corrupting reselling records during synchronization.
-- Uses a per-write token (sync_write_token = 'v2:<uuid>') so PostgREST ON CONFLICT DO UPDATE
-- works reliably while older clients (which omit sync_write_token) are always rejected.

alter table public.codm_accounts
  add column if not exists sync_write_token text null;

drop trigger if exists trg_guard_codm_account_trade_type on public.codm_accounts;

create or replace function public.guard_codm_account_trade_type()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'INSERT' then
    if new.trade_type = 'resold' then
      if new.sync_write_token is null or new.sync_write_token not like 'v2:%' then
        raise exception 'App update required to write reselling records.';
      end if;
    end if;
    return new;
  end if;

  if tg_op = 'UPDATE' then
    if old.trade_type = 'resold' then
      if new.trade_type <> 'resold' then
        raise exception 'Cannot downgrade a resold account record to purchased.';
      end if;
      if new.status <> 'sold' then
        raise exception 'Resold account records cannot be reverted to unsold inventory.';
      end if;
      if new.sync_write_token is null
        or new.sync_write_token not like 'v2:%'
        or new.sync_write_token is not distinct from old.sync_write_token
      then
        raise exception 'Outdated app version cannot modify reselling records. Please update Évann Finance.';
      end if;
    elsif new.trade_type = 'resold' then
      if new.sync_write_token is null
        or new.sync_write_token not like 'v2:%'
        or new.sync_write_token is not distinct from old.sync_write_token
      then
        raise exception 'App update required to convert record to reselling.';
      end if;
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    if old.trade_type = 'resold' and old.deleted_at is null then
      raise exception 'Active reselling records cannot be hard-deleted directly.';
    end if;
    return old;
  end if;

  return new;
end;
$$;

create trigger trg_guard_codm_account_trade_type
  before insert or update or delete on public.codm_accounts
  for each row
  execute function public.guard_codm_account_trade_type();
