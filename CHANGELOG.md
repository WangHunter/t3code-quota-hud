# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.3.1] - 2026-11-29

### Added & Improved
- **4-Tab Analytics Architecture (`Overview | Requests | Sessions | Context`)**: Reorganized the standalone Token Analytics dashboard with shared top global filters (`$ USD / ¥ CNY`, metric, range, provider, and active filter chips) and clean sub-views inspired by Magpie's Usage view.
- **Deep Session, Tool & Context Metrics (`core/analytics.mjs`, `core/analytics-logic.mjs`)**: Added idle-filtered active coding duration (`computeActiveDurationMs`), session token median & P90 quantiles, Top 5 heaviest sessions (`Tokens / Cost / Active`), session shape histogram (`Messages / Duration / Tool Calls`), Tool usage & 5-category stacked distribution (`orchestration_v2_projection_turn_items` + Antigravity steps), Skill tracking, prompt context scale & cache hit histograms, and heaviest/low-cache alert lists.
- **Paginated Session Explorer (10 rows/page) & Inline Detail Drawer**: Replaced "load more" with full pagination (`paginateItems`), switched to a 6-column fixed-layout table (eliminating horizontal clipping at 1240px), moved speed/TTFT to inline tags, and added clickable inline detail drawers with 5-part token split bar, savings/per-call stats, and direct `Open Thread ↗` jump for active T3 threads.
- **Fixed 6-Month Heatmap + Selected Day Vitality Panel**: Heatmap is always fixed to the last 26 weeks (Monday–Sunday aligned) regardless of the KPI range filter, paired with a live **Day Vitality** ring (`0–100` score, tier badge, delta vs 6-month average, daily stats) and current/longest streak + clickable peak day strip; cross-range date clicks now filter properly even when outside `rangeDays`.
- **Request Trends & Exports**: Added period-over-period KPI deltas, monthly API-equivalent estimates, an interactive agent breakdown, daily and monthly trends, a weekday-by-hour heatmap, and one-click **Copy Markdown Summary**.
- **5-Hour Request Windows**: Shows active usage windows with countdowns, an Agent filter, and expandable 14-day history. Deduplicates overlapping usage records, shows input, cache, output, and per-model cost breakdowns on hover, and flags calls with no matching price.
- **Quota Pace Markers**: Added steady-pace markers to quota bars. The quota popover footer now contains `Refresh` and `Token Stats`.

## [0.3.0] - 2026-11-29

### Added
- **Standalone Settings Section `Local Extensions → Token Analytics` (`本地扩展 → Token 统计`)**:
  - Mounts inside T3 Code's Settings navigation sidebar cleanly with zero React reconciliation conflict, plus a one-click `Token Stats` button inside the quota popover.
  - **Cross-Provider Incremental Read-Only Indexer (`core/analytics.mjs`, `/api/analytics`)**: Aggregates Antigravity `conversations/*.db`, T3 `usage-scan-cache-v*.json` (Codex, Claude Code, Grok, Pi), `statev2.sqlite` thread/project titles, and `usage-model-rates.json` pricing with incremental disk & memory caching.
  - **Shared Analytics View Model (`core/analytics-logic.mjs`)**: Supports `$ USD` / `¥ CNY` instant currency switching (persisted to `config.analytics.currency`), 5 metrics (`cost`, `total`, `weighted`, `billable`, `calls`), 5 date ranges, 6 core KPI cards (including cumulative Prompt Cache cost savings and live subscription quota burn-rate depletion forecasting), Monday–Sunday aligned contribution heatmap, 14-day stacked trend bars, 24-hour coding activity bars, model/pool and 6-scenario attribution, full dashboard cross-filtering, searchable/sortable session table with parent/subagent expansion, low-cache `<80%` filter, and JSON/CSV export.
- **Configuration & Unit Tests**: Added `modules.tokenAnalytics` and `analytics.*` preferences to `core/config.mjs` and `user/config.json`, plus comprehensive tests in `tests/analytics.test.mjs`.

## [0.2.0] - 2026-11-26

### Added
- **Read-Only Antigravity Local Quota Fallback (`core/quota-fallback.mjs`, `/api/quota-fallback`)**: Automatically reads the already-rendered Antigravity quota snapshot (`ag-quota-cache-v1`) from local Antigravity Desktop storage strictly read-only when T3 Code does not expose native Antigravity `usageLimits` (e.g. Nightly builds after upstream `#42854`). Zero credential access and zero extra upstream requests.
- **Automatic Windows Shortcut Self-Healing (`modules.shortcutAutoHeal`)**: Background daemon detects T3 Code binary updates or channel switches (Beta ↔ Nightly ↔ Stable) and re-applies `--remote-debugging-port=0` to new shortcuts automatically.
- **Safe Cold-Start / Post-Update CDP Auto-Relaunch (`modules.cdpAutoRelaunch`)**: Automatically hands off freshly launched unflagged T3 Code instances (`--updated` within 25s / cold start within 12s) while preserving Windows system proxy env vars, guarded by active `statev2.sqlite-wal` write detection and a 60s anti-loop cooldown.
- **One-Command Install & Agent Skill**: Added `node install.mjs install --relaunch` and [`SKILL.md`](SKILL.md) for zero-friction AI Agent installation.
- **Bilingual Documentation**: Default English [`README.md`](README.md) with language switcher to Simplified Chinese [`README.zh-CN.md`](README.zh-CN.md).

## [0.1.0] - 2026-11-26

### Added
- **Quota HUD (`M1`)**:
  - Bottom-left persistent quota card in T3 Code sidebar with weekly & 5h limit progress bars, severity color levels, reset countdowns, and automatic collapse into dual concentric rings when sidebar width `< 110px`.
  - Three display styles (`bar`, `ring`, `compact`) persisted in `~/.t3/local-ui/user/config.json`.
  - Multi-provider auto-follow with one-click account pinning, hiding providers with no active quota windows.
  - Antigravity model pool breakdown cards (`Gemini`, `Claude / GPT`, `Argon`) with weekly limits listed first, plus top header capsule for non-Gemini independent pools.
  - Native quota refresh trigger and quick jump to T3 Code's built-in Usage view.
- **Real-time Telemetry HUD (`M2`)**:
  - Composer-bottom live telemetry pill (`tok/s · TTFT` + context usage ring) and hover detail popover (streaming/E2E speed, TTFT/stream/total latency, turn delta & cache hit rate, thinking vs response/tools split bar, session totals, context bar, average cache rate).
  - Read-only telemetry parsers for T3 Code `statev2.sqlite`, Antigravity `antigravity-acp/conversations/<id>.db` (SQLite + Protobuf), Codex rollout JSONL, and Claude project JSONL, supplemented by frontend stream timing.
- **Lifecycle CLI & Daemon (`install.mjs`, `core/daemon.mjs`)**:
  - Non-invasive local CDP hot-injection over Node.js 22 native `WebSocket` and `node:sqlite` with zero external dependencies.
  - Ephemeral localhost API authenticated with a per-boot random token and strict `Origin` check.
  - Windows Task Scheduler daemon hosting (`T3LocalUiDaemon`), integrated-terminal-safe relaunch (`T3LocalUiRelaunch`), automatic Windows shortcut discovery/patching with lossless backup & uninstall restore.
  - Full automated test suite (`npm test`).
