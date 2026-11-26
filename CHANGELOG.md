# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
