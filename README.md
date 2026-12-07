# Évann Finance

![React](https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black)
![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?style=flat-square&logo=typescript&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-6-646CFF?style=flat-square&logo=vite&logoColor=white)
![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-4-06B6D4?style=flat-square&logo=tailwindcss&logoColor=white)
![Dexie.js](https://img.shields.io/badge/IndexedDB-Dexie.js-0F172A?style=flat-square)
![Supabase](https://img.shields.io/badge/Supabase-Auth_%26_RLS-3ECF8E?style=flat-square&logo=supabase&logoColor=white)
![PWA](https://img.shields.io/badge/PWA-Installable-10B981?style=flat-square)
![CI](https://img.shields.io/badge/CI-GitHub_Actions-2088FF?style=flat-square&logo=githubactions&logoColor=white)

A minimalist, local-first personal finance and CODM account trading ledger built for mobile-first speed, iPhone standalone PWA installation, and private multi-device cloud synchronization.

> **Live Application:** [https://evann-finance.vercel.app](https://evann-finance.vercel.app)

---

## Feature Overview

- **Local-First Offline Operation**: Every record is persisted immediately in browser **IndexedDB** (`Dexie.js`). Works 100% offline with zero network dependency or mandatory cloud configuration.
- **Dashboard & Real-Time Cash Position**:
  - Primary **Available Cash Balance** indicator showing actual remaining cash right now across every inflow and outflow, excluding future-dated entries until their effective date arrives while supporting negative balances without blocking.
  - Immediate deduction of CODM purchases and personal expenses upon entry (independent of whether accounts have sold), automatic monthly and yearly closing cash carry-forward, and **Net Financial Position** (`Available Cash + Unsold Inventory − Outstanding Loan Debt`).
  - **Opening Balance Management**: Signed starting cash baseline (`+ Surplus`, `0`, or `− Deficit`) with pre-effective historical summary & reconciliation helper, plus manual **Convert Existing** conversion of `Other Income` or `Expense` records with explicit **Reverse Conversion** vs permanent deletion options.
  - Previous-month comparisons, compact one-tap quick actions (`Buy Account`, `Resell Account`, `Take Loan`, `Repay Loan`, `Add Expense`, `Add Income`, `Unsold Accounts`), recent activity, and month/year switching.
- **CODM Account Trading, Trade-Ins & Reselling**:
  - **Purchased Accounts**: record purchases with `Remark`, `Purchase Amount`, and Funding Source (`Personal`, `Borrowed`, or `Mixed`), supporting single or multiple loans funding one purchase and one loan funding multiple purchases, `Mark as Sold`, `Undo Sale`, search, and delete confirmation.
  - **Account Trade-In Management**: trade any owned purchased or previously traded-in account via `Receive Cash`, `Pay Cash` (funded via Personal Cash, Active Borrowed Loans, or Mixed capital), or `Direct Exchange` (zero cash exchanged); supports multi-step trading chains (`trade_chain_id`, `source_trade_id`), `Trade-In` and `Traded` badges, optional estimated value tracking, expandable **Trade History** with inline trade metadata editing, eventual cash sale of owned trade-in accounts, and **Undo Last Trade** (strictly allowing reversal of only the latest active trade on a branch while protecting intermediate trades).
  - **Resold Accounts (No Upfront Personal Capital)**: dedicated `Resell Account` quick action requiring only `Remark`, `Supplier Cost`, and `Selling Price` with live Profit/Loss preview, `Resold` badge/filter, and monthly breakdown (`Purchased/Traded P/L`, `Reselling P/L`, `Combined P/L`, and resold count). Reselling records never enter unsold inventory, loan allocations, or personal investment totals.
- **Interest-Free Loan & Investment Management**:
  - Dedicated **Loans** tab, **Take Loan** and **Repay Loan** quick actions, lender tracking, optional due dates, repayment history drawer, reference-safe deletion guards, and chronological validation.
  - **Repayment Funding-Source Tracking**: defaults repayments to **Other Funds** (personal cash or sales proceeds) with **Unused Loan** and **Split** options when unspent borrowed funds remain, preserving exact conservation (`available = principal − allocated − repaidFromUnused`) so sales and ordinary repayments never artificially restore borrowing capacity.
  - Selling a loan-funded account realizes full CODM profit and keeps loan debt independent until explicitly repaid.
- **Expenses & Other Income**: Minimal `Remark` + `Amount` forms with quick-tap expense chips (`Fuel`, `Gym fees`, `Food`, `Party`, `Shopping`, `Subscriptions`), search, history, edit, and delete. Account sales are never duplicated as other income.
- **Accurate Reporting**: Monthly and yearly financial statements, 12-month visual breakdown, and period-end unsold inventory valuation.
- **Optional Private Cloud Sync (Supabase)**: Provisioned email/password sign-in (public registration disabled), per-user IndexedDB isolation, soft-delete tombstones, duplicate prevention by UUID, and non-destructive conflict resolution.
- **JSON Backup & Restore**: Portable JSON export and schema-validated import with explicit confirmation before overwriting local records.
- **iPhone Standalone PWA**: Full-screen standalone display mode, safe-area inset handling, dark/light themes, Apple touch icons, offline application shell, and non-disruptive update banner that respects unsaved form edits.

---

## Screenshots

> All screenshots were captured from the production build at iPhone 16 Pro Max viewport (`430×932`) using fictional sample records only.

| Dashboard (Dark) | Accounts (Dark) | Transactions (Dark) | Reports (Light) |
| :---: | :---: | :---: | :---: |
| ![Dashboard Dark](docs/screenshots/dashboard-dark.png) | ![Accounts Dark](docs/screenshots/accounts-dark.png) | ![Transactions Dark](docs/screenshots/transactions-dark.png) | ![Reports Light](docs/screenshots/reports-light.png) |

---

## Technology Stack

- **Frontend**: React 19, TypeScript, Vite 6, Tailwind CSS v4, Lucide React
- **Local Persistence**: IndexedDB via Dexie.js & `dexie-react-hooks`
- **Cloud Auth & Sync**: Supabase (`@supabase/supabase-js`) with PostgreSQL Row Level Security (RLS)
- **PWA**: `vite-plugin-pwa` (Workbox `generateSW`, `registerType: 'prompt'`)
- **Testing & QA**: Vitest, React Testing Library, `@testing-library/jest-dom`, `fake-indexeddb`, `@electric-sql/pglite` (embedded PostgreSQL migration/RPC verification), ESLint, `tsc`

---

## System Architecture

```mermaid
flowchart LR
  UI["React Mobile-First UI (Home / Accounts / Loans / Transactions / Reports)"]
  Calc["Financial Calculation Engine (Integer Minor Units · Local Dates)"]
  LocalDB["IndexedDB via Dexie.js v6 (Per-User Scoped DBs)"]
  Sync["Pass-Ordered Transactional Sync Engine (RPCs · OCC · Conflict Detection)"]
  SW["Service Worker (Static App Shell · NetworkOnly for API)"]
  Supa["Supabase (Auth + PostgreSQL SELECT-Only RLS + SECURITY DEFINER RPCs)"]

  UI --> Calc
  UI --> LocalDB
  LocalDB <--> Sync
  Sync <-->|Authenticated HTTPS| Supa
  SW -.->|Caches App Shell Only| UI
```

---

## Offline-First Architecture

1. **Per-User Scoped Storage**: Unauthenticated usage writes to `EvannFinanceDB_local`. Signing in switches the active database to `EvannFinanceDB_user_<userId>`, preventing any cross-user data leakage on shared devices (non-destructive upgrades from v1 → v6).
2. **Sign-Out Protection**: On sign-out, local cache is only cleared if zero `pending` or `conflict` records exist; otherwise, the user is warned via confirmation dialog and unsynchronized records remain safely preserved for their account.
3. **Pass-Ordered Atomic Sync & Conflict Safety**: Each record carries a monotonic `version`, `serverVersion`, `updatedAt`, `deletedAt` tombstone, and `syncStatus` (`pending | synced | conflict`). Dependency-ordered passes release capacity first, push opening-balance deletions/reversals before active opening-balance creations/conversions (preserving interrupted replacements and post-commit retries), sync parent loans/ledgers, invoke `sync_account_with_allocations` and atomic trade/opening-balance RPCs with deterministic operation IDs, and flag concurrent edits in `syncConflicts` (requiring explicit semantic confirmation and showing the live Available Cash Effect preview for opening-balance conflicts).
4. **Service Worker Boundary**: Workbox precaches static assets (`JS`, `CSS`, `HTML`, icons) and enforces `NetworkOnly` for `*.supabase.co` requests so authenticated API responses are never cached by the service worker.

---

## Database Architecture

Supabase PostgreSQL tables defined in [`supabase/migrations/001_initial_schema.sql`](supabase/migrations/001_initial_schema.sql) (plus incremental migrations `002`–`007` in [`supabase/migrations/`](supabase/migrations)):

- `public.opening_balances` & `public.opening_balance_operations`: `opening_balances` stores a user's single active signed (`+`/`0`/`-`) baseline (`amount_minor bigint`, `effective_at`, `remark`, `operation_id`, optional `converted_from_type`/`converted_from_id`, `conversion_reversed_at`, `execution_payload`, `v5:` write token), while append-only `opening_balance_operations` (`primary key (user_id, operation_id)`) records every `create | update | convert | delete | reverse` operation permanently. Both tables are `SELECT`-only and mutate exclusively through `sync_upsert_opening_balance`, `sync_convert_to_opening_balance`, `sync_delete_opening_balance`, and `sync_reverse_opening_balance_conversion`.
- `public.codm_accounts`: `id (uuid PK)`, `user_id (uuid FK -> auth.users)`, `trade_type ('purchased' | 'resold' | 'trade_in')`, `funding_source ('personal' | 'borrowed' | 'mixed')`, `remark`, `purchase_amount_minor (bigint >= 0)`, `purchased_at (timestamptz)`, `status ('unsold' | 'sold' | 'traded')`, `selling_amount_minor (bigint)`, `sold_at (timestamptz)`, `traded_at (timestamptz)`, `trade_chain_id (uuid)`, `source_trade_id (uuid FK -> account_trades)`, `estimated_value_minor (bigint)`, `carrying_borrowed_minor (bigint >= 0)`, `created_at`, `updated_at`, `deleted_at`, `version`, `sync_write_token` (`v2:`/`v3:`/`v4:` canonical token and legacy-client guard; loan-funded and traded/trade-in records restricted to transactional RPCs).
- `public.account_trades`: `id (uuid PK)`, `user_id`, `outgoing_account_id`, `incoming_account_id`, `trade_chain_id`, `trade_mode ('receive_cash' | 'pay_cash' | 'even')`, `cash_delta_minor (bigint >= 0)`, `funding_source ('personal' | 'borrowed' | 'mixed')`, `outgoing_carrying_cost_minor`, `incoming_carrying_cost_minor`, `realized_profit_minor`, `remark`, `traded_at`, `operation_id`, `operation_payload`, `created_at`, `updated_at`, `deleted_at`, `version`, `sync_write_token` (SELECT-only table; mutations exclusively via `sync_execute_account_trade`, `sync_undo_account_trade`, and `sync_update_account_trade_metadata` RPCs).
- `public.loans`: `id (uuid PK)`, `user_id`, `lender_name`, `principal_amount_minor (bigint > 0)`, `remark`, `borrowed_at`, `due_date`, `created_at`, `updated_at`, `deleted_at`, `version`, `sync_write_token` (SELECT-only table; mutations via `sync_loan_record` RPC).
- `public.loan_repayments`: `id (uuid PK)`, `user_id`, `loan_id (immutable FK -> loans)`, `amount_minor (bigint > 0)`, `unused_borrowed_minor`, `other_funds_minor` (`unused + other = amount`), `remark`, `repaid_at`, `created_at`, `updated_at`, `deleted_at`, `version`, `sync_write_token` (SELECT-only table; mutations via `sync_loan_repayment_record` RPC).
- `public.account_funding_allocations`: `id (uuid PK)`, `user_id`, `account_id (immutable FK -> codm_accounts)`, `trade_id (nullable immutable FK -> account_trades)`, `loan_id (immutable FK -> loans)`, `amount_minor (bigint > 0)`, unique active `(account_id, loan_id)` index (SELECT-only table; mutations atomically via `sync_account_with_allocations` / trade RPCs + `DEFERRABLE` commit-time consistency trigger).
- `public.expenses`: `id (uuid PK)`, `user_id`, `remark`, `amount_minor (bigint > 0)`, `occurred_at`, `created_at`, `updated_at`, `deleted_at`, `version`.
- `public.other_incomes`: `id (uuid PK)`, `user_id`, `remark`, `amount_minor (bigint > 0)`, `occurred_at`, `created_at`, `updated_at`, `deleted_at`, `version`.

---

## Financial Calculation Methodology

All monetary values are stored and summed as **integer minor units** (`1 LKR = 100 cents`) to eliminate floating-point drift, and grouped using **device-local calendar dates** (`getFullYear()`, `getMonth() + 1`).

- **Monthly Account Investment (Purchased + Trade Cash Paid)** = Sum of `purchaseAmountMinor` for purchased accounts bought in the selected local month plus additional `cashDeltaMinor` paid on `pay_cash` trades in that month, broken down into **Personal Funds** vs **Loan-Funded Allocations** (excludes reselling supplier costs).
- **Cash-Recovery Carrying Cost & Trade-In Profit Model**: On a trade, `carryingCost` starts at the outgoing account's unrecovered cost basis. In `receive_cash` (`cashDeltaMinor`), cash received reduces carrying cost down to `0` (`incomingCarryingCostMinor = max(0, outgoingCarryingCost − cashDeltaMinor)`) and any excess becomes immediate **Realized Trade Profit** (`max(0, cashDeltaMinor − outgoingCarryingCost)`). In `pay_cash`, additional cash paid increases carrying cost (`outgoingCarryingCost + cashDeltaMinor`) with `0` immediate profit. In `even` (Direct Exchange), carrying cost carries forward unchanged.
- **Personal-First Cost Recovery**: Cash recovered during a trade pays down unrecovered personal capital exposure first; only recovery beyond personal exposure reduces remaining `carrying_borrowed_minor` (never releasing loan capacity beyond active borrowed exposure, while keeping active `account_funding_allocations` conserved).
- **Loans & Repayments**: Interest-free principal borrowed is tracked under **Loans Received (Principal)** (not counted as income), repayments under **Loan Principal Repayments** split into `Unused Loan` vs `Other Funds` (not counted as personal expenses), and cumulative debt as **Outstanding Debt (Period End)**. Remaining unused borrowing funds for a loan = `principalAmountMinor − allocatedMinor − repaidFromUnusedMinor`.
- **Monthly Sales Revenue & Trade Cash Received** = Sum of `sellingAmountMinor` for sold purchased/trade-in accounts and resold accounts plus cash received (`receive_cash` `cashDeltaMinor`) in the selected local month.
- **Realized CODM Profit / Loss** = `Purchased/Traded Account Sale Profit + Immediate Trade Cash-Recovery Profit + Reselling Profit`.
- **Net Monthly Earnings** = `Realized CODM Profit + Other Income − Personal Expenses`.
- **Monthly Cash Flow & Automatic Carry-Forward**:
  - `Monthly Cash Flow = Sales Revenue + Trade Cash Received + Other Income + Loans Received − Account Purchases − Trade Extra Cash Paid − Reselling Supplier Payments − Loan Repayments − Personal Expenses`.
  - `Period Opening Cash = Prior Carry-Forward + Opening Balance Entries in Period`, and `Closing Cash Balance = Period Opening Cash + Monthly Cash Flow` (automatically carried forward across months and years).
- **Real-Time Available Cash Balance & Net Financial Position**:
  - `Available Cash Right Now = All-time Closing Cash Balance effective on or before now` (future-dated transactions excluded until their effective timestamp; negative cash balances supported cleanly).
  - `Net Financial Position = Available Cash + Unsold Inventory − Outstanding Loan Debt`.
- **Unsold Inventory Value** = Sum of carrying cost (`purchaseAmountMinor`) for currently un-sold and un-traded purchased or trade-in accounts as of period end (tracked separately across personal vs borrowed capital). Unsold inventory, traded intermediate accounts, and reselling records are never double-counted or treated as a realized loss.

---

## Security & RLS Implementation

- **Strict Per-User RLS, Legacy Client Guards & RPC-Only Trade/Loan Mutations**: `codm_accounts`, `expenses`, and `other_incomes` enforce `auth.uid() = user_id` for `authenticated` with `anon` revoked. `account_trades`, `loans`, `loan_repayments`, and `account_funding_allocations` are `SELECT`-only at the table privilege level and mutate exclusively inside `SECURITY DEFINER set search_path = public, pg_temp` RPCs verifying `auth.uid()` ownership, ascending `FOR UPDATE` locks, `expected_server_version` OCC, unique root chain validation, immutable operation-payload idempotency, and server-issued `v4:` canonical `sync_write_token` triggers; loan-funded, traded, and trade-in `codm_accounts` are similarly restricted from direct REST writes or stale client overwrites. Auth user `ON DELETE CASCADE` cleanup runs cleanly when an owning `auth.users` row is deleted.
- **No Public Registration in UI**: The production Settings UI exposes only provisioned email/password login and logout.
- **No Secret Keys in Client**: Only `VITE_SUPABASE_URL` and the public `VITE_SUPABASE_ANON_KEY` (publishable key) are referenced; service-role keys are never included or logged.

---

## Installation & Local Development

```bash
git clone https://github.com/EvannPerera/evann-finance.git
cd evann-finance
npm install
npm run dev
```

### Environment Variables

Copy `.env.example` to `.env` (leave empty to run in Local-Only Mode):

| Variable | Required | Description |
| :--- | :--- | :--- |
| `VITE_SUPABASE_URL` | Optional | Your Supabase project URL (`https://<project>.supabase.co`) |
| `VITE_SUPABASE_ANON_KEY` | Optional | Your Supabase publishable/anon key (never use `service_role`) |

### Supabase Setup

1. Create a free Supabase project.
2. Run [`supabase/migrations/001_initial_schema.sql`](supabase/migrations/001_initial_schema.sql) (which includes `GRANT` privileges and RLS policies) in the Supabase SQL Editor.
3. Provision your private user account in **Supabase Dashboard → Authentication → Users**.
4. Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` in `.env` (locally) or in your hosting dashboard (for production).

---

## Testing & Verification

Run all checks locally (no production credentials required):

```bash
npm run typecheck   # tsc --noEmit
npm run lint        # eslint .
npm test            # vitest run
npm run build       # tsc -b && vite build
```

**Verified Automated Test Results (57/57 passing across 6 suites)**:
- `src/test/postgres-migration.test.ts` (5 tests): real embedded PostgreSQL (`@electric-sql/pglite`) verification of `v1.0.3 → v1.0.4 → v1.0.5` Migrations `006` and `007` (upgrade & idempotency), fresh `001` schema RLS/privilege/RPC enforcement, durable `opening_balance_operations` tracking & superseded history rejection, full UTC conversion source-payload verification, delete/reverse operation ID validation, stale-client guard even after permanent deletion, unique root `trade_chain_id` enforcement, `unused_borrowed_minor` conservation, atomic rollbacks, OCC version checks, cross-user isolation, and `auth.users` `ON DELETE CASCADE` cleanup.
- `src/test/currency-dates.test.ts` (6 tests): minor-unit parsing, negative/invalid rejection, LKR formatting, local calendar grouping without UTC shift, `datetime-local` round-trips, year boundaries.
- `src/test/calculations.test.ts` (12 tests): individual account P/L, immediate purchase/expense deductions, negative cash balances, future-dated entry exclusion, monthly & yearly carry-forward, Net Financial Position, converted source exclusion/reversal, cross-month purchase/sale accounting, reselling profit/loss, mixed loan-funded cash flows, multi-step trade carrying-cost recovery & Personal-First Cost Recovery attribution, immediate vs final realized profit, loan availability conservation with split/unused repayments, period-end unsold inventory & debt valuation, and soft-delete exclusion.
- `src/test/database-sync.test.ts` (23 tests): IndexedDB CRUD & non-destructive upgrades (`v1 → v6`), opening-balance CRUD & atomic income/expense conversion/reversal, explicit semantic-change confirmation & interrupted competing replacement recovery (simulated network drops before, between, and after commits), account trade execution/undo/metadata CRUD, intermediate trade undo guards, reselling CRUD & `Undo Sale` guard, loan/repayment/funding-split persistence & chronological guards, `v1–v5` JSON backup validation/rejection guards, pass-ordered atomic sync, per-user isolation, and sign-out preservation.
- `src/test/responsive-modal.test.tsx` (2 tests): crisp opaque header without `backdrop-blur`, `VisualViewport` keyboard-aware modal resizing, `Save` accessibility, unsaved state preservation, body scroll lock, and listener cleanup.
- `src/test/app.test.tsx` (9 tests): end-to-end UI buy/sell/expense, reselling flow, immediate Available Cash deduction, negative cash balance, Opening Balance & Income/Expense conversion + Reversal UI, explicit conflict confirmation & cash effect preview UI, trade-in chain (`Receive Cash` / `Pay Cash` / `Direct Exchange`) & Trade History/Undo UI, mixed loan funding + sale + partial/full/split repayment UI & Reports breakdown, theme toggle, public signup removal verification, local-only mode without Supabase credentials, and Safari PWA instructions.

---

## iPhone PWA Installation

1. Open the deployed HTTPS URL in **Safari** on your iPhone.
2. Tap the **Share** button in the Safari toolbar.
3. Scroll down and tap **Add to Home Screen**, then tap **Add**.
4. Launch **Finance** from your Home Screen to open in full-screen standalone mode without Safari navigation bars.

---

## Ownership & Rights

All rights reserved. No open-source license is granted at this time; all rights are retained by the repository owner.
