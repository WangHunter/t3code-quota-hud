# t3code-quota-hud

**English** | [简体中文](README.zh-CN.md)

[![Version](https://img.shields.io/badge/version-0.3.0-3D6470.svg)](https://github.com/WangHunter/t3code-quota-hud/releases)
[![Node](https://img.shields.io/badge/node-%3E%3D22.13.0-339933.svg)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![CI](https://github.com/WangHunter/t3code-quota-hud/actions/workflows/ci.yml/badge.svg)](https://github.com/WangHunter/t3code-quota-hud/actions/workflows/ci.yml)

A subscription quota dashboard and token telemetry HUD for T3 Code, using local CDP injection and SQLite/JSONL telemetry.

---

## Screenshots

| Sidebar Quota Card | Multi-Account & Pool Popover | Real-Time Token Telemetry HUD |
| :---: | :---: | :---: |
| ![Sidebar Quota Card](docs/screenshots/quota-card.png) | ![Quota Popover](docs/screenshots/quota-popover.png) | ![Telemetry Popover](docs/screenshots/telemetry-popover.png) |

---

## Features

### 1. Subscription Quota HUD
- **Persistent Sidebar Quota Card**: Mounted cleanly above the sidebar footer, showing weekly and 5-hour remaining percentages, color-coded health thresholds (green / amber / red), and reset countdowns.
- **Multi-Provider Auto-Follow & Pinning**: Reuses T3 Code's native frontend `usageLimits` state across **Antigravity**, **ChatGPT / Codex**, **Claude**, and external hub sources. Automatically follows the active thread's provider by default, with one-click pinning in the popover.
- **Antigravity quota lookup**: When native limits are unavailable, the daemon reads the locally saved T3 Antigravity access token and queries Google's quota endpoints using curl. A local Antigravity snapshot is used if the lookup fails or the token expires. The token is not persisted by the plugin.
- **Clean Empty-Provider Filtering**: Hides enabled providers that do not report quota windows to keep the popover compact.
- **Three Display Styles + Narrow-Sidebar Auto-Collapse**: Switch between `Bar`, `Ring`, and `Compact` styles live; automatically collapses into concentric dual rings when sidebar width `< 110px`.
- **Header Independent Pool Capsule**: Displays a floating remaining-quota pill in the chat header whenever an Antigravity thread switches to an independent billing pool (Claude / GPT / Argon / 3P).
- **Rich Detail Popover**: Grouped Antigravity model-pool cards (`Gemini`, `Claude / GPT`) with weekly quotas listed first, native refresh trigger, and direct shortcut to T3 Code's Usage page — inheriting all T3 Code light/dark/custom CSS theme variables.

### 2. Real-Time Token Telemetry HUD
- **Composer Bottom Status Pill**: Compact inline indicator showing a circular context-usage ring + `tok/s · TTFT` with a live pulsing dot during streaming.
- **Hover Detail Card**:
  - **Current Turn**: Turn & step count, total duration, streaming & end-to-end `tok/s`, latency breakdown (`TTFT | Stream | Total`), turn net token delta + cache-hit badge, and a dual-color `Thinking vs Text/Tools` output ratio bar.
  - **Session Totals**: Total turns & model calls, context window progress bar, and session average cache rate.
- **Multi-Provider Read-Only Parsers**:
  - **Antigravity**: Reads T3 Code's `antigravity-acp/conversations/<id>.db` (SQLite + Protobuf `gen_metadata`).
  - **Codex & Claude**: Reads local rollout/project JSONL logs + T3 Code `statev2.sqlite` (`contextUsage`), supplemented by a live frontend stream timer.

### 3. Standalone Token Analytics Panel (`Local Extensions → Token Analytics`)
- **Dedicated Settings Entry & One-Click Jump**: Mounts a native-styled **Local Extensions → Token Analytics** item in T3 Code's Settings sidebar without disturbing native routes, plus a direct shortcut button inside the quota popover.
- **Cross-Provider Incremental Aggregation (`core/analytics.mjs`)**: Combines T3 Code's `usage-scan-cache-v*.json` (Codex / Claude / Grok / Pi), Antigravity `conversations/*.db`, `statev2.sqlite` thread/project titles, and `usage-model-rates.json` into a fast disk-cached index (`~/.t3/local-ui/.cache/token-analytics-index.json`).
- **6 Core KPIs + USD / CNY Toggle**: API-equivalent value (with one-click `$ USD` / `¥ CNY` switch persisted to config), total tokens & breakdown, Prompt Cache hit rate & **cumulative cache savings ($/¥)**, session/subagent counts, average throughput/TTFT/thinking share, and **live subscription quota & burn-rate depletion forecast**.
- **Interactive Visualizations & Full Cross-Filtering**: GitHub-style contribution heatmap, 14-day stacked bars, and 24-hour coding activity distribution; click any date, model, quota pool, work scenario (`Tools`, `Subagent`, `Chat`, `Planning`, `Memory`, `Internal`), or workspace project to filter the entire dashboard instantaneously.
- **Session & Project Explorer + Export**: Searchable, sortable table with expandable parent/subagent trajectories, `<80%` low-cache warnings, and one-click **JSON / CSV** download.

### 4. Non-Invasive & Self-Healing Architecture
- **Zero Package Modification**: Never patches `app.asar`, `server.asar`, or executables.
- **Zero External npm Dependencies**: Pure Node.js 22+ built-ins (`node:sqlite`, native `WebSocket`, `node:http`).
- **Update-Resilient Windows Daemon**:
  - Hosted by a user-level Windows Scheduled Task (`T3LocalUiDaemon`) outside T3 Code's Job Object so the daemon survives client restarts.
  - **Automatic Shortcut Self-Healing (`shortcutAutoHeal`)**: Detects when T3 Code updates or switches channels (Beta ↔ Nightly ↔ Stable) and re-applies `--remote-debugging-port=0` to new shortcuts automatically.
  - **Cold-Start / Post-Update CDP Auto-Relaunch (`cdpAutoRelaunch`)**: Safely hands off freshly launched unflagged `--updated` / cold-start instances (strictly guarded by a `25s / 12s` startup window, active `statev2.sqlite-wal` write detection, and a 60s anti-loop cooldown — never interrupts an active conversation).

---

## Architecture

```mermaid
flowchart LR
  T3["T3 Code Desktop (Electron)"] -- "DevToolsActivePort (CDP)" --> Daemon["core/daemon.mjs"]
  Daemon -- "Runtime.evaluate Hot-Inject" --> UI["core/runtime.js + theme.css"]
  UI -- "Read-Only React Fiber / Effect-Atom" --> Quotas["T3 Native usageLimits"]
  UI -- "127.0.0.1 + Random Token API" --> Daemon
  Daemon -- "Read-Only (node:sqlite / JSONL / LevelDB)" --> Logs["statev2.sqlite + Provider Logs & Cache"]
```

---

## Requirements

- **Node.js `>= 22.13.0`** (for built-in `node:sqlite` and global `WebSocket`)
- **T3 Code Desktop** (Windows full lifecycle + self-healing; macOS supported via CLI)

---

## Quick Start

### Option 1: One-Prompt Install via Your AI Agent (Recommended)
Copy and send this prompt to your AI coding agent (Claude Code, Codex, Antigravity, T3 Code, etc.):

> Clone `https://github.com/WangHunter/t3code-quota-hud.git`, read `SKILL.md`, and run `node install.mjs doctor` followed by `node install.mjs install` to deploy and verify `t3code-quota-hud`.

### Option 2: Manual CLI Install

```bash
git clone https://github.com/WangHunter/t3code-quota-hud.git
cd t3code-quota-hud

# One-step install + relaunch (run in an external terminal when T3 Code is idle)
node install.mjs install --relaunch

# Verify live injection (wait ~3 seconds after T3 Code reopens)
node install.mjs verify
```

### Daily Management Commands

```bash
node install.mjs doctor        # Check Node.js, T3 Code executable, logs, shortcuts, CDP & daemon
node install.mjs status        # Check daemon, Scheduled Task, CDP targets & quota config
node install.mjs verify        # Verify injected CSS, quota card, telemetry pill & account count
node install.mjs relaunch      # Restart T3 Code with --remote-debugging-port=0 (safe in integrated terminal)
node install.mjs start-daemon  # Start background daemon
node install.mjs stop-daemon   # Stop background daemon
node install.mjs uninstall     # Lossless uninstall (removes live UI, stops daemon, deletes task, restores shortcuts)
node install.mjs uninstall --purge  # Also remove ~/.t3/local-ui/user/config.json
```

---

## Configuration

User preferences are stored at `~/.t3/local-ui/user/config.json` (preserved across upgrades and updated automatically from the UI popover):

```json
{
  "enabled": true,
  "language": "zh-CN",
  "modules": {
    "quotaBar": true,
    "headerPoolPill": true,
    "telemetryPill": true,
    "tokenAnalytics": true,
    "shortcutAutoHeal": true,
    "cdpAutoRelaunch": true
  },
  "quota": {
    "style": "bar",
    "clickAction": "popover",
    "show5hReset": false,
    "autoFollowProvider": true,
    "pinnedProviderId": null,
    "warnThresholdPct": 25,
    "critThresholdPct": 10
  },
  "telemetry": {
    "pollIntervalMs": 2000,
    "showContextRing": true,
    "showInDraft": false
  },
  "analytics": {
    "currency": "USD",
    "usdToCnyRate": 7.25,
    "defaultRangeDays": 30,
    "defaultMetric": "cost"
  }
}
```

Set `"language": "en"` for English UI labels or `"language": "zh-CN"` for Simplified Chinese.

---

## Development & Testing

```bash
npm test
```

See [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md), and [CHANGELOG.md](CHANGELOG.md).

---

## Safety Boundary & Disclaimer

- **Credentials**: Antigravity quota lookup reads the local T3 access token and sends it to Google's quota endpoints. It does not refresh tokens. Quota lookup uses the configured proxy when present.
- **Disclaimer**: `t3code-quota-hud` is an independent open-source community utility with no affiliation to T3 Code or any model provider. Runtime UI injection relies on Electron's local debugging port and internal DOM/state shapes that may change in future releases. Provided "AS IS" — run `node install.mjs uninstall` at any time to restore cleanly.

---

## Acknowledgments

- Inspired by [`Anarcadia/chuanban-antigravity-theme-patch`](https://github.com/Anarcadia/chuanban-antigravity-theme-patch) and [`ghang/ghang-antigravity-local-ui`](https://github.com/ghang/ghang-antigravity-local-ui).
- Built for [`pingdotgg/t3code`](https://github.com/pingdotgg/t3code).

## License

Released under the [MIT License](LICENSE).
