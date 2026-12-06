-- Évann Finance v1.0.3 — Interest-Free Loans, Repayments, and CODM Purchase Funding Allocations
-- Non-destructive, transactional, idempotent migration.
-- Preserves all existing accounts, expenses, incomes, and v1.0.2 reselling protections.
-- Enforces:
--   1. Strict per-user SELECT-only RLS + RPC-only mutations on loans, repayments, allocations, and loan-funded accounts.
--   2. Server-side atomic balance & unused-borrowed vs other-funds repayment conservation (ordered FOR UPDATE locks).
--   3. Immutable parent references (loan_id, account_id) & cross-user FK checks inside SECURITY DEFINER RPCs.
--   4. Chronological date invariants (repayments & funded purchases cannot precede their loan's borrowed_at).
--   5. Deferred commit-time funding consistency (personal / borrowed / mixed / resold / deleted).
--   6. Transactional RPCs with exact expected_server_version optimistic concurrency & deadlock-free lock order.
--   7. v3: write-token app-version guard blocking outdated v1.0.1/v1.0.2 clients from modifying loan-funded data.

begin;

-- 1. Extend codm_accounts non-destructively (existing rows default to 'personal')
alter table public.codm_accounts
  add column if not exists funding_source text not null default 'personal';

alter table public.codm_accounts
  drop constraint if exists codm_accounts_funding_source_check;

alter table public.codm_accounts
  add constraint codm_accounts_funding_source_check
  check (funding_source in ('personal', 'borrowed', 'mixed'));

alter table public.codm_accounts
  drop constraint if exists codm_accounts_resold_funding_valid;

alter table public.codm_accounts
  add constraint codm_accounts_resold_funding_valid
  check (trade_type = 'purchased' or funding_source = 'personal');

-- 2. Interest-Free Loans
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

-- 3. Loan Repayments (with explicit unused_borrowed_minor vs other_funds_minor tracking)
create table if not exists public.loan_repayments (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  loan_id uuid not null references public.loans(id) on delete cascade,
  amount_minor bigint not null check (amount_minor > 0),
  unused_borrowed_minor bigint not null default 0 check (unused_borrowed_minor >= 0),
  other_funds_minor bigint not null default 0 check (other_funds_minor >= 0),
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

alter table public.loan_repayments
  add column if not exists unused_borrowed_minor bigint not null default 0;

alter table public.loan_repayments
  add column if not exists other_funds_minor bigint;

update public.loan_repayments
   set other_funds_minor = amount_minor - coalesce(unused_borrowed_minor, 0)
 where other_funds_minor is null;

alter table public.loan_repayments
  alter column other_funds_minor set not null;

alter table public.loan_repayments
  drop constraint if exists loan_repayments_unused_borrowed_check;

alter table public.loan_repayments
  add constraint loan_repayments_unused_borrowed_check
  check (unused_borrowed_minor >= 0);

alter table public.loan_repayments
  drop constraint if exists loan_repayments_other_funds_check;

alter table public.loan_repayments
  add constraint loan_repayments_other_funds_check
  check (other_funds_minor >= 0);

alter table public.loan_repayments
  drop constraint if exists loan_repayments_funding_split_check;

alter table public.loan_repayments
  add constraint loan_repayments_funding_split_check
  check (unused_borrowed_minor + other_funds_minor = amount_minor);

create index if not exists idx_loan_repayments_user_updated
  on public.loan_repayments (user_id, updated_at desc);

create index if not exists idx_loan_repayments_loan_active
  on public.loan_repayments (loan_id)
  where deleted_at is null;

-- 4. Account Funding Allocations (Normalized many-to-many between codm_accounts and loans)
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

-- 5. Enable RLS & Restrictive Privileges (SELECT-only on tables; all mutations via RPCs)
alter table public.loans enable row level security;
alter table public.loan_repayments enable row level security;
alter table public.account_funding_allocations enable row level security;

revoke all on public.loans from public, anon, authenticated;
revoke all on public.loan_repayments from public, anon, authenticated;
revoke all on public.account_funding_allocations from public, anon, authenticated;

grant select on public.loans to authenticated;
grant select on public.loan_repayments to authenticated;
grant select on public.account_funding_allocations to authenticated;

-- Strict per-user SELECT-only RLS policies for loans
drop policy if exists "loans_select_own" on public.loans;
create policy "loans_select_own"
  on public.loans for select to authenticated using (auth.uid() = user_id);

drop policy if exists "loans_insert_own" on public.loans;
drop policy if exists "loans_update_own" on public.loans;
drop policy if exists "loans_delete_own" on public.loans;

-- Strict per-user SELECT-only RLS policies for loan_repayments
drop policy if exists "loan_repayments_select_own" on public.loan_repayments;
create policy "loan_repayments_select_own"
  on public.loan_repayments for select to authenticated using (auth.uid() = user_id);

drop policy if exists "loan_repayments_insert_own" on public.loan_repayments;
drop policy if exists "loan_repayments_update_own" on public.loan_repayments;
drop policy if exists "loan_repayments_delete_own" on public.loan_repayments;

-- Strict per-user SELECT-only RLS policies for account_funding_allocations
drop policy if exists "account_funding_allocations_select_own" on public.account_funding_allocations;
create policy "account_funding_allocations_select_own"
  on public.account_funding_allocations for select to authenticated using (auth.uid() = user_id);

drop policy if exists "account_funding_allocations_insert_own" on public.account_funding_allocations;
drop policy if exists "account_funding_allocations_update_own" on public.account_funding_allocations;
drop policy if exists "account_funding_allocations_delete_own" on public.account_funding_allocations;

-- 6. Server-Side Guards, Chronological Checks & Integrity Triggers

-- 6a. Loans write, chronological, and reference guard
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

-- 6b. Loan repayments atomic balance, funding-split conservation & chronological guard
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

  -- Lock parent loan row BEFORE reading repayment/allocation sums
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

-- 6c. Account funding allocations atomic capacity, unused-borrowed conservation & immutable FK guard
-- Lock order: loans (Level 1) -> codm_accounts (Level 2) -> allocations (Level 3)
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

  -- Lock parent loan row first (Level 1), then parent account row (Level 2)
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

-- 6d. Guard codm_accounts (preserves v1.0.2 reselling + forces loan-funded writes through RPC + date checks)
drop trigger if exists trg_guard_codm_account_trade_type on public.codm_accounts;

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

create trigger trg_guard_codm_account_trade_type
  before insert or update or delete on public.codm_accounts
  for each row
  execute function public.guard_codm_account_trade_type();

-- 6e. Commit-time DEFERRABLE constraint trigger enforcing funding consistency atomically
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

    -- Hard delete / auth user cascade cleanup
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

-- 7. Transactional Synchronization RPCs (SECURITY DEFINER with strict auth.uid() ownership checks)

-- 7a. Atomically synchronize a CODM account and its complete funding allocations in one transaction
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

  -- Collect desired loan IDs first to lock all involved loans in deterministic ascending order (Level 1)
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

  -- Lock account row (Level 2) BEFORE mutating any child allocations (Level 3)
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

    -- Guarantee every currently active loan on this account was already locked in sorted Level 1 order
    if exists (
      select 1
        from public.account_funding_allocations
       where account_id = p_id
         and deleted_at is null
         and not (loan_id = any(v_locked_loan_ids))
    ) then
      raise exception 'Concurrency conflict: account % funding allocations changed concurrently; retry sync.', p_id;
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

    -- Step B: Update parent account row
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

    -- Step B (New): Insert parent account row (guard against concurrent same-ID create)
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

  -- Step C: Insert new allocations or apply increased allocations (only when account is active)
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

-- 7b. Transactional Loan Sync RPC (SECURITY DEFINER + exact expected_server_version OCC)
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

-- 7c. Transactional Loan Repayment Sync RPC (SECURITY DEFINER + parent loan ownership & unused/other split)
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

  -- Always lock parent loan row FIRST (Level 1 -> Level 3, preventing update deadlock)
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

commit;
