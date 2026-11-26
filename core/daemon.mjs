import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { CdpPageClient, discoverT3CodeTargets } from './cdp.mjs';
import { loadConfig, saveConfig } from './config.mjs';
import {
  CORE_DIR,
  getPluginHomeDir,
  getPluginLogPath,
  getPluginPidPath,
  getPluginRuntimeStatePath
} from './paths.mjs';
import { getThreadTelemetry, hasSqliteSupport } from './telemetry.mjs';

const DAEMON_VERSION = '0.1.0';
const POLL_INTERVAL_MS = 2500;
const AUTH_TOKEN = crypto.randomBytes(24).toString('hex');

const activeClients = new Map(); // targetId -> CdpPageClient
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
  const runtimeRaw = fs.readFileSync(path.join(CORE_DIR, 'runtime.js'), 'utf8');

  const quotaLogicBrowser = stripExportsForBrowser(quotaLogicRaw);
  const hash = crypto
    .createHash('sha256')
    .update(DAEMON_VERSION)
    .update(css)
    .update(quotaLogicBrowser)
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
        formatResetCountdown,
        formatCompactCountdown,
        formatQuotaUpdateAge,
        normalizeProvidersQuota,
        selectPrimaryAccount,
        extractAccountDisplayBuckets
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

let syncInFlight = false;

async function syncTargets() {
  if (syncInFlight) return;
  syncInFlight = true;
  try {
    const apiBase = `http://127.0.0.1:${serverPort}`;
    currentBundle = buildInjectionBundle(apiBase, AUTH_TOKEN);

    const { ports, targets } = await discoverT3CodeTargets();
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
