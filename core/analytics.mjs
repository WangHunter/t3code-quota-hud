import fs from 'node:fs';
import path from 'node:path';
import { createEmptyTotals, toLocalDateStr } from './analytics-logic.mjs';
import {
  getAntigravityConversationDirs,
  getPluginAnalyticsCachePath,
  getT3ModelRatesPath,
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

const ANALYTICS_INDEX_VERSION = 1;
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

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

// Conservative per-token USD fallback table when usage-model-rates.json lacks an internal alias
const FALLBACK_RATE_RULES = [
  { re: /claude-fable/i, rate: { inPerTok: 8e-6, outPerTok: 4e-5, crPerTok: 2e-7, cwPerTok: 1e-5 } },
  { re: /claude-opus-5-5/i, rate: { inPerTok: 4e-6, outPerTok: 2e-5, crPerTok: 2e-7, cwPerTok: 5e-6 } },
  { re: /claude-opus/i, rate: { inPerTok: 5e-6, outPerTok: 2.5e-5, crPerTok: 5e-7, cwPerTok: 6.25e-6 } },
  { re: /claude-sonnet/i, rate: { inPerTok: 2e-6, outPerTok: 1e-5, crPerTok: 1e-7, cwPerTok: 2.5e-6 } },
  { re: /claude-haiku/i, rate: { inPerTok: 8e-7, outPerTok: 4e-6, crPerTok: 8e-8, cwPerTok: 1e-6 } },
  { re: /gpt-6(?:\.\d+)?-astra/i, rate: { inPerTok: 8e-6, outPerTok: 4e-5, crPerTok: 4e-7, cwPerTok: 1e-5 } },
  { re: /gpt-6(?:\.\d+)?-sol/i, rate: { inPerTok: 2e-6, outPerTok: 1e-5, crPerTok: 1e-7, cwPerTok: 2.5e-6 } },
  { re: /gpt-6(?:\.\d+)?-terra/i, rate: { inPerTok: 1e-6, outPerTok: 5e-6, crPerTok: 5e-8, cwPerTok: 1.25e-6 } },
  { re: /gpt-6(?:\.\d+)?-luna|codex-mini|flash|mini|nano/i, rate: { inPerTok: 1e-7, outPerTok: 5e-7, crPerTok: 1e-8, cwPerTok: 1.25e-7 } },
  { re: /codex-auto-review/i, rate: { inPerTok: 1e-6, outPerTok: 5e-6, crPerTok: 5e-8, cwPerTok: 1.25e-6 } },
  { re: /gemini|orchestrator/i, rate: { inPerTok: 1.25e-6, outPerTok: 1e-5, crPerTok: 1.25e-7, cwPerTok: 1.56e-6 } },
  { re: /gpt-5|gpt-4|o3|o1|grok/i, rate: { inPerTok: 2e-6, outPerTok: 1e-5, crPerTok: 2e-7, cwPerTok: 2.5e-6 } }
];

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

function normalizeRateEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const inPerTok = Number(raw.input_cost_per_token);
  const outPerTok = Number(raw.output_cost_per_token);
  if (!Number.isFinite(inPerTok) && !Number.isFinite(outPerTok)) return null;
  const safeIn = Number.isFinite(inPerTok) && inPerTok >= 0 ? inPerTok : 0;
  const safeOut = Number.isFinite(outPerTok) && outPerTok >= 0 ? outPerTok : 0;
  const crRaw = Number(raw.cache_read_input_token_cost);
  const cwRaw = Number(raw.cache_creation_input_token_cost);
  return {
    inPerTok: safeIn,
    outPerTok: safeOut,
    crPerTok: Number.isFinite(crRaw) && crRaw >= 0 ? crRaw : safeIn * 0.1,
    cwPerTok: Number.isFinite(cwRaw) && cwRaw >= 0 ? cwRaw : safeIn * 1.25
  };
}

export function buildModelRatesIndex(rawDoc) {
  const doc = rawDoc?.document && typeof rawDoc.document === 'object' ? rawDoc.document : rawDoc || {};
  const exactMap = new Map();
  const tailMap = new Map();

  for (const [key, val] of Object.entries(doc)) {
    if (!key || key === 'sample_spec') continue;
    const rate = normalizeRateEntry(val);
    if (!rate) continue;
    const lower = key.toLowerCase();
    exactMap.set(lower, rate);
    const slashIdx = lower.lastIndexOf('/');
    const tail = slashIdx >= 0 ? lower.slice(slashIdx + 1) : lower;
    if (tail && !tailMap.has(tail)) {
      tailMap.set(tail, rate);
    }
  }
  return { exactMap, tailMap };
}

export function loadModelRates(customPath = null) {
  const ratesPath = customPath || getT3ModelRatesPath();
  const sig = getFileSig(ratesPath);
  if (!sig) return { exactMap: new Map(), tailMap: new Map() };
  if (ratesCache.path === ratesPath && ratesCache.sig === sig && ratesCache.index) {
    return ratesCache.index;
  }
  try {
    const raw = JSON.parse(fs.readFileSync(ratesPath, 'utf8'));
    const index = buildModelRatesIndex(raw);
    ratesCache = { path: ratesPath, sig, index };
    return index;
  } catch {
    return { exactMap: new Map(), tailMap: new Map() };
  }
}

export function resolveModelRate(modelName, rateModelName, ratesIndex) {
  const candidates = [];
  for (const raw of [rateModelName, modelName]) {
    if (!raw || typeof raw !== 'string') continue;
    const lower = raw.trim().toLowerCase();
    if (!lower) continue;
    candidates.push(lower);
    const slashIdx = lower.lastIndexOf('/');
    const tail = slashIdx >= 0 ? lower.slice(slashIdx + 1) : lower;
    candidates.push(tail);
    const noAuto = tail.replace(/^auto-/, '');
    candidates.push(noAuto);
    const stripped = noAuto
      .replace(/\s*\((high|medium|low|thinking)\)$/i, '')
      .replace(/-(relays?|thinking|high|medium|low|xhigh|max)$/i, '')
      .trim()
      .replace(/\s+/g, '-');
    candidates.push(stripped);
  }

  for (const c of candidates) {
    if (ratesIndex?.exactMap?.has(c)) return { rate: ratesIndex.exactMap.get(c), fallback: false };
    if (ratesIndex?.tailMap?.has(c)) return { rate: ratesIndex.tailMap.get(c), fallback: false };
  }

  for (const c of candidates) {
    for (const rule of FALLBACK_RATE_RULES) {
      if (rule.re.test(c)) return { rate: rule.rate, fallback: true };
    }
  }
  return { rate: null, fallback: true };
}

export function computeCallCostAndSavings(tokens, rate, reportedCostUsd = null) {
  const inTok = Math.max(0, Number(tokens?.inTok || 0));
  const crTok = Math.max(0, Number(tokens?.crTok || 0));
  const cwTok = Math.max(0, Number(tokens?.cwTok || 0));
  const outTok = Math.max(0, Number(tokens?.outTok || 0));

  const reported = Number(reportedCostUsd);
  const hasReported = Number.isFinite(reported) && reported > 0;

  if (!rate) {
    return {
      costUsd: hasReported ? reported : 0,
      saveUsd: 0,
      unpriced: hasReported ? 0 : 1
    };
  }

  const calcCost = inTok * rate.inPerTok + crTok * rate.crPerTok + cwTok * rate.cwPerTok + outTok * rate.outPerTok;
  const saveUsd = crTok * Math.max(0, rate.inPerTok - rate.crPerTok);
  return {
    costUsd: hasReported ? reported : calcCost,
    saveUsd,
    unpriced: 0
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
        const proj = row.project_id ? projectsById.get(row.project_id) : null;
        const meta = {
          threadId: row.thread_id,
          title: String(row.title || '').trim(),
          projectKey: proj?.projectKey || '__unassigned__',
          projectName: proj?.projectName || 'Unassigned',
          provider: row.default_provider || row.provider || ''
        };
        byThreadId.set(row.thread_id, meta);

        const uuidMatch = String(row.thread_id).match(UUID_RE);
        if (uuidMatch && !byNativeId.has(uuidMatch[0])) {
          byNativeId.set(uuidMatch[0], meta);
        }
        const activePt = String(row.active_provider_thread_id || '');
        const activeUuid = activePt.match(UUID_RE)?.[0];
        if (activeUuid && !byNativeId.has(activeUuid)) {
          byNativeId.set(activeUuid, meta);
        }
      };

      for (const table of ['orchestration_v2_projection_threads', 'projection_threads']) {
        try {
          const rows = db.prepare(`SELECT thread_id, project_id, title ${table.startsWith('orchestration_v2') ? ', default_provider, active_provider_thread_id' : ''} FROM ${table}`).all();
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

function inspectStepMetadata(metaBuf, isToolStep) {
  let ts = 0;
  let isExitPlan = false;
  let hasMemoryPath = false;
  if (!(metaBuf instanceof Uint8Array) || metaBuf.length === 0) {
    return { ts, isExitPlan, hasMemoryPath };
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
      if (tName === 'exit_plan_mode') isExitPlan = true;
      if (tArgsText && /memory\.md/i.test(tArgsText)) hasMemoryPath = true;
    }
    if (ts > 0 && toolChecked) break;
  }
  return { ts, isExitPlan, hasMemoryPath };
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
    try {
      const steps = db.prepare('SELECT idx, step_type, metadata FROM steps ORDER BY idx ASC').all();
      for (const s of steps) {
        const { ts, isExitPlan, hasMemoryPath } = inspectStepMetadata(s.metadata, s.step_type === 132);
        if (ts > 0) stepTs.set(s.idx, ts);
        if (s.step_type === 23) compactionIndices.add(s.idx);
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
      calls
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
 * Aggregate all local read-only telemetry & usage sources with incremental caching.
 */
export function getTokenAnalyticsSnapshot(options = {}) {
  const startedAt = Date.now();
  const force = Boolean(options.force);
  const nowMs = Number(options.nowMs || Date.now());
  const cachePath = options.cachePath || getPluginAnalyticsCachePath();
  const modelRatesPath = options.modelRatesPath || getT3ModelRatesPath();
  const stateDbPath = options.stateDbPath || getT3StateDbPath();
  const scanCachePath = options.usageScanCachePath || getT3UsageScanCachePath();
  const agDirs = options.antigravityDirs || getAntigravityConversationDirs();

  const snapshotKey = [
    cachePath,
    getFileSig(modelRatesPath),
    getFileSig(stateDbPath, true),
    getFileSig(scanCachePath),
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

  const ratesIndex = loadModelRates(modelRatesPath);
  const t3Meta = loadT3ThreadMetadataIndex(stateDbPath);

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

  for (const { dbId, dbPath, mtimeMs } of agFilesById.values()) {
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
    let firstTs = Infinity;
    let lastTs = 0;

    for (const c of parsed.calls) {
      const { rate } = resolveModelRate(c.model, c.rateKey, ratesIndex);
      const { costUsd, saveUsd, unpriced } = computeCallCostAndSavings(c, rate, null);
      const weighted = computeWeightedTokens(c);
      const dStr = toLocalDateStr(c.tsMs);
      const hour = new Date(c.tsMs).getHours();
      if (!dStr) continue;

      activeDates.add(dStr);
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
    }

    const primaryModel = [...modelCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
    const primaryPool = [...poolCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || 'Antigravity';

    sessions.push({
      id: dbId,
      threadId: t3Thread?.threadId || null,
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
      calls: sessTotals.calls,
      inTok: sessTotals.inTok,
      crTok: sessTotals.crTok,
      cwTok: 0,
      outTok: sessTotals.outTok,
      thTok: sessTotals.thTok,
      rsTok: sessTotals.rsTok,
      w: sessTotals.w,
      cost: sessTotals.cost,
      save: sessTotals.save,
      avgTtftSec: sessTotals.ttftN > 0 ? sessTotals.ttftSum / sessTotals.ttftN : null,
      avgTps: sessTotals.streamSecSum > 0.1 && sessTotals.streamOutSum > 0 ? sessTotals.streamOutSum / sessTotals.streamSecSum : null,
      activeDays: activeDates.size
    });
  }

  // 2. Parse T3 Code usage-scan-cache-v*.json (Codex, Claude, Grok, Pi)
  const scanCache = scanCachePath ? loadScanCacheCached(scanCachePath) : null;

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

        const reportedCost = rec[9] !== null && rec[9] !== undefined ? Number(rec[9]) : null;
        const rateModel = rec[11] !== null && rec[11] !== undefined ? String(modelsTable[rec[11]] || '') : '';
        const modelCalls = Number(rec[14] || 1) || 1;

        const tokens = { inTok, crTok, cwTok, outTok, calls: modelCalls };
        const { rate } = resolveModelRate(model, rateModel, ratesIndex);
        const { costUsd, saveUsd, unpriced } = computeCallCostAndSavings(tokens, rate, reportedCost);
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

        const scenario = isSubagent ? 'subagent' : cwTok > 0 || modelCalls > 1 ? 'tools' : 'chat';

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
            unpriced
          }
        });
        recordRecentBurn(provider, tsMs, tokens, weighted, costUsd);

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
            threadId: t3Thread?.threadId || null,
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
        agg.models.add(model);
        agg.scenarios.add(scenario);
        agg.modelCounts.set(model, (agg.modelCounts.get(model) || 0) + inTok + outTok);
        agg.activeDates.add(dStr);
        if (tsMs < agg.firstTs) agg.firstTs = tsMs;
        if (tsMs > agg.lastTs) agg.lastTs = tsMs;
      }
    }
  }

  for (const agg of scanSessionsAgg.values()) {
    const primaryModel = [...agg.modelCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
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
      calls: agg.calls,
      inTok: agg.inTok,
      crTok: agg.crTok,
      cwTok: agg.cwTok,
      outTok: agg.outTok,
      thTok: agg.thTok,
      rsTok: agg.rsTok,
      w: agg.w,
      cost: agg.cost,
      save: agg.save,
      avgTtftSec: null,
      avgTps: null,
      activeDays: agg.activeDates.size
    });
  }

  if (dirtyDiskIndex) {
    persistDiskIndex(cachePath, diskIndex);
  }

  const providerCounts = {};
  for (const s of sessions) {
    providerCounts[s.provider] = (providerCounts[s.provider] || 0) + 1;
  }

  const payload = {
    ok: true,
    generatedAt: nowMs,
    scanDurationMs: Date.now() - startedAt,
    cacheHit: !force && agDbParsed === 0 && !dirtyDiskIndex && loaded.fromMemory,
    sources: {
      antigravityDbs: agFilesById.size,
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
    recentBurn: {
      byProviderPool: burnByPool
    }
  };
  snapshotMemoryCache = { key: snapshotKey, payload };
  return payload;
}
