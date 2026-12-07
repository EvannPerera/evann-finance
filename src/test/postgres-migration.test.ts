// @vitest-environment node
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { describe, expect, it } from 'vitest';
import MIGRATION_001 from '../../supabase/migrations/001_initial_schema.sql?raw';
import MIGRATION_005 from '../../supabase/migrations/005_add_loans_and_funding.sql?raw';
import MIGRATION_006 from '../../supabase/migrations/006_add_account_trades.sql?raw';
import MIGRATION_007 from '../../supabase/migrations/007_add_opening_balances.sql?raw';

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';

const V102_BASE_SCHEMA = `
create schema if not exists auth;
create table if not exists auth.users (
  id uuid primary key,
  email text
);
create or replace function auth.uid()
returns uuid
language sql
stable
as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin;
  end if;
end $$;
grant usage on schema auth to authenticated, anon;

create table if not exists public.codm_accounts (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  trade_type text not null default 'purchased' check (trade_type in ('purchased', 'resold')),
  remark text not null,
  purchase_amount_minor bigint not null check (purchase_amount_minor >= 0),
  purchased_at timestamptz not null,
  status text not null check (status in ('unsold', 'sold')),
  selling_amount_minor bigint null check (selling_amount_minor is null or selling_amount_minor > 0),
  sold_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz null,
  version integer not null default 1 check (version >= 1),
  sync_write_token text null
);

create table if not exists public.expenses (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  remark text not null,
  amount_minor bigint not null check (amount_minor > 0),
  occurred_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz null,
  version integer not null default 1 check (version >= 1)
);

create table if not exists public.other_incomes (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  remark text not null,
  amount_minor bigint not null check (amount_minor > 0),
  occurred_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz null,
  version integer not null default 1 check (version >= 1)
);

alter table public.codm_accounts enable row level security;
alter table public.expenses enable row level security;
alter table public.other_incomes enable row level security;

revoke all on public.codm_accounts from anon;
revoke all on public.expenses from anon;
revoke all on public.other_incomes from anon;

grant usage on schema public to authenticated;
grant select, insert, update, delete on public.codm_accounts to authenticated;
grant select, insert, update, delete on public.expenses to authenticated;
grant select, insert, update, delete on public.other_incomes to authenticated;

create policy "codm_accounts_select_own" on public.codm_accounts for select to authenticated using (auth.uid() = user_id);
create policy "codm_accounts_insert_own" on public.codm_accounts for insert to authenticated with check (auth.uid() = user_id);
create policy "codm_accounts_update_own" on public.codm_accounts for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "codm_accounts_delete_own" on public.codm_accounts for delete to authenticated using (auth.uid() = user_id);
`;

async function createSupabaseAuthShim(db: PGlite) {
  await db.exec(`
    create schema if not exists auth;
    create table if not exists auth.users (
      id uuid primary key,
      email text
    );
    create or replace function auth.uid()
    returns uuid
    language sql
    stable
    as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;
    do $$
    begin
      if not exists (select 1 from pg_roles where rolname = 'anon') then
        create role anon nologin;
      end if;
      if not exists (select 1 from pg_roles where rolname = 'authenticated') then
        create role authenticated nologin;
      end if;
    end $$;
    grant usage on schema auth to authenticated, anon;
    insert into auth.users (id, email) values
      ('${USER_A}', 'usera@example.com'),
      ('${USER_B}', 'userb@example.com')
    on conflict (id) do nothing;
  `);
}

async function asRole<T>(
  db: PGlite,
  role: 'authenticated' | 'anon',
  userId: string | null,
  fn: (tx: Parameters<Parameters<PGlite['transaction']>[0]>[0]) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.exec(`set local role ${role};`);
    if (userId) {
      await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [userId]);
    } else {
      await tx.exec(`select set_config('request.jwt.claim.sub', '', true);`);
    }
    return fn(tx);
  });
}

describe('PostgreSQL real schema, migration 005, RPC-only security & unused-borrowed math (PGlite)', () => {
  it('upgrades a v1.0.2 database with Migration 005 non-destructively and is idempotent on re-run', async () => {
    const db = new PGlite();
    await db.exec(V102_BASE_SCHEMA);
    await db.exec(`
      insert into auth.users (id, email) values
        ('${USER_A}', 'usera@example.com'),
        ('${USER_B}', 'userb@example.com');
    `);

    const accPersonalId = 'aaaaaaaa-0000-4000-8000-000000000001';
    const accResoldId = 'aaaaaaaa-0000-4000-8000-000000000002';

    await asRole(db, 'authenticated', USER_A, async (tx) => {
      await tx.query(
        `insert into public.codm_accounts
          (id, user_id, trade_type, remark, purchase_amount_minor, purchased_at, status, selling_amount_minor, sold_at, version, sync_write_token)
         values
          ($1, $2, 'purchased', 'v102 Personal Account', 5000000, '2026-07-01T10:00:00Z', 'unsold', null, null, 1, null),
          ($3, $2, 'resold', 'v102 Resold Account', 3000000, '2026-07-02T10:00:00Z', 'sold', 4500000, '2026-07-02T10:00:00Z', 1, 'v2:initial-token')`,
        [accPersonalId, USER_A, accResoldId],
      );
    });

    // Execute Migration 005 once, then execute again to verify full idempotency
    await db.exec(MIGRATION_005);
    await db.exec(MIGRATION_005);

    const rows = await db.query<{
      id: string;
      trade_type: string;
      funding_source: string;
      purchase_amount_minor: string;
    }>(
      `select id, trade_type, funding_source, purchase_amount_minor from public.codm_accounts order by purchased_at asc`,
    );
    expect(rows.rows).toHaveLength(2);
    expect(rows.rows[0].trade_type).toBe('purchased');
    expect(rows.rows[0].funding_source).toBe('personal');
    expect(rows.rows[1].trade_type).toBe('resold');
    expect(rows.rows[1].funding_source).toBe('personal');

    // Legacy v1.0.2 client direct updates to personal & resold (with v2 token) continue to work
    await asRole(db, 'authenticated', USER_A, async (tx) => {
      await tx.query(
        `update public.codm_accounts
            set remark = 'v102 Edited Resold', sync_write_token = 'v2:next-token', version = 2
          where id = $1`,
        [accResoldId],
      );
    });
    await db.close();
  });

  it('enforces SELECT-only tables, RPC-only mutations, unused_borrowed conservation, immutable FKs, atomicity, and RLS on fresh 001 schema', async () => {
    const db = new PGlite({ extensions: { pgcrypto } });
    await createSupabaseAuthShim(db);
    await db.exec(MIGRATION_001);

    const loanId = 'bbbbbbbb-0000-4000-8000-000000000001';
    const loanBId = 'bbbbbbbb-0000-4000-8000-000000000002';
    const acc1Id = 'cccccccc-0000-4000-8000-000000000001';
    const alloc1Id = 'dddddddd-0000-4000-8000-000000000001';
    const acc2Id = 'cccccccc-0000-4000-8000-000000000002';
    const alloc2Id = 'dddddddd-0000-4000-8000-000000000002';
    const rep1Id = 'eeeeeeee-0000-4000-8000-000000000001';
    const rep2Id = 'eeeeeeee-0000-4000-8000-000000000002';

    // 1. Direct INSERT onto loans / loan_repayments / account_funding_allocations MUST fail for authenticated & anon
    await expect(
      asRole(db, 'authenticated', USER_A, (tx) =>
        tx.query(
          `insert into public.loans (id, user_id, lender_name, principal_amount_minor, borrowed_at, sync_write_token)
           values ($1, $2, 'Direct Hack', 100000, '2026-08-01T10:00:00Z', 'v3:x')`,
          [loanId, USER_A],
        ),
      ),
    ).rejects.toThrow(/permission denied/i);

    await expect(
      asRole(db, 'anon', null, (tx) =>
        tx.query(`select * from public.loans`),
      ),
    ).rejects.toThrow(/permission denied/i);

    // 2. Direct INSERT of a loan-funded codm_accounts row MUST be blocked by trigger (must use RPC)
    await expect(
      asRole(db, 'authenticated', USER_A, (tx) =>
        tx.query(
          `insert into public.codm_accounts
             (id, user_id, trade_type, funding_source, remark, purchase_amount_minor, purchased_at, status, version, sync_write_token)
           values ($1, $2, 'purchased', 'borrowed', 'Bypass Attempt', 4000000, '2026-08-02T10:00:00Z', 'unsold', 1, 'v3:bypass')`,
          [acc1Id, USER_A],
        ),
      ),
    ).rejects.toThrow(/transactional sync RPC/i);

    // 3. Create 100,000 LKR loan via sync_loan_record RPC (User A)
    const vLoan1 = await asRole(db, 'authenticated', USER_A, (tx) =>
      tx.query<{ v: number }>(
        `select public.sync_loan_record($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) as v`,
        [
          loanId,
          'Kamal',
          10_000_000,
          'Main loan',
          '2026-08-01T10:00:00Z',
          null,
          '2026-08-01T10:00:00Z',
          '2026-08-01T10:00:00Z',
          null,
          1,
          null,
          'v3:loan-1',
        ],
      ),
    );
    expect(vLoan1.rows[0].v).toBe(1);

    // Allocate 40,000 LKR to Account 1 atomically via sync_account_with_allocations
    const vAcc1 = await asRole(db, 'authenticated', USER_A, (tx) =>
      tx.query<{ v: number }>(
        `select public.sync_account_with_allocations($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) as v`,
        [
          acc1Id,
          'purchased',
          'borrowed',
          'Acc 1',
          4_000_000,
          '2026-08-02T10:00:00Z',
          'unsold',
          null,
          null,
          '2026-08-02T10:00:00Z',
          '2026-08-02T10:00:00Z',
          null,
          1,
          null,
          'v3:acc-1',
          JSON.stringify([
            {
              id: alloc1Id,
              loan_id: loanId,
              amount_minor: 4_000_000,
              created_at: '2026-08-02T10:00:00Z',
              updated_at: '2026-08-02T10:00:00Z',
              version: 1,
            },
          ]),
        ],
      ),
    );
    expect(vAcc1.rows[0].v).toBe(1);

    // Direct UPDATE/DELETE on loan-funded codm_accounts MUST fail (must go via RPC)
    await expect(
      asRole(db, 'authenticated', USER_A, (tx) =>
        tx.query(
          `update public.codm_accounts
              set funding_source = 'personal', version = 2, sync_write_token = 'v3:hack'
            where id = $1`,
          [acc1Id],
        ),
      ),
    ).rejects.toThrow(/transactional sync RPC/i);

    await expect(
      asRole(db, 'authenticated', USER_A, (tx) =>
        tx.query(`delete from public.codm_accounts where id = $1`, [acc1Id]),
      ),
    ).rejects.toThrow(/hard-deleted directly/i);

    // Direct UPDATE/DELETE on loans / allocations MUST fail with permission denied
    await expect(
      asRole(db, 'authenticated', USER_A, (tx) =>
        tx.query(`update public.loans set principal_amount_minor = 1 where id = $1`, [loanId]),
      ),
    ).rejects.toThrow(/permission denied/i);

    // 4. Test User's Exact Unused-Borrowed Loophole Prevention Scenario:
    // Principal = 100k, Allocated = 40k (60k unused)
    // Repay 40k from Other Funds -> remaining unused still 60k, outstanding 60k
    await asRole(db, 'authenticated', USER_A, (tx) =>
      tx.query(
        `select public.sync_loan_repayment_record($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [
          rep1Id,
          loanId,
          4_000_000,
          0,
          4_000_000,
          'Other funds repay',
          '2026-08-03T10:00:00Z',
          '2026-08-03T10:00:00Z',
          '2026-08-03T10:00:00Z',
          null,
          1,
          null,
          'v3:rep-1',
        ],
      ),
    );

    // Repay 30k from Unused Borrowed Funds -> total repaid = 70k, outstanding = 30k, unused available = 30k
    await asRole(db, 'authenticated', USER_A, (tx) =>
      tx.query(
        `select public.sync_loan_repayment_record($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [
          rep2Id,
          loanId,
          3_000_000,
          3_000_000,
          0,
          'Unused loan cash returned',
          '2026-08-04T10:00:00Z',
          '2026-08-04T10:00:00Z',
          '2026-08-04T10:00:00Z',
          null,
          1,
          null,
          'v3:rep-2',
        ],
      ),
    );

    // Allocate the remaining 30k to Account 2 -> allocated = 70k, unused_repaid = 30k => remaining unused = 0!
    await asRole(db, 'authenticated', USER_A, (tx) =>
      tx.query(
        `select public.sync_account_with_allocations($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
        [
          acc2Id,
          'purchased',
          'borrowed',
          'Acc 2',
          3_000_000,
          '2026-08-05T10:00:00Z',
          'unsold',
          null,
          null,
          '2026-08-05T10:00:00Z',
          '2026-08-05T10:00:00Z',
          null,
          1,
          null,
          'v3:acc-2',
          JSON.stringify([
            {
              id: alloc2Id,
              loan_id: loanId,
              amount_minor: 3_000_000,
              created_at: '2026-08-05T10:00:00Z',
              updated_at: '2026-08-05T10:00:00Z',
              version: 1,
            },
          ]),
        ],
      ),
    );

    // Attempting to allocate ANOTHER 30k (the old min(principal-allocated, outstanding) bug!) MUST BE REJECTED atomically!
    const acc3Id = 'cccccccc-0000-4000-8000-000000000003';
    const alloc3Id = 'dddddddd-0000-4000-8000-000000000003';
    await expect(
      asRole(db, 'authenticated', USER_A, (tx) =>
        tx.query(
          `select public.sync_account_with_allocations($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
          [
            acc3Id,
            'purchased',
            'borrowed',
            'Acc 3 Over-allocated',
            3_000_000,
            '2026-08-06T10:00:00Z',
            'unsold',
            null,
            null,
            '2026-08-06T10:00:00Z',
            '2026-08-06T10:00:00Z',
            null,
            1,
            null,
            'v3:acc-3',
            JSON.stringify([
              {
                id: alloc3Id,
                loan_id: loanId,
                amount_minor: 3_000_000,
                created_at: '2026-08-06T10:00:00Z',
                updated_at: '2026-08-06T10:00:00Z',
                version: 1,
              },
            ]),
          ],
        ),
      ),
    ).rejects.toThrow(/exceeds remaining unused loan funds \(0\)/i);

    // Atomic rollback: Acc 3 must NOT exist after rejection
    const acc3Check = await db.query(`select id from public.codm_accounts where id = $1`, [acc3Id]);
    expect(acc3Check.rows).toHaveLength(0);

    // Invalid repayment split (unused + other != amount) MUST fail
    await expect(
      asRole(db, 'authenticated', USER_A, (tx) =>
        tx.query(
          `select public.sync_loan_repayment_record($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
          [
            'eeeeeeee-0000-4000-8000-000000000099',
            loanId,
            1_000_000,
            600_000,
            300_000,
            'Bad split',
            '2026-08-06T10:00:00Z',
            '2026-08-06T10:00:00Z',
            '2026-08-06T10:00:00Z',
            null,
            1,
            null,
            'v3:bad-split',
          ],
        ),
      ),
    ).rejects.toThrow(/must equal repayment amount/i);

    // Additional unused_borrowed_minor > 0 repayment when 0 unused funds left MUST fail
    await expect(
      asRole(db, 'authenticated', USER_A, (tx) =>
        tx.query(
          `select public.sync_loan_repayment_record($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
          [
            'eeeeeeee-0000-4000-8000-000000000098',
            loanId,
            1_000_000,
            500_000,
            500_000,
            'No unused left',
            '2026-08-06T10:00:00Z',
            '2026-08-06T10:00:00Z',
            '2026-08-06T10:00:00Z',
            null,
            1,
            null,
            'v3:over-unused',
          ],
        ),
      ),
    ).rejects.toThrow(/exceeds remaining unused loan funds/i);

    // 5. Immutable FK test: cannot reassign repayment rep1Id onto another loanBId
    await asRole(db, 'authenticated', USER_A, (tx) =>
      tx.query(
        `select public.sync_loan_record($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [
          loanBId,
          'Other Lender',
          5_000_000,
          '',
          '2026-08-01T10:00:00Z',
          null,
          '2026-08-01T10:00:00Z',
          '2026-08-01T10:00:00Z',
          null,
          1,
          null,
          'v3:loan-2',
        ],
      ),
    );
    await expect(
      asRole(db, 'authenticated', USER_A, (tx) =>
        tx.query(
          `select public.sync_loan_repayment_record($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
          [
            rep1Id,
            loanBId,
            4_000_000,
            0,
            4_000_000,
            'Reassign loanId hack',
            '2026-08-03T10:00:00Z',
            '2026-08-03T10:00:00Z',
            '2026-08-06T10:00:00Z',
            null,
            2,
            1,
            'v3:rep-reassign',
          ],
        ),
      ),
    ).rejects.toThrow(/cannot be reassigned/i);

    // 6. Cross-user isolation: User B cannot read User A's loans OR mutate them via RPC
    const userBLoans = await asRole(db, 'authenticated', USER_B, (tx) =>
      tx.query(`select id from public.loans`),
    );
    expect(userBLoans.rows).toHaveLength(0);

    await expect(
      asRole(db, 'authenticated', USER_B, (tx) =>
        tx.query(
          `select public.sync_loan_repayment_record($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
          [
            'eeeeeeee-0000-4000-8000-000000000077',
            loanId,
            100_000,
            0,
            100_000,
            'Cross-user repay',
            '2026-08-06T10:00:00Z',
            '2026-08-06T10:00:00Z',
            '2026-08-06T10:00:00Z',
            null,
            1,
            null,
            'v3:cross-user',
          ],
        ),
      ),
    ).rejects.toThrow(/Cross-user loan reference/i);

    // 7. Optimistic Concurrency Control: stale expected_server_version rejected
    await expect(
      asRole(db, 'authenticated', USER_A, (tx) =>
        tx.query(
          `select public.sync_loan_repayment_record($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
          [
            rep1Id,
            loanId,
            4_000_000,
            0,
            4_000_000,
            'Stale version',
            '2026-08-03T10:00:00Z',
            '2026-08-03T10:00:00Z',
            '2026-08-06T10:00:00Z',
            null,
            2,
            99,
            'v3:stale-v',
          ],
        ),
      ),
    ).rejects.toThrow(/Concurrency conflict/i);

    await db.close();
  });

  it('allows disposable auth.users ON DELETE CASCADE cleanup for both soft-deleted and active financial records without bypassing live protections', async () => {
    const db = new PGlite({ extensions: { pgcrypto } });
    await createSupabaseAuthShim(db);
    await db.exec(MIGRATION_001);

    const USER_SOFT = '33333333-3333-4333-8333-333333333333';
    await db.exec(`insert into auth.users (id, email) values ('${USER_SOFT}', 'softqa@example.com');`);

    const loanActiveId = 'ffffffff-0000-4000-8000-000000000001';
    const loanSoftId = 'ffffffff-0000-4000-8000-000000000002';
    const loanUserBId = 'ffffffff-0000-4000-8000-000000000003';
    const accMixedId = 'ffffffff-0000-4000-8000-000000000011';
    const accResoldId = 'ffffffff-0000-4000-8000-000000000012';
    const accSoftId = 'ffffffff-0000-4000-8000-000000000013';
    const allocMixedId = 'ffffffff-0000-4000-8000-000000000021';
    const repActiveId = 'ffffffff-0000-4000-8000-000000000031';
    const repSoftId = 'ffffffff-0000-4000-8000-000000000032';

    // Seed USER_A with active loan, mixed loan-funded account, repayment, resold account, expense & income
    await asRole(db, 'authenticated', USER_A, async (tx) => {
      await tx.query(
        `select public.sync_loan_record($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [
          loanActiveId,
          'Active Lender',
          10_000_000,
          'QA loan',
          '2026-08-01T10:00:00Z',
          null,
          '2026-08-01T10:00:00Z',
          '2026-08-01T10:00:00Z',
          null,
          1,
          null,
          'v3:qa-l1',
        ],
      );
      await tx.query(
        `select public.sync_account_with_allocations($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
        [
          accMixedId,
          'purchased',
          'mixed',
          'QA Mixed Account',
          6_000_000,
          '2026-08-02T10:00:00Z',
          'unsold',
          null,
          null,
          '2026-08-02T10:00:00Z',
          '2026-08-02T10:00:00Z',
          null,
          1,
          null,
          'v3:qa-a1',
          JSON.stringify([
            {
              id: allocMixedId,
              loan_id: loanActiveId,
              amount_minor: 4_000_000,
              created_at: '2026-08-02T10:00:00Z',
              updated_at: '2026-08-02T10:00:00Z',
              version: 1,
            },
          ]),
        ],
      );
      await tx.query(
        `select public.sync_loan_repayment_record($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [
          repActiveId,
          loanActiveId,
          2_000_000,
          0,
          2_000_000,
          'QA Repay',
          '2026-08-03T10:00:00Z',
          '2026-08-03T10:00:00Z',
          '2026-08-03T10:00:00Z',
          null,
          1,
          null,
          'v3:qa-r1',
        ],
      );
      await tx.query(
        `insert into public.codm_accounts
           (id, user_id, trade_type, funding_source, remark, purchase_amount_minor, purchased_at, status, selling_amount_minor, sold_at, version, sync_write_token)
         values
           ($1, $2, 'resold', 'personal', 'QA Resold', 3000000, '2026-08-04T10:00:00Z', 'sold', 4200000, '2026-08-04T10:00:00Z', 1, 'v3:qa-resold')`,
        [accResoldId, USER_A],
      );
      await tx.query(
        `insert into public.expenses (id, user_id, remark, amount_minor, occurred_at, version)
         values ('ffffffff-0000-4000-8000-000000000041', $1, 'QA Expense', 100000, '2026-08-04T10:00:00Z', 1)`,
        [USER_A],
      );
      await tx.query(
        `insert into public.other_incomes (id, user_id, remark, amount_minor, occurred_at, version)
         values ('ffffffff-0000-4000-8000-000000000051', $1, 'QA Income', 200000, '2026-08-04T10:00:00Z', 1)`,
        [USER_A],
      );
    });

    // Seed USER_SOFT where every record is already soft-deleted (still had previously failed without RPC flag!)
    await asRole(db, 'authenticated', USER_SOFT, async (tx) => {
      await tx.query(
        `select public.sync_loan_record($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [
          loanSoftId,
          'SoftDeleted Lender',
          5_000_000,
          '',
          '2026-08-01T10:00:00Z',
          null,
          '2026-08-01T10:00:00Z',
          '2026-08-05T10:00:00Z',
          '2026-08-05T10:00:00Z',
          1,
          null,
          'v3:soft-l1',
        ],
      );
      await tx.query(
        `select public.sync_loan_repayment_record($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [
          repSoftId,
          loanSoftId,
          1_000_000,
          0,
          1_000_000,
          '',
          '2026-08-02T10:00:00Z',
          '2026-08-02T10:00:00Z',
          '2026-08-04T10:00:00Z',
          '2026-08-04T10:00:00Z',
          1,
          null,
          'v3:soft-r1',
        ],
      );
      await tx.query(
        `select public.sync_account_with_allocations($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
        [
          accSoftId,
          'purchased',
          'borrowed',
          'Soft-deleted borrowed',
          2_000_000,
          '2026-08-02T10:00:00Z',
          'unsold',
          null,
          null,
          '2026-08-02T10:00:00Z',
          '2026-08-04T10:00:00Z',
          '2026-08-04T10:00:00Z',
          1,
          null,
          'v3:soft-a1',
          '[]',
        ],
      );
    });

    // Seed USER_B with an active loan that MUST remain untouched
    await asRole(db, 'authenticated', USER_B, (tx) =>
      tx.query(
        `select public.sync_loan_record($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [
          loanUserBId,
          'Preserved User B Lender',
          8_000_000,
          '',
          '2026-08-01T10:00:00Z',
          null,
          '2026-08-01T10:00:00Z',
          '2026-08-01T10:00:00Z',
          null,
          1,
          null,
          'v3:userb-l1',
        ],
      ),
    );

    // While users exist in auth.users, direct table hard-delete protections MUST remain enforced!
    await expect(
      db.query(`delete from public.loans where id = $1`, [loanActiveId]),
    ).rejects.toThrow(/transactional sync RPCs/i);
    await expect(
      db.query(`delete from public.codm_accounts where id = $1`, [accResoldId]),
    ).rejects.toThrow(/Active reselling records cannot be hard-deleted directly/i);
    await expect(
      db.query(`delete from public.codm_accounts where id = $1`, [accMixedId]),
    ).rejects.toThrow(/Active loan-funded or traded accounts cannot be hard-deleted directly/i);

    // Delete BOTH disposable users from auth.users -> ON DELETE CASCADE cleanly removes all active and soft-deleted child records
    await db.query(`delete from auth.users where id in ($1, $2)`, [USER_A, USER_SOFT]);

    const remainingQA = await db.query<{ cnt: number }>(
      `select (
        (select count(*)::int from public.codm_accounts where user_id in ($1, $2)) +
        (select count(*)::int from public.loans where user_id in ($1, $2)) +
        (select count(*)::int from public.loan_repayments where user_id in ($1, $2)) +
        (select count(*)::int from public.account_funding_allocations where user_id in ($1, $2)) +
        (select count(*)::int from public.expenses where user_id in ($1, $2)) +
        (select count(*)::int from public.other_incomes where user_id in ($1, $2))
      ) as cnt`,
      [USER_A, USER_SOFT],
    );
    expect(remainingQA.rows[0].cnt).toBe(0);

    // USER_B data remains 100% intact
    const remainingB = await db.query<{ id: string }>(
      `select id from public.loans where user_id = $1`,
      [USER_B],
    );
    expect(remainingB.rows.map((r) => r.id)).toEqual([loanUserBId]);

    await db.close();
  });

  it('upgrades v1.0.3 via Migration 006 (idempotently), enforces trade RPCs, Personal-First attribution, cycles, rollback, OCC, and auth.users cascade', async () => {
    const db = new PGlite({ extensions: { pgcrypto } });
    await db.exec(V102_BASE_SCHEMA);
    await db.exec(`
      insert into auth.users (id, email) values
        ('${USER_A}', 'usera@example.com'),
        ('${USER_B}', 'userb@example.com')
      on conflict (id) do nothing;
    `);
    await db.exec(MIGRATION_005);

    const loan1Id = '40000000-0000-4000-8000-000000000001';
    const loan2Id = '40000000-0000-4000-8000-000000000002';
    const accAId = '41000000-0000-4000-8000-000000000001';
    const accBId = '41000000-0000-4000-8000-000000000002';
    const accCId = '41000000-0000-4000-8000-000000000003';
    const accBadId = '41000000-0000-4000-8000-000000000099';
    const allocAId = '42000000-0000-4000-8000-000000000001';
    const allocBId = '42000000-0000-4000-8000-000000000002';
    const allocBadId = '42000000-0000-4000-8000-000000000099';
    const chainId = '43000000-0000-4000-8000-000000000001';
    const trade1Id = '44000000-0000-4000-8000-000000000001';
    const trade2Id = '44000000-0000-4000-8000-000000000002';
    const tradeBadId = '44000000-0000-4000-8000-000000000099';
    const op1Id = '45000000-0000-4000-8000-000000000001';
    const op2Id = '45000000-0000-4000-8000-000000000002';
    const opBadId = '45000000-0000-4000-8000-000000000099';
    const loanBId = '46000000-0000-4000-8000-000000000001';

    // Seed v1.0.3 mixed purchased account BEFORE running Migration 006 (tests carrying_borrowed_minor backfill!)
    await asRole(db, 'authenticated', USER_A, async (tx) => {
      await tx.query(
        `select public.sync_loan_record($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [
          loan1Id,
          'L1',
          10_000_000,
          '',
          '2026-09-01T10:00:00Z',
          null,
          '2026-09-01T10:00:00Z',
          '2026-09-01T10:00:00Z',
          null,
          1,
          null,
          'v3:l1',
        ],
      );
      await tx.query(
        `select public.sync_loan_record($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [
          loan2Id,
          'L2',
          5_000_000,
          '',
          '2026-09-01T10:00:00Z',
          null,
          '2026-09-01T10:00:00Z',
          '2026-09-01T10:00:00Z',
          null,
          1,
          null,
          'v3:l2',
        ],
      );
      await tx.query(
        `select public.sync_account_with_allocations($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
        [
          accAId,
          'purchased',
          'mixed',
          'Pre-006 Mixed Origin',
          10_000_000,
          '2026-09-02T10:00:00Z',
          'unsold',
          null,
          null,
          '2026-09-02T10:00:00Z',
          '2026-09-02T10:00:00Z',
          null,
          1,
          null,
          'v3:a1',
          JSON.stringify([
            {
              id: allocAId,
              loan_id: loan1Id,
              amount_minor: 6_000_000,
              created_at: '2026-09-02T10:00:00Z',
              updated_at: '2026-09-02T10:00:00Z',
              version: 1,
            },
          ]),
        ],
      );
    });

    // Apply Migration 006 twice to verify idempotency and backfill
    await db.exec(MIGRATION_006);
    await db.exec(MIGRATION_006);

    const backfilled = await db.query<{ carrying_borrowed_minor: string }>(
      `select carrying_borrowed_minor::text from public.codm_accounts where id = $1`,
      [accAId],
    );
    expect(Number(backfilled.rows[0].carrying_borrowed_minor)).toBe(6_000_000);

    // Direct writes to account_trades and trade_in codm_accounts must be denied
    await expect(
      asRole(db, 'authenticated', USER_A, (tx) =>
        tx.query(
          `insert into public.account_trades (id, chain_id, operation_id, outgoing_account_id, incoming_account_id, trade_mode, outgoing_carrying_cost_minor, cash_received_minor, cash_paid_minor, incoming_carrying_cost_minor, realized_profit_minor, extra_funding_source, traded_at) values ($1,$2,$3,$4,$5,'direct_exchange',100,0,0,100,0,'personal',now())`,
          [tradeBadId, chainId, opBadId, accAId, accBadId],
        ),
      ),
    ).rejects.toThrow(/permission denied/i);

    await expect(
      asRole(db, 'authenticated', USER_A, (tx) =>
        tx.query(
          `insert into public.codm_accounts (id, trade_type, funding_source, remark, purchase_amount_minor, purchased_at, status, trade_chain_id, source_trade_id, carrying_borrowed_minor, version, sync_write_token) values ($1,'trade_in','personal','Fake TradeIn',1000,now(),'unsold',$2,$3,0,1,'v4:bad')`,
          [accBadId, chainId, tradeBadId],
        ),
      ),
    ).rejects.toThrow(/transactional sync RPC/i);

    // Atomic rollback: extra allocation exceeds Loan 2 remaining available (6,000,000 > 5,000,000) -> rolls back BOTH outgoing & incoming!
    await expect(
      asRole(db, 'authenticated', USER_A, (tx) =>
        tx.query(
          `select public.sync_execute_account_trade($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
          [
            tradeBadId,
            opBadId,
            chainId,
            accAId,
            accBadId,
            'Should Rollback',
            'pay_cash',
            6_000_000,
            'borrowed',
            null,
            '',
            '2026-09-05T10:00:00Z',
            1,
            'v4:trade-fail',
            JSON.stringify([{ id: allocBadId, loan_id: loan2Id, amount_minor: 6_000_000 }]),
          ],
        ),
      ),
    ).rejects.toThrow(/exceeds remaining unused loan funds/i);

    const outAfterRollback = await db.query<{ status: string }>(
      `select status from public.codm_accounts where id = $1`,
      [accAId],
    );
    expect(outAfterRollback.rows[0].status).toBe('unsold');

    // Hop 1 (Example F): Mixed Origin (40k personal + 60k L1) + 20k extra L2 borrowed -> B = 120k (40k personal, 80k borrowed, mixed)
    const hop1Res = await asRole(db, 'authenticated', USER_A, (tx) =>
      tx.query<{ res: { reconciled: boolean; incoming_account: { carrying_borrowed_minor: number; purchase_amount_minor: number; funding_source: string } } }>(
        `select public.sync_execute_account_trade($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) as res`,
        [
          trade1Id,
          op1Id,
          chainId,
          accAId,
          accBId,
          'Account B (Trade-In)',
          'pay_cash',
          2_000_000,
          'borrowed',
          15_000_000,
          'Added 20k from L2',
          '2026-09-05T10:00:00Z',
          1,
          'v4:hop1',
          JSON.stringify([{ id: allocBId, loan_id: loan2Id, amount_minor: 2_000_000 }]),
        ],
      ),
    );
    expect(hop1Res.rows[0].res.reconciled).toBe(false);
    expect(hop1Res.rows[0].res.incoming_account.purchase_amount_minor).toBe(12_000_000);
    expect(hop1Res.rows[0].res.incoming_account.carrying_borrowed_minor).toBe(8_000_000);
    expect(hop1Res.rows[0].res.incoming_account.funding_source).toBe('mixed');

    // Intentionally duplicated chainId on an unrelated root purchased account MUST fail
    const accUnrelatedRootId = '41000000-0000-4000-8000-000000000088';
    const accUnrelatedInId = '41000000-0000-4000-8000-000000000089';
    await asRole(db, 'authenticated', USER_A, (tx) =>
      tx.query(
        `select public.sync_account_with_allocations($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
        [
          accUnrelatedRootId,
          'purchased',
          'personal',
          'Unrelated Root',
          2_000_000,
          '2026-09-02T10:00:00Z',
          'unsold',
          null,
          null,
          '2026-09-02T10:00:00Z',
          '2026-09-02T10:00:00Z',
          null,
          1,
          null,
          'v4:unrelated-root',
          '[]',
        ],
      ),
    );
    await expect(
      asRole(db, 'authenticated', USER_A, (tx) =>
        tx.query(
          `select public.sync_execute_account_trade($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
          [
            '44000000-0000-4000-8000-000000000088',
            '45000000-0000-4000-8000-000000000088',
            chainId,
            accUnrelatedRootId,
            accUnrelatedInId,
            'Hijacked Chain',
            'direct_exchange',
            0,
            'personal',
            null,
            '',
            '2026-09-06T10:00:00Z',
            1,
            'v4:dup-chain',
            '[]',
          ],
        ),
      ),
    ).rejects.toThrow(/Duplicate trade chain identity/i);

    // Server generates a distinct unique chain_id automatically when p_chain_id = null on root trade
    const accServerChainOutId = '41000000-0000-4000-8000-000000000091';
    const accServerChainInId = '41000000-0000-4000-8000-000000000092';
    const serverChainTradeId = '44000000-0000-4000-8000-000000000091';
    const serverChainOpId = '45000000-0000-4000-8000-000000000091';
    await asRole(db, 'authenticated', USER_A, (tx) =>
      tx.query(
        `select public.sync_account_with_allocations($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
        [
          accServerChainOutId,
          'purchased',
          'personal',
          'Server Chain Root',
          2_500_000,
          '2026-09-02T10:00:00Z',
          'unsold',
          null,
          null,
          '2026-09-02T10:00:00Z',
          '2026-09-02T10:00:00Z',
          null,
          1,
          null,
          'v4:srv-chain-root',
          '[]',
        ],
      ),
    );
    const serverChainRes = await asRole(db, 'authenticated', USER_A, (tx) =>
      tx.query<{ res: { trade: { chain_id: string }; incoming_account: { trade_chain_id: string } } }>(
        `select public.sync_execute_account_trade($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) as res`,
        [
          serverChainTradeId,
          serverChainOpId,
          null,
          accServerChainOutId,
          accServerChainInId,
          'Server Chain Child',
          'direct_exchange',
          0,
          'personal',
          null,
          'Server-generated chain',
          '2026-09-06T10:00:00Z',
          1,
          'v4:srv-chain-exec',
          '[]',
        ],
      ),
    );
    expect(serverChainRes.rows[0].res.trade.chain_id).toMatch(/^[0-9a-f-]{36}$/i);
    expect(serverChainRes.rows[0].res.trade.chain_id).not.toBe(chainId);
    expect(serverChainRes.rows[0].res.incoming_account.trade_chain_id).toBe(
      serverChainRes.rows[0].res.trade.chain_id,
    );

    // Invalid payload: direct_exchange with nonzero cash MUST be rejected immediately
    await expect(
      asRole(db, 'authenticated', USER_A, (tx) =>
        tx.query(
          `select public.sync_execute_account_trade($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
          [
            tradeBadId,
            op1Id,
            chainId,
            accAId,
            accBId,
            'Bad Direct Exchange Cash',
            'direct_exchange',
            500_000,
            'personal',
            null,
            '',
            '2026-09-05T10:00:00Z',
            1,
            'v4:bad-direct-cash',
            '[]',
          ],
        ),
      ),
    ).rejects.toThrow(/Direct exchange cannot have non-zero cash/i);

    // Edit mutable incoming_account remark and trade notes -> immutable execution_payload replay MUST still succeed!
    await asRole(db, 'authenticated', USER_A, async (tx) => {
      await tx.query(
        `select public.sync_account_with_allocations($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
        [
          accBId,
          'trade_in',
          'mixed',
          'Account B (Edited Remark Later)',
          12_000_000,
          '2026-09-05T10:00:00Z',
          'unsold',
          null,
          null,
          '2026-09-05T10:00:00Z',
          '2026-09-05T11:00:00Z',
          null,
          2,
          1,
          'v4:edit-in-remark',
          '[]',
          8_000_000,
          15_000_000,
        ],
      );
      await tx.query(
        `select public.sync_update_account_trade_metadata($1,$2,$3,$4,$5,$6)`,
        [trade1Id, 'Updated Notes After Trade', 16_000_000, '2026-09-05T11:05:00Z', 1, 'v4:edit-t1-notes'],
      );
    });

    // Idempotent operation_id replay returns reconciled = true when canonical payload matches (despite remark & note edits!)
    const replayRes = await asRole(db, 'authenticated', USER_A, (tx) =>
      tx.query<{ res: { reconciled: boolean; already_applied: boolean } }>(
        `select public.sync_execute_account_trade($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) as res`,
        [
          trade1Id,
          op1Id,
          chainId,
          accAId,
          accBId,
          'Account B (Trade-In)',
          'pay_cash',
          2_000_000,
          'borrowed',
          15_000_000,
          'Added 20k from L2',
          '2026-09-05T10:00:00+00:00',
          1,
          'v4:hop1-replay',
          JSON.stringify([{ id: allocBId, loan_id: loan2Id, amount_minor: 2_000_000 }]),
        ],
      ),
    );
    expect(replayRes.rows[0].res.reconciled).toBe(true);
    expect(replayRes.rows[0].res.already_applied).toBe(true);

    // Repeated operation_id with altered trade_id, altered chain_id, altered alloc id, or altered cash MUST reject!
    await expect(
      asRole(db, 'authenticated', USER_A, (tx) =>
        tx.query(
          `select public.sync_execute_account_trade($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
          [
            tradeBadId,
            op1Id,
            chainId,
            accAId,
            accBId,
            'Account B (Trade-In)',
            'pay_cash',
            2_000_000,
            'borrowed',
            15_000_000,
            'Added 20k from L2',
            '2026-09-05T10:00:00Z',
            1,
            'v4:hop1-replay-diff-tradeid',
            JSON.stringify([{ id: allocBId, loan_id: loan2Id, amount_minor: 2_000_000 }]),
          ],
        ),
      ),
    ).rejects.toThrow(/Idempotency conflict/i);

    await expect(
      asRole(db, 'authenticated', USER_A, (tx) =>
        tx.query(
          `select public.sync_execute_account_trade($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
          [
            trade1Id,
            op1Id,
            serverChainRes.rows[0].res.trade.chain_id,
            accAId,
            accBId,
            'Account B (Trade-In)',
            'pay_cash',
            2_000_000,
            'borrowed',
            15_000_000,
            'Added 20k from L2',
            '2026-09-05T10:00:00Z',
            1,
            'v4:hop1-replay-diff-chainid',
            JSON.stringify([{ id: allocBId, loan_id: loan2Id, amount_minor: 2_000_000 }]),
          ],
        ),
      ),
    ).rejects.toThrow(/Idempotency conflict/i);

    await expect(
      asRole(db, 'authenticated', USER_A, (tx) =>
        tx.query(
          `select public.sync_execute_account_trade($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
          [
            trade1Id,
            op1Id,
            chainId,
            accAId,
            accBId,
            'Account B (Trade-In)',
            'pay_cash',
            2_000_000,
            'borrowed',
            15_000_000,
            'Added 20k from L2',
            '2026-09-05T10:00:00Z',
            1,
            'v4:hop1-replay-diff-allocid',
            JSON.stringify([{ id: allocBadId, loan_id: loan2Id, amount_minor: 2_000_000 }]),
          ],
        ),
      ),
    ).rejects.toThrow(/Idempotency conflict/i);

    await expect(
      asRole(db, 'authenticated', USER_A, (tx) =>
        tx.query(
          `select public.sync_execute_account_trade($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
          [
            trade1Id,
            op1Id,
            chainId,
            accAId,
            accBId,
            'Account B (Trade-In)',
            'pay_cash',
            3_000_000,
            'borrowed',
            15_000_000,
            'Added 20k from L2',
            '2026-09-05T10:00:00Z',
            1,
            'v4:hop1-replay-diff',
            JSON.stringify([{ id: allocBId, loan_id: loan2Id, amount_minor: 3_000_000 }]),
          ],
        ),
      ),
    ).rejects.toThrow(/Idempotency conflict/i);

    // Invalid split replay (borrowed with empty allocations) rejects structural validation; valid loan swap throws Idempotency conflict!
    await expect(
      asRole(db, 'authenticated', USER_A, (tx) =>
        tx.query(
          `select public.sync_execute_account_trade($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
          [
            trade1Id,
            op1Id,
            chainId,
            accAId,
            accBId,
            'Account B (Trade-In)',
            'pay_cash',
            2_000_000,
            'borrowed',
            15_000_000,
            'Added 20k from L2',
            '2026-09-05T10:00:00Z',
            1,
            'v4:hop1-replay-invalid-split',
            '[]',
          ],
        ),
      ),
    ).rejects.toThrow(/Borrowed trade cash allocations must equal extra cash paid/i);

    await expect(
      asRole(db, 'authenticated', USER_A, (tx) =>
        tx.query(
          `select public.sync_execute_account_trade($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
          [
            trade1Id,
            op1Id,
            chainId,
            accAId,
            accBId,
            'Account B (Trade-In)',
            'pay_cash',
            2_000_000,
            'borrowed',
            15_000_000,
            'Added 20k from L2',
            '2026-09-05T10:00:00Z',
            1,
            'v4:hop1-replay-diff-loan',
            JSON.stringify([{ id: allocBId, loan_id: loan1Id, amount_minor: 2_000_000 }]),
          ],
        ),
      ),
    ).rejects.toThrow(/Idempotency conflict/i);

    // Programmatically verify sync_execute_account_trade locks Level 1 (loans) -> Level 2 (codm_accounts) -> Level 3 (account_trades)
    const execDef = await db.query<{ def: string }>(
      `select pg_get_functiondef('public.sync_execute_account_trade(uuid,uuid,uuid,uuid,uuid,text,text,bigint,text,bigint,text,timestamptz,integer,text,jsonb)'::regprocedure) as def`,
    );
    const fnBody = execDef.rows[0].def.toLowerCase();
    const lockLoansIdx = fnBody.indexOf('from public.loans');
    const lockAccIdx = fnBody.indexOf('from public.codm_accounts');
    const lockTradeIdx = fnBody.indexOf('and operation_id = p_operation_id\n     for update');
    expect(lockLoansIdx).toBeGreaterThan(-1);
    expect(lockAccIdx).toBeGreaterThan(lockLoansIdx);
    expect(lockTradeIdx).toBeGreaterThan(lockAccIdx);

    // Verify single non-overloaded sync_account_with_allocations RPC (zero PGRST203 ambiguity)
    // and legacy 16-arg call works on ordinary purchased/resold records while rejecting v3 writes on trade records!
    const rpcOverloadCount = await db.query<{ cnt: number }>(
      `select count(*)::int as cnt
         from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and p.proname = 'sync_account_with_allocations'`,
    );
    expect(rpcOverloadCount.rows[0].cnt).toBe(1);

    const legacyV3PurchasedId = '49000000-0000-4000-8000-000000000001';
    await asRole(db, 'authenticated', USER_A, async (tx) => {
      const committedVer = await tx.query<{ v: number }>(
        `select public.sync_account_with_allocations($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) as v`,
        [
          legacyV3PurchasedId,
          'purchased',
          'personal',
          'v1.0.3 Compatible 16-Arg Account',
          1_500_000,
          '2026-09-02T10:00:00Z',
          'unsold',
          null,
          null,
          '2026-09-02T10:00:00Z',
          '2026-09-02T10:00:00Z',
          null,
          1,
          null,
          'v3:compat-16arg',
          '[]',
        ],
      );
      expect(committedVer.rows[0].v).toBe(1);
    });

    // Legacy v3 direct SQL update on a traded account MUST also be rejected
    await expect(
      asRole(db, 'authenticated', USER_A, (tx) =>
        tx.query(
          `update public.codm_accounts set status = 'unsold', traded_at = null, sync_write_token = 'v3:bypass' where id = $1`,
          [accAId],
        ),
      ),
    ).rejects.toThrow(/transactional sync RPC/i);

    // Legacy v3 client RPC update MUST be rejected on traded / trade_in records!
    await expect(
      asRole(db, 'authenticated', USER_A, (tx) =>
        tx.query(
          `select public.sync_account_with_allocations($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
          [
            accBId,
            'trade_in',
            'mixed',
            'Legacy Tamper',
            12_000_000,
            '2026-09-05T10:00:00Z',
            'unsold',
            null,
            null,
            '2026-09-05T10:00:00Z',
            '2026-09-06T10:00:00Z',
            null,
            4,
            3,
            'v3:legacy-blocked',
            '[]',
          ],
        ),
      ),
    ).rejects.toThrow(/v1\.0\.4/i);

    // Downstream trade MUST reject a mismatched/forged chain_id (cannot leave legitimate parent chain)
    await expect(
      asRole(db, 'authenticated', USER_A, (tx) =>
        tx.query(
          `select public.sync_execute_account_trade($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
          [
            tradeBadId,
            op2Id,
            serverChainRes.rows[0].res.trade.chain_id,
            accBId,
            accBadId,
            'Forged Downstream Chain',
            'receive_cash',
            5_000_000,
            'personal',
            null,
            '',
            '2026-09-08T10:00:00Z',
            3,
            'v4:forged-downstream-chain',
            '[]',
          ],
        ),
      ),
    ).rejects.toThrow(/legitimate parent chain identity/i);

    // Hop 2 (Example F continued): B -> C + 50k cash received -> C carries 70k (all 70k borrowed via Personal-First)
    const hop2Res = await asRole(db, 'authenticated', USER_A, (tx) =>
      tx.query<{ res: { incoming_account: { purchase_amount_minor: number; carrying_borrowed_minor: number; funding_source: string } } }>(
        `select public.sync_execute_account_trade($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) as res`,
        [
          trade2Id,
          op2Id,
          chainId,
          accBId,
          accCId,
          'Account C',
          'receive_cash',
          5_000_000,
          'personal',
          null,
          'Cash recovered',
          '2026-09-08T10:00:00Z',
          3,
          'v4:hop2',
          '[]',
        ],
      ),
    );
    expect(hop2Res.rows[0].res.incoming_account.purchase_amount_minor).toBe(7_000_000);
    expect(hop2Res.rows[0].res.incoming_account.carrying_borrowed_minor).toBe(7_000_000);
    expect(hop2Res.rows[0].res.incoming_account.funding_source).toBe('borrowed');

    // Legacy v3 client still works cleanly on normal loan-funded purchased accounts (edit + sell via 16-arg RPC)
    const legacyLoanFundedId = '49000000-0000-4000-8000-000000000002';
    const legacyLoanAllocId = '49000000-0000-4000-8000-000000000003';
    await asRole(db, 'authenticated', USER_A, async (tx) => {
      const vCreated = await tx.query<{ v: number }>(
        `select public.sync_account_with_allocations($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) as v`,
        [
          legacyLoanFundedId,
          'purchased',
          'borrowed',
          'v1.0.3 Loan Account',
          1_000_000,
          '2026-09-02T10:00:00Z',
          'unsold',
          null,
          null,
          '2026-09-02T10:00:00Z',
          '2026-09-02T10:00:00Z',
          null,
          1,
          null,
          'v3:loan-compat-create',
          JSON.stringify([
            {
              id: legacyLoanAllocId,
              loan_id: loan2Id,
              amount_minor: 1_000_000,
              created_at: '2026-09-02T10:00:00Z',
              updated_at: '2026-09-02T10:00:00Z',
              version: 1,
            },
          ]),
        ],
      );
      expect(vCreated.rows[0].v).toBe(1);

      const vSold = await tx.query<{ v: number }>(
        `select public.sync_account_with_allocations($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) as v`,
        [
          legacyLoanFundedId,
          'purchased',
          'borrowed',
          'v1.0.3 Loan Account Sold',
          1_000_000,
          '2026-09-02T10:00:00Z',
          'sold',
          1_400_000,
          '2026-09-09T10:00:00Z',
          '2026-09-02T10:00:00Z',
          '2026-09-09T10:00:00Z',
          null,
          2,
          1,
          'v3:loan-compat-sell',
          JSON.stringify([
            {
              id: legacyLoanAllocId,
              loan_id: loan2Id,
              amount_minor: 1_000_000,
              created_at: '2026-09-02T10:00:00Z',
              updated_at: '2026-09-09T10:00:00Z',
              version: 1,
            },
          ]),
        ],
      );
      expect(vSold.rows[0].v).toBe(2);
    });

    // Cross-user isolation: USER_B sees 0 trades and cannot modify USER_A trade
    const userBReads = await asRole(db, 'authenticated', USER_B, (tx) =>
      tx.query<{ id: string }>(`select id from public.account_trades`),
    );
    expect(userBReads.rows).toHaveLength(0);
    await expect(
      asRole(db, 'authenticated', USER_B, (tx) =>
        tx.query(
          `select public.sync_update_account_trade_metadata($1,$2,$3,$4,$5,$6)`,
          [trade2Id, 'Hijack', null, '2026-09-09T10:00:00Z', 1, 'v4:hijack'],
        ),
      ),
    ).rejects.toThrow(/Cross-user/i);

    // Intermediate undo (trade1Id) MUST fail while downstream trade2Id exists
    await expect(
      asRole(db, 'authenticated', USER_A, (tx) =>
        tx.query(
          `select public.sync_undo_account_trade($1,$2,$3,$4,$5,$6)`,
          [trade1Id, 2, 2, 4, '2026-09-09T10:00:00Z', 'v4:undo-mid'],
        ),
      ),
    ).rejects.toThrow(/already been sold or traded further/i);

    // Metadata edit succeeds with exact OCC, then undo latest trade2Id restores B cleanly
    await asRole(db, 'authenticated', USER_A, async (tx) => {
      await tx.query(
        `select public.sync_update_account_trade_metadata($1,$2,$3,$4,$5,$6)`,
        [trade2Id, 'Updated Trade Note', 9_000_000, '2026-09-09T10:00:00Z', 1, 'v4:meta'],
      );
      await tx.query(
        `select public.sync_undo_account_trade($1,$2,$3,$4,$5,$6)`,
        [trade2Id, 2, 4, 2, '2026-09-10T10:00:00Z', 'v4:undo-top'],
      );
    });
    const bRestored = await db.query<{ status: string }>(
      `select status from public.codm_accounts where id = $1`,
      [accBId],
    );
    expect(bRestored.rows[0].status).toBe('unsold');

    // Replaying an already-undone operation_id (trade2Id / op2Id) MUST fail remotely and MUST NOT reactivate trade2Id or accCId!
    await expect(
      asRole(db, 'authenticated', USER_A, (tx) =>
        tx.query(
          `select public.sync_execute_account_trade($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
          [
            trade2Id,
            op2Id,
            chainId,
            accBId,
            accCId,
            'Account C',
            'receive_cash',
            5_000_000,
            'personal',
            null,
            'Cash recovered',
            '2026-09-08T10:00:00Z',
            3,
            'v4:replay-undone-op2',
            '[]',
          ],
        ),
      ),
    ).rejects.toThrow(/already been undone and cannot be replayed or reactivated/i);
    const undoneStateCheck = await db.query<{ t_del: string | null; in_del: string | null; out_status: string }>(
      `select t.deleted_at::text as t_del, i.deleted_at::text as in_del, o.status as out_status
         from public.account_trades t
         join public.codm_accounts i on i.id = t.incoming_account_id
         join public.codm_accounts o on o.id = t.outgoing_account_id
        where t.id = $1`,
      [trade2Id],
    );
    expect(undoneStateCheck.rows[0].t_del).not.toBeNull();
    expect(undoneStateCheck.rows[0].in_del).not.toBeNull();
    expect(undoneStateCheck.rows[0].out_status).toBe('unsold');

    // Concurrent/second trade attempt against already-traded accAId (even with fresh opId) MUST fail
    await expect(
      asRole(db, 'authenticated', USER_A, (tx) =>
        tx.query(
          `select public.sync_execute_account_trade($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
          [
            tradeBadId,
            '45000000-0000-4000-8000-000000000077',
            chainId,
            accAId,
            accBadId,
            'Double Trade Attempt',
            'direct_exchange',
            0,
            'personal',
            null,
            '',
            '2026-09-11T10:00:00Z',
            1,
            'v4:double-trade',
            '[]',
          ],
        ),
      ),
    ).rejects.toThrow(/Only unsold owned accounts/i);

    // Concurrent stale-version sale attempt against already-traded accAId MUST fail OCC
    await expect(
      asRole(db, 'authenticated', USER_A, (tx) =>
        tx.query(
          `select public.sync_account_with_allocations($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
          [
            accAId,
            'purchased',
            'mixed',
            'Stale Sale After Trade',
            10_000_000,
            '2026-09-02T10:00:00Z',
            'sold',
            12_000_000,
            '2026-09-11T10:00:00Z',
            '2026-09-02T10:00:00Z',
            '2026-09-11T10:00:00Z',
            null,
            2,
            1,
            'v4:stale-sale',
            '[]',
          ],
        ),
      ),
    ).rejects.toThrow(/Concurrency conflict/i);

    // Undo trade1Id restores accAId to unsold AND frees L2's extra 2M while L1's original 6M stays allocated!
    await asRole(db, 'authenticated', USER_A, (tx) =>
      tx.query(
        `select public.sync_undo_account_trade($1,$2,$3,$4,$5,$6)`,
        [trade1Id, 2, 2, 5, '2026-09-12T10:00:00Z', 'v4:undo-hop1'],
      ),
    );
    const trade1RemainingAllocs = await db.query<{ cnt: number }>(
      `select count(*)::int as cnt from public.account_funding_allocations where trade_id = $1 and deleted_at is null`,
      [trade1Id],
    );
    expect(trade1RemainingAllocs.rows[0].cnt).toBe(0);
    const l2RemainingActiveAllocs = await db.query<{ total: string }>(
      `select coalesce(sum(amount_minor), 0)::text as total from public.account_funding_allocations where loan_id = $1 and deleted_at is null`,
      [loan2Id],
    );
    expect(Number(l2RemainingActiveAllocs.rows[0].total)).toBe(1_000_000);
    const l1ActiveAllocsPreserved = await db.query<{ total: string }>(
      `select coalesce(sum(amount_minor), 0)::text as total from public.account_funding_allocations where loan_id = $1 and deleted_at is null`,
      [loan1Id],
    );
    expect(Number(l1ActiveAllocsPreserved.rows[0].total)).toBe(6_000_000);

    // Reusing an undone chain's chain_id on an unrelated root account MUST still be rejected
    await expect(
      asRole(db, 'authenticated', USER_A, (tx) =>
        tx.query(
          `select public.sync_execute_account_trade($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
          [
            '44000000-0000-4000-8000-000000000095',
            '45000000-0000-4000-8000-000000000095',
            chainId,
            accUnrelatedRootId,
            '41000000-0000-4000-8000-000000000095',
            'Reused Undone Chain',
            'direct_exchange',
            0,
            'personal',
            null,
            '',
            '2026-09-13T10:00:00Z',
            1,
            'v4:reuse-undone-chain',
            '[]',
          ],
        ),
      ),
    ).rejects.toThrow(/Duplicate trade chain identity/i);

    // Seed USER_B loan so we verify USER_A cascade leaves USER_B 100% untouched
    await asRole(db, 'authenticated', USER_B, (tx) =>
      tx.query(
        `select public.sync_loan_record($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [
          loanBId,
          'User B Kept',
          3_000_000,
          '',
          '2026-09-01T10:00:00Z',
          null,
          '2026-09-01T10:00:00Z',
          '2026-09-01T10:00:00Z',
          null,
          1,
          null,
          'v4:ub',
        ],
      ),
    );

    // Delete auth.users USER_A -> ON DELETE CASCADE deletes all trades, trade_in, traded, allocations, and loans!
    await db.query(`delete from auth.users where id = $1`, [USER_A]);
    const remainingUserA = await db.query<{ cnt: number }>(
      `select (
        (select count(*)::int from public.codm_accounts where user_id = $1) +
        (select count(*)::int from public.account_trades where user_id = $1) +
        (select count(*)::int from public.account_funding_allocations where user_id = $1) +
        (select count(*)::int from public.loans where user_id = $1)
      ) as cnt`,
      [USER_A],
    );
    expect(remainingUserA.rows[0].cnt).toBe(0);

    const remainingUserB = await db.query<{ id: string }>(
      `select id from public.loans where user_id = $1`,
      [USER_B],
    );
    expect(remainingUserB.rows.map((r) => r.id)).toEqual([loanBId]);

    await db.close();

    // Also verify fresh MIGRATION_001 executes completely cleanly from empty DB
    const freshDb = new PGlite({ extensions: { pgcrypto } });
    await createSupabaseAuthShim(freshDb);
    await freshDb.exec(MIGRATION_001);
    const hasTradesTable = await freshDb.query<{ exists: boolean }>(
      `select to_regclass('public.account_trades') is not null as exists`,
    );
    expect(hasTradesTable.rows[0].exists).toBe(true);
    const hasObTable = await freshDb.query<{ exists: boolean }>(
      `select to_regclass('public.opening_balances') is not null as exists`,
    );
    expect(hasObTable.rows[0].exists).toBe(true);
    await freshDb.close();
  });

  it('upgrades via Migration 007 (idempotently), enforces opening_balances RPC security, atomic conversion, stale-client guard, OCC, and cascade delete', async () => {
    const db = new PGlite({ extensions: { pgcrypto } });
    await createSupabaseAuthShim(db);
    await db.exec(V102_BASE_SCHEMA);
    await db.exec(`
      create policy "other_incomes_select_own" on public.other_incomes for select to authenticated using (auth.uid() = user_id);
      create policy "other_incomes_insert_own" on public.other_incomes for insert to authenticated with check (auth.uid() = user_id);
      create policy "other_incomes_update_own" on public.other_incomes for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
      create policy "expenses_select_own" on public.expenses for select to authenticated using (auth.uid() = user_id);
      create policy "expenses_insert_own" on public.expenses for insert to authenticated with check (auth.uid() = user_id);
      create policy "expenses_update_own" on public.expenses for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
    `);
    await db.exec(MIGRATION_005);
    await db.exec(MIGRATION_006);
    await db.exec(MIGRATION_007);
    // Idempotent re-run must succeed cleanly
    await db.exec(MIGRATION_007);

    // Anon and direct authenticated INSERT/UPDATE/DELETE on opening_balances MUST be rejected
    await expect(
      asRole(db, 'anon', null, (tx) => tx.query(`select * from public.opening_balances`)),
    ).rejects.toThrow();

    const obA = 'aaaa0007-0001-4000-8000-000000000001';
    const opA = 'aaaa0007-0001-4000-8000-000000000002';
    const obDup = 'aaaa0007-0001-4000-8000-000000000003';
    const opDup = 'aaaa0007-0001-4000-8000-000000000004';
    const incA = 'aaaa0007-0001-4000-8000-000000000005';
    const obConv = 'aaaa0007-0001-4000-8000-000000000006';
    const opConv = 'aaaa0007-0001-4000-8000-000000000007';
    const obB = 'bbbb0007-0001-4000-8000-000000000001';
    const opB = 'bbbb0007-0001-4000-8000-000000000002';

    await expect(
      asRole(db, 'authenticated', USER_A, (tx) =>
        tx.query(
          `insert into public.opening_balances (id, user_id, amount_minor, effective_at, operation_id)
           values ($1, $2, 6000000, now(), $3)`,
          [obA, USER_A, opA],
        ),
      ),
    ).rejects.toThrow();

    // Upsert negative opening balance cleanly, then verify idempotent replay + OCC
    await asRole(db, 'authenticated', USER_A, (tx) =>
      tx.query(
        `select public.sync_upsert_opening_balance($1,$2,$3,$4,$5,$6,$7,$8)`,
        [obA, -500_000, '2026-11-01T10:00:00Z', 'Initial deficit', opA, '2026-11-01T10:00:00Z', '2026-11-01T10:00:00Z', null],
      ),
    );

    const replay = await asRole(db, 'authenticated', USER_A, (tx) =>
      tx.query<{ res: { reconciled: boolean; already_applied: boolean } }>(
        `select public.sync_upsert_opening_balance($1,$2,$3,$4,$5,$6,$7,$8) as res`,
        [obA, -500_000, '2026-11-01T10:00:00Z', 'Initial deficit', opA, '2026-11-01T10:00:00Z', '2026-11-01T10:00:00Z', null],
      ),
    );
    expect(replay.rows[0].res.reconciled).toBe(true);

    // Altered payload under same operation_id MUST fail
    await expect(
      asRole(db, 'authenticated', USER_A, (tx) =>
        tx.query(
          `select public.sync_upsert_opening_balance($1,$2,$3,$4,$5,$6,$7,$8)`,
          [obA, 999_999, '2026-11-01T10:00:00Z', 'Tampered', opA, '2026-11-01T10:00:00Z', '2026-11-01T10:00:00Z', null],
        ),
      ),
    ).rejects.toThrow(/Idempotency conflict/i);

    // Duplicate second active opening balance for USER_A MUST be rejected
    await expect(
      asRole(db, 'authenticated', USER_A, (tx) =>
        tx.query(
          `select public.sync_upsert_opening_balance($1,$2,$3,$4,$5,$6,$7,$8)`,
          [obDup, 100_000, '2026-11-02T10:00:00Z', 'Second active', opDup, '2026-11-02T10:00:00Z', '2026-11-02T10:00:00Z', null],
        ),
      ),
    ).rejects.toThrow(/already exists/i);

    // Stale OCC update rejected, valid OCC update succeeds, and durable operation log keeps opA & opEdit!
    await expect(
      asRole(db, 'authenticated', USER_A, (tx) =>
        tx.query(
          `select public.sync_upsert_opening_balance($1,$2,$3,$4,$5,$6,$7,$8)`,
          [obA, 6_000_000, '2026-11-01T10:00:00Z', 'Fix', opDup, '2026-11-01T10:00:00Z', '2026-11-03T10:00:00Z', 99],
        ),
      ),
    ).rejects.toThrow(/Concurrency conflict/i);

    const opEdit1 = 'aaaa0007-0001-4000-8000-000000000101';
    const updOk = await asRole(db, 'authenticated', USER_A, (tx) =>
      tx.query<{ res: { opening_balance: { version: number; amount_minor: number } } }>(
        `select public.sync_upsert_opening_balance($1,$2,$3,$4,$5,$6,$7,$8) as res`,
        [obA, -250_000, '2026-11-01T10:00:00Z', 'Adjusted deficit', opEdit1, '2026-11-01T10:00:00Z', '2026-11-03T10:00:00Z', 1],
      ),
    );
    expect(updOk.rows[0].res.opening_balance.version).toBe(2);

    // Latest opEdit1 replay using UTC+05:30 equivalent effective_at reconciles cleanly!
    const editReplay = await asRole(db, 'authenticated', USER_A, (tx) =>
      tx.query<{ res: { reconciled: boolean; already_applied: boolean } }>(
        `select public.sync_upsert_opening_balance($1,$2,$3,$4,$5,$6,$7,$8) as res`,
        [obA, -250_000, '2026-11-01T15:30:00+05:30', 'Adjusted deficit', opEdit1, '2026-11-01T10:00:00Z', '2026-11-03T10:00:00Z', 1],
      ),
    );
    expect(editReplay.rows[0].res.reconciled).toBe(true);

    // Replaying superseded opA (v1) after opEdit1 (v2) MUST fail and CANNOT overwrite newer data!
    await expect(
      asRole(db, 'authenticated', USER_A, (tx) =>
        tx.query(
          `select public.sync_upsert_opening_balance($1,$2,$3,$4,$5,$6,$7,$8)`,
          [obA, -500_000, '2026-11-01T10:00:00Z', 'Initial deficit', opA, '2026-11-01T10:00:00Z', '2026-11-01T10:00:00Z', null],
        ),
      ),
    ).rejects.toThrow(/superseded/i);

    // Passing opEdit1 to sync_delete_opening_balance MUST fail (cross-RPC operation reuse)
    await expect(
      asRole(db, 'authenticated', USER_A, (tx) =>
        tx.query(`select public.sync_delete_opening_balance($1,$2,$3,$4)`, [
          obA,
          opEdit1,
          '2026-11-04T10:00:00Z',
          2,
        ]),
      ),
    ).rejects.toThrow(/Idempotency conflict/i);

    // Soft-delete obA using fresh opDel1 -> retry reconciles -> different opDel2 rejected!
    const opDel1 = 'aaaa0007-0001-4000-8000-000000000102';
    const opDel2 = 'aaaa0007-0001-4000-8000-000000000103';
    await asRole(db, 'authenticated', USER_A, (tx) =>
      tx.query(`select public.sync_delete_opening_balance($1,$2,$3,$4)`, [
        obA,
        opDel1,
        '2026-11-04T10:00:00Z',
        2,
      ]),
    );
    const delReplay = await asRole(db, 'authenticated', USER_A, (tx) =>
      tx.query<{ res: { reconciled: boolean; already_deleted: boolean } }>(
        `select public.sync_delete_opening_balance($1,$2,$3,$4) as res`,
        [obA, opDel1, '2026-11-04T10:00:00Z', 2],
      ),
    );
    expect(delReplay.rows[0].res.reconciled).toBe(true);
    expect(delReplay.rows[0].res.already_deleted).toBe(true);
    await expect(
      asRole(db, 'authenticated', USER_A, (tx) =>
        tx.query(`select public.sync_delete_opening_balance($1,$2,$3,$4)`, [
          obA,
          opDel2,
          '2026-11-04T10:00:00Z',
          2,
        ]),
      ),
    ).rejects.toThrow(/Concurrency conflict/i);

    // Replay of already-deleted creation/edit operations MUST fail
    await expect(
      asRole(db, 'authenticated', USER_A, (tx) =>
        tx.query(
          `select public.sync_upsert_opening_balance($1,$2,$3,$4,$5,$6,$7,$8)`,
          [obA, -500_000, '2026-11-01T10:00:00Z', 'Initial deficit', opA, '2026-11-01T10:00:00Z', '2026-11-01T10:00:00Z', null],
        ),
      ),
    ).rejects.toThrow(/already been deleted|cannot be replayed/i);

    // Direct tampering on opening_balance_operations MUST fail
    await expect(
      asRole(db, 'authenticated', USER_A, (tx) =>
        tx.query(`update public.opening_balance_operations set resulting_version = 99 where operation_id = $1`, [opA]),
      ),
    ).rejects.toThrow();

    // Offline previously-unsynchronized expense conversion validates full source payload + UTC normalization
    const expOffline = 'aaaa0007-0001-4000-8000-000000000110';
    const obOffline = 'aaaa0007-0001-4000-8000-000000000111';
    const opOffline = 'aaaa0007-0001-4000-8000-000000000112';
    const opOfflineRev = 'aaaa0007-0001-4000-8000-000000000113';
    await asRole(db, 'authenticated', USER_A, (tx) =>
      tx.query(
        `select public.sync_convert_to_opening_balance($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [
          obOffline,
          'expense',
          expOffline,
          6_000_000,
          '2026-11-28T10:00:00Z',
          'Offline converted',
          opOffline,
          '2026-11-28T10:00:00Z',
          '2026-11-28T10:05:00Z',
          null,
          'Mislogged prior cash',
          6_000_000,
          '2026-11-28T09:00:00Z',
        ],
      ),
    );
    // Replay with altered p_source_amount_minor or p_source_remark MUST fail!
    await expect(
      asRole(db, 'authenticated', USER_A, (tx) =>
        tx.query(
          `select public.sync_convert_to_opening_balance($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
          [
            obOffline,
            'expense',
            expOffline,
            6_000_000,
            '2026-11-28T10:00:00Z',
            'Offline converted',
            opOffline,
            '2026-11-28T10:00:00Z',
            '2026-11-28T10:05:00Z',
            null,
            'Tampered source remark',
            7_000_000,
            '2026-11-28T09:00:00Z',
          ],
        ),
      ),
    ).rejects.toThrow(/Idempotency conflict/i);
    // Retry with UTC+05:30 offset equivalent timestamps reconciles cleanly!
    const convOffsetRetry = await asRole(db, 'authenticated', USER_A, (tx) =>
      tx.query<{ res: { reconciled: boolean } }>(
        `select public.sync_convert_to_opening_balance($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) as res`,
        [
          obOffline,
          'expense',
          expOffline,
          6_000_000,
          '2026-11-28T15:30:00+05:30',
          'Offline converted',
          opOffline,
          '2026-11-28T10:00:00Z',
          '2026-11-28T10:05:00Z',
          null,
          'Mislogged prior cash',
          6_000_000,
          '2026-11-28T14:30:00+05:30',
        ],
      ),
    );
    expect(convOffsetRetry.rows[0].res.reconciled).toBe(true);
    await asRole(db, 'authenticated', USER_A, (tx) =>
      tx.query(`select public.sync_reverse_opening_balance_conversion($1,$2,$3,$4)`, [
        obOffline,
        opOfflineRev,
        '2026-11-29T10:00:00Z',
        1,
      ]),
    );

    // USER_A creates Other Income Rs. 60,000, then converts it atomically
    await asRole(db, 'authenticated', USER_A, (tx) =>
      tx.query(
        `insert into public.other_incomes (id, user_id, remark, amount_minor, occurred_at, version)
         values ($1, $2, 'Prev month cash', 6000000, '2026-11-28T10:00:00Z', 1)`,
        [incA, USER_A],
      ),
    );
    await asRole(db, 'authenticated', USER_A, (tx) =>
      tx.query(
        `select public.sync_convert_to_opening_balance($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [
          obConv,
          'income',
          incA,
          6_000_000,
          '2026-11-28T10:00:00Z',
          'Carried from Nov',
          opConv,
          '2026-12-01T10:00:00Z',
          '2026-12-01T10:00:00Z',
          1,
        ],
      ),
    );

    // Stale cached v1.0.4 client attempting to resurrect or update the converted income directly MUST be blocked!
    await expect(
      asRole(db, 'authenticated', USER_A, (tx) =>
        tx.query(
          `update public.other_incomes set deleted_at = null, version = 3 where id = $1`,
          [incA],
        ),
      ),
    ).rejects.toThrow(/converted into an opening balance/i);

    // Explicit reversal using distinct opRev restores incA; identical opRev retry reconciles; different opRev2 fails!
    const opConvRev = 'aaaa0007-0001-4000-8000-000000000120';
    const opConvRev2 = 'aaaa0007-0001-4000-8000-000000000121';
    await asRole(db, 'authenticated', USER_A, (tx) =>
      tx.query(`select public.sync_reverse_opening_balance_conversion($1,$2,$3,$4)`, [
        obConv,
        opConvRev,
        '2026-12-01T11:00:00Z',
        1,
      ]),
    );
    const revRetry = await asRole(db, 'authenticated', USER_A, (tx) =>
      tx.query<{ res: { reconciled: boolean; already_reversed: boolean } }>(
        `select public.sync_reverse_opening_balance_conversion($1,$2,$3,$4) as res`,
        [obConv, opConvRev, '2026-12-01T11:00:00Z', 1],
      ),
    );
    expect(revRetry.rows[0].res.reconciled).toBe(true);
    expect(revRetry.rows[0].res.already_reversed).toBe(true);
    await expect(
      asRole(db, 'authenticated', USER_A, (tx) =>
        tx.query(`select public.sync_reverse_opening_balance_conversion($1,$2,$3,$4)`, [
          obConv,
          opConvRev2,
          '2026-12-01T11:00:00Z',
          1,
        ]),
      ),
    ).rejects.toThrow(/already been reversed/i);
    const restoredInc = await db.query<{ deleted_at: string | null }>(
      `select deleted_at from public.other_incomes where id = $1`,
      [incA],
    );
    expect(restoredInc.rows[0].deleted_at).toBeNull();

    // Permanent deletion of a converted opening balance MUST continue blocking stale-client resurrection of source forever
    const expB = 'aaaa0007-0001-4000-8000-000000000010';
    const obExpPerm = 'aaaa0007-0001-4000-8000-000000000011';
    const opExpPerm = 'aaaa0007-0001-4000-8000-000000000012';
    const opExpPermDel = 'aaaa0007-0001-4000-8000-000000000122';
    const opExpPermRev = 'aaaa0007-0001-4000-8000-000000000123';
    await asRole(db, 'authenticated', USER_A, (tx) =>
      tx.query(
        `insert into public.expenses (id, user_id, remark, amount_minor, occurred_at, version)
         values ($1, $2, 'Mislogged 60k expense', 6000000, '2026-11-28T10:00:00Z', 1)`,
        [expB, USER_A],
      ),
    );
    await asRole(db, 'authenticated', USER_A, (tx) =>
      tx.query(
        `select public.sync_convert_to_opening_balance($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [
          obExpPerm,
          'expense',
          expB,
          6_000_000,
          '2026-11-28T10:00:00Z',
          'Converted from expense',
          opExpPerm,
          '2026-12-01T12:00:00Z',
          '2026-12-01T12:00:00Z',
          1,
        ],
      ),
    );
    await asRole(db, 'authenticated', USER_A, (tx) =>
      tx.query(`select public.sync_delete_opening_balance($1,$2,$3,$4)`, [
        obExpPerm,
        opExpPermDel,
        '2026-12-01T13:00:00Z',
        1,
      ]),
    );
    // Even AFTER permanent delete of obExpPerm, stale client cannot resurrect expB and reversing a permanently deleted OB is blocked
    await expect(
      asRole(db, 'authenticated', USER_A, (tx) =>
        tx.query(`update public.expenses set deleted_at = null, version = 3 where id = $1`, [expB]),
      ),
    ).rejects.toThrow(/converted into an opening balance/i);
    await expect(
      asRole(db, 'authenticated', USER_A, (tx) =>
        tx.query(`select public.sync_reverse_opening_balance_conversion($1,$2,$3,$4)`, [
          obExpPerm,
          opExpPermRev,
          '2026-12-01T14:00:00Z',
          2,
        ]),
      ),
    ).rejects.toThrow(/permanently deleted/i);

    // Re-convert incA once more so USER_A active obConv exists for cross-user isolation & cascade verification
    const obFinalA = 'aaaa0007-0001-4000-8000-000000000020';
    const opFinalA = 'aaaa0007-0001-4000-8000-000000000021';
    await asRole(db, 'authenticated', USER_A, (tx) =>
      tx.query(
        `select public.sync_convert_to_opening_balance($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [
          obFinalA,
          'income',
          incA,
          6_000_000,
          '2026-11-28T10:00:00Z',
          'Final active obA',
          opFinalA,
          '2026-12-01T15:00:00Z',
          '2026-12-01T15:00:00Z',
          3,
        ],
      ),
    );

    // Cross-user isolation: USER_B cannot view or delete USER_A's opening balance
    const visibleToB = await asRole(db, 'authenticated', USER_B, (tx) =>
      tx.query(`select * from public.opening_balances`),
    );
    expect(visibleToB.rows).toHaveLength(0);
    await expect(
      asRole(db, 'authenticated', USER_B, (tx) =>
        tx.query(`select public.sync_delete_opening_balance($1,$2,$3,$4)`, [
          obFinalA,
          opB,
          '2026-12-02T10:00:00Z',
          1,
        ]),
      ),
    ).rejects.toThrow(/Access denied/i);

    // Seed USER_B opening balance, then delete USER_A auth row -> ON DELETE CASCADE cleans USER_A without touching USER_B
    await asRole(db, 'authenticated', USER_B, (tx) =>
      tx.query(
        `select public.sync_upsert_opening_balance($1,$2,$3,$4,$5,$6,$7,$8)`,
        [obB, 2_000_000, '2026-12-01T10:00:00Z', 'B start', opB, '2026-12-01T10:00:00Z', '2026-12-01T10:00:00Z', null],
      ),
    );

    await db.query(`delete from auth.users where id = $1`, [USER_A]);
    const userAObs = await db.query<{ cnt: number }>(
      `select count(*)::int as cnt from public.opening_balances where user_id = $1`,
      [USER_A],
    );
    expect(userAObs.rows[0].cnt).toBe(0);
    const userBObs = await db.query<{ id: string }>(
      `select id from public.opening_balances where user_id = $1`,
      [USER_B],
    );
    expect(userBObs.rows.map((r) => r.id)).toEqual([obB]);

    await db.close();
  });
});
