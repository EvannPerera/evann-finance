-- Évann Finance v1.0.5 — Opening Balance Management & Atomic Record Conversion
-- Non-destructive, transactional, idempotent migration.
-- Preserves all existing accounts, trades, loans, repayments, expenses, incomes, and v1.0.4 RPC protections.
-- Enforces:
--   1. Dedicated public.opening_balances table supporting signed (positive, zero, negative) minor-unit balances.
--   2. Append-only public.opening_balance_operations ledger preserving every historical operation_id & canonical payload.
--   3. Strict database constraint allowing at most one active opening balance per user.
--   4. Strict SELECT-only RLS & privilege lockdown on opening_balances and opening_balance_operations (RPC-only mutations).
--   5. Atomic conversion of an existing Other Income or Expense into an Opening Balance with OCC, UTC normalization & full payload validation.
--   6. Explicit idempotency validation for create, update, convert, delete, and reverse RPCs.
--   7. Legacy/stale client guard blocking resurrection or mutation of converted income/expense source rows even after permanent deletion.

begin;

-- 0. Canonical UTC ISO timestamp normalizer (millisecond-independent full microsecond UTC representation)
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

-- 1. Create public.opening_balances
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

-- 1b. Durable historical operation ledger (append-only per user_id + operation_id)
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

-- 2. Strict SELECT-only RLS & privileges on public.opening_balances and public.opening_balance_operations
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

-- 3. Trigger guards for opening_balances, opening_balance_operations, and converted source records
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

-- 4. Atomic Transactional Opening Balance RPCs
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

commit;
