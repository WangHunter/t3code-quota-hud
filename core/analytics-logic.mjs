/**
 * Shared pure-JS analytics & formatting logic for Token Analytics.
 * Injected into browser as __T3LUI_ANALYTICS_LOGIC__ and imported directly by unit tests.
 */

export const SCENARIO_ORDER = ['tools', 'subagent', 'chat', 'planning', 'memory', 'internal'];

export const PROVIDER_ORDER = ['antigravity', 'codex', 'claude', 'grok', 'pi'];
export const DEFAULT_SESSION_SORT = 'recent';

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
    estimated: 0,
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
  dst.estimated += Number(src.estimated || 0);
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
    : 1;
  const currency = analyticsCfg.currency === 'CNY' ? 'CNY' : 'USD';
  return {
    metric,
    rangeDays,
    currency,
    usdToCnyRate: Number(analyticsCfg.usdToCnyRate || 7.25) || 7.25,
    provider: 'all',
    activeTab: 'overview', // 'overview' | 'requests' | 'sessions' | 'context'
    topSessionsMode: 'tokens', // 'tokens' | 'cost' | 'active'
    shapeMode: 'messages', // 'messages' | 'duration' | 'tools'
    dailyMode: 'heatmap', // 'heatmap' | 'bars' | 'hourly' | 'blocks'
    trendMode: '14d', // '14d' | '30d' | 'monthly'
    hourlyView: 'bars', // 'bars' | 'matrix'
    modelGroup: 'model', // 'model' | 'pool'
    explorerMode: 'sessions', // 'sessions' | 'projects'
    search: '',
    sort: DEFAULT_SESSION_SORT,
    lowCacheOnly: false,
    sessionsPage: 1,
    sessionsPageSize: 10,
    selectedSessionId: null,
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

export function calcHalfYearBounds(nowMs = Date.now()) {
  const endDate = toLocalDateStr(nowMs);
  const endObj = new Date(nowMs);
  const todayStart = new Date(endObj.getFullYear(), endObj.getMonth(), endObj.getDate());
  const todayDow = (todayStart.getDay() + 6) % 7;
  const thisMonday = new Date(todayStart);
  thisMonday.setDate(thisMonday.getDate() - todayDow);
  const startMonday = new Date(thisMonday);
  startMonday.setDate(startMonday.getDate() - 25 * 7);
  return {
    startDate: toLocalDateStr(startMonday.getTime()),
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
  const f = uiState.filters || {};
  if (!skipDateFilter && f.date) {
    if (fact.d !== f.date) return false;
  } else if (!isDateInRange(fact.d, bounds)) {
    return false;
  }
  if (uiState.provider && uiState.provider !== 'all' && fact.p !== uiState.provider) return false;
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
 * Compute 0..100 vitality score, tier, and delta vs half-year active daily average.
 */
export function computeDayVitality(dayTotals, activeHoursCount = 0, stats = {}, metric = 'cost') {
  const calls = Number(dayTotals?.calls || 0);
  const metricVal = getMetricValue(dayTotals, metric);
  if (calls <= 0 && metricVal <= 0) {
    return { score: 0, tier: 'idle', deltaVsAvgPct: null };
  }
  const refMetric = Math.max(1e-6, Number(stats?.refMetric || metricVal || 1));
  const refCalls = Math.max(1, Number(stats?.refCalls || calls || 1));
  const mRatio = Math.max(0, metricVal / refMetric);
  const cRatio = Math.max(0, calls / refCalls);
  const mNorm = Math.min(1, Math.log1p(mRatio * 100) / Math.log1p(100));
  const cNorm = Math.min(1, Math.log1p(cRatio * 100) / Math.log1p(100));
  const hNorm = Math.min(1, Math.max(0, Number(activeHoursCount || 0)) / 8);
  const score = Math.max(1, Math.min(100, Math.round((0.5 * mNorm + 0.3 * cNorm + 0.2 * hNorm) * 100)));
  let tier = 'light';
  if (score >= 85) tier = 'peak';
  else if (score >= 60) tier = 'high';
  else if (score >= 30) tier = 'steady';
  const avgMetric = Number(stats?.avgMetric || 0);
  const deltaVsAvgPct = avgMetric > 0 ? Math.round(((metricVal - avgMetric) / avgMetric) * 100) : null;
  return { score, tier, deltaVsAvgPct };
}

/**
 * Compute current/longest active-day streaks and peak day over [startDateStr, endDateStr].
 */
export function computeStreaks(dailyMap, startDateStr, endDateStr, todayStr = endDateStr, metric = 'cost') {
  const startMs = parseLocalDateMs(startDateStr);
  const endMs = parseLocalDateMs(endDateStr);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) {
    return { currentStreak: 0, longestStreak: 0, activeDays: 0, totalDays: 0, peakDay: null };
  }
  let run = 0;
  let longestStreak = 0;
  let activeDays = 0;
  let totalDays = 0;
  let peakDay = null;
  const cursor = new Date(startMs);
  while (cursor.getTime() <= endMs) {
    const dStr = toLocalDateStr(cursor.getTime());
    totalDays += 1;
    const t = dailyMap.get(dStr);
    if (t && Number(t.calls || 0) > 0) {
      activeDays += 1;
      run += 1;
      if (run > longestStreak) longestStreak = run;
      const val = getMetricValue(t, metric);
      if (!peakDay || val > peakDay.value) {
        peakDay = {
          date: dStr,
          value: val,
          cost: Number(t.cost || 0),
          totalTokens: getTotalTokens(t),
          calls: Number(t.calls || 0)
        };
      }
    } else {
      run = 0;
    }
    cursor.setDate(cursor.getDate() + 1);
  }

  let currentStreak = 0;
  const anchorStr = todayStr && todayStr <= endDateStr ? todayStr : endDateStr;
  const anchorMs = parseLocalDateMs(anchorStr);
  if (Number.isFinite(anchorMs) && anchorMs >= startMs) {
    const checkDate = new Date(anchorMs);
    const todayRec = dailyMap.get(toLocalDateStr(checkDate.getTime()));
    if (!(todayRec && Number(todayRec.calls || 0) > 0)) {
      checkDate.setDate(checkDate.getDate() - 1);
    }
    while (checkDate.getTime() >= startMs) {
      const rec = dailyMap.get(toLocalDateStr(checkDate.getTime()));
      if (rec && Number(rec.calls || 0) > 0) {
        currentStreak += 1;
        checkDate.setDate(checkDate.getDate() - 1);
      } else {
        break;
      }
    }
  }

  return { currentStreak, longestStreak, activeDays, totalDays, peakDay };
}

/**
 * Build 7 (Mon..Sun) x 24 (0..23) activity matrix from hourly records.
 */
export function buildWeekdayHourMatrix(hourlyList = [], uiState = {}, bounds = {}, metric = 'cost') {
  const grid = Array.from({ length: 7 }, (_, dow) =>
    Array.from({ length: 24 }, (_, hour) => ({
      dow,
      hour,
      calls: 0,
      inTok: 0,
      crTok: 0,
      cwTok: 0,
      outTok: 0,
      w: 0,
      cost: 0,
      value: 0,
      level: 0
    }))
  );
  const f = uiState.filters || {};
  const hourTotals = new Array(24).fill(0);
  const weekdayTotals = new Array(7).fill(0);
  let totalVal = 0;
  let nightVal = 0;

  for (const hb of hourlyList) {
    if (!hb || !hb.d) continue;
    if (f.date) {
      if (hb.d !== f.date) continue;
    } else if (!isDateInRange(hb.d, bounds)) {
      continue;
    }
    if (uiState.provider && uiState.provider !== 'all' && hb.p !== uiState.provider) continue;
    if (f.projectKey && hb.pk !== f.projectKey) continue;
    const ms = parseLocalDateMs(hb.d);
    if (!Number.isFinite(ms)) continue;
    const dow = (new Date(ms).getDay() + 6) % 7;
    const cell = grid[dow]?.[hb.h];
    if (!cell) continue;
    cell.calls += Number(hb.calls || 0);
    cell.inTok += Number(hb.inTok || 0);
    cell.crTok += Number(hb.crTok || 0);
    cell.cwTok += Number(hb.cwTok || 0);
    cell.outTok += Number(hb.outTok || 0);
    cell.w += Number(hb.w || 0);
    cell.cost += Number(hb.cost || 0);
  }

  let maxVal = 0;
  for (let d = 0; d < 7; d++) {
    for (let h = 0; h < 24; h++) {
      const cell = grid[d][h];
      const v = getMetricValue(cell, metric);
      cell.value = v;
      if (v > maxVal) maxVal = v;
      hourTotals[h] += v;
      weekdayTotals[d] += v;
      totalVal += v;
      if (h >= 22 || h <= 5) nightVal += v;
    }
  }

  if (maxVal > 0) {
    for (let d = 0; d < 7; d++) {
      for (let h = 0; h < 24; h++) {
        const v = grid[d][h].value;
        grid[d][h].level = v <= 0 ? 0 : Math.min(4, Math.max(1, Math.ceil((v / maxVal) * 4)));
      }
    }
  }

  let peakHour = null;
  let peakHourVal = 0;
  for (let h = 0; h < 24; h++) {
    if (hourTotals[h] > peakHourVal) {
      peakHourVal = hourTotals[h];
      peakHour = h;
    }
  }

  let peakWeekday = null;
  let peakWeekdayVal = 0;
  for (let d = 0; d < 7; d++) {
    if (weekdayTotals[d] > peakWeekdayVal) {
      peakWeekdayVal = weekdayTotals[d];
      peakWeekday = d;
    }
  }

  return {
    grid,
    maxVal,
    peakHour,
    peakWeekday,
    nightSharePct: totalVal > 0 ? (nightVal / totalVal) * 100 : 0,
    totalVal
  };
}

/**
 * Group daily totals into up to 12 recent calendar months.
 */
export function computeMonthlySummary(dailyMap, metric = 'cost') {
  const monthMap = new Map();
  for (const [dStr, totals] of dailyMap.entries()) {
    if (!dStr || dStr.length < 7 || !totals || totals.calls <= 0) continue;
    const mKey = dStr.slice(0, 7);
    let entry = monthMap.get(mKey);
    if (!entry) {
      entry = {
        date: mKey,
        label: mKey.slice(2),
        activeDays: 0,
        totals: createEmptyTotals()
      };
      monthMap.set(mKey, entry);
    }
    addTotals(entry.totals, totals);
    entry.activeDays += 1;
  }
  const sorted = [...monthMap.values()].sort((a, b) => a.date.localeCompare(b.date)).slice(-12);
  let maxValue = 0;
  const bars = sorted.map((m) => {
    const totalTok = getTotalTokens(m.totals);
    const val = metric === 'cost' ? m.totals.cost : metric === 'calls' ? m.totals.calls : totalTok;
    if (val > maxValue) maxValue = val;
    return {
      ...m,
      totalTok,
      metricValue: val
    };
  });
  return { bars, maxValue };
}

/**
 * Paginate items with compact ellipsis page buttons.
 */
export function paginateItems(items = [], page = 1, pageSize = 10) {
  const safeSize = Math.max(1, Number(pageSize) || 10);
  const totalItems = Array.isArray(items) ? items.length : 0;
  const totalPages = Math.max(1, Math.ceil(totalItems / safeSize));
  const safePage = Math.max(1, Math.min(totalPages, Math.floor(Number(page) || 1)));
  const startIndex = totalItems === 0 ? 0 : (safePage - 1) * safeSize;
  const endIndex = Math.min(totalItems, startIndex + safeSize);
  const pageItems = totalItems === 0 ? [] : items.slice(startIndex, endIndex);

  const pageButtons = [];
  if (totalPages <= 7) {
    for (let i = 1; i <= totalPages; i++) pageButtons.push(i);
  } else {
    pageButtons.push(1);
    let lo = Math.max(2, safePage - 1);
    let hi = Math.min(totalPages - 1, safePage + 1);
    if (safePage <= 3) {
      lo = 2;
      hi = 4;
    } else if (safePage >= totalPages - 2) {
      lo = totalPages - 3;
      hi = totalPages - 1;
    }
    if (lo > 2) pageButtons.push('...');
    for (let i = lo; i <= hi; i++) pageButtons.push(i);
    if (hi < totalPages - 1) pageButtons.push('...');
    pageButtons.push(totalPages);
  }

  return {
    items: pageItems,
    page: safePage,
    pageSize: safeSize,
    totalItems,
    totalPages,
    startIndex,
    endIndex,
    pageButtons
  };
}

/**
 * Compute linear-interpolated quantile q in [0, 1] over numeric array.
 */
export function computeQuantile(nums = [], q = 0.5) {
  const arr = (Array.isArray(nums) ? nums : []).filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (arr.length === 0) return 0;
  if (arr.length === 1) return arr[0];
  const pos = Math.max(0, Math.min(1, q)) * (arr.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return arr[lo];
  return arr[lo] + (arr[hi] - arr[lo]) * (pos - lo);
}

/**
 * Format duration milliseconds concisely (e.g. "9 分钟" / "1.4 小时" / "9m").
 */
export function formatDurationShort(ms, zh = true) {
  const val = Number(ms || 0);
  if (!Number.isFinite(val) || val <= 0) return zh ? '0 分钟' : '0m';
  const mins = Math.round(val / 60_000);
  if (mins < 1) return '<1m';
  if (mins < 60) return zh ? `${mins} 分钟` : `${mins}m`;
  const hrs = val / 3_600_000;
  if (hrs < 24) return zh ? `${hrs.toFixed(1)} 小时` : `${hrs.toFixed(1)}h`;
  const days = Math.floor(hrs / 24);
  const remH = Math.round(hrs % 24);
  return zh ? `${days}天${remH}时` : `${days}d ${remH}h`;
}

/**
 * Classify a tool name into bash | file | search | agent | other.
 */
export function classifyToolCategory(toolName = '') {
  const n = String(toolName || '').toLowerCase();
  if (!n) return 'other';
  if (/^(exec_command|run_command|bash|command_status|send_command_input|read_terminal|shell)/.test(n)) return 'bash';
  if (/^(read_file|edit_file|write_file|file_change|multi_replace|replace_file|view_file|read|write|edit|view_image|list_dir)/.test(n)) return 'file';
  if (/^(file_search|web_search|search_web|grep_search|find_by_name|read_url_content|search)/.test(n)) return 'search';
  if (/^(update_steps|update_focus|exit_plan_mode|enter_plan_mode|ask_question|manage_task|invoke_subagent|send_message|t3-code\.|mcp_)/.test(n)) return 'agent';
  return 'other';
}

/**
 * Compute session shape distribution histogram by messages, active duration, or tool calls.
 */
export function computeSessionShapeHistogram(sessions = [], mode = 'messages', zh = true) {
  let defs;
  let valueOf;
  if (mode === 'duration') {
    defs = [
      { label: '<2m', min: 0, max: 2 },
      { label: '2–10m', min: 2, max: 10 },
      { label: '10–30m', min: 10, max: 30 },
      { label: '30–60m', min: 30, max: 60 },
      { label: '1–3h', min: 60, max: 180 },
      { label: '3h+', min: 180, max: Infinity }
    ];
    valueOf = (s) => Math.max(0, Number(s?.activeDurationMs || 0) / 60_000);
  } else if (mode === 'tools') {
    defs = [
      { label: '0', min: 0, max: 1 },
      { label: '1–5', min: 1, max: 6 },
      { label: '6–15', min: 6, max: 16 },
      { label: '16–30', min: 16, max: 31 },
      { label: '31–60', min: 31, max: 61 },
      { label: '61+', min: 61, max: Infinity }
    ];
    valueOf = (s) => Math.max(0, Number(s?.toolTotal || 0));
  } else {
    defs = [
      { label: '1–5', min: 1, max: 6 },
      { label: '6–15', min: 6, max: 16 },
      { label: '16–30', min: 16, max: 31 },
      { label: '31–60', min: 31, max: 61 },
      { label: '61–120', min: 61, max: 121 },
      { label: '121+', min: 121, max: Infinity }
    ];
    valueOf = (s) => Math.max(1, Number(s?.messageCount || s?.calls || 1));
  }

  const counts = defs.map(() => 0);
  const list = Array.isArray(sessions) ? sessions : [];
  for (const s of list) {
    const v = valueOf(s);
    for (let i = 0; i < defs.length; i++) {
      if (v >= defs[i].min && v < defs[i].max) {
        counts[i] += 1;
        break;
      }
    }
  }
  const maxCount = counts.reduce((m, c) => Math.max(m, c), 0);
  return {
    mode,
    buckets: defs.map((d, idx) => ({ label: d.label, count: counts[idx] })),
    maxCount,
    sessionCount: list.length,
    caption:
      mode === 'duration'
        ? zh
          ? '横轴：单会话去空闲活跃时长 · 柱高：会话数'
          : 'X-axis: active session duration · Bar height: sessions'
        : mode === 'tools'
          ? zh
            ? '横轴：单会话工具调用次数 · 柱高：会话数'
            : 'X-axis: tool calls per session · Bar height: sessions'
          : zh
            ? '横轴：单会话消息/交互轮次 · 柱高：会话数'
            : 'X-axis: messages/turns per session · Bar height: sessions'
  };
}

/**
 * Aggregate tool calls, tool categories, and skill invocations across filtered sessions.
 */
export function computeToolAndSkillUsage(sessions = []) {
  const flat = [];
  for (const s of sessions || []) {
    flat.push(s);
    for (const ch of s.children || []) flat.push(ch);
  }
  const toolAgg = new Map();
  const skillAgg = new Map();
  const catCounts = { bash: 0, file: 0, search: 0, agent: 0, other: 0 };
  let totalToolCalls = 0;
  let toolSessionsCount = 0;

  for (const s of flat) {
    const tools = s?.tools && typeof s.tools === 'object' ? s.tools : null;
    if (tools) {
      let hasTool = false;
      for (const [name, cntRaw] of Object.entries(tools)) {
        const cnt = Number(cntRaw || 0);
        if (cnt <= 0) continue;
        hasTool = true;
        totalToolCalls += cnt;
        const cat = classifyToolCategory(name);
        catCounts[cat] = (catCounts[cat] || 0) + cnt;
        let entry = toolAgg.get(name);
        if (!entry) {
          entry = { name, calls: 0, sessions: 0, category: cat };
          toolAgg.set(name, entry);
        }
        entry.calls += cnt;
        entry.sessions += 1;
      }
      if (hasTool) toolSessionsCount += 1;
    }

    const skills = s?.skills && typeof s.skills === 'object' ? s.skills : null;
    if (skills) {
      for (const [name, cntRaw] of Object.entries(skills)) {
        const cnt = Number(cntRaw || 0);
        if (cnt <= 0) continue;
        let entry = skillAgg.get(name);
        if (!entry) {
          entry = { name, calls: 0, sessions: 0 };
          skillAgg.set(name, entry);
        }
        entry.calls += cnt;
        entry.sessions += 1;
      }
    }
  }

  const tools = [...toolAgg.values()]
    .sort((a, b) => b.calls - a.calls)
    .slice(0, 12)
    .map((t) => ({
      ...t,
      sharePct: totalToolCalls > 0 ? (t.calls / totalToolCalls) * 100 : 0
    }));

  const categories = ['bash', 'file', 'search', 'agent', 'other']
    .map((key) => ({
      key,
      calls: catCounts[key] || 0,
      sharePct: totalToolCalls > 0 ? ((catCounts[key] || 0) / totalToolCalls) * 100 : 0
    }))
    .filter((c) => c.calls > 0);

  const totalSkillCalls = [...skillAgg.values()].reduce((s, x) => s + x.calls, 0);
  const skills = [...skillAgg.values()]
    .sort((a, b) => b.calls - a.calls)
    .slice(0, 10)
    .map((sk) => ({
      ...sk,
      sharePct: totalSkillCalls > 0 ? (sk.calls / totalSkillCalls) * 100 : 0
    }));

  return { totalToolCalls, toolSessionsCount, tools, categories, skills };
}

/**
 * Compute prompt context scale distribution, cache hit distribution, and heaviest/low-cache sessions.
 */
export function computeContextAnalytics(sessions = []) {
  const flat = [];
  for (const s of sessions || []) {
    flat.push(s);
    for (const ch of s.children || []) flat.push(ch);
  }

  const promptDefs = [
    { label: '<20K', min: 0, max: 20_000 },
    { label: '20–50K', min: 20_000, max: 50_000 },
    { label: '50–100K', min: 50_000, max: 100_000 },
    { label: '100–200K', min: 100_000, max: 200_000 },
    { label: '200K+', min: 200_000, max: Infinity }
  ];
  const promptCounts = promptDefs.map(() => 0);

  const cacheDefs = [
    { label: '<50%', min: 0, max: 50 },
    { label: '50–80%', min: 50, max: 80 },
    { label: '80–90%', min: 80, max: 90 },
    { label: '90–95%', min: 90, max: 95 },
    { label: '95%+', min: 95, max: 101 }
  ];
  const cacheCounts = cacheDefs.map(() => 0);

  const maxPromptList = [];
  const avgPromptList = [];
  let peakPromptTok = 0;
  let heavySessionCount = 0;
  const enriched = [];

  for (const s of flat) {
    const calls = Math.max(1, Number(s?.calls || 1));
    const fallbackAvg = Math.round((Number(s?.inTok || 0) + Number(s?.crTok || 0) + Number(s?.cwTok || 0)) / calls);
    const maxP = Number(s?.maxPromptTok || 0) || fallbackAvg;
    const avgP = Number(s?.avgPromptTok || 0) || fallbackAvg;
    if (maxP > 0) {
      maxPromptList.push(maxP);
      avgPromptList.push(avgP);
      if (maxP > peakPromptTok) peakPromptTok = maxP;
      if (maxP >= 100_000) heavySessionCount += 1;
      for (let i = 0; i < promptDefs.length; i++) {
        if (maxP >= promptDefs[i].min && maxP < promptDefs[i].max) {
          promptCounts[i] += 1;
          break;
        }
      }
    }
    const cr = calcCacheRate(s);
    if (cr !== null) {
      for (let i = 0; i < cacheDefs.length; i++) {
        if (cr >= cacheDefs[i].min && cr < cacheDefs[i].max) {
          cacheCounts[i] += 1;
          break;
        }
      }
    }
    enriched.push({ ...s, maxPromptTok: maxP, avgPromptTok: avgP, cacheRatePct: cr });
  }

  const heaviestSessions = [...enriched]
    .filter((s) => s.maxPromptTok > 0)
    .sort((a, b) => b.maxPromptTok - a.maxPromptTok)
    .slice(0, 10);

  const lowCacheSessions = [...enriched]
    .filter((s) => s.cacheRatePct !== null && s.cacheRatePct < 80)
    .sort((a, b) => Number(b.cost || 0) - Number(a.cost || 0))
    .slice(0, 10);

  const promptMaxCount = promptCounts.reduce((m, c) => Math.max(m, c), 0);
  const cacheMaxCount = cacheCounts.reduce((m, c) => Math.max(m, c), 0);

  return {
    peakPromptTok,
    medianPromptTok: Math.round(computeQuantile(avgPromptList, 0.5)),
    p90PromptTok: Math.round(computeQuantile(maxPromptList, 0.9)),
    heavySessionCount,
    promptBuckets: promptDefs.map((d, i) => ({ label: d.label, count: promptCounts[i] })),
    promptMaxCount,
    cacheBuckets: cacheDefs.map((d, i) => ({ label: d.label, count: cacheCounts[i] })),
    cacheMaxCount,
    heaviestSessions,
    lowCacheSessions
  };
}

/**
 * Rank top sessions by tokens, cost, or active duration.
 */
export function computeTopSessions(sessions = [], mode = 'tokens', limit = 5) {
  const list = Array.isArray(sessions) ? [...sessions] : [];
  list.sort((a, b) => {
    if (mode === 'cost') return Number(b.cost || 0) - Number(a.cost || 0);
    if (mode === 'active') {
      return Number(b.activeDurationMs || 0) - Number(a.activeDurationMs || 0) || Number(b.calls || 0) - Number(a.calls || 0);
    }
    return getTotalTokens(b) - getTotalTokens(a);
  });
  return list.slice(0, Math.max(1, Number(limit) || 5));
}

/**
 * Derive up to 4 clickable cost & efficiency diagnostic insights from view model.
 */
export function computeDiagnosticInsights(vm, uiState = {}, zh = true) {
  const insights = [];
  const cur = uiState.currency || 'USD';
  const rate = uiState.usdToCnyRate || 7.25;

  const flatSessions = [];
  for (const s of vm?.sessions || []) {
    flatSessions.push(s);
    for (const ch of s.children || []) flatSessions.push(ch);
  }

  const lowCacheSessions = flatSessions.filter((s) => {
    const r = calcCacheRate(s);
    return r !== null && r < 80 && Number(s.cost || 0) >= 0.05;
  });
  if (lowCacheSessions.length > 0) {
    const lowCost = lowCacheSessions.reduce((sum, s) => sum + Number(s.cost || 0), 0);
    insights.push({
      id: 'low-cache',
      level: 'warn',
      title: zh ? `${lowCacheSessions.length} 个低缓存会话 (<80%)` : `${lowCacheSessions.length} low-cache sessions (<80%)`,
      detail: zh
        ? `合计 ${formatCurrency(lowCost, cur, rate)}，点击一键排查高损耗对话`
        : `${formatCurrency(lowCost, cur, rate)} combined spend — click to inspect`,
      actionType: 'lowCacheOnly',
      actionValue: true
    });
  }

  if (vm?.sessions?.length >= 3 && Number(vm?.totals?.cost || 0) > 0) {
    const sortedByCost = [...vm.sessions].sort((a, b) => Number(b.cost || 0) - Number(a.cost || 0));
    const top3 = sortedByCost.slice(0, 3);
    const top3Cost = top3.reduce((sum, s) => sum + Number(s.cost || 0), 0);
    const sessTotalCost = sortedByCost.reduce((sum, s) => sum + Number(s.cost || 0), 0);
    if (sessTotalCost > 0) {
      const share = Math.round((top3Cost / sessTotalCost) * 100);
      const top1Title = String(top3[0].title || '').slice(0, 22);
      insights.push({
        id: 'concentration',
        level: share >= 60 ? 'warn' : 'info',
        title: zh ? `Top 3 会话占 ${share}% 费用` : `Top 3 sessions = ${share}% of spend`,
        detail: zh
          ? `最高「${top1Title}」${formatCurrency(top3[0].cost, cur, rate)} · 点击按费用排序`
          : `Top: "${top1Title}" (${formatCurrency(top3[0].cost, cur, rate)})`,
        actionType: 'sort',
        actionValue: 'cost'
      });
    }
  }

  if (vm?.models?.length > 0 && Number(vm?.totalTokens || 0) > 0) {
    const m0 = vm.models[0];
    const totalM = vm.models.reduce((sum, m) => sum + getMetricValue(m, uiState.metric || 'cost'), 0) || 1;
    const share = Math.round((getMetricValue(m0, uiState.metric || 'cost') / totalM) * 100);
    const per1M = (Number(vm.totals.cost || 0) / Number(vm.totalTokens)) * 1_000_000;
    insights.push({
      id: 'top-model',
      level: 'info',
      title: zh ? `主力模型 ${m0.key} (${share}%)` : `Top model ${m0.key} (${share}%)`,
      detail: zh
        ? `综合均价 ${formatCurrency(per1M, cur, rate)} / 1M tok · 点击筛选此模型`
        : `Blended ${formatCurrency(per1M, cur, rate)} / 1M tok — click to filter`,
      actionType: 'filterModel',
      actionValue: m0.key
    });
  }

  if (vm?.thinkSharePct !== null && vm?.thinkSharePct >= 20) {
    insights.push({
      id: 'thinking',
      level: 'ok',
      title: zh ? `思考链占输出 ${vm.thinkSharePct.toFixed(1)}%` : `Thinking = ${vm.thinkSharePct.toFixed(1)}% of output`,
      detail: zh
        ? `共消耗 ${formatCompactToken(vm.totals.thTok)} 推理 Token · 点击按输出排序`
        : `${formatCompactToken(vm.totals.thTok)} reasoning tokens — sort by output`,
      actionType: 'sort',
      actionValue: 'outTok'
    });
  } else if (Number(vm?.subagentCount || 0) > 0) {
    insights.push({
      id: 'subagent',
      level: 'ok',
      title: zh ? `子 Agent 协作 ${vm.subagentCount} 条轨迹` : `${vm.subagentCount} subagent traces`,
      detail: zh ? '点击筛选并审查派生子任务开销' : 'Click to filter delegated subagent tasks',
      actionType: 'filterScenario',
      actionValue: 'subagent'
    });
  } else if (Number(vm?.streaks?.currentStreak || 0) >= 2) {
    insights.push({
      id: 'streak',
      level: 'ok',
      title: zh ? `当前连续活跃 ${vm.streaks.currentStreak} 天` : `${vm.streaks.currentStreak}-day active streak`,
      detail: zh
        ? `近半年最长连续 ${vm.streaks.longestStreak} 天 · 活跃 ${vm.streaks.activeDays} 天`
        : `Best streak ${vm.streaks.longestStreak}d · ${vm.streaks.activeDays} active days`,
      actionType: 'filterDate',
      actionValue: vm.streaks.peakDay?.date || ''
    });
  }

  return insights.slice(0, 4);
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
  const f = uiState.filters || {};
  if (f.date) {
    const dFirst = toLocalDateStr(s.firstTs);
    const dLast = s.lastDate || dFirst;
    if (!dFirst || f.date < dFirst || f.date > dLast) return false;
  } else if (s.lastDate && !isDateInRange(s.lastDate, bounds)) {
    // Allow sessions whose time range overlaps bounds
    const startDate = toLocalDateStr(s.firstTs);
    if (!startDate || s.lastDate < bounds.startDate || startDate > bounds.endDate) return false;
  }
  if (uiState.provider && uiState.provider !== 'all' && s.provider !== uiState.provider) return false;
  if (f.projectKey && s.projectKey !== f.projectKey) return false;
  if (f.model && !(Array.isArray(s.models) && s.models.includes(f.model))) return false;
  if (f.pool && s.pool !== f.pool) return false;
  if (f.scenario && !(Array.isArray(s.scenarios) && s.scenarios.includes(f.scenario))) return false;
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

  const sortMode = uiState.sort || DEFAULT_SESSION_SORT;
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
  const heatmapBounds = calcHalfYearBounds(nowMs);
  const todayStr = toLocalDateStr(nowMs);
  const metric = uiState.metric || 'cost';
  const f = uiState.filters || {};
  const totals = createEmptyTotals();
  const dailyMap = new Map();
  const allTimeDailyMap = new Map();
  const dayModelScores = new Map();
  const modelMap = new Map();
  const poolMap = new Map();
  const scenarioMap = new Map();
  const projectMap = new Map();
  const providerMap = new Map();
  const allProviderMap = new Map();

  for (const sc of SCENARIO_ORDER) {
    scenarioMap.set(sc, { key: sc, ...createEmptyTotals() });
  }

  for (const fact of facts) {
    // Unbounded date map (filtered by provider/model/pool/scenario/projectKey) for fixed 6-month heatmap & monthly bars
    const matchNonDate =
      (!uiState.provider || uiState.provider === 'all' || fact.p === uiState.provider) &&
      (!f.model || fact.m === f.model) &&
      (!f.pool || fact.pl === f.pool) &&
      (!f.scenario || fact.sc === f.scenario) &&
      (!f.projectKey || fact.pk === f.projectKey);
    if (matchNonDate && fact.d) {
      let allDay = allTimeDailyMap.get(fact.d);
      if (!allDay) {
        allDay = createEmptyTotals();
        allTimeDailyMap.set(fact.d, allDay);
      }
      addTotals(allDay, fact);

      if (fact.d >= heatmapBounds.startDate && fact.d <= heatmapBounds.endDate) {
        let mScores = dayModelScores.get(fact.d);
        if (!mScores) {
          mScores = new Map();
          dayModelScores.set(fact.d, mScores);
        }
        const mKey = fact.m || 'unknown';
        mScores.set(mKey, (mScores.get(mKey) || 0) + getMetricValue(fact, metric) + Number(fact.calls || 0) * 1e-6);
      }
    }

    // Provider breakdown (ignoring uiState.provider so the provider switcher bar stays complete)
    if (matchesFact(fact, { ...uiState, provider: 'all' }, bounds)) {
      const pKeyAll = fact.p || 'other';
      let pAll = allProviderMap.get(pKeyAll);
      if (!pAll) {
        pAll = { key: pKeyAll, ...createEmptyTotals() };
        allProviderMap.set(pKeyAll, pAll);
      }
      addTotals(pAll, fact);
    }

    // Keep daily bars map within selected range (skipping single-date click filter)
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

  // Distinct active hours per date over the fixed 6-month heatmap window
  const heatmapHoursByDate = new Map();
  for (const hb of hourly) {
    if (!hb?.d || hb.d < heatmapBounds.startDate || hb.d > heatmapBounds.endDate) continue;
    if (uiState.provider && uiState.provider !== 'all' && hb.p !== uiState.provider) continue;
    if (f.projectKey && hb.pk !== f.projectKey) continue;
    if (Number(hb.calls || 0) <= 0) continue;
    let hSet = heatmapHoursByDate.get(hb.d);
    if (!hSet) {
      hSet = new Set();
      heatmapHoursByDate.set(hb.d, hSet);
    }
    hSet.add(hb.h);
  }

  const heatmap = buildHeatmapGrid(allTimeDailyMap, heatmapBounds.startDate, heatmapBounds.endDate, metric, zh);
  const activeHalfYearStats = heatmap.cells.filter((c) => Number(c.totals?.calls || 0) > 0);
  const sortedMetricVals = activeHalfYearStats.map((c) => c.value).sort((a, b) => a - b);
  const sortedCallVals = activeHalfYearStats.map((c) => Number(c.totals.calls || 0)).sort((a, b) => a - b);
  const p90Idx = (arr) => (arr.length ? arr[Math.min(arr.length - 1, Math.floor((arr.length - 1) * 0.9))] : 0);
  const vitalityStats = {
    refMetric: p90Idx(sortedMetricVals) || heatmap.maxValue || 1,
    refCalls: p90Idx(sortedCallVals) || 1,
    avgMetric: activeHalfYearStats.length
      ? activeHalfYearStats.reduce((s, c) => s + c.value, 0) / activeHalfYearStats.length
      : 0
  };

  for (const cell of heatmap.cells) {
    const hrs = heatmapHoursByDate.get(cell.date)?.size || 0;
    const mScores = dayModelScores.get(cell.date);
    const topModel = mScores ? [...mScores.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '' : '';
    cell.activeHours = hrs;
    cell.topModel = topModel;
    cell.vitality = computeDayVitality(cell.totals, hrs, vitalityStats, metric);
  }

  const streaks = computeStreaks(allTimeDailyMap, heatmapBounds.startDate, heatmapBounds.endDate, todayStr, metric);
  const cellByDate = new Map(heatmap.cells.map((c) => [c.date, c]));
  let selectedDate = f.date || null;
  let isDefaultFallback = false;
  if (!selectedDate) {
    isDefaultFallback = true;
    const todayRec = allTimeDailyMap.get(todayStr);
    if (todayRec && todayRec.calls > 0) {
      selectedDate = todayStr;
    } else {
      const latestActive = [...heatmap.cells].reverse().find((c) => Number(c.totals?.calls || 0) > 0);
      selectedDate = latestActive?.date || todayStr;
    }
  }
  const matchedCell = cellByDate.get(selectedDate) || null;
  const selTotals = matchedCell?.totals || allTimeDailyMap.get(selectedDate) || createEmptyTotals();
  const selHours = matchedCell?.activeHours ?? (heatmapHoursByDate.get(selectedDate)?.size || 0);
  const selVitality = matchedCell?.vitality || computeDayVitality(selTotals, selHours, vitalityStats, metric);
  const selectedDayDetail = {
    date: selectedDate,
    isFiltered: Boolean(f.date),
    isToday: selectedDate === todayStr,
    isFallbackLatest: isDefaultFallback && selectedDate !== todayStr,
    totals: selTotals,
    totalTokens: getTotalTokens(selTotals),
    cacheRatePct: calcCacheRate(selTotals),
    activeHours: selHours,
    topModel: matchedCell?.topModel || '',
    vitality: selVitality
  };

  // Period-over-period comparison deltas (when not filtered to a single day and range < 365)
  let deltas = null;
  if (!f.date && Number(uiState.rangeDays) < 365) {
    const spanDays = Math.max(1, Number(uiState.rangeDays || 30));
    const prevEndMs = parseLocalDateMs(bounds.startDate) - 86400_000;
    const prevStartMs = prevEndMs - (spanDays - 1) * 86400_000;
    const prevBounds = { startDate: toLocalDateStr(prevStartMs), endDate: toLocalDateStr(prevEndMs) };
    const prevTotals = createEmptyTotals();
    for (const fact of facts) {
      if (matchesFact(fact, uiState, prevBounds, { skipDateFilter: true })) {
        addTotals(prevTotals, fact);
      }
    }
    if (prevTotals.calls > 0) {
      const curTok = getTotalTokens(totals);
      const prevTok = getTotalTokens(prevTotals);
      const curCache = calcCacheRate(totals);
      const prevCache = calcCacheRate(prevTotals);
      deltas = {
        costPct: prevTotals.cost > 0 ? ((totals.cost - prevTotals.cost) / prevTotals.cost) * 100 : null,
        tokensPct: prevTok > 0 ? ((curTok - prevTok) / prevTok) * 100 : null,
        callsPct: prevTotals.calls > 0 ? ((totals.calls - prevTotals.calls) / prevTotals.calls) * 100 : null,
        cacheDiffPp: curCache !== null && prevCache !== null ? curCache - prevCache : null
      };
    }
  }

  // Daily trend bars (14d | 30d | monthly)
  const trendMode = uiState.trendMode || '14d';
  let dailyBars = [];
  let dailyBarMax = 0;
  if (trendMode === 'monthly') {
    const mRes = computeMonthlySummary(allTimeDailyMap, metric);
    dailyBars = mRes.bars;
    dailyBarMax = mRes.maxValue;
  } else {
    const barDays =
      trendMode === '30d'
        ? 30
        : uiState.rangeDays <= 7
          ? 7
          : uiState.rangeDays === 1
            ? 1
            : 14;
    const barStartObj = new Date(parseLocalDateMs(bounds.endDate));
    barStartObj.setDate(barStartObj.getDate() - (barDays - 1));
    for (let i = 0; i < barDays; i++) {
      const dStr = toLocalDateStr(barStartObj.getTime());
      const t = allTimeDailyMap.get(dStr) || dailyMap.get(dStr) || createEmptyTotals();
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
  }

  // 24-hour distribution + 7x24 weekday matrix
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
  for (const hb of hourly) {
    if (f.date) {
      if (hb.d !== f.date) continue;
    } else if (!isDateInRange(hb.d, bounds)) {
      continue;
    }
    if (uiState.provider && uiState.provider !== 'all' && hb.p !== uiState.provider) continue;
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
  const weekdayHourMatrix = buildWeekdayHourMatrix(hourly, uiState, bounds, metric);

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
    if (f.date) return d === f.date && t.calls > 0;
    if (!isDateInRange(d, bounds)) return false;
    return t.calls > 0;
  }).length;

  const avgTtftSec = totals.ttftN > 0 ? totals.ttftSum / totals.ttftN : null;
  const avgTps = totals.streamSecSum > 0.1 && totals.streamOutSum > 0 ? totals.streamOutSum / totals.streamSecSum : null;
  const thinkDenom = totals.thTok + totals.rsTok;
  const thinkSharePct = thinkDenom > 0 ? (totals.thTok / thinkDenom) * 100 : null;
  const cacheRatePct = calcCacheRate(totals);

  const calendarSpanDays =
    Number(uiState.rangeDays) >= 365
      ? Math.max(1, Math.round((parseLocalDateMs(bounds.endDate) - parseLocalDateMs(bounds.startDate)) / 86400_000) + 1)
      : Math.max(1, Number(uiState.rangeDays || 30));
  const projectedMonthlyCostUsd = totals.cost > 0 ? (totals.cost / calendarSpanDays) * 30 : 0;

  const forecasts = computeQuotaBurnForecasts(liveAccounts, payload?.recentBurn || {}, nowMs);
  const quotaAccounts = (Array.isArray(liveAccounts) ? liveAccounts : [])
    .filter((account) => Array.isArray(account?.windows) && account.windows.length > 0);
  const subscribedProviders = new Set(quotaAccounts.map((account) => account.driver));
  const rawBlocks = Array.isArray(payload?.blocks) ? payload.blocks : [];
  const blocks = rawBlocks.filter((b) => {
    if (!b || !subscribedProviders.has(b.provider)) return false;
    if (uiState.provider && uiState.provider !== 'all' && b.provider !== uiState.provider) return false;
    if (f.date && b.date !== f.date) return false;
    return true;
  });
  const activeBlocks = blocks.filter(({ startMs, endMs }) => startMs <= nowMs && nowMs < endMs);
  const activeProviders = new Set(activeBlocks.map(({ provider }) => provider));
  const requestWindows = {
    active: activeBlocks,
    ended: blocks.filter(({ endMs }) => endMs <= nowMs),
    quotaOnly: (!f.date || f.date === todayStr)
      ? quotaAccounts
          .flatMap((account) => {
            if (activeProviders.has(account.driver)) return [];
            if (uiState.provider && uiState.provider !== 'all' && account.driver !== uiState.provider) return [];
            const windows = account.windows.filter((window) => window?.span === '5h');
            return windows.length ? [{ name: account.displayName || account.driver, windows }] : [];
          })
      : []
  };

  const sessionsPagination = paginateItems(filteredSessions, uiState.sessionsPage || 1, uiState.sessionsPageSize || 10);
  const sessionTokenList = filteredSessions.map((s) => getTotalTokens(s));
  const medianSessionTokens = Math.round(computeQuantile(sessionTokenList, 0.5));
  const p90SessionTokens = Math.round(computeQuantile(sessionTokenList, 0.9));
  let totalActiveDurationMs = 0;
  for (const s of filteredSessions) {
    totalActiveDurationMs += Number(s.activeDurationMs || 0);
    for (const ch of s.children || []) {
      totalActiveDurationMs += Number(ch.activeDurationMs || 0);
    }
  }
  const topSessions = computeTopSessions(filteredSessions, uiState.topSessionsMode || 'tokens', 5);
  const sessionShape = computeSessionShapeHistogram(filteredSessions, uiState.shapeMode || 'messages', zh);
  const toolUsage = computeToolAndSkillUsage(filteredSessions);
  const contextStats = computeContextAnalytics(filteredSessions);

  const vm = {
    bounds,
    heatmapBounds,
    metric,
    totals,
    totalTokens: getTotalTokens(totals),
    billableTokens: getBillableTokens(totals),
    cacheRatePct,
    activeDaysCount,
    avgDailyCostUsd: activeDaysCount > 0 ? totals.cost / activeDaysCount : 0,
    avgDailyTokens: activeDaysCount > 0 ? getTotalTokens(totals) / activeDaysCount : 0,
    projectedMonthlyCostUsd,
    deltas,
    avgTtftSec,
    avgTps,
    thinkSharePct,
    sessionCount,
    subagentCount,
    medianSessionTokens,
    p90SessionTokens,
    totalActiveDurationMs,
    topSessions,
    sessionShape,
    toolUsage,
    contextStats,
    heatmap,
    streaks,
    selectedDayDetail,
    dailyBars,
    dailyBarMax,
    trendMode,
    hourlyBuckets,
    hourlyMax,
    weekdayHourMatrix,
    models,
    pools,
    scenarios,
    projects,
    providers: [...providerMap.values()].sort(sortDesc),
    providerBreakdown: [...allProviderMap.values()].sort(sortDesc),
    sessions: filteredSessions,
    sessionsPagination,
    blocks,
    requestWindows,
    forecasts
  };
  vm.insights = computeDiagnosticInsights(vm, uiState, zh);
  return vm;
}

export function formatMarkdownSummary(viewModel, uiState = {}, zh = true) {
  const cur = uiState.currency || 'USD';
  const rate = uiState.usdToCnyRate || 7.25;
  const tt = viewModel?.totals || createEmptyTotals();
  const rangeTxt = uiState.filters?.date
    ? uiState.filters.date
    : `${viewModel?.bounds?.startDate || ''} ~ ${viewModel?.bounds?.endDate || ''}`;
  const lines = [];
  if (zh) {
    lines.push(`### T3 Code Token 统计摘要 (${rangeTxt})`);
    lines.push(`- **API 等效费用**：${formatCurrency(tt.cost, cur, rate)}（缓存累计节省 ${formatCurrency(tt.save, cur, rate)}）`);
    lines.push(`- **Token 总消耗**：${formatCompactToken(viewModel.totalTokens)}（新输入 ${formatCompactToken(tt.inTok)} · 缓存读 ${formatCompactToken(tt.crTok)} · 输出 ${formatCompactToken(tt.outTok)}）`);
    lines.push(`- **缓存命中率**：${viewModel.cacheRatePct !== null ? `${viewModel.cacheRatePct.toFixed(1)}%` : '--'} · **调用 / 会话**：${tt.calls} 次 / ${viewModel.sessionCount} 会话`);
    if (viewModel.streaks) {
      lines.push(`- **近半年活跃**：当前连续 ${viewModel.streaks.currentStreak} 天（最长 ${viewModel.streaks.longestStreak} 天，累计 ${viewModel.streaks.activeDays} 天）`);
    }
    if (viewModel.models?.length) {
      lines.push(`- **主力模型 Top 3**：${viewModel.models.slice(0, 3).map((m) => `${m.key} (${formatCurrency(m.cost, cur, rate)})`).join(' / ')}`);
    }
    if (viewModel.projects?.length) {
      lines.push(`- **项目消耗 Top 3**：${viewModel.projects.slice(0, 3).map((p) => `${p.name} (${formatCurrency(p.cost, cur, rate)})`).join(' / ')}`);
    }
  } else {
    lines.push(`### T3 Code Token Usage Summary (${rangeTxt})`);
    lines.push(`- **API-Equivalent Cost**: ${formatCurrency(tt.cost, cur, rate)} (Cache saved ${formatCurrency(tt.save, cur, rate)})`);
    lines.push(`- **Total Tokens**: ${formatCompactToken(viewModel.totalTokens)} (Input ${formatCompactToken(tt.inTok)} · Cache Read ${formatCompactToken(tt.crTok)} · Output ${formatCompactToken(tt.outTok)})`);
    lines.push(`- **Cache Hit Rate**: ${viewModel.cacheRatePct !== null ? `${viewModel.cacheRatePct.toFixed(1)}%` : '--'} · **Calls / Sessions**: ${tt.calls} / ${viewModel.sessionCount}`);
    if (viewModel.streaks) {
      lines.push(`- **6-Month Activity**: ${viewModel.streaks.currentStreak}d current streak (${viewModel.streaks.longestStreak}d best, ${viewModel.streaks.activeDays} active days)`);
    }
    if (viewModel.models?.length) {
      lines.push(`- **Top Models**: ${viewModel.models.slice(0, 3).map((m) => `${m.key} (${formatCurrency(m.cost, cur, rate)})`).join(' / ')}`);
    }
    if (viewModel.projects?.length) {
      lines.push(`- **Top Projects**: ${viewModel.projects.slice(0, 3).map((p) => `${p.name} (${formatCurrency(p.cost, cur, rate)})`).join(' / ')}`);
    }
  }
  return lines.join('\n');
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
