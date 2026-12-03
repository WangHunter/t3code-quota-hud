import fs from 'node:fs';
import path from 'node:path';

const MAX_BILLING_FILE_BYTES = 32 * 1024 * 1024;
const MATCH_WINDOW_MS = 120_000;
const DEFAULT_QUOTA_PER_USD = 500_000;
const DEFAULT_CNY_RATE = 7.25;
const SUPPORTED_EXTS = new Set(['.json', '.jsonl', '.ndjson', '.csv']);

let cachedIndex = null;

function pickField(obj, keys) {
  if (!obj || typeof obj !== 'object') return undefined;
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null && obj[k] !== '') return obj[k];
  }
  return undefined;
}

function toFiniteNumber(val) {
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  if (typeof val !== 'string') return null;
  const cleaned = val.trim().replace(/^[$¥￥,\s]+|[\s,]+$/g, '');
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function parseTimestampMs(val) {
  if (typeof val === 'number' && Number.isFinite(val)) {
    return val > 0 && val < 1e12 ? val * 1000 : val;
  }
  if (typeof val !== 'string') return null;
  const s = val.trim();
  if (!s) return null;
  if (/^\d+(\.\d+)?$/.test(s)) {
    const num = Number(s);
    if (!Number.isFinite(num) || num <= 0) return null;
    return num < 1e12 ? num * 1000 : num;
  }
  const parsed = Date.parse(s);
  if (Number.isFinite(parsed)) return parsed;
  // Handle "YYYY-MM-DD HH:mm:ss" as local time
  const normalized = s.replace(' ', 'T');
  const local = Date.parse(normalized);
  return Number.isFinite(local) ? local : null;
}

function parseCsvRows(text) {
  const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && clean[i + 1] === '\n') i += 1;
      row.push(field);
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    if (row.some((c) => c.trim() !== '')) rows.push(row);
  }
  if (rows.length < 2) return [];

  const headers = rows[0].map((h) => h.trim());
  const out = [];
  for (let i = 1; i < rows.length; i += 1) {
    const cols = rows[i];
    const obj = {};
    for (let j = 0; j < headers.length; j += 1) {
      if (headers[j]) obj[headers[j]] = cols[j] ?? '';
    }
    out.push(obj);
  }
  return out;
}

function extractRawRows(rawText, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const text = rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText;

  if (ext === '.csv') return parseCsvRows(text);

  if (ext === '.jsonl' || ext === '.ndjson') {
    const rows = [];
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const obj = JSON.parse(trimmed);
        if (obj && typeof obj === 'object') rows.push(obj);
      } catch {
        // skip malformed line
      }
    }
    return rows;
  }

  const parsed = JSON.parse(text);
  if (Array.isArray(parsed)) return parsed;
  if (parsed && typeof parsed === 'object') {
    for (const key of ['data', 'items', 'logs', 'records', 'list']) {
      if (Array.isArray(parsed[key])) return parsed[key];
      if (parsed[key] && typeof parsed[key] === 'object') {
        for (const sub of ['items', 'logs', 'records', 'list', 'data']) {
          if (Array.isArray(parsed[key][sub])) return parsed[key][sub];
        }
      }
    }
  }
  return [];
}

function normalizeModelName(val) {
  if (typeof val !== 'string') return '';
  const trimmed = val.trim().toLowerCase();
  if (!trimmed) return '';
  if (trimmed === 'codex/codex-auto-review') return 'codex-auto-review';
  return trimmed;
}

function normalizeProvider(val, fallback = '') {
  const s = String(val || fallback || '').trim().toLowerCase();
  if (!s) return '';
  if (s.includes('codex') || s.includes('openai')) return 'codex';
  if (s.includes('claude') || s.includes('anthropic')) return 'claude';
  if (s.includes('antigravity') || s.includes('gemini')) return 'antigravity';
  return s;
}

function normalizeBillingRecord(raw, options = {}) {
  if (!raw || typeof raw !== 'object') return null;

  const statusVal = pickField(raw, ['status', 'http_status', 'code']);
  const statusNum = toFiniteNumber(statusVal);
  if (statusNum !== null && (statusNum < 200 || statusNum >= 300)) return null;

  const tsMs = parseTimestampMs(
    pickField(raw, ['tsMs', 'ts', 'timestamp', 'created_at', 'createdAt', 'time', 't', 'date', '日期', '时间'])
  );
  if (!Number.isFinite(tsMs) || tsMs <= 0) return null;

  const model = normalizeModelName(
    pickField(raw, ['model', 'model_name', 'modelName', 'req', 'request_model', '模型'])
  );
  if (!model) return null;

  const servedModel = normalizeModelName(
    pickField(raw, ['servedModel', 'served', 'served_model', 'actual_model', 'upstream_model'])
  );

  const quotaPerUsd = Number(options.quotaPerUsd) > 0 ? Number(options.quotaPerUsd) : DEFAULT_QUOTA_PER_USD;
  const cnyRate = Number(options.cnyRate) > 0 ? Number(options.cnyRate) : DEFAULT_CNY_RATE;

  let costUsd = toFiniteNumber(
    pickField(raw, ['costUsd', 'cost_usd', 'cost', 'usd', 'spend', 'amount', '金额'])
  );
  if (costUsd === null) {
    const costCny = toFiniteNumber(pickField(raw, ['costCny', 'cost_cny', 'cny', 'rmb', '人民币']));
    if (costCny !== null && costCny >= 0) costUsd = costCny / cnyRate;
  }
  if (costUsd === null) {
    const quota = toFiniteNumber(pickField(raw, ['quota', 'quota_used', '消耗额度']));
    if (quota !== null && quota >= 0) costUsd = quota / quotaPerUsd;
  }
  if (costUsd !== null && costUsd < 0) costUsd = null;

  const inTok = toFiniteNumber(
    pickField(raw, ['inTok', 'in', 'input_tokens', 'prompt_tokens', 'promptTokens', '输入', '输入Token'])
  );
  const crTok = toFiniteNumber(
    pickField(raw, ['crTok', 'cache_read', 'cache_read_input_tokens', 'cached_tokens', 'cached_input_tokens', '缓存读取'])
  );
  const cwTok = toFiniteNumber(
    pickField(raw, ['cwTok', 'cache_write', 'cache_creation_input_tokens', '缓存写入'])
  );
  const outTok = toFiniteNumber(
    pickField(raw, ['outTok', 'out', 'output_tokens', 'completion_tokens', 'completionTokens', '输出', '输出Token'])
  );

  if (costUsd === null && !servedModel) return null;
  if (inTok === null || outTok === null) return null;

  const provider = normalizeProvider(pickField(raw, ['provider', 'agent']), options.provider || '');
  const sessionId = String(
    pickField(raw, ['sessionId', 'session_id', 'native_session', 'session']) || ''
  ).trim();
  const requestId = String(
    pickField(raw, ['requestId', 'request_id', 'trace_id', 'id']) || ''
  ).trim();

  return {
    tsMs: Math.round(tsMs),
    model,
    servedModel: servedModel || null,
    provider: provider || null,
    sessionId: sessionId || null,
    requestId: requestId || null,
    inTok: Math.max(0, Math.round(inTok)),
    crTok: crTok !== null ? Math.max(0, Math.round(crTok)) : null,
    cwTok: cwTok !== null ? Math.max(0, Math.round(cwTok)) : null,
    outTok: Math.max(0, Math.round(outTok)),
    costUsd
  };
}

/**
 * Parse a local relay billing export (JSON, JSONL, or CSV) into normalized records.
 */
export function parseRelayBillingContent(rawText, filePath = 'billing.json', options = {}) {
  const rawRows = extractRawRows(rawText, filePath);
  const records = [];
  let skipped = 0;
  for (const row of rawRows) {
    const rec = normalizeBillingRecord(row, options);
    if (rec) records.push(rec);
    else skipped += 1;
  }
  return { records, totalRows: rawRows.length, skipped };
}

/**
 * Compute a lightweight change signature for all supported billing files in billingDir.
 */
export function computeRelayBillingDirSig(billingDir) {
  if (!billingDir || !fs.existsSync(billingDir)) return '';
  const parts = [];
  try {
    const entries = fs.readdirSync(billingDir, { withFileTypes: true })
      .filter((e) => e.isFile() && SUPPORTED_EXTS.has(path.extname(e.name).toLowerCase()))
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(billingDir, entry.name);
      const st = fs.statSync(full);
      parts.push(`${entry.name}:${st.size}:${Math.floor(st.mtimeMs)}`);
    }
  } catch {
    return '';
  }
  return parts.join('|');
}

/**
 * Load and index all relay billing files in billingDir, cached by directory signature.
 */
export function loadRelayBillingIndex(billingDir, signature = computeRelayBillingDirSig(billingDir)) {
  if (!billingDir || !signature) return null;
  if (cachedIndex?.billingDir === billingDir && cachedIndex.signature === signature) {
    return cachedIndex.index;
  }

  const byModel = new Map();
  let rowSeq = 0;
  try {
    const entries = fs.readdirSync(billingDir, { withFileTypes: true })
      .filter((e) => e.isFile() && SUPPORTED_EXTS.has(path.extname(e.name).toLowerCase()))
      .sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      const full = path.join(billingDir, entry.name);
      const st = fs.statSync(full);
      if (st.size <= 0 || st.size > MAX_BILLING_FILE_BYTES) continue;
      const rawText = fs.readFileSync(full, 'utf8');
      const { records } = parseRelayBillingContent(rawText, full);
      for (const rec of records) {
        const entryWithId = { ...rec, _uid: ++rowSeq };
        let list = byModel.get(rec.model);
        if (!list) {
          list = [];
          byModel.set(rec.model, list);
        }
        list.push(entryWithId);
      }
    }
  } catch {
    return null;
  }

  for (const list of byModel.values()) {
    list.sort((a, b) => a.tsMs - b.tsMs);
  }
  const index = { byModel, totalRecords: rowSeq };
  cachedIndex = { billingDir, signature, index };
  return index;
}

function lowerBoundByTs(list, minTs) {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].tsMs < minTs) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function tokensMatch(rec, tokens) {
  if (rec.outTok !== tokens.outTok) return false;
  if (rec.cwTok !== null && rec.cwTok !== tokens.cwTok) return false;
  if (rec.crTok !== null) {
    if (rec.crTok !== tokens.crTok) return false;
    return rec.inTok === tokens.inTok || rec.inTok === tokens.inTok + tokens.crTok;
  }
  // Bills without a separate cache-read column may report either uncached input or total prompt tokens.
  return rec.inTok === tokens.inTok || rec.inTok === tokens.inTok + tokens.crTok;
}

/**
 * Match one usage-scan call against imported relay billing records.
 */
export function resolveRelayBilling(index, { provider, model, sessionId, tsMs, tokens }, usedSet = null) {
  if (!index?.byModel || !model || tokens?.calls !== 1) return null;
  const list = index.byModel.get(normalizeModelName(model));
  if (!list || list.length === 0) return null;

  const minTs = tsMs - MATCH_WINDOW_MS;
  const maxTs = tsMs + MATCH_WINDOW_MS;
  const matches = [];
  for (let i = lowerBoundByTs(list, minTs); i < list.length; i += 1) {
    const rec = list[i];
    if (rec.tsMs > maxTs) break;
    if (usedSet?.has(rec._uid)) continue;
    if (rec.provider && provider && rec.provider !== provider) continue;
    if (rec.sessionId && sessionId && rec.sessionId !== sessionId) continue;
    if (!tokensMatch(rec, tokens)) continue;
    matches.push(rec);
  }
  if (matches.length === 0) return null;

  matches.sort((a, b) => Math.abs(a.tsMs - tsMs) - Math.abs(b.tsMs - tsMs));
  const best = matches[0];
  if (matches.length > 1) {
    const sameCost = matches.every((m) => m.costUsd === best.costUsd && m.servedModel === best.servedModel);
    if (!sameCost) return null;
  }
  usedSet?.add(best._uid);
  return {
    model: best.servedModel || best.model,
    reportedCost: best.costUsd,
    estimated: false
  };
}

/**
 * Parse a billing export file and persist normalized JSONL into billingDir.
 */
export function importRelayBillingFile(sourcePath, billingDir, options = {}) {
  const rawText = fs.readFileSync(sourcePath, 'utf8');
  const parsed = parseRelayBillingContent(rawText, sourcePath, options);
  const baseName = path.basename(sourcePath, path.extname(sourcePath)).replace(/[^a-zA-Z0-9._-]+/g, '_');
  const outName = `${baseName || 'relay-billing'}.normalized.jsonl`;
  const outPath = path.join(billingDir, outName);

  if (!options.dryRun && parsed.records.length > 0) {
    fs.mkdirSync(billingDir, { recursive: true });
    const content = parsed.records.map((r) => JSON.stringify(r)).join('\n') + '\n';
    fs.writeFileSync(outPath, content, 'utf8');
  }
  return { ...parsed, outPath };
}
