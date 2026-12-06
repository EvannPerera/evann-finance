# Changelog

All notable changes to **Évann Finance** are documented in this file.

## [1.0.4] - 2026-12-07

### Added
- **Account Trade-In Management**: Full multi-step CODM account trading lifecycle supporting:
  - **Receive Cash**: Trade an owned account for another account plus cash received.
  - **Pay Cash**: Trade an owned account plus additional cash paid (funded via Personal Cash, Active Borrowed Loans, or Mixed capital) for another account.
  - **Direct Exchange**: Account-for-account swap with zero cash exchanged.
  - **Multi-Step Trading Chains**: Consecutive trades involving previously received trade-in accounts, eventual cash resale of any owned trade-in account, and persistent `trade_chain_id` / `source_trade_id` lineage.
- **Trade History & UI Controls**: Added `Trade Account` action modal, `Trade-In` and `Traded` account badges, expandable **Trade History** chain viewer, optional estimated resale value tracking, and inline trade metadata editing (with immediate and final realized profit, carrying cost, and cash-flow breakdowns in Accounts and Financial Reports).
- **Undo Last Trade**: Safely reverses only the latest active trade on an inventory branch while strictly blocking intermediate trade reversals unless subsequent trades/sales are undone first; supports offline undo with clean rollback of cash flows, carrying cost, realized profit, and funding allocations.
- **Financial & Funding Integrity**:
  - **Cash-Recovery Carrying Cost Model**: Reduces inventory carrying cost by cash received (recognizing immediate realized profit once carrying cost reaches zero) and increases carrying cost by additional cash paid.
  - **Personal-First Cost Recovery**: Cash recovered during trades pays down personal exposure before releasing borrowed loan allocations, with exact loan-balance and allocation conservation.
- **Database Migration & Sync RPCs (`006_add_account_trades.sql`)**:
  - Added `public.account_trades`, extended `codm_accounts` (`trade_type`, `traded_at`, `trade_chain_id`, `source_trade_id`, `estimated_value_minor`, `carrying_borrowed_minor`) and `account_funding_allocations` (`trade_id`), and bumped client storage to Dexie v5 (`schemaVersion: 4` backups).
  - Added atomic RPCs `sync_execute_account_trade`, `sync_undo_account_trade`, and `sync_update_account_trade_metadata`, upgraded `sync_account_with_allocations` with legacy stale-client guards, and enforced server-generated canonical `v4:` write tokens, unique root chain validation, immutable operation payload replay verification, and concurrency conflict protection.

### Changed
- **Offline Sync & Conflict Resolution**: Added transactional `account_trades` push/pull sync, uncertain network timeout/drop reconciliation via deterministic operation IDs, and `keep_remote` atomic restoration for offline-undo conflicts.
- **Backward Compatibility**: Preserved all existing purchased, resold, loan-funded, expense, income, and repayment records and existing v1.0.3 client workflows.

## [1.0.3] - 2026-12-06

### Added
- **Interest-Free Loan & Investment Funding System**:
  - Added **Take Loan** and **Repay Loan** quick actions on the Dashboard alongside a dedicated **Loans** tab showing active/partially-paid/paid status, due dates, allocated purchases, available unused funds, and expandable repayment history.
  - Added CODM purchase funding selection (`Personal`, `Borrowed`, or `Mixed`) via `FundingAllocationFields`, supporting multiple loans funding a single purchase and a single loan funding multiple purchases while keeping loan debt independent of account sales.
  - Added explicit repayment funding-source tracking (`Other Funds` default, `Unused Loan`, and `Split`) recording `unusedBorrowedMinor` and `otherFundsMinor` (`available = principal − allocated − repaidFromUnused`), preventing sales or ordinary repayments from restoring borrowing capacity.
  - Extended Reports and Dashboard summaries to separate personal vs loan-funded purchases, loans received principal (excluded from income), loan principal repayments split by source (excluded from personal expenses), period-end outstanding debt, and borrowed vs personal unsold inventory.
  - Added non-destructive Dexie `v3` and `v4` IndexedDB schema upgrades and `v3` JSON backups (rejecting older `v1`/`v2` backup overwrites while loans exist).

### Security & Synchronization
- Added Supabase Migration [`005_add_loans_and_funding.sql`](supabase/migrations/005_add_loans_and_funding.sql) (and synchronized [`001_initial_schema.sql`](supabase/migrations/001_initial_schema.sql)):
  - Locked `public.loans`, `public.loan_repayments`, and `public.account_funding_allocations` to `SELECT`-only table privileges for `authenticated` with all mutations routed through `SECURITY DEFINER set search_path = public, pg_temp` RPCs (`sync_loan_record`, `sync_loan_repayment_record`, `sync_account_with_allocations`) enforcing `auth.uid()` ownership, `v3:` write tokens, and `expected_server_version` optimistic concurrency.
  - Restricted loan-funded `codm_accounts` (`borrowed`/`mixed`/allocated) to `sync_account_with_allocations` via transaction-local flags (`is distinct from '1'`) while preserving full `v1.0.2` compatibility for `personal` and `resold` records.
  - Enforced ascending `FOR UPDATE` lock ordering, immutable parent foreign keys (`loan_id`, `account_id`), chronological date constraints, `DEFERRABLE INITIALLY DEFERRED` commit-time funding consistency, and safe `ON DELETE CASCADE` cleanup when an owning `auth.users` account is deleted.
  - Updated client sync to perform pass-ordered capacity releases, atomic account+allocation RPC sync, transient `40001`/`40P01` lock retries, and non-destructive `SyncConflict` recovery (`localAllocations` / `remoteAllocations`).
  - Added `@electric-sql/pglite` real embedded PostgreSQL migration/RPC/RLS tests (`41/41` passing automated tests across 6 suites).

## [1.0.2] - 2026-12-05

### Added
- **CODM Account Reselling Feature**:
  - Added a dedicated **Resell Account** quick action on the Dashboard and **Resell** button in Accounts requiring only `Remark`, `Supplier Cost (LKR)`, and `Selling Price (LKR)` with live Profit/Loss preview (`Selling Price − Supplier Cost`) and `Personal investment: LKR 0`.
  - Distinguished `Purchased` vs `Resold` accounts with a `Resold` badge, a `Resold` filter pill, search/edit/delete support, and blocked `Undo Sale` from converting reselling records into purchased inventory.
  - Added a compact monthly **CODM Profit Breakdown** card (`Purchased P/L`, `Reselling P/L`, `Combined P/L`, and `resold` count) on the Dashboard and detailed reselling line items in Reports.
  - Updated financial calculations so reselling revenue and profit are included in CODM sales revenue, realized profit, and net monthly earnings; supplier payments are included as cash outflows without being counted as personal capital invested, unsold inventory, or personal expenses.
  - Added non-destructive Dexie `v2` IndexedDB upgrade (backfilling `tradeType = 'purchased'`), v2 JSON backup export with backward-compatible v1 backup import, Supabase migrations (`003_add_reselling_trade_type.sql` and `004_guard_outdated_client_writes.sql`), sync self-healing, and per-write `sync_write_token` + `BEFORE DELETE` trigger guards preventing outdated cached clients from overwriting, downgrading, or hard-deleting active reselling records.

## [1.0.1] - 2026-12-05

### Fixed
- **Header Clarity on iOS Standalone PWA**: Removed `backdrop-blur` compositing and transparency from the top header and bottom navigation bar, replacing them with solid, theme-aware opaque surfaces and full four-sided safe-area inset handling (`env(safe-area-inset-*)`) to keep logos, titles, and sync indicators crisp behind the Dynamic Island and status bar.
- **Keyboard-Aware Modals & Sheets (`VisualViewport` API)**: Added `useVisualViewport` and `KeyboardAwareModal` across all forms, settings, confirmation, backup, and conflict-resolution dialogs so modals resize cleanly above the iOS software keyboard, pin primary `Save` / `Confirm` / `Cancel` actions in a visible footer, scroll focused inputs into view, lock background page scrolling, preserve unsaved form state, and clean up listeners on unmount.
- **Automatic Focus-Zoom Prevention**: Enforced a minimum `16px` (`text-base`) computed font size on all `input`, `textarea`, and `select` elements globally (including Search, Month/Year selectors, `datetime-local`, and Auth inputs) while preserving accessible pinch-to-zoom.
- **Global Responsive Layout & Overflow Prevention**: Removed `overflow-x: hidden` workarounds and fixed overflow sources with `box-sizing: border-box`, `min-w-0` flex/grid constraints, `break-words` handling for long remarks and large `LKR` values, and narrow-screen (`320px+`) layout adjustments.

## [1.0.0] - 2026-12-04

### Added
- Initial MVP release of **Évann Finance** with local-first IndexedDB storage (`Dexie.js`), `LKR` integer minor-unit accounting, CODM account trading, expense/income tracking, monthly/yearly reports, JSON backup/restore, optional Supabase Auth & RLS sync with conflict preservation, and installable iPhone PWA support.
