-- Évann Finance — Initial Supabase PostgreSQL Schema & Strict RLS Policies
-- Includes v1.0.2 reselling support (trade_type), v1.0.3 loans & investment funding, and v1.0.4 account trade-ins.

create extension if not exists "pgcrypto";

-- 1. CODM Accounts
create table if not exists public.codm_accounts (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  trade_type text not null default 'purchased' check (trade_type in ('purchased', 'resold')),
  funding_source text not null default 'personal' check (funding_source in ('personal', 'borrowed', 'mixed')),
  remark text not null check (char_length(trim(remark)) > 0),
  purchase_amount_minor bigint not null check (purchase_amount_minor > 0),
  purchased_at timestamptz not null,
  status text not null check (status in ('unsold', 'sold')),
  selling_amount_minor bigint null check (selling_amount_minor is null or selling_amount_minor > 0),
  sold_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz null,
  version integer not null default 1 check (version >= 1),
  sync_write_token text null,
  constraint codm_accounts_sold_fields_valid check (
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
  ),
  constraint codm_accounts_resold_funding_valid check (
    trade_type = 'purchased' or funding_source = 'personal'
  )
);

create index if not exists idx_codm_accounts_user_updated
  on public.codm_accounts (user_id, updated_at desc);

create or replace function public.guard_codm_account_trade_type()
returns trigger
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_alloc_total bigint;
  v_alloc_count integer;
  v_latest_loan_borrowed timestamptz;
begin
  if tg_op = 'INSERT' then
    if new.trade_type = 'resold' then
      if new.sync_write_token is null
        or (new.sync_write_token not like 'v2:%' and new.sync_write_token not like 'v3:%')
      then
        raise exception 'App update required to write reselling records.';
      end if;
    end if;
    if new.funding_source in ('borrowed', 'mixed') then
      if current_setting('evann.rpc_account_sync', true) is distinct from '1' then
        raise exception 'Loan-funded accounts must be synchronized via transactional sync RPC.';
      end if;
      if new.sync_write_token is null or new.sync_write_token not like 'v3:%' then
        raise exception 'App update required to write loan-funded account records.';
      end if;
    end if;
    return new;
  end if;

  if tg_op = 'UPDATE' then
    select coalesce(sum(a.amount_minor), 0), count(*), max(l.borrowed_at)
      into v_alloc_total, v_alloc_count, v_latest_loan_borrowed
      from public.account_funding_allocations a
      join public.loans l on l.id = a.loan_id
     where a.account_id = old.id
       and a.deleted_at is null
       and l.deleted_at is null;

    if old.trade_type = 'resold' then
      if new.trade_type <> 'resold' then
        raise exception 'Cannot downgrade a resold account record to purchased.';
      end if;
      if new.status <> 'sold' then
        raise exception 'Resold account records cannot be reverted to unsold inventory.';
      end if;
      if new.sync_write_token is null
        or (new.sync_write_token not like 'v2:%' and new.sync_write_token not like 'v3:%')
        or new.sync_write_token is not distinct from old.sync_write_token
      then
        raise exception 'Outdated app version cannot modify reselling records. Please update Évann Finance.';
      end if;
    elsif new.trade_type = 'resold' then
      if v_alloc_count > 0 or old.funding_source <> 'personal' then
        raise exception 'Loan-funded accounts cannot be converted to reselling records.';
      end if;
      if new.sync_write_token is null
        or (new.sync_write_token not like 'v2:%' and new.sync_write_token not like 'v3:%')
        or new.sync_write_token is not distinct from old.sync_write_token
      then
        raise exception 'App update required to convert record to reselling.';
      end if;
    end if;

    if old.funding_source in ('borrowed', 'mixed')
      or new.funding_source in ('borrowed', 'mixed')
      or v_alloc_count > 0
    then
      if current_setting('evann.rpc_account_sync', true) is distinct from '1' then
        raise exception 'Loan-funded accounts must be modified via transactional sync RPC.';
      end if;

      if new.sync_write_token is null
        or new.sync_write_token not like 'v3:%'
        or new.sync_write_token is not distinct from old.sync_write_token
      then
        raise exception 'Outdated app version cannot modify loan-funded account records. Please update Évann Finance.';
      end if;

      if new.version <= old.version then
        raise exception 'Concurrency conflict: stale account version % (server at %).', new.version, old.version;
      end if;

      if new.deleted_at is null then
        if new.purchase_amount_minor < v_alloc_total then
          raise exception 'Purchase amount cannot be less than allocated loan funding (%).', v_alloc_total;
        end if;
        if v_latest_loan_borrowed is not null and new.purchased_at < v_latest_loan_borrowed then
          raise exception 'Account purchase date cannot precede associated loan borrowed date (%).', v_latest_loan_borrowed;
        end if;
      end if;
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    -- Allow PostgreSQL ON DELETE CASCADE cleanup when the owning auth.users record has been deleted
    if not exists (select 1 from auth.users u where u.id = old.user_id) then
      return old;
    end if;

    select count(*)
      into v_alloc_count
      from public.account_funding_allocations
     where account_id = old.id
       and deleted_at is null;

    if old.trade_type = 'resold' and old.deleted_at is null then
      raise exception 'Active reselling records cannot be hard-deleted directly.';
    end if;
    if old.funding_source in ('borrowed', 'mixed') or v_alloc_count > 0 then
      if old.deleted_at is null then
        raise exception 'Active loan-funded accounts cannot be hard-deleted directly.';
      end if;
      if current_setting('evann.rpc_account_sync', true) is distinct from '1' then
        raise exception 'Loan-funded accounts can only be removed via transactional sync RPC.';
      end if;
    end if;
    return old;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_guard_codm_account_trade_type on public.codm_accounts;
create trigger trg_guard_codm_account_trade_type
  before insert or update or delete on public.codm_accounts
  for each row
  execute function public.guard_codm_account_trade_type();

-- 2. Personal Expenses
create table if not exists public.expenses (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  remark text not null check (char_length(trim(remark)) > 0),
  amount_minor bigint not null check (amount_minor > 0),
  occurred_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz null,
  version integer not null default 1 check (version >= 1)
);

create index if not exists idx_expenses_user_updated
  on public.expenses (user_id, updated_at desc);

-- 3. Other Income
create table if not exists public.other_incomes (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  remark text not null check (char_length(trim(remark)) > 0),
  amount_minor bigint not null check (amount_minor > 0),
  occurred_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz null,
  version integer not null default 1 check (version >= 1)
);

create index if not exists idx_other_incomes_user_updated
  on public.other_incomes (user_id, updated_at desc);

-- 4. Interest-Free Loans
create table if not exists public.loans (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  lender_name text not null check (char_length(trim(lender_name)) > 0),
  principal_amount_minor bigint not null check (principal_amount_minor > 0),
  remark text not null default '',
  borrowed_at timestamptz not null,
  due_date date null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz null,
  version integer not null default 1 check (version >= 1),
  sync_write_token text null
);

create index if not exists idx_loans_user_updated
  on public.loans (user_id, updated_at desc);

-- 5. Loan Repayments (with explicit unused_borrowed_minor vs other_funds_minor tracking)
create table if not exists public.loan_repayments (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  loan_id uuid not null references public.loans(id) on delete cascade,
  amount_minor bigint not null check (amount_minor > 0),
  unused_borrowed_minor bigint not null default 0 constraint loan_repayments_unused_borrowed_check check (unused_borrowed_minor >= 0),
  other_funds_minor bigint not null default 0 constraint loan_repayments_other_funds_check check (other_funds_minor >= 0),
  remark text not null default '',
  repaid_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz null,
  version integer not null default 1 check (version >= 1),
  sync_write_token text null,
  constraint loan_repayments_funding_split_check
    check (unused_borrowed_minor + other_funds_minor = amount_minor)
);

create index if not exists idx_loan_repayments_user_updated
  on public.loan_repayments (user_id, updated_at desc);

create index if not exists idx_loan_repayments_loan_active
  on public.loan_repayments (loan_id)
  where deleted_at is null;

-- 6. Account Funding Allocations
create table if not exists public.account_funding_allocations (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  account_id uuid not null references public.codm_accounts(id) on delete cascade,
  loan_id uuid not null references public.loans(id) on delete cascade,
  amount_minor bigint not null check (amount_minor > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz null,
  version integer not null default 1 check (version >= 1),
  sync_write_token text null
);

create unique index if not exists idx_allocations_active_pair
  on public.account_funding_allocations (account_id, loan_id)
  where deleted_at is null;

create index if not exists idx_allocations_user_updated
  on public.account_funding_allocations (user_id, updated_at desc);

create index if not exists idx_allocations_loan_active
  on public.account_funding_allocations (loan_id)
  where deleted_at is null;

-- Enable Row Level Security on every table
alter table public.codm_accounts enable row level security;
alter table public.expenses enable row level security;
alter table public.other_incomes enable row level security;
alter table public.loans enable row level security;
alter table public.loan_repayments enable row level security;
alter table public.account_funding_allocations enable row level security;

-- Explicit table privileges (RLS enforces per-user row ownership; loan tables are SELECT-only + RPC mutations)
revoke all on public.codm_accounts from anon;
revoke all on public.expenses from anon;
revoke all on public.other_incomes from anon;
revoke all on public.loans from public, anon, authenticated;
revoke all on public.loan_repayments from public, anon, authenticated;
revoke all on public.account_funding_allocations from public, anon, authenticated;

grant usage on schema public to authenticated;
grant select, insert, update, delete on public.codm_accounts to authenticated;
grant select, insert, update, delete on public.expenses to authenticated;
grant select, insert, update, delete on public.other_incomes to authenticated;
grant select on public.loans to authenticated;
grant select on public.loan_repayments to authenticated;
grant select on public.account_funding_allocations to authenticated;

-- Strict per-user RLS policies for codm_accounts
create policy "codm_accounts_select_own"
  on public.codm_accounts for select
  to authenticated
  using (auth.uid() = user_id);

create policy "codm_accounts_insert_own"
  on public.codm_accounts for insert
  to authenticated
  with check (auth.uid() = user_id);

create policy "codm_accounts_update_own"
  on public.codm_accounts for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create policy "codm_accounts_delete_own"
  on public.codm_accounts for delete
  to authenticated
  using (auth.uid() = user_id);

-- Strict per-user RLS policies for expenses
create policy "expenses_select_own"
  on public.expenses for select
  to authenticated
  using (auth.uid() = user_id);

create policy "expenses_insert_own"
  on public.expenses for insert
  to authenticated
  with check (auth.uid() = user_id);

create policy "expenses_update_own"
  on public.expenses for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create policy "expenses_delete_own"
  on public.expenses for delete
  to authenticated
  using (auth.uid() = user_id);

-- Strict per-user RLS policies for other_incomes
create policy "other_incomes_select_own"
  on public.other_incomes for select
  to authenticated
  using (auth.uid() = user_id);

create policy "other_incomes_insert_own"
  on public.other_incomes for insert
  to authenticated
  with check (auth.uid() = user_id);

create policy "other_incomes_update_own"
  on public.other_incomes for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create policy "other_incomes_delete_own"
  on public.other_incomes for delete
  to authenticated
  using (auth.uid() = user_id);

-- Strict per-user SELECT-only RLS policies for loans
create policy "loans_select_own"
  on public.loans for select to authenticated using (auth.uid() = user_id);

-- Strict per-user SELECT-only RLS policies for loan_repayments
create policy "loan_repayments_select_own"
  on public.loan_repayments for select to authenticated using (auth.uid() = user_id);

-- Strict per-user SELECT-only RLS policies for account_funding_allocations
create policy "account_funding_allocations_select_own"
  on public.account_funding_allocations for select to authenticated using (auth.uid() = user_id);

-- Server-side loan & funding allocation triggers + deferred constraints + atomic sync RPCs
create or replace function public.guard_loan_write()
returns trigger
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_total_repaid bigint;
  v_total_repaid_unused bigint;
  v_total_allocated bigint;
  v_earliest_repayment timestamptz;
  v_earliest_purchase timestamptz;
begin
  if tg_op = 'DELETE' then
    -- Allow PostgreSQL ON DELETE CASCADE cleanup when the owning auth.users record has been deleted
    if not exists (select 1 from auth.users u where u.id = old.user_id) then
      return old;
    end if;
    if current_setting('evann.rpc_loan_sync', true) is distinct from '1' then
      raise exception 'Loan records can only be modified via transactional sync RPCs.';
    end if;
    if old.deleted_at is null then
      raise exception 'Active loan records cannot be hard-deleted directly.';
    end if;
    return old;
  end if;

  if current_setting('evann.rpc_loan_sync', true) is distinct from '1' then
    raise exception 'Loan records can only be modified via transactional sync RPCs.';
  end if;

  if tg_op = 'INSERT' then
    if new.sync_write_token is null or new.sync_write_token not like 'v3:%' then
      raise exception 'App update required to write loan records.';
    end if;
    return new;
  end if;

  if tg_op = 'UPDATE' then
    if new.sync_write_token is null
      or new.sync_write_token not like 'v3:%'
      or new.sync_write_token is not distinct from old.sync_write_token
    then
      raise exception 'Outdated or duplicate write token for loan record.';
    end if;
    if new.version <= old.version then
      raise exception 'Concurrency conflict: stale loan version % (server at %).', new.version, old.version;
    end if;

    select coalesce(sum(amount_minor), 0),
           coalesce(sum(unused_borrowed_minor), 0),
           min(repaid_at)
      into v_total_repaid, v_total_repaid_unused, v_earliest_repayment
      from public.loan_repayments
     where loan_id = old.id
       and deleted_at is null;

    select coalesce(sum(a.amount_minor), 0), min(c.purchased_at)
      into v_total_allocated, v_earliest_purchase
      from public.account_funding_allocations a
      join public.codm_accounts c on c.id = a.account_id
     where a.loan_id = old.id
       and a.deleted_at is null
       and c.deleted_at is null;

    if new.deleted_at is not null then
      if v_total_repaid > 0 or v_total_allocated > 0 then
        raise exception 'Cannot delete loan while active repayments or account funding allocations exist.';
      end if;
    else
      if new.principal_amount_minor < v_total_repaid then
        raise exception 'Loan principal cannot be less than total repaid amount (%).', v_total_repaid;
      end if;
      if new.principal_amount_minor < (v_total_allocated + v_total_repaid_unused) then
        raise exception 'Loan principal cannot be less than allocated funding plus unused borrowed repayments (%).',
          (v_total_allocated + v_total_repaid_unused);
      end if;
      if v_earliest_repayment is not null and new.borrowed_at > v_earliest_repayment then
        raise exception 'Loan borrowed date cannot be after an existing repayment (%).', v_earliest_repayment;
      end if;
      if v_earliest_purchase is not null and new.borrowed_at > v_earliest_purchase then
        raise exception 'Loan borrowed date cannot be after a funded account purchase (%).', v_earliest_purchase;
      end if;
    end if;
    return new;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_guard_loan_write on public.loans;
create trigger trg_guard_loan_write
  before insert or update or delete on public.loans
  for each row
  execute function public.guard_loan_write();

create or replace function public.guard_loan_repayment_write()
returns trigger
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_loan record;
  v_other_repaid bigint;
  v_other_repaid_unused bigint;
  v_total_allocated bigint;
begin
  if tg_op = 'DELETE' then
    -- Allow PostgreSQL ON DELETE CASCADE cleanup when the owning auth.users record has been deleted
    if not exists (select 1 from auth.users u where u.id = old.user_id) then
      return old;
    end if;
    if current_setting('evann.rpc_loan_sync', true) is distinct from '1' then
      raise exception 'Loan repayment records can only be modified via transactional sync RPCs.';
    end if;
    if old.deleted_at is null then
      raise exception 'Active loan repayment records cannot be hard-deleted directly.';
    end if;
    return old;
  end if;

  if current_setting('evann.rpc_loan_sync', true) is distinct from '1' then
    raise exception 'Loan repayment records can only be modified via transactional sync RPCs.';
  end if;

  if tg_op = 'INSERT' then
    if new.sync_write_token is null or new.sync_write_token not like 'v3:%' then
      raise exception 'App update required to write loan repayment records.';
    end if;
  elsif tg_op = 'UPDATE' then
    if new.loan_id is distinct from old.loan_id then
      raise exception 'Loan repayment parent loan reference cannot be reassigned.';
    end if;
    if new.sync_write_token is null
      or new.sync_write_token not like 'v3:%'
      or new.sync_write_token is not distinct from old.sync_write_token
    then
      raise exception 'Outdated or duplicate write token for loan repayment record.';
    end if;
    if new.version <= old.version then
      raise exception 'Concurrency conflict: stale repayment version % (server at %).', new.version, old.version;
    end if;
  end if;

  if new.unused_borrowed_minor < 0
    or new.other_funds_minor < 0
    or (new.unused_borrowed_minor + new.other_funds_minor) <> new.amount_minor
  then
    raise exception 'Repayment funding split (% unused + % other) must equal repayment amount (%).',
      new.unused_borrowed_minor, new.other_funds_minor, new.amount_minor;
  end if;

  select user_id, principal_amount_minor, borrowed_at, deleted_at
    into v_loan
    from public.loans
   where id = new.loan_id
     for update;

  if not found then
    raise exception 'Referenced loan record does not exist.';
  end if;

  if v_loan.user_id <> new.user_id then
    raise exception 'Cross-user loan reference is not permitted.';
  end if;

  if new.deleted_at is null then
    if v_loan.deleted_at is not null then
      raise exception 'Cannot record repayment for a deleted loan.';
    end if;
    if new.repaid_at < v_loan.borrowed_at then
      raise exception 'Repayment date cannot precede the loan borrowed date.';
    end if;

    select coalesce(sum(amount_minor), 0),
           coalesce(sum(unused_borrowed_minor), 0)
      into v_other_repaid, v_other_repaid_unused
      from public.loan_repayments
     where loan_id = new.loan_id
       and deleted_at is null
       and id <> new.id;

    if v_other_repaid + new.amount_minor > v_loan.principal_amount_minor then
      raise exception 'Repayment exceeds remaining outstanding loan balance.';
    end if;

    select coalesce(sum(a.amount_minor), 0)
      into v_total_allocated
      from public.account_funding_allocations a
      join public.codm_accounts c on c.id = a.account_id
     where a.loan_id = new.loan_id
       and a.deleted_at is null
       and c.deleted_at is null;

    if v_total_allocated + v_other_repaid_unused + new.unused_borrowed_minor > v_loan.principal_amount_minor then
      raise exception 'Unused borrowed funds repayment (%) exceeds remaining unused loan funds (%).',
        new.unused_borrowed_minor,
        greatest(0, v_loan.principal_amount_minor - v_total_allocated - v_other_repaid_unused);
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_guard_loan_repayment_write on public.loan_repayments;
create trigger trg_guard_loan_repayment_write
  before insert or update or delete on public.loan_repayments
  for each row
  execute function public.guard_loan_repayment_write();

create or replace function public.guard_account_funding_allocation_write()
returns trigger
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_loan record;
  v_account record;
  v_other_loan_alloc bigint;
  v_total_repaid_unused bigint;
  v_available_before bigint;
  v_other_account_alloc bigint;
begin
  if tg_op = 'DELETE' then
    -- Allow PostgreSQL ON DELETE CASCADE cleanup when the owning auth.users record has been deleted
    if not exists (select 1 from auth.users u where u.id = old.user_id) then
      return old;
    end if;
    if current_setting('evann.rpc_account_sync', true) is distinct from '1' then
      raise exception 'Account funding allocations can only be modified via transactional sync RPCs.';
    end if;
    if old.deleted_at is null then
      raise exception 'Active funding allocation records cannot be hard-deleted directly.';
    end if;
    return old;
  end if;

  if current_setting('evann.rpc_account_sync', true) is distinct from '1' then
    raise exception 'Account funding allocations can only be modified via transactional sync RPCs.';
  end if;

  if tg_op = 'INSERT' then
    if new.sync_write_token is null or new.sync_write_token not like 'v3:%' then
      raise exception 'App update required to write account funding allocations.';
    end if;
  elsif tg_op = 'UPDATE' then
    if new.account_id is distinct from old.account_id or new.loan_id is distinct from old.loan_id then
      raise exception 'Funding allocation parent references cannot be reassigned.';
    end if;
    if new.sync_write_token is null
      or new.sync_write_token not like 'v3:%'
      or new.sync_write_token is not distinct from old.sync_write_token
    then
      raise exception 'Outdated or duplicate write token for account funding allocation.';
    end if;
    if new.version <= old.version then
      raise exception 'Concurrency conflict: stale allocation version % (server at %).', new.version, old.version;
    end if;
  end if;

  select user_id, principal_amount_minor, borrowed_at, deleted_at
    into v_loan
    from public.loans
   where id = new.loan_id
     for update;

  if not found then
    raise exception 'Referenced loan record does not exist.';
  end if;

  if v_loan.user_id <> new.user_id then
    raise exception 'Cross-user loan reference is not permitted.';
  end if;

  select user_id, trade_type, purchase_amount_minor, purchased_at, deleted_at
    into v_account
    from public.codm_accounts
   where id = new.account_id
     for update;

  if not found then
    raise exception 'Referenced CODM account record does not exist.';
  end if;

  if v_account.user_id <> new.user_id then
    raise exception 'Cross-user account reference is not permitted.';
  end if;

  if new.deleted_at is null then
    if v_loan.deleted_at is not null then
      raise exception 'Cannot allocate funding from a deleted loan.';
    end if;
    if v_account.deleted_at is not null then
      raise exception 'Cannot allocate loan funding to a deleted account.';
    end if;
    if v_account.trade_type <> 'purchased' then
      raise exception 'Reselling records cannot be funded with loan allocations.';
    end if;
    if v_account.purchased_at < v_loan.borrowed_at then
      raise exception 'Funded purchase date cannot precede the associated loan borrowed date.';
    end if;

    select coalesce(sum(amount_minor), 0)
      into v_other_loan_alloc
      from public.account_funding_allocations
     where loan_id = new.loan_id
       and deleted_at is null
       and id <> new.id;

    select coalesce(sum(unused_borrowed_minor), 0)
      into v_total_repaid_unused
      from public.loan_repayments
     where loan_id = new.loan_id
       and deleted_at is null;

    v_available_before := greatest(
      0,
      v_loan.principal_amount_minor - v_other_loan_alloc - v_total_repaid_unused
    );

    if new.amount_minor > v_available_before then
      raise exception 'Allocation (%) exceeds remaining unused loan funds (%). Allocated or unused-returned funds cannot be reused.',
        new.amount_minor, v_available_before;
    end if;

    select coalesce(sum(amount_minor), 0)
      into v_other_account_alloc
      from public.account_funding_allocations
     where account_id = new.account_id
       and deleted_at is null
       and id <> new.id;

    if v_other_account_alloc + new.amount_minor > v_account.purchase_amount_minor then
      raise exception 'Total loan allocations cannot exceed account purchase price.';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_guard_account_funding_allocation_write on public.account_funding_allocations;
create trigger trg_guard_account_funding_allocation_write
  before insert or update or delete on public.account_funding_allocations
  for each row
  execute function public.guard_account_funding_allocation_write();

create or replace function public.assert_account_funding_consistency()
returns trigger
language plpgsql
as $$
declare
  v_account_ids uuid[];
  v_account_id uuid;
  v_acc record;
  v_alloc_total bigint;
  v_alloc_count integer;
begin
  if tg_table_name = 'codm_accounts' then
    v_account_ids := array[coalesce(new.id, old.id)];
  else
    if old.account_id is not null and new.account_id is not null and old.account_id <> new.account_id then
      v_account_ids := array[old.account_id, new.account_id];
    else
      v_account_ids := array[coalesce(new.account_id, old.account_id)];
    end if;
  end if;

  foreach v_account_id in array v_account_ids
  loop
    if v_account_id is null then
      continue;
    end if;

    select id, trade_type, funding_source, purchase_amount_minor, deleted_at
      into v_acc
      from public.codm_accounts
     where id = v_account_id;

    if not found then
      continue;
    end if;

    select coalesce(sum(amount_minor), 0), count(*)
      into v_alloc_total, v_alloc_count
      from public.account_funding_allocations
     where account_id = v_account_id
       and deleted_at is null;

    if v_acc.deleted_at is not null then
      if v_alloc_count > 0 then
        raise exception 'Deleted accounts cannot retain active funding allocations.';
      end if;
      continue;
    end if;

    if v_acc.trade_type = 'resold' then
      if v_acc.funding_source <> 'personal' or v_alloc_count > 0 then
        raise exception 'Resold accounts cannot use loan funding allocations.';
      end if;
      continue;
    end if;

    if v_acc.funding_source = 'personal' then
      if v_alloc_count > 0 or v_alloc_total <> 0 then
        raise exception 'Personal funding accounts must have zero borrowed allocations.';
      end if;
    elsif v_acc.funding_source = 'borrowed' then
      if v_alloc_count = 0 or v_alloc_total <> v_acc.purchase_amount_minor then
        raise exception 'Borrowed funding allocations (%) must equal full purchase price (%).',
          v_alloc_total, v_acc.purchase_amount_minor;
      end if;
    elsif v_acc.funding_source = 'mixed' then
      if v_alloc_count = 0 or v_alloc_total <= 0 or v_alloc_total >= v_acc.purchase_amount_minor then
        raise exception 'Mixed funding allocations (%) must be greater than zero and less than purchase price (%).',
          v_alloc_total, v_acc.purchase_amount_minor;
      end if;
    end if;
  end loop;

  return null;
end;
$$;

drop trigger if exists trg_assert_codm_account_funding_commit on public.codm_accounts;
create constraint trigger trg_assert_codm_account_funding_commit
  after insert or update or delete on public.codm_accounts
  deferrable initially deferred
  for each row
  execute function public.assert_account_funding_consistency();

drop trigger if exists trg_assert_allocation_funding_commit on public.account_funding_allocations;
create constraint trigger trg_assert_allocation_funding_commit
  after insert or update or delete on public.account_funding_allocations
  deferrable initially deferred
  for each row
  execute function public.assert_account_funding_consistency();

create or replace function public.sync_account_with_allocations(
  p_id uuid,
  p_trade_type text,
  p_funding_source text,
  p_remark text,
  p_purchase_amount_minor bigint,
  p_purchased_at timestamptz,
  p_status text,
  p_selling_amount_minor bigint,
  p_sold_at timestamptz,
  p_created_at timestamptz,
  p_updated_at timestamptz,
  p_deleted_at timestamptz,
  p_version integer,
  p_expected_server_version integer,
  p_sync_write_token text,
  p_allocations jsonb default '[]'::jsonb
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid;
  v_existing record;
  v_committed_version integer;
  v_elem jsonb;
  v_alloc_id uuid;
  v_loan_id uuid;
  v_amount_minor bigint;
  v_alloc_created_at timestamptz;
  v_alloc_updated_at timestamptz;
  v_alloc_version integer;
  v_existing_alloc record;
  v_desired_loan_ids uuid[] := '{}'::uuid[];
  v_locked_loan_ids uuid[] := '{}'::uuid[];
  v_lock_loan_id uuid;
  v_loan_owner uuid;
begin
  v_uid := auth.uid();
  if v_uid is null then
    raise exception 'Authentication required.';
  end if;

  perform set_config('evann.rpc_account_sync', '1', true);

  if p_sync_write_token is null or p_sync_write_token not like 'v3:%' then
    raise exception 'App update required for transactional account sync.';
  end if;
  if jsonb_typeof(coalesce(p_allocations, '[]'::jsonb)) <> 'array' then
    raise exception 'Allocations payload must be a JSON array.';
  end if;
  if p_trade_type = 'resold' and jsonb_array_length(coalesce(p_allocations, '[]'::jsonb)) > 0 then
    raise exception 'Resold accounts cannot have loan funding allocations.';
  end if;
  if p_deleted_at is not null and jsonb_array_length(coalesce(p_allocations, '[]'::jsonb)) > 0 then
    raise exception 'Deleted accounts cannot include active funding allocations.';
  end if;

  for v_elem in
    select value from jsonb_array_elements(coalesce(p_allocations, '[]'::jsonb))
  loop
    v_loan_id := (v_elem ->> 'loan_id')::uuid;
    if v_loan_id = any(v_desired_loan_ids) then
      raise exception 'Duplicate loan allocation for account purchase.';
    end if;
    v_desired_loan_ids := array_append(v_desired_loan_ids, v_loan_id);
  end loop;

  for v_lock_loan_id in
    select distinct lid
      from (
        select unnest(v_desired_loan_ids) as lid
        union all
        select loan_id as lid
          from public.account_funding_allocations
         where account_id = p_id
           and deleted_at is null
      ) all_lids
     order by lid asc
  loop
    select user_id
      into v_loan_owner
      from public.loans
     where id = v_lock_loan_id
       for update;

    if not found then
      raise exception 'Referenced loan record does not exist.';
    end if;
    if v_loan_owner <> v_uid then
      raise exception 'Cross-user loan reference is not permitted.';
    end if;
    v_locked_loan_ids := array_append(v_locked_loan_ids, v_lock_loan_id);
  end loop;

  select *
    into v_existing
    from public.codm_accounts
   where id = p_id
     for update;

  if found then
    if v_existing.user_id <> v_uid then
      raise exception 'Cross-user account modification is not permitted.';
    end if;
    if p_expected_server_version is null or v_existing.version <> p_expected_server_version then
      raise exception 'Concurrency conflict: account % modified remotely (expected v%, server at v%).',
        p_id, coalesce(p_expected_server_version::text, 'none'), v_existing.version;
    end if;

    if exists (
      select 1
        from public.account_funding_allocations
       where account_id = p_id
         and deleted_at is null
         and not (loan_id = any(v_locked_loan_ids))
    ) then
      raise exception 'Concurrency conflict: account % funding allocations changed concurrently; retry sync.', p_id;
    end if;

    for v_existing_alloc in
      select *
        from public.account_funding_allocations
       where account_id = p_id
         and deleted_at is null
       order by id asc
    loop
      v_elem := null;
      if p_deleted_at is null then
        select value
          into v_elem
          from jsonb_array_elements(coalesce(p_allocations, '[]'::jsonb))
         where (value ->> 'loan_id')::uuid = v_existing_alloc.loan_id
         limit 1;
      end if;

      if v_elem is null or (v_elem ->> 'id')::uuid <> v_existing_alloc.id then
        update public.account_funding_allocations
           set deleted_at = coalesce(p_deleted_at, p_updated_at),
               updated_at = coalesce(p_deleted_at, p_updated_at),
               version = v_existing_alloc.version + 1,
               sync_write_token = 'v3:' || gen_random_uuid()::text
         where id = v_existing_alloc.id;
      elsif (v_elem ->> 'amount_minor')::bigint < v_existing_alloc.amount_minor then
        update public.account_funding_allocations
           set amount_minor = (v_elem ->> 'amount_minor')::bigint,
               updated_at = (v_elem ->> 'updated_at')::timestamptz,
               version = greatest(
                 coalesce((v_elem ->> 'version')::integer, 1),
                 v_existing_alloc.version + 1
               ),
               sync_write_token = 'v3:' || gen_random_uuid()::text
         where id = v_existing_alloc.id;
      end if;
    end loop;

    v_committed_version := greatest(p_version, v_existing.version + 1);

    update public.codm_accounts
       set trade_type = p_trade_type,
           funding_source = p_funding_source,
           remark = p_remark,
           purchase_amount_minor = p_purchase_amount_minor,
           purchased_at = p_purchased_at,
           status = p_status,
           selling_amount_minor = p_selling_amount_minor,
           sold_at = p_sold_at,
           updated_at = p_updated_at,
           deleted_at = p_deleted_at,
           version = v_committed_version,
           sync_write_token = p_sync_write_token
     where id = p_id;
  else
    if p_expected_server_version is not null then
      raise exception 'Concurrency conflict: account % no longer exists on server.', p_id;
    end if;

    v_committed_version := greatest(1, p_version);

    begin
      insert into public.codm_accounts (
        id, user_id, trade_type, funding_source, remark,
        purchase_amount_minor, purchased_at, status,
        selling_amount_minor, sold_at,
        created_at, updated_at, deleted_at, version, sync_write_token
      ) values (
        p_id, v_uid, p_trade_type, p_funding_source, p_remark,
        p_purchase_amount_minor, p_purchased_at, p_status,
        p_selling_amount_minor, p_sold_at,
        p_created_at, p_updated_at, p_deleted_at, v_committed_version, p_sync_write_token
      );
    exception
      when unique_violation then
        raise exception 'Concurrency conflict: account % was created concurrently.', p_id;
    end;
  end if;

  if p_deleted_at is null then
    for v_elem in
      select value from jsonb_array_elements(coalesce(p_allocations, '[]'::jsonb))
    loop
      v_alloc_id := (v_elem ->> 'id')::uuid;
      v_loan_id := (v_elem ->> 'loan_id')::uuid;
      v_amount_minor := (v_elem ->> 'amount_minor')::bigint;
      v_alloc_created_at := (v_elem ->> 'created_at')::timestamptz;
      v_alloc_updated_at := (v_elem ->> 'updated_at')::timestamptz;
      v_alloc_version := greatest(1, coalesce((v_elem ->> 'version')::integer, 1));

      select *
        into v_existing_alloc
        from public.account_funding_allocations
       where account_id = p_id
         and loan_id = v_loan_id
         and deleted_at is null;

      if found then
        if v_existing_alloc.id <> v_alloc_id then
          update public.account_funding_allocations
             set deleted_at = v_alloc_updated_at,
                 updated_at = v_alloc_updated_at,
                 version = v_existing_alloc.version + 1,
                 sync_write_token = 'v3:' || gen_random_uuid()::text
           where id = v_existing_alloc.id;

          insert into public.account_funding_allocations (
            id, user_id, account_id, loan_id, amount_minor,
            created_at, updated_at, deleted_at, version, sync_write_token
          ) values (
            v_alloc_id, v_uid, p_id, v_loan_id, v_amount_minor,
            v_alloc_created_at, v_alloc_updated_at, null, v_alloc_version,
            'v3:' || gen_random_uuid()::text
          );
        elsif v_existing_alloc.amount_minor < v_amount_minor then
          update public.account_funding_allocations
             set amount_minor = v_amount_minor,
                 updated_at = v_alloc_updated_at,
                 version = greatest(v_alloc_version, v_existing_alloc.version + 1),
                 sync_write_token = 'v3:' || gen_random_uuid()::text
           where id = v_existing_alloc.id;
        end if;
      else
        insert into public.account_funding_allocations (
          id, user_id, account_id, loan_id, amount_minor,
          created_at, updated_at, deleted_at, version, sync_write_token
        ) values (
          v_alloc_id, v_uid, p_id, v_loan_id, v_amount_minor,
          v_alloc_created_at, v_alloc_updated_at, null, v_alloc_version,
          'v3:' || gen_random_uuid()::text
        );
      end if;
    end loop;
  end if;

  return v_committed_version;
end;
$$;

revoke all on function public.sync_account_with_allocations(
  uuid, text, text, text, bigint, timestamptz, text, bigint, timestamptz,
  timestamptz, timestamptz, timestamptz, integer, integer, text, jsonb
) from public, anon;

grant execute on function public.sync_account_with_allocations(
  uuid, text, text, text, bigint, timestamptz, text, bigint, timestamptz,
  timestamptz, timestamptz, timestamptz, integer, integer, text, jsonb
) to authenticated;

create or replace function public.sync_loan_record(
  p_id uuid,
  p_lender_name text,
  p_principal_amount_minor bigint,
  p_remark text,
  p_borrowed_at timestamptz,
  p_due_date date,
  p_created_at timestamptz,
  p_updated_at timestamptz,
  p_deleted_at timestamptz,
  p_version integer,
  p_expected_server_version integer,
  p_sync_write_token text
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid;
  v_existing record;
  v_committed_version integer;
begin
  v_uid := auth.uid();
  if v_uid is null then
    raise exception 'Authentication required.';
  end if;

  perform set_config('evann.rpc_loan_sync', '1', true);

  select *
    into v_existing
    from public.loans
   where id = p_id
     for update;

  if found then
    if v_existing.user_id <> v_uid then
      raise exception 'Cross-user loan modification is not permitted.';
    end if;
    if p_expected_server_version is null or v_existing.version <> p_expected_server_version then
      raise exception 'Concurrency conflict: loan % modified remotely (expected v%, server at v%).',
        p_id, coalesce(p_expected_server_version::text, 'none'), v_existing.version;
    end if;

    v_committed_version := greatest(p_version, v_existing.version + 1);

    update public.loans
       set lender_name = p_lender_name,
           principal_amount_minor = p_principal_amount_minor,
           remark = coalesce(p_remark, ''),
           borrowed_at = p_borrowed_at,
           due_date = p_due_date,
           updated_at = p_updated_at,
           deleted_at = p_deleted_at,
           version = v_committed_version,
           sync_write_token = p_sync_write_token
     where id = p_id;
  else
    if p_expected_server_version is not null then
      raise exception 'Concurrency conflict: loan % no longer exists on server.', p_id;
    end if;

    v_committed_version := greatest(1, p_version);

    begin
      insert into public.loans (
        id, user_id, lender_name, principal_amount_minor, remark,
        borrowed_at, due_date, created_at, updated_at, deleted_at, version, sync_write_token
      ) values (
        p_id, v_uid, p_lender_name, p_principal_amount_minor, coalesce(p_remark, ''),
        p_borrowed_at, p_due_date, p_created_at, p_updated_at, p_deleted_at, v_committed_version, p_sync_write_token
      );
    exception
      when unique_violation then
        raise exception 'Concurrency conflict: loan % was created concurrently.', p_id;
    end;
  end if;

  return v_committed_version;
end;
$$;

revoke all on function public.sync_loan_record(
  uuid, text, bigint, text, timestamptz, date, timestamptz, timestamptz, timestamptz, integer, integer, text
) from public, anon;

grant execute on function public.sync_loan_record(
  uuid, text, bigint, text, timestamptz, date, timestamptz, timestamptz, timestamptz, integer, integer, text
) to authenticated;

drop function if exists public.sync_loan_repayment_record(
  uuid, uuid, bigint, text, timestamptz, timestamptz, timestamptz, timestamptz, integer, integer, text
);

create or replace function public.sync_loan_repayment_record(
  p_id uuid,
  p_loan_id uuid,
  p_amount_minor bigint,
  p_unused_borrowed_minor bigint,
  p_other_funds_minor bigint,
  p_remark text,
  p_repaid_at timestamptz,
  p_created_at timestamptz,
  p_updated_at timestamptz,
  p_deleted_at timestamptz,
  p_version integer,
  p_expected_server_version integer,
  p_sync_write_token text
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid;
  v_loan_owner uuid;
  v_existing record;
  v_committed_version integer;
begin
  v_uid := auth.uid();
  if v_uid is null then
    raise exception 'Authentication required.';
  end if;

  perform set_config('evann.rpc_loan_sync', '1', true);

  select user_id
    into v_loan_owner
    from public.loans
   where id = p_loan_id
     for update;

  if not found then
    raise exception 'Referenced loan record does not exist.';
  end if;
  if v_loan_owner <> v_uid then
    raise exception 'Cross-user loan reference is not permitted.';
  end if;

  select *
    into v_existing
    from public.loan_repayments
   where id = p_id
     for update;

  if found then
    if v_existing.user_id <> v_uid then
      raise exception 'Cross-user repayment modification is not permitted.';
    end if;
    if v_existing.loan_id <> p_loan_id then
      raise exception 'Loan repayment parent loan reference cannot be reassigned.';
    end if;
    if p_expected_server_version is null or v_existing.version <> p_expected_server_version then
      raise exception 'Concurrency conflict: repayment % modified remotely (expected v%, server at v%).',
        p_id, coalesce(p_expected_server_version::text, 'none'), v_existing.version;
    end if;

    v_committed_version := greatest(p_version, v_existing.version + 1);

    update public.loan_repayments
       set amount_minor = p_amount_minor,
           unused_borrowed_minor = coalesce(p_unused_borrowed_minor, 0),
           other_funds_minor = coalesce(p_other_funds_minor, p_amount_minor - coalesce(p_unused_borrowed_minor, 0)),
           remark = coalesce(p_remark, ''),
           repaid_at = p_repaid_at,
           updated_at = p_updated_at,
           deleted_at = p_deleted_at,
           version = v_committed_version,
           sync_write_token = p_sync_write_token
     where id = p_id;
  else
    if p_expected_server_version is not null then
      raise exception 'Concurrency conflict: repayment % no longer exists on server.', p_id;
    end if;

    v_committed_version := greatest(1, p_version);

    begin
      insert into public.loan_repayments (
        id, user_id, loan_id, amount_minor, unused_borrowed_minor, other_funds_minor, remark,
        repaid_at, created_at, updated_at, deleted_at, version, sync_write_token
      ) values (
        p_id, v_uid, p_loan_id, p_amount_minor,
        coalesce(p_unused_borrowed_minor, 0),
        coalesce(p_other_funds_minor, p_amount_minor - coalesce(p_unused_borrowed_minor, 0)),
        coalesce(p_remark, ''),
        p_repaid_at, p_created_at, p_updated_at, p_deleted_at, v_committed_version, p_sync_write_token
      );
    exception
      when unique_violation then
        raise exception 'Concurrency conflict: repayment % was created concurrently.', p_id;
    end;
  end if;

  return v_committed_version;
end;
$$;

revoke all on function public.sync_loan_repayment_record(
  uuid, uuid, bigint, bigint, bigint, text, timestamptz, timestamptz, timestamptz, timestamptz, integer, integer, text
) from public, anon;

grant execute on function public.sync_loan_repayment_record(
  uuid, uuid, bigint, bigint, bigint, text, timestamptz, timestamptz, timestamptz, timestamptz, integer, integer, text
) to authenticated;

-- 8. Account Trade-In Management (v1.0.4)
do $$
declare
  v_cname text;
begin
  for v_cname in
    select c.conname
      from pg_constraint c
      join pg_class t on t.oid = c.conrelid
      join pg_namespace n on n.oid = t.relnamespace
     where n.nspname = 'public'
       and t.relname = 'codm_accounts'
       and c.contype = 'c'
       and (
         c.conname in (
           'codm_accounts_trade_type_check',
           'codm_accounts_status_check',
           'codm_accounts_purchase_amount_minor_check',
           'codm_accounts_purchase_amount_check',
           'codm_accounts_sold_fields_valid',
           'codm_accounts_resold_funding_valid',
           'codm_accounts_trade_identity_valid',
           'codm_accounts_estimated_value_check',
           'codm_accounts_carrying_borrowed_check'
         )
         or (
           pg_get_constraintdef(c.oid) like '%trade_type%'
           and pg_get_constraintdef(c.oid) not like '%selling_amount_minor%'
           and pg_get_constraintdef(c.oid) not like '%funding_source%'
         )
         or (
           pg_get_constraintdef(c.oid) like '%status%'
           and pg_get_constraintdef(c.oid) not like '%selling_amount_minor%'
         )
         or (
           pg_get_constraintdef(c.oid) like '%purchase_amount_minor%'
           and pg_get_constraintdef(c.oid) not like '%carrying_borrowed_minor%'
         )
       )
  loop
    execute format('alter table public.codm_accounts drop constraint if exists %I', v_cname);
  end loop;
end
$$;

alter table public.codm_accounts
  add column if not exists traded_at timestamptz null;

alter table public.codm_accounts
  add column if not exists trade_chain_id uuid null;

alter table public.codm_accounts
  add column if not exists source_trade_id uuid null;

alter table public.codm_accounts
  add column if not exists estimated_value_minor bigint null;

alter table public.codm_accounts
  add column if not exists carrying_borrowed_minor bigint not null default 0;

alter table public.codm_accounts
  add constraint codm_accounts_trade_type_check
  check (trade_type in ('purchased', 'resold', 'trade_in'));

alter table public.codm_accounts
  add constraint codm_accounts_purchase_amount_check
  check (purchase_amount_minor >= 0 and (trade_type = 'trade_in' or purchase_amount_minor > 0));

alter table public.codm_accounts
  add constraint codm_accounts_status_check
  check (status in ('unsold', 'sold', 'traded'));

alter table public.codm_accounts
  add constraint codm_accounts_estimated_value_check
  check (estimated_value_minor is null or estimated_value_minor >= 0);

alter table public.codm_accounts
  add constraint codm_accounts_carrying_borrowed_check
  check (carrying_borrowed_minor >= 0 and carrying_borrowed_minor <= purchase_amount_minor);

alter table public.codm_accounts
  add constraint codm_accounts_sold_fields_valid
  check (
    (
      trade_type in ('purchased', 'trade_in') and (
        (status = 'unsold' and selling_amount_minor is null and sold_at is null and traded_at is null)
        or
        (status = 'sold' and selling_amount_minor is not null and sold_at is not null and traded_at is null)
        or
        (status = 'traded' and selling_amount_minor is null and sold_at is null and traded_at is not null and trade_chain_id is not null)
      )
    )
    or
    (
      trade_type = 'resold'
      and status = 'sold'
      and selling_amount_minor is not null
      and sold_at is not null
      and traded_at is null
      and trade_chain_id is null
      and source_trade_id is null
    )
  );

alter table public.codm_accounts
  add constraint codm_accounts_trade_identity_valid
  check (
    (trade_type = 'trade_in' and source_trade_id is not null and trade_chain_id is not null)
    or
    (trade_type <> 'trade_in' and source_trade_id is null)
  );

alter table public.codm_accounts
  add constraint codm_accounts_resold_funding_valid
  check (trade_type <> 'resold' or (funding_source = 'personal' and carrying_borrowed_minor = 0));

create index if not exists idx_codm_accounts_trade_chain
  on public.codm_accounts (user_id, trade_chain_id)
  where trade_chain_id is not null;

create table if not exists public.account_trades (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  chain_id uuid not null,
  parent_trade_id uuid null references public.account_trades(id) on delete cascade,
  operation_id uuid not null,
  outgoing_account_id uuid not null references public.codm_accounts(id) on delete cascade,
  incoming_account_id uuid not null references public.codm_accounts(id) on delete cascade,
  trade_mode text not null check (trade_mode in ('receive_cash', 'pay_cash', 'direct_exchange')),
  outgoing_carrying_cost_minor bigint not null check (outgoing_carrying_cost_minor >= 0),
  cash_received_minor bigint not null default 0 check (cash_received_minor >= 0),
  cash_paid_minor bigint not null default 0 check (cash_paid_minor >= 0),
  incoming_carrying_cost_minor bigint not null check (incoming_carrying_cost_minor >= 0),
  realized_profit_minor bigint not null check (realized_profit_minor >= 0),
  extra_funding_source text not null default 'personal' check (extra_funding_source in ('personal', 'borrowed', 'mixed')),
  estimated_incoming_value_minor bigint null check (estimated_incoming_value_minor is null or estimated_incoming_value_minor >= 0),
  notes text not null default '',
  traded_at timestamptz not null,
  execution_payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz null,
  version integer not null default 1 check (version >= 1),
  sync_write_token text null,
  constraint account_trades_distinct_accounts check (outgoing_account_id <> incoming_account_id),
  constraint account_trades_mode_amounts_valid check (
    (trade_mode = 'receive_cash' and cash_received_minor > 0 and cash_paid_minor = 0 and extra_funding_source = 'personal')
    or
    (trade_mode = 'pay_cash' and cash_paid_minor > 0 and cash_received_minor = 0)
    or
    (trade_mode = 'direct_exchange' and cash_received_minor = 0 and cash_paid_minor = 0 and extra_funding_source = 'personal')
  ),
  constraint account_trades_cost_recovery_valid check (
    incoming_carrying_cost_minor = greatest(0, outgoing_carrying_cost_minor + cash_paid_minor - cash_received_minor)
    and
    realized_profit_minor = greatest(0, cash_received_minor - outgoing_carrying_cost_minor - cash_paid_minor)
  )
);

alter table public.account_trades
  add column if not exists parent_trade_id uuid null references public.account_trades(id) on delete cascade;

alter table public.account_trades
  add column if not exists execution_payload jsonb not null default '{}'::jsonb;

create index if not exists idx_account_trades_user_updated
  on public.account_trades (user_id, updated_at desc);

create index if not exists idx_account_trades_chain_time
  on public.account_trades (user_id, chain_id, traded_at asc);

create unique index if not exists uidx_account_trades_active_outgoing
  on public.account_trades (outgoing_account_id)
  where deleted_at is null;

create unique index if not exists uidx_account_trades_active_incoming
  on public.account_trades (incoming_account_id)
  where deleted_at is null;

create unique index if not exists uidx_account_trades_operation
  on public.account_trades (user_id, operation_id);

create unique index if not exists uidx_account_trades_unique_root_chain
  on public.account_trades (chain_id)
  where parent_trade_id is null;

alter table public.codm_accounts
  drop constraint if exists codm_accounts_source_trade_fkey;

alter table public.codm_accounts
  add constraint codm_accounts_source_trade_fkey
  foreign key (source_trade_id)
  references public.account_trades(id)
  on delete cascade
  deferrable initially deferred;

alter table public.account_funding_allocations
  add column if not exists trade_id uuid null references public.account_trades(id) on delete cascade;

create index if not exists idx_allocations_trade_active
  on public.account_funding_allocations (trade_id)
  where deleted_at is null and trade_id is not null;

alter table public.account_trades enable row level security;

revoke all on public.account_trades from public, anon, authenticated;
grant select on public.account_trades to authenticated;

drop policy if exists "account_trades_select_own" on public.account_trades;
create policy "account_trades_select_own"
  on public.account_trades for select
  using (auth.uid() = user_id);


-- 5. Update loan & allocation trigger guards to accept both v3: and v4: write tokens and trade-in extra cash
create or replace function public.guard_loan_write()
returns trigger
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_total_repaid bigint;
  v_total_repaid_unused bigint;
  v_total_allocated bigint;
  v_earliest_repayment timestamptz;
  v_earliest_purchase timestamptz;
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from auth.users u where u.id = old.user_id) then
      return old;
    end if;
    if current_setting('evann.rpc_loan_sync', true) is distinct from '1' then
      raise exception 'Loan records can only be modified via transactional sync RPCs.';
    end if;
    if old.deleted_at is null then
      raise exception 'Active loan records cannot be hard-deleted directly.';
    end if;
    return old;
  end if;

  if current_setting('evann.rpc_loan_sync', true) is distinct from '1' then
    raise exception 'Loan records can only be modified via transactional sync RPCs.';
  end if;

  if tg_op = 'INSERT' then
    if new.sync_write_token is null or (new.sync_write_token not like 'v3:%' and new.sync_write_token not like 'v4:%') then
      raise exception 'App update required to write loan records.';
    end if;
    return new;
  end if;

  if tg_op = 'UPDATE' then
    if new.sync_write_token is null
      or (new.sync_write_token not like 'v3:%' and new.sync_write_token not like 'v4:%')
      or new.sync_write_token is not distinct from old.sync_write_token
    then
      raise exception 'Outdated or duplicate write token for loan record.';
    end if;

    if new.version <= old.version then
      raise exception 'Concurrency conflict: stale loan version % (server at %).', new.version, old.version;
    end if;

    select coalesce(sum(amount_minor), 0),
           coalesce(sum(unused_borrowed_minor), 0),
           min(repaid_at)
      into v_total_repaid, v_total_repaid_unused, v_earliest_repayment
      from public.loan_repayments
     where loan_id = old.id
       and deleted_at is null;

    select coalesce(sum(a.amount_minor), 0), min(c.purchased_at)
      into v_total_allocated, v_earliest_purchase
      from public.account_funding_allocations a
      join public.codm_accounts c on c.id = a.account_id
     where a.loan_id = old.id
       and a.deleted_at is null
       and c.deleted_at is null;

    if new.deleted_at is not null then
      if v_total_repaid > 0 or v_total_allocated > 0 then
        raise exception 'Cannot delete loan while active repayments or account funding allocations exist.';
      end if;
    else
      if new.principal_amount_minor < v_total_repaid then
        raise exception 'Loan principal cannot be less than total repaid amount (%).', v_total_repaid;
      end if;
      if new.principal_amount_minor < (v_total_allocated + v_total_repaid_unused) then
        raise exception 'Loan principal cannot be less than allocated funding plus unused borrowed repayments (%).',
          (v_total_allocated + v_total_repaid_unused);
      end if;
      if v_earliest_repayment is not null and new.borrowed_at > v_earliest_repayment then
        raise exception 'Loan borrowed date cannot be after an existing repayment (%).', v_earliest_repayment;
      end if;
      if v_earliest_purchase is not null and new.borrowed_at > v_earliest_purchase then
        raise exception 'Loan borrowed date cannot be after a funded account purchase or trade (%).', v_earliest_purchase;
      end if;
    end if;
    return new;
  end if;

  return new;
end;
$$;

create or replace function public.guard_loan_repayment_write()
returns trigger
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_loan record;
  v_other_repaid bigint;
  v_other_repaid_unused bigint;
  v_total_allocated bigint;
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from auth.users u where u.id = old.user_id) then
      return old;
    end if;
    if current_setting('evann.rpc_loan_sync', true) is distinct from '1' then
      raise exception 'Loan repayment records can only be modified via transactional sync RPCs.';
    end if;
    if old.deleted_at is null then
      raise exception 'Active loan repayment records cannot be hard-deleted directly.';
    end if;
    return old;
  end if;

  if current_setting('evann.rpc_loan_sync', true) is distinct from '1' then
    raise exception 'Loan repayment records can only be modified via transactional sync RPCs.';
  end if;

  if tg_op = 'INSERT' then
    if new.sync_write_token is null or (new.sync_write_token not like 'v3:%' and new.sync_write_token not like 'v4:%') then
      raise exception 'App update required to write loan repayment records.';
    end if;
  elsif tg_op = 'UPDATE' then
    if new.loan_id is distinct from old.loan_id then
      raise exception 'Loan repayment parent loan reference cannot be reassigned.';
    end if;
    if new.sync_write_token is null
      or (new.sync_write_token not like 'v3:%' and new.sync_write_token not like 'v4:%')
      or new.sync_write_token is not distinct from old.sync_write_token
    then
      raise exception 'Outdated or duplicate write token for loan repayment record.';
    end if;
    if new.version <= old.version then
      raise exception 'Concurrency conflict: stale repayment version % (server at %).', new.version, old.version;
    end if;
  end if;

  if new.unused_borrowed_minor < 0
    or new.other_funds_minor < 0
    or (new.unused_borrowed_minor + new.other_funds_minor) <> new.amount_minor
  then
    raise exception 'Repayment funding split (% unused + % other) must equal repayment amount (%).',
      new.unused_borrowed_minor, new.other_funds_minor, new.amount_minor;
  end if;

  select user_id, principal_amount_minor, borrowed_at, deleted_at
    into v_loan
    from public.loans
   where id = new.loan_id
     for update;

  if not found then
    raise exception 'Referenced loan record does not exist.';
  end if;

  if v_loan.user_id <> new.user_id then
    raise exception 'Cross-user loan reference is not permitted.';
  end if;

  if new.deleted_at is null then
    if v_loan.deleted_at is not null then
      raise exception 'Cannot record repayment for a deleted loan.';
    end if;

    if new.repaid_at < v_loan.borrowed_at then
      raise exception 'Repayment date cannot precede the loan borrowed date.';
    end if;

    select coalesce(sum(amount_minor), 0),
           coalesce(sum(unused_borrowed_minor), 0)
      into v_other_repaid, v_other_repaid_unused
      from public.loan_repayments
     where loan_id = new.loan_id
       and deleted_at is null
       and id <> new.id;

    if v_other_repaid + new.amount_minor > v_loan.principal_amount_minor then
      raise exception 'Repayment exceeds remaining outstanding loan balance.';
    end if;

    select coalesce(sum(a.amount_minor), 0)
      into v_total_allocated
      from public.account_funding_allocations a
      join public.codm_accounts c on c.id = a.account_id
     where a.loan_id = new.loan_id
       and a.deleted_at is null
       and c.deleted_at is null;

    if v_total_allocated + v_other_repaid_unused + new.unused_borrowed_minor > v_loan.principal_amount_minor then
      raise exception 'Unused borrowed funds repayment (%) exceeds remaining unused loan funds (%).',
        new.unused_borrowed_minor,
        greatest(0, v_loan.principal_amount_minor - v_total_allocated - v_other_repaid_unused);
    end if;
  end if;

  return new;
end;
$$;

create or replace function public.guard_account_funding_allocation_write()
returns trigger
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_loan record;
  v_account record;
  v_trade record;
  v_other_loan_alloc bigint;
  v_total_repaid_unused bigint;
  v_available_before bigint;
  v_other_account_alloc bigint;
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from auth.users u where u.id = old.user_id) then
      return old;
    end if;
    if current_setting('evann.rpc_account_sync', true) is distinct from '1' then
      raise exception 'Account funding allocations can only be modified via transactional sync RPCs.';
    end if;
    if old.deleted_at is null then
      raise exception 'Active funding allocation records cannot be hard-deleted directly.';
    end if;
    return old;
  end if;

  if current_setting('evann.rpc_account_sync', true) is distinct from '1' then
    raise exception 'Account funding allocations can only be modified via transactional sync RPCs.';
  end if;

  if tg_op = 'INSERT' then
    if new.sync_write_token is null or (new.sync_write_token not like 'v3:%' and new.sync_write_token not like 'v4:%') then
      raise exception 'App update required to write account funding allocations.';
    end if;
    if new.trade_id is not null and new.sync_write_token not like 'v4:%' then
      raise exception 'App update required to write trade funding allocations.';
    end if;
  elsif tg_op = 'UPDATE' then
    if new.account_id is distinct from old.account_id
      or new.loan_id is distinct from old.loan_id
      or new.trade_id is distinct from old.trade_id
    then
      raise exception 'Funding allocation parent references cannot be reassigned.';
    end if;
    if new.sync_write_token is null
      or (new.sync_write_token not like 'v3:%' and new.sync_write_token not like 'v4:%')
      or new.sync_write_token is not distinct from old.sync_write_token
    then
      raise exception 'Outdated or duplicate write token for account funding allocation.';
    end if;
    if new.version <= old.version then
      raise exception 'Concurrency conflict: stale allocation version % (server at %).', new.version, old.version;
    end if;
  end if;

  select user_id, principal_amount_minor, borrowed_at, deleted_at
    into v_loan
    from public.loans
   where id = new.loan_id
     for update;

  if not found then
    raise exception 'Referenced loan record does not exist.';
  end if;

  if v_loan.user_id <> new.user_id then
    raise exception 'Cross-user loan reference is not permitted.';
  end if;

  select user_id, trade_type, status, source_trade_id, purchase_amount_minor, purchased_at, deleted_at
    into v_account
    from public.codm_accounts
   where id = new.account_id
     for update;

  if not found then
    raise exception 'Referenced CODM account record does not exist.';
  end if;

  if v_account.user_id <> new.user_id then
    raise exception 'Cross-user account reference is not permitted.';
  end if;

  if new.deleted_at is null then
    if v_loan.deleted_at is not null then
      raise exception 'Cannot allocate funding from a deleted loan.';
    end if;
    if v_account.deleted_at is not null then
      raise exception 'Cannot allocate loan funding to a deleted account.';
    end if;
    if v_account.trade_type = 'resold' then
      raise exception 'Reselling records cannot be funded with loan allocations.';
    end if;

    if v_account.trade_type = 'purchased' then
      if new.trade_id is not null then
        raise exception 'Direct purchase allocations cannot reference a trade record.';
      end if;
      if v_account.purchased_at < v_loan.borrowed_at then
        raise exception 'Funded purchase date cannot precede the associated loan borrowed date.';
      end if;
    elsif v_account.trade_type = 'trade_in' then
      if new.trade_id is null or new.trade_id <> v_account.source_trade_id then
        raise exception 'Trade-in funding allocations must reference the account source trade.';
      end if;
      select id, user_id, trade_mode, cash_paid_minor, traded_at, deleted_at
        into v_trade
        from public.account_trades
       where id = new.trade_id
         for update;
      if not found or v_trade.user_id <> new.user_id or v_trade.deleted_at is not null then
        raise exception 'Referenced trade record does not exist or is deleted.';
      end if;
      if v_trade.trade_mode <> 'pay_cash' or v_trade.cash_paid_minor <= 0 then
        raise exception 'Loan allocations for a trade-in require extra cash paid.';
      end if;
      if v_trade.traded_at < v_loan.borrowed_at then
        raise exception 'Trade date cannot precede the associated loan borrowed date.';
      end if;
    end if;

    select coalesce(sum(amount_minor), 0)
      into v_other_loan_alloc
      from public.account_funding_allocations
     where loan_id = new.loan_id
       and deleted_at is null
       and id <> new.id;

    select coalesce(sum(unused_borrowed_minor), 0)
      into v_total_repaid_unused
      from public.loan_repayments
     where loan_id = new.loan_id
       and deleted_at is null;

    v_available_before := greatest(
      0,
      v_loan.principal_amount_minor - v_other_loan_alloc - v_total_repaid_unused
    );

    if new.amount_minor > v_available_before then
      raise exception 'Allocation (%) exceeds remaining unused loan funds (%). Allocated or unused-returned funds cannot be reused.',
        new.amount_minor, v_available_before;
    end if;

    select coalesce(sum(amount_minor), 0)
      into v_other_account_alloc
      from public.account_funding_allocations
     where account_id = new.account_id
       and deleted_at is null
       and id <> new.id;

    if v_account.trade_type = 'purchased' then
      if v_other_account_alloc + new.amount_minor > v_account.purchase_amount_minor then
        raise exception 'Total loan allocations cannot exceed account purchase price.';
      end if;
    elsif v_account.trade_type = 'trade_in' then
      if v_other_account_alloc + new.amount_minor > v_trade.cash_paid_minor then
        raise exception 'Total trade loan allocations cannot exceed additional cash paid during trade.';
      end if;
    end if;
  end if;

  return new;
end;
$$;

-- 6. Guard trigger for account_trades (RPC-only, cycle-free, immutable refs, downstream chain lock)
create or replace function public.guard_account_trade_write()
returns trigger
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_out_acc record;
  v_in_acc record;
  v_parent_trade record;
  v_has_cycle boolean := false;
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from auth.users u where u.id = old.user_id) then
      return old;
    end if;
    if current_setting('evann.rpc_account_sync', true) is distinct from '1' then
      raise exception 'Account trades can only be modified via transactional sync RPCs.';
    end if;
    if old.deleted_at is null then
      raise exception 'Active account trade records cannot be hard-deleted directly.';
    end if;
    return old;
  end if;

  if current_setting('evann.rpc_account_sync', true) is distinct from '1' then
    raise exception 'Account trades can only be modified via transactional sync RPCs.';
  end if;

  if tg_op = 'INSERT' then
    if new.sync_write_token is null or new.sync_write_token not like 'v4:%' then
      raise exception 'App update required to write account trades.';
    end if;
  elsif tg_op = 'UPDATE' then
    if new.chain_id is distinct from old.chain_id
      or new.parent_trade_id is distinct from old.parent_trade_id
      or new.operation_id is distinct from old.operation_id
      or new.outgoing_account_id is distinct from old.outgoing_account_id
      or new.incoming_account_id is distinct from old.incoming_account_id
      or new.trade_mode is distinct from old.trade_mode
      or new.outgoing_carrying_cost_minor is distinct from old.outgoing_carrying_cost_minor
      or new.cash_received_minor is distinct from old.cash_received_minor
      or new.cash_paid_minor is distinct from old.cash_paid_minor
      or new.incoming_carrying_cost_minor is distinct from old.incoming_carrying_cost_minor
      or new.realized_profit_minor is distinct from old.realized_profit_minor
      or new.extra_funding_source is distinct from old.extra_funding_source
      or new.traded_at is distinct from old.traded_at
      or new.execution_payload is distinct from old.execution_payload
    then
      raise exception 'Historical trade financial figures and linked accounts are immutable. Undo the last trade instead.';
    end if;

    if old.deleted_at is not null and new.deleted_at is null then
      raise exception 'Undone account trades cannot be reactivated.';
    end if;

    if new.sync_write_token is null
      or new.sync_write_token not like 'v4:%'
      or new.sync_write_token is not distinct from old.sync_write_token
    then
      raise exception 'Outdated or duplicate write token for account trade.';
    end if;

    if new.version <= old.version then
      raise exception 'Concurrency conflict: stale trade version % (server at %).', new.version, old.version;
    end if;

    -- Prevent undoing an intermediate trade whose incoming account has already been sold or traded further
    if old.deleted_at is null and new.deleted_at is not null then
      if exists (
        select 1
          from public.account_trades downstream
         where downstream.outgoing_account_id = old.incoming_account_id
           and downstream.deleted_at is null
           and downstream.id <> old.id
      ) then
        raise exception 'Cannot undo intermediate trade while a downstream trade exists.';
      end if;

      select status, deleted_at
        into v_in_acc
        from public.codm_accounts
       where id = old.incoming_account_id;

      if found and v_in_acc.status = 'sold' and v_in_acc.deleted_at is null then
        raise exception 'Cannot undo trade because the received trade-in account has already been sold.';
      end if;
    end if;

    return new;
  end if;

  -- Validate outgoing & incoming account records + chain lineage for active INSERT
  if new.deleted_at is null then
    select id, user_id, trade_type, status, purchased_at, trade_chain_id, source_trade_id, deleted_at
      into v_out_acc
      from public.codm_accounts
     where id = new.outgoing_account_id;

    if not found or v_out_acc.user_id <> new.user_id or v_out_acc.deleted_at is not null then
      raise exception 'Outgoing account does not exist or belongs to another user.';
    end if;
    if v_out_acc.trade_type = 'resold' then
      raise exception 'Resold accounts cannot be traded.';
    end if;
    if new.traded_at < v_out_acc.purchased_at then
      raise exception 'Trade date cannot precede outgoing account acquisition date.';
    end if;

    if v_out_acc.trade_type = 'purchased' then
      if new.parent_trade_id is not null then
        raise exception 'Root account trade cannot specify a parent trade.';
      end if;
      if exists (
        select 1
          from public.account_trades t
         where t.chain_id = new.chain_id
           and t.id <> new.id
      ) or exists (
        select 1
          from public.codm_accounts c
         where c.trade_chain_id = new.chain_id
           and c.id <> new.outgoing_account_id
           and c.id <> new.incoming_account_id
      ) then
        raise exception 'Duplicate trade chain identity: root chain % is already in use.', new.chain_id;
      end if;
    elsif v_out_acc.trade_type = 'trade_in' then
      if new.parent_trade_id is distinct from v_out_acc.source_trade_id then
        raise exception 'Downstream trade parent_trade_id must match outgoing account source trade.';
      end if;
      select id, chain_id, incoming_account_id, deleted_at
        into v_parent_trade
        from public.account_trades
       where id = v_out_acc.source_trade_id;
      if not found
        or v_parent_trade.deleted_at is not null
        or v_parent_trade.incoming_account_id <> v_out_acc.id
        or new.chain_id <> v_parent_trade.chain_id
        or v_out_acc.trade_chain_id is distinct from new.chain_id
      then
        raise exception 'Downstream trade must inherit its legitimate parent chain identity.';
      end if;
    end if;

    select id, user_id, trade_type, deleted_at
      into v_in_acc
      from public.codm_accounts
     where id = new.incoming_account_id;

    if not found or v_in_acc.user_id <> new.user_id or v_in_acc.deleted_at is not null then
      raise exception 'Incoming trade-in account does not exist or belongs to another user.';
    end if;
    if v_in_acc.trade_type <> 'trade_in' then
      raise exception 'Incoming account of a trade must have trade_type = trade_in.';
    end if;

    -- Prevent cycles by walking backward through active trades from new.outgoing_account_id
    with recursive chain_ancestors(account_id) as (
      select new.outgoing_account_id
      union
      select t.outgoing_account_id
        from public.account_trades t
        join chain_ancestors ca on t.incoming_account_id = ca.account_id
       where t.deleted_at is null
         and t.id <> new.id
    )
    select exists(select 1 from chain_ancestors where account_id = new.incoming_account_id)
      into v_has_cycle;

    if v_has_cycle then
      raise exception 'Circular account trade chain detected.';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_guard_account_trade_write on public.account_trades;
create trigger trg_guard_account_trade_write
  before insert or update or delete on public.account_trades
  for each row
  execute function public.guard_account_trade_write();

-- 7. Update codm_accounts guard trigger for v4 trade_in / traded records
create or replace function public.guard_codm_account_trade_type()
returns trigger
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_alloc_total bigint;
  v_alloc_count integer;
  v_latest_loan_borrowed timestamptz;
begin
  if tg_op = 'INSERT' then
    if new.trade_type = 'resold' then
      if new.sync_write_token is null
        or (new.sync_write_token not like 'v2:%' and new.sync_write_token not like 'v3:%' and new.sync_write_token not like 'v4:%')
      then
        raise exception 'App update required to write reselling records.';
      end if;
    end if;

    if new.trade_type = 'trade_in'
      or new.status = 'traded'
      or new.trade_chain_id is not null
      or new.source_trade_id is not null
    then
      if current_setting('evann.rpc_account_sync', true) is distinct from '1' then
        raise exception 'Trade accounts must be synchronized via transactional sync RPC.';
      end if;
      if new.sync_write_token is null or new.sync_write_token not like 'v4:%' then
        raise exception 'App update required to write account trade records.';
      end if;
    end if;

    if new.funding_source in ('borrowed', 'mixed') then
      if current_setting('evann.rpc_account_sync', true) is distinct from '1' then
        raise exception 'Loan-funded accounts must be synchronized via transactional sync RPC.';
      end if;
      if new.sync_write_token is null
        or (new.sync_write_token not like 'v3:%' and new.sync_write_token not like 'v4:%')
      then
        raise exception 'App update required to write loan-funded account records.';
      end if;
    end if;

    return new;
  end if;

  if tg_op = 'UPDATE' then
    select coalesce(sum(a.amount_minor), 0), count(*), max(l.borrowed_at)
      into v_alloc_total, v_alloc_count, v_latest_loan_borrowed
      from public.account_funding_allocations a
      join public.loans l on l.id = a.loan_id
     where a.account_id = old.id
       and a.deleted_at is null
       and l.deleted_at is null;

    if old.trade_type = 'resold' then
      if new.trade_type <> 'resold' then
        raise exception 'Cannot downgrade a resold account record to purchased.';
      end if;
      if new.status <> 'sold' then
        raise exception 'Resold account records cannot be reverted to unsold inventory.';
      end if;
      if new.sync_write_token is null
        or (new.sync_write_token not like 'v2:%' and new.sync_write_token not like 'v3:%' and new.sync_write_token not like 'v4:%')
        or new.sync_write_token is not distinct from old.sync_write_token
      then
        raise exception 'Outdated app version cannot modify reselling records. Please update Évann Finance.';
      end if;
    elsif new.trade_type = 'resold' then
      if v_alloc_count > 0
        or old.funding_source <> 'personal'
        or old.trade_type = 'trade_in'
        or old.status = 'traded'
      then
        raise exception 'Loan-funded or trade accounts cannot be converted to reselling records.';
      end if;
      if new.sync_write_token is null
        or (new.sync_write_token not like 'v2:%' and new.sync_write_token not like 'v3:%' and new.sync_write_token not like 'v4:%')
        or new.sync_write_token is not distinct from old.sync_write_token
      then
        raise exception 'App update required to convert record to reselling.';
      end if;
    end if;

    if old.trade_type = 'trade_in'
      or new.trade_type = 'trade_in'
      or old.status = 'traded'
      or new.status = 'traded'
      or old.trade_chain_id is not null
      or new.trade_chain_id is not null
      or old.source_trade_id is not null
      or new.source_trade_id is not null
    then
      if current_setting('evann.rpc_account_sync', true) is distinct from '1' then
        raise exception 'Trade and trade-in accounts must be modified via transactional sync RPC.';
      end if;
      if new.sync_write_token is null
        or new.sync_write_token not like 'v4:%'
        or new.sync_write_token is not distinct from old.sync_write_token
      then
        raise exception 'Outdated app version cannot modify trade or trade-in account records. Please update Évann Finance to v1.0.4.';
      end if;
      if new.version <= old.version then
        raise exception 'Concurrency conflict: stale account version % (server at %).', new.version, old.version;
      end if;
      if old.trade_type = 'trade_in' then
        if new.trade_type <> 'trade_in'
          or new.source_trade_id is distinct from old.source_trade_id
          or new.trade_chain_id is distinct from old.trade_chain_id
          or new.purchase_amount_minor <> old.purchase_amount_minor
          or new.purchased_at <> old.purchased_at
          or new.funding_source <> old.funding_source
          or new.carrying_borrowed_minor <> old.carrying_borrowed_minor
        then
          raise exception 'Trade-in carrying cost, date, and capital attribution are immutable.';
        end if;
      end if;
      if old.status = 'traded' and new.status = 'traded' then
        if new.deleted_at is not null
          or new.purchase_amount_minor <> old.purchase_amount_minor
          or new.purchased_at <> old.purchased_at
          or new.funding_source <> old.funding_source
          or new.carrying_borrowed_minor <> old.carrying_borrowed_minor
        then
          raise exception 'Traded account historical acquisition details cannot be modified while an active trade exists.';
        end if;
      end if;
    end if;

    if old.funding_source in ('borrowed', 'mixed')
      or new.funding_source in ('borrowed', 'mixed')
      or v_alloc_count > 0
    then
      if current_setting('evann.rpc_account_sync', true) is distinct from '1' then
        raise exception 'Loan-funded accounts must be modified via transactional sync RPC.';
      end if;

      if new.sync_write_token is null
        or (new.sync_write_token not like 'v3:%' and new.sync_write_token not like 'v4:%')
        or new.sync_write_token is not distinct from old.sync_write_token
      then
        raise exception 'Outdated app version cannot modify loan-funded account records. Please update Évann Finance.';
      end if;

      if new.version <= old.version then
        raise exception 'Concurrency conflict: stale account version % (server at %).', new.version, old.version;
      end if;

      if new.deleted_at is null and old.trade_type = 'purchased' then
        if new.purchase_amount_minor < v_alloc_total then
          raise exception 'Purchase amount cannot be less than allocated loan funding (%).', v_alloc_total;
        end if;
        if v_latest_loan_borrowed is not null and new.purchased_at < v_latest_loan_borrowed then
          raise exception 'Account purchase date cannot precede associated loan borrowed date (%).', v_latest_loan_borrowed;
        end if;
      end if;
    end if;

    return new;
  end if;

  if tg_op = 'DELETE' then
    if not exists (select 1 from auth.users u where u.id = old.user_id) then
      return old;
    end if;

    select count(*)
      into v_alloc_count
      from public.account_funding_allocations
     where account_id = old.id
       and deleted_at is null;

    if old.trade_type = 'resold' and old.deleted_at is null then
      raise exception 'Active reselling records cannot be hard-deleted directly.';
    end if;

    if (old.trade_type = 'trade_in' or old.status = 'traded') and old.deleted_at is null then
      raise exception 'Active trade or trade-in accounts cannot be hard-deleted directly.';
    end if;

    if old.funding_source in ('borrowed', 'mixed') or v_alloc_count > 0 or old.trade_type = 'trade_in' or old.status = 'traded' then
      if old.deleted_at is null then
        raise exception 'Active loan-funded or traded accounts cannot be hard-deleted directly.';
      end if;
      if current_setting('evann.rpc_account_sync', true) is distinct from '1' then
        raise exception 'Protected accounts can only be removed via transactional sync RPC.';
      end if;
    end if;

    return old;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_guard_codm_account_trade_type on public.codm_accounts;
create trigger trg_guard_codm_account_trade_type
  before insert or update or delete on public.codm_accounts
  for each row
  execute function public.guard_codm_account_trade_type();

-- 8. Commit-time DEFERRABLE constraint trigger enforcing funding + trade chain consistency atomically
create or replace function public.assert_account_funding_consistency()
returns trigger
language plpgsql
as $$
declare
  v_account_ids uuid[];
  v_account_id uuid;
  v_acc record;
  v_trade record;
  v_out_acc record;
  v_in_acc record;
  v_alloc_total bigint;
  v_alloc_count integer;
  v_trade_extra_alloc bigint;
  v_trade_extra_count integer;
  v_expected_incoming bigint;
  v_expected_realized bigint;
  v_out_personal bigint;
  v_extra_personal bigint;
  v_personal_after bigint;
  v_expected_borrowed bigint;
begin
  if tg_table_name = 'account_trades' then
    if tg_op <> 'DELETE' then
      select * into v_trade from public.account_trades where id = new.id;
      if found and v_trade.deleted_at is null then
        select * into v_out_acc from public.codm_accounts where id = v_trade.outgoing_account_id;
        select * into v_in_acc from public.codm_accounts where id = v_trade.incoming_account_id;

        if v_out_acc.id is null or v_out_acc.deleted_at is not null then
          raise exception 'Active trade requires a non-deleted outgoing account.';
        end if;
        if v_in_acc.id is null or v_in_acc.deleted_at is not null then
          raise exception 'Active trade requires a non-deleted incoming account.';
        end if;
        if v_out_acc.status <> 'traded' or v_out_acc.traded_at <> v_trade.traded_at or v_out_acc.trade_chain_id <> v_trade.chain_id then
          raise exception 'Outgoing account state does not match active trade record.';
        end if;
        if v_out_acc.trade_type = 'purchased' and v_trade.parent_trade_id is not null then
          raise exception 'Root account trade cannot reference a parent trade.';
        end if;
        if v_out_acc.trade_type = 'trade_in' and v_trade.parent_trade_id is distinct from v_out_acc.source_trade_id then
          raise exception 'Downstream trade parent_trade_id mismatch.';
        end if;
        if v_out_acc.purchase_amount_minor <> v_trade.outgoing_carrying_cost_minor then
          raise exception 'Outgoing account carrying cost does not match trade snapshot.';
        end if;
        if v_in_acc.trade_type <> 'trade_in'
          or v_in_acc.source_trade_id <> v_trade.id
          or v_in_acc.trade_chain_id <> v_trade.chain_id
          or v_in_acc.purchased_at <> v_trade.traded_at
          or v_in_acc.purchase_amount_minor <> v_trade.incoming_carrying_cost_minor
        then
          raise exception 'Incoming trade-in account does not match active trade record.';
        end if;

        select coalesce(sum(amount_minor), 0), count(*)
          into v_trade_extra_alloc, v_trade_extra_count
          from public.account_funding_allocations
         where trade_id = v_trade.id
           and deleted_at is null;

        if exists (
          select 1
            from public.account_funding_allocations
           where trade_id = v_trade.id
             and deleted_at is null
             and account_id <> v_trade.incoming_account_id
        ) then
          raise exception 'Trade funding allocations must attach to the incoming trade-in account.';
        end if;

        if v_trade.extra_funding_source = 'personal' and (v_trade_extra_count > 0 or v_trade_extra_alloc <> 0) then
          raise exception 'Personal-funded trade cash cannot have borrowed allocations.';
        elsif v_trade.extra_funding_source = 'borrowed' and (v_trade_extra_count = 0 or v_trade_extra_alloc <> v_trade.cash_paid_minor) then
          raise exception 'Borrowed trade cash allocations must equal total cash paid.';
        elsif v_trade.extra_funding_source = 'mixed' and (v_trade_extra_count = 0 or v_trade_extra_alloc <= 0 or v_trade_extra_alloc >= v_trade.cash_paid_minor) then
          raise exception 'Mixed trade cash allocations must be strictly between 0 and total cash paid.';
        end if;

        v_expected_incoming := greatest(0, v_out_acc.purchase_amount_minor + v_trade.cash_paid_minor - v_trade.cash_received_minor);
        v_expected_realized := greatest(0, v_trade.cash_received_minor - v_out_acc.purchase_amount_minor - v_trade.cash_paid_minor);
        v_out_personal := greatest(0, v_out_acc.purchase_amount_minor - v_out_acc.carrying_borrowed_minor);
        v_extra_personal := greatest(0, v_trade.cash_paid_minor - v_trade_extra_alloc);
        v_personal_after := greatest(0, v_out_personal + v_extra_personal - v_trade.cash_received_minor);
        v_expected_borrowed := greatest(0, v_expected_incoming - v_personal_after);

        if v_trade.incoming_carrying_cost_minor <> v_expected_incoming
          or v_trade.realized_profit_minor <> v_expected_realized
          or v_in_acc.carrying_borrowed_minor <> v_expected_borrowed
        then
          raise exception 'Trade cost recovery or Personal-First loan attribution mismatch.';
        end if;
      end if;
    end if;

    if tg_op = 'INSERT' then
      v_account_ids := array[new.outgoing_account_id, new.incoming_account_id];
    elsif tg_op = 'DELETE' then
      v_account_ids := array[old.outgoing_account_id, old.incoming_account_id];
    else
      v_account_ids := array[new.outgoing_account_id, new.incoming_account_id, old.outgoing_account_id, old.incoming_account_id];
    end if;
  elsif tg_table_name = 'codm_accounts' then
    if tg_op = 'DELETE' then
      v_account_ids := array[old.id];
    else
      v_account_ids := array[new.id];
    end if;
  else
    if tg_op = 'INSERT' then
      v_account_ids := array[new.account_id];
    elsif tg_op = 'DELETE' then
      v_account_ids := array[old.account_id];
    elsif old.account_id <> new.account_id then
      v_account_ids := array[old.account_id, new.account_id];
    else
      v_account_ids := array[new.account_id];
    end if;
  end if;

  foreach v_account_id in array v_account_ids
  loop
    if v_account_id is null then
      continue;
    end if;

    select *
      into v_acc
      from public.codm_accounts
     where id = v_account_id;

    if not found then
      continue;
    end if;

    select coalesce(sum(amount_minor), 0), count(*)
      into v_alloc_total, v_alloc_count
      from public.account_funding_allocations
     where account_id = v_account_id
       and deleted_at is null;

    if v_acc.deleted_at is not null then
      if v_alloc_count > 0 then
        raise exception 'Deleted accounts cannot retain active funding allocations.';
      end if;
      if exists (
        select 1
          from public.account_trades t
         where (t.outgoing_account_id = v_account_id or t.incoming_account_id = v_account_id)
           and t.deleted_at is null
      ) then
        raise exception 'Cannot delete an account linked to an active trade.';
      end if;
      continue;
    end if;

    if v_acc.status = 'traded' then
      if not exists (
        select 1
          from public.account_trades t
         where t.outgoing_account_id = v_account_id
           and t.deleted_at is null
      ) then
        raise exception 'Account marked traded must have an active outgoing trade record.';
      end if;
    else
      if exists (
        select 1
          from public.account_trades t
         where t.outgoing_account_id = v_account_id
           and t.deleted_at is null
      ) then
        raise exception 'Account with an active outgoing trade must remain in traded status.';
      end if;
    end if;

    if v_acc.trade_type = 'resold' then
      if v_acc.funding_source <> 'personal' or v_alloc_count > 0 or v_acc.carrying_borrowed_minor <> 0 then
        raise exception 'Resold accounts cannot use loan funding allocations.';
      end if;
      continue;
    end if;

    if v_acc.trade_type = 'trade_in' then
      select *
        into v_trade
        from public.account_trades
       where id = v_acc.source_trade_id
         and deleted_at is null;

      if not found or v_trade.incoming_account_id <> v_account_id then
        raise exception 'Active trade-in account must reference an active source trade.';
      end if;

      if exists (
        select 1
          from public.account_funding_allocations
         where account_id = v_account_id
           and deleted_at is null
           and trade_id is distinct from v_acc.source_trade_id
      ) then
        raise exception 'Trade-in accounts cannot carry allocations unrelated to their source trade.';
      end if;

      if v_acc.purchase_amount_minor = 0 or v_acc.carrying_borrowed_minor = 0 then
        if v_acc.funding_source <> 'personal' then
          raise exception 'Trade-in account with zero borrowed exposure must use personal funding_source.';
        end if;
      elsif v_acc.carrying_borrowed_minor = v_acc.purchase_amount_minor then
        if v_acc.funding_source <> 'borrowed' then
          raise exception 'Trade-in account fully backed by borrowed exposure must use borrowed funding_source.';
        end if;
      else
        if v_acc.funding_source <> 'mixed' then
          raise exception 'Trade-in account with partial borrowed exposure must use mixed funding_source.';
        end if;
      end if;

      continue;
    end if;

    -- Regular 'purchased' account checks
    if v_acc.carrying_borrowed_minor <> v_alloc_total then
      raise exception 'Purchased account borrowed exposure (%) must equal active loan allocations (%).',
        v_acc.carrying_borrowed_minor, v_alloc_total;
    end if;

    if v_acc.funding_source = 'personal' then
      if v_alloc_count > 0 or v_alloc_total <> 0 then
        raise exception 'Personal funding accounts must have zero borrowed allocations.';
      end if;
    elsif v_acc.funding_source = 'borrowed' then
      if v_alloc_count = 0 or v_alloc_total <> v_acc.purchase_amount_minor then
        raise exception 'Borrowed funding allocations (%) must equal full purchase price (%).',
          v_alloc_total, v_acc.purchase_amount_minor;
      end if;
    elsif v_acc.funding_source = 'mixed' then
      if v_alloc_count = 0 or v_alloc_total <= 0 or v_alloc_total >= v_acc.purchase_amount_minor then
        raise exception 'Mixed funding allocations (%) must be greater than zero and less than purchase price (%).',
          v_alloc_total, v_acc.purchase_amount_minor;
      end if;
    end if;
  end loop;

  return null;
end;
$$;

drop trigger if exists trg_assert_account_trade_commit on public.account_trades;
create constraint trigger trg_assert_account_trade_commit
  after insert or update or delete on public.account_trades
  deferrable initially deferred
  for each row
  execute function public.assert_account_funding_consistency();

-- 9. Update sync_account_with_allocations for v1.0.4 fields & trade protection
drop function if exists public.sync_account_with_allocations(
  uuid, text, text, text, bigint, timestamptz, text, bigint, timestamptz,
  timestamptz, timestamptz, timestamptz, integer, integer, text, jsonb
);

create or replace function public.sync_account_with_allocations(
  p_id uuid,
  p_trade_type text,
  p_funding_source text,
  p_remark text,
  p_purchase_amount_minor bigint,
  p_purchased_at timestamptz,
  p_status text,
  p_selling_amount_minor bigint,
  p_sold_at timestamptz,
  p_created_at timestamptz,
  p_updated_at timestamptz,
  p_deleted_at timestamptz,
  p_version integer,
  p_expected_server_version integer,
  p_sync_write_token text,
  p_allocations jsonb default '[]'::jsonb,
  p_carrying_borrowed_minor bigint default null,
  p_estimated_value_minor bigint default null
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid;
  v_existing record;
  v_committed_version integer;
  v_elem jsonb;
  v_alloc_id uuid;
  v_loan_id uuid;
  v_amount_minor bigint;
  v_alloc_created_at timestamptz;
  v_alloc_updated_at timestamptz;
  v_alloc_version integer;
  v_existing_alloc record;
  v_desired_loan_ids uuid[] := '{}'::uuid[];
  v_locked_loan_ids uuid[] := '{}'::uuid[];
  v_lock_loan_id uuid;
  v_loan_owner uuid;
  v_total_alloc_minor bigint := 0;
  v_internal_token text;
begin
  v_uid := auth.uid();
  if v_uid is null then
    raise exception 'Authentication required.';
  end if;

  perform set_config('evann.rpc_account_sync', '1', true);

  if p_sync_write_token is null
    or (p_sync_write_token not like 'v3:%' and p_sync_write_token not like 'v4:%')
  then
    raise exception 'App update required for transactional account sync.';
  end if;

  v_internal_token := case
    when p_sync_write_token like 'v4:%' then 'v4:' || gen_random_uuid()::text
    else 'v3:' || gen_random_uuid()::text
  end;

  if jsonb_typeof(coalesce(p_allocations, '[]'::jsonb)) <> 'array' then
    raise exception 'Allocations payload must be a JSON array.';
  end if;

  if p_trade_type = 'resold' and jsonb_array_length(coalesce(p_allocations, '[]'::jsonb)) > 0 then
    raise exception 'Resold accounts cannot have loan funding allocations.';
  end if;

  if p_deleted_at is not null and jsonb_array_length(coalesce(p_allocations, '[]'::jsonb)) > 0 then
    raise exception 'Deleted accounts cannot include active funding allocations.';
  end if;

  for v_elem in
    select value from jsonb_array_elements(coalesce(p_allocations, '[]'::jsonb))
  loop
    v_loan_id := (v_elem ->> 'loan_id')::uuid;
    if v_loan_id = any(v_desired_loan_ids) then
      raise exception 'Duplicate loan allocation for account purchase.';
    end if;
    v_desired_loan_ids := array_append(v_desired_loan_ids, v_loan_id);
    v_total_alloc_minor := v_total_alloc_minor + coalesce((v_elem ->> 'amount_minor')::bigint, 0);
  end loop;

  for v_lock_loan_id in
    select distinct lid
      from (
        select unnest(v_desired_loan_ids) as lid
        union all
        select loan_id as lid
          from public.account_funding_allocations
         where account_id = p_id
           and deleted_at is null
      ) all_lids
     order by lid asc
  loop
    select user_id
      into v_loan_owner
      from public.loans
     where id = v_lock_loan_id
       for update;

    if not found then
      raise exception 'Referenced loan record does not exist.';
    end if;
    if v_loan_owner <> v_uid then
      raise exception 'Cross-user loan reference is not permitted.';
    end if;
    v_locked_loan_ids := array_append(v_locked_loan_ids, v_lock_loan_id);
  end loop;

  select *
    into v_existing
    from public.codm_accounts
   where id = p_id
     for update;

  if found then
    if v_existing.user_id <> v_uid then
      raise exception 'Cross-user account modification is not permitted.';
    end if;
    if p_expected_server_version is null or v_existing.version <> p_expected_server_version then
      raise exception 'Concurrency conflict: account % modified remotely (expected v%, server at v%).',
        p_id, coalesce(p_expected_server_version::text, 'none'), v_existing.version;
    end if;

    if exists (
      select 1
        from public.account_funding_allocations
       where account_id = p_id
         and deleted_at is null
         and not (loan_id = any(v_locked_loan_ids))
    ) then
      raise exception 'Concurrency conflict: account % funding allocations changed concurrently; retry sync.', p_id;
    end if;

    -- Guard trade-in and traded accounts strictly
    if v_existing.trade_type = 'trade_in' or v_existing.status = 'traded' then
      if p_sync_write_token not like 'v4:%' then
        raise exception 'App update required (v1.0.4) to modify traded or trade-in account records.';
      end if;
      if p_deleted_at is not null then
        raise exception 'Traded or trade-in accounts cannot be deleted directly. Undo the trade instead.';
      end if;
      if p_trade_type <> v_existing.trade_type then
        raise exception 'Cannot alter trade_type on a trade-in or traded account.';
      end if;
      if v_existing.status = 'traded' and p_status <> 'traded' then
        raise exception 'Traded account status cannot be reverted via account sync. Use Undo Last Trade.';
      end if;
      if p_purchase_amount_minor <> v_existing.purchase_amount_minor
        or p_purchased_at <> v_existing.purchased_at
        or p_funding_source <> v_existing.funding_source
      then
        raise exception 'Traded or trade-in carrying cost, date, and funding source cannot be edited directly.';
      end if;

      v_committed_version := greatest(p_version, v_existing.version + 1);

      update public.codm_accounts
         set remark = p_remark,
             status = p_status,
             selling_amount_minor = p_selling_amount_minor,
             sold_at = p_sold_at,
             estimated_value_minor = p_estimated_value_minor,
             updated_at = p_updated_at,
             version = v_committed_version,
             sync_write_token = p_sync_write_token
       where id = p_id;

      return v_committed_version;
    end if;

    if p_trade_type = 'trade_in' or p_status = 'traded' then
      raise exception 'Trade-in and traded accounts must be synchronized via trade RPCs.';
    end if;

    -- Step A: Soft-delete removed allocations and shrink reduced allocations BEFORE updating parent account
    for v_existing_alloc in
      select *
        from public.account_funding_allocations
       where account_id = p_id
         and deleted_at is null
       order by id asc
    loop
      v_elem := null;
      if p_deleted_at is null then
        select value
          into v_elem
          from jsonb_array_elements(coalesce(p_allocations, '[]'::jsonb))
         where (value ->> 'loan_id')::uuid = v_existing_alloc.loan_id
         limit 1;
      end if;

      if v_elem is null or (v_elem ->> 'id')::uuid <> v_existing_alloc.id then
        update public.account_funding_allocations
           set deleted_at = coalesce(p_deleted_at, p_updated_at),
               updated_at = coalesce(p_deleted_at, p_updated_at),
               version = v_existing_alloc.version + 1,
               sync_write_token = v_internal_token
         where id = v_existing_alloc.id;
      elsif (v_elem ->> 'amount_minor')::bigint < v_existing_alloc.amount_minor then
        update public.account_funding_allocations
           set amount_minor = (v_elem ->> 'amount_minor')::bigint,
               updated_at = (v_elem ->> 'updated_at')::timestamptz,
               version = greatest(
                 coalesce((v_elem ->> 'version')::integer, 1),
                 v_existing_alloc.version + 1
               ),
               sync_write_token = v_internal_token
         where id = v_existing_alloc.id;
      end if;
    end loop;

    v_committed_version := greatest(p_version, v_existing.version + 1);

    update public.codm_accounts
       set trade_type = p_trade_type,
           funding_source = p_funding_source,
           remark = p_remark,
           purchase_amount_minor = p_purchase_amount_minor,
           purchased_at = p_purchased_at,
           status = p_status,
           selling_amount_minor = p_selling_amount_minor,
           sold_at = p_sold_at,
           carrying_borrowed_minor = case
             when p_deleted_at is not null then 0
             else coalesce(p_carrying_borrowed_minor, v_total_alloc_minor)
           end,
           estimated_value_minor = p_estimated_value_minor,
           updated_at = p_updated_at,
           deleted_at = p_deleted_at,
           version = v_committed_version,
           sync_write_token = p_sync_write_token
     where id = p_id;
  else
    if p_expected_server_version is not null then
      raise exception 'Concurrency conflict: account % no longer exists on server.', p_id;
    end if;

    if p_trade_type = 'trade_in' or p_status = 'traded' then
      raise exception 'Trade-in and traded accounts must be created via sync_execute_account_trade.';
    end if;

    v_committed_version := greatest(1, p_version);

    begin
      insert into public.codm_accounts (
        id, user_id, trade_type, funding_source, remark,
        purchase_amount_minor, purchased_at, status,
        selling_amount_minor, sold_at,
        carrying_borrowed_minor, estimated_value_minor,
        created_at, updated_at, deleted_at, version, sync_write_token
      ) values (
        p_id, v_uid, p_trade_type, p_funding_source, p_remark,
        p_purchase_amount_minor, p_purchased_at, p_status,
        p_selling_amount_minor, p_sold_at,
        case when p_deleted_at is not null then 0 else coalesce(p_carrying_borrowed_minor, v_total_alloc_minor) end,
        p_estimated_value_minor,
        p_created_at, p_updated_at, p_deleted_at, v_committed_version, p_sync_write_token
      );
    exception
      when unique_violation then
        raise exception 'Concurrency conflict: account % was created concurrently.', p_id;
    end;
  end if;

  -- Step C: Insert new allocations or apply increased allocations (only when active non-trade purchased account)
  if p_deleted_at is null and p_trade_type = 'purchased' then
    for v_elem in
      select value from jsonb_array_elements(coalesce(p_allocations, '[]'::jsonb))
    loop
      v_alloc_id := (v_elem ->> 'id')::uuid;
      v_loan_id := (v_elem ->> 'loan_id')::uuid;
      v_amount_minor := (v_elem ->> 'amount_minor')::bigint;
      v_alloc_created_at := (v_elem ->> 'created_at')::timestamptz;
      v_alloc_updated_at := (v_elem ->> 'updated_at')::timestamptz;
      v_alloc_version := greatest(1, coalesce((v_elem ->> 'version')::integer, 1));

      select *
        into v_existing_alloc
        from public.account_funding_allocations
       where account_id = p_id
         and loan_id = v_loan_id
         and deleted_at is null;

      if found then
        if v_existing_alloc.id <> v_alloc_id then
          update public.account_funding_allocations
             set deleted_at = v_alloc_updated_at,
                 updated_at = v_alloc_updated_at,
                 version = v_existing_alloc.version + 1,
                 sync_write_token = 'v4:' || gen_random_uuid()::text
           where id = v_existing_alloc.id;

          insert into public.account_funding_allocations (
            id, user_id, account_id, loan_id, trade_id, amount_minor,
            created_at, updated_at, deleted_at, version, sync_write_token
          ) values (
            v_alloc_id, v_uid, p_id, v_loan_id, null, v_amount_minor,
            v_alloc_created_at, v_alloc_updated_at, null, v_alloc_version,
            'v4:' || gen_random_uuid()::text
          );
        elsif v_existing_alloc.amount_minor < v_amount_minor then
          update public.account_funding_allocations
             set amount_minor = v_amount_minor,
                 updated_at = v_alloc_updated_at,
                 version = greatest(v_alloc_version, v_existing_alloc.version + 1),
                 sync_write_token = 'v4:' || gen_random_uuid()::text
           where id = v_existing_alloc.id;
        end if;
      else
        insert into public.account_funding_allocations (
          id, user_id, account_id, loan_id, trade_id, amount_minor,
          created_at, updated_at, deleted_at, version, sync_write_token
        ) values (
          v_alloc_id, v_uid, p_id, v_loan_id, null, v_amount_minor,
          v_alloc_created_at, v_alloc_updated_at, null, v_alloc_version,
          'v4:' || gen_random_uuid()::text
        );
      end if;
    end loop;
  end if;

  return v_committed_version;
end;
$$;

revoke all on function public.sync_account_with_allocations(
  uuid, text, text, text, bigint, timestamptz, text, bigint, timestamptz,
  timestamptz, timestamptz, timestamptz, integer, integer, text, jsonb, bigint, bigint
) from public, anon;

grant execute on function public.sync_account_with_allocations(
  uuid, text, text, text, bigint, timestamptz, text, bigint, timestamptz,
  timestamptz, timestamptz, timestamptz, integer, integer, text, jsonb, bigint, bigint
) to authenticated;

-- 10. Transactional Account Trade Execution RPC (SECURITY DEFINER + idempotent operation_id + deterministic locking)
create or replace function public.sync_execute_account_trade(
  p_trade_id uuid,
  p_operation_id uuid,
  p_chain_id uuid,
  p_outgoing_account_id uuid,
  p_incoming_account_id uuid,
  p_incoming_remark text,
  p_trade_mode text,
  p_cash_amount_minor bigint,
  p_extra_funding_source text,
  p_estimated_incoming_value_minor bigint,
  p_notes text,
  p_traded_at timestamptz,
  p_expected_outgoing_version integer,
  p_sync_write_token text,
  p_extra_allocations jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid;
  v_preview_op record;
  v_existing_op record;
  v_outgoing record;
  v_incoming record;
  v_elem jsonb;
  v_loan_id uuid;
  v_alloc_id uuid;
  v_amount_minor bigint;
  v_alloc_created_at timestamptz;
  v_alloc_updated_at timestamptz;
  v_desired_loan_ids uuid[] := '{}'::uuid[];
  v_desired_alloc_ids uuid[] := '{}'::uuid[];
  v_preview_loan_ids uuid[] := '{}'::uuid[];
  v_lock_loan_id uuid;
  v_lock_account_id uuid;
  v_loan_owner uuid;
  v_cash_received bigint := 0;
  v_cash_paid bigint := 0;
  v_extra_borrowed bigint := 0;
  v_out_carrying bigint;
  v_out_borrowed bigint;
  v_out_personal bigint;
  v_extra_personal bigint;
  v_incoming_carrying bigint;
  v_realized_profit bigint;
  v_personal_after bigint;
  v_next_borrowed bigint;
  v_next_funding_source text;
  v_effective_chain_id uuid;
  v_parent_trade_id uuid;
  v_next_outgoing_version integer;
  v_now timestamptz;
  v_allocs_json jsonb;
  v_payload_allocs_norm jsonb;
  v_base_payload jsonb;
  v_execution_payload jsonb;
  v_stored_req_chain_text text;
begin
  v_uid := auth.uid();
  if v_uid is null then
    raise exception 'Authentication required.';
  end if;

  perform set_config('evann.rpc_account_sync', '1', true);

  if p_sync_write_token is null or p_sync_write_token not like 'v4:%' then
    raise exception 'App update required (v1.0.4) to synchronize account trades.';
  end if;

  -- Step 1: Validate all input invariants and build canonical execution payload BEFORE acquiring locks or checking replay
  if char_length(trim(coalesce(p_incoming_remark, ''))) = 0 then
    raise exception 'Incoming account title is required.';
  end if;
  if p_outgoing_account_id = p_incoming_account_id then
    raise exception 'Outgoing and incoming accounts must be distinct.';
  end if;
  if p_trade_mode not in ('receive_cash', 'pay_cash', 'direct_exchange') then
    raise exception 'Invalid trade mode.';
  end if;
  if p_cash_amount_minor is null or p_cash_amount_minor < 0 then
    raise exception 'Cash amount cannot be negative.';
  end if;
  if p_estimated_incoming_value_minor is not null and p_estimated_incoming_value_minor < 0 then
    raise exception 'Estimated incoming account value cannot be negative.';
  end if;
  if jsonb_typeof(coalesce(p_extra_allocations, '[]'::jsonb)) <> 'array' then
    raise exception 'Extra funding allocations payload must be a JSON array.';
  end if;

  if p_trade_mode = 'receive_cash' then
    if p_cash_amount_minor <= 0 then
      raise exception 'Cash received must be greater than zero.';
    end if;
    if coalesce(p_extra_funding_source, 'personal') <> 'personal'
      or jsonb_array_length(coalesce(p_extra_allocations, '[]'::jsonb)) > 0
    then
      raise exception 'Receive-cash trades cannot attach borrowed extra cash allocations.';
    end if;
    v_cash_received := p_cash_amount_minor;
  elsif p_trade_mode = 'pay_cash' then
    if p_cash_amount_minor <= 0 then
      raise exception 'Extra cash paid must be greater than zero.';
    end if;
    v_cash_paid := p_cash_amount_minor;
  else
    if p_cash_amount_minor <> 0 then
      raise exception 'Direct exchange cannot have non-zero cash paid or received.';
    end if;
    if coalesce(p_extra_funding_source, 'personal') <> 'personal'
      or jsonb_array_length(coalesce(p_extra_allocations, '[]'::jsonb)) > 0
    then
      raise exception 'Direct exchanges cannot attach borrowed extra cash allocations.';
    end if;
  end if;

  for v_elem in
    select value from jsonb_array_elements(coalesce(p_extra_allocations, '[]'::jsonb))
  loop
    v_alloc_id := (v_elem ->> 'id')::uuid;
    v_loan_id := (v_elem ->> 'loan_id')::uuid;
    v_amount_minor := (v_elem ->> 'amount_minor')::bigint;
    if v_alloc_id is null or v_loan_id is null then
      raise exception 'Trade funding allocation id and loan_id are required.';
    end if;
    if v_amount_minor is null or v_amount_minor <= 0 then
      raise exception 'Trade funding allocation amount must be positive.';
    end if;
    if v_alloc_id = any(v_desired_alloc_ids) then
      raise exception 'Duplicate allocation identifier in trade.';
    end if;
    if v_loan_id = any(v_desired_loan_ids) then
      raise exception 'Duplicate loan allocation in trade.';
    end if;
    v_desired_alloc_ids := array_append(v_desired_alloc_ids, v_alloc_id);
    v_desired_loan_ids := array_append(v_desired_loan_ids, v_loan_id);
    v_extra_borrowed := v_extra_borrowed + v_amount_minor;
  end loop;

  if coalesce(p_extra_funding_source, 'personal') = 'personal' and v_extra_borrowed <> 0 then
    raise exception 'Personal-funded trade cash cannot have borrowed allocations.';
  elsif p_extra_funding_source = 'borrowed' and v_extra_borrowed <> v_cash_paid then
    raise exception 'Borrowed trade cash allocations must equal extra cash paid.';
  elsif p_extra_funding_source = 'mixed' and (v_extra_borrowed <= 0 or v_extra_borrowed >= v_cash_paid) then
    raise exception 'Mixed trade cash allocations must be strictly between 0 and extra cash paid.';
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', (val ->> 'id')::uuid,
        'loan_id', (val ->> 'loan_id')::uuid,
        'amount_minor', (val ->> 'amount_minor')::bigint
      )
      order by (val ->> 'loan_id')::uuid asc, (val ->> 'id')::uuid asc
    ),
    '[]'::jsonb
  )
    into v_payload_allocs_norm
    from jsonb_array_elements(coalesce(p_extra_allocations, '[]'::jsonb)) val;

  v_base_payload := jsonb_build_object(
    'trade_id', p_trade_id,
    'operation_id', p_operation_id,
    'outgoing_account_id', p_outgoing_account_id,
    'incoming_account_id', p_incoming_account_id,
    'incoming_remark', trim(coalesce(p_incoming_remark, '')),
    'trade_mode', p_trade_mode,
    'cash_amount_minor', p_cash_amount_minor,
    'cash_received_minor', v_cash_received,
    'cash_paid_minor', v_cash_paid,
    'extra_funding_source', coalesce(p_extra_funding_source, 'personal'),
    'estimated_incoming_value_minor', p_estimated_incoming_value_minor,
    'notes', coalesce(p_notes, ''),
    'traded_at', to_char(p_traded_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'extra_allocations', v_payload_allocs_norm
  );

  -- Step 2: Non-locking lookup of existing operation_id so lock acquisition obeys strict Level 1 -> Level 2 -> Level 3 order
  select id, outgoing_account_id, incoming_account_id
    into v_preview_op
    from public.account_trades
   where user_id = v_uid
     and operation_id = p_operation_id;

  if found then
    select coalesce(array_agg(distinct a.loan_id), '{}'::uuid[])
      into v_preview_loan_ids
      from public.account_funding_allocations a
     where a.trade_id = v_preview_op.id;
  end if;

  -- Level 1: Lock all involved loans in ascending order
  for v_lock_loan_id in
    select distinct lid
      from unnest(v_desired_loan_ids || v_preview_loan_ids) as lid
     where lid is not null
     order by lid asc
  loop
    select user_id
      into v_loan_owner
      from public.loans
     where id = v_lock_loan_id
       for update;
    if not found then
      raise exception 'Referenced loan record does not exist.';
    end if;
    if v_loan_owner <> v_uid then
      raise exception 'Cross-user loan reference is not permitted.';
    end if;
  end loop;

  -- Level 2: Lock all involved codm_accounts in ascending UUID order
  for v_lock_account_id in
    select distinct aid
      from unnest(
        array[
          p_outgoing_account_id,
          p_incoming_account_id,
          v_preview_op.outgoing_account_id,
          v_preview_op.incoming_account_id
        ]
      ) as aid
     where aid is not null
     order by aid asc
  loop
    perform 1
       from public.codm_accounts
      where id = v_lock_account_id
        for update;
  end loop;

  -- Level 3: Lock any committed row for (user_id, operation_id) AFTER Level 1 & Level 2 locks
  select *
    into v_existing_op
    from public.account_trades
   where user_id = v_uid
     and operation_id = p_operation_id
     for update;

  if found then
    if (v_existing_op.execution_payload - 'requested_chain_id' - 'chain_id') is distinct from v_base_payload then
      raise exception 'Idempotency conflict: operation_id % was already committed with a different payload.', p_operation_id;
    end if;

    v_stored_req_chain_text := v_existing_op.execution_payload ->> 'requested_chain_id';
    if v_stored_req_chain_text is not null then
      if p_chain_id is distinct from v_stored_req_chain_text::uuid then
        raise exception 'Idempotency conflict: chain_id mismatch for operation_id %.', p_operation_id;
      end if;
    elsif p_chain_id is not null and p_chain_id <> v_existing_op.chain_id then
      raise exception 'Idempotency conflict: chain_id mismatch for operation_id %.', p_operation_id;
    end if;

    if v_existing_op.deleted_at is not null then
      raise exception 'Trade operation % has already been undone and cannot be replayed or reactivated.', p_operation_id;
    end if;

    select * into v_outgoing from public.codm_accounts where id = v_existing_op.outgoing_account_id;
    select * into v_incoming from public.codm_accounts where id = v_existing_op.incoming_account_id;

    select coalesce(jsonb_agg(row_to_json(a)), '[]'::jsonb)
      into v_allocs_json
      from public.account_funding_allocations a
     where a.trade_id = v_existing_op.id
       and a.deleted_at is null;

    return jsonb_build_object(
      'reconciled', true,
      'already_applied', true,
      'trade', row_to_json(v_existing_op),
      'outgoing_account', row_to_json(v_outgoing),
      'incoming_account', row_to_json(v_incoming),
      'allocations', v_allocs_json
    );
  end if;

  -- Inspect Level-2 locked outgoing account
  select *
    into v_outgoing
    from public.codm_accounts
   where id = p_outgoing_account_id;

  if not found then
    raise exception 'Outgoing CODM account does not exist.';
  end if;
  if v_outgoing.user_id <> v_uid then
    raise exception 'Cross-user account trade is not permitted.';
  end if;
  if v_outgoing.deleted_at is not null then
    raise exception 'Deleted accounts cannot be traded.';
  end if;
  if v_outgoing.trade_type = 'resold' then
    raise exception 'Reselling records cannot be traded.';
  end if;
  if v_outgoing.status <> 'unsold' then
    raise exception 'Only unsold owned accounts can be traded.';
  end if;
  if p_expected_outgoing_version is null or v_outgoing.version <> p_expected_outgoing_version then
    raise exception 'Concurrency conflict: outgoing account % modified remotely (expected v%, server at v%).',
      p_outgoing_account_id, coalesce(p_expected_outgoing_version::text, 'none'), v_outgoing.version;
  end if;
  if p_traded_at < v_outgoing.purchased_at then
    raise exception 'Trade date cannot precede outgoing account acquisition date.';
  end if;
  if exists (
    select 1 from public.account_trades
     where outgoing_account_id = p_outgoing_account_id and deleted_at is null
  ) then
    raise exception 'Outgoing account already has an active trade.';
  end if;
  if exists (select 1 from public.codm_accounts where id = p_incoming_account_id) then
    raise exception 'Incoming trade-in account ID already exists on server.';
  end if;

  -- Enforce strict chain identity generation/inheritance
  if v_outgoing.trade_type = 'purchased' then
    if v_outgoing.trade_chain_id is not null or v_outgoing.source_trade_id is not null then
      raise exception 'Invalid root account trade chain state.';
    end if;
    v_parent_trade_id := null;
    v_effective_chain_id := coalesce(p_chain_id, gen_random_uuid());

    if exists (select 1 from public.account_trades where chain_id = v_effective_chain_id)
      or exists (select 1 from public.codm_accounts where trade_chain_id = v_effective_chain_id)
    then
      raise exception 'Duplicate trade chain identity: root chain % is already in use.', v_effective_chain_id;
    end if;
  elsif v_outgoing.trade_type = 'trade_in' then
    if v_outgoing.trade_chain_id is null or v_outgoing.source_trade_id is null then
      raise exception 'Trade-in account is missing its parent chain identity.';
    end if;
    if p_chain_id is not null and p_chain_id <> v_outgoing.trade_chain_id then
      raise exception 'Downstream trade must inherit its legitimate parent chain identity.';
    end if;
    v_parent_trade_id := v_outgoing.source_trade_id;
    v_effective_chain_id := v_outgoing.trade_chain_id;
  else
    raise exception 'Unsupported outgoing account trade type.';
  end if;

  v_execution_payload := v_base_payload || jsonb_build_object(
    'requested_chain_id', p_chain_id,
    'chain_id', v_effective_chain_id
  );

  v_out_carrying := v_outgoing.purchase_amount_minor;
  v_out_borrowed := v_outgoing.carrying_borrowed_minor;
  v_out_personal := greatest(0, v_out_carrying - v_out_borrowed);
  v_extra_personal := greatest(0, v_cash_paid - v_extra_borrowed);
  v_incoming_carrying := greatest(0, v_out_carrying + v_cash_paid - v_cash_received);
  v_realized_profit := greatest(0, v_cash_received - v_out_carrying - v_cash_paid);
  v_personal_after := greatest(0, v_out_personal + v_extra_personal - v_cash_received);
  v_next_borrowed := greatest(0, v_incoming_carrying - v_personal_after);

  v_next_funding_source := case
    when v_incoming_carrying = 0 or v_next_borrowed = 0 then 'personal'
    when v_next_borrowed = v_incoming_carrying then 'borrowed'
    else 'mixed'
  end;

  v_next_outgoing_version := v_outgoing.version + 1;
  v_now := coalesce(p_traded_at, now());

  begin
    -- Insert incoming trade_in account (source_trade_id FK is deferrable initially deferred)
    insert into public.codm_accounts (
      id, user_id, trade_type, funding_source, remark,
      purchase_amount_minor, purchased_at, status,
      selling_amount_minor, sold_at,
      traded_at, trade_chain_id, source_trade_id,
      estimated_value_minor, carrying_borrowed_minor,
      created_at, updated_at, deleted_at, version, sync_write_token
    ) values (
      p_incoming_account_id, v_uid, 'trade_in', v_next_funding_source, trim(p_incoming_remark),
      v_incoming_carrying, p_traded_at, 'unsold',
      null, null,
      null, v_effective_chain_id, p_trade_id,
      p_estimated_incoming_value_minor, v_next_borrowed,
      p_traded_at, greatest(p_traded_at, now()), null, 1, p_sync_write_token
    );

    -- Mark outgoing account as traded
    update public.codm_accounts
       set status = 'traded',
           traded_at = p_traded_at,
           trade_chain_id = v_effective_chain_id,
           updated_at = greatest(p_traded_at, now()),
           version = v_next_outgoing_version,
           sync_write_token = p_sync_write_token
     where id = p_outgoing_account_id;

    -- Insert immutable trade step record
    insert into public.account_trades (
      id, user_id, chain_id, parent_trade_id, operation_id,
      outgoing_account_id, incoming_account_id, trade_mode,
      outgoing_carrying_cost_minor, cash_received_minor, cash_paid_minor,
      incoming_carrying_cost_minor, realized_profit_minor,
      extra_funding_source, estimated_incoming_value_minor, notes,
      traded_at, execution_payload, created_at, updated_at, deleted_at, version, sync_write_token
    ) values (
      p_trade_id, v_uid, v_effective_chain_id, v_parent_trade_id, p_operation_id,
      p_outgoing_account_id, p_incoming_account_id, p_trade_mode,
      v_out_carrying, v_cash_received, v_cash_paid,
      v_incoming_carrying, v_realized_profit,
      coalesce(p_extra_funding_source, 'personal'), p_estimated_incoming_value_minor, coalesce(p_notes, ''),
      p_traded_at, v_execution_payload, p_traded_at, greatest(p_traded_at, now()), null, 1, p_sync_write_token
    );

    -- Attach new borrowed extra cash allocations solely to incoming_account_id & p_trade_id
    for v_elem in
      select value from jsonb_array_elements(coalesce(p_extra_allocations, '[]'::jsonb))
    loop
      v_alloc_id := (v_elem ->> 'id')::uuid;
      v_loan_id := (v_elem ->> 'loan_id')::uuid;
      v_amount_minor := (v_elem ->> 'amount_minor')::bigint;
      v_alloc_created_at := coalesce((v_elem ->> 'created_at')::timestamptz, v_now);
      v_alloc_updated_at := coalesce((v_elem ->> 'updated_at')::timestamptz, greatest(v_now, now()));

      insert into public.account_funding_allocations (
        id, user_id, account_id, loan_id, trade_id, amount_minor,
        created_at, updated_at, deleted_at, version, sync_write_token
      ) values (
        v_alloc_id, v_uid, p_incoming_account_id, v_loan_id, p_trade_id, v_amount_minor,
        v_alloc_created_at, v_alloc_updated_at, null, 1,
        'v4:' || gen_random_uuid()::text
      );
    end loop;
  exception
    when unique_violation then
      select *
        into v_existing_op
        from public.account_trades
       where user_id = v_uid
         and operation_id = p_operation_id;

      if found then
        if (v_existing_op.execution_payload - 'requested_chain_id' - 'chain_id') is distinct from v_base_payload then
          raise exception 'Idempotency conflict: operation_id % was already committed with a different payload.', p_operation_id;
        end if;
        v_stored_req_chain_text := v_existing_op.execution_payload ->> 'requested_chain_id';
        if v_stored_req_chain_text is not null and p_chain_id is distinct from v_stored_req_chain_text::uuid then
          raise exception 'Idempotency conflict: chain_id mismatch for operation_id %.', p_operation_id;
        elsif v_stored_req_chain_text is null and p_chain_id is not null and p_chain_id <> v_existing_op.chain_id then
          raise exception 'Idempotency conflict: chain_id mismatch for operation_id %.', p_operation_id;
        end if;
        if v_existing_op.deleted_at is not null then
          raise exception 'Trade operation % has already been undone and cannot be replayed or reactivated.', p_operation_id;
        end if;

        select * into v_outgoing from public.codm_accounts where id = v_existing_op.outgoing_account_id;
        select * into v_incoming from public.codm_accounts where id = v_existing_op.incoming_account_id;
        select coalesce(jsonb_agg(row_to_json(a)), '[]'::jsonb)
          into v_allocs_json
          from public.account_funding_allocations a
         where a.trade_id = v_existing_op.id
           and a.deleted_at is null;

        return jsonb_build_object(
          'reconciled', true,
          'already_applied', true,
          'trade', row_to_json(v_existing_op),
          'outgoing_account', row_to_json(v_outgoing),
          'incoming_account', row_to_json(v_incoming),
          'allocations', v_allocs_json
        );
      end if;

      if exists (select 1 from public.account_trades where chain_id = v_effective_chain_id) then
        raise exception 'Duplicate trade chain identity: root chain % is already in use.', v_effective_chain_id;
      end if;

      if exists (
        select 1 from public.account_trades where outgoing_account_id = p_outgoing_account_id and deleted_at is null
      ) then
        raise exception 'Outgoing account already has an active trade.';
      end if;

      raise;
  end;

  select * into v_existing_op from public.account_trades where id = p_trade_id;
  select * into v_outgoing from public.codm_accounts where id = p_outgoing_account_id;
  select * into v_incoming from public.codm_accounts where id = p_incoming_account_id;
  select coalesce(jsonb_agg(row_to_json(a)), '[]'::jsonb)
    into v_allocs_json
    from public.account_funding_allocations a
   where a.trade_id = p_trade_id
     and a.deleted_at is null;

  return jsonb_build_object(
    'reconciled', false,
    'already_applied', false,
    'trade', row_to_json(v_existing_op),
    'outgoing_account', row_to_json(v_outgoing),
    'incoming_account', row_to_json(v_incoming),
    'allocations', v_allocs_json
  );
end;
$$;

revoke all on function public.sync_execute_account_trade(
  uuid, uuid, uuid, uuid, uuid, text, text, bigint, text, bigint, text, timestamptz, integer, text, jsonb
) from public, anon;

grant execute on function public.sync_execute_account_trade(
  uuid, uuid, uuid, uuid, uuid, text, text, bigint, text, bigint, text, timestamptz, integer, text, jsonb
) to authenticated;

-- 11. Transactional Safe Undo Last Trade RPC
create or replace function public.sync_undo_account_trade(
  p_trade_id uuid,
  p_expected_trade_version integer,
  p_expected_outgoing_version integer,
  p_expected_incoming_version integer,
  p_undone_at timestamptz,
  p_sync_write_token text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid;
  v_trade_preview record;
  v_trade record;
  v_outgoing record;
  v_incoming record;
  v_lock_loan_id uuid;
  v_acc_id uuid;
  v_alloc record;
  v_next_out_status text;
  v_next_out_chain uuid;
  v_undone_ts timestamptz;
begin
  v_uid := auth.uid();
  if v_uid is null then
    raise exception 'Authentication required.';
  end if;

  perform set_config('evann.rpc_account_sync', '1', true);

  if p_sync_write_token is null or p_sync_write_token not like 'v4:%' then
    raise exception 'App update required (v1.0.4) to undo account trades.';
  end if;

  -- Non-locking lookup of immutable foreign keys to enforce strict Level 1 -> Level 2 -> Level 3 lock ordering
  select id, user_id, outgoing_account_id, incoming_account_id
    into v_trade_preview
    from public.account_trades
   where id = p_trade_id;

  if not found then
    raise exception 'Account trade record does not exist.';
  end if;
  if v_trade_preview.user_id <> v_uid then
    raise exception 'Cross-user trade modification is not permitted.';
  end if;

  -- Level 1: lock involved loans in ascending order
  for v_lock_loan_id in
    select distinct loan_id
      from public.account_funding_allocations
     where trade_id = p_trade_id
       and deleted_at is null
     order by loan_id asc
  loop
    perform 1 from public.loans where id = v_lock_loan_id for update;
  end loop;

  -- Level 2: lock both codm_accounts in ascending UUID order
  for v_acc_id in
    select id
      from (
        values (v_trade_preview.outgoing_account_id), (v_trade_preview.incoming_account_id)
      ) as v(id)
     order by id asc
  loop
    perform 1 from public.codm_accounts where id = v_acc_id for update;
  end loop;

  select * into v_outgoing from public.codm_accounts where id = v_trade_preview.outgoing_account_id;
  select * into v_incoming from public.codm_accounts where id = v_trade_preview.incoming_account_id;

  -- Level 3: lock trade row
  select *
    into v_trade
    from public.account_trades
   where id = p_trade_id
     for update;

  if v_trade.deleted_at is not null then
    return jsonb_build_object(
      'already_undone', true,
      'trade', row_to_json(v_trade),
      'outgoing_account', row_to_json(v_outgoing),
      'incoming_account', row_to_json(v_incoming)
    );
  end if;

  if p_expected_trade_version is null or v_trade.version <> p_expected_trade_version then
    raise exception 'Concurrency conflict: trade % modified remotely (expected v%, server at v%).',
      p_trade_id, coalesce(p_expected_trade_version::text, 'none'), v_trade.version;
  end if;
  if p_expected_outgoing_version is null or v_outgoing.version <> p_expected_outgoing_version then
    raise exception 'Concurrency conflict: outgoing account % modified remotely (expected v%, server at v%).',
      v_outgoing.id, coalesce(p_expected_outgoing_version::text, 'none'), v_outgoing.version;
  end if;
  if p_expected_incoming_version is null or v_incoming.version <> p_expected_incoming_version then
    raise exception 'Concurrency conflict: incoming account % modified remotely (expected v%, server at v%).',
      v_incoming.id, coalesce(p_expected_incoming_version::text, 'none'), v_incoming.version;
  end if;

  if v_incoming.status <> 'unsold' then
    raise exception 'Cannot undo trade because the received trade-in account has already been sold or traded further.';
  end if;

  v_undone_ts := coalesce(p_undone_at, now());

  -- Soft-delete trade allocations first (Level 3)
  for v_alloc in
    select *
      from public.account_funding_allocations
     where trade_id = p_trade_id
       and deleted_at is null
     order by id asc
  loop
    update public.account_funding_allocations
       set deleted_at = v_undone_ts,
           updated_at = v_undone_ts,
           version = v_alloc.version + 1,
           sync_write_token = 'v4:' || gen_random_uuid()::text
     where id = v_alloc.id;
  end loop;

  -- Soft-delete the trade row
  update public.account_trades
     set deleted_at = v_undone_ts,
         updated_at = v_undone_ts,
         version = v_trade.version + 1,
         sync_write_token = p_sync_write_token
   where id = p_trade_id;

  -- Soft-delete incoming trade-in account
  update public.codm_accounts
     set deleted_at = v_undone_ts,
         updated_at = v_undone_ts,
         version = v_incoming.version + 1,
         sync_write_token = 'v4:' || gen_random_uuid()::text
   where id = v_incoming.id;

  -- Restore outgoing account to active unsold ownership
  v_next_out_status := 'unsold';
  v_next_out_chain := case when v_outgoing.trade_type = 'purchased' then null else v_outgoing.trade_chain_id end;

  update public.codm_accounts
     set status = v_next_out_status,
         traded_at = null,
         trade_chain_id = v_next_out_chain,
         updated_at = v_undone_ts,
         version = v_outgoing.version + 1,
         sync_write_token = 'v4:' || gen_random_uuid()::text
   where id = v_outgoing.id;

  select * into v_trade from public.account_trades where id = p_trade_id;
  select * into v_outgoing from public.codm_accounts where id = v_outgoing.id;
  select * into v_incoming from public.codm_accounts where id = v_incoming.id;

  return jsonb_build_object(
    'already_undone', false,
    'trade', row_to_json(v_trade),
    'outgoing_account', row_to_json(v_outgoing),
    'incoming_account', row_to_json(v_incoming)
  );
end;
$$;

revoke all on function public.sync_undo_account_trade(
  uuid, integer, integer, integer, timestamptz, text
) from public, anon;

grant execute on function public.sync_undo_account_trade(
  uuid, integer, integer, integer, timestamptz, text
) to authenticated;

-- 12. Transactional Non-Financial Trade Metadata Update RPC
create or replace function public.sync_update_account_trade_metadata(
  p_trade_id uuid,
  p_notes text,
  p_estimated_incoming_value_minor bigint,
  p_updated_at timestamptz,
  p_expected_trade_version integer,
  p_sync_write_token text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid;
  v_preview record;
  v_trade record;
  v_incoming record;
  v_updated_ts timestamptz;
begin
  v_uid := auth.uid();
  if v_uid is null then
    raise exception 'Authentication required.';
  end if;

  perform set_config('evann.rpc_account_sync', '1', true);

  if p_sync_write_token is null or p_sync_write_token not like 'v4:%' then
    raise exception 'App update required (v1.0.4) to update trade metadata.';
  end if;

  if p_estimated_incoming_value_minor is not null and p_estimated_incoming_value_minor < 0 then
    raise exception 'Estimated incoming account value cannot be negative.';
  end if;

  select id, user_id, incoming_account_id
    into v_preview
    from public.account_trades
   where id = p_trade_id;

  if not found then
    raise exception 'Account trade record does not exist.';
  end if;
  if v_preview.user_id <> v_uid then
    raise exception 'Cross-user trade modification is not permitted.';
  end if;

  -- Lock Level 2 incoming account before Level 3 trade row
  select *
    into v_incoming
    from public.codm_accounts
   where id = v_preview.incoming_account_id
     for update;

  select *
    into v_trade
    from public.account_trades
   where id = p_trade_id
     for update;

  if v_trade.deleted_at is not null then
    raise exception 'Cannot update metadata of an undone trade.';
  end if;
  if p_expected_trade_version is null or v_trade.version <> p_expected_trade_version then
    raise exception 'Concurrency conflict: trade % modified remotely (expected v%, server at v%).',
      p_trade_id, coalesce(p_expected_trade_version::text, 'none'), v_trade.version;
  end if;

  v_updated_ts := coalesce(p_updated_at, now());

  update public.account_trades
     set notes = coalesce(p_notes, ''),
         estimated_incoming_value_minor = p_estimated_incoming_value_minor,
         updated_at = v_updated_ts,
         version = greatest(v_trade.version + 1, 1),
         sync_write_token = p_sync_write_token
   where id = p_trade_id;

  if v_incoming.id is not null and v_incoming.deleted_at is null then
    update public.codm_accounts
       set estimated_value_minor = p_estimated_incoming_value_minor,
           updated_at = v_updated_ts,
           version = v_incoming.version + 1,
           sync_write_token = 'v4:' || gen_random_uuid()::text
     where id = v_incoming.id;
  end if;

  select * into v_trade from public.account_trades where id = p_trade_id;
  select * into v_incoming from public.codm_accounts where id = v_preview.incoming_account_id;

  return jsonb_build_object(
    'trade', row_to_json(v_trade),
    'incoming_account', row_to_json(v_incoming)
  );
end;
$$;

revoke all on function public.sync_update_account_trade_metadata(
  uuid, text, bigint, timestamptz, integer, text
) from public, anon;

grant execute on function public.sync_update_account_trade_metadata(
  uuid, text, bigint, timestamptz, integer, text
) to authenticated;

-- 8. Account Trade-In Management (v1.0.4)
do $$
declare
  v_cname text;
begin
  for v_cname in
    select c.conname
      from pg_constraint c
      join pg_class t on t.oid = c.conrelid
      join pg_namespace n on n.oid = t.relnamespace
     where n.nspname = 'public'
       and t.relname = 'codm_accounts'
       and c.contype = 'c'
       and (
         c.conname in (
           'codm_accounts_trade_type_check',
           'codm_accounts_status_check',
           'codm_accounts_purchase_amount_minor_check',
           'codm_accounts_purchase_amount_check',
           'codm_accounts_sold_fields_valid',
           'codm_accounts_resold_funding_valid',
           'codm_accounts_trade_identity_valid',
           'codm_accounts_estimated_value_check',
           'codm_accounts_carrying_borrowed_check'
         )
         or (
           pg_get_constraintdef(c.oid) like '%trade_type%'
           and pg_get_constraintdef(c.oid) not like '%selling_amount_minor%'
           and pg_get_constraintdef(c.oid) not like '%funding_source%'
         )
         or (
           pg_get_constraintdef(c.oid) like '%status%'
           and pg_get_constraintdef(c.oid) not like '%selling_amount_minor%'
         )
         or (
           pg_get_constraintdef(c.oid) like '%purchase_amount_minor%'
           and pg_get_constraintdef(c.oid) not like '%carrying_borrowed_minor%'
         )
       )
  loop
    execute format('alter table public.codm_accounts drop constraint if exists %I', v_cname);
  end loop;
end
$$;

alter table public.codm_accounts
  add column if not exists traded_at timestamptz null;

alter table public.codm_accounts
  add column if not exists trade_chain_id uuid null;

alter table public.codm_accounts
  add column if not exists source_trade_id uuid null;

alter table public.codm_accounts
  add column if not exists estimated_value_minor bigint null;

alter table public.codm_accounts
  add column if not exists carrying_borrowed_minor bigint not null default 0;

alter table public.codm_accounts
  add constraint codm_accounts_trade_type_check
  check (trade_type in ('purchased', 'resold', 'trade_in'));

alter table public.codm_accounts
  add constraint codm_accounts_purchase_amount_check
  check (purchase_amount_minor >= 0 and (trade_type = 'trade_in' or purchase_amount_minor > 0));

alter table public.codm_accounts
  add constraint codm_accounts_status_check
  check (status in ('unsold', 'sold', 'traded'));

alter table public.codm_accounts
  add constraint codm_accounts_estimated_value_check
  check (estimated_value_minor is null or estimated_value_minor >= 0);

alter table public.codm_accounts
  add constraint codm_accounts_carrying_borrowed_check
  check (carrying_borrowed_minor >= 0 and carrying_borrowed_minor <= purchase_amount_minor);

alter table public.codm_accounts
  add constraint codm_accounts_sold_fields_valid
  check (
    (
      trade_type in ('purchased', 'trade_in') and (
        (status = 'unsold' and selling_amount_minor is null and sold_at is null and traded_at is null)
        or
        (status = 'sold' and selling_amount_minor is not null and sold_at is not null and traded_at is null)
        or
        (status = 'traded' and selling_amount_minor is null and sold_at is null and traded_at is not null and trade_chain_id is not null)
      )
    )
    or
    (
      trade_type = 'resold'
      and status = 'sold'
      and selling_amount_minor is not null
      and sold_at is not null
      and traded_at is null
      and trade_chain_id is null
      and source_trade_id is null
    )
  );

alter table public.codm_accounts
  add constraint codm_accounts_trade_identity_valid
  check (
    (trade_type = 'trade_in' and source_trade_id is not null and trade_chain_id is not null)
    or
    (trade_type <> 'trade_in' and source_trade_id is null)
  );

alter table public.codm_accounts
  add constraint codm_accounts_resold_funding_valid
  check (trade_type <> 'resold' or (funding_source = 'personal' and carrying_borrowed_minor = 0));

create index if not exists idx_codm_accounts_trade_chain
  on public.codm_accounts (user_id, trade_chain_id)
  where trade_chain_id is not null;

create table if not exists public.account_trades (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  chain_id uuid not null,
  parent_trade_id uuid null references public.account_trades(id) on delete cascade,
  operation_id uuid not null,
  outgoing_account_id uuid not null references public.codm_accounts(id) on delete cascade,
  incoming_account_id uuid not null references public.codm_accounts(id) on delete cascade,
  trade_mode text not null check (trade_mode in ('receive_cash', 'pay_cash', 'direct_exchange')),
  outgoing_carrying_cost_minor bigint not null check (outgoing_carrying_cost_minor >= 0),
  cash_received_minor bigint not null default 0 check (cash_received_minor >= 0),
  cash_paid_minor bigint not null default 0 check (cash_paid_minor >= 0),
  incoming_carrying_cost_minor bigint not null check (incoming_carrying_cost_minor >= 0),
  realized_profit_minor bigint not null check (realized_profit_minor >= 0),
  extra_funding_source text not null default 'personal' check (extra_funding_source in ('personal', 'borrowed', 'mixed')),
  estimated_incoming_value_minor bigint null check (estimated_incoming_value_minor is null or estimated_incoming_value_minor >= 0),
  notes text not null default '',
  traded_at timestamptz not null,
  execution_payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz null,
  version integer not null default 1 check (version >= 1),
  sync_write_token text null,
  constraint account_trades_distinct_accounts check (outgoing_account_id <> incoming_account_id),
  constraint account_trades_mode_amounts_valid check (
    (trade_mode = 'receive_cash' and cash_received_minor > 0 and cash_paid_minor = 0 and extra_funding_source = 'personal')
    or
    (trade_mode = 'pay_cash' and cash_paid_minor > 0 and cash_received_minor = 0)
    or
    (trade_mode = 'direct_exchange' and cash_received_minor = 0 and cash_paid_minor = 0 and extra_funding_source = 'personal')
  ),
  constraint account_trades_cost_recovery_valid check (
    incoming_carrying_cost_minor = greatest(0, outgoing_carrying_cost_minor + cash_paid_minor - cash_received_minor)
    and
    realized_profit_minor = greatest(0, cash_received_minor - outgoing_carrying_cost_minor - cash_paid_minor)
  )
);

alter table public.account_trades
  add column if not exists parent_trade_id uuid null references public.account_trades(id) on delete cascade;

alter table public.account_trades
  add column if not exists execution_payload jsonb not null default '{}'::jsonb;

create index if not exists idx_account_trades_user_updated
  on public.account_trades (user_id, updated_at desc);

create index if not exists idx_account_trades_chain_time
  on public.account_trades (user_id, chain_id, traded_at asc);

create unique index if not exists uidx_account_trades_active_outgoing
  on public.account_trades (outgoing_account_id)
  where deleted_at is null;

create unique index if not exists uidx_account_trades_active_incoming
  on public.account_trades (incoming_account_id)
  where deleted_at is null;

create unique index if not exists uidx_account_trades_operation
  on public.account_trades (user_id, operation_id);

create unique index if not exists uidx_account_trades_unique_root_chain
  on public.account_trades (chain_id)
  where parent_trade_id is null;

alter table public.codm_accounts
  drop constraint if exists codm_accounts_source_trade_fkey;

alter table public.codm_accounts
  add constraint codm_accounts_source_trade_fkey
  foreign key (source_trade_id)
  references public.account_trades(id)
  on delete cascade
  deferrable initially deferred;

alter table public.account_funding_allocations
  add column if not exists trade_id uuid null references public.account_trades(id) on delete cascade;

create index if not exists idx_allocations_trade_active
  on public.account_funding_allocations (trade_id)
  where deleted_at is null and trade_id is not null;

alter table public.account_trades enable row level security;

revoke all on public.account_trades from public, anon, authenticated;
grant select on public.account_trades to authenticated;

drop policy if exists "account_trades_select_own" on public.account_trades;
create policy "account_trades_select_own"
  on public.account_trades for select
  using (auth.uid() = user_id);

-- 8. Opening Balances (v1.0.5)
create or replace function public.evann_utc_iso(p_ts timestamptz)
returns text
language sql
immutable
set search_path = public, pg_catalog, pg_temp
as $$
  select case
    when p_ts is null then null
    else to_char(p_ts at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
  end;
$$;

create table if not exists public.opening_balances (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  amount_minor bigint not null,
  effective_at timestamptz not null,
  remark text not null default '',
  operation_id uuid not null,
  converted_from_type text null check (converted_from_type is null or converted_from_type in ('income', 'expense')),
  converted_from_id uuid null,
  conversion_reversed_at timestamptz null,
  execution_payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz null,
  version integer not null default 1 check (version >= 1),
  sync_write_token text null,
  constraint opening_balances_conversion_pair_valid check (
    (converted_from_type is null and converted_from_id is null)
    or
    (converted_from_type is not null and converted_from_id is not null)
  )
);

alter table public.opening_balances
  add column if not exists conversion_reversed_at timestamptz null;

create index if not exists idx_opening_balances_user_updated
  on public.opening_balances (user_id, updated_at desc);

create unique index if not exists uidx_opening_balances_one_active_per_user
  on public.opening_balances (user_id)
  where deleted_at is null;

create unique index if not exists uidx_opening_balances_operation
  on public.opening_balances (user_id, operation_id);

create unique index if not exists uidx_opening_balances_active_conversion
  on public.opening_balances (user_id, converted_from_type, converted_from_id)
  where deleted_at is null and converted_from_id is not null;

create table if not exists public.opening_balance_operations (
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  operation_id uuid not null,
  opening_balance_id uuid not null references public.opening_balances(id) on delete cascade,
  operation_type text not null check (operation_type in ('create', 'update', 'convert', 'delete', 'reverse')),
  resulting_version integer not null check (resulting_version >= 1),
  execution_payload jsonb not null,
  created_at timestamptz not null default now(),
  primary key (user_id, operation_id)
);

create index if not exists idx_ob_operations_ob_version
  on public.opening_balance_operations (opening_balance_id, resulting_version desc);

alter table public.opening_balances enable row level security;

revoke all on public.opening_balances from public, anon, authenticated;
grant select on public.opening_balances to authenticated;

drop policy if exists "opening_balances_select_own" on public.opening_balances;
create policy "opening_balances_select_own"
  on public.opening_balances for select
  to authenticated
  using (auth.uid() = user_id);

alter table public.opening_balance_operations enable row level security;

revoke all on public.opening_balance_operations from public, anon, authenticated;
grant select on public.opening_balance_operations to authenticated;

drop policy if exists "opening_balance_operations_select_own" on public.opening_balance_operations;
create policy "opening_balance_operations_select_own"
  on public.opening_balance_operations for select
  to authenticated
  using (auth.uid() = user_id);

create or replace function public.guard_opening_balance_write()
returns trigger
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from auth.users u where u.id = old.user_id) then
      return old;
    end if;
    if current_setting('evann.rpc_opening_balance_sync', true) is distinct from '1' then
      raise exception 'Opening balance records can only be modified via transactional sync RPCs.';
    end if;
    if old.deleted_at is null then
      raise exception 'Active opening balance records cannot be hard-deleted directly.';
    end if;
    return old;
  end if;

  if current_setting('evann.rpc_opening_balance_sync', true) is distinct from '1' then
    raise exception 'Opening balance records can only be modified via transactional sync RPCs.';
  end if;

  if new.sync_write_token is null or new.sync_write_token not like 'v5:%' then
    raise exception 'Outdated app version cannot write opening balance records. Please update Évann Finance.';
  end if;

  if tg_op = 'UPDATE' then
    if new.sync_write_token is not distinct from old.sync_write_token then
      raise exception 'Outdated app version cannot overwrite opening balance records.';
    end if;
    if new.version <= old.version then
      raise exception 'Concurrency conflict: stale opening balance version % (server at %).', new.version, old.version;
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_guard_opening_balance_write on public.opening_balances;
create trigger trg_guard_opening_balance_write
  before insert or update or delete on public.opening_balances
  for each row
  execute function public.guard_opening_balance_write();

create or replace function public.guard_opening_balance_operation_write()
returns trigger
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from auth.users u where u.id = old.user_id) then
      return old;
    end if;
    raise exception 'Opening balance operation history records cannot be deleted directly.';
  end if;

  if tg_op = 'UPDATE' then
    raise exception 'Opening balance operation history records are immutable.';
  end if;

  if current_setting('evann.rpc_opening_balance_sync', true) is distinct from '1' then
    raise exception 'Opening balance operation history can only be recorded via transactional sync RPCs.';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_guard_opening_balance_operation_write on public.opening_balance_operations;
create trigger trg_guard_opening_balance_operation_write
  before insert or update or delete on public.opening_balance_operations
  for each row
  execute function public.guard_opening_balance_operation_write();

create or replace function public.guard_converted_ledger_record()
returns trigger
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_source_type text;
begin
  if not exists (select 1 from auth.users u where u.id = old.user_id) then
    if tg_op = 'DELETE' then
      return old;
    end if;
    return new;
  end if;

  v_source_type := case
    when tg_table_name = 'other_incomes' then 'income'
    else 'expense'
  end;

  if exists (
    select 1
      from public.opening_balances ob
     where ob.user_id = old.user_id
       and ob.converted_from_type = v_source_type
       and ob.converted_from_id = old.id
       and ob.conversion_reversed_at is null
  ) then
    if current_setting('evann.rpc_opening_balance_sync', true) is distinct from '1' then
      raise exception 'This record has been converted into an opening balance and cannot be modified or restored directly.';
    end if;
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_guard_converted_other_income on public.other_incomes;
create trigger trg_guard_converted_other_income
  before update or delete on public.other_incomes
  for each row
  execute function public.guard_converted_ledger_record();

drop trigger if exists trg_guard_converted_expense on public.expenses;
create trigger trg_guard_converted_expense
  before update or delete on public.expenses
  for each row
  execute function public.guard_converted_ledger_record();

create or replace function public.sync_upsert_opening_balance(
  p_id uuid,
  p_amount_minor bigint,
  p_effective_at timestamptz,
  p_remark text,
  p_operation_id uuid,
  p_created_at timestamptz,
  p_updated_at timestamptz,
  p_expected_server_version integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
  v_remark text := trim(coalesce(p_remark, ''));
  v_hist_op public.opening_balance_operations%rowtype;
  v_existing public.opening_balances%rowtype;
  v_other_active public.opening_balances%rowtype;
  v_payload jsonb;
  v_result public.opening_balances%rowtype;
begin
  if v_uid is null then
    raise exception 'Authentication required.';
  end if;
  if p_id is null or p_operation_id is null or p_effective_at is null then
    raise exception 'Invalid opening balance parameters.';
  end if;

  perform pg_advisory_xact_lock(hashtext('opening_balance:' || v_uid::text));

  v_payload := jsonb_build_object(
    'mode', 'upsert',
    'opening_balance_id', p_id,
    'amount_minor', p_amount_minor,
    'effective_at_utc', public.evann_utc_iso(p_effective_at),
    'remark', v_remark,
    'expected_server_version', p_expected_server_version
  );

  select *
    into v_hist_op
    from public.opening_balance_operations op
   where op.user_id = v_uid
     and op.operation_id = p_operation_id
   limit 1;

  if found then
    if v_hist_op.operation_type not in ('create', 'update')
      or v_hist_op.opening_balance_id <> p_id
      or v_hist_op.execution_payload <> v_payload
    then
      raise exception 'Idempotency conflict: operation payload mismatch for opening balance.';
    end if;

    select *
      into v_existing
      from public.opening_balances ob
     where ob.id = v_hist_op.opening_balance_id
     for update;

    if not found or v_existing.user_id <> v_uid then
      raise exception 'Opening balance for historical operation no longer exists.';
    end if;
    if v_existing.deleted_at is not null then
      raise exception 'Opening balance operation has already been deleted or reversed and cannot be replayed.';
    end if;
    if v_existing.version <> v_hist_op.resulting_version then
      raise exception 'Historical operation % has already been superseded by newer edits (server at v%).',
        p_operation_id, v_existing.version;
    end if;

    return jsonb_build_object(
      'reconciled', true,
      'already_applied', true,
      'opening_balance', row_to_json(v_existing)
    );
  end if;

  perform set_config('evann.rpc_opening_balance_sync', '1', true);

  select *
    into v_existing
    from public.opening_balances ob
   where ob.id = p_id
   for update;

  if found then
    if v_existing.user_id <> v_uid then
      raise exception 'Access denied: opening balance belongs to another user.';
    end if;
    if v_existing.deleted_at is not null then
      raise exception 'Deleted opening balance cannot be reactivated.';
    end if;
    if p_expected_server_version is distinct from v_existing.version then
      raise exception 'Concurrency conflict: expected opening balance v%, server at v%.',
        p_expected_server_version, v_existing.version;
    end if;

    update public.opening_balances
       set amount_minor = p_amount_minor,
           effective_at = p_effective_at,
           remark = v_remark,
           operation_id = p_operation_id,
           execution_payload = v_payload,
           updated_at = greatest(coalesce(p_updated_at, v_now), v_now),
           version = v_existing.version + 1,
           sync_write_token = 'v5:' || gen_random_uuid()::text
     where id = p_id
     returning * into v_result;

    insert into public.opening_balance_operations (
      user_id, operation_id, opening_balance_id, operation_type, resulting_version, execution_payload
    ) values (
      v_uid, p_operation_id, v_result.id, 'update', v_result.version, v_payload
    );

    return jsonb_build_object(
      'reconciled', false,
      'already_applied', false,
      'opening_balance', row_to_json(v_result)
    );
  end if;

  if p_expected_server_version is not null then
    raise exception 'Concurrency conflict: opening balance no longer exists on server.';
  end if;

  select *
    into v_other_active
    from public.opening_balances ob
   where ob.user_id = v_uid
     and ob.deleted_at is null
   limit 1;

  if found then
    raise exception 'Opening balance conflict: an active opening balance already exists.';
  end if;

  insert into public.opening_balances (
    id, user_id, amount_minor, effective_at, remark, operation_id,
    converted_from_type, converted_from_id, execution_payload,
    created_at, updated_at, deleted_at, version, sync_write_token
  ) values (
    p_id, v_uid, p_amount_minor, p_effective_at, v_remark, p_operation_id,
    null, null, v_payload,
    coalesce(p_created_at, v_now), coalesce(p_updated_at, v_now), null, 1,
    'v5:' || gen_random_uuid()::text
  )
  returning * into v_result;

  insert into public.opening_balance_operations (
    user_id, operation_id, opening_balance_id, operation_type, resulting_version, execution_payload
  ) values (
    v_uid, p_operation_id, v_result.id, 'create', v_result.version, v_payload
  );

  return jsonb_build_object(
    'reconciled', false,
    'already_applied', false,
    'opening_balance', row_to_json(v_result)
  );
end;
$$;

create or replace function public.sync_convert_to_opening_balance(
  p_id uuid,
  p_source_type text,
  p_source_id uuid,
  p_amount_minor bigint,
  p_effective_at timestamptz,
  p_remark text,
  p_operation_id uuid,
  p_created_at timestamptz,
  p_updated_at timestamptz,
  p_expected_source_version integer default null,
  p_source_remark text default null,
  p_source_amount_minor bigint default null,
  p_source_occurred_at timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
  v_remark text := trim(coalesce(p_remark, ''));
  v_source_remark_norm text := nullif(trim(coalesce(p_source_remark, '')), '');
  v_hist_op public.opening_balance_operations%rowtype;
  v_existing public.opening_balances%rowtype;
  v_other_active public.opening_balances%rowtype;
  v_inc public.other_incomes%rowtype;
  v_exp public.expenses%rowtype;
  v_source_json jsonb;
  v_payload jsonb;
  v_result public.opening_balances%rowtype;
begin
  if v_uid is null then
    raise exception 'Authentication required.';
  end if;
  if p_id is null or p_operation_id is null or p_source_id is null or p_effective_at is null then
    raise exception 'Invalid opening balance conversion parameters.';
  end if;
  if p_source_type not in ('income', 'expense') then
    raise exception 'Invalid source type for opening balance conversion.';
  end if;

  perform pg_advisory_xact_lock(hashtext('opening_balance:' || v_uid::text));

  v_payload := jsonb_build_object(
    'mode', 'convert',
    'opening_balance_id', p_id,
    'source_type', p_source_type,
    'source_id', p_source_id,
    'amount_minor', p_amount_minor,
    'effective_at_utc', public.evann_utc_iso(p_effective_at),
    'remark', v_remark,
    'expected_source_version', p_expected_source_version,
    'source_remark', v_source_remark_norm,
    'source_amount_minor', p_source_amount_minor,
    'source_occurred_at_utc', public.evann_utc_iso(p_source_occurred_at)
  );

  select *
    into v_hist_op
    from public.opening_balance_operations op
   where op.user_id = v_uid
     and op.operation_id = p_operation_id
   limit 1;

  if found then
    if v_hist_op.operation_type <> 'convert'
      or v_hist_op.opening_balance_id <> p_id
      or v_hist_op.execution_payload <> v_payload
    then
      raise exception 'Idempotency conflict: conversion payload mismatch.';
    end if;

    select *
      into v_existing
      from public.opening_balances ob
     where ob.id = v_hist_op.opening_balance_id
     for update;

    if not found or v_existing.user_id <> v_uid then
      raise exception 'Opening balance for conversion operation no longer exists.';
    end if;
    if v_existing.deleted_at is not null then
      raise exception 'Converted opening balance has already been deleted or reversed and cannot be replayed.';
    end if;
    if v_existing.version <> v_hist_op.resulting_version then
      raise exception 'Historical conversion operation % has already been superseded by newer edits (server at v%).',
        p_operation_id, v_existing.version;
    end if;

    if p_source_type = 'income' then
      select * into v_inc from public.other_incomes where id = p_source_id and user_id = v_uid;
      v_source_json := row_to_json(v_inc)::jsonb;
    else
      select * into v_exp from public.expenses where id = p_source_id and user_id = v_uid;
      v_source_json := row_to_json(v_exp)::jsonb;
    end if;

    return jsonb_build_object(
      'reconciled', true,
      'already_applied', true,
      'opening_balance', row_to_json(v_existing),
      'source_type', p_source_type,
      'source_record', v_source_json
    );
  end if;

  if exists (select 1 from public.opening_balances ob where ob.id = p_id) then
    raise exception 'Opening balance ID already exists with a different operation.';
  end if;

  select *
    into v_other_active
    from public.opening_balances ob
   where ob.user_id = v_uid
     and ob.deleted_at is null
   limit 1;

  if found then
    raise exception 'Opening balance conflict: an active opening balance already exists.';
  end if;

  perform set_config('evann.rpc_opening_balance_sync', '1', true);

  if p_source_type = 'income' then
    select *
      into v_inc
      from public.other_incomes i
     where i.id = p_source_id
     for update;

    if not found then
      if p_expected_source_version is not null
        or p_source_amount_minor is null
        or p_source_amount_minor <= 0
        or p_source_occurred_at is null
        or v_source_remark_norm is null
      then
        raise exception 'Source income record not found on server.';
      end if;

      insert into public.other_incomes (
        id, user_id, remark, amount_minor, occurred_at, created_at, updated_at, deleted_at, version
      ) values (
        p_source_id, v_uid, v_source_remark_norm, p_source_amount_minor, p_source_occurred_at,
        coalesce(p_created_at, v_now), coalesce(p_updated_at, v_now), coalesce(p_updated_at, v_now), 2
      )
      returning * into v_inc;
      v_source_json := row_to_json(v_inc)::jsonb;
    else
      if v_inc.user_id <> v_uid then
        raise exception 'Access denied: source income belongs to another user.';
      end if;
      if v_inc.deleted_at is not null then
        raise exception 'Source income record is already deleted or converted.';
      end if;
      if p_expected_source_version is distinct from v_inc.version then
        raise exception 'Concurrency conflict: source income expected v%, server at v%.',
          p_expected_source_version, v_inc.version;
      end if;

      update public.other_incomes
         set deleted_at = coalesce(p_updated_at, v_now),
             updated_at = greatest(coalesce(p_updated_at, v_now), v_now),
             version = v_inc.version + 1
       where id = p_source_id
       returning * into v_inc;
      v_source_json := row_to_json(v_inc)::jsonb;
    end if;
  else
    select *
      into v_exp
      from public.expenses e
     where e.id = p_source_id
     for update;

    if not found then
      if p_expected_source_version is not null
        or p_source_amount_minor is null
        or p_source_amount_minor <= 0
        or p_source_occurred_at is null
        or v_source_remark_norm is null
      then
        raise exception 'Source expense record not found on server.';
      end if;

      insert into public.expenses (
        id, user_id, remark, amount_minor, occurred_at, created_at, updated_at, deleted_at, version
      ) values (
        p_source_id, v_uid, v_source_remark_norm, p_source_amount_minor, p_source_occurred_at,
        coalesce(p_created_at, v_now), coalesce(p_updated_at, v_now), coalesce(p_updated_at, v_now), 2
      )
      returning * into v_exp;
      v_source_json := row_to_json(v_exp)::jsonb;
    else
      if v_exp.user_id <> v_uid then
        raise exception 'Access denied: source expense belongs to another user.';
      end if;
      if v_exp.deleted_at is not null then
        raise exception 'Source expense record is already deleted or converted.';
      end if;
      if p_expected_source_version is distinct from v_exp.version then
        raise exception 'Concurrency conflict: source expense expected v%, server at v%.',
          p_expected_source_version, v_exp.version;
      end if;

      update public.expenses
         set deleted_at = coalesce(p_updated_at, v_now),
             updated_at = greatest(coalesce(p_updated_at, v_now), v_now),
             version = v_exp.version + 1
       where id = p_source_id
       returning * into v_exp;
      v_source_json := row_to_json(v_exp)::jsonb;
    end if;
  end if;

  insert into public.opening_balances (
    id, user_id, amount_minor, effective_at, remark, operation_id,
    converted_from_type, converted_from_id, execution_payload,
    created_at, updated_at, deleted_at, version, sync_write_token
  ) values (
    p_id, v_uid, p_amount_minor, p_effective_at, v_remark, p_operation_id,
    p_source_type, p_source_id, v_payload,
    coalesce(p_created_at, v_now), coalesce(p_updated_at, v_now), null, 1,
    'v5:' || gen_random_uuid()::text
  )
  returning * into v_result;

  insert into public.opening_balance_operations (
    user_id, operation_id, opening_balance_id, operation_type, resulting_version, execution_payload
  ) values (
    v_uid, p_operation_id, v_result.id, 'convert', v_result.version, v_payload
  );

  return jsonb_build_object(
    'reconciled', false,
    'already_applied', false,
    'opening_balance', row_to_json(v_result),
    'source_type', p_source_type,
    'source_record', v_source_json
  );
end;
$$;

create or replace function public.sync_delete_opening_balance(
  p_id uuid,
  p_operation_id uuid,
  p_deleted_at timestamptz,
  p_expected_server_version integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
  v_ts timestamptz := coalesce(p_deleted_at, v_now);
  v_hist_op public.opening_balance_operations%rowtype;
  v_existing public.opening_balances%rowtype;
  v_result public.opening_balances%rowtype;
  v_payload jsonb;
begin
  if v_uid is null then
    raise exception 'Authentication required.';
  end if;
  if p_id is null or p_operation_id is null then
    raise exception 'Opening balance ID and operation ID are required.';
  end if;

  perform pg_advisory_xact_lock(hashtext('opening_balance:' || v_uid::text));

  v_payload := jsonb_build_object(
    'mode', 'delete',
    'opening_balance_id', p_id,
    'deleted_at_utc', public.evann_utc_iso(p_deleted_at),
    'expected_server_version', p_expected_server_version
  );

  select *
    into v_hist_op
    from public.opening_balance_operations op
   where op.user_id = v_uid
     and op.operation_id = p_operation_id
   limit 1;

  if found then
    if v_hist_op.operation_type <> 'delete'
      or v_hist_op.opening_balance_id <> p_id
      or v_hist_op.execution_payload <> v_payload
    then
      raise exception 'Idempotency conflict: delete operation payload mismatch.';
    end if;

    select *
      into v_existing
      from public.opening_balances ob
     where ob.id = p_id
     for update;

    if not found or v_existing.user_id <> v_uid then
      raise exception 'Opening balance not found on server.';
    end if;
    if v_existing.conversion_reversed_at is not null then
      raise exception 'Opening balance conversion was reversed and cannot replay delete.';
    end if;
    if v_existing.deleted_at is null or v_existing.version <> v_hist_op.resulting_version then
      raise exception 'Historical delete operation % cannot be replayed against version %.',
        p_operation_id, v_existing.version;
    end if;

    return jsonb_build_object(
      'reconciled', true,
      'already_deleted', true,
      'opening_balance', row_to_json(v_existing)
    );
  end if;

  select *
    into v_existing
    from public.opening_balances ob
   where ob.id = p_id
   for update;

  if not found then
    raise exception 'Opening balance not found on server.';
  end if;
  if v_existing.user_id <> v_uid then
    raise exception 'Access denied: opening balance belongs to another user.';
  end if;
  if p_expected_server_version is distinct from v_existing.version then
    raise exception 'Concurrency conflict: expected opening balance v%, server at v%.',
      p_expected_server_version, v_existing.version;
  end if;
  if v_existing.conversion_reversed_at is not null then
    raise exception 'Opening balance conversion has already been reversed.';
  end if;
  if v_existing.deleted_at is not null then
    raise exception 'Opening balance is already deleted on server.';
  end if;

  perform set_config('evann.rpc_opening_balance_sync', '1', true);

  update public.opening_balances
     set deleted_at = v_ts,
         updated_at = greatest(v_ts, v_now),
         version = v_existing.version + 1,
         sync_write_token = 'v5:' || gen_random_uuid()::text
   where id = p_id
   returning * into v_result;

  insert into public.opening_balance_operations (
    user_id, operation_id, opening_balance_id, operation_type, resulting_version, execution_payload
  ) values (
    v_uid, p_operation_id, v_result.id, 'delete', v_result.version, v_payload
  );

  return jsonb_build_object(
    'reconciled', false,
    'already_deleted', false,
    'opening_balance', row_to_json(v_result)
  );
end;
$$;

create or replace function public.sync_reverse_opening_balance_conversion(
  p_id uuid,
  p_operation_id uuid,
  p_reversed_at timestamptz,
  p_expected_server_version integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
  v_ts timestamptz;
  v_hist_op public.opening_balance_operations%rowtype;
  v_existing public.opening_balances%rowtype;
  v_result public.opening_balances%rowtype;
  v_inc public.other_incomes%rowtype;
  v_exp public.expenses%rowtype;
  v_source_json jsonb;
  v_payload jsonb;
begin
  if v_uid is null then
    raise exception 'Authentication required.';
  end if;
  if p_id is null or p_operation_id is null then
    raise exception 'Opening balance ID and operation ID are required.';
  end if;

  v_ts := coalesce(p_reversed_at, v_now);
  perform pg_advisory_xact_lock(hashtext('opening_balance:' || v_uid::text));

  v_payload := jsonb_build_object(
    'mode', 'reverse',
    'opening_balance_id', p_id,
    'reversed_at_utc', public.evann_utc_iso(p_reversed_at),
    'expected_server_version', p_expected_server_version
  );

  select *
    into v_hist_op
    from public.opening_balance_operations op
   where op.user_id = v_uid
     and op.operation_id = p_operation_id
   limit 1;

  if found then
    if v_hist_op.operation_type <> 'reverse'
      or v_hist_op.opening_balance_id <> p_id
      or v_hist_op.execution_payload <> v_payload
    then
      raise exception 'Idempotency conflict: reverse operation payload mismatch.';
    end if;

    select *
      into v_existing
      from public.opening_balances ob
     where ob.id = p_id
     for update;

    if not found or v_existing.user_id <> v_uid then
      raise exception 'Opening balance not found on server.';
    end if;
    if v_existing.conversion_reversed_at is null or v_existing.version <> v_hist_op.resulting_version then
      raise exception 'Historical reverse operation % cannot be replayed against version %.',
        p_operation_id, v_existing.version;
    end if;

    if v_existing.converted_from_type = 'income' then
      select * into v_inc from public.other_incomes where id = v_existing.converted_from_id and user_id = v_uid;
      v_source_json := row_to_json(v_inc)::jsonb;
    else
      select * into v_exp from public.expenses where id = v_existing.converted_from_id and user_id = v_uid;
      v_source_json := row_to_json(v_exp)::jsonb;
    end if;

    return jsonb_build_object(
      'reconciled', true,
      'already_reversed', true,
      'opening_balance', row_to_json(v_existing),
      'source_type', v_existing.converted_from_type,
      'source_record', v_source_json
    );
  end if;

  select *
    into v_existing
    from public.opening_balances ob
   where ob.id = p_id
   for update;

  if not found then
    raise exception 'Opening balance not found on server.';
  end if;
  if v_existing.user_id <> v_uid then
    raise exception 'Access denied: opening balance belongs to another user.';
  end if;
  if v_existing.converted_from_type is null or v_existing.converted_from_id is null then
    raise exception 'Only converted opening balances can reverse a source record.';
  end if;

  if v_existing.deleted_at is not null then
    if v_existing.conversion_reversed_at is not null then
      raise exception 'Opening balance conversion has already been reversed by another operation (server at v%).',
        v_existing.version;
    end if;
    raise exception 'Opening balance was permanently deleted and cannot be reversed (server at v%).',
      v_existing.version;
  end if;

  if p_expected_server_version is distinct from v_existing.version then
    raise exception 'Concurrency conflict: expected opening balance v%, server at v%.',
      p_expected_server_version, v_existing.version;
  end if;

  perform set_config('evann.rpc_opening_balance_sync', '1', true);

  update public.opening_balances
     set deleted_at = v_ts,
         conversion_reversed_at = v_ts,
         updated_at = greatest(v_ts, v_now),
         version = v_existing.version + 1,
         sync_write_token = 'v5:' || gen_random_uuid()::text
   where id = p_id
   returning * into v_result;

  if v_existing.converted_from_type = 'income' then
    select *
      into v_inc
      from public.other_incomes i
     where i.id = v_existing.converted_from_id
     for update;

    if not found then
      raise exception 'Original income record not found on server.';
    end if;

    update public.other_incomes
       set deleted_at = null,
           updated_at = greatest(v_ts, v_now),
           version = v_inc.version + 1
     where id = v_existing.converted_from_id
     returning * into v_inc;
    v_source_json := row_to_json(v_inc)::jsonb;
  else
    select *
      into v_exp
      from public.expenses e
     where e.id = v_existing.converted_from_id
     for update;

    if not found then
      raise exception 'Original expense record not found on server.';
    end if;

    update public.expenses
       set deleted_at = null,
           updated_at = greatest(v_ts, v_now),
           version = v_exp.version + 1
     where id = v_existing.converted_from_id
     returning * into v_exp;
    v_source_json := row_to_json(v_exp)::jsonb;
  end if;

  insert into public.opening_balance_operations (
    user_id, operation_id, opening_balance_id, operation_type, resulting_version, execution_payload
  ) values (
    v_uid, p_operation_id, v_result.id, 'reverse', v_result.version, v_payload
  );

  return jsonb_build_object(
    'reconciled', false,
    'already_reversed', false,
    'opening_balance', row_to_json(v_result),
    'source_type', v_existing.converted_from_type,
    'source_record', v_source_json
  );
end;
$$;

revoke all on function public.evann_utc_iso(timestamptz) from public, anon;
grant execute on function public.evann_utc_iso(timestamptz) to authenticated;

revoke all on function public.sync_upsert_opening_balance(uuid, bigint, timestamptz, text, uuid, timestamptz, timestamptz, integer) from public, anon;
grant execute on function public.sync_upsert_opening_balance(uuid, bigint, timestamptz, text, uuid, timestamptz, timestamptz, integer) to authenticated;

revoke all on function public.sync_convert_to_opening_balance(uuid, text, uuid, bigint, timestamptz, text, uuid, timestamptz, timestamptz, integer, text, bigint, timestamptz) from public, anon;
grant execute on function public.sync_convert_to_opening_balance(uuid, text, uuid, bigint, timestamptz, text, uuid, timestamptz, timestamptz, integer, text, bigint, timestamptz) to authenticated;

revoke all on function public.sync_delete_opening_balance(uuid, uuid, timestamptz, integer) from public, anon;
grant execute on function public.sync_delete_opening_balance(uuid, uuid, timestamptz, integer) to authenticated;

revoke all on function public.sync_reverse_opening_balance_conversion(uuid, uuid, timestamptz, integer) from public, anon;
grant execute on function public.sync_reverse_opening_balance_conversion(uuid, uuid, timestamptz, integer) to authenticated;
