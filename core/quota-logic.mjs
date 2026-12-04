/**
 * Pure isomorphic quota normalization, window classification, provider selection,
 * and formatting logic shared between the injected UI runtime and unit tests.
 */

export function clampPct(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  return Math.max(0, Math.min(100, v));
}

function readRemainingPct(win) {
  if (!win || typeof win !== 'object') return null;
  if (typeof win.remainingPercent === 'number' && Number.isFinite(win.remainingPercent)) {
    return clampPct(win.remainingPercent);
  }
  if (typeof win.remainingFraction === 'number' && Number.isFinite(win.remainingFraction)) {
    return clampPct(win.remainingFraction * 100);
  }
  if (typeof win.usedPercent === 'number' && Number.isFinite(win.usedPercent)) {
    return clampPct(100 - win.usedPercent);
  }
  return null;
}

export function remainingPctFromWindow(win) {
  const remaining = readRemainingPct(win);
  return remaining === null ? null : Math.round(remaining);
}

export function parseResetMs(resetsAt) {
  if (!resetsAt) return null;
  if (typeof resetsAt === 'number' && Number.isFinite(resetsAt)) {
    return resetsAt > 1e12 ? resetsAt : resetsAt * 1000;
  }
  if (typeof resetsAt === 'string') {
    const trimmed = resetsAt.trim();
    if (!trimmed) return null;
    if (/^\d+$/.test(trimmed)) {
      const n = Number(trimmed);
      return Number.isFinite(n) ? (n > 1e12 ? n : n * 1000) : null;
    }
    const ms = Date.parse(trimmed);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

export function classifyWindowSpan(win) {
  const id = String(win?.id || '').toLowerCase();
  const label = String(win?.label || '').toLowerCase();
  const kind = String(win?.kind || '').toLowerCase();
  const mins = Number(win?.windowDurationMins);

  if (Number.isFinite(mins) && mins > 0) {
    if (mins >= 6 * 24 * 60) return 'weekly';
    if (mins >= 240 && mins <= 420) return '5h';
    if (mins >= 12 * 60 && mins < 6 * 24 * 60) return 'daily';
  }
  if (/weekly|7d|7\s*day|secondary|week/.test(id) || /weekly|7d|周/.test(label) || kind === 'weekly') {
    return 'weekly';
  }
  if (/5h|5\s*hour|primary|session|short/.test(id) || /5h|5\s*hour|5小时/.test(label) || kind === 'session') {
    return '5h';
  }
  return 'other';
}

export function extractAntigravityPoolKey(win) {
  const id = String(win?.id || '').toLowerCase();
  const label = String(win?.label || '').toLowerCase();
  if (/^3p(?:[-_:]|$)|third.?party/.test(id)) return '3p';
  if (/^gemini[-_:]|\bgemini\b|global/.test(id) || /gemini|global/.test(label)) return 'gemini';
  if (/^claude[-_:]|\bclaude\b/.test(id) || /\bclaude\b/.test(label)) return 'claude';
  if (/^gpt[-_:]|\bgpt\b|\bopenai\b/.test(id) || /\bgpt\b/.test(label)) return 'gpt';
  if (/3p|third.?party/.test(label)) return '3p';
  if (/argon/.test(id) || /argon/.test(label)) return 'argon';
  return 'default';
}

const QUOTA_WINDOW_ORDER = { weekly: 0, '5h': 1 };

export function orderQuotaWindows(windows) {
  return windows.toSorted((a, b) => (QUOTA_WINDOW_ORDER[a.span] ?? 2) - (QUOTA_WINDOW_ORDER[b.span] ?? 2));
}

export function groupAntigravityQuotaWindows(windows) {
  const groups = new Map();
  for (const window of orderQuotaWindows(windows)) {
    if (!groups.has(window.pool)) groups.set(window.pool, []);
    groups.get(window.pool).push(window);
  }
  const order = ['gemini', '3p', 'claude', 'gpt', 'argon', 'default'];
  return order.filter((pool) => groups.has(pool)).map((pool) => ({ pool, windows: groups.get(pool) }));
}

export function modelToAntigravityPool(modelId) {
  const m = String(modelId || '').toLowerCase();
  if (!m) return 'gemini';
  if (m.includes('argon')) return 'argon';
  if (m.includes('claude')) return 'claude';
  if (m.includes('gpt') || m.includes('o1') || m.includes('o3')) return 'gpt';
  return 'gemini';
}

export function levelOfRemaining(pct, warnThreshold = 25, critThreshold = 10) {
  if (typeof pct !== 'number' || !Number.isFinite(pct)) return 'muted';
  if (pct <= critThreshold) return 'crit';
  if (pct <= warnThreshold) return 'warn';
  return 'ok';
}

export function getWindowDurationMs(win) {
  const mins = Number(win?.windowDurationMins);
  if (Number.isFinite(mins) && mins > 0) return mins * 60_000;
  if (win?.span === '5h') return 5 * 3_600_000;
  if (win?.span === 'weekly') return 7 * 24 * 3_600_000;
  if (win?.span === 'daily') return 24 * 3_600_000;
  return null;
}

/**
 * Compare remaining quota percentage against remaining time percentage in the window.
 * Positive delta means remaining quota exceeds linear time pace (under pace / headroom left).
 * Negative delta means quota is being burned faster than uniform time progress (over pace).
 */
export function computeWindowPace(win, nowMs = Date.now()) {
  if (!win || typeof win !== 'object') return null;
  const remExact = Number.isFinite(win.remainingPctExact)
    ? clampPct(win.remainingPctExact)
    : Number.isFinite(win.remainingPct)
      ? clampPct(win.remainingPct)
      : null;
  if (remExact === null) return null;

  const resetMs = Number.isFinite(win.resetMs) ? win.resetMs : parseResetMs(win.resetsAt);
  if (!Number.isFinite(resetMs)) {
    if (remExact >= 99.5) {
      return {
        status: 'even',
        severity: 'normal',
        delta: 0,
        timeRemainingPct: 100,
        timeRemainingPctRound: 100,
        showMarker: true,
        idleFull: true
      };
    }
    return null;
  }

  const durationMs = getWindowDurationMs(win);
  if (!Number.isFinite(durationMs) || durationMs <= 0 || resetMs <= nowMs) {
    return null;
  }

  const timeRemainingPct = clampPct(((resetMs - nowMs) / durationMs) * 100);
  if (timeRemainingPct === null) return null;

  const delta = Math.round((remExact - timeRemainingPct) * 10) / 10;
  let status = 'even';
  let severity = 'normal';
  if (!(remExact >= 99.5 && timeRemainingPct >= 95)) {
    if (delta > 5) {
      status = 'under';
    } else if (delta < -5) {
      status = 'over';
      severity = delta < -15 ? 'high' : 'warn';
    }
  }

  return {
    status,
    severity,
    delta,
    timeRemainingPct,
    timeRemainingPctRound: Math.round(timeRemainingPct),
    showMarker: true
  };
}

export function formatResetCountdown(resetMs, nowMs = Date.now(), isZh = true) {
  if (typeof resetMs !== 'number' || !Number.isFinite(resetMs) || resetMs <= 0) return '';
  const diffSec = Math.max(0, Math.floor((resetMs - nowMs) / 1000));
  if (diffSec < 60) return isZh ? '<1分钟' : '<1m';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return isZh ? `${mins}分钟` : `${mins}m`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) {
    if (isZh) return remMins > 0 ? `${hours}小时${remMins}分` : `${hours}小时`;
    return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`;
  }
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  if (isZh) return remHours > 0 ? `${days}天${remHours}小时` : `${days}天`;
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
}

export function formatCompactCountdown(resetMs, nowMs = Date.now()) {
  if (typeof resetMs !== 'number' || !Number.isFinite(resetMs) || resetMs <= 0) return '';
  const diffSec = Math.max(0, Math.floor((resetMs - nowMs) / 1000));
  if (diffSec < 60) return '<1m';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) return remMins > 0 ? `${hours}h${remMins}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}d${remHours}h` : `${days}d`;
}

export function formatQuotaUpdateAge(updatedMs, nowMs = Date.now(), locale = 'zh-CN') {
  const age = Math.max(0, Math.floor((nowMs - updatedMs) / 1000));
  const [seconds, unit] = age >= 86400 ? [86400, 'day']
    : age >= 3600 ? [3600, 'hour']
    : age >= 60 ? [60, 'minute'] : [1, 'second'];
  return new Intl.RelativeTimeFormat(locale, { style: 'short' }).format(-Math.floor(age / seconds), unit);
}

function normalizeQuotaWindows(rawWindows, driver) {
  return (Array.isArray(rawWindows) ? rawWindows : []).flatMap((window) => {
    const remainingPctExact = readRemainingPct(window);
    if (remainingPctExact === null) return [];
    const remainingPct = Math.round(remainingPctExact);
    return [{
      id: String(window.id || ''),
      label: String(window.label || window.id || ''),
      span: classifyWindowSpan(window),
      pool: driver === 'antigravity' ? extractAntigravityPoolKey(window) : 'default',
      remainingPct,
      remainingPctExact,
      usedPercent: Math.round(100 - remainingPct),
      resetMs: parseResetMs(window.resetsAt),
      windowDurationMins: Number.isFinite(Number(window.windowDurationMins)) ? Number(window.windowDurationMins) : null,
      modelIds: Array.isArray(window.modelIds) ? window.modelIds : null
    }];
  });
}

/**
 * Normalize T3 Code's serverConfig providers + usageLimitSources into a clean
 * unified array of provider quota cards.
 */
export function normalizeProvidersQuota(rawProviders = [], rawSources = []) {
  const accounts = [];

  for (const p of Array.isArray(rawProviders) ? rawProviders : []) {
    if (!p || typeof p !== 'object') continue;
    const ul = p.usageLimits;
    const normalizedWindows = normalizeQuotaWindows(ul?.windows, p.driver);

    if (normalizedWindows.length === 0) continue;

    accounts.push({
      id: String(p.instanceId || p.id || p.driver || ''),
      instanceId: String(p.instanceId || p.id || ''),
      driver: String(p.driver || ''),
      displayName: String(p.displayName || p.label || p.driver || 'Provider').trim(),
      enabled: p.enabled !== false,
      unavailableReason: ul?.unavailable?.reason || null,
      unavailableMessage: ul?.unavailable?.message || null,
      windows: normalizedWindows,
      resetCredits: ul?.resetCredits || null,
      credentialFingerprint: ul?.credentialFingerprint || null,
      updatedAt: ul?.checkedAt || ul?.updatedAt || ul?.fetchedAt || null,
      sourceKind: 'provider'
    });
  }

  for (const src of Array.isArray(rawSources) ? rawSources : []) {
    if (!src || typeof src !== 'object') continue;
    const list = Array.isArray(src.accounts) ? src.accounts : [];
    for (const acc of list) {
      const windows = normalizeQuotaWindows(acc?.usageLimits?.windows, acc?.driver);
      if (windows.length === 0) continue;
      accounts.push({
        id: `source:${src.id || src.label}:${acc.accountId || acc.email || acc.displayName || accounts.length}`,
        instanceId: String(acc.instanceId || ''),
        driver: String(acc.driver || ''),
        displayName: String(acc.displayName || acc.email || src.label || 'Hub Account').trim(),
        enabled: true,
        unavailableReason: null,
        unavailableMessage: null,
        windows,
        resetCredits: acc.usageLimits?.resetCredits || null,
        updatedAt: acc.usageLimits?.checkedAt || acc.usageLimits?.updatedAt || null,
        sourceKind: 'hub'
      });
    }
  }

  return accounts;
}

/**
 * Pick which provider account should be displayed in the bottom-left persistent card.
 * Priority:
 *  1) If pinnedProviderId is set and exists with windows -> pinned
 *  2) If autoFollowProvider is true -> match activeProviderInstanceId -> else match activeDriver
 *  3) First account with quota windows (preferring antigravity -> codex -> claudeAgent -> others)
 */
export function selectPrimaryAccount(accounts, opts = {}) {
  const list = Array.isArray(accounts) ? accounts : [];
  const withQuota = list.filter((a) => Array.isArray(a.windows) && a.windows.length > 0);
  if (withQuota.length === 0) return list[0] || null;

  const { autoFollowProvider = true, pinnedProviderId = null, activeProviderInstanceId = null, activeDriver = null } = opts;

  if (!autoFollowProvider && pinnedProviderId) {
    const pinned = withQuota.find((a) => a.id === pinnedProviderId || a.instanceId === pinnedProviderId);
    if (pinned) return pinned;
  }

  if (autoFollowProvider) {
    if (activeProviderInstanceId) {
      const exact = withQuota.find(
        (a) => a.instanceId === activeProviderInstanceId || a.id === activeProviderInstanceId
      );
      if (exact) return exact;
    }
    if (activeDriver) {
      const byDriver = withQuota.find((a) => a.driver === activeDriver);
      if (byDriver) return byDriver;
    }
  }

  if (pinnedProviderId) {
    const pinned = withQuota.find((a) => a.id === pinnedProviderId || a.instanceId === pinnedProviderId);
    if (pinned) return pinned;
  }

  const order = ['antigravity', 'codex', 'claudeAgent', 'cursor', 'opencode'];
  for (const drv of order) {
    const hit = withQuota.find((a) => a.driver === drv);
    if (hit) return hit;
  }
  return withQuota[0];
}

/**
 * Extract the 2 main display bars (weekly & 5h) for a given account, plus any independent
 * pool pill when an Antigravity thread is using a non-Gemini model pool (Claude/GPT/Argon/3P).
 */
export function extractAccountDisplayBuckets(account, activeModel = '') {
  if (!account || !Array.isArray(account.windows) || account.windows.length === 0) {
    return { weekly: null, fiveHour: null, fallback: [], independentPool: null };
  }

  const isAg = account.driver === 'antigravity';
  const primaryPool = isAg ? 'gemini' : 'default';
  const primaryWindows = isAg
    ? account.windows.filter((w) => w.pool === primaryPool || w.pool === 'default')
    : account.windows;
  const searchList = primaryWindows.length > 0 ? primaryWindows : account.windows;

  const weekly = searchList.find((w) => w.span === 'weekly') || null;
  const fiveHour = searchList.find((w) => w.span === '5h') || null;
  const fallback = !weekly && !fiveHour ? searchList.slice(0, 2) : [];

  let independentPool = null;
  if (isAg && activeModel) {
    const targetPool = modelToAntigravityPool(activeModel);
    if (targetPool !== 'gemini') {
      const poolWindows = account.windows.filter(
        (w) =>
          w.pool === targetPool ||
          (w.pool === '3p' && (targetPool === 'claude' || targetPool === 'gpt'))
      );
      if (poolWindows.length > 0) {
        // Show the most constrained window of that pool
        const lowest = [...poolWindows].sort((a, b) => a.remainingPct - b.remainingPct)[0];
        const poolNameMap = {
          claude: 'Claude',
          gpt: 'GPT',
          argon: 'Argon',
          '3p': '3P'
        };
        independentPool = {
          poolKey: targetPool,
          poolLabel: poolNameMap[targetPool] || targetPool.toUpperCase(),
          remainingPct: lowest.remainingPct,
          remainingPctExact: lowest.remainingPctExact,
          resetMs: lowest.resetMs,
          span: lowest.span,
          windowDurationMins: lowest.windowDurationMins,
          windows: poolWindows
        };
      }
    }
  }

  return { weekly, fiveHour, fallback, independentPool };
}
