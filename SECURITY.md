# Security Policy

## Security Model

`t3code-quota-hud` is designed with a strict local, read-only, non-invasive security boundary:

- **Loopback-only local API**: The background daemon binds strictly to `127.0.0.1` on an ephemeral port, requires a per-boot random bearer token (`X-T3-Local-UI-Token`), and enforces an explicit `Origin` allowlist (`127.0.0.1`, `localhost`, `t3code://`, `app://`).
- **Read-only local storage access**: SQLite databases (`statev2.sqlite`, Antigravity conversation DBs) and session JSONL logs are opened strictly read-only.
- **No credential access**: The plugin never reads OAuth token files, system keychains, or API keys. Quota figures are read from T3 Code's already-rendered frontend state.
- **No binary tampering**: T3 Code application bundles (`app.asar`, `server.asar`) are never modified.

## Reporting a Vulnerability

If you discover a security vulnerability (for example, an origin-bypass issue, local privilege escalation, or injection flaw in the daemon or installer), please **do not** open a public issue with exploit details.

Instead, please report it privately via GitHub Security Advisories on [`WangHunter/t3code-quota-hud`](https://github.com/WangHunter/t3code-quota-hud/security/advisories/new). We will acknowledge receipt and work on a fix promptly.
