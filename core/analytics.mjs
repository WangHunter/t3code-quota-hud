import fs from 'node:fs';
import path from 'node:path';
import { createEmptyTotals, toLocalDateStr } from './analytics-logic.mjs';
import { isFreeCodexReview, readCodexReviewBilling } from './codex-review-billing.mjs';
import { getMagpieUsagePath, loadMagpiePricingIndex, resolveMagpiePricing } from './magpie-pricing.mjs';
import {
  computeRelayBillingDirSig,
  loadRelayBillingIndex,
  resolveRelayBilling
} from './relay-billing.mjs';
import {
  getAntigravityConversationDirs,
  getPluginAnalyticsCachePath,
  getPluginBillingDir,
  getT3ModelRatesPath,
  getT3SettingsPath,
  getT3StateDbPath,
  getT3UsageScanCachePath
} from './paths.mjs';
import {
  decodeUtf8,
  getProtoAllFields,
  getProtoField,
  parsePackedVarints,
  parseProtoAll,
  protoFieldToStr
} from './proto.mjs';

let DatabaseSync = null;
try {
  const sqliteMod = await import('node:sqlite');
  if (typeof sqliteMod?.DatabaseSync === 'function') {
    DatabaseSync = sqliteMod.DatabaseSync;
  }
} catch {
  DatabaseSync = null;
}

const ANALYTICS_INDEX_VERSION = 6;
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const BUILTIN_SLASH_CMDS = new Set(['model', 'effort', 'clear', 'help', 'status', 'exit', 'quit']);
const KNOWN_VENDOR_SLASH_RE = /^(openai|anthropic|google|gemini|xai)\//i;
const KNOWN_VENDOR_DOT_RE = /^(openai|anthropic)\./i;

const MODEL_SLUG_LABELS = {
  'gemini-3-pro': 'Gemini 3 Pro',
  'gemini-3-pro-high': 'Gemini 3 Pro (High)',
  'gemini-3-pro-low': 'Gemini 3 Pro (Low)',
  'gemini-3-flash': 'Gemini 3 Flash',
  'gemini-2.5-flash': 'Gemini 2.5 Flash',
  'gemini-2.5-pro': 'Gemini 2.5 Pro',
  'claude-sonnet-4-5': 'Claude Sonnet 4.5',
  'claude-sonnet-4-6': 'Claude Sonnet 4.6',
  'claude-opus-4-5-thinking': 'Claude Opus 4.5',
  'claude-opus-4-6-thinking': 'Claude Opus 4.6',
  'gpt-oss-120b': 'GPT-OSS 120B'
};

const AG_ORCHESTRATOR_RATE_MODELS = new Map([
  ['orchestrator (neon)', 'gemini/gemini-4-neon'],
  ['orchestrator (carbon)', 'gemini/gemini-4-carbon'],
  ['orchestrator (argon)', 'gemini/gemini-4-argon'],
  ['gemini 4 hydrogen (orchestrator)', 'gemini/gemini-4-hydrogen']
]);

const STANDARD_RATE_FALLBACKS = new Map([
  ['gemini-4-hydrogen', { inPerTok: 1.5e-6, outPerTok: 7.5e-6, crPerTok: 7.5e-8, cwPerTok: 0 }],
  ['gemini-4-neon', { inPerTok: 3e-6, outPerTok: 15e-6, crPerTok: 1.5e-7, cwPerTok: 0 }],
  ['gemini-4-carbon', { inPerTok: 2e-6, outPerTok: 1e-5, crPerTok: 1e-7, cwPerTok: 0 }],
  ['gemini-4-argon', { inPerTok: 2e-6, outPerTok: 1e-5, crPerTok: 1e-7, cwPerTok: 0 }],
  ['gpt-6.2-sol', { inPerTok: 2e-6, outPerTok: 1e-5, crPerTok: 1e-7, cwPerTok: 2.5e-6 }]
]);

let ratesCache = { path: '', sig: '', index: null };
let diskIndexMemory = null;
let scanFileMemory = { path: '', sig: '', doc: null };
let snapshotMemoryCache = { key: '', payload: null };

function getFileSig(filePath, withWal = false) {
  try {
    const st = fs.statSync(filePath);
    let sig = `${st.size}:${Math.floor(st.mtimeMs)}`;
    if (withWal) {
      try {
        const wst = fs.statSync(`${filePath}-wal`);
        sig += `|wal:${wst.size}:${Math.floor(wst.mtimeMs)}`;
      } catch {
        // ignore absent wal sidecar
      }
    }
    return sig;
  } catch {
    return '';
  }
}

function withReadOnlyDb(dbPath, fn) {
  if (!DatabaseSync || !dbPath || !fs.existsSync(dbPath)) return null;
  const db = new DatabaseSync(dbPath, { readOnly: true, timeout: 250 });
  try {
    return fn(db);
  } finally {
    try {
      db.close();
    } catch {
      // ignore close error
    }
  }
}

function safeJsonParse(str, fallback = null) {
  if (!str || typeof str !== 'string') return fallback;
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

export function normalizeSlashPath(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  if (s.startsWith('file://')) {
    try {
      s = decodeURIComponent(s.slice(7));
    } catch {
      s = s.slice(7);
    }
  }
  s = s.replace(/\\/g, '/');
  if (/^\/[A-Za-z]:\//.test(s)) s = s.slice(1);
  return s.replace(/\/+$/, '');
}

export function isTempWorkspacePath(normPath) {
  if (!normPath) return false;
  const lower = normPath.toLowerCase();
  return (
    lower === '/tmp' ||
    lower.startsWith('/tmp/') ||
    lower.includes('/appdata/local/temp') ||
    lower.includes('/windows/temp') ||
    lower.startsWith('/var/folders/')
  );
}

export function normalizeProjectInfo(rawPathOrUri, fallbackTitle = '') {
  const norm = normalizeSlashPath(rawPathOrUri);
  if (norm) {
    if (isTempWorkspacePath(norm)) {
      return { projectKey: '__temp__', projectName: 'Temp', projectPath: norm };
    }
    const base = path.posix.basename(norm) || fallbackTitle || norm;
    return {
      projectKey: norm.toLowerCase(),
      projectName: fallbackTitle || base,
      projectPath: norm
    };
  }
  if (fallbackTitle && String(fallbackTitle).trim()) {
    const clean = String(fallbackTitle).trim();
    return {
      projectKey: `title:${clean.toLowerCase()}`,
      projectName: clean,
      projectPath: ''
    };
  }
  return { projectKey: '__unassigned__', projectName: 'Unassigned', projectPath: '' };
}

function parseRateTier(raw, suffix = '') {
  if (!raw || typeof raw !== 'object') return null;
  const inRaw = raw[`input_cost_per_token${suffix}`];
  const outRaw = raw[`output_cost_per_token${suffix}`];
  const hasIn = inRaw !== null && inRaw !== undefined && Number.isFinite(Number(inRaw));
  const hasOut = outRaw !== null && outRaw !== undefined && Number.isFinite(Number(outRaw));
  if (!hasIn && !hasOut) return null;
  const safeIn = hasIn && Number(inRaw) >= 0 ? Number(inRaw) : 0;
  const safeOut = hasOut && Number(outRaw) >= 0 ? Number(outRaw) : 0;
  const crRaw = raw[`cache_read_input_token_cost${suffix}`];
  const cwRaw = raw[`cache_creation_input_token_cost${suffix}`];
  const hasCr = crRaw !== null && crRaw !== undefined && Number.isFinite(Number(crRaw));
  const hasCw = cwRaw !== null && cwRaw !== undefined && Number.isFinite(Number(cwRaw));
  return {
    inPerTok: safeIn,
    outPerTok: safeOut,
    crPerTok: hasCr && Number(crRaw) >= 0 ? Number(crRaw) : safeIn * 0.1,
    cwPerTok: hasCw && Number(cwRaw) >= 0 ? Number(cwRaw) : 0
  };
}

function normalizeRateEntry(raw) {
  const base = parseRateTier(raw, '');
  if (!base) return null;
  return {
    ...base,
    priority: parseRateTier(raw, '_priority'),
    above200k: parseRateTier(raw, '_above_200k_tokens'),
    above200kPriority: parseRateTier(raw, '_above_200k_tokens_priority'),
    above272k: parseRateTier(raw, '_above_272k_tokens'),
    above272kPriority: parseRateTier(raw, '_above_272k_tokens_priority')
  };
}

function normalizeOverrideEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const inM = Number(raw.inputCostPerMillionTokens);
  const outM = Number(raw.outputCostPerMillionTokens);
  if (!Number.isFinite(inM) && !Number.isFinite(outM)) return null;
  const inPerTok = Number.isFinite(inM) && inM >= 0 ? inM / 1e6 : 0;
  const outPerTok = Number.isFinite(outM) && outM >= 0 ? outM / 1e6 : 0;
  const crRaw = raw.cacheReadCostPerMillionTokens;
  const cwRaw = raw.cacheWriteCostPerMillionTokens;
  const hasCr = crRaw !== null && crRaw !== undefined && Number.isFinite(Number(crRaw));
  const hasCw = cwRaw !== null && cwRaw !== undefined && Number.isFinite(Number(cwRaw));
  return {
    inPerTok,
    outPerTok,
    crPerTok: hasCr && Number(crRaw) >= 0 ? Number(crRaw) / 1e6 : inPerTok * 0.1,
    cwPerTok: hasCw && Number(cwRaw) >= 0 ? Number(cwRaw) / 1e6 : 0
  };
}

export function buildModelRatesIndex(rawDoc, userSettings = null) {
  const doc = rawDoc?.document && typeof rawDoc.document === 'object' ? rawDoc.document : rawDoc || {};
  const exactMap = new Map();
  const tailMap = new Map();
  const overridesMap = new Map();
  const aliasesMap = new Map();

  for (const [key, val] of Object.entries(doc)) {
    if (!key || key === 'sample_spec') continue;
    const rate = normalizeRateEntry(val);
    if (!rate) continue;
    const lower = key.toLowerCase();
    exactMap.set(lower, rate);
    if (KNOWN_VENDOR_SLASH_RE.test(lower)) {
      const tail = lower.replace(KNOWN_VENDOR_SLASH_RE, '');
      if (tail && !tailMap.has(tail)) tailMap.set(tail, rate);
    } else if (KNOWN_VENDOR_DOT_RE.test(lower)) {
      const tail = lower.replace(KNOWN_VENDOR_DOT_RE, '');
      if (tail && !tailMap.has(tail)) tailMap.set(tail, rate);
    }
  }

  if (userSettings && typeof userSettings === 'object') {
    for (const [k, v] of Object.entries(userSettings.usagePriceOverrides || {})) {
      const key = String(k || '').trim().toLowerCase();
      const entry = normalizeOverrideEntry(v);
      if (key && entry) overridesMap.set(key, entry);
    }
    for (const [k, v] of Object.entries(userSettings.usageModelAliases || {})) {
      const src = String(k || '').trim().toLowerCase();
      const dst = String(v || '').trim().toLowerCase();
      if (src && dst && src !== dst) aliasesMap.set(src, dst);
    }
  }

  return { exactMap, tailMap, overridesMap, aliasesMap };
}

export function loadModelRates(customRatesPath = null, customSettingsPath = null) {
  const ratesPath = customRatesPath || getT3ModelRatesPath();
  const settingsPath = customSettingsPath || (customRatesPath ? '' : getT3SettingsPath());
  const sig = `${getFileSig(ratesPath)}||${settingsPath ? getFileSig(settingsPath) : ''}`;
  if (!sig || sig === '||') {
    return { exactMap: new Map(), tailMap: new Map(), overridesMap: new Map(), aliasesMap: new Map() };
  }
  if (ratesCache.path === ratesPath && ratesCache.sig === sig && ratesCache.index) {
    return ratesCache.index;
  }
  let rawDoc = {};
  try {
    if (fs.existsSync(ratesPath)) rawDoc = JSON.parse(fs.readFileSync(ratesPath, 'utf8'));
  } catch {
    rawDoc = {};
  }
  let userSettings = null;
  try {
    if (settingsPath && fs.existsSync(settingsPath)) {
      userSettings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    }
  } catch {
    userSettings = null;
  }
  const index = buildModelRatesIndex(rawDoc, userSettings);
  ratesCache = { path: ratesPath, sig, index };
  return index;
}

function applyAliases(nameLower, aliasesMap) {
  if (!aliasesMap || aliasesMap.size === 0) return nameLower;
  let cur = nameLower;
  const visited = new Set([cur]);
  for (let i = 0; i < 4; i++) {
    const next = aliasesMap.get(cur);
    if (!next || visited.has(next)) break;
    visited.add(next);
    cur = next;
  }
  return cur;
}

export function resolveModelRate(modelName, rateModelName, ratesIndex) {
  const aliasesMap = ratesIndex?.aliasesMap;
  const overridesMap = ratesIndex?.overridesMap;
  const exactMap = ratesIndex?.exactMap;
  const tailMap = ratesIndex?.tailMap;

  const lookupExact = (key) => {
    if (!key) return null;
    if (overridesMap?.has(key)) return { rate: overridesMap.get(key), fallback: false };
    if (exactMap?.has(key)) return { rate: exactMap.get(key), fallback: false };
    return null;
  };

  const bareCandidates = [];
  for (const raw of [rateModelName, modelName]) {
    if (!raw || typeof raw !== 'string') continue;
    const origLower = raw.trim().toLowerCase();
    if (!origLower) continue;
    const aliased = applyAliases(origLower, aliasesMap);

    // 1. Exact check on override/official rates before touching prefixes
    const directHit = lookupExact(aliased) || (aliased !== origLower ? lookupExact(origLower) : null);
    if (directHit) return directHit;

    // 2. If name contains '/', only known vendor prefixes may strip to standard base name.
    //    Relay aliases are resolved separately against usage records.
    for (const candidate of aliased !== origLower ? [aliased, origLower] : [origLower]) {
      if (candidate.includes('/')) {
        if (KNOWN_VENDOR_SLASH_RE.test(candidate)) {
          bareCandidates.push(candidate.replace(KNOWN_VENDOR_SLASH_RE, ''));
        }
      } else {
        bareCandidates.push(candidate);
      }
    }
  }

  const expanded = [];
  for (const c of bareCandidates) {
    if (!c) continue;
    expanded.push(c);
    const stripped = c
      .replace(/\s*\((high|medium|low|extra|thinking)\)$/i, '')
      .replace(/-(thinking|high|medium|low|xhigh|max|n)$/i, '')
      .trim()
      .replace(/\s+/g, '-');
    if (stripped && stripped !== c) expanded.push(stripped);
  }

  for (const c of expanded) {
    const exactHit = lookupExact(c);
    if (exactHit) return exactHit;
    if (tailMap?.has(c)) return { rate: tailMap.get(c), fallback: false };
  }

  const fallbackKey = expanded.find((candidate) => STANDARD_RATE_FALLBACKS.has(candidate));
  return { rate: STANDARD_RATE_FALLBACKS.get(fallbackKey) || null, fallback: true };
}

function resolveAntigravityRate(call, ratesIndex) {
  const model = call.model.toLowerCase().trim();
  const orchestratorModel = AG_ORCHESTRATOR_RATE_MODELS.get(model);
  if (orchestratorModel) return resolveModelRate(orchestratorModel, '', ratesIndex).rate;

  const slug = call.rateKey?.toLowerCase().trim();
  const publicGemini = slug?.match(/^gemini-4-(?:hydrogen|neon|carbon|argon)(?=-(?:low|medium|high|xhigh)$|$)/)?.[0];
  return resolveModelRate(call.model, publicGemini ? `gemini/${publicGemini}` : call.rateKey, ratesIndex).rate;
}

export function selectRateTierForCall(rate, tokens, options = {}) {
  if (!rate || typeof rate !== 'object') return null;
  const inTok = Math.max(0, Number(tokens?.inTok || 0));
  const crTok = Math.max(0, Number(tokens?.crTok || 0));
  const cwTok = Math.max(0, Number(tokens?.cwTok || 0));
  const promptTok = inTok + crTok + cwTok;
  const speed = options?.speed;
  const isFast = speed === 1 || speed === true || speed === 'fast' || speed === 'priority';

  if (promptTok > 272_000 && (rate.above272k || rate.above272kPriority)) {
    return (isFast && rate.above272kPriority) || rate.above272k || rate;
  }
  if (promptTok > 200_000 && (rate.above200k || rate.above200kPriority)) {
    return (isFast && rate.above200kPriority) || rate.above200k || rate;
  }
  if (isFast && rate.priority) {
    return rate.priority;
  }
  return rate;
}

export function computeCallCostAndSavings(tokens, rate, reportedCostUsd = null, options = {}) {
  const inTok = Math.max(0, Number(tokens?.inTok || 0));
  const crTok = Math.max(0, Number(tokens?.crTok || 0));
  const cwTok = Math.max(0, Number(tokens?.cwTok || 0));
  const outTok = Math.max(0, Number(tokens?.outTok || 0));
  const speed = options?.speed;
  const isFast = speed === 1 || speed === true || speed === 'fast' || speed === 'priority';

  const reported = reportedCostUsd == null ? NaN : Number(reportedCostUsd);
  const hasReported = Number.isFinite(reported) && reported >= 0;
  const tier = selectRateTierForCall(rate, { inTok, crTok, cwTok }, { speed });

  if (!tier) {
    return {
      costUsd: hasReported ? reported : 0,
      saveUsd: 0,
      unpriced: hasReported ? 0 : Math.max(1, Number(tokens?.calls || 1)),
      isFast,
      breakdown: { inCost: 0, crCost: 0, cwCost: 0, outCost: 0 }
    };
  }

  const inCost = inTok * tier.inPerTok;
  const crCost = crTok * tier.crPerTok;
  const cwCost = cwTok * tier.cwPerTok;
  const outCost = outTok * tier.outPerTok;
  const calcCost = inCost + crCost + cwCost + outCost;
  const saveUsd = crTok * Math.max(0, tier.inPerTok - tier.crPerTok);
  const scale = hasReported && calcCost > 0 ? reported / calcCost : 1;

  return {
    costUsd: hasReported ? reported : calcCost,
    saveUsd: hasReported && reported === 0 ? 0 : saveUsd,
    unpriced: 0,
    isFast,
    breakdown: {
      inCost: inCost * scale,
      crCost: crCost * scale,
      cwCost: cwCost * scale,
      outCost: outCost * scale
    }
  };
}

export function computeWeightedTokens(tokens) {
  const inTok = Math.max(0, Number(tokens?.inTok || 0));
  const crTok = Math.max(0, Number(tokens?.crTok || 0));
  const cwTok = Math.max(0, Number(tokens?.cwTok || 0));
  const outTok = Math.max(0, Number(tokens?.outTok || 0));
  return inTok + cwTok * 1.25 + crTok * 0.1 + outTok * 5;
}

/**
 * Load read-only thread and project metadata from T3 Code statev2.sqlite.
 */
export function loadT3ThreadMetadataIndex(customStateDbPath = null) {
  const dbPath = customStateDbPath || getT3StateDbPath();
  const byNativeId = new Map();
  const byThreadId = new Map();
  const projectsById = new Map();

  if (!DatabaseSync || !fs.existsSync(dbPath)) {
    return { byNativeId, byThreadId, projectsById };
  }

  try {
    withReadOnlyDb(dbPath, (db) => {
      try {
        const projRows = db.prepare('SELECT project_id, title, workspace_root FROM projection_projects').all();
        for (const pr of projRows) {
          const info = normalizeProjectInfo(pr.workspace_root, pr.title);
          projectsById.set(pr.project_id, info);
        }
      } catch {
        // ignore missing table
      }

      const registerThread = (row) => {
        if (!row?.thread_id) return;
        const prev = byThreadId.get(row.thread_id);
        const proj = row.project_id ? projectsById.get(row.project_id) : null;
        const meta = {
          threadId: row.thread_id,
          title: String(row.title || '').trim() || prev?.title || '',
          projectKey: proj?.projectKey || prev?.projectKey || '__unassigned__',
          projectName: proj?.projectName || prev?.projectName || 'Unassigned',
          provider: row.default_provider || row.provider || prev?.provider || '',
          isDeleted: Boolean(row.deleted_at) || Boolean(prev?.isDeleted)
        };
        byThreadId.set(row.thread_id, meta);

        const uuidMatch = String(row.thread_id).match(UUID_RE);
        if (uuidMatch) {
          byNativeId.set(uuidMatch[0], meta);
        }
        const activePt = String(row.active_provider_thread_id || '');
        const activeUuid = activePt.match(UUID_RE)?.[0];
        if (activeUuid) {
          byNativeId.set(activeUuid, meta);
        }
      };

      for (const table of ['orchestration_v2_projection_threads', 'projection_threads']) {
        try {
          const colsInfo = db.prepare(`PRAGMA table_info(${table})`).all();
          if (!colsInfo || colsInfo.length === 0) continue;
          const colNames = new Set(colsInfo.map((c) => c.name));
          const selectCols = ['thread_id', 'project_id', 'title'];
          for (const opt of ['default_provider', 'active_provider_thread_id', 'deleted_at']) {
            if (colNames.has(opt)) selectCols.push(opt);
          }
          const rows = db.prepare(`SELECT ${selectCols.join(', ')} FROM ${table}`).all();
          for (const r of rows) registerThread(r);
        } catch {
          // table may not exist
        }
      }

      const linkNative = (threadId, rawId, payloadJson = null) => {
        if (!threadId) return;
        const threadMeta = byThreadId.get(threadId);
        if (!threadMeta) return;
        const payload = safeJsonParse(payloadJson, null);
        const candidates = [
          rawId,
          payload?.nativeThreadRef?.nativeId,
          payload?.providerSessionId
        ];
        for (const c of candidates) {
          if (!c) continue;
          const str = String(c).trim();
          if (str && !byNativeId.has(str)) byNativeId.set(str, threadMeta);
          const m = str.match(UUID_RE)?.[0];
          if (m && !byNativeId.has(m)) byNativeId.set(m, threadMeta);
        }
      };

      try {
        const ptRows = db
          .prepare('SELECT provider_thread_id, thread_id, provider_session_id, payload_json FROM orchestration_v2_projection_provider_threads')
          .all();
        for (const r of ptRows) {
          linkNative(r.thread_id, r.provider_thread_id, r.payload_json);
          linkNative(r.thread_id, r.provider_session_id, null);
        }
      } catch {
        // ignore missing table
      }

      try {
        const psRows = db
          .prepare('SELECT thread_id, provider_session_id, provider_thread_id FROM projection_thread_sessions')
          .all();
        for (const r of psRows) {
          linkNative(r.thread_id, r.provider_thread_id, null);
          linkNative(r.thread_id, r.provider_session_id, null);
        }
      } catch {
        // ignore missing table
      }
    });
  } catch {
    // ignore read error
  }

  return { byNativeId, byThreadId, projectsById };
}

/**
 * Sum active coding duration across call timestamps, capping idle gaps > 10 minutes to 60s.
 */
export function computeActiveDurationMs(tsList = []) {
  if (!Array.isArray(tsList) || tsList.length === 0) return 0;
  const sorted = tsList.filter((n) => Number.isFinite(n) && n > 0).sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return 60_000;
  const MAX_IDLE_GAP_MS = 10 * 60_000;
  let total = 60_000;
  for (let i = 1; i < sorted.length; i++) {
    const gap = sorted[i] - sorted[i - 1];
    if (gap > 0 && gap <= MAX_IDLE_GAP_MS) {
      total += gap;
    } else if (gap > MAX_IDLE_GAP_MS) {
      total += 60_000;
    }
  }
  return total;
}

function addCountToMapObj(obj, key, delta = 1) {
  if (!key) return;
  obj[key] = (obj[key] || 0) + delta;
}

/**
 * Aggregate tool calls, skill invocations, and message counts per threadId from T3 statev2.sqlite.
 */
export function loadT3TurnActivityIndex(customStateDbPath = null) {
  const dbPath = customStateDbPath || getT3StateDbPath();
  const byThreadId = new Map();
  if (!DatabaseSync || !fs.existsSync(dbPath)) return byThreadId;

  try {
    withReadOnlyDb(dbPath, (db) => {
      const hasTable = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='orchestration_v2_projection_turn_items'")
        .get();
      if (!hasTable) return;

      const rows = db
        .prepare(
          `SELECT thread_id, type, payload_json
           FROM orchestration_v2_projection_turn_items
           WHERE type IN ('command_execution', 'file_change', 'file_search', 'web_search', 'dynamic_tool', 'user_message', 'assistant_message')`
        )
        .all();

      const getBucket = (tid) => {
        let b = byThreadId.get(tid);
        if (!b) {
          b = { messageCount: 0, toolTotal: 0, tools: {}, skills: {} };
          byThreadId.set(tid, b);
        }
        return b;
      };

      for (const r of rows) {
        if (!r?.thread_id || !r?.payload_json) continue;
        const b = getBucket(r.thread_id);
        if (r.type === 'user_message') {
          b.messageCount += 1;
          const obj = safeJsonParse(r.payload_json, null);
          const txt = String(obj?.text || obj?.content || '').trim();
          const sm = txt.match(/^\/([a-z0-9_-]{2,32})\b/i);
          if (sm && !BUILTIN_SLASH_CMDS.has(sm[1].toLowerCase())) {
            addCountToMapObj(b.skills, sm[1].toLowerCase(), 1);
          }
          continue;
        }
        if (r.type === 'assistant_message') {
          b.messageCount += 1;
          continue;
        }
        const obj = safeJsonParse(r.payload_json, null);
        if (!obj) continue;

        if (r.type === 'command_execution') {
          if (obj.title === 'Workspace ready' && obj.input === 'Preparing workspace') continue;
          addCountToMapObj(b.tools, 'exec_command', 1);
          b.toolTotal += 1;
        } else if (r.type === 'file_change' || r.type === 'file_search' || r.type === 'web_search') {
          addCountToMapObj(b.tools, r.type, 1);
          b.toolTotal += 1;
        } else if (r.type === 'dynamic_tool') {
          const rawName = String(obj.toolName || obj.name || obj.title || 'dynamic_tool')
            .replace(/^Run\s+/i, '')
            .trim();
          if (rawName) {
            addCountToMapObj(b.tools, rawName, 1);
            b.toolTotal += 1;
          }
          const inText = obj.input ? JSON.stringify(obj.input) : '';
          const skMatch = inText.match(/skills[\\/]([a-z0-9][a-z0-9_-]{1,48})[\\/]SKILL\.md/i);
          if (skMatch?.[1]) {
            addCountToMapObj(b.skills, skMatch[1], 1);
          }
        }
      }
    });
  } catch {
    // ignore read error on turn items
  }

  return byThreadId;
}

function inspectStepMetadata(metaBuf, isToolStep) {
  let ts = 0;
  let isExitPlan = false;
  let hasMemoryPath = false;
  let toolName = '';
  let skillName = '';
  if (!(metaBuf instanceof Uint8Array) || metaBuf.length === 0) {
    return { ts, isExitPlan, hasMemoryPath, toolName, skillName };
  }
  let toolChecked = !isToolStep;
  for (const fld of parseProtoAll(metaBuf, true)) {
    if (ts === 0 && fld.w === 2 && fld.buf.length >= 2 && fld.buf.length <= 24) {
      const sub = parseProtoAll(fld.buf);
      const sec = getProtoField(sub, 1)?.v;
      if (sec && sec > 1_700_000_000 && sec < 2_000_000_000) ts = sec;
    } else if (!toolChecked && fld.f === 4 && fld.w === 2 && fld.buf.length >= 8) {
      toolChecked = true;
      let tName = '';
      let tArgsText = '';
      for (const tcFld of parseProtoAll(fld.buf, true)) {
        if (tcFld.f === 2 && tcFld.w === 2 && !tcFld.partial) {
          tName = decodeUtf8(tcFld.buf);
        } else if (tcFld.f === 3 && tcFld.w === 2) {
          tArgsText = decodeUtf8(tcFld.buf);
        }
      }
      toolName = String(tName || '').trim();
      if (toolName === 'exit_plan_mode') isExitPlan = true;
      if (tArgsText && /memory\.md/i.test(tArgsText)) hasMemoryPath = true;
      const skMatch = tArgsText ? tArgsText.match(/skills[\\/]([a-z0-9][a-z0-9_-]{1,48})[\\/]SKILL\.md/i) : null;
      if (skMatch?.[1]) skillName = skMatch[1];
    }
    if (ts > 0 && toolChecked) break;
  }
  return { ts, isExitPlan, hasMemoryPath, toolName, skillName };
}

function classifyAgPool({ label = '', slug = '', modelEnum = '', usedClaude = '', apiProvider = 0 } = {}) {
  const combined = `${label} ${slug} ${modelEnum}`.toLowerCase();
  if (combined.includes('argon')) return 'Antigravity · Argon';
  if (combined.includes('claude') || combined.includes('gpt')) return 'Antigravity · Claude/GPT';
  if (combined.includes('gemini') || combined.includes('orchestrator')) return 'Antigravity · Gemini';
  if (apiProvider === 26 || apiProvider === 31 || apiProvider === 32 || String(usedClaude).toLowerCase() === 'true') {
    return 'Antigravity · Claude/GPT';
  }
  return 'Antigravity · Gemini';
}

function normalizeAgModel({ label = '', slug = '', modelEnum = '', enumId = 0 } = {}) {
  const trimmedLabel = String(label || '').trim();
  if (trimmedLabel) return trimmedLabel;
  const trimmedSlug = String(slug || '').trim();
  if (trimmedSlug && MODEL_SLUG_LABELS[trimmedSlug]) return MODEL_SLUG_LABELS[trimmedSlug];
  if (trimmedSlug) return trimmedSlug;
  if (modelEnum) return String(modelEnum).trim();
  return `model-${enumId || 'unknown'}`;
}

function readConversationSummaries(dir) {
  const sumPath = path.join(path.dirname(dir), 'conversation_summaries.db');
  const map = new Map();
  if (!DatabaseSync || !fs.existsSync(sumPath)) return map;
  try {
    withReadOnlyDb(sumPath, (db) => {
      const rows = db
        .prepare(
          `SELECT conversation_id, title, workspace_uris, project_id, source, agent_name,
                  parent_conversation_id, nesting_depth, last_modified_time
           FROM conversation_summaries`
        )
        .all();
      for (const r of rows) {
        if (!r.conversation_id) continue;
        const ms = Date.parse(String(r.last_modified_time || ''));
        map.set(r.conversation_id, {
          title: String(r.title || '').trim(),
          workspaceUris: String(r.workspace_uris || ''),
          projectId: String(r.project_id || ''),
          source: String(r.source || ''),
          agentName: String(r.agent_name || ''),
          parentId: String(r.parent_conversation_id || '').trim(),
          nestingDepth: Number(r.nesting_depth || 0),
          lastModifiedMs: Number.isFinite(ms) && ms > 0 ? ms : 0
        });
      }
    });
  } catch {
    // ignore corrupt/absent summaries
  }
  return map;
}

function parseAntigravityDbRaw(dbPath, mtimeMs) {
  return withReadOnlyDb(dbPath, (db) => {
    const fallbackSec = Math.floor((mtimeMs || Date.now()) / 1000);
    let trajParentId = '';
    let trajRootId = '';
    let trajWorkspaceUri = '';
    try {
      const mrow = db.prepare('SELECT data FROM trajectory_metadata_blob LIMIT 1').get();
      if (mrow?.data) {
        const mf = parseProtoAll(mrow.data);
        trajParentId = protoFieldToStr(getProtoField(mf, 5)).trim();
        trajRootId = protoFieldToStr(getProtoField(mf, 6)).trim();
        trajWorkspaceUri = protoFieldToStr(getProtoField(mf, 7)).trim();
        if (!trajWorkspaceUri) {
          const wsField = getProtoField(mf, 1);
          if (wsField?.buf) trajWorkspaceUri = decodeUtf8(wsField.buf).trim();
        }
      }
    } catch {
      // ignore missing metadata blob
    }

    const stepTs = new Map();
    const stepByIdx = new Map();
    const compactionIndices = new Set();
    const tools = {};
    const skills = {};
    let messageCount = 0;
    try {
      const steps = db.prepare('SELECT idx, step_type, metadata FROM steps ORDER BY idx ASC').all();
      for (const s of steps) {
        const { ts, isExitPlan, hasMemoryPath, toolName, skillName } = inspectStepMetadata(s.metadata, s.step_type === 132);
        if (ts > 0) stepTs.set(s.idx, ts);
        if (s.step_type === 23) compactionIndices.add(s.idx);
        if (s.step_type === 15 || s.step_type === 14) messageCount += 1;
        if (toolName) addCountToMapObj(tools, toolName, 1);
        if (skillName) addCountToMapObj(skills, skillName, 1);
        stepByIdx.set(s.idx, { stepType: s.step_type, isExitPlan, hasMemoryPath });
      }
    } catch {
      // ignore missing steps
    }

    const sortedStepKeys = [...stepTs.keys()].sort((a, b) => a - b);
    const lookupTs = (stepIdx) => {
      if (stepTs.has(stepIdx)) return stepTs.get(stepIdx);
      let lo = 0;
      let hi = sortedStepKeys.length - 1;
      let best = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        if (sortedStepKeys[mid] <= stepIdx) {
          best = mid;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      if (best >= 0) return stepTs.get(sortedStepKeys[best]);
      return sortedStepKeys.length > 0 ? stepTs.get(sortedStepKeys[0]) : fallbackSec;
    };

    const calls = [];
    let derivedParentId = trajParentId;
    try {
      const rows = db.prepare('SELECT idx, data FROM gen_metadata ORDER BY idx ASC').all();
      for (const row of rows) {
        const top = parseProtoAll(row.data);
        const chatField = getProtoField(top, 1);
        if (!chatField?.buf) continue;
        const chat = parseProtoAll(chatField.buf);
        const usageField = getProtoField(chat, 4);
        if (!usageField?.buf) continue;
        const usage = parseProtoAll(usageField.buf);

        const inTok = Number(getProtoField(usage, 2)?.v || 0);
        const outTok = Number(getProtoField(usage, 3)?.v || 0);
        const crTok = Number(getProtoField(usage, 5)?.v || 0);
        if (inTok + crTok + outTok <= 0) continue;

        const kv = {};
        for (const entry of getProtoAllFields(chat, 20)) {
          const pair = parseProtoAll(entry.buf);
          const k = protoFieldToStr(getProtoField(pair, 1));
          if (k) kv[k] = protoFieldToStr(getProtoField(pair, 2));
        }

        const stepField = getProtoField(top, 2);
        const stepIndices = stepField?.buf ? parsePackedVarints(stepField.buf) : [];
        const refStep = stepIndices.length > 0 ? stepIndices[0] : Number(kv.last_step_index) || 0;
        const tsSec = lookupTs(refStep) || fallbackSec;

        let hasStep132 = false;
        let hasStep15 = false;
        let hasMemory = false;
        let hasExitPlan = false;
        let hasCompaction = false;
        for (const si of stepIndices) {
          const info = stepByIdx.get(si);
          if (info) {
            if (info.stepType === 132) hasStep132 = true;
            else if (info.stepType === 15) hasStep15 = true;
            if (info.hasMemoryPath) hasMemory = true;
            if (info.isExitPlan) hasExitPlan = true;
          }
          if (compactionIndices.has(si) || compactionIndices.has(si - 1) || compactionIndices.has(si + 1)) {
            hasCompaction = true;
          }
        }

        const slug = protoFieldToStr(getProtoField(chat, 19));
        const rawLabel = protoFieldToStr(getProtoField(chat, 21));
        const enumId = getProtoField(usage, 1)?.v || getProtoField(chat, 3)?.v || 0;
        const apiProvider = getProtoField(usage, 6)?.v || 0;
        const modelEnum = kv.model_enum || '';
        const usedClaude = kv.used_claude || '';
        const model = normalizeAgModel({ label: rawLabel, slug, modelEnum, enumId });
        const rateKey = slug || model;
        const pool = classifyAgPool({ label: model, slug, modelEnum, usedClaude, apiProvider });

        const subagentParent = String(kv.parent_cascade_id || kv.parent_conversation_id || '').trim();
        if (!derivedParentId && subagentParent) derivedParentId = subagentParent;
        const isCallSubagent = Boolean(trajParentId || subagentParent || kv.subagent_type);

        let scenario = 'internal';
        if (isCallSubagent) scenario = 'subagent';
        else if (hasExitPlan || /orchestrator/i.test(`${slug} ${model}`)) scenario = 'planning';
        else if (hasCompaction || hasMemory) scenario = 'memory';
        else if (hasStep132) scenario = 'tools';
        else if (hasStep15) scenario = 'chat';

        const thTok = Number(getProtoField(usage, 9)?.v || 0);
        const respRaw = Number(getProtoField(usage, 10)?.v || 0);
        const rsTok = respRaw > 0 ? respRaw : Math.max(0, outTok - thTok);

        const ttftFld = getProtoField(chat, 11);
        const ttftMap = ttftFld?.buf ? parseProtoAll(ttftFld.buf) : [];
        const ttftSec =
          Number(getProtoField(ttftMap, 1)?.v || 0) + Number(getProtoField(ttftMap, 2)?.v || 0) / 1e9;

        const streamFld = getProtoField(chat, 12);
        const streamMap = streamFld?.buf ? parseProtoAll(streamFld.buf) : [];
        const streamSec =
          Number(getProtoField(streamMap, 1)?.v || 0) + Number(getProtoField(streamMap, 2)?.v || 0) / 1e9;

        calls.push({
          requestId: String(kv.request_id || '').trim(),
          cascadeId: String(kv.cascade_id || '').trim(),
          tsMs: tsSec * 1000,
          model,
          rateKey,
          pool,
          scenario,
          inTok,
          crTok,
          cwTok: 0,
          outTok,
          thTok,
          rsTok,
          ttftSec: Number.isFinite(ttftSec) && ttftSec > 0 ? ttftSec : 0,
          streamSec: Number.isFinite(streamSec) && streamSec > 0 ? streamSec : 0
        });
      }
    } catch {
      // ignore missing gen_metadata
    }

    return {
      parentId: derivedParentId || '',
      rootId: trajRootId || '',
      workspaceUri: trajWorkspaceUri || '',
      calls,
      tools,
      skills,
      messageCount
    };
  });
}

function normalizeScanProvider(rawProvider, filePath) {
  const p = String(rawProvider || '').toLowerCase();
  const fp = String(filePath || '').toLowerCase();
  if (p.includes('claude') || fp.includes('.claude')) return 'claude';
  if (p.includes('codex') || fp.includes('.codex')) return 'codex';
  if (p.includes('grok') || fp.includes('.grok')) return 'grok';
  if (p.includes('pi') || fp.includes('.pi')) return 'pi';
  return p || 'other';
}

function poolDisplayForProvider(provider) {
  if (provider === 'codex') return 'Codex';
  if (provider === 'claude') return 'Claude';
  if (provider === 'grok') return 'Grok';
  if (provider === 'pi') return 'Pi';
  return provider || 'Other';
}

function extractProjectFromClaudeFile(filePath) {
  const norm = normalizeSlashPath(filePath);
  const idx = norm.indexOf('/projects/');
  if (idx < 0) return null;
  const rest = norm.slice(idx + '/projects/'.length);
  const encodedDir = rest.split('/')[0];
  if (!encodedDir) return null;
  // Decode typical Claude directory names like C--Users-wang-project or D--workspaces-plugin
  const parts = encodedDir.split('--').filter(Boolean);
  const lastSegment = parts[parts.length - 1] || encodedDir;
  const segments = lastSegment.split('-').filter(Boolean);
  const guess = segments[segments.length - 1] || lastSegment;
  return {
    projectKey: `claude:${encodedDir.toLowerCase()}`,
    projectName: guess || encodedDir
  };
}

function extractJsonlHeadMetadata(filePath, diskCache, onCacheMiss = null) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  const sig = getFileSig(filePath, false);
  if (!sig) return null;
  const cached = diskCache.jsonlHeads?.[filePath];
  if (cached && cached.sig === sig) return cached.meta;

  let cwd = '';
  let parentId = '';
  let title = '';
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(65536);
    const read = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    const chunk = buf.toString('utf8', 0, read);
    const lines = chunk.split(/\r?\n/);
    for (const line of lines.slice(0, 16)) {
      const obj = safeJsonParse(line);
      if (!obj) continue;
      if (obj.cwd && !cwd) cwd = String(obj.cwd);
      if (obj.payload?.cwd && !cwd) cwd = String(obj.payload.cwd);
      if (obj.parentUuid && !parentId) parentId = String(obj.parentUuid);
      if (obj.payload?.forked_from_id && !parentId) parentId = String(obj.payload.forked_from_id);
      const spawnParent = obj.payload?.source?.subagent?.thread_spawn?.parent_thread_id;
      if (spawnParent && !parentId) parentId = String(spawnParent);
      if (obj.type === 'user' && typeof obj.message?.content === 'string' && !title && !obj.isMeta) {
        title = obj.message.content.trim().slice(0, 72);
      }
      if (obj.type === 'event_msg' && obj.payload?.type === 'user_message' && typeof obj.payload?.message === 'string' && !title) {
        title = obj.payload.message.trim().slice(0, 72);
      }
    }
    // Regex fallback in case line 1 embeds unusually large instructions > 64KB before closing brace
    if (!cwd && lines[0]) {
      const m = lines[0].match(/"cwd"\s*:\s*"((?:\\.|[^"\\])+)"/);
      if (m) {
        try {
          cwd = JSON.parse(`"${m[1]}"`);
        } catch {
          cwd = m[1];
        }
      }
    }
  } catch {
    // ignore head read errors
  }

  const meta = { cwd, parentId, title };
  if (diskCache.jsonlHeads) {
    diskCache.jsonlHeads[filePath] = { sig, meta };
    if (onCacheMiss) onCacheMiss();
  }
  return meta;
}

function loadScanCacheCached(scanCachePath) {
  const sig = getFileSig(scanCachePath, false);
  if (!sig) return null;
  if (scanFileMemory.path === scanCachePath && scanFileMemory.sig === sig && scanFileMemory.doc) {
    return scanFileMemory.doc;
  }
  try {
    const doc = JSON.parse(fs.readFileSync(scanCachePath, 'utf8'));
    scanFileMemory = { path: scanCachePath, sig, doc };
    return doc;
  } catch {
    return null;
  }
}

function loadDiskIndex(cachePath) {
  if (diskIndexMemory && diskIndexMemory.path === cachePath) {
    return { index: diskIndexMemory.data, fromMemory: true };
  }
  try {
    if (fs.existsSync(cachePath)) {
      const parsed = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
      if (parsed?.version === ANALYTICS_INDEX_VERSION && typeof parsed.agDbs === 'object') {
        diskIndexMemory = { path: cachePath, data: parsed };
        return { index: parsed, fromMemory: false };
      }
    }
  } catch {
    // ignore corrupt disk cache
  }
  const fresh = { version: ANALYTICS_INDEX_VERSION, agDbs: {}, jsonlHeads: {} };
  diskIndexMemory = { path: cachePath, data: fresh };
  return { index: fresh, fromMemory: false };
}

function persistDiskIndex(cachePath, index) {
  try {
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    const tmp = `${cachePath}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(index), 'utf8');
    fs.renameSync(tmp, cachePath);
  } catch {
    // ignore disk cache write failure
  }
}

function computeAgDirsSig(agDirs) {
  const parts = [];
  for (const dir of agDirs) {
    if (!fs.existsSync(dir)) {
      parts.push(`${dir}:missing`);
      continue;
    }
    let count = 0;
    let maxMtime = 0;
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.db')) continue;
        count += 1;
        const st = fs.statSync(path.join(dir, entry.name));
        if (st.mtimeMs > maxMtime) maxMtime = Math.floor(st.mtimeMs);
      }
    } catch {
      // ignore
    }
    const sumSig = getFileSig(path.join(path.dirname(dir), 'conversation_summaries.db'), true);
    parts.push(`${dir}:${count}:${maxMtime}:${sumSig}`);
  }
  return parts.join('|');
}

/**
 * Group recent calls into per-provider 5-hour windows starting at the first call in each window.
 */
export function buildFiveHourBlocks(recentEvents = [], nowMs = Date.now()) {
  if (!Array.isArray(recentEvents) || recentEvents.length === 0) return [];
  const byProvider = new Map();
  for (const ev of recentEvents) {
    if (!ev || !Number.isFinite(ev.tsMs) || ev.tsMs <= 0 || ev.tsMs > nowMs) continue;
    const prov = ev.provider || 'other';
    let arr = byProvider.get(prov);
    if (!arr) {
      arr = [];
      byProvider.set(prov, arr);
    }
    arr.push(ev);
  }

  const allBlocks = [];
  const FIVE_H_MS = 5 * 3_600_000;

  for (const [provider, events] of byProvider.entries()) {
    events.sort((a, b) => a.tsMs - b.tsMs);
    let cur = null;
    const flush = () => {
      if (!cur) return;
      const models = [...cur.models.entries()];
      const topModels = models.sort((a, b) => b[1].score - a[1].score).slice(0, 3).map(([model]) => model);
      allBlocks.push({
        id: cur.id,
        provider: cur.provider,
        date: cur.date,
        startMs: cur.startMs,
        endMs: cur.endMs,
        lastCallMs: cur.lastCallMs,
        isActive: cur.isActive,
        calls: cur.calls,
        inTok: cur.inTok,
        crTok: cur.crTok,
        cwTok: cur.cwTok,
        outTok: cur.outTok,
        thTok: cur.thTok,
        w: cur.w,
        cost: cur.cost,
        inCost: cur.inCost,
        crCost: cur.crCost,
        cwCost: cur.cwCost,
        outCost: cur.outCost,
        fastCalls: cur.fastCalls,
        save: cur.save,
        unpriced: cur.unpriced,
        estimated: cur.estimated,
        topModels,
        modelCosts: models
          .map(([model, { calls, cost, unpriced, estimated }]) => ({ model, calls, cost, unpriced, estimated }))
          .sort((a, b) => b.cost - a.cost || b.calls - a.calls || a.model.localeCompare(b.model))
      });
      cur = null;
    };

    for (const ev of events) {
      if (!cur || ev.tsMs >= cur.endMs) {
        flush();
        const startMs = ev.tsMs;
        const endMs = startMs + FIVE_H_MS;
        cur = {
          id: `${provider}:${startMs}`,
          provider,
          date: toLocalDateStr(startMs),
          startMs,
          endMs,
          lastCallMs: ev.tsMs,
          isActive: nowMs >= startMs && nowMs < endMs,
          calls: 0,
          inTok: 0,
          crTok: 0,
          cwTok: 0,
          outTok: 0,
          thTok: 0,
          w: 0,
          cost: 0,
          inCost: 0,
          crCost: 0,
          cwCost: 0,
          outCost: 0,
          fastCalls: 0,
          save: 0,
          unpriced: 0,
          estimated: 0,
          models: new Map()
        };
      }
      cur.calls += Number(ev.calls || 1);
      cur.inTok += Number(ev.inTok || 0);
      cur.crTok += Number(ev.crTok || 0);
      cur.cwTok += Number(ev.cwTok || 0);
      cur.outTok += Number(ev.outTok || 0);
      cur.thTok += Number(ev.thTok || 0);
      cur.w += Number(ev.weighted || 0);
      cur.cost += Number(ev.costUsd || 0);
      cur.inCost += Number(ev.inCost || 0);
      cur.crCost += Number(ev.crCost || 0);
      cur.cwCost += Number(ev.cwCost || 0);
      cur.outCost += Number(ev.outCost || 0);
      cur.fastCalls += Number(ev.fastCalls || 0);
      cur.save += Number(ev.saveUsd || 0);
      cur.unpriced += Number(ev.unpriced || 0);
      cur.estimated += Number(ev.estimated || 0);
      if (ev.tsMs > cur.lastCallMs) cur.lastCallMs = ev.tsMs;
      if (ev.model) {
        const metrics = cur.models.get(ev.model) || { calls: 0, cost: 0, unpriced: 0, estimated: 0, score: 0 };
        const cost = Number(ev.costUsd || 0);
        metrics.calls += Number(ev.calls || 1);
        metrics.cost += cost;
        metrics.unpriced += Number(ev.unpriced || 0);
        metrics.estimated += Number(ev.estimated || 0);
        metrics.score += cost + (Number(ev.inTok || 0) + Number(ev.outTok || 0)) * 1e-9;
        cur.models.set(ev.model, metrics);
      }
    }
    flush();
  }

  allBlocks.sort((a, b) => b.startMs - a.startMs);
  return allBlocks;
}

/**
 * Aggregate all local read-only telemetry & usage sources with incremental caching.
 */
export function getTokenAnalyticsSnapshot(options = {}) {
  const startedAt = Date.now();
  const force = Boolean(options.force);
  const nowMs = Number(options.nowMs || Date.now());
  const cachePath = options.cachePath || getPluginAnalyticsCachePath();
  const modelRatesPath = options.modelRatesPath || getT3ModelRatesPath();
  const settingsPath = options.settingsPath !== undefined
    ? options.settingsPath
    : options.modelRatesPath ? '' : getT3SettingsPath();
  const stateDbPath = options.stateDbPath || getT3StateDbPath();
  const scanCachePath = options.usageScanCachePath || getT3UsageScanCachePath();
  const magpiePath = options.magpieUsagePath ?? (options.usageScanCachePath ? '' : getMagpieUsagePath());
  const magpieSig = magpiePath ? getFileSig(magpiePath) : '';
  const billingDir = options.billingDir ?? (options.usageScanCachePath ? '' : getPluginBillingDir());
  const billingSig = billingDir ? computeRelayBillingDirSig(billingDir) : '';
  const agDirs = options.antigravityDirs || getAntigravityConversationDirs();

  const snapshotKey = [
    cachePath,
    getFileSig(modelRatesPath),
    settingsPath ? getFileSig(settingsPath) : '',
    getFileSig(stateDbPath, true),
    getFileSig(scanCachePath),
    magpiePath,
    magpieSig,
    billingDir,
    billingSig,
    computeAgDirsSig(agDirs),
    Math.floor(nowMs / 60_000) // refresh recentBurn 5h/24h window at least once per minute
  ].join('||');

  if (!force && snapshotMemoryCache.key === snapshotKey && snapshotMemoryCache.payload) {
    return {
      ...snapshotMemoryCache.payload,
      generatedAt: nowMs,
      scanDurationMs: Date.now() - startedAt,
      cacheHit: true
    };
  }

  const ratesIndex = loadModelRates(modelRatesPath, settingsPath);
  const t3Meta = loadT3ThreadMetadataIndex(stateDbPath);
  const t3Activity = loadT3TurnActivityIndex(stateDbPath);
  const usedTurnActivityThreads = new Set();

  const loaded = loadDiskIndex(cachePath);
  const diskIndex = force
    ? { version: ANALYTICS_INDEX_VERSION, agDbs: {}, jsonlHeads: {} }
    : loaded.index;

  let dirtyDiskIndex = force;
  let agDbParsed = 0;
  let agDbReused = 0;

  const factsMap = new Map();
  const hourlyMap = new Map();
  const sessions = [];
  const burnByPool = {};
  const recentBlockEvents = [];
  const blockCutoffMs = nowMs - 14 * 86400_000;

  const recordRecentBurn = (poolKey, callTsMs, tokens, weighted, costUsd) => {
    const ageMs = nowMs - callTsMs;
    if (ageMs < -300_000 || ageMs > 24 * 3600_000) return;
    if (!burnByPool[poolKey]) {
      burnByPool[poolKey] = {
        last5hTokens: 0,
        last5hWeighted: 0,
        last5hCostUsd: 0,
        last5hCalls: 0,
        last24hTokens: 0,
        last24hWeighted: 0,
        last24hCostUsd: 0,
        last24hCalls: 0
      };
    }
    const totalTok = tokens.inTok + tokens.crTok + tokens.cwTok + tokens.outTok;
    const b = burnByPool[poolKey];
    b.last24hTokens += totalTok;
    b.last24hWeighted += weighted;
    b.last24hCostUsd += costUsd;
    b.last24hCalls += tokens.calls || 1;
    if (ageMs <= 5 * 3600_000) {
      b.last5hTokens += totalTok;
      b.last5hWeighted += weighted;
      b.last5hCostUsd += costUsd;
      b.last5hCalls += tokens.calls || 1;
    }
  };

  const addFactAndHour = ({ date, hour, provider, pool, model, scenario, projectKey, projectName, metrics }) => {
    const factKey = `${date}\u0000${provider}\u0000${pool}\u0000${model}\u0000${scenario}\u0000${projectKey}`;
    let f = factsMap.get(factKey);
    if (!f) {
      f = {
        d: date,
        p: provider,
        pl: pool,
        m: model,
        sc: scenario,
        pk: projectKey,
        pn: projectName,
        ...createEmptyTotals()
      };
      factsMap.set(factKey, f);
    }
    f.calls += metrics.calls;
    f.inTok += metrics.inTok;
    f.crTok += metrics.crTok;
    f.cwTok += metrics.cwTok;
    f.outTok += metrics.outTok;
    f.thTok += metrics.thTok;
    f.rsTok += metrics.rsTok;
    f.w += metrics.weighted;
    f.cost += metrics.costUsd;
    f.save += metrics.saveUsd;
    f.unpriced += metrics.unpriced;
    f.estimated += metrics.estimated || 0;
    f.ttftSum += metrics.ttftSum || 0;
    f.ttftN += metrics.ttftN || 0;
    f.streamSecSum += metrics.streamSecSum || 0;
    f.streamOutSum += metrics.streamOutSum || 0;

    if (Number.isInteger(hour) && hour >= 0 && hour <= 23) {
      const hKey = `${date}\u0000${hour}\u0000${provider}\u0000${projectKey}`;
      let hb = hourlyMap.get(hKey);
      if (!hb) {
        hb = {
          d: date,
          h: hour,
          p: provider,
          pk: projectKey,
          calls: 0,
          inTok: 0,
          crTok: 0,
          cwTok: 0,
          outTok: 0,
          w: 0,
          cost: 0
        };
        hourlyMap.set(hKey, hb);
      }
      hb.calls += metrics.calls;
      hb.inTok += metrics.inTok;
      hb.crTok += metrics.crTok;
      hb.cwTok += metrics.cwTok;
      hb.outTok += metrics.outTok;
      hb.w += metrics.weighted;
      hb.cost += metrics.costUsd;
    }
  };

  // 1. Collect Antigravity conversation DBs (deduplicated by UUID across directories)
  const agSummaries = new Map();
  const agFilesById = new Map();

  for (const dir of agDirs) {
    if (!fs.existsSync(dir)) continue;
    const sumMap = readConversationSummaries(dir);
    for (const [id, info] of sumMap.entries()) {
      const prev = agSummaries.get(id);
      if (!prev || info.lastModifiedMs >= prev.lastModifiedMs) {
        agSummaries.set(id, info);
      }
    }
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.db')) continue;
        const dbId = entry.name.slice(0, -3);
        const full = path.join(dir, entry.name);
        const st = fs.statSync(full);
        const prev = agFilesById.get(dbId);
        if (!prev || st.mtimeMs > prev.mtimeMs) {
          agFilesById.set(dbId, { dbId, dbPath: full, mtimeMs: st.mtimeMs });
        }
      }
    } catch {
      // ignore dir read errors
    }
  }

  const agConversations = [];
  const agRequests = new Map();
  let agDuplicateCalls = 0;
  const agFiles = [...agFilesById.values()].sort((a, b) => b.mtimeMs - a.mtimeMs || a.dbId.localeCompare(b.dbId));
  for (const { dbId, dbPath, mtimeMs } of agFiles) {
    const sig = getFileSig(dbPath, true);
    if (!sig) continue;
    let parsed = null;
    const cachedEntry = !force ? diskIndex.agDbs[dbPath] : null;
    if (cachedEntry && cachedEntry.sig === sig && cachedEntry.parsed) {
      parsed = cachedEntry.parsed;
      agDbReused += 1;
    } else {
      parsed = parseAntigravityDbRaw(dbPath, mtimeMs);
      if (parsed) {
        diskIndex.agDbs[dbPath] = { sig, parsed };
        dirtyDiskIndex = true;
      }
      agDbParsed += 1;
    }

    if (!parsed || !Array.isArray(parsed.calls) || parsed.calls.length === 0) continue;

    agConversations.push({ dbId, parsed });
    for (const call of parsed.calls) {
      if (!call.requestId) continue;
      const previous = agRequests.get(call.requestId);
      if (previous) agDuplicateCalls += 1;
      const isOrigin = call.cascadeId === dbId;
      // Forks can carry requests from the original conversation under a new database ID.
      if (!previous || (isOrigin && !previous.isOrigin)) {
        agRequests.set(call.requestId, { call, isOrigin });
      }
    }
  }

  for (const { dbId, parsed } of agConversations) {
    const sumInfo = agSummaries.get(dbId);
    const t3Thread = t3Meta.byNativeId.get(dbId) || t3Meta.byThreadId.get(dbId) || null;
    const firstWsUri = sumInfo?.workspaceUris ? sumInfo.workspaceUris.split(',')[0].trim() : '';
    const projInfo =
      t3Thread && t3Thread.projectKey !== '__unassigned__'
        ? { projectKey: t3Thread.projectKey, projectName: t3Thread.projectName }
        : normalizeProjectInfo(parsed.workspaceUri || firstWsUri, '');

    const title = t3Thread?.title || sumInfo?.title || sumInfo?.agentName || `Antigravity ${dbId.slice(0, 8)}`;
    const parentId = parsed.parentId || sumInfo?.parentId || '';
    const isSubagent = Boolean(parentId || (sumInfo?.nestingDepth || 0) > 0);
    const sessTotals = createEmptyTotals();
    const modelCounts = new Map();
    const modelSet = new Set();
    const scenarioSet = new Set();
    const poolCounts = new Map();
    const activeDates = new Set();
    const callTimestamps = [];
    let firstTs = Infinity;
    let lastTs = 0;
    let maxPromptTok = 0;

    for (const c of parsed.calls) {
      if (c.requestId && agRequests.get(c.requestId)?.call !== c) continue;
      const rate = resolveAntigravityRate(c, ratesIndex);
      const { costUsd, saveUsd, unpriced, breakdown } = computeCallCostAndSavings(c, rate, null);
      const weighted = computeWeightedTokens(c);
      const dStr = toLocalDateStr(c.tsMs);
      const hour = new Date(c.tsMs).getHours();
      if (!dStr) continue;

      activeDates.add(dStr);
      callTimestamps.push(c.tsMs);
      const promptTok = c.inTok + c.crTok;
      if (promptTok > maxPromptTok) maxPromptTok = promptTok;
      if (c.tsMs < firstTs) firstTs = c.tsMs;
      if (c.tsMs > lastTs) lastTs = c.tsMs;
      modelSet.add(c.model);
      scenarioSet.add(c.scenario);
      modelCounts.set(c.model, (modelCounts.get(c.model) || 0) + c.outTok + c.inTok);
      poolCounts.set(c.pool, (poolCounts.get(c.pool) || 0) + 1);

      const metrics = {
        calls: 1,
        inTok: c.inTok,
        crTok: c.crTok,
        cwTok: 0,
        outTok: c.outTok,
        thTok: c.thTok,
        rsTok: c.rsTok,
        weighted,
        costUsd,
        saveUsd,
        unpriced,
        ttftSum: c.ttftSec > 0 ? c.ttftSec : 0,
        ttftN: c.ttftSec > 0 ? 1 : 0,
        streamSecSum: c.streamSec > 0 ? c.streamSec : 0,
        streamOutSum: c.streamSec > 0 ? c.outTok : 0
      };

      sessTotals.calls += 1;
      sessTotals.inTok += metrics.inTok;
      sessTotals.crTok += metrics.crTok;
      sessTotals.outTok += metrics.outTok;
      sessTotals.thTok += metrics.thTok;
      sessTotals.rsTok += metrics.rsTok;
      sessTotals.w += weighted;
      sessTotals.cost += costUsd;
      sessTotals.save += saveUsd;
      sessTotals.unpriced += unpriced;
      sessTotals.ttftSum += metrics.ttftSum;
      sessTotals.ttftN += metrics.ttftN;
      sessTotals.streamSecSum += metrics.streamSecSum;
      sessTotals.streamOutSum += metrics.streamOutSum;

      addFactAndHour({
        date: dStr,
        hour,
        provider: 'antigravity',
        pool: c.pool,
        model: c.model,
        scenario: c.scenario,
        projectKey: projInfo.projectKey,
        projectName: projInfo.projectName,
        metrics
      });

      const burnPoolKey = c.pool.includes('Claude')
        ? 'antigravity:Claude'
        : c.pool.includes('Argon')
          ? 'antigravity:Argon'
          : 'antigravity:Gemini';
      recordRecentBurn(burnPoolKey, c.tsMs, { ...c, calls: 1 }, weighted, costUsd);
      if (c.tsMs >= blockCutoffMs && c.tsMs <= nowMs) {
        recentBlockEvents.push({
          provider: 'antigravity',
          tsMs: c.tsMs,
          model: c.model,
          calls: 1,
          inTok: c.inTok,
          crTok: c.crTok,
          cwTok: 0,
          outTok: c.outTok,
          thTok: c.thTok,
          weighted,
          costUsd,
          inCost: breakdown.inCost,
          crCost: breakdown.crCost,
          cwCost: breakdown.cwCost,
          outCost: breakdown.outCost,
          fastCalls: 0,
          saveUsd,
          unpriced
        });
      }
    }

    if (sessTotals.calls === 0) continue;
    const primaryModel = [...modelCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
    const primaryPool = [...poolCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || 'Antigravity';
    const act = t3Thread?.threadId ? t3Activity.get(t3Thread.threadId) : null;
    const agTools = parsed.tools && Object.keys(parsed.tools).length > 0 ? parsed.tools : act?.tools || {};
    const toolTotal = Object.values(agTools).reduce((a, b) => a + Number(b || 0), 0);
    const mergedSkills = { ...(parsed.skills || {}) };
    if (act?.skills) {
      for (const [k, v] of Object.entries(act.skills)) {
        if (!mergedSkills[k]) mergedSkills[k] = v;
      }
    }

    sessions.push({
      id: dbId,
      threadId: t3Thread && !t3Thread.isDeleted ? t3Thread.threadId : null,
      parentId: parentId || null,
      rootId: parsed.rootId || null,
      isSubagent,
      title,
      provider: 'antigravity',
      pool: primaryPool,
      primaryModel,
      models: [...modelSet],
      scenarios: [...scenarioSet],
      projectKey: projInfo.projectKey,
      projectName: projInfo.projectName,
      firstTs: Number.isFinite(firstTs) ? firstTs : mtimeMs,
      lastTs: lastTs || mtimeMs,
      lastDate: toLocalDateStr(lastTs || mtimeMs),
      activeDurationMs: computeActiveDurationMs(callTimestamps),
      calls: sessTotals.calls,
      messageCount: Math.max(Number(parsed.messageCount || 0), Number(act?.messageCount || 0), sessTotals.calls),
      inTok: sessTotals.inTok,
      crTok: sessTotals.crTok,
      cwTok: 0,
      outTok: sessTotals.outTok,
      thTok: sessTotals.thTok,
      rsTok: sessTotals.rsTok,
      maxPromptTok,
      avgPromptTok: sessTotals.calls > 0 ? Math.round((sessTotals.inTok + sessTotals.crTok) / sessTotals.calls) : 0,
      w: sessTotals.w,
      cost: sessTotals.cost,
      save: sessTotals.save,
      unpriced: sessTotals.unpriced,
      avgTtftSec: sessTotals.ttftN > 0 ? sessTotals.ttftSum / sessTotals.ttftN : null,
      avgTps: sessTotals.streamSecSum > 0.1 && sessTotals.streamOutSum > 0 ? sessTotals.streamOutSum / sessTotals.streamSecSum : null,
      activeDays: activeDates.size,
      toolTotal,
      tools: agTools,
      skills: mergedSkills
    });
  }

  // 2. Parse T3 Code usage-scan-cache-v*.json (Codex, Claude, Grok, Pi)
  const scanCache = scanCachePath ? loadScanCacheCached(scanCachePath) : null;
  const magpiePricing = scanCache ? loadMagpiePricingIndex(magpiePath, magpieSig) : null;
  const relayBilling = scanCache ? loadRelayBillingIndex(billingDir, billingSig) : null;
  const usedBillingRows = new Set();

  let scanFilesCount = 0;
  const dedupeSeen = new Set();
  const scanSessionsAgg = new Map();

  if (scanCache && scanCache.files && Array.isArray(scanCache.models) && Array.isArray(scanCache.sessions)) {
    const modelsTable = scanCache.models;
    const sessionsTable = scanCache.sessions;

    for (const [filePath, entry] of Object.entries(scanCache.files)) {
      if (!entry || typeof entry !== 'object') continue;
      scanFilesCount += 1;
      const provider = normalizeScanProvider(entry.p, filePath);
      const pool = poolDisplayForProvider(provider);
      const isSubagent = /[\\/]subagents[\\/]/i.test(filePath) || /^agent-[a-f0-9]+\.jsonl$/i.test(path.basename(filePath));
      const allRecords = [];
      if (Array.isArray(entry.r)) allRecords.push(...entry.r);
      if (Array.isArray(entry.t)) allRecords.push(...entry.t);
      if (allRecords.length === 0) continue;

      let headMeta = null;
      let reviewBilling;
      const ensureHeadMeta = () => {
        if (headMeta === null) {
          headMeta =
            extractJsonlHeadMetadata(filePath, diskIndex, () => {
              dirtyDiskIndex = true;
            }) || {};
        }
        return headMeta;
      };

      for (const rec of allRecords) {
        if (!Array.isArray(rec) || rec.length < 8) continue;
        const dedupeKey = rec[8];
        if (dedupeKey) {
          if (dedupeSeen.has(dedupeKey)) continue;
          dedupeSeen.add(dedupeKey);
        }

        const tsMs = Number(rec[0] || 0);
        if (!Number.isFinite(tsMs) || tsMs <= 0) continue;
        const dStr = toLocalDateStr(tsMs);
        if (!dStr) continue;
        const hour = new Date(tsMs).getHours();

        const model = String(modelsTable[rec[1]] || 'unknown');
        const sessionId = String(sessionsTable[rec[2]] || path.basename(filePath, path.extname(filePath)));
        const inTok = Math.max(0, Number(rec[3] || 0));
        const crTok = Math.max(0, Number(rec[4] || 0));
        const cwTok = Math.max(0, Number(rec[5] || 0));
        const outTok = Math.max(0, Number(rec[6] || 0));
        const thTok = Math.max(0, Number(rec[7] || 0));
        const rsTok = Math.max(0, outTok - thTok);
        if (inTok + crTok + cwTok + outTok <= 0) continue;

        const reportedCost = Number.isFinite(rec[9]) && rec[9] >= 0 ? rec[9] : null;
        const speed = Number(rec[10] || 0);
        const rateModel = rec[11] !== null && rec[11] !== undefined ? String(modelsTable[rec[11]] || '') : '';
        const modelCalls = Number(rec[14] || 1) || 1;

        const tokens = { inTok, crTok, cwTok, outTok, calls: modelCalls };
        const { rate } = resolveModelRate(model, rateModel, ratesIndex);
        const isAutoReview = provider === 'codex' && model === 'codex-auto-review';
        let routed = !rate && reportedCost === null && (model.includes('/') || isAutoReview)
          ? resolveMagpiePricing(magpiePricing, { provider, model, sessionId, tsMs, tokens })
          : null;
        let pricingRate = rate || (routed ? resolveModelRate(routed.model, '', ratesIndex).rate : null);
        let knownCost = reportedCost ?? routed?.reportedCost;
        if (isAutoReview && !pricingRate && knownCost == null) {
          if (reviewBilling === undefined) {
            const sig = getFileSig(filePath);
            diskIndex.reviewBilling ??= {};
            const cached = diskIndex.reviewBilling[filePath];
            if (sig && cached?.sig === sig) {
              reviewBilling = cached.evidence;
            } else {
              reviewBilling = sig ? readCodexReviewBilling(filePath) : null;
              if (reviewBilling) {
                diskIndex.reviewBilling[filePath] = { sig, evidence: reviewBilling };
                dirtyDiskIndex = true;
              }
            }
          }
          if (isFreeCodexReview(reviewBilling, tsMs, tokens, thTok)) knownCost = 0;
        }
        if (!pricingRate && knownCost == null && relayBilling) {
          const billMatch = resolveRelayBilling(
            relayBilling,
            { provider, model, sessionId, tsMs, tokens },
            usedBillingRows
          );
          if (billMatch) {
            routed = billMatch;
            knownCost = billMatch.reportedCost;
            if (knownCost == null && billMatch.model) {
              pricingRate = resolveModelRate(billMatch.model, '', ratesIndex).rate;
            }
          }
        }
        const { costUsd, saveUsd, unpriced, isFast, breakdown } = computeCallCostAndSavings(
          tokens, pricingRate, knownCost, { speed }
        );
        const estimated = routed?.estimated && pricingRate ? modelCalls : 0;
        const weighted = computeWeightedTokens(tokens);

        const t3Thread = t3Meta.byNativeId.get(sessionId) || t3Meta.byThreadId.get(sessionId) || null;
        let projInfo =
          t3Thread && t3Thread.projectKey !== '__unassigned__'
            ? { projectKey: t3Thread.projectKey, projectName: t3Thread.projectName }
            : null;
        if (!projInfo) {
          const hm = ensureHeadMeta();
          if (hm.cwd) projInfo = normalizeProjectInfo(hm.cwd, '');
          else if (provider === 'claude') projInfo = extractProjectFromClaudeFile(filePath);
        }
        if (!projInfo) projInfo = { projectKey: '__unassigned__', projectName: 'Unassigned' };

        const scenario = isAutoReview ? 'internal' : isSubagent ? 'subagent' : cwTok > 0 || modelCalls > 1 ? 'tools' : 'chat';

        addFactAndHour({
          date: dStr,
          hour,
          provider,
          pool,
          model,
          scenario,
          projectKey: projInfo.projectKey,
          projectName: projInfo.projectName,
          metrics: {
            calls: modelCalls,
            inTok,
            crTok,
            cwTok,
            outTok,
            thTok,
            rsTok,
            weighted,
            costUsd,
            saveUsd,
            unpriced,
            estimated
          }
        });
        recordRecentBurn(provider, tsMs, tokens, weighted, costUsd);
        if (tsMs >= blockCutoffMs && tsMs <= nowMs) {
          recentBlockEvents.push({
            provider,
            tsMs,
            model,
            calls: modelCalls,
            inTok,
            crTok,
            cwTok,
            outTok,
            thTok,
            weighted,
            costUsd,
            inCost: breakdown.inCost,
            crCost: breakdown.crCost,
            cwCost: breakdown.cwCost,
            outCost: breakdown.outCost,
            fastCalls: isFast ? modelCalls : 0,
            saveUsd,
            unpriced,
            estimated
          });
        }

        // Session aggregation key splits main vs subagent files
        const sessKey = isSubagent ? `${sessionId}#${path.basename(filePath, '.jsonl')}` : sessionId;
        let agg = scanSessionsAgg.get(sessKey);
        if (!agg) {
          const hm = ensureHeadMeta();
          const title =
            t3Thread?.title ||
            hm.title ||
            (isSubagent ? `Subagent (${path.basename(filePath, '.jsonl').slice(0, 12)})` : `${pool} ${sessionId.slice(0, 8)}`);
          agg = {
            id: sessKey,
            threadId: t3Thread && !t3Thread.isDeleted ? t3Thread.threadId : null,
            rawThreadId: t3Thread?.threadId || null,
            parentId: isSubagent ? sessionId : hm.parentId || null,
            rootId: isSubagent ? sessionId : null,
            isSubagent,
            title,
            provider,
            pool,
            modelCounts: new Map(),
            models: new Set(),
            scenarios: new Set(),
            projectKey: projInfo.projectKey,
            projectName: projInfo.projectName,
            firstTs: tsMs,
            lastTs: tsMs,
            activeDates: new Set(),
            tsList: [],
            maxPromptTok: 0,
            ...createEmptyTotals()
          };
          scanSessionsAgg.set(sessKey, agg);
        }
        agg.calls += modelCalls;
        agg.inTok += inTok;
        agg.crTok += crTok;
        agg.cwTok += cwTok;
        agg.outTok += outTok;
        agg.thTok += thTok;
        agg.rsTok += rsTok;
        agg.w += weighted;
        agg.cost += costUsd;
        agg.save += saveUsd;
        agg.unpriced += unpriced;
        agg.estimated += estimated;
        agg.models.add(model);
        agg.scenarios.add(scenario);
        agg.modelCounts.set(model, (agg.modelCounts.get(model) || 0) + inTok + outTok);
        agg.activeDates.add(dStr);
        agg.tsList.push(tsMs);
        const promptTok = inTok + crTok + cwTok;
        if (promptTok > agg.maxPromptTok) agg.maxPromptTok = promptTok;
        if (tsMs < agg.firstTs) agg.firstTs = tsMs;
        if (tsMs > agg.lastTs) agg.lastTs = tsMs;
      }
    }
  }

  for (const agg of scanSessionsAgg.values()) {
    const primaryModel = [...agg.modelCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
    const actKey = agg.rawThreadId || '';
    const canAttachAct = Boolean(actKey && !agg.isSubagent && !usedTurnActivityThreads.has(actKey));
    const act = canAttachAct ? t3Activity.get(actKey) : null;
    if (act) usedTurnActivityThreads.add(actKey);
    const tools = act?.tools || {};
    const toolTotal = Number(act?.toolTotal || 0);
    const skills = act?.skills || {};
    sessions.push({
      id: agg.id,
      threadId: agg.threadId,
      parentId: agg.parentId,
      rootId: agg.rootId,
      isSubagent: agg.isSubagent,
      title: agg.title,
      provider: agg.provider,
      pool: agg.pool,
      primaryModel,
      models: [...agg.models],
      scenarios: [...agg.scenarios],
      projectKey: agg.projectKey,
      projectName: agg.projectName,
      firstTs: agg.firstTs,
      lastTs: agg.lastTs,
      lastDate: toLocalDateStr(agg.lastTs),
      activeDurationMs: computeActiveDurationMs(agg.tsList),
      calls: agg.calls,
      messageCount: Math.max(Number(act?.messageCount || 0), agg.calls),
      inTok: agg.inTok,
      crTok: agg.crTok,
      cwTok: agg.cwTok,
      outTok: agg.outTok,
      thTok: agg.thTok,
      rsTok: agg.rsTok,
      maxPromptTok: agg.maxPromptTok,
      avgPromptTok: agg.calls > 0 ? Math.round((agg.inTok + agg.crTok + agg.cwTok) / agg.calls) : 0,
      w: agg.w,
      cost: agg.cost,
      save: agg.save,
      unpriced: agg.unpriced,
      estimated: agg.estimated,
      avgTtftSec: null,
      avgTps: null,
      activeDays: agg.activeDates.size,
      toolTotal,
      tools,
      skills
    });
  }

  if (dirtyDiskIndex) {
    persistDiskIndex(cachePath, diskIndex);
  }

  const providerCounts = {};
  for (const s of sessions) {
    providerCounts[s.provider] = (providerCounts[s.provider] || 0) + 1;
  }

  const blocks = buildFiveHourBlocks(recentBlockEvents, nowMs);

  const payload = {
    ok: true,
    generatedAt: nowMs,
    scanDurationMs: Date.now() - startedAt,
    cacheHit: !force && agDbParsed === 0 && !dirtyDiskIndex && loaded.fromMemory,
    sources: {
      antigravityDbs: agFilesById.size,
      antigravityDuplicateCalls: agDuplicateCalls,
      antigravityReused: agDbReused,
      antigravityReparsed: agDbParsed,
      scanCacheFiles: scanFilesCount,
      t3MappedThreads: t3Meta.byNativeId.size,
      totalSessions: sessions.length,
      providerCounts
    },
    facts: [...factsMap.values()],
    hourly: [...hourlyMap.values()],
    sessions,
    blocks,
    recentBurn: {
      byProviderPool: burnByPool
    }
  };
  snapshotMemoryCache = { key: snapshotKey, payload };
  return payload;
}
