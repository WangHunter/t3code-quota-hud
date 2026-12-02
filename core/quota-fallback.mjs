import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { CdpPageClient } from './cdp.mjs';
import { clampPct, classifyWindowSpan, extractAntigravityPoolKey, remainingPctFromWindow } from './quota-logic.mjs';

const levelDbCache = {
  sig: '',
  checkedAt: 0,
  account: null
};

export function getAntigravityLocalStorageDirs() {
  const home = os.homedir();
  const dirs = [];
  if (process.env.ANTIGRAVITY_LOCAL_STORAGE_DIR) {
    dirs.push(path.resolve(process.env.ANTIGRAVITY_LOCAL_STORAGE_DIR));
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    dirs.push(
      path.join(appData, 'Antigravity', 'Local Storage', 'leveldb'),
      path.join(appData, 'Antigravity - Insiders', 'Local Storage', 'leveldb')
    );
  } else if (process.platform === 'darwin') {
    const appSupport = path.join(home, 'Library', 'Application Support');
    dirs.push(
      path.join(appSupport, 'Antigravity', 'Local Storage', 'leveldb'),
      path.join(appSupport, 'Antigravity - Insiders', 'Local Storage', 'leveldb')
    );
  } else {
    const cfg = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
    dirs.push(
      path.join(cfg, 'Antigravity', 'Local Storage', 'leveldb'),
      path.join(cfg, 'Antigravity - Insiders', 'Local Storage', 'leveldb')
    );
  }
  return Array.from(new Set(dirs)).filter((d) => fs.existsSync(d));
}

function getAntigravityPortFiles() {
  const home = os.homedir();
  const candidates = [];
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    candidates.push(
      path.join(appData, 'Antigravity', 'DevToolsActivePort'),
      path.join(appData, 'Antigravity - Insiders', 'DevToolsActivePort')
    );
  } else if (process.platform === 'darwin') {
    const appSupport = path.join(home, 'Library', 'Application Support');
    candidates.push(
      path.join(appSupport, 'Antigravity', 'DevToolsActivePort'),
      path.join(appSupport, 'Antigravity - Insiders', 'DevToolsActivePort')
    );
  } else {
    const cfg = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
    candidates.push(
      path.join(cfg, 'Antigravity', 'DevToolsActivePort'),
      path.join(cfg, 'Antigravity - Insiders', 'DevToolsActivePort')
    );
  }
  return candidates.filter((p) => fs.existsSync(p));
}

/**
 * Extract the last balanced JSON object following a key name in a Chromium LevelDB
 * .log or .ldb buffer (strictly read-only, zero credentials).
 */
export function extractLastJsonAfterKey(buf, key = 'ag-quota-cache-v1') {
  if (!buf || buf.length === 0) return null;
  const latin = buf.toString('latin1');
  let searchPos = latin.length;

  while (searchPos > 0) {
    const idx = latin.lastIndexOf(key, searchPos - 1);
    if (idx === -1) return null;
    searchPos = idx;

    const tail = latin.slice(idx + key.length, idx + key.length + 12000);
    const jStart = tail.indexOf('{"');
    if (jStart === -1 || jStart > 32) continue;

    let depth = 0;
    let inStr = false;
    let escaped = false;
    let jEnd = -1;
    for (let i = jStart; i < tail.length; i++) {
      const ch = tail[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (ch === '"') {
        inStr = !inStr;
        continue;
      }
      if (!inStr) {
        if (ch === '{') depth++;
        else if (ch === '}') {
          depth--;
          if (depth === 0) {
            jEnd = i + 1;
            break;
          }
        }
      }
    }
    if (jEnd === -1) continue;
    try {
      const jsonStr = Buffer.from(tail.slice(jStart, jEnd), 'latin1').toString('utf8');
      const parsed = JSON.parse(jsonStr);
      if (parsed && typeof parsed === 'object' && Array.isArray(parsed.groups)) {
        return parsed;
      }
    } catch {
      // try earlier occurrence
    }
  }
  return null;
}

/**
 * Convert an `ag-quota-cache-v1` payload into a normalized t3code-quota-hud account object.
 */
export function normalizeAntigravityCachePayload(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.groups)) return null;

  const windows = [];
  for (const g of raw.groups) {
    if (!g || typeof g !== 'object' || !Array.isArray(g.buckets)) continue;
    for (const b of g.buckets) {
      if (!b || typeof b !== 'object') continue;
      const frac = typeof b.remainingFraction === 'number' && Number.isFinite(b.remainingFraction)
        ? Math.max(0, Math.min(1, b.remainingFraction))
        : null;
      if (frac === null) continue;
      const remainingPctExact = frac * 100;
      const remainingPct = remainingPctFromWindow({ remainingFraction: frac });
      const winObj = {
        id: String(b.bucketId || ''),
        label: String(b.displayName || g.displayName || b.bucketId || ''),
        windowDurationMins: b.window === 'weekly' ? 10080 : b.window === '5h' ? 300 : null
      };
      const resetSec = Number(b.resetSec);
      const resetMs = Number.isFinite(resetSec) && resetSec > 0 ? Math.floor(resetSec * 1000) : null;

      windows.push({
        id: winObj.id,
        label: winObj.label,
        span: classifyWindowSpan({ ...winObj, kind: b.window }),
        pool: extractAntigravityPoolKey({ id: winObj.id, label: `${g.displayName || ''} ${winObj.label}` }),
        remainingPct,
        remainingPctExact,
        usedPercent: Math.round(100 - remainingPct),
        resetMs,
        windowDurationMins: winObj.windowDurationMins,
        modelIds: null
      });
    }
  }

  if (windows.length === 0) return null;

  const updatedSec = Number(raw.updatedAtSec);
  const updatedAt = Number.isFinite(updatedSec) && updatedSec > 0 ? new Date(updatedSec * 1000).toISOString() : null;
  const plan = typeof raw.account?.tierLabel === 'string' ? raw.account.tierLabel.trim().slice(0, 18) : '';
  const rawMasked = typeof raw.account?.maskedEmail === 'string' ? raw.account.maskedEmail.trim() : '';
  const maskedEmail = /^[\w.+-]{1,2}\*{3}@[\w.-]+\.[a-z]{2,}$/i.test(rawMasked) ? rawMasked : '';

  return {
    id: 'antigravity',
    instanceId: 'antigravity',
    driver: 'antigravity',
    displayName: 'Antigravity',
    enabled: true,
    unavailableReason: null,
    unavailableMessage: null,
    windows,
    resetCredits: null,
    credentialFingerprint: null,
    updatedAt,
    localProfile: plan || maskedEmail ? { plan, maskedEmail } : null,
    sourceKind: 'antigravity-local-cache'
  };
}

function httpGetJson(url, timeoutMs = 1200) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (body += c));
      res.on('end', () => {
        if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
          try {
            resolve(JSON.parse(body));
          } catch (e) {
            reject(e);
          }
        } else {
          reject(new Error(`HTTP ${res.statusCode}`));
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

export function parseBeautifyResetText(text, nowMs = Date.now()) {
  const s = String(text || '').trim();
  if (!s || /^(?:满额|full|ready)$/i.test(s)) return null;
  if (/^(?:即将重置|<1\s*(?:m|min|分钟))/i.test(s)) return nowMs + 30_000;

  const daysM = s.match(/(\d+)\s*(?:天|d)/i);
  const hoursM = s.match(/(\d+)\s*(?:小时|h)/i);
  const minsM = s.match(/(\d+)\s*(?:分钟?|m(?!o))/i);
  const hasRel = Boolean(daysM || hoursM || minsM);
  const relMs =
    ((Number(daysM?.[1] || 0) * 24 + Number(hoursM?.[1] || 0)) * 60 + Number(minsM?.[1] || 0)) * 60_000;

  const clockM = s.match(/\(\s*(?:(\d{1,2})[-/](\d{1,2})\s+)?(\d{1,2}):(\d{2})\s*\)/);
  if (clockM) {
    const hh = Number(clockM[3]);
    const mm = Number(clockM[4]);
    if (Number.isInteger(hh) && hh >= 0 && hh <= 23 && Number.isInteger(mm) && mm >= 0 && mm <= 59) {
      const nowDate = new Date(nowMs);
      const targetApprox = hasRel ? nowMs + relMs : nowMs;
      const candidates = [];
      if (clockM[1] && clockM[2]) {
        const mon = Number(clockM[1]) - 1;
        const day = Number(clockM[2]);
        for (const yrOff of [-1, 0, 1]) {
          const ts = new Date(nowDate.getFullYear() + yrOff, mon, day, hh, mm, 0, 0).getTime();
          if (Number.isFinite(ts)) candidates.push(ts);
        }
      } else {
        for (const dayOff of [-1, 0, 1, 2]) {
          const ts = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate() + dayOff, hh, mm, 0, 0).getTime();
          if (Number.isFinite(ts)) candidates.push(ts);
        }
      }
      if (candidates.length > 0) {
        const eligible = hasRel ? candidates : candidates.filter((ts) => ts + 60_000 > nowMs);
        const pool = eligible.length > 0 ? eligible : candidates;
        pool.sort((a, b) => Math.abs(a - targetApprox) - Math.abs(b - targetApprox));
        const best = pool[0];
        if (best + 60_000 > nowMs) {
          return Math.max(nowMs + 15_000, best + 30_000);
        }
        return best + 30_000;
      }
    }
  }

  return hasRel ? nowMs + relMs : null;
}

export function normalizeAntigravityBeautifyQuota(groups, { nowMs = Date.now(), cacheAccount = null } = {}) {
  if (!Array.isArray(groups) || groups.length === 0) return null;

  const cacheWindows = Array.isArray(cacheAccount?.windows) ? cacheAccount.windows : [];
  const windows = [];

  for (const g of groups) {
    if (!g || typeof g !== 'object' || !Array.isArray(g.rows)) continue;
    const groupName = String(g.name || '').trim();
    for (const r of g.rows) {
      if (!r || typeof r !== 'object') continue;
      const pctExact = clampPct(Number(r.remainingPct));
      if (pctExact === null) continue;
      const remainingPct = Math.round(pctExact);
      const label = String(r.label || '').trim();
      const span = /周|weekly|7d/i.test(label)
        ? 'weekly'
        : /5\s*(?:小时|h|hour)/i.test(label)
          ? '5h'
          : classifyWindowSpan({ label });
      const pool = /claude\s*(?:&|and|\/)\s*gpt|\b3p\b|third.?party/i.test(groupName)
        ? '3p'
        : extractAntigravityPoolKey({ id: '', label: `${groupName} ${label}` });
      const windowDurationMins = span === 'weekly' ? 10080 : span === '5h' ? 300 : null;
      let resetMs = parseBeautifyResetText(r.resetText, nowMs);
      if (resetMs !== null) {
        const matched = cacheWindows.find(
          (cw) => cw.pool === pool && cw.span === span && cw.resetMs && Math.abs(cw.resetMs - resetMs) <= 120_000
        );
        if (matched) resetMs = matched.resetMs;
      }

      windows.push({
        id: `${pool}-${span}`,
        label: label || (span === 'weekly' ? 'Weekly Limit Remaining' : span === '5h' ? 'Five Hour Limit Remaining' : groupName),
        span,
        pool,
        remainingPct,
        remainingPctExact: pctExact,
        usedPercent: Math.round(100 - remainingPct),
        resetMs,
        windowDurationMins,
        modelIds: null
      });
    }
  }

  if (windows.length === 0) return null;

  return {
    id: 'antigravity',
    instanceId: 'antigravity',
    driver: 'antigravity',
    displayName: 'Antigravity',
    enabled: true,
    unavailableReason: null,
    unavailableMessage: null,
    windows,
    resetCredits: null,
    credentialFingerprint: null,
    updatedAt: new Date(nowMs).toISOString(),
    localProfile: cacheAccount?.localProfile || null,
    sourceKind: 'antigravity-beautify-dom'
  };
}

export function pickPreferredAntigravityAccount(beautifyAccount, cacheAccount, nowMs = Date.now()) {
  if (!beautifyAccount) return cacheAccount || null;
  if (!cacheAccount) return beautifyAccount;

  const cacheUpdatedMs = cacheAccount.updatedAt ? Date.parse(cacheAccount.updatedAt) : NaN;
  const cacheIsFresh = Number.isFinite(cacheUpdatedMs) && nowMs - cacheUpdatedMs <= 90_000;
  const cacheWindows = Array.isArray(cacheAccount.windows) ? cacheAccount.windows : [];
  const allMatch =
    cacheWindows.length >= beautifyAccount.windows.length &&
    beautifyAccount.windows.every((bw) =>
      cacheWindows.some((cw) => cw.pool === bw.pool && cw.span === bw.span && cw.remainingPct === bw.remainingPct)
    );

  if (cacheIsFresh && allMatch) {
    return cacheAccount;
  }

  if (!beautifyAccount.localProfile && cacheAccount.localProfile) {
    return { ...beautifyAccount, localProfile: cacheAccount.localProfile };
  }
  return beautifyAccount;
}

const READ_BEAUTIFY_QUOTA_EXPR = `(() => {
  const box = document.getElementById('quotaList');
  if (!box) return null;
  const groups = [];
  for (const card of box.children) {
    const titleEl = card.firstElementChild;
    const name = titleEl ? titleEl.textContent.trim() : '';
    const rows = [];
    for (const row of card.querySelectorAll('.bar-row')) {
      const spans = row.querySelectorAll('.bar-head span');
      const left = spans[0] ? spans[0].textContent.trim() : '';
      const right = spans[1] ? spans[1].textContent.trim() : '';
      const pctMatch = left.match(/(\\d+(?:\\.\\d+)?)\\s*%/);
      let pct = pctMatch ? Number(pctMatch[1]) : NaN;
      if (!Number.isFinite(pct)) {
        const fill = row.querySelector('.bar-fill');
        const wMatch = fill && fill.style && fill.style.width ? fill.style.width.match(/(\\d+(?:\\.\\d+)?)\\s*%/) : null;
        if (wMatch) pct = Number(wMatch[1]);
      }
      if (!Number.isFinite(pct)) continue;
      const label = left.replace(/\\s*[·•]?\\s*\\d+(?:\\.\\d+)?\\s*%.*$/, '').trim();
      rows.push({ label, remainingPct: pct, resetText: right });
    }
    if (rows.length > 0) groups.push({ name, rows });
  }
  return groups.length > 0 ? groups : null;
})()`;

async function readAntigravityQuotaFromLiveCdp() {
  for (const portFile of getAntigravityPortFiles()) {
    try {
      const port = Number(fs.readFileSync(portFile, 'utf8').split(/\r?\n/)[0]?.trim());
      if (!Number.isInteger(port) || port <= 0) continue;
      const list = await httpGetJson(`http://127.0.0.1:${port}/json/list`, 1000);
      if (!Array.isArray(list)) continue;

      const pageTargets = list.filter(
        (t) =>
          t &&
          t.type === 'page' &&
          t.webSocketDebuggerUrl &&
          !/^(?:devtools|data|about):/i.test(String(t.url || ''))
      );
      const beautifyTargets = list.filter(
        (t) => t && t.webSocketDebuggerUrl && String(t.url || '').includes('agy-beautify')
      );

      let cacheAccount = null;
      for (const page of pageTargets) {
        const client = new CdpPageClient({ id: page.id, wsUrl: page.webSocketDebuggerUrl });
        try {
          await client.connect(1200);
          const raw = await client.evaluate(`localStorage.getItem('ag-quota-cache-v1')`);
          if (raw && typeof raw === 'string') {
            const acc = normalizeAntigravityCachePayload(JSON.parse(raw));
            if (acc) {
              cacheAccount = acc;
              break;
            }
          }
        } catch {
          // try next page target
        } finally {
          client.close();
        }
      }

      let beautifyGroups = null;
      for (const target of beautifyTargets) {
        const client = new CdpPageClient({ id: target.id, wsUrl: target.webSocketDebuggerUrl });
        try {
          await client.connect(1200);
          const groups = await client.evaluate(READ_BEAUTIFY_QUOTA_EXPR);
          if (Array.isArray(groups) && groups.length > 0) {
            beautifyGroups = groups;
            break;
          }
        } catch {
          // try next beautify target
        } finally {
          client.close();
        }
      }

      if (beautifyGroups) {
        const fallbackCache = cacheAccount || readAntigravityQuotaFromLevelDb();
        const beautifyAccount = normalizeAntigravityBeautifyQuota(beautifyGroups, {
          nowMs: Date.now(),
          cacheAccount: fallbackCache
        });
        const picked = pickPreferredAntigravityAccount(beautifyAccount, fallbackCache);
        if (picked) return picked;
      }

      if (cacheAccount) return cacheAccount;
    } catch {
      // Antigravity not open or CDP unavailable
    }
  }
  return null;
}

export function readAntigravityQuotaFromLevelDb(customDirs = null) {
  const dirs = customDirs || getAntigravityLocalStorageDirs();
  if (dirs.length === 0) return null;

  const candidates = [];
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    let entries;
    try {
      entries = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of entries) {
      if (!name.endsWith('.log') && !name.endsWith('.ldb')) continue;
      const full = path.join(dir, name);
      try {
        const st = fs.statSync(full);
        if (st.isFile() && st.size > 0 && st.size <= 32 * 1024 * 1024) {
          candidates.push({ full, size: st.size, mtimeMs: st.mtimeMs });
        }
      } catch {
        // ignore
      }
    }
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const topFiles = candidates.slice(0, 8);
  const sig = topFiles.map((f) => `${f.full}:${f.size}:${Math.floor(f.mtimeMs)}`).join('|');
  if (!customDirs && sig && sig === levelDbCache.sig) {
    return levelDbCache.account;
  }

  let best = null;
  let bestUpdatedMs = -1;
  for (const item of topFiles) {
    try {
      const buf = fs.readFileSync(item.full);
      const parsed = extractLastJsonAfterKey(buf, 'ag-quota-cache-v1');
      if (!parsed) continue;
      const acc = normalizeAntigravityCachePayload(parsed);
      if (!acc) continue;
      const ts = acc.updatedAt ? Date.parse(acc.updatedAt) : item.mtimeMs;
      if (ts > bestUpdatedMs) {
        bestUpdatedMs = ts;
        best = acc;
      }
    } catch {
      // ignore locked or unreadable file
    }
  }

  if (!customDirs) {
    levelDbCache.sig = sig;
    levelDbCache.checkedAt = Date.now();
    levelDbCache.account = best;
  }
  return best;
}

/**
 * Return read-only fallback quota accounts (currently Antigravity local cache)
 * for T3 Code builds that do not probe Antigravity usageLimits directly.
 */
export async function getFallbackQuotaAccounts() {
  const accounts = [];
  const liveAg = await readAntigravityQuotaFromLiveCdp();
  const ag = liveAg || readAntigravityQuotaFromLevelDb();
  if (ag) accounts.push(ag);
  return accounts;
}
