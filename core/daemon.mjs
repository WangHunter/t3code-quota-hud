import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { getTokenAnalyticsSnapshot } from './analytics.mjs';

// ---- Token 统计：worker 线程 + stale-while-revalidate ----
let analyticsWorker = null;
let analyticsSeq = 0;
const analyticsPending = new Map();
let analyticsInflight = null;
let analyticsLast = null; // { payload, at }

function ensureAnalyticsWorker() {
  if (analyticsWorker) return analyticsWorker;
  const w = new Worker(fileURLToPath(new URL('./analytics-worker.mjs', import.meta.url)));
  w.on('message', (m) => {
    const p = analyticsPending.get(m.id);
    if (!p) return;
    analyticsPending.delete(m.id);
    if (m.ok) p.resolve(m.payload);
    else p.reject(new Error(m.error));
  });
  const fail = (err) => {
    for (const p of analyticsPending.values()) p.reject(err);
    analyticsPending.clear();
    if (analyticsWorker === w) analyticsWorker = null;
  };
  w.on('error', fail);
  w.on('exit', () => fail(new Error('analytics worker exited')));
  analyticsWorker = w;
  return w;
}

function runAnalyticsInWorker(force) {
  return new Promise((resolve, reject) => {
    try {
      const id = ++analyticsSeq;
      analyticsPending.set(id, { resolve, reject });
      ensureAnalyticsWorker().postMessage({ id, force });
    } catch (err) {
      reject(err);
    }
  });
}

function refreshAnalytics(force) {
  if (analyticsInflight && !force) return analyticsInflight;
  const p = runAnalyticsInWorker(force)
    .catch((err) => {
      // worker 不可用时回退到主线程同步计算
      if (/worker/i.test(String(err?.message))) return getTokenAnalyticsSnapshot({ force });
      throw err;
    })
    .then((payload) => {
      analyticsLast = { payload, at: Date.now() };
      return payload;
    })
    .finally(() => {
      if (analyticsInflight === p) analyticsInflight = null;
    });
  analyticsInflight = p;
  return p;
}

async function getAnalyticsSnapshotAsync({ force = false, wait = false } = {}) {
  if (force || wait || !analyticsLast) return refreshAnalytics(force);
  const age = Date.now() - analyticsLast.at;
  if (age > 15_000) refreshAnalytics(false).catch(() => {});
  return { ...analyticsLast.payload, stale: age > 15_000, cacheAgeMs: age };
}
// 预热：daemon 启动后先在 worker 里算一次，用户首次打开即命中缓存
setTimeout(() => refreshAnalytics(false).catch(() => {}), 3000).unref?.();
import { CdpPageClient, discoverT3CodeTargets } from './cdp.mjs';
import { loadConfig, saveConfig } from './config.mjs';
import {
  CORE_DIR,
  findT3CodeExecutable,
  findWindowsT3Shortcuts,
  getPluginHomeDir,
  getPluginLogPath,
  getPluginPidPath,
  getPluginRuntimeStatePath,
  getT3StateDbPath
} from './paths.mjs';
import { createQuotaReader } from './quota-probe.mjs';
import { getThreadTelemetry, hasSqliteSupport } from './telemetry.mjs';

const DAEMON_VERSION = '0.3.1';
const POLL_INTERVAL_MS = 2500;
const AUTH_TOKEN = crypto.randomBytes(24).toString('hex');
const readQuotaSnapshot = createQuotaReader();

const activeClients = new Map(); // targetId -> CdpPageClient
const ignoredUnflaggedPids = new Set();
let lastShortcutHealCheckAt = 0;
let lastKnownExeSig = '';
let isAutoRelaunching = false;
let serverPort = 0;
let currentBundle = null;
let lastCdpStatus = {
  connected: false,
  ports: [],
  injectedCount: 0,
  targetIds: [],
  lastCheckAt: null,
  lastError: null
};

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}\n`;
  try {
    fs.mkdirSync(getPluginHomeDir(), { recursive: true });
    fs.appendFileSync(getPluginLogPath(), line, 'utf8');
  } catch {
    // ignore log write errors
  }
  if (process.env.T3_LOCAL_UI_DEBUG === '1') {
    process.stdout.write(line);
  }
}

function stripExportsForBrowser(esmSource) {
  return String(esmSource || '')
    .replace(/^\s*export\s+(?=(?:async\s+)?function|const|let|var|class)/gm, '')
    .replace(/^\s*export\s*\{[^}]*\}\s*;?\s*$/gm, '');
}

export function buildInjectionBundle(apiBase, token) {
  const cfg = loadConfig();
  const css = fs.readFileSync(path.join(CORE_DIR, 'theme.css'), 'utf8');
  const quotaLogicRaw = fs.readFileSync(path.join(CORE_DIR, 'quota-logic.mjs'), 'utf8');
  const analyticsLogicRaw = fs.readFileSync(path.join(CORE_DIR, 'analytics-logic.mjs'), 'utf8');
  const runtimeRaw = fs.readFileSync(path.join(CORE_DIR, 'runtime.js'), 'utf8');

  const quotaLogicBrowser = stripExportsForBrowser(quotaLogicRaw);
  const analyticsLogicBrowser = stripExportsForBrowser(analyticsLogicRaw);
  const hash = crypto
    .createHash('sha256')
    .update(DAEMON_VERSION)
    .update(css)
    .update(quotaLogicBrowser)
    .update(analyticsLogicBrowser)
    .update(runtimeRaw)
    .update(JSON.stringify(cfg))
    .update(apiBase)
    .update(token)
    .digest('hex')
    .slice(0, 10);

  const versionTag = `${DAEMON_VERSION}-${hash}`;
  const bootPayload = {
    version: versionTag,
    apiBase,
    token,
    config: cfg,
    css
  };

  const script = `(() => {
  try {
    if (window.top !== window) return { status: 'skipped-iframe' };
    if (window.__t3LocalUiVersion === ${JSON.stringify(versionTag)} && document.getElementById('t3lui-style')) {
      return { status: 'up-to-date', version: window.__t3LocalUiVersion };
    }
    if (typeof window.__t3LocalUiTeardown === 'function') {
      try { window.__t3LocalUiTeardown(); } catch (e) {}
    }
    const __T3LUI_BOOT__ = ${JSON.stringify(bootPayload)};
    const __T3LUI_QUOTA_LOGIC__ = (() => {
${quotaLogicBrowser}
      return {
        clampPct,
        remainingPctFromWindow,
        parseResetMs,
        classifyWindowSpan,
        extractAntigravityPoolKey,
        groupAntigravityQuotaWindows,
        modelToAntigravityPool,
        orderQuotaWindows,
        levelOfRemaining,
        getWindowDurationMs,
        computeWindowPace,
        formatResetCountdown,
        formatCompactCountdown,
        formatQuotaUpdateAge,
        normalizeProvidersQuota,
        selectPrimaryAccount,
        extractAccountDisplayBuckets
      };
    })();
    const __T3LUI_ANALYTICS_LOGIC__ = (() => {
${analyticsLogicBrowser}
      return {
        SCENARIO_ORDER,
        PROVIDER_ORDER,
        DEFAULT_SESSION_SORT,
        createEmptyTotals,
        addTotals,
        createDefaultAnalyticsState,
        formatCompactToken,
        formatCurrency,
        getTotalTokens,
        getBillableTokens,
        getMetricValue,
        formatMetricValue,
        calcCacheRate,
        toLocalDateStr,
        parseLocalDateMs,
        calcDateRangeBounds,
        calcHalfYearBounds,
        isDateInRange,
        matchesFact,
        buildHeatmapGrid,
        computeDayVitality,
        computeStreaks,
        buildWeekdayHourMatrix,
        computeMonthlySummary,
        paginateItems,
        computeQuantile,
        formatDurationShort,
        classifyToolCategory,
        computeSessionShapeHistogram,
        computeToolAndSkillUsage,
        computeContextAnalytics,
        computeTopSessions,
        computeDiagnosticInsights,
        computeQuotaBurnForecasts,
        filterAndSortSessions,
        computeAnalyticsViewModel,
        formatMarkdownSummary,
        exportAnalyticsToJson,
        exportAnalyticsToCsv
      };
    })();
${runtimeRaw}
    window.__t3LocalUiVersion = ${JSON.stringify(versionTag)};
    return { status: 'injected', version: ${JSON.stringify(versionTag)} };
  } catch (err) {
    return { status: 'error', error: String(err && err.stack || err) };
  }
})();`;

  return {
    version: versionTag,
    config: cfg,
    script
  };
}

function isAllowedOrigin(origin) {
  if (!origin) return true;
  return (
    /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin) ||
    origin.startsWith('t3code://') ||
    origin.startsWith('app://') ||
    origin === 'null'
  );
}

function sendJson(res, status, obj, origin) {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  };
  // T3 Desktop strips Origin from some loopback requests before sending them.
  // The renderer still expects its own origin in the response.
  const responseOrigin = origin || 't3code://app';
  if (isAllowedOrigin(responseOrigin)) {
    headers['Access-Control-Allow-Origin'] = responseOrigin;
    headers['Access-Control-Allow-Headers'] = 'Content-Type, X-T3-Local-UI-Token';
    headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
  }
  res.writeHead(status, headers);
  res.end(JSON.stringify(obj));
}

function readRequestBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new Error('Payload too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function writeRuntimeState() {
  try {
    fs.mkdirSync(getPluginHomeDir(), { recursive: true });
    const state = {
      version: DAEMON_VERSION,
      pid: process.pid,
      port: serverPort,
      token: AUTH_TOKEN,
      sqliteSupported: hasSqliteSupport(),
      startedAt: new Date().toISOString(),
      cdp: lastCdpStatus
    };
    const p = getPluginRuntimeStatePath();
    const tmp = `${p}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, p);
  } catch {
    // ignore state write errors
  }
}

function startHttpServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      const origin = req.headers.origin || '';
      if (!isAllowedOrigin(origin)) {
        sendJson(res, 403, { ok: false, error: 'Origin denied' }, origin);
        return;
      }

      if (req.method === 'OPTIONS') {
        sendJson(res, 204, {}, origin);
        return;
      }

      const url = new URL(req.url || '/', `http://127.0.0.1:${serverPort || 1}`);
      const pathname = url.pathname;

      if (pathname === '/api/health' && req.method === 'GET') {
        sendJson(
          res,
          200,
          {
            ok: true,
            version: DAEMON_VERSION,
            bundleVersion: currentBundle?.version || null,
            pid: process.pid,
            port: serverPort,
            sqliteSupported: hasSqliteSupport(),
            cdp: lastCdpStatus
          },
          origin
        );
        return;
      }

      const reqToken = req.headers['x-t3-local-ui-token'] || url.searchParams.get('token') || '';
      if (reqToken !== AUTH_TOKEN) {
        sendJson(res, 401, { ok: false, error: 'Unauthorized' }, origin);
        return;
      }

      if (pathname === '/api/config' && req.method === 'GET') {
        sendJson(res, 200, { ok: true, config: loadConfig() }, origin);
        return;
      }

      if (pathname === '/api/config' && req.method === 'POST') {
        try {
          const body = await readRequestBody(req);
          const patch = JSON.parse(body || '{}');
          const next = saveConfig(patch);
          currentBundle = buildInjectionBundle(`http://127.0.0.1:${serverPort}`, AUTH_TOKEN);
          void syncTargets();
          sendJson(res, 200, { ok: true, config: next }, origin);
        } catch (err) {
          sendJson(res, 400, { ok: false, error: String(err?.message || err) }, origin);
        }
        return;
      }

      if (pathname === '/api/metrics' && req.method === 'GET') {
        const threadId = url.searchParams.get('threadId') || '';
        const payload = getThreadTelemetry(threadId);
        sendJson(res, 200, payload, origin);
        return;
      }

      if (pathname === '/api/quota' && (req.method === 'GET' || req.method === 'POST')) {
        const quota = await readQuotaSnapshot({
          refresh: req.method === 'POST',
          autoRefresh: currentBundle?.config.quota.autoRefresh ?? loadConfig().quota.autoRefresh
        });
        sendJson(res, 200, { ok: true, ...quota }, origin);
        return;
      }

      if (pathname === '/api/analytics' && req.method === 'GET') {
        try {
          const force = url.searchParams.get('force') === '1' || url.searchParams.get('force') === 'true';
          const wait = url.searchParams.get('wait') === '1';
          const payload = await getAnalyticsSnapshotAsync({ force, wait });
          sendJson(res, 200, payload, origin);
        } catch (err) {
          sendJson(res, 500, { ok: false, error: String(err?.message || err) }, origin);
        }
        return;
      }

      if (pathname === '/api/verify-injection' && req.method === 'GET') {
        const results = [];
        for (const [id, client] of activeClients.entries()) {
          if (client.closed) continue;
          try {
            const probe = await client.evaluate(`(() => ({
              version: window.__t3LocalUiVersion || null,
              hasStyle: Boolean(document.getElementById('t3lui-style')),
              hasQuotaCard: Boolean(document.getElementById('t3lui-sidebar-quota')),
              hasTelemetryPill: Boolean(document.getElementById('t3lui-telemetry-pill')),
              hasAnalyticsNav: Boolean(document.getElementById('t3lui-token-nav-btn')),
              analyticsPanelActive: Boolean(
                document.getElementById('t3lui-token-analytics-panel') &&
                !document.getElementById('t3lui-token-analytics-panel').hidden
              ),
              quotaAccounts: window.__t3LocalUiDebug ? window.__t3LocalUiDebug().quotaAccountCount : 0,
              title: document.title,
              url: location.href
            }))()`);
            results.push({ targetId: id, ok: true, probe });
          } catch (err) {
            results.push({ targetId: id, ok: false, error: String(err?.message || err) });
          }
        }
        sendJson(res, 200, { ok: true, targets: results }, origin);
        return;
      }

      sendJson(res, 404, { ok: false, error: 'Not found' }, origin);
    });

    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      serverPort = typeof addr === 'object' && addr ? addr.port : 0;
      resolve(server);
    });
  });
}

export function evaluateColdStartRelaunchDecision(proc, opts = {}) {
  const {
    nowMs = Date.now(),
    ignoredPids = new Set(),
    handledPids = [],
    lastRelaunchAtMs = 0,
    walMtimeMs = 0,
    cooldownMs = 60000
  } = opts;

  if (!proc || !proc.pid || !proc.exePath) return { allow: false, reason: 'invalid-proc' };
  if (proc.hasCdpFlag) return { allow: false, reason: 'already-has-cdp' };
  if (ignoredPids.has(proc.pid)) return { allow: false, reason: 'ignored-pid' };

  const maxWindowSec = proc.hasUpdatedFlag ? 25 : 12;
  if (!Number.isFinite(proc.elapsedSec) || proc.elapsedSec < 0 || proc.elapsedSec > maxWindowSec) {
    return { allow: false, reason: 'outside-cold-start-window', rememberIgnore: true };
  }

  const procBirthMs = nowMs - proc.elapsedSec * 1000;
  if (walMtimeMs > 0 && walMtimeMs > procBirthMs + 1500) {
    return { allow: false, reason: 'active-wal-write', rememberIgnore: true };
  }

  if (handledPids.includes(proc.pid) || (lastRelaunchAtMs > 0 && nowMs - lastRelaunchAtMs < cooldownMs)) {
    return { allow: false, reason: 'cooldown-guard', rememberIgnore: true };
  }

  return {
    allow: true,
    reason: proc.hasUpdatedFlag ? 'cold-start-post-update' : 'cold-start-unflagged'
  };
}

function getFileSignature(filePath) {
  try {
    const st = fs.statSync(filePath);
    return `${filePath}|${st.size}|${Math.floor(st.mtimeMs)}`;
  } catch {
    return '';
  }
}

function maybeAutoHealWindowsShortcuts(cfg) {
  if (process.platform !== 'win32') return;
  if (cfg?.enabled === false || cfg?.modules?.shortcutAutoHeal === false) return;

  const now = Date.now();
  if (now - lastShortcutHealCheckAt < 30000) return;
  lastShortcutHealCheckAt = now;

  const exePath = findT3CodeExecutable();
  if (!exePath) return;
  const sig = getFileSignature(exePath);
  if (!sig) return;

  const sigFile = path.join(getPluginHomeDir(), 'shortcut-heal-state.json');
  if (!lastKnownExeSig && fs.existsSync(sigFile)) {
    try {
      lastKnownExeSig = JSON.parse(fs.readFileSync(sigFile, 'utf8'))?.sig || '';
    } catch {
      lastKnownExeSig = '';
    }
  }
  if (sig === lastKnownExeSig) return;

  const shortcuts = findWindowsT3Shortcuts();
  const backupPath = path.join(getPluginHomeDir(), 'shortcuts-backup.json');
  let backup = {};
  if (fs.existsSync(backupPath)) {
    try {
      backup = JSON.parse(fs.readFileSync(backupPath, 'utf8'));
    } catch {
      backup = {};
    }
  }

  let healed = 0;
  for (const lnk of shortcuts) {
    try {
      const escaped = lnk.replace(/'/g, "''");
      const res = spawnSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-Command',
          `$wsh = New-Object -ComObject WScript.Shell; $s = $wsh.CreateShortcut('${escaped}'); @{ TargetPath = $s.TargetPath; Arguments = $s.Arguments } | ConvertTo-Json -Compress`
        ],
        { encoding: 'utf8', windowsHide: true, timeout: 4000 }
      );
      if (res.status !== 0 || !res.stdout) continue;
      const info = JSON.parse(res.stdout.trim());
      if (!info?.TargetPath || !/t3\s*code/i.test(info.TargetPath)) continue;
      const origArgs = String(info.Arguments || '');
      if (/--remote-debugging-port(?:=|\s|$)/i.test(origArgs)) continue;
      if (!(lnk in backup)) backup[lnk] = { originalArguments: origArgs };
      const nextArgs = origArgs.trim() ? `${origArgs.trim()} --remote-debugging-port=0` : '--remote-debugging-port=0';
      const escArgs = nextArgs.replace(/'/g, "''");
      const saveRes = spawnSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-Command',
          `$wsh = New-Object -ComObject WScript.Shell; $s = $wsh.CreateShortcut('${escaped}'); $s.Arguments = '${escArgs}'; $s.Save()`
        ],
        { encoding: 'utf8', windowsHide: true, timeout: 4000 }
      );
      if (saveRes.status === 0) healed += 1;
    } catch {
      // ignore individual shortcut error
    }
  }

  lastKnownExeSig = sig;
  try {
    fs.writeFileSync(backupPath, JSON.stringify(backup, null, 2) + '\n', 'utf8');
    fs.writeFileSync(
      sigFile,
      JSON.stringify({ sig, updatedAt: new Date().toISOString(), healed }, null, 2) + '\n',
      'utf8'
    );
  } catch {
    // ignore state persist error
  }
  if (healed > 0) {
    log(`Auto-healed ${healed} Windows shortcut(s) with --remote-debugging-port=0 after T3 Code update.`);
  }
}

function probeWindowsT3MainProcesses() {
  if (process.platform !== 'win32') return [];
  const ps = `
    $procs = Get-CimInstance Win32_Process | Where-Object {
      $_.Name -match '^T3\\s*Code' -and
      $_.CommandLine -notmatch '--type=' -and
      $_.CommandLine -notmatch 'server\\.asar' -and
      $_.ExecutablePath
    }
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $out = @()
    foreach ($p in $procs) {
      $startMs = if ($p.CreationDate) { ([DateTimeOffset]$p.CreationDate).ToUnixTimeMilliseconds() } else { 0 }
      $elapsedSec = if ($startMs -gt 0) { [Math]::Max(0, ($now - $startMs) / 1000.0) } else { 9999 }
      $out += @{
        pid = [int]$p.ProcessId
        exePath = [string]$p.ExecutablePath
        cmd = [string]$p.CommandLine
        elapsedSec = [double]$elapsedSec
        hasCdpFlag = ([string]$p.CommandLine -match '--remote-debugging-port(?:=|\\s|$)')
        hasUpdatedFlag = ([string]$p.CommandLine -match '(?:^|\\s)--updated(?:\\s|$)')
      }
    }
    $out | ConvertTo-Json -Compress
  `;
  const res = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps],
    { encoding: 'utf8', windowsHide: true, timeout: 4000 }
  );
  if (res.status !== 0 || !res.stdout?.trim()) return [];
  try {
    const parsed = JSON.parse(res.stdout.trim());
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [];
  }
}

function maybeAutoRelaunchColdStartWithoutCdp(cfg) {
  if (process.platform !== 'win32' || isAutoRelaunching) return;
  if (cfg?.enabled === false || cfg?.modules?.cdpAutoRelaunch === false) return;

  const procs = probeWindowsT3MainProcesses();
  if (procs.length === 0) return;

  const guardPath = path.join(getPluginHomeDir(), 'cdp-relaunch-guard.json');
  let guard = {};
  if (fs.existsSync(guardPath)) {
    try {
      guard = JSON.parse(fs.readFileSync(guardPath, 'utf8'));
    } catch {
      guard = {};
    }
  }
  const handledPids = Array.isArray(guard.handledPids) ? guard.handledPids.map(Number).filter(Boolean) : [];
  const lastRelaunchAtMs = Number(guard.lastRelaunchAtMs) || 0;

  let walMtimeMs = 0;
  try {
    const walPath = `${getT3StateDbPath()}-wal`;
    if (fs.existsSync(walPath)) walMtimeMs = fs.statSync(walPath).mtimeMs;
  } catch {
    walMtimeMs = 0;
  }

  for (const proc of procs) {
    const decision = evaluateColdStartRelaunchDecision(proc, {
      nowMs: Date.now(),
      ignoredPids: ignoredUnflaggedPids,
      handledPids,
      lastRelaunchAtMs,
      walMtimeMs
    });

    if (!decision.allow) {
      if (decision.rememberIgnore && !ignoredUnflaggedPids.has(proc.pid)) {
        ignoredUnflaggedPids.add(proc.pid);
        log(
          `Skipped cold-start CDP auto-relaunch for PID ${proc.pid} (${decision.reason}, uptime=${Math.round(proc.elapsedSec)}s).`
        );
      }
      continue;
    }

    isAutoRelaunching = true;
    ignoredUnflaggedPids.add(proc.pid);
    try {
      const nextGuard = {
        lastRelaunchAtMs: Date.now(),
        lastOldPid: proc.pid,
        reason: decision.reason,
        handledPids: Array.from(new Set([...handledPids.slice(-15), proc.pid]))
      };
      fs.writeFileSync(guardPath, JSON.stringify(nextGuard, null, 2) + '\n', 'utf8');

      const escPs = (s) => String(s || '').replace(/'/g, "''");
      const psRelaunch = [
        `$reg = Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings' -ErrorAction SilentlyContinue`,
        `if ($reg -and $reg.ProxyEnable -eq 1 -and $reg.ProxyServer) {`,
        `  $p = [string]$reg.ProxyServer`,
        `  if ($p -notmatch '://') { $p = "http://$p" }`,
        `  $env:HTTP_PROXY = $p; $env:HTTPS_PROXY = $p; $env:http_proxy = $p; $env:https_proxy = $p`,
        `  $env:NO_PROXY = 'localhost,127.0.0.1'; $env:no_proxy = 'localhost,127.0.0.1'`,
        `}`,
        `$gp = Get-Process -Id ${proc.pid} -ErrorAction SilentlyContinue`,
        `if ($gp) { [void]$gp.CloseMainWindow(); if (-not $gp.WaitForExit(1800)) { Stop-Process -Id ${proc.pid} -Force -ErrorAction SilentlyContinue } }`,
        `Start-Sleep -Milliseconds 1000`,
        `Start-Process -FilePath '${escPs(proc.exePath)}' -ArgumentList '--remote-debugging-port=0'`
      ].join('\n');

      spawnSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psRelaunch],
        { encoding: 'utf8', windowsHide: true, timeout: 10000 }
      );
      log(`Auto-relaunched T3 Code (${decision.reason}) with --remote-debugging-port=0 from ${proc.exePath}`);
    } catch (err) {
      log(`Auto-relaunch failed: ${String(err?.message || err)}`);
    } finally {
      isAutoRelaunching = false;
    }
    break;
  }
}

let syncInFlight = false;

async function syncTargets() {
  if (syncInFlight) return;
  syncInFlight = true;
  try {
    const apiBase = `http://127.0.0.1:${serverPort}`;
    currentBundle = buildInjectionBundle(apiBase, AUTH_TOKEN);
    maybeAutoHealWindowsShortcuts(currentBundle.config);

    const { ports, targets } = await discoverT3CodeTargets();
    if (targets.length === 0) {
      maybeAutoRelaunchColdStartWithoutCdp(currentBundle.config);
    }
    const liveIds = new Set(targets.map((t) => t.id));

    for (const [id, client] of activeClients.entries()) {
      if (!liveIds.has(id) || client.closed) {
        client.close();
        activeClients.delete(id);
      }
    }

    let injectedCount = 0;
    let lastError = null;
    for (const t of targets) {
      let client = activeClients.get(t.id);
      if (!client || client.closed) {
        client = new CdpPageClient(t);
        try {
          await client.connect();
          activeClients.set(t.id, client);
        } catch (err) {
          lastError = String(err?.message || err);
          continue;
        }
      }

      try {
        const res = await client.evaluate(currentBundle.script);
        if (res?.status === 'injected' || res?.status === 'up-to-date') {
          injectedCount += 1;
          if (res.status === 'injected') {
            log(`Injected ${currentBundle.version} into target ${t.id} (${t.title})`);
          }
        } else if (res?.status === 'error') {
          lastError = res.error;
          log(`Injection runtime error on ${t.id}: ${res.error}`);
        }
      } catch (err) {
        lastError = String(err?.message || err);
        client.close();
        activeClients.delete(t.id);
      }
    }

    lastCdpStatus = {
      connected: targets.length > 0,
      ports,
      injectedCount,
      targetIds: targets.map((t) => t.id),
      lastCheckAt: new Date().toISOString(),
      lastError
    };
    writeRuntimeState();
  } catch (err) {
    lastCdpStatus = {
      ...lastCdpStatus,
      lastCheckAt: new Date().toISOString(),
      lastError: String(err?.message || err)
    };
    writeRuntimeState();
  } finally {
    syncInFlight = false;
  }
}

function isPidAlive(pid) {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  fs.mkdirSync(getPluginHomeDir(), { recursive: true });
  const pidPath = getPluginPidPath();

  if (fs.existsSync(pidPath)) {
    const existingPid = Number(fs.readFileSync(pidPath, 'utf8').trim());
    if (existingPid && existingPid !== process.pid && isPidAlive(existingPid)) {
      log(`Daemon already running (pid=${existingPid}), exiting duplicate.`);
      process.exit(0);
    }
  }

  fs.writeFileSync(pidPath, String(process.pid), 'utf8');
  const server = await startHttpServer();
  log(`Daemon started pid=${process.pid} api=http://127.0.0.1:${serverPort}`);
  writeRuntimeState();

  await syncTargets();
  const timer = setInterval(() => {
    void syncTargets();
  }, POLL_INTERVAL_MS);

  const shutdown = () => {
    clearInterval(timer);
    for (const client of activeClients.values()) client.close();
    activeClients.clear();
    try {
      server.close();
    } catch {
      // ignore
    }
    try {
      if (fs.existsSync(pidPath) && Number(fs.readFileSync(pidPath, 'utf8').trim()) === process.pid) {
        fs.unlinkSync(pidPath);
      }
    } catch {
      // ignore
    }
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) {
  main().catch((err) => {
    log(`Fatal daemon error: ${err?.stack || err}`);
    process.exit(1);
  });
}
