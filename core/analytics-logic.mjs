/**
 * Shared pure-JS analytics & formatting logic for Token Analytics.
 * Injected into browser as __T3LUI_ANALYTICS_LOGIC__ and imported directly by unit tests.
 */

export const SCENARIO_ORDER = ['tools', 'subagent', 'chat', 'planning', 'memory', 'internal'];

export const PROVIDER_ORDER = ['antigravity', 'codex', 'claude', 'grok', 'pi'];

export function createEmptyTotals() {
  return {
    calls: 0,
    inTok: 0,
    crTok: 0,
    cwTok: 0,
    outTok: 0,
    thTok: 0,
    rsTok: 0,
    w: 0,
    cost: 0,
    save: 0,
    unpriced: 0,
    ttftSum: 0,
    ttftN: 0,
    streamSecSum: 0,
    streamOutSum: 0
  };
}

export function addTotals(dst, src) {
  if (!src) return dst;
  dst.calls += Number(src.calls || 0);
  dst.inTok += Number(src.inTok || 0);
  dst.crTok += Number(src.crTok || 0);
  dst.cwTok += Number(src.cwTok || 0);
  dst.outTok += Number(src.outTok || 0);
  dst.thTok += Number(src.thTok || 0);
  dst.rsTok += Number(src.rsTok || 0);
  dst.w += Number(src.w || 0);
  dst.cost += Number(src.cost || 0);
  dst.save += Number(src.save || 0);
  dst.unpriced += Number(src.unpriced || 0);
  dst.ttftSum += Number(src.ttftSum || 0);
  dst.ttftN += Number(src.ttftN || 0);
  dst.streamSecSum += Number(src.streamSecSum || 0);
  dst.streamOutSum += Number(src.streamOutSum || 0);
  return dst;
}

export function createDefaultAnalyticsState(cfg = {}) {
  const analyticsCfg = cfg?.analytics || {};
  const metric = ['cost', 'total', 'weighted', 'billable', 'calls'].includes(analyticsCfg.defaultMetric)
    ? analyticsCfg.defaultMetric
    : 'cost';
  const rangeDays = [1, 7, 30, 90, 365].includes(Number(analyticsCfg.defaultRangeDays))
    ? Number(analyticsCfg.defaultRangeDays)
    : 30;
  const currency = analyticsCfg.currency === 'CNY' ? 'CNY' : 'USD';
  return {
    metric,
    rangeDays,
    currency,
    usdToCnyRate: Number(analyticsCfg.usdToCnyRate || 7.25) || 7.25,
    provider: 'all',
    dailyMode: 'heatmap', // 'heatmap' | 'bars' | 'hourly'
    modelGroup: 'model', // 'model' | 'pool'
    explorerMode: 'sessions', // 'sessions' | 'projects'
    search: '',
    sort: 'metric', // 'metric' | 'cost' | 'total' | 'weighted' | 'inTok' | 'outTok' | 'calls' | 'lowCache' | 'recent'
    lowCacheOnly: false,
    sessionsLimit: 150,
    expandedParents: {},
    filters: {
      date: null,
      model: null,
      pool: null,
      scenario: null,
      projectKey: null
    }
  };
}

export function formatCompactToken(n) {
  const val = Number(n || 0);
  if (!Number.isFinite(val) || val <= 0) return '0';
  if (val >= 1_000_000_000) return `${(val / 1_000_000_000).toFixed(2)}B`;
  if (val >= 100_000_000) return `${(val / 1_000_000).toFixed(1)}M`;
  if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(2)}M`;
  if (val >= 100_000) return `${Math.round(val / 1000)}k`;
  if (val >= 1_000) return `${(val / 1_000).toFixed(1)}k`;
  return String(Math.round(val));
}

export function formatCurrency(usdAmount, currency = 'USD', usdToCnyRate = 7.25) {
  const rawUsd = Number(usdAmount || 0);
  const safeUsd = Number.isFinite(rawUsd) && rawUsd >= 0 ? rawUsd : 0;
  const isCny = currency === 'CNY';
  const rate = Number.isFinite(Number(usdToCnyRate)) && Number(usdToCnyRate) > 0 ? Number(usdToCnyRate) : 7.25;
  const val = isCny ? safeUsd * rate : safeUsd;
  const sym = isCny ? '¥' : '$';
  if (val === 0) return `${sym}0.00`;
  if (val < 0.01) return `${sym}${val.toFixed(4)}`;
  if (val < 1) return `${sym}${val.toFixed(3)}`;
  if (val >= 1000) {
    return `${sym}${val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  return `${sym}${val.toFixed(2)}`;
}

export function getTotalTokens(totals) {
  if (!totals) return 0;
  return Number(totals.inTok || 0) + Number(totals.crTok || 0) + Number(totals.cwTok || 0) + Number(totals.outTok || 0);
}

export function getBillableTokens(totals) {
  if (!totals) return 0;
  return Number(totals.inTok || 0) + Number(totals.cwTok || 0) + Number(totals.outTok || 0);
}

export function getMetricValue(totals, metric = 'cost') {
  if (!totals) return 0;
  if (metric === 'cost') return Number(totals.cost || 0);
  if (metric === 'total') return getTotalTokens(totals);
  if (metric === 'billable') return getBillableTokens(totals);
  if (metric === 'calls') return Number(totals.calls || 0);
  return Number(totals.w || 0);
}

export function formatMetricValue(totalsOrNum, metric = 'cost', currency = 'USD', usdToCnyRate = 7.25) {
  const val = typeof totalsOrNum === 'object' && totalsOrNum !== null ? getMetricValue(totalsOrNum, metric) : Number(totalsOrNum || 0);
  if (metric === 'cost') return formatCurrency(val, currency, usdToCnyRate);
  if (metric === 'calls') return String(Math.round(val));
  return formatCompactToken(val);
}

export function calcCacheRate(totals) {
  if (!totals) return null;
  const cr = Number(totals.crTok || 0);
  const denom = Number(totals.inTok || 0) + cr + Number(totals.cwTok || 0);
  if (denom <= 0) return null;
  return (cr / denom) * 100;
}

export function toLocalDateStr(msOrSec) {
  const num = Number(msOrSec || 0);
  if (!Number.isFinite(num) || num <= 0) return '';
  const ms = num < 1e11 ? num * 1000 : num;
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function parseLocalDateMs(dateStr) {
  const m = String(dateStr || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return NaN;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
}

export function calcDateRangeBounds(rangeDays, nowMs = Date.now(), minFactDate = null) {
  const endDate = toLocalDateStr(nowMs);
  const endObj = new Date(nowMs);
  const startOfEnd = new Date(endObj.getFullYear(), endObj.getMonth(), endObj.getDate());
  if (Number(rangeDays) >= 365 && minFactDate && parseLocalDateMs(minFactDate) < startOfEnd.getTime()) {
    const minMs = parseLocalDateMs(minFactDate);
    const earliestYearBack = new Date(startOfEnd);
    earliestYearBack.setDate(earliestYearBack.getDate() - 364);
    const startDate = toLocalDateStr(Math.max(minMs, earliestYearBack.getTime() - 30 * 86400_000));
    return { startDate: minFactDate < startDate ? minFactDate : startDate, endDate };
  }
  const days = Math.max(1, Number(rangeDays || 30));
  const startObj = new Date(startOfEnd);
  startObj.setDate(startObj.getDate() - (days - 1));
  return {
    startDate: toLocalDateStr(startObj.getTime()),
    endDate
  };
}

export function isDateInRange(dateStr, bounds) {
  if (!dateStr) return false;
  if (bounds?.startDate && dateStr < bounds.startDate) return false;
  if (bounds?.endDate && dateStr > bounds.endDate) return false;
  return true;
}

export function matchesFact(fact, uiState, bounds, { skipDateFilter = false } = {}) {
  if (!fact) return false;
  if (!isDateInRange(fact.d, bounds)) return false;
  if (uiState.provider && uiState.provider !== 'all' && fact.p !== uiState.provider) return false;
  const f = uiState.filters || {};
  if (!skipDateFilter && f.date && fact.d !== f.date) return false;
  if (f.model && fact.m !== f.model) return false;
  if (f.pool && fact.pl !== f.pool) return false;
  if (f.scenario && fact.sc !== f.scenario) return false;
  if (f.projectKey && fact.pk !== f.projectKey) return false;
  return true;
}

function buildMonthLabel(monthIndex, zh = true) {
  if (zh) return `${monthIndex + 1}月`;
  const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return names[monthIndex] || '';
}

/**
 * Build Monday..Sunday aligned contribution heatmap grid for [startDate, endDate].
 */
export function buildHeatmapGrid(dailyMap, startDateStr, endDateStr, metric = 'cost', zh = true) {
  const startMs = parseLocalDateMs(startDateStr);
  const endMs = parseLocalDateMs(endDateStr);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) {
    return { weeks: [], cells: [], monthLabels: [], maxValue: 0 };
  }

  const startD = new Date(startMs);
  const endD = new Date(endMs);
  // Align first column to Monday
  const startDow = (startD.getDay() + 6) % 7;
  const gridStart = new Date(startD);
  gridStart.setDate(gridStart.getDate() - startDow);

  const endDow = (endD.getDay() + 6) % 7;
  const gridEnd = new Date(endD);
  gridEnd.setDate(gridEnd.getDate() + (6 - endDow));

  const nonZeroVals = [];
  for (const [dStr, totals] of dailyMap.entries()) {
    if (dStr >= startDateStr && dStr <= endDateStr) {
      const v = getMetricValue(totals, metric);
      if (v > 0) nonZeroVals.push(v);
    }
  }
  nonZeroVals.sort((a, b) => a - b);
  const q25 = nonZeroVals.length ? nonZeroVals[Math.floor((nonZeroVals.length - 1) * 0.25)] : 0;
  const q50 = nonZeroVals.length ? nonZeroVals[Math.floor((nonZeroVals.length - 1) * 0.5)] : 0;
  const q75 = nonZeroVals.length ? nonZeroVals[Math.floor((nonZeroVals.length - 1) * 0.75)] : 0;
  const maxValue = nonZeroVals.length ? nonZeroVals[nonZeroVals.length - 1] : 0;

  const levelOf = (val) => {
    if (val <= 0) return 0;
    if (val <= q25 && q25 < maxValue) return 1;
    if (val <= q50 && q50 < maxValue) return 2;
    if (val <= q75 && q75 < maxValue) return 3;
    return 4;
  };

  const weeks = [];
  const cells = [];
  const monthLabels = [];
  let prevLabeledMonth = -1;
  let lastLabelCol = -3;

  const cursor = new Date(gridStart);
  let colIdx = 0;
  while (cursor.getTime() <= gridEnd.getTime()) {
    const colCells = [];
    let monthBanner = null;
    for (let row = 0; row < 7; row++) {
      const dateStr = toLocalDateStr(cursor.getTime());
      const inRange = dateStr >= startDateStr && dateStr <= endDateStr;
      const totals = inRange ? dailyMap.get(dateStr) || null : null;
      const value = totals ? getMetricValue(totals, metric) : 0;
      const cell = {
        date: dateStr,
        inRange,
        col: colIdx,
        row,
        totals: totals || createEmptyTotals(),
        value,
        level: inRange ? levelOf(value) : -1
      };
      colCells.push(cell);
      if (inRange) cells.push(cell);

      if (inRange && (cursor.getDate() === 1 || (colIdx === 0 && row === startDow))) {
        const m = cursor.getMonth();
        if (m !== prevLabeledMonth) {
          monthBanner = m;
          prevLabeledMonth = m;
        }
      }
      cursor.setDate(cursor.getDate() + 1);
    }
    if (monthBanner !== null && colIdx - lastLabelCol >= 2) {
      monthLabels.push({ col: colIdx, label: buildMonthLabel(monthBanner, zh) });
      lastLabelCol = colIdx;
    }
    weeks.push(colCells);
    colIdx += 1;
  }

  return { weeks, cells, monthLabels, maxValue };
}

/**
 * Estimate depletion horizon and burn rate per active subscription window.
 */
export function computeQuotaBurnForecasts(liveAccounts = [], recentBurn = {}, nowMs = Date.now()) {
  if (!Array.isArray(liveAccounts) || liveAccounts.length === 0) return [];
  const byPool = recentBurn?.byProviderPool || {};
  const out = [];

  for (const acc of liveAccounts) {
    const windows = Array.isArray(acc?.windows) ? acc.windows : [];
    for (const w of windows) {
      const pct = Number(w?.remainingPctExact ?? w?.remainingPct);
      if (!Number.isFinite(pct)) continue;
      const resetMs = Number(w?.resetMs || 0);
      const span = w?.span || 'other';
      const durationHours = span === '5h' ? 5 : span === 'weekly' ? 168 : 168;
      const remainingHours = resetMs > nowMs ? (resetMs - nowMs) / 3_600_000 : null;

      let burnPctPerHour = null;
      let projectedRemainingAtReset = null;
      let estHoursToDeplete = null;

      if (remainingHours !== null && remainingHours <= durationHours + 0.5) {
        const elapsedHours = Math.max(0.1, durationHours - remainingHours);
        const usedPct = Math.max(0, 100 - pct);
        burnPctPerHour = usedPct / elapsedHours;
        if (burnPctPerHour > 0.02) {
          estHoursToDeplete = pct / burnPctPerHour;
          projectedRemainingAtReset = Math.max(-200, Math.min(100, pct - burnPctPerHour * remainingHours));
        } else {
          projectedRemainingAtReset = pct;
        }
      }

      // Look up recent real token velocity from aggregated local logs
      const poolHint = String(w?.pool || '').toLowerCase();
      let burnKey = acc.driver;
      if (acc.driver === 'antigravity') {
        if (poolHint.includes('claude') || poolHint.includes('gpt') || poolHint === '3p') {
          burnKey = 'antigravity:Claude';
        } else if (poolHint.includes('argon')) {
          burnKey = 'antigravity:Argon';
        } else {
          burnKey = 'antigravity:Gemini';
        }
      }
      const burnStats = byPool[burnKey] || byPool[acc.driver] || null;
      const windowHours = span === '5h' ? 5 : 24;
      const recentTokens = burnStats ? (span === '5h' ? burnStats.last5hTokens : burnStats.last24hTokens) : 0;
      const recentCostUsd = burnStats ? (span === '5h' ? burnStats.last5hCostUsd : burnStats.last24hCostUsd) : 0;
      const tokensPerHour = recentTokens > 0 ? recentTokens / windowHours : 0;
      const costPerHour = recentCostUsd > 0 ? recentCostUsd / windowHours : 0;

      let status = 'ok';
      if (pct <= 10 || (projectedRemainingAtReset !== null && projectedRemainingAtReset < 0 && remainingHours > 0.5)) {
        status = 'crit';
      } else if (
        pct <= 25 ||
        (projectedRemainingAtReset !== null && projectedRemainingAtReset <= 10)
      ) {
        status = 'warn';
      }

      out.push({
        accountId: acc.id,
        accountName: acc.displayName,
        driver: acc.driver,
        windowId: w.id,
        label: w.label || span,
        span,
        remainingPct: pct,
        resetMs: resetMs > nowMs ? resetMs : null,
        remainingHours,
        burnPctPerHour,
        estHoursToDeplete,
        projectedRemainingAtReset,
        tokensPerHour,
        costPerHour,
        status
      });
    }
  }

  return out;
}

function sessionMatchesSearch(s, q) {
  if (!q) return true;
  const hay = `${s.title || ''} ${s.projectName || ''} ${s.primaryModel || ''} ${s.provider || ''} ${s.id || ''}`.toLowerCase();
  return hay.includes(q);
}

function sessionMatchesFilters(s, uiState, bounds) {
  if (s.lastDate && !isDateInRange(s.lastDate, bounds)) {
    // Allow sessions whose time range overlaps bounds
    const startDate = toLocalDateStr(s.firstTs);
    if (!startDate || s.lastDate < bounds.startDate || startDate > bounds.endDate) return false;
  }
  if (uiState.provider && uiState.provider !== 'all' && s.provider !== uiState.provider) return false;
  const f = uiState.filters || {};
  if (f.projectKey && s.projectKey !== f.projectKey) return false;
  if (f.model && !(Array.isArray(s.models) && s.models.includes(f.model))) return false;
  if (f.pool && s.pool !== f.pool) return false;
  if (f.scenario && !(Array.isArray(s.scenarios) && s.scenarios.includes(f.scenario))) return false;
  if (f.date) {
    const dFirst = toLocalDateStr(s.firstTs);
    const dLast = s.lastDate || dFirst;
    if (f.date < dFirst || f.date > dLast) return false;
  }
  return true;
}

export function filterAndSortSessions(sessions = [], uiState, bounds) {
  const q = String(uiState.search || '').trim().toLowerCase();
  const metric = uiState.metric || 'cost';
  const lowCacheOnly = Boolean(uiState.lowCacheOnly);

  const filtered = [];
  for (const s of sessions) {
    if (!sessionMatchesFilters(s, uiState, bounds)) continue;
    if (!sessionMatchesSearch(s, q)) continue;
    if (lowCacheOnly) {
      const rate = calcCacheRate(s);
      if (rate === null || rate >= 80) continue;
    }
    filtered.push(s);
  }

  // Group subagent trajectories under parent if parent is present in filtered set
  const byId = new Map(filtered.map((s) => [s.id, s]));
  const childrenByParent = new Map();
  const topLevel = [];

  for (const s of filtered) {
    const pid = s.parentId && byId.has(s.parentId) ? s.parentId : s.rootId && s.rootId !== s.id && byId.has(s.rootId) ? s.rootId : null;
    if (pid) {
      let arr = childrenByParent.get(pid);
      if (!arr) {
        arr = [];
        childrenByParent.set(pid, arr);
      }
      arr.push(s);
    } else {
      topLevel.push(s);
    }
  }

  const sortMode = uiState.sort || 'metric';
  const cmp = (a, b) => {
    if (sortMode === 'cost') return Number(b.cost || 0) - Number(a.cost || 0);
    if (sortMode === 'total') return getTotalTokens(b) - getTotalTokens(a);
    if (sortMode === 'weighted') return Number(b.w || 0) - Number(a.w || 0);
    if (sortMode === 'inTok') return Number(b.inTok || 0) - Number(a.inTok || 0);
    if (sortMode === 'outTok') return Number(b.outTok || 0) - Number(a.outTok || 0);
    if (sortMode === 'calls') return Number(b.calls || 0) - Number(a.calls || 0);
    if (sortMode === 'lowCache') {
      const ra = calcCacheRate(a) ?? 101;
      const rb = calcCacheRate(b) ?? 101;
      return ra - rb;
    }
    if (sortMode === 'recent') return Number(b.lastTs || 0) - Number(a.lastTs || 0);
    return getMetricValue(b, metric) - getMetricValue(a, metric);
  };

  topLevel.sort(cmp);
  const rows = [];
  for (const parent of topLevel) {
    const children = childrenByParent.get(parent.id) || [];
    children.sort(cmp);
    rows.push({
      ...parent,
      children
    });
  }
  return rows;
}

/**
 * Compute full dashboard view model from payload + active UI filter state.
 */
export function computeAnalyticsViewModel(payload, uiState, liveAccounts = [], { nowMs = Date.now(), zh = true } = {}) {
  const facts = Array.isArray(payload?.facts) ? payload.facts : [];
  const hourly = Array.isArray(payload?.hourly) ? payload.hourly : [];
  const allSessions = Array.isArray(payload?.sessions) ? payload.sessions : [];

  let minFactDate = null;
  for (const f of facts) {
    if (f?.d && (!minFactDate || f.d < minFactDate)) minFactDate = f.d;
  }

  const bounds = calcDateRangeBounds(uiState.rangeDays, nowMs, minFactDate);
  const metric = uiState.metric || 'cost';
  const totals = createEmptyTotals();
  const dailyMap = new Map();
  const modelMap = new Map();
  const poolMap = new Map();
  const scenarioMap = new Map();
  const projectMap = new Map();
  const providerMap = new Map();

  for (const sc of SCENARIO_ORDER) {
    scenarioMap.set(sc, { key: sc, ...createEmptyTotals() });
  }

  for (const fact of facts) {
    // Keep daily grid complete except when user clicked a single date filter
    if (matchesFact(fact, uiState, bounds, { skipDateFilter: true })) {
      let dayEntry = dailyMap.get(fact.d);
      if (!dayEntry) {
        dayEntry = createEmptyTotals();
        dailyMap.set(fact.d, dayEntry);
      }
      addTotals(dayEntry, fact);
    }

    if (!matchesFact(fact, uiState, bounds)) continue;

    addTotals(totals, fact);

    const mKey = fact.m || 'unknown';
    let mEntry = modelMap.get(mKey);
    if (!mEntry) {
      mEntry = { key: mKey, provider: fact.p, pool: fact.pl, ...createEmptyTotals() };
      modelMap.set(mKey, mEntry);
    }
    addTotals(mEntry, fact);

    const plKey = fact.pl || fact.p || 'other';
    let plEntry = poolMap.get(plKey);
    if (!plEntry) {
      plEntry = { key: plKey, provider: fact.p, ...createEmptyTotals() };
      poolMap.set(plKey, plEntry);
    }
    addTotals(plEntry, fact);

    const scKey = scenarioMap.has(fact.sc) ? fact.sc : 'internal';
    addTotals(scenarioMap.get(scKey), fact);

    const pKey = fact.p || 'other';
    let provEntry = providerMap.get(pKey);
    if (!provEntry) {
      provEntry = { key: pKey, ...createEmptyTotals() };
      providerMap.set(pKey, provEntry);
    }
    addTotals(provEntry, fact);

    const pkKey = fact.pk || '__unassigned__';
    let pkEntry = projectMap.get(pkKey);
    if (!pkEntry) {
      pkEntry = {
        key: pkKey,
        name: fact.pn || (zh ? '未绑定项目' : 'Unassigned'),
        providers: new Set(),
        models: new Set(),
        lastDate: fact.d,
        ...createEmptyTotals()
      };
      projectMap.set(pkKey, pkEntry);
    }
    addTotals(pkEntry, fact);
    pkEntry.providers.add(fact.p);
    pkEntry.models.add(mKey);
    if (fact.d > pkEntry.lastDate) pkEntry.lastDate = fact.d;
  }

  const heatmap = buildHeatmapGrid(dailyMap, bounds.startDate, bounds.endDate, metric, zh);

  // Recent 14 days (or all range days if <= 30) stacked bar chart
  const barDays = uiState.rangeDays <= 7 ? 7 : uiState.rangeDays === 1 ? 1 : 14;
  const barStartObj = new Date(parseLocalDateMs(bounds.endDate));
  barStartObj.setDate(barStartObj.getDate() - (barDays - 1));
  const dailyBars = [];
  let dailyBarMax = 0;
  for (let i = 0; i < barDays; i++) {
    const dStr = toLocalDateStr(barStartObj.getTime());
    const t = dailyMap.get(dStr) || createEmptyTotals();
    const totalTok = getTotalTokens(t);
    const val = metric === 'cost' ? t.cost : metric === 'calls' ? t.calls : totalTok;
    if (val > dailyBarMax) dailyBarMax = val;
    dailyBars.push({
      date: dStr,
      label: dStr.slice(5),
      totals: t,
      totalTok,
      metricValue: val
    });
    barStartObj.setDate(barStartObj.getDate() + 1);
  }

  // 24-hour distribution
  const hourlyBuckets = Array.from({ length: 24 }, (_, h) => ({
    hour: h,
    label: String(h).padStart(2, '0'),
    calls: 0,
    inTok: 0,
    crTok: 0,
    cwTok: 0,
    outTok: 0,
    w: 0,
    cost: 0
  }));
  const f = uiState.filters || {};
  for (const hb of hourly) {
    if (!isDateInRange(hb.d, bounds)) continue;
    if (uiState.provider && uiState.provider !== 'all' && hb.p !== uiState.provider) continue;
    if (f.date && hb.d !== f.date) continue;
    if (f.projectKey && hb.pk !== f.projectKey) continue;
    const slot = hourlyBuckets[hb.h];
    if (!slot) continue;
    slot.calls += Number(hb.calls || 0);
    slot.inTok += Number(hb.inTok || 0);
    slot.crTok += Number(hb.crTok || 0);
    slot.cwTok += Number(hb.cwTok || 0);
    slot.outTok += Number(hb.outTok || 0);
    slot.w += Number(hb.w || 0);
    slot.cost += Number(hb.cost || 0);
  }
  const hourlyMax = hourlyBuckets.reduce((m, b) => Math.max(m, getMetricValue(b, metric)), 0);

  const sortDesc = (a, b) => getMetricValue(b, metric) - getMetricValue(a, metric);
  const models = [...modelMap.values()].sort(sortDesc);
  const pools = [...poolMap.values()].sort(sortDesc);
  const scenarios = [...scenarioMap.values()].filter((s) => s.calls > 0 || uiState.filters?.scenario === s.key).sort(sortDesc);
  const projects = [...projectMap.values()]
    .map((p) => ({
      ...p,
      providers: [...p.providers],
      models: [...p.models]
    }))
    .sort(sortDesc);

  const filteredSessions = filterAndSortSessions(allSessions, uiState, bounds);

  // Count distinct sessions and subagents in range
  let sessionCount = 0;
  let subagentCount = 0;
  for (const s of filteredSessions) {
    sessionCount += 1;
    if (s.isSubagent) subagentCount += 1;
    for (const c of s.children || []) {
      sessionCount += 1;
      if (c.isSubagent) subagentCount += 1;
    }
  }

  // Enrich project cards with matched session counts
  const sessCountByProject = new Map();
  for (const s of allSessions) {
    if (!sessionMatchesFilters(s, { ...uiState, filters: { ...f, projectKey: null } }, bounds)) continue;
    sessCountByProject.set(s.projectKey, (sessCountByProject.get(s.projectKey) || 0) + 1);
  }
  for (const p of projects) {
    p.sessionCount = sessCountByProject.get(p.key) || 0;
  }

  const activeDaysCount = [...dailyMap.entries()].filter(([d, t]) => {
    if (!isDateInRange(d, bounds)) return false;
    if (f.date && d !== f.date) return false;
    return t.calls > 0;
  }).length;

  const avgTtftSec = totals.ttftN > 0 ? totals.ttftSum / totals.ttftN : null;
  const avgTps = totals.streamSecSum > 0.1 && totals.streamOutSum > 0 ? totals.streamOutSum / totals.streamSecSum : null;
  const thinkDenom = totals.thTok + totals.rsTok;
  const thinkSharePct = thinkDenom > 0 ? (totals.thTok / thinkDenom) * 100 : null;
  const cacheRatePct = calcCacheRate(totals);

  const forecasts = computeQuotaBurnForecasts(liveAccounts, payload?.recentBurn || {}, nowMs);

  return {
    bounds,
    metric,
    totals,
    totalTokens: getTotalTokens(totals),
    billableTokens: getBillableTokens(totals),
    cacheRatePct,
    activeDaysCount,
    avgDailyCostUsd: activeDaysCount > 0 ? totals.cost / activeDaysCount : 0,
    avgDailyTokens: activeDaysCount > 0 ? getTotalTokens(totals) / activeDaysCount : 0,
    avgTtftSec,
    avgTps,
    thinkSharePct,
    sessionCount,
    subagentCount,
    heatmap,
    dailyBars,
    dailyBarMax,
    hourlyBuckets,
    hourlyMax,
    models,
    pools,
    scenarios,
    projects,
    providers: [...providerMap.values()].sort(sortDesc),
    sessions: filteredSessions,
    forecasts
  };
}

function escapeCsvCell(value) {
  const s = String(value ?? '');
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function exportAnalyticsToJson(viewModel, uiState) {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      currency: uiState.currency || 'USD',
      usdToCnyRate: uiState.usdToCnyRate || 7.25,
      rangeDays: uiState.rangeDays,
      bounds: viewModel.bounds,
      provider: uiState.provider,
      filters: uiState.filters,
      summary: {
        calls: viewModel.totals.calls,
        sessions: viewModel.sessionCount,
        subagents: viewModel.subagentCount,
        totalTokens: viewModel.totalTokens,
        billableTokens: viewModel.billableTokens,
        uncachedInputTokens: viewModel.totals.inTok,
        cacheReadTokens: viewModel.totals.crTok,
        cacheCreationTokens: viewModel.totals.cwTok,
        outputTokens: viewModel.totals.outTok,
        thinkingTokens: viewModel.totals.thTok,
        cacheHitRatePct: viewModel.cacheRatePct !== null ? Number(viewModel.cacheRatePct.toFixed(2)) : null,
        apiEquivalentUsd: Number(viewModel.totals.cost.toFixed(6)),
        cacheSavingsUsd: Number(viewModel.totals.save.toFixed(6)),
        avgTps: viewModel.avgTps !== null ? Number(viewModel.avgTps.toFixed(2)) : null,
        avgTtftSec: viewModel.avgTtftSec !== null ? Number(viewModel.avgTtftSec.toFixed(3)) : null
      },
      models: viewModel.models,
      projects: viewModel.projects,
      sessions: viewModel.sessions.flatMap((s) => [s, ...(s.children || [])])
    },
    null,
    2
  );
}

export function exportAnalyticsToCsv(viewModel, uiState) {
  const rate = Number(uiState.usdToCnyRate || 7.25);
  const header = [
    'session_id',
    'title',
    'provider',
    'pool',
    'primary_model',
    'project',
    'is_subagent',
    'parent_id',
    'calls',
    'total_tokens',
    'uncached_input',
    'cache_read',
    'cache_write',
    'output_tokens',
    'thinking_tokens',
    'cache_hit_pct',
    'equivalent_usd',
    'equivalent_cny',
    'cache_savings_usd',
    'avg_tps',
    'avg_ttft_sec',
    'last_active'
  ];
  const rows = [header.join(',')];
  const flatSessions = viewModel.sessions.flatMap((s) => [s, ...(s.children || [])]);
  for (const s of flatSessions) {
    const cacheRate = calcCacheRate(s);
    const line = [
      s.id,
      s.title,
      s.provider,
      s.pool,
      s.primaryModel,
      s.projectName,
      s.isSubagent ? 'true' : 'false',
      s.parentId || '',
      s.calls,
      getTotalTokens(s),
      s.inTok,
      s.crTok,
      s.cwTok,
      s.outTok,
      s.thTok,
      cacheRate !== null ? cacheRate.toFixed(2) : '',
      Number(s.cost || 0).toFixed(6),
      (Number(s.cost || 0) * rate).toFixed(4),
      Number(s.save || 0).toFixed(6),
      s.avgTps !== null && s.avgTps !== undefined ? Number(s.avgTps).toFixed(2) : '',
      s.avgTtftSec !== null && s.avgTtftSec !== undefined ? Number(s.avgTtftSec).toFixed(3) : '',
      s.lastTs ? new Date(s.lastTs).toISOString() : ''
    ].map(escapeCsvCell);
    rows.push(line.join(','));
  }
  return `\uFEFF${rows.join('\n')}\n`;
}
