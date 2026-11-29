import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import {
  buildHeatmapGrid,
  calcCacheRate,
  computeAnalyticsViewModel,
  computeQuotaBurnForecasts,
  createDefaultAnalyticsState,
  exportAnalyticsToCsv,
  exportAnalyticsToJson,
  formatCompactToken,
  formatCurrency,
  toLocalDateStr
} from '../core/analytics-logic.mjs';
import {
  buildModelRatesIndex,
  computeCallCostAndSavings,
  getTokenAnalyticsSnapshot,
  resolveModelRate
} from '../core/analytics.mjs';

function encodeVarint(num) {
  const bytes = [];
  let v = num >>> 0;
  let high = Math.floor(num / 0x100000000);
  while (v > 0x7f || high > 0) {
    bytes.push((v & 0x7f) | 0x80);
    v = (v >>> 7) | ((high & 0x7f) << 25);
    high = Math.floor(high / 128);
  }
  bytes.push(v & 0x7f);
  return Buffer.from(bytes);
}

function encodeFieldVarint(fieldNum, val) {
  return Buffer.concat([encodeVarint((fieldNum << 3) | 0), encodeVarint(val)]);
}

function encodeFieldBytes(fieldNum, buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf), 'utf8');
  return Buffer.concat([encodeVarint((fieldNum << 3) | 2), encodeVarint(b.length), b]);
}

function encodePackedVarints(vals) {
  return Buffer.concat(vals.map((v) => encodeVarint(v)));
}

test('pricing resolver handles exact, prefix, auto-, suffix, and fallback rules', () => {
  const idx = buildModelRatesIndex({
    document: {
      sample_spec: { input_cost_per_token: 99 },
      'claude-sonnet-5-5': {
        input_cost_per_token: 2e-6,
        output_cost_per_token: 1e-5,
        cache_read_input_token_cost: 1e-7,
        cache_creation_input_token_cost: 2.5e-6
      },
      'openai/gpt-6.2-sol': {
        input_cost_per_token: 2e-6,
        output_cost_per_token: 1e-5,
        cache_read_input_token_cost: 1e-7,
        cache_creation_input_token_cost: 2.5e-6
      }
    }
  });

  const exact = resolveModelRate('claude-sonnet-5-5', '', idx);
  assert.equal(exact.fallback, false);
  assert.equal(exact.rate.inPerTok, 2e-6);

  const prefixed = resolveModelRate('claude-0-3/claude-sonnet-5-5', '', idx);
  assert.equal(prefixed.fallback, false);
  assert.equal(prefixed.rate.outPerTok, 1e-5);

  const autoStripped = resolveModelRate('group/auto-claude-sonnet-5-5', '', idx);
  assert.equal(autoStripped.fallback, false);
  assert.equal(autoStripped.rate.crPerTok, 1e-7);

  const relaySuffixed = resolveModelRate('group/gpt-6.2-sol-relays', '', idx);
  assert.equal(relaySuffixed.fallback, false);
  assert.equal(relaySuffixed.rate.inPerTok, 2e-6);

  const fb = resolveModelRate('Gemini 4 Hydrogen (High)', '', idx);
  assert.equal(fb.fallback, true);
  assert.ok(fb.rate && fb.rate.inPerTok > 0);

  const money = computeCallCostAndSavings({ inTok: 1000, crTok: 9000, cwTok: 0, outTok: 500 }, exact.rate, null);
  assert.ok(Math.abs(money.costUsd - (1000 * 2e-6 + 9000 * 1e-7 + 500 * 1e-5)) < 1e-9);
  assert.ok(Math.abs(money.saveUsd - 9000 * (2e-6 - 1e-7)) < 1e-9);
  assert.equal(money.unpriced, 0);
});

test('currency, token formatting, and cache rate helpers behave consistently', () => {
  assert.equal(formatCompactToken(1500), '1.5k');
  assert.equal(formatCompactToken(2_340_000), '2.34M');
  assert.equal(formatCurrency(10, 'USD', 7.25), '$10.00');
  assert.equal(formatCurrency(10, 'CNY', 7.25), '¥72.50');
  assert.equal(formatCurrency(0.005, 'USD', 7.25), '$0.0050');
  assert.equal(calcCacheRate({ inTok: 100, crTok: 900, cwTok: 0 }), 90);
});

test('getTokenAnalyticsSnapshot aggregates synthetic SQLite & scan-cache with dedupe and disk cache', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 't3lui-analytics-'));
  try {
    const ratesPath = path.join(tmpDir, 'rates.json');
    fs.writeFileSync(
      ratesPath,
      JSON.stringify({
        document: {
          'claude-sonnet-5-5': {
            input_cost_per_token: 2e-6,
            output_cost_per_token: 1e-5,
            cache_read_input_token_cost: 1e-7,
            cache_creation_input_token_cost: 2.5e-6
          },
          'gpt-6-astra': {
            input_cost_per_token: 1e-5,
            output_cost_per_token: 5e-5,
            cache_read_input_token_cost: 1e-6,
            cache_creation_input_token_cost: 1.25e-5
          }
        }
      }),
      'utf8'
    );

    const stateDbPath = path.join(tmpDir, 'statev2.sqlite');
    const stateDb = new DatabaseSync(stateDbPath);
    stateDb.exec(`
      CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, title TEXT, workspace_root TEXT);
      CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY, project_id TEXT, title TEXT, default_provider TEXT, active_provider_thread_id TEXT);
      CREATE TABLE orchestration_v2_projection_provider_threads (provider_thread_id TEXT, thread_id TEXT, provider_session_id TEXT, payload_json TEXT);
    `);
    stateDb.prepare('INSERT INTO projection_projects VALUES (?, ?, ?)').run('proj-1', 'DemoRepo, "v2"', 'D:\\Work\\DemoRepo');
    stateDb
      .prepare('INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, ?, ?, ?)')
      .run('thread-uuid-1', 'proj-1', 'Fix "login", flow', 'antigravity', 'native-1');
    stateDb
      .prepare('INSERT INTO orchestration_v2_projection_provider_threads VALUES (?, ?, ?, ?)')
      .run(
        'pt-1',
        'thread-uuid-1',
        'codex-sess-1',
        JSON.stringify({ nativeThreadRef: { nativeId: '11111111-1111-4111-8111-111111111111' } })
      );
    stateDb.close();

    // Antigravity root + summaries + parent/subagent DBs
    const agBase = path.join(tmpDir, 'ag');
    const agConvDir = path.join(agBase, 'conversations');
    fs.mkdirSync(agConvDir, { recursive: true });

    const sumDb = new DatabaseSync(path.join(agBase, 'conversation_summaries.db'));
    sumDb.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        title TEXT,
        workspace_uris TEXT,
        project_id TEXT,
        source TEXT,
        agent_name TEXT,
        parent_conversation_id TEXT,
        nesting_depth INTEGER,
        last_modified_time TEXT
      );
    `);
    sumDb
      .prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run('11111111-1111-4111-8111-111111111111', 'Parent Task', 'file:///D:/Work/DemoRepo', '', '', '', '', 0, '2026-11-28T10:00:00Z');
    sumDb
      .prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(
        '22222222-2222-4222-8222-222222222222',
        'Research Subagent',
        'file:///D:/Work/DemoRepo',
        '',
        '',
        'research',
        '11111111-1111-4111-8111-111111111111',
        1,
        '2026-11-28T10:05:00Z'
      );
    sumDb.close();

    const nowSec = Math.floor(Date.now() / 1000) - 3600;
    const createAgDb = (id, parentId, stepType) => {
      const db = new DatabaseSync(path.join(agConvDir, `${id}.db`));
      db.exec(`
        CREATE TABLE trajectory_metadata_blob (data BLOB);
        CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB, step_payload BLOB);
        CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
      `);
      if (parentId) {
        db.prepare('INSERT INTO trajectory_metadata_blob VALUES (?)').run(encodeFieldBytes(5, parentId));
      } else {
        db.prepare('INSERT INTO trajectory_metadata_blob VALUES (?)').run(encodeFieldBytes(7, 'file:///D:/Work/DemoRepo'));
      }
      const stepMeta = encodeFieldBytes(1, encodeFieldVarint(1, nowSec));
      db.prepare('INSERT INTO steps VALUES (?, ?, ?, NULL)').run(0, stepType, stepMeta);

      const usage = Buffer.concat([
        encodeFieldVarint(2, 2000),
        encodeFieldVarint(3, 500),
        encodeFieldVarint(5, 8000),
        encodeFieldVarint(9, 200),
        encodeFieldVarint(10, 300)
      ]);
      const ttft = Buffer.concat([encodeFieldVarint(1, 2), encodeFieldVarint(2, 0)]);
      const stream = Buffer.concat([encodeFieldVarint(1, 4), encodeFieldVarint(2, 0)]);
      const chat = Buffer.concat([
        encodeFieldBytes(4, usage),
        encodeFieldBytes(11, ttft),
        encodeFieldBytes(12, stream),
        encodeFieldBytes(19, 'gemini-3-pro'),
        encodeFieldBytes(21, 'Gemini 3 Pro')
      ]);
      const genBlob = Buffer.concat([encodeFieldBytes(1, chat), encodeFieldBytes(2, encodePackedVarints([0]))]);
      db.prepare('INSERT INTO gen_metadata VALUES (?, ?)').run(0, genBlob);
      db.close();
    };

    createAgDb('11111111-1111-4111-8111-111111111111', '', 132); // tools
    createAgDb('22222222-2222-4222-8222-222222222222', '11111111-1111-4111-8111-111111111111', 15); // subagent

    // Usage scan cache (Codex + Claude with duplicate dedupeKey)
    const scanPath = path.join(tmpDir, 'usage-scan-cache-v18.json');
    const recTs = Date.now() - 2 * 3600_000;
    const claudeProjFile = path.join(tmpDir, '.claude', 'projects', 'D--Work-DemoRepo', 'subagents', 'agent-abc.jsonl');
    const codexRolloutA = path.join(tmpDir, 'codex-a.jsonl');
    const codexRolloutB = path.join(tmpDir, 'codex-b.jsonl');
    fs.mkdirSync(path.dirname(claudeProjFile), { recursive: true });
    fs.writeFileSync(
      codexRolloutA,
      JSON.stringify({ type: 'session_meta', payload: { cwd: 'D:\\Work\\DemoRepo' } }) + '\n',
      'utf8'
    );

    fs.writeFileSync(
      scanPath,
      JSON.stringify({
        version: 18,
        models: ['gpt-6-astra', 'claude-sonnet-5-5'],
        sessions: ['codex-sess-1', 'claude-root-1'],
        files: {
          [codexRolloutA]: {
            p: 'codex',
            r: [[recTs, 0, 0, 1000, 9000, 0, 400, 100, 'dup-1', null, 0, null]],
            t: [[recTs + 1000, 0, 0, 500, 1500, 0, 200, 50, 'uniq-2', null, 0, null]]
          },
          [codexRolloutB]: {
            p: 'codex',
            r: [[recTs, 0, 0, 1000, 9000, 0, 400, 100, 'dup-1', null, 0, null]],
            t: []
          },
          [claudeProjFile]: {
            p: 'claude',
            r: [[recTs, 1, 1, 800, 2000, 500, 300, 0, 'claude-1', 0.12, 0, null]],
            t: []
          }
        }
      }),
      'utf8'
    );

    const cachePath = path.join(tmpDir, 'analytics-cache.json');
    const fixedNow = Date.now();
    const snap1 = getTokenAnalyticsSnapshot({
      force: true,
      nowMs: fixedNow,
      cachePath,
      modelRatesPath: ratesPath,
      stateDbPath,
      antigravityDirs: [agConvDir],
      usageScanCachePath: scanPath
    });

    assert.equal(snap1.ok, true);
    assert.equal(snap1.sources.antigravityDbs, 2);
    assert.equal(snap1.sessions.length, 4); // 2 AG + 1 Codex + 1 Claude subagent
    // Verify dedupeKey suppressed duplicate codex record (only 2 codex + 1 claude + 2 AG = 5 calls)
    const totalCalls = snap1.facts.reduce((a, f) => a + f.calls, 0);
    assert.equal(totalCalls, 5);
    assert.ok(snap1.recentBurn.byProviderPool['antigravity:Gemini']);
    assert.ok(snap1.recentBurn.byProviderPool.codex);

    // Second call with identical inputs hits fast memory cache
    const snap2 = getTokenAnalyticsSnapshot({
      nowMs: fixedNow,
      cachePath,
      modelRatesPath: ratesPath,
      stateDbPath,
      antigravityDirs: [agConvDir],
      usageScanCachePath: scanPath
    });
    assert.equal(snap2.cacheHit, true);
    assert.equal(snap2.facts.length, snap1.facts.length);

    // View model & cross-filter verification
    const ui = createDefaultAnalyticsState({ analytics: { currency: 'CNY', defaultMetric: 'cost' } });
    const liveAccounts = [
      {
        id: 'codex',
        displayName: 'Codex',
        driver: 'codex',
        windows: [{ id: '5h', label: '5h limit', span: '5h', remainingPct: 12, remainingPctExact: 12, resetMs: fixedNow + 3 * 3600_000 }]
      }
    ];
    const vmAll = computeAnalyticsViewModel(snap2, ui, liveAccounts, { nowMs: fixedNow, zh: true });
    assert.equal(vmAll.totals.calls, 5);
    assert.equal(vmAll.forecasts.length, 1);
    assert.equal(vmAll.forecasts[0].status, 'crit');
    // Parent + child subagent folded cleanly
    const agParent = vmAll.sessions.find((s) => s.id === '11111111-1111-4111-8111-111111111111');
    assert.ok(agParent);
    assert.equal(agParent.children.length, 1);
    assert.equal(agParent.children[0].scenario || agParent.children[0].scenarios[0], 'subagent');

    // Verify disk cache file was persisted incrementally
    assert.equal(fs.existsSync(cachePath), true);

    // Cross-filter by scenario = 'tools' (AG parent step_type=132) & 'chat' (Codex non-subagent records)
    ui.filters.scenario = 'tools';
    const vmTools = computeAnalyticsViewModel(snap2, ui, liveAccounts, { nowMs: fixedNow, zh: true });
    assert.equal(vmTools.totals.calls, 1);

    ui.filters.scenario = 'chat';
    const vmChat = computeAnalyticsViewModel(snap2, ui, liveAccounts, { nowMs: fixedNow, zh: true });
    assert.equal(vmChat.totals.calls, 2);
    ui.filters.scenario = null;

    // Heatmap Monday..Sunday alignment check
    const todayStr = toLocalDateStr(fixedNow);
    const hm = buildHeatmapGrid(new Map([[todayStr, { calls: 1, inTok: 100, crTok: 0, cwTok: 0, outTok: 50, cost: 0.5, w: 350 }]]), todayStr, todayStr, 'cost', false);
    assert.equal(hm.weeks.length, 1);
    assert.equal(hm.weeks[0].length, 7);

    // Burn forecast check: healthy window
    const healthyForecast = computeQuotaBurnForecasts(
      [{ id: 'claude', displayName: 'Claude', driver: 'claude', windows: [{ id: 'w', label: 'Weekly', span: 'weekly', remainingPct: 90, remainingPctExact: 90, resetMs: fixedNow + 100 * 3600_000 }] }],
      snap2.recentBurn,
      fixedNow
    );
    assert.equal(healthyForecast[0].status, 'ok');

    // Export JSON & CSV (verify BOM and CSV quoting of commas and embedded double-quotes)
    const jsonOut = JSON.parse(exportAnalyticsToJson(vmAll, ui));
    assert.equal(jsonOut.currency, 'CNY');
    const csvOut = exportAnalyticsToCsv(vmAll, ui);
    assert.ok(csvOut.startsWith('\uFEFFsession_id,'));
    assert.ok(csvOut.includes('"Fix ""login"", flow"'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
