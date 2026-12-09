# t3code-quota-hud

**English** | [简体中文](README.zh-CN.md)

[![Version](https://img.shields.io/badge/version-0.3.1-3D6470.svg)](https://github.com/WangHunter/t3code-quota-hud/releases)
[![Node](https://img.shields.io/badge/node-%3E%3D22.13.0-339933.svg)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![CI](https://github.com/WangHunter/t3code-quota-hud/actions/workflows/ci.yml/badge.svg)](https://github.com/WangHunter/t3code-quota-hud/actions/workflows/ci.yml)

A subscription quota dashboard and token telemetry HUD for T3 Code, using local CDP injection and SQLite/JSONL telemetry.

---

## Screenshots

### Subscription Quota HUD & Real-Time Telemetry

| Sidebar Quota Card | Multi-Account & Pool Popover | Real-Time Token Telemetry HUD |
| :---: | :---: | :---: |
| ![Sidebar Quota Card](docs/screenshots/quota-card.png) | ![Quota Popover](docs/screenshots/quota-popover.png) | ![Telemetry Popover](docs/screenshots/telemetry-popover.png) |

### Token Analytics Dashboard (`Local Extensions → Token Analytics`)

| Overview | Sessions |
| :---: | :---: |
| ![Token Analytics Overview](docs/screenshots/token-analytics-overview.png) | ![Token Analytics Sessions](docs/screenshots/token-analytics-sessions.png) |

**Requests with active 5-hour windows and a cost breakdown on hover**

![Active request windows with an API-equivalent cost breakdown and collapsed history](docs/screenshots/token-analytics-requests.png)

---

## Features

### 1. Subscription Quota HUD
- **Persistent Sidebar Quota Card**: Mounted cleanly above the sidebar footer, showing weekly and 5-hour remaining percentages, color-coded health thresholds (green / amber / red), and reset countdowns.
- **Quota Pace Marker**: The vertical mark on a quota bar shows how much quota would remain at a steady pace for that point in the window.
- **Local CLI Quotas**: The daemon queries the accounts signed into `codex app-server` and `agy usage --json`. It queries each CLI at most once per minute while the UI polls for snapshots. Manual refreshes are limited to once every 15 seconds. Set `quota.autoRefresh` to `false` to query the CLIs only when you click Refresh.
- **Subscription Sources & Fallbacks**: Local readings take priority. Antigravity Desktop snapshots can appear as cached readings when the CLI is unavailable. Subscriptions without a local reading can use T3 Code's `usageLimits` or external hub sources. The sidebar follows the active provider by default and supports pinning in the popover.
- **Clean Empty-Provider Filtering**: Hides enabled providers that do not report quota windows to keep the popover compact.
- **Three Display Styles + Narrow-Sidebar Auto-Collapse**: Switch between `Bar`, `Ring`, and `Compact` styles live; automatically collapses into concentric dual rings when sidebar width `< 110px`.
- **Header Independent Pool Capsule**: Displays a floating remaining-quota pill in the chat header whenever an Antigravity thread switches to an independent billing pool (Claude / GPT / Argon / 3P).
- **Quota Popover**: Shared quota rows across subscriptions, with Antigravity grouped by model pool. It offers a local refresh, a shortcut to Token Analytics, and support for T3 Code light, dark, and custom themes.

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
- **4-Tab Magpie-Style Navigation (`Overview | Requests | Sessions | Context`)**: Organizes metrics cleanly across dedicated sub-views sharing top global filters (`$ USD / ¥ CNY`, metrics with formula explanations for `Weighted` and `Net New`, date ranges, agents, and cross-filter chips).
- **Cross-Agent Incremental Aggregation (`core/analytics.mjs`)**: Combines T3 Code's `usage-scan-cache-v*.json` (Codex / Claude / Grok / Pi), Antigravity `conversations/*.db`, `statev2.sqlite` thread/project titles & turn items (tools & skills), and `usage-model-rates.json` into a disk-cached index (`~/.t3/local-ui/.cache/token-analytics-index.json`).
- **6 Core KPIs & Period Deltas**: Sessions (with median & P90 tokens), total tokens (`blended $/1M`), API-equivalent cost (`monthly estimate` + USD/CNY switch), cache reads & savings, true idle-filtered active coding time, and **live subscription quota & burn-rate depletion forecast**.
- **Fixed 6-Month Heatmap, Day Vitality & Activity Insights**: Fixed 26-week contribution heatmap, selected-day activity, `7×24` weekday-by-hour matrix, and daily or monthly trends.
- **Request Windows & Cost Breakdown**: The 5-hour section shows current and historical windows for agents with reported subscription quotas. Subscriptions without an active local window show their remaining quota and reported reset time. Use the Agent filter or expand the last 14 days of history. Hover over the amount to see input, cache and output costs, plus a per-model breakdown for windows with multiple models. Amounts use recorded usage costs or matching API rates, with unpriced calls flagged separately. Refer to your subscription or relay bill for actual charges.
- **Deep Session, Tool & Context Analytics**: Session shape histogram (`Messages | Duration | Tool Calls`), top tools & 5-category stacked bar, skill invocations, prompt context scale & cache hit distributions, heaviest/low-cache alerts, 10-per-page paginated session explorer with inline detail drawer (`Open Thread ↗`), and **Copy Markdown Summary / JSON / CSV** export.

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
  UI -- "Supplemental quota sources" --> Quotas["T3 Native usageLimits"]
  UI -- "127.0.0.1 + Random Token API" --> Daemon
  Daemon -- "Read subscription quotas" --> CLI["Codex CLI / Antigravity CLI"]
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

- **Quota Data**: The HUD reads T3 Code's native usage limits and falls back to the local Antigravity Desktop quota snapshot.
- **Disclaimer**: `t3code-quota-hud` is an independent open-source community utility with no affiliation to T3 Code or any model provider. Runtime UI injection relies on Electron's local debugging port and internal DOM/state shapes that may change in future releases. Provided "AS IS" — run `node install.mjs uninstall` at any time to restore cleanly.

---

## Acknowledgments

- Inspired by [`Anarcadia/chuanban-antigravity-theme-patch`](https://github.com/Anarcadia/chuanban-antigravity-theme-patch) and [`ghang/ghang-antigravity-local-ui`](https://github.com/ghang/ghang-antigravity-local-ui).
- Built for [`pingdotgg/t3code`](https://github.com/pingdotgg/t3code).

## License

Released under the [MIT License](LICENSE).
