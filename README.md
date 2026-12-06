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
- **Dashboard & Period Switching**: Automatic monthly financial summary (`LKR` default), previous-month comparisons, compact one-tap quick actions (`Buy Account`, `Resell Account`, `Take Loan`, `Repay Loan`, `Add Expense`, `Add Income`, `Unsold Accounts`), recent activity, and month/year switching.
- **CODM Account Trading & Reselling**:
  - **Purchased Accounts**: record purchases with `Remark`, `Purchase Amount`, and Funding Source (`Personal`, `Borrowed`, or `Mixed`), supporting single or multiple loans funding one purchase and one loan funding multiple purchases, `Mark as Sold`, `Undo Sale`, search, and delete confirmation.
  - **Resold Accounts (No Upfront Personal Capital)**: dedicated `Resell Account` quick action requiring only `Remark`, `Supplier Cost`, and `Selling Price` with live Profit/Loss preview, `Resold` badge/filter, and monthly breakdown (`Purchased P/L`, `Reselling P/L`, `Combined P/L`, and resold count). Reselling records never enter unsold inventory, loan allocations, or personal investment totals.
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
  LocalDB["IndexedDB via Dexie.js v4 (Per-User Scoped DBs)"]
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

1. **Per-User Scoped Storage**: Unauthenticated usage writes to `EvannFinanceDB_local`. Signing in switches the active database to `EvannFinanceDB_user_<userId>`, preventing any cross-user data leakage on shared devices (non-destructive upgrades from v1 → v4).
2. **Sign-Out Protection**: On sign-out, local cache is only cleared if zero `pending` or `conflict` records exist; otherwise, the user is warned via confirmation dialog and unsynchronized records remain safely preserved for their account.
3. **Pass-Ordered Atomic Sync & Conflict Safety**: Each record carries a monotonic `version`, `serverVersion`, `updatedAt`, `deletedAt` tombstone, and `syncStatus` (`pending | synced | conflict`). Dependency-ordered passes release capacity first, sync parent loans/ledgers, invoke `sync_account_with_allocations` atomically for accounts + allocations bundles, and flag concurrent edits in `syncConflicts` (`Keep Mine` / `Keep Cloud`) without silent overwrite.
4. **Service Worker Boundary**: Workbox precaches static assets (`JS`, `CSS`, `HTML`, icons) and enforces `NetworkOnly` for `*.supabase.co` requests so authenticated API responses are never cached by the service worker.

---

## Database Architecture

Supabase PostgreSQL tables defined in [`supabase/migrations/001_initial_schema.sql`](supabase/migrations/001_initial_schema.sql) (plus incremental migrations `002`–`005` in [`supabase/migrations/`](supabase/migrations)):

- `public.codm_accounts`: `id (uuid PK)`, `user_id (uuid FK -> auth.users)`, `trade_type ('purchased' | 'resold')`, `funding_source ('personal' | 'borrowed' | 'mixed')`, `remark`, `purchase_amount_minor (bigint >= 0)`, `purchased_at (timestamptz)`, `status ('unsold' | 'sold')`, `selling_amount_minor (bigint)`, `sold_at (timestamptz)`, `created_at`, `updated_at`, `deleted_at`, `version`, `sync_write_token` (`v2:`/`v3:` per-write compatibility guard; loan-funded records restricted to `sync_account_with_allocations` RPC).
- `public.loans`: `id (uuid PK)`, `user_id`, `lender_name`, `principal_amount_minor (bigint > 0)`, `remark`, `borrowed_at`, `due_date`, `created_at`, `updated_at`, `deleted_at`, `version`, `sync_write_token` (SELECT-only table; mutations via `sync_loan_record` RPC).
- `public.loan_repayments`: `id (uuid PK)`, `user_id`, `loan_id (immutable FK -> loans)`, `amount_minor (bigint > 0)`, `unused_borrowed_minor`, `other_funds_minor` (`unused + other = amount`), `remark`, `repaid_at`, `created_at`, `updated_at`, `deleted_at`, `version`, `sync_write_token` (SELECT-only table; mutations via `sync_loan_repayment_record` RPC).
- `public.account_funding_allocations`: `id (uuid PK)`, `user_id`, `account_id (immutable FK -> codm_accounts)`, `loan_id (immutable FK -> loans)`, `amount_minor (bigint > 0)`, unique active `(account_id, loan_id)` index (SELECT-only table; mutations atomically via `sync_account_with_allocations` RPC + `DEFERRABLE` commit-time consistency trigger).
- `public.expenses`: `id (uuid PK)`, `user_id`, `remark`, `amount_minor (bigint > 0)`, `occurred_at`, `created_at`, `updated_at`, `deleted_at`, `version`.
- `public.other_incomes`: `id (uuid PK)`, `user_id`, `remark`, `amount_minor (bigint > 0)`, `occurred_at`, `created_at`, `updated_at`, `deleted_at`, `version`.

---

## Financial Calculation Methodology

All monetary values are stored and summed as **integer minor units** (`1 LKR = 100 cents`) to eliminate floating-point drift, and grouped using **device-local calendar dates** (`getFullYear()`, `getMonth() + 1`).

- **Monthly Account Investment (Purchased)** = Sum of `purchaseAmountMinor` for purchased accounts bought in the selected local month, broken down into **Personal Funds** vs **Loan-Funded Allocations** (excludes reselling supplier costs).
- **Loans & Repayments**: Interest-free principal borrowed is tracked under **Loans Received (Principal)** (not counted as income), repayments under **Loan Principal Repayments** split into `Unused Loan` vs `Other Funds` (not counted as personal expenses), and cumulative debt as **Outstanding Debt (Period End)**. Remaining unused borrowing funds for a loan = `principalAmountMinor − allocatedMinor − repaidFromUnusedMinor`.
- **Monthly Sales Revenue** = Sum of `sellingAmountMinor` for sold purchased accounts and resold accounts in the selected local month.
- **Realized CODM Profit / Loss** = `Purchased Account Profit + Reselling Profit`, where each sold/resold account contributes `(sellingAmountMinor − purchaseAmountMinor)`.
- **Net Monthly Earnings** = `Realized CODM Profit + Other Income − Personal Expenses`.
- **Monthly Cash Flow** = `Sales Revenue + Other Income + Loans Received − Account Purchases − Reselling Supplier Payments − Loan Repayments − Personal Expenses`.
- **Unsold Inventory Value** = Sum of `purchaseAmountMinor` for purchased accounts not yet sold as of period end (tracked separately across personal vs borrowed capital). Unsold inventory and reselling records are never treated as a realized loss or unsold capital respectively.

---

## Security & RLS Implementation

- **Strict Per-User RLS & RPC-Only Loan Mutations**: `codm_accounts`, `expenses`, and `other_incomes` enforce `auth.uid() = user_id` for `authenticated` with `anon` revoked. `loans`, `loan_repayments`, and `account_funding_allocations` are `SELECT`-only at the table privilege level and mutate exclusively inside `SECURITY DEFINER set search_path = public, pg_temp` RPCs verifying `auth.uid()` ownership, ascending `FOR UPDATE` locks, and `expected_server_version` OCC; loan-funded `codm_accounts` are similarly restricted to `sync_account_with_allocations` while preserving `v1.0.2` non-loan compatibility. Auth user `ON DELETE CASCADE` cleanup runs cleanly when an owning `auth.users` row is deleted.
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

**Verified Automated Test Results (41/41 passing across 6 suites)**:
- `src/test/postgres-migration.test.ts` (3 tests): real embedded PostgreSQL (`@electric-sql/pglite`) verification of `v1.0.2 → v1.0.3` Migration `005` upgrade & idempotency, fresh `001` schema RLS/privilege/RPC enforcement, `unused_borrowed_minor` conservation, atomic rollbacks, immutable FKs, OCC version checks, cross-user isolation, and `auth.users` `ON DELETE CASCADE` cleanup.
- `src/test/currency-dates.test.ts` (6 tests): minor-unit parsing, negative/invalid rejection, LKR formatting, local calendar grouping without UTC shift, `datetime-local` round-trips, year boundaries.
- `src/test/calculations.test.ts` (7 tests): individual account P/L, cross-month purchase/sale accounting, reselling profit/loss, mixed loan-funded cash flows, loan availability conservation with split/unused repayments, period-end unsold inventory & debt valuation, year boundaries, soft-delete exclusion.
- `src/test/database-sync.test.ts` (17 tests): IndexedDB CRUD & non-destructive upgrades (`v1 → v4`), reselling CRUD & `Undo Sale` guard, loan/repayment/funding-split persistence & chronological guards, v1/v2/v3 JSON backup validation/rejection guards, pass-ordered atomic sync, TOCTOU conflict recovery, per-user isolation, sign-out preservation, self-healing misclassification, and timestamp normalization.
- `src/test/responsive-modal.test.tsx` (2 tests): crisp opaque header without `backdrop-blur`, `VisualViewport` keyboard-aware modal resizing, `Save` accessibility, unsaved state preservation, body scroll lock, and listener cleanup.
- `src/test/app.test.tsx` (6 tests): end-to-end UI buy/sell/expense, reselling flow, mixed loan funding + sale + partial/full/split repayment UI & Reports breakdown, theme toggle, public signup removal verification, local-only mode without Supabase credentials, and Safari PWA instructions.

---

## iPhone PWA Installation

1. Open the deployed HTTPS URL in **Safari** on your iPhone.
2. Tap the **Share** button in the Safari toolbar.
3. Scroll down and tap **Add to Home Screen**, then tap **Add**.
4. Launch **Finance** from your Home Screen to open in full-screen standalone mode without Safari navigation bars.

---

## Ownership & Rights

All rights reserved. No open-source license is granted at this time; all rights are retained by the repository owner.
