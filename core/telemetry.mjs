import fs from 'node:fs';
import path from 'node:path';
import {
  getAntigravityConversationDirs,
  getClaudeProjectDirs,
  getCodexSessionDirs,
  getT3StateDbPath
} from './paths.mjs';
import { parseGenMetadataRow, parseProtoMap } from './proto.mjs';

let DatabaseSync = null;
try {
  const sqliteMod = await import('node:sqlite');
  if (typeof sqliteMod?.DatabaseSync === 'function') {
    DatabaseSync = sqliteMod.DatabaseSync;
  }
} catch {
  DatabaseSync = null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const antigravityMetricsCache = new Map();
const jsonlMetricsCache = new Map();
const sessionPathIndex = new Map(); // sessionId -> { path, checkedAt }

export function hasSqliteSupport() {
  return Boolean(DatabaseSync);
}

function getFileSig(filePath) {
  try {
    const st = fs.statSync(filePath);
    let walSig = '';
    try {
      const wst = fs.statSync(`${filePath}-wal`);
      walSig = `|w:${wst.size}:${Math.floor(wst.mtimeMs)}`;
    } catch {
      // no wal
    }
    return `${st.size}:${Math.floor(st.mtimeMs)}${walSig}`;
  } catch {
    return null;
  }
}

function withReadOnlyDb(dbPath, fn) {
  if (!DatabaseSync || !dbPath || !fs.existsSync(dbPath)) return null;
  const db = new DatabaseSync(dbPath, { readOnly: true, timeout: 200 });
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

export function inferContextWindowForModel(model) {
  const m = String(model || '').toLowerCase();
  if (!m) return 200000;
  if (m.includes('gemini-4') || m.includes('gemini-3') || m.includes('gemini-2.5') || m.includes('gemini-pro')) {
    return 1048576;
  }
  if (m.includes('[1m]')) return 1000000;
  if (m.includes('claude')) return 200000;
  if (m.includes('gpt-6') || m.includes('gpt-5')) return 400000;
  if (m.includes('gpt-4') || m.includes('o3') || m.includes('o1')) return 200000;
  return 200000;
}

function readCodexResponseTiming(db, threadId, runId) {
  const updates = db.prepare(
    `SELECT json_extract(payload_json, '$.id') AS itemId,
            json_extract(payload_json, '$.updatedAt') AS at,
            json_extract(payload_json, '$.completedAt') AS completedAt,
            length(json_extract(payload_json, '$.text')) AS chars
     FROM orchestration_events
     WHERE stream_id = ? AND event_type = 'turn-item.updated'
       AND json_extract(payload_json, '$.runId') = ?
       AND json_extract(payload_json, '$.type') = 'assistant_message'
       AND length(json_extract(payload_json, '$.text')) > 0
     ORDER BY sequence`
  ).all(threadId, runId);

  let firstAssistantTextAt = null;
  const streams = new Map();
  for (const item of updates) {
    const ts = Date.parse(item.at);
    if (!item.itemId || !Number.isFinite(ts)) continue;
    if (!firstAssistantTextAt) firstAssistantTextAt = item.at;
    const stream = streams.get(item.itemId);
    if (!stream) {
      streams.set(item.itemId, { firstAt: ts, firstChars: item.chars, lastAt: ts, chars: item.chars, complete: Boolean(item.completedAt) });
    } else if (!stream.complete) {
      if (item.chars > stream.chars && ts > stream.lastAt) {
        stream.lastAt = ts;
        stream.chars = item.chars;
      }
      stream.complete = Boolean(item.completedAt);
    }
  }

  let streamSec = 0;
  let streamedChars = 0;
  for (const stream of streams.values()) {
    const duration = (stream.lastAt - stream.firstAt) / 1000;
    if (duration < 0.05) continue;
    streamSec += duration;
    streamedChars += stream.chars - stream.firstChars;
  }
  // Convert growing text to an approximate token count over the same time spans.
  return { firstAssistantTextAt, streamSec, streamingTps: streamSec > 0 ? streamedChars / 3 / streamSec : null };
}

/**
 * Resolve T3 Code thread metadata + native provider session/thread ID + contextUsage
 * from C:\Users\<user>\.t3\userdata\statev2.sqlite (strictly read-only).
 */
// 运行中状态但超过该时长无任何事件，视为孤儿 run（已结束）
const STALE_RUN_IDLE_MS = 10 * 60 * 1000;

export function resolveThreadContext(threadId, customStateDbPath = null) {
  if (!threadId || typeof threadId !== 'string') return null;
  const stateDbPath = customStateDbPath || getT3StateDbPath();
  if (!DatabaseSync || !fs.existsSync(stateDbPath)) return null;

  try {
    return withReadOnlyDb(stateDbPath, (db) => {
      const threadRow = db
        .prepare(
          'SELECT thread_id, title, model_selection_json, updated_at FROM projection_threads WHERE thread_id = ? LIMIT 1'
        )
        .get(threadId);

      const sessionRow = db
        .prepare(
          'SELECT status, provider_name, provider_session_id, provider_thread_id, provider_instance_id, active_turn_id FROM projection_thread_sessions WHERE thread_id = ? LIMIT 1'
        )
        .get(threadId);

      const ptRow = db
        .prepare(
          'SELECT provider_thread_id, provider, driver, provider_instance_id, provider_session_id, payload_json, updated_at FROM orchestration_v2_projection_provider_threads WHERE thread_id = ? ORDER BY updated_at DESC LIMIT 1'
        )
        .get(threadId);

      const ptPayload = safeJsonParse(ptRow?.payload_json, {});
      const modelSel = safeJsonParse(threadRow?.model_selection_json, {});

      // Check latest run & turns from orchestration_events for this thread
      let latestRun = null;
      let runCount = 0;
      let lastTurnDurationSec = null;
      let latestProviderThreadEvt = null;
      try {
        const runCntRow = db
          .prepare(
            "SELECT COUNT(DISTINCT json_extract(payload_json, '$.id')) AS c FROM orchestration_events WHERE stream_id = ? AND event_type = 'run.created'"
          )
          .get(threadId);
        runCount = Number(runCntRow?.c || 0);

        const lastRunRow = db
          .prepare(
            "SELECT payload_json FROM orchestration_events WHERE stream_id = ? AND event_type = 'run.updated' ORDER BY sequence DESC LIMIT 1"
          )
          .get(threadId);
        if (lastRunRow) {
          latestRun = safeJsonParse(lastRunRow.payload_json, null);
          // 孤儿 run：状态停留在 running，但线程已长时间没有任何活动事件（会话实际已结束/中断）
          if (latestRun?.status === 'running') {
            const actRow = db
              .prepare(
                "SELECT occurred_at FROM orchestration_events WHERE stream_id = ? AND event_type != 'thread.visit-recorded' ORDER BY sequence DESC LIMIT 1"
              )
              .get(threadId);
            const lastActMs = Date.parse(actRow?.occurred_at);
            if (Number.isFinite(lastActMs) && Date.now() - lastActMs > STALE_RUN_IDLE_MS) {
              latestRun = { ...latestRun, status: 'stale', completedAt: new Date(lastActMs).toISOString() };
            }
          }
          if (latestRun?.startedAt) {
            const startMs = Date.parse(latestRun.startedAt);
            // 仅运行中的 run 才用当前时间；已结束但缺少 completedAt 时用 updatedAt，避免时长无限增长
            const stillRunning = latestRun.status === 'running';
            const endMs = latestRun.completedAt
              ? Date.parse(latestRun.completedAt)
              : stillRunning
                ? Date.now()
                : Date.parse(latestRun.updatedAt);
            if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs) {
              lastTurnDurationSec = (endMs - startMs) / 1000;
            }
          }
        }

        const lastPtEvtRow = db
          .prepare(
            "SELECT payload_json FROM orchestration_events WHERE stream_id = ? AND event_type = 'provider-thread.updated' ORDER BY sequence DESC LIMIT 1"
          )
          .get(threadId);
        if (lastPtEvtRow) {
          latestProviderThreadEvt = safeJsonParse(lastPtEvtRow.payload_json, null);
        }
      } catch {
        // tolerate schema variations
      }

      const nativeThreadId =
        latestProviderThreadEvt?.nativeThreadRef?.nativeId ||
        ptPayload?.nativeThreadRef?.nativeId ||
        sessionRow?.provider_thread_id ||
        null;

      const providerInstanceId =
        latestRun?.providerInstanceId ||
        latestRun?.modelSelection?.instanceId ||
        modelSel?.instanceId ||
        latestProviderThreadEvt?.providerInstanceId ||
        ptRow?.provider_instance_id ||
        sessionRow?.provider_instance_id ||
        null;

      const driver =
        latestProviderThreadEvt?.driver ||
        latestProviderThreadEvt?.nativeThreadRef?.driver ||
        ptPayload?.nativeThreadRef?.driver ||
        ptRow?.driver ||
        ptRow?.provider ||
        sessionRow?.provider_name ||
        null;

      const model =
        latestRun?.modelSelection?.model ||
        modelSel?.model ||
        null;

      const ctxUsage =
        latestProviderThreadEvt?.contextUsage ||
        ptPayload?.contextUsage ||
        null;

      let codexResponseTiming = null;
      if (driver === 'codex' && latestRun?.id) {
        try {
          codexResponseTiming = readCodexResponseTiming(db, threadId, latestRun.id);
        } catch {
          // Older state databases may lack assistant item events.
        }
      }

      if (!threadRow && !sessionRow && !ptRow && !latestRun) {
        return null;
      }

      return {
        threadId,
        title: threadRow?.title || '',
        providerInstanceId,
        driver,
        model,
        nativeThreadId,
        providerSessionId:
          latestProviderThreadEvt?.providerSessionId ||
          ptRow?.provider_session_id ||
          sessionRow?.provider_session_id ||
          null,
        status: latestRun?.status || sessionRow?.status || 'idle',
        isRunning: (latestRun?.status || sessionRow?.status) === 'running',
        runCount,
        lastRunId: latestRun?.id || null,
        lastRunOrdinal: Number(latestRun?.ordinal || ptPayload?.lastRunOrdinal || 0),
        lastRunStartedAtMs: Date.parse(latestRun?.startedAt) || null,
        lastRunCompletedAtMs: Date.parse(latestRun?.completedAt) || null,
        lastTurnDurationSec,
        codexResponseTiming,
        contextUsage:
          ctxUsage && Number.isFinite(Number(ctxUsage.usedTokens))
            ? {
                usedTokens: Number(ctxUsage.usedTokens),
                maxTokens: Number(ctxUsage.maxTokens) || inferContextWindowForModel(model)
              }
            : null
      };
    });
  } catch {
    return null;
  }
}

function findAntigravityDbPath(nativeThreadId, customDirs = null) {
  if (!nativeThreadId || !UUID_RE.test(nativeThreadId)) return null;
  const dirs = customDirs || getAntigravityConversationDirs();
  for (const dir of dirs) {
    const candidate = path.join(dir, `${nativeThreadId}.db`);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

/**
 * Parse Antigravity conversation SQLite DB (gen_metadata + steps) to produce
 * rich turn-level and session-level telemetry matching the reference UI.
 */
export function parseAntigravityConversationMetrics(nativeThreadId, customDirs = null) {
  const dbPath = findAntigravityDbPath(nativeThreadId, customDirs);
  if (!dbPath) return null;
  const sig = getFileSig(dbPath);
  if (!sig) return null;

  const cached = antigravityMetricsCache.get(dbPath);
  if (cached && cached.sig === sig) return cached.data;

  try {
    const data = withReadOnlyDb(dbPath, (db) => {
      const rows = db.prepare('SELECT idx, data FROM gen_metadata ORDER BY idx ASC').all();
      if (!rows || rows.length === 0) return null;

      // Antigravity trajectory step types:
      // step_type = 14 -> USER_INPUT, step_type = 15 -> PLANNER_RESPONSE (1:1 with gen_metadata calls)
      let userTurnsCount = 0;
      let rawTurnSteps = null;
      let turnStartedAtMs = null;
      try {
        const userStat = db
          .prepare('SELECT COUNT(*) AS cnt, COALESCE(MAX(idx), -1) AS lastIdx FROM steps WHERE step_type = 14')
          .get();
        userTurnsCount = Number(userStat?.cnt || 0);
        const lastUserIdx = Number(userStat?.lastIdx ?? -1);
        const turnStat = db
          .prepare('SELECT COUNT(*) AS cnt FROM steps WHERE step_type = 15 AND idx > ?')
          .get(lastUserIdx);
        if (lastUserIdx >= 0) {
          rawTurnSteps = Number(turnStat?.cnt || 0);
          const userStep = db.prepare('SELECT metadata FROM steps WHERE idx = ?').get(lastUserIdx);
          const createdAt = parseProtoMap(userStep?.metadata).get(1);
          if (createdAt instanceof Uint8Array) {
            const timestamp = parseProtoMap(createdAt);
            const seconds = Number(timestamp.get(1));
            if (seconds > 0) {
              turnStartedAtMs = seconds * 1000 + Math.floor(Number(timestamp.get(2) || 0) / 1e6);
            }
          }
        }
      } catch {
        // ignore if steps table absent
      }

      const calls = [];
      let totalIn = 0;
      let totalCache = 0;
      let totalOut = 0;
      let totalThink = 0;
      let totalResp = 0;
      let maxCtxWindow = 0;
      let latestModelSlug = '';

      for (const r of rows) {
        const p = parseGenMetadataRow(r);
        if (p.ctx <= 0 && p.outTok <= 0) continue;
        calls.push(p);
        totalIn += p.inTok;
        totalCache += p.cacheRead;
        totalOut += p.outTok;
        totalThink += p.thinkTok;
        totalResp += p.respTok;
        if (p.maxCtx > maxCtxWindow) maxCtxWindow = p.maxCtx;
        if (p.modelSlug) latestModelSlug = p.modelSlug;
      }

      if (calls.length === 0) return null;

      const lastCall = calls[calls.length - 1];
      const prevCall = calls.length >= 2 ? calls[calls.length - 2] : null;

      const turnCount = Math.max(1, userTurnsCount || 1);
      const turnCalls = calls.slice(calls.length - Math.min(calls.length, rawTurnSteps ?? 1));

      const turnOutTok = turnCalls.reduce((acc, c) => acc + c.outTok, 0);
      const turnThinkTok = turnCalls.reduce((acc, c) => acc + c.thinkTok, 0);
      const turnRespTok = turnCalls.reduce((acc, c) => acc + c.respTok, 0);
      const turnInTok = turnCalls.reduce((acc, c) => acc + c.inTok, 0);
      const turnCacheRead = turnCalls.reduce((acc, c) => acc + c.cacheRead, 0);
      const firstCallTtftSec = rawTurnSteps > 0 && turnCalls[0]?.ttftSec > 0 ? turnCalls[0].ttftSec : null;
      const turnStreamSec = turnCalls.reduce((acc, c) => acc + c.streamSec, 0);

      // Generation speed uses the total output and generation time of the model calls.
      const streamingTps = turnStreamSec > 0.05 && turnOutTok > 0 ? turnOutTok / turnStreamSec : null;

      const ctxUsed = lastCall.ctx > 0 ? lastCall.ctx : lastCall.estCtx;
      const ctxMax = maxCtxWindow || lastCall.maxCtx || inferContextWindowForModel(latestModelSlug);
      const ctxPct = ctxMax > 0 ? Math.min(100, (ctxUsed / ctxMax) * 100) : 0;

      // Net delta in context for current turn
      const beforeTurnCall =
        turnCalls.length < calls.length ? calls[calls.length - turnCalls.length - 1] : null;
      const turnNetDeltaTok = beforeTurnCall
        ? Math.max(0, ctxUsed - beforeTurnCall.ctx + lastCall.outTok)
        : prevCall
          ? Math.max(0, ctxUsed - prevCall.ctx + lastCall.outTok)
          : ctxUsed + turnOutTok;

      const turnCacheDenom = turnInTok + turnCacheRead;
      const turnCacheRatePct = turnCacheDenom > 0 ? (turnCacheRead / turnCacheDenom) * 100 : null;

      const sessionCacheDenom = totalIn + totalCache;
      const avgCacheRatePct = sessionCacheDenom > 0 ? (totalCache / sessionCacheDenom) * 100 : null;

      const outBreakdownDenom = turnThinkTok + turnRespTok;
      const thinkUnreported = turnCalls.every((c) => c.thinkUnreported);
      let thinkPct = null;
      let respPct = null;
      if (!thinkUnreported && outBreakdownDenom > 0) {
        thinkPct = Math.round((turnThinkTok / outBreakdownDenom) * 100);
        respPct = 100 - thinkPct;
      } else if (!thinkUnreported && turnOutTok > 0 && turnThinkTok > 0) {
        thinkPct = Math.min(100, Math.round((turnThinkTok / turnOutTok) * 100));
        respPct = 100 - thinkPct;
      }

      return {
        source: 'antigravity-sqlite',
        model: latestModelSlug || null,
        currentTurn: {
          turnIndex: turnCount,
          stepCount: turnCalls.length,
          startedAtMs: turnStartedAtMs,
          elapsedSec: null,
          streamingTps,
          e2eTps: null,
          ttftSec: firstCallTtftSec,
          streamSec: turnStreamSec > 0 ? turnStreamSec : null,
          totalSec: null,
          netDeltaTok: turnCalls.length > 0 ? turnNetDeltaTok : null,
          cacheRatePct: turnCacheRatePct,
          thinkTok: turnThinkTok,
          respTok: turnRespTok > 0 ? turnRespTok : Math.max(0, turnOutTok - turnThinkTok),
          outTok: turnOutTok,
          thinkPct,
          respPct,
          thinkUnreported
        },
        session: {
          turnCount,
          callCount: calls.length,
          ctxUsedTok: ctxUsed,
          ctxMaxTok: ctxMax,
          ctxPct,
          avgCacheRatePct,
          totalInTok: totalIn,
          totalCacheReadTok: totalCache,
          totalOutTok: totalOut,
          totalThinkTok: totalThink,
          totalRespTok: totalResp
        }
      };
    });

    if (data) {
      antigravityMetricsCache.set(dbPath, { sig, data });
      if (antigravityMetricsCache.size > 64) {
        const oldest = antigravityMetricsCache.keys().next().value;
        antigravityMetricsCache.delete(oldest);
      }
    }
    return data;
  } catch {
    return cached?.data || null;
  }
}

function findSessionJsonl(dirs, targetId, maxDepth = 4) {
  if (!targetId) return null;
  const cached = sessionPathIndex.get(targetId);
  if (cached && fs.existsSync(cached.path)) return cached.path;
  if (cached && Date.now() - cached.checkedAt < 10000) return null;

  const needle = String(targetId).toLowerCase();
  let found = null;

  function walk(dir, depth) {
    if (found || depth > maxDepth || !fs.existsSync(dir)) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (found) return;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        walk(full, depth + 1);
      } else if (e.name.toLowerCase().endsWith('.jsonl') && e.name.toLowerCase().includes(needle)) {
        found = full;
      }
    }
  }

  for (const d of dirs) walk(d, 0);
  sessionPathIndex.set(targetId, { path: found, checkedAt: Date.now() });
  return found;
}

/**
 * Parse Codex rollout JSONL for token telemetry & rate limits.
 */
export function parseCodexSessionMetrics(sessionId, customDirs = null) {
  if (!sessionId) return null;
  const fp = findSessionJsonl(customDirs || getCodexSessionDirs(), sessionId, 4);
  if (!fp) return null;
  const sig = getFileSig(fp);
  if (!sig) return null;

  const cached = jsonlMetricsCache.get(fp);
  if (cached && cached.sig === sig) return cached.data;

  try {
    const lines = fs.readFileSync(fp, 'utf8').split(/\r?\n/).filter(Boolean);
    let turnCount = 0;
    let callCount = 0;
    let latestTotal = null;
    let latestLast = null;
    let prevTotal = null;
    let ctxWindow = 0;
    let latestRateLimits = null;
    let turnStartTs = null;
    let turnSampleTs = null;
    let turnStartUsage = null;
    let taskStarted = false;
    let taskId = null;
    let taskTiming = null;
    let turnCompletedAtMs = null;
    let turnStepCount = 0;
    let prevTurnCtx = null;
    let model = null;

    for (const line of lines) {
      const obj = safeJsonParse(line);
      if (!obj) continue;
      const ts = obj.timestamp ? Date.parse(obj.timestamp) : NaN;
      if (obj.type === 'session_meta' && obj.payload?.model) {
        model = obj.payload.model;
      }
      if (obj.type !== 'event_msg') continue;

      const event = obj.payload;
      const startsTask = event?.type === 'task_started';
      if (startsTask || (event?.type === 'user_message' && !taskStarted)) {
        // Older rollouts can log the same turn as a user message and a task start.
        const followsLegacyStart = startsTask && !taskStarted && !taskTiming && turnCount > 0 && turnStepCount === 0;
        if (!followsLegacyStart) turnCount += 1;
        turnStepCount = 0;
        turnStartTs = Number.isFinite(ts) ? ts : null;
        turnSampleTs = null;
        turnStartUsage = latestTotal;
        prevTurnCtx = latestLast?.input_tokens ?? null;
        taskStarted = startsTask;
        taskId = startsTask ? event.turn_id : null;
        taskTiming = null;
        turnCompletedAtMs = null;
      }
      if ((event?.type === 'task_complete' || event?.type === 'turn_aborted') &&
          (!taskId || !event.turn_id || taskId === event.turn_id)) {
        taskStarted = false;
        taskTiming = event;
        turnCompletedAtMs = Number.isFinite(ts) ? ts : null;
      }
      if (event?.type === 'token_count') {
        const info = event.info;
        if (event.rate_limits) latestRateLimits = event.rate_limits;
        if (info?.total_token_usage) {
          // Deduplicate consecutive identical total_token_usage snapshots
          const tTotal = Number(info.total_token_usage.total_tokens || 0);
          const pTotal = Number(latestTotal?.total_tokens || -1);
          if (tTotal !== pTotal) {
            prevTotal = latestTotal;
            latestTotal = info.total_token_usage;
            latestLast = info.last_token_usage || null;
            callCount += 1;
            turnStepCount += 1;
            if (Number.isFinite(ts)) turnSampleTs = ts;
          }
          if (Number(info.model_context_window || 0) > 0) {
            ctxWindow = Number(info.model_context_window);
          }
        }
      }
    }

    if (!latestTotal) return null;

    const totalIn = Number(latestTotal.input_tokens || 0);
    const totalCache = Number(latestTotal.cached_input_tokens || 0);
    const totalOut = Number(latestTotal.output_tokens || 0);
    const totalReason = Number(latestTotal.reasoning_output_tokens || 0);

    const lastIn = Number(latestLast?.input_tokens || 0);
    const lastCache = Number(latestLast?.cached_input_tokens || 0);
    const lastOut = Number(latestLast?.output_tokens || 0);
    const lastReason = Number(latestLast?.reasoning_output_tokens || 0);

    const baseline = turnCount > 0 ? turnStartUsage : prevTotal;
    const effectiveOut = turnCount > 0 || baseline
      ? Math.max(0, totalOut - Number(baseline?.output_tokens || 0))
      : lastOut;
    const effectiveReason = turnCount > 0 || baseline
      ? Math.max(0, totalReason - Number(baseline?.reasoning_output_tokens || 0))
      : lastReason;
    const effectiveResp = Math.max(0, effectiveOut - effectiveReason);

    const thinkPct = effectiveOut > 0 ? Math.min(100, Math.round((effectiveReason / effectiveOut) * 100)) : null;
    const respPct = thinkPct !== null ? 100 - thinkPct : null;

    const turnCacheRatePct = turnStepCount > 0 && lastIn > 0 ? (lastCache / lastIn) * 100 : null;
    const avgCacheRatePct = totalIn > 0 ? (totalCache / totalIn) * 100 : null;

    const ctxUsed = Number.isFinite(latestLast?.input_tokens) ? lastIn : null;
    const ctxMax = ctxWindow || inferContextWindowForModel(model);
    const ctxPct = ctxMax > 0 ? Math.min(100, ((ctxUsed ?? 0) / ctxMax) * 100) : 0;

    const sampledElapsedSec =
      turnStartTs !== null && turnSampleTs !== null && turnSampleTs > turnStartTs
        ? (turnSampleTs - turnStartTs) / 1000
        : null;
    const durationMs = taskTiming?.duration_ms;
    const ttftMs = taskTiming?.time_to_first_token_ms;
    const completedElapsedSec = Number.isFinite(durationMs) && durationMs > 0
      ? durationMs / 1000
      : turnStartTs !== null && turnCompletedAtMs !== null && turnCompletedAtMs >= turnStartTs
        ? (turnCompletedAtMs - turnStartTs) / 1000
        : null;
    const turnElapsedSec = completedElapsedSec ?? sampledElapsedSec;
    const ttftSec = Number.isFinite(ttftMs) && ttftMs > 0 ? ttftMs / 1000 : null;
    const e2eTps = turnElapsedSec && turnElapsedSec > 0.1 && effectiveOut > 0 ? effectiveOut / turnElapsedSec : null;

    const data = {
      source: 'codex-jsonl',
      model,
      rateLimits: latestRateLimits,
      currentTurn: {
        turnIndex: Math.max(1, turnCount),
        stepCount: turnStepCount,
        startedAtMs: turnStartTs,
        completedAtMs: turnCompletedAtMs,
        elapsedSec: turnElapsedSec,
        streamingTps: null,
        e2eTps,
        ttftSec,
        streamSec: null,
        totalSec: turnElapsedSec,
        netDeltaTok: turnStepCount > 0 && ctxUsed !== null && Number.isFinite(prevTurnCtx)
          ? ctxUsed - prevTurnCtx : null,
        cacheRatePct: turnCacheRatePct,
        thinkTok: effectiveReason,
        respTok: effectiveResp,
        outTok: effectiveOut,
        thinkPct,
        respPct,
        thinkUnreported: false
      },
      session: {
        turnCount: Math.max(1, turnCount),
        callCount: Math.max(1, callCount),
        ctxUsedTok: ctxUsed,
        ctxMaxTok: ctxMax,
        ctxPct,
        avgCacheRatePct,
        totalInTok: totalIn,
        totalCacheReadTok: totalCache,
        totalOutTok: totalOut,
        totalThinkTok: totalReason,
        totalRespTok: Math.max(0, totalOut - totalReason)
      }
    };

    jsonlMetricsCache.set(fp, { sig, data });
    return data;
  } catch {
    return cached?.data || null;
  }
}

/**
 * Parse Claude Code project JSONL for token telemetry.
 */
export function parseClaudeSessionMetrics(sessionId, customDirs = null) {
  if (!sessionId) return null;
  const fp = findSessionJsonl(customDirs || getClaudeProjectDirs(), sessionId, 4);
  if (!fp) return null;
  const sig = getFileSig(fp);
  if (!sig) return null;

  const cached = jsonlMetricsCache.get(fp);
  if (cached && cached.sig === sig) return cached.data;

  try {
    const lines = fs.readFileSync(fp, 'utf8').split(/\r?\n/).filter(Boolean);
    const msgById = new Map();
    let turnCount = 0;
    let lastUserTs = null;
    let lastAssistantTs = null;
    let model = null;

    for (const line of lines) {
      const obj = safeJsonParse(line);
      if (!obj) continue;
      const ts = obj.timestamp ? Date.parse(obj.timestamp) : NaN;
      if (obj.type === 'user' && !obj.isMeta) {
        turnCount += 1;
        if (Number.isFinite(ts)) lastUserTs = ts;
      }
      if (obj.type === 'assistant' && obj.message?.usage) {
        const mid = obj.message.id || obj.uuid || `line-${msgById.size}`;
        if (obj.message.model) model = obj.message.model;
        if (Number.isFinite(ts)) lastAssistantTs = ts;
        msgById.set(mid, {
          usage: obj.message.usage,
          ts: Number.isFinite(ts) ? ts : null,
          turnIndex: Math.max(1, turnCount)
        });
      }
    }

    const calls = Array.from(msgById.values());
    if (calls.length === 0) return null;

    let totalIn = 0;
    let totalCacheRead = 0;
    let totalCacheCreate = 0;
    let totalOut = 0;
    let totalThink = 0;

    for (const c of calls) {
      const u = c.usage;
      totalIn += Number(u.input_tokens || 0);
      totalCacheRead += Number(u.cache_read_input_tokens || 0);
      totalCacheCreate += Number(u.cache_creation_input_tokens || 0);
      totalOut += Number(u.output_tokens || 0);
      const det = u.output_tokens_details || {};
      totalThink += Number(det.thinking_tokens || det.reasoning_tokens || 0);
    }

    const latestTurnIdx = Math.max(1, turnCount);
    const turnCalls = calls.filter((c) => c.turnIndex === latestTurnIdx);
    const activeTurnCalls = turnCalls.length > 0 ? turnCalls : [calls[calls.length - 1]];
    const lastCall = activeTurnCalls[activeTurnCalls.length - 1];
    const lu = lastCall.usage;

    const turnIn = activeTurnCalls.reduce((a, c) => a + Number(c.usage.input_tokens || 0), 0);
    const turnCacheRead = activeTurnCalls.reduce((a, c) => a + Number(c.usage.cache_read_input_tokens || 0), 0);
    const turnCacheCreate = activeTurnCalls.reduce((a, c) => a + Number(c.usage.cache_creation_input_tokens || 0), 0);
    const turnOut = activeTurnCalls.reduce((a, c) => a + Number(c.usage.output_tokens || 0), 0);
    const turnThink = activeTurnCalls.reduce((a, c) => {
      const det = c.usage.output_tokens_details || {};
      return a + Number(det.thinking_tokens || det.reasoning_tokens || 0);
    }, 0);

    const ctxUsed =
      Number(lu.input_tokens || 0) +
      Number(lu.cache_read_input_tokens || 0) +
      Number(lu.cache_creation_input_tokens || 0);
    const ctxMax = inferContextWindowForModel(model);
    const ctxPct = ctxMax > 0 ? Math.min(100, (ctxUsed / ctxMax) * 100) : 0;

    const turnCacheDenom = turnIn + turnCacheRead + turnCacheCreate;
    const turnCacheRatePct = turnCacheDenom > 0 ? (turnCacheRead / turnCacheDenom) * 100 : null;
    const sessionCacheDenom = totalIn + totalCacheRead + totalCacheCreate;
    const avgCacheRatePct = sessionCacheDenom > 0 ? (totalCacheRead / sessionCacheDenom) * 100 : null;

    const thinkUnreported = turnThink === 0 && !lu.output_tokens_details;
    const thinkPct = !thinkUnreported && turnOut > 0 ? Math.min(100, Math.round((turnThink / turnOut) * 100)) : null;
    const respPct = thinkPct !== null ? 100 - thinkPct : null;

    const turnElapsedSec =
      lastUserTs !== null && lastAssistantTs !== null && lastAssistantTs > lastUserTs
        ? (lastAssistantTs - lastUserTs) / 1000
        : null;
    const e2eTps = turnElapsedSec && turnElapsedSec > 0.1 && turnOut > 0 ? turnOut / turnElapsedSec : null;

    const data = {
      source: 'claude-jsonl',
      model,
      currentTurn: {
        turnIndex: latestTurnIdx,
        stepCount: activeTurnCalls.length,
        elapsedSec: turnElapsedSec,
        streamingTps: null,
        e2eTps,
        ttftSec: null,
        streamSec: null,
        totalSec: turnElapsedSec,
        netDeltaTok: turnIn + turnCacheCreate + turnOut,
        cacheRatePct: turnCacheRatePct,
        thinkTok: turnThink,
        respTok: Math.max(0, turnOut - turnThink),
        outTok: turnOut,
        thinkPct,
        respPct,
        thinkUnreported
      },
      session: {
        turnCount: latestTurnIdx,
        callCount: calls.length,
        ctxUsedTok: ctxUsed,
        ctxMaxTok: ctxMax,
        ctxPct,
        avgCacheRatePct,
        totalInTok: totalIn + totalCacheCreate,
        totalCacheReadTok: totalCacheRead,
        totalOutTok: totalOut,
        totalThinkTok: totalThink,
        totalRespTok: Math.max(0, totalOut - totalThink)
      }
    };

    jsonlMetricsCache.set(fp, { sig, data });
    return data;
  } catch {
    return cached?.data || null;
  }
}

function emptyTurn(turnIndex, totalSec) {
  return {
    turnIndex,
    stepCount: 0,
    elapsedSec: totalSec,
    streamingTps: null,
    e2eTps: null,
    ttftSec: null,
    streamSec: null,
    totalSec,
    netDeltaTok: null,
    cacheRatePct: null,
    thinkTok: null,
    respTok: null,
    outTok: null,
    thinkPct: null,
    respPct: null,
    thinkUnreported: true
  };
}

function mergeCodexRun(parsed, ctx) {
  const turn = parsed.currentTurn;
  const { lastRunStartedAtMs, lastRunCompletedAtMs, lastTurnDurationSec, codexResponseTiming } = ctx;
  if (lastRunStartedAtMs === null || turn.startedAtMs === null) return;
  const matchesRun = turn.startedAtMs >= lastRunStartedAtMs - 2000 &&
    turn.startedAtMs <= (lastRunCompletedAtMs ?? Date.now()) &&
    (turn.completedAtMs === null || turn.completedAtMs > lastRunStartedAtMs);
  if (!matchesRun) {
    const turnIndex = turn.turnIndex + Number(turn.startedAtMs < lastRunStartedAtMs);
    parsed.currentTurn = emptyTurn(turnIndex, lastTurnDurationSec);
    return;
  }
  if (turn.completedAtMs === null && lastTurnDurationSec !== null) {
    turn.elapsedSec = lastTurnDurationSec;
    turn.totalSec = lastTurnDurationSec;
    turn.e2eTps = turn.outTok > 0 && lastTurnDurationSec > 0.1 ? turn.outTok / lastTurnDurationSec : null;
  }
  if (!codexResponseTiming) return;
  const { firstAssistantTextAt, streamSec, streamingTps } = codexResponseTiming;
  const firstTextMs = Date.parse(firstAssistantTextAt);
  if (firstTextMs >= lastRunStartedAtMs) {
    turn.firstVisibleSec = (firstTextMs - lastRunStartedAtMs) / 1000;
  }
  if (streamingTps > 0) {
    turn.streamingTps = streamingTps;
    turn.streamSec = streamSec;
    turn.streamingEstimated = true;
  }
}

/**
 * Unified telemetry entry point for any T3 Code threadId.
 */
export function getThreadTelemetry(threadId, opts = {}) {
  const ctx = resolveThreadContext(threadId, opts.stateDbPath || null);
  if (!ctx) {
    return {
      ok: true,
      hasData: false,
      threadId: threadId || null,
      context: null,
      metrics: null
    };
  }

  let parsed = null;
  if (ctx.driver === 'antigravity' && ctx.nativeThreadId) {
    parsed = parseAntigravityConversationMetrics(ctx.nativeThreadId, opts.antigravityDirs || null);
  } else if (ctx.driver === 'codex') {
    parsed = parseCodexSessionMetrics(ctx.nativeThreadId || ctx.providerSessionId, opts.codexDirs || null);
  } else if (ctx.driver === 'claudeAgent' || ctx.driver === 'claude') {
    parsed = parseClaudeSessionMetrics(ctx.nativeThreadId || ctx.providerSessionId, opts.claudeDirs || null);
  }

  if (parsed) {
    parsed = { ...parsed, currentTurn: { ...parsed.currentTurn }, session: { ...parsed.session } };
  }

  if (parsed?.source === 'antigravity-sqlite') {
    const turn = parsed.currentTurn;
    const { lastRunStartedAtMs, lastRunCompletedAtMs, lastTurnDurationSec } = ctx;
    // A new T3 run can be queued before Antigravity records its user step.
    if (turn.startedAtMs !== null && lastRunStartedAtMs !== null && lastTurnDurationSec > 0 &&
      turn.startedAtMs >= lastRunStartedAtMs - 2000 &&
      turn.startedAtMs <= (lastRunCompletedAtMs ?? Date.now())) {
      turn.elapsedSec = lastTurnDurationSec;
      turn.totalSec = lastTurnDurationSec;
      turn.e2eTps = turn.outTok > 0 ? turn.outTok / lastTurnDurationSec : null;
    }
  }

  if (parsed?.source === 'codex-jsonl') mergeCodexRun(parsed, ctx);

  // Merge statev2 contextUsage when parsed metrics lack or have stale context ceiling
  if (parsed && ctx.contextUsage) {
    const usedTokens = parsed.session.ctxUsedTok;
    if (parsed.source === 'codex-jsonl' ? usedTokens === null : ctx.contextUsage.usedTokens > usedTokens) {
      parsed.session.ctxUsedTok = ctx.contextUsage.usedTokens;
    }
    if (ctx.contextUsage.maxTokens > 0) {
      parsed.session.ctxMaxTok = ctx.contextUsage.maxTokens;
    }
    if (parsed.session.ctxMaxTok > 0) {
      parsed.session.ctxPct = Math.min(100, (parsed.session.ctxUsedTok / parsed.session.ctxMaxTok) * 100);
    }
  }

  // Universal fallback using statev2.sqlite contextUsage & run count
  if (!parsed && (ctx.contextUsage || ctx.runCount > 0)) {
    const used = ctx.contextUsage?.usedTokens ?? null;
    const max = ctx.contextUsage?.maxTokens || inferContextWindowForModel(ctx.model);
    parsed = {
      source: 't3-sqlite-fallback',
      model: ctx.model,
      currentTurn: emptyTurn(Math.max(1, ctx.lastRunOrdinal || ctx.runCount || 1), ctx.lastTurnDurationSec),
      session: {
        turnCount: Math.max(1, ctx.runCount || 1),
        callCount: Math.max(1, ctx.runCount || 1),
        ctxUsedTok: used,
        ctxMaxTok: max,
        ctxPct: max > 0 && used !== null ? Math.min(100, (used / max) * 100) : 0,
        avgCacheRatePct: null,
        totalInTok: null,
        totalCacheReadTok: null,
        totalOutTok: null,
        totalThinkTok: null,
        totalRespTok: null
      }
    };
  }

  return {
    ok: true,
    hasData: Boolean(parsed),
    threadId,
    context: ctx,
    metrics: parsed
  };
}
