# Changelog

All notable changes to **Évann Finance** are documented in this file.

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
