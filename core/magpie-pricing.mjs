import fs from 'node:fs';
import path from 'node:path';
import { getHomeDir } from './paths.mjs';

const MAX_LEDGER_BYTES = 32 * 1024 * 1024;
// Magpie logs the request time. Codex and Claude log usage after the response.
const MATCH_WINDOW_MS = 120_000;
let cachedLedger = null;

export function getMagpieUsagePath() {
  return path.join(process.env.XDG_CONFIG_HOME || path.join(getHomeDir(), '.config'), 'magpie', 'usage.jsonl');
}

function requestKey(provider, model) {
  return `${provider}\u0000${model.toLowerCase()}`;
}

export function loadMagpiePricingIndex(filePath, signature) {
  if (!signature) return null;
  if (cachedLedger?.filePath === filePath && cachedLedger.signature === signature) return cachedLedger.index;

  const index = new Map();
  let file;
  try {
    file = fs.openSync(filePath, 'r');
    const size = fs.fstatSync(file).size;
    const offset = Math.max(0, size - MAX_LEDGER_BYTES);
    const buf = Buffer.alloc(size - offset);
    const text = buf.toString('utf8', 0, fs.readSync(file, buf, 0, buf.length, offset));
    const lines = text.split(/\r?\n/);
    if (offset > 0) lines.shift();

    for (const line of lines) {
      let row;
      try {
        row = JSON.parse(line);
      } catch {
        continue;
      }
      if (!row || !(row.status >= 200 && row.status < 300) || typeof row.req !== 'string') continue;
      if (!row.req.includes('/') && row.req !== 'codex-auto-review') continue;
      const served = row.served || row.model;
      const model = typeof served === 'string' ? served.trim().toLowerCase() : '';
      const time = Date.parse(row.t);
      if (!model || !Number.isFinite(time) || !row.agent) continue;

      const key = requestKey(row.agent, row.req);
      let route = index.get(key);
      if (!route) {
        route = { models: new Set(), sessions: new Map() };
        index.set(key, route);
      }
      route.models.add(model);
      if (typeof row.native_session !== 'string' || !row.native_session) continue;
      const calls = route.sessions.get(row.native_session) || [];
      calls.push({
        model,
        time,
        inTok: row.in ?? 0,
        crTok: row.cache_read ?? 0,
        cwTok: row.cache_write ?? 0,
        outTok: row.out ?? 0,
        reportedCost: Number.isFinite(row.cost) && row.cost >= 0 ? row.cost : null
      });
      route.sessions.set(row.native_session, calls);
    }
  } catch {
    return null;
  } finally {
    if (file !== undefined) fs.closeSync(file);
  }
  cachedLedger = { filePath, signature, index };
  return index;
}

export function resolveMagpiePricing(index, { provider, model, sessionId, tsMs, tokens }) {
  const route =
    index?.get(requestKey(provider, model)) ||
    (model === 'codex-auto-review' ? index?.get(requestKey(provider, `${provider}/${model}`)) : null);
  const candidates = route?.sessions.get(sessionId);
  if (candidates && tokens.calls === 1) {
    const matches = candidates.filter((row) =>
      Math.abs(row.time - tsMs) <= MATCH_WINDOW_MS &&
      row.inTok === tokens.inTok &&
      row.crTok === tokens.crTok &&
      row.cwTok === tokens.cwTok &&
      row.outTok === tokens.outTok
    );
    if (matches.length === 1) return { ...matches[0], estimated: false };
    // Conflicting candidates give no per-request model or reported cost.
  }
  // A review's billing can differ even when the same reviewer model was used.
  if (model === 'codex-auto-review') return null;
  if (route?.models.size === 1) {
    return { model: route.models.values().next().value, reportedCost: null, estimated: true };
  }
  // Auto routes often switch vendors. Without a matched call, the requested model
  // gives an API-equivalent estimate, even if the route has used other models.
  const requested = /^auto\/([^/]+)$/i.exec(model)?.[1];
  return requested ? { model: requested, reportedCost: null, estimated: true } : null;
}
