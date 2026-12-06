// @vitest-environment node
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { describe, expect, it } from 'vitest';
import MIGRATION_001 from '../../supabase/migrations/001_initial_schema.sql?raw';
import MIGRATION_005 from '../../supabase/migrations/005_add_loans_and_funding.sql?raw';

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
    ).rejects.toThrow(/Active loan-funded accounts cannot be hard-deleted directly/i);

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
});
