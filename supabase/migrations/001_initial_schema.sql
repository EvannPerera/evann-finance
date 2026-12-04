-- Évann Finance — Initial Supabase PostgreSQL Schema & Strict RLS Policies
-- Safe to run in Supabase SQL Editor or via Supabase CLI migrations.

create extension if not exists "pgcrypto";

-- 1. CODM Accounts
create table if not exists public.codm_accounts (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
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
  constraint codm_accounts_sold_fields_valid check (
    (status = 'unsold' and selling_amount_minor is null and sold_at is null)
    or
    (status = 'sold' and selling_amount_minor is not null and sold_at is not null)
  )
);

create index if not exists idx_codm_accounts_user_updated
  on public.codm_accounts (user_id, updated_at desc);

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

-- Enable Row Level Security on every table
alter table public.codm_accounts enable row level security;
alter table public.expenses enable row level security;
alter table public.other_incomes enable row level security;

-- Explicit table privileges (RLS enforces per-user row ownership)
revoke all on public.codm_accounts from anon;
revoke all on public.expenses from anon;
revoke all on public.other_incomes from anon;

grant usage on schema public to authenticated;
grant select, insert, update, delete on public.codm_accounts to authenticated;
grant select, insert, update, delete on public.expenses to authenticated;
grant select, insert, update, delete on public.other_incomes to authenticated;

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
