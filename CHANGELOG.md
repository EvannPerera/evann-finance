# Changelog

All notable changes to **Évann Finance** are documented in this file.

## [1.0.1] - 2026-12-05

### Fixed
- **Header Clarity on iOS Standalone PWA**: Removed `backdrop-blur` compositing and transparency from the top header and bottom navigation bar, replacing them with solid, theme-aware opaque surfaces and full four-sided safe-area inset handling (`env(safe-area-inset-*)`) to keep logos, titles, and sync indicators crisp behind the Dynamic Island and status bar.
- **Keyboard-Aware Modals & Sheets (`VisualViewport` API)**: Added `useVisualViewport` and `KeyboardAwareModal` across all forms, settings, confirmation, backup, and conflict-resolution dialogs so modals resize cleanly above the iOS software keyboard, pin primary `Save` / `Confirm` / `Cancel` actions in a visible footer, scroll focused inputs into view, lock background page scrolling, preserve unsaved form state, and clean up listeners on unmount.
- **Automatic Focus-Zoom Prevention**: Enforced a minimum `16px` (`text-base`) computed font size on all `input`, `textarea`, and `select` elements globally (including Search, Month/Year selectors, `datetime-local`, and Auth inputs) while preserving accessible pinch-to-zoom.
- **Global Responsive Layout & Overflow Prevention**: Removed `overflow-x: hidden` workarounds and fixed overflow sources with `box-sizing: border-box`, `min-w-0` flex/grid constraints, `break-words` handling for long remarks and large `LKR` values, and narrow-screen (`320px+`) layout adjustments.

## [1.0.0] - 2026-12-04

### Added
- Initial MVP release of **Évann Finance** with local-first IndexedDB storage (`Dexie.js`), `LKR` integer minor-unit accounting, CODM account trading, expense/income tracking, monthly/yearly reports, JSON backup/restore, optional Supabase Auth & RLS sync with conflict preservation, and installable iPhone PWA support.
