# t3code-quota-hud Agent Installation & Maintenance Contract (`SKILL.md`)

This file is written for AI coding agents (T3 Code, Claude Code, Codex, Antigravity, etc.) asked by a user to install, upgrade, verify, or uninstall **`t3code-quota-hud`**.

## Hard Safety Boundaries
- Never modify T3 Code's `app.asar`, `server.asar`, or executable binaries.
- Never read, print, or transmit OAuth credentials, cookies, or API keys.
- **Never run `node install.mjs relaunch` (or `--force`) from inside an active T3 Code conversation** — doing so terminates your own session. Instead, complete `install`, check `cdpStatus`, and give the user the exact one-line `relaunch` command to run when idle.

## Step-by-Step Procedure

### 1. First-Time Install or Upgrade
1. Ensure Node.js `>= 22.13.0` is active (`node -v`).
2. Run diagnostics:
   ```bash
   node install.mjs doctor --json
   ```
3. Run installation (idempotent — preserves `~/.t3/local-ui/user/config.json` on upgrades):
   ```bash
   node install.mjs install --json
   ```
   - On Windows, this deploys `core/` to `~/.t3/local-ui/core/`, patches all T3 Code shortcuts (Beta / Nightly / Stable) with `--remote-debugging-port=0`, registers the user-level Task Scheduler task `T3LocalUiDaemon` (escapes T3 Code's Job Object), and starts the background daemon.
4. Inspect `cdpStatus` in the JSON output:
   - If `"ready"`: run `node install.mjs verify --json` immediately and confirm `ok: true`, `hasStyle: true`, `hasQuotaCard: true` (and `version` starts with `0.3.1-`; opening Settings exposes the `Local Extensions → Token Analytics` / `本地扩展 → Token 统计` panel backed by `/api/analytics`).
   - If `"missing_opt_in_flag"`:
     - If you are running **inside** T3 Code, DO NOT force-restart. Give the user:
       ```bash
       node "<repo-path>/install.mjs" relaunch
       ```
       and tell them to run `node "<repo-path>/install.mjs" verify` 3 seconds after T3 Code reopens.
     - If you are running in an **external terminal** and T3 Code is idle, run `node install.mjs relaunch` and then `node install.mjs verify`.

### 2. Uninstall (Lossless)
```bash
node install.mjs uninstall --json
```
Pass `--purge` only if the user explicitly wants to delete `~/.t3/local-ui/user/config.json` as well.
