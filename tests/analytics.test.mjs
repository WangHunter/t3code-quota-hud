import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import {
  buildHeatmapGrid,
  buildWeekdayHourMatrix,
  calcCacheRate,
  calcHalfYearBounds,
  classifyToolCategory,
  computeAnalyticsViewModel,
  computeContextAnalytics,
  computeDayVitality,
  computeDiagnosticInsights,
  computeMonthlySummary,
  computeQuantile,
  computeQuotaBurnForecasts,
  computeSessionShapeHistogram,
  computeStreaks,
  computeToolAndSkillUsage,
  computeTopSessions,
  createDefaultAnalyticsState,
  exportAnalyticsToCsv,
  exportAnalyticsToJson,
  formatCompactToken,
  formatCurrency,
  formatDurationShort,
  formatMarkdownSummary,
  paginateItems,
  toLocalDateStr
} from '../core/analytics-logic.mjs';
import {
  buildFiveHourBlocks,
  buildModelRatesIndex,
  computeActiveDurationMs,
  computeCallCostAndSavings,
  getTokenAnalyticsSnapshot,
  loadT3TurnActivityIndex,
  resolveModelRate
} from '../core/analytics.mjs';
import { importRelayBillingFile, parseRelayBillingContent } from '../core/relay-billing.mjs';
import { parseAntigravityConversationMetrics } from '../core/telemetry.mjs';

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

test('pricing resolver handles exact, vendor prefix, overrides, priority/tiered rates, and unpriced relays', () => {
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
      },
      'gpt-6-astra': {
        input_cost_per_token: 1e-5,
        output_cost_per_token: 5e-5,
        cache_read_input_token_cost: 1e-6,
        cache_creation_input_token_cost: 1.25e-5,
        input_cost_per_token_priority: 2e-5,
        output_cost_per_token_priority: 1e-4,
        cache_read_input_token_cost_priority: 2e-6,
        input_cost_per_token_above_272k_tokens: 2e-5,
        output_cost_per_token_above_272k_tokens: 7.5e-5,
        cache_read_input_token_cost_above_272k_tokens: 2e-6,
        input_cost_per_token_above_272k_tokens_priority: 4e-5,
        output_cost_per_token_above_272k_tokens_priority: 1.5e-4,
        cache_read_input_token_cost_above_272k_tokens_priority: 4e-6
      },
      'gemini/gemini-3.8-flash': {
        input_cost_per_token: 7.5e-7,
        output_cost_per_token: 3.75e-6,
        cache_read_input_token_cost: 7.5e-8
      }
    }
  });

  const exact = resolveModelRate('claude-sonnet-5-5', '', idx);
  assert.equal(exact.fallback, false);
  assert.equal(exact.rate.inPerTok, 2e-6);

  const vendorPrefixed = resolveModelRate('openai/gpt-6.2-sol', '', idx);
  assert.equal(vendorPrefixed.fallback, false);
  assert.equal(vendorPrefixed.rate.inPerTok, 2e-6);

  const suffixed = resolveModelRate('gemini-3.8-flash-n', '', idx);
  assert.equal(suffixed.fallback, false);
  assert.equal(suffixed.rate.inPerTok, 7.5e-7);

  // Third-party router/relay/group prefixes stay unpriced unless explicitly overridden/aliased
  assert.equal(resolveModelRate('group/gpt-6.2-sol-relays', '', idx).rate, null);
  assert.equal(resolveModelRate('auto/gpt-6.2-sol', '', idx).rate, null);
  assert.equal(resolveModelRate('claude-0-3/claude-sonnet-5-5', '', idx).rate, null);

  // User overrides & aliases in T3 settings.json apply cleanly
  const idxCustom = buildModelRatesIndex(
    {
      document: {
        'claude-sonnet-5-5': {
          input_cost_per_token: 2e-6,
          output_cost_per_token: 1e-5,
          cache_read_input_token_cost: 1e-7
        }
      }
    },
    {
      usagePriceOverrides: {
        'group/gpt-6.2-sol-relays': {
          inputCostPerMillionTokens: 1.0,
          outputCostPerMillionTokens: 5.0,
          cacheReadCostPerMillionTokens: 0.05
        }
      },
      usageModelAliases: {
        'claude-0-3/claude-sonnet-5-5': 'claude-sonnet-5-5'
      }
    }
  );
  const overridden = resolveModelRate('group/gpt-6.2-sol-relays', '', idxCustom);
  assert.equal(overridden.fallback, false);
  assert.equal(overridden.rate.inPerTok, 1e-6);
  const aliased = resolveModelRate('claude-0-3/claude-sonnet-5-5', '', idxCustom);
  assert.equal(aliased.fallback, false);
  assert.equal(aliased.rate.outPerTok, 1e-5);

  const fb = resolveModelRate('Gemini 4 Hydrogen (High)', '', idx);
  assert.equal(fb.fallback, true);
  assert.equal(fb.rate.inPerTok, 1.5e-6);
  assert.equal(fb.rate.outPerTok, 7.5e-6);
  const fbCarbon = resolveModelRate('Gemini 4 Carbon (Medium)', '', idx);
  assert.equal(fbCarbon.fallback, true);
  assert.equal(fbCarbon.rate.inPerTok, 2e-6);
  assert.equal(resolveModelRate('Unknown Gemini Mini', '', idx).rate, null);
  assert.equal(computeCallCostAndSavings({ calls: 3 }, null).unpriced, 3);

  const money = computeCallCostAndSavings({ inTok: 1000, crTok: 9000, cwTok: 0, outTok: 500 }, exact.rate, null);
  assert.ok(Math.abs(money.costUsd - (1000 * 2e-6 + 9000 * 1e-7 + 500 * 1e-5)) < 1e-9);
  assert.ok(Math.abs(money.saveUsd - 9000 * (2e-6 - 1e-7)) < 1e-9);
  assert.equal(money.unpriced, 0);

  // Priority (speed=1) + >272k tiered pricing on gpt-6-astra
  const astraRate = resolveModelRate('gpt-6-astra', '', idx).rate;
  const stdCost = computeCallCostAndSavings({ inTok: 10_000, crTok: 90_000, cwTok: 0, outTok: 1_000 }, astraRate, null, { speed: 0 });
  const fastCost = computeCallCostAndSavings({ inTok: 10_000, crTok: 90_000, cwTok: 0, outTok: 1_000 }, astraRate, null, { speed: 1 });
  assert.equal(fastCost.isFast, true);
  assert.ok(Math.abs(fastCost.costUsd - stdCost.costUsd * 2) < 1e-9);
  const longFast = computeCallCostAndSavings({ inTok: 20_000, crTok: 260_000, cwTok: 0, outTok: 1_000 }, astraRate, null, { speed: 1 });
  assert.ok(Math.abs(longFast.costUsd - (20_000 * 4e-5 + 260_000 * 4e-6 + 1_000 * 1.5e-4)) < 1e-9);
  assert.ok(Math.abs(longFast.breakdown.inCost - 20_000 * 4e-5) < 1e-9);
});

test('currency, token formatting, and cache rate helpers behave consistently', () => {
  assert.equal(formatCompactToken(1500), '1.5k');
  assert.equal(formatCompactToken(2_340_000), '2.34M');
  assert.equal(formatCurrency(10, 'USD', 7.25), '$10.00');
  assert.equal(formatCurrency(10, 'CNY', 7.25), '¥72.50');
  assert.equal(formatCurrency(0.005, 'USD', 7.25), '$0.0050');
  assert.equal(calcCacheRate({ inTok: 100, crTok: 900, cwTok: 0 }), 90);
});

test('analytics prices relay history from Magpie and retains unknown review costs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't3lui-relay-rates-'));
  try {
    const nowMs = new Date(2026, 11, 3, 12).getTime();
    const ts = nowMs - 60_000;
    const group = 'group/sol-relays';
    const auto = 'auto/gpt-6.2-sol';
    const review = 'codex-auto-review';
    const scanPath = path.join(dir, 'scan.json');
    const ratesPath = path.join(dir, 'rates.json');
    const magpiePath = path.join(dir, 'usage.jsonl');
    const snapshot = () => getTokenAnalyticsSnapshot({
      nowMs,
      cachePath: path.join(dir, 'index.json'),
      stateDbPath: path.join(dir, 'no-state.sqlite'),
      modelRatesPath: ratesPath,
      usageScanCachePath: scanPath,
      magpieUsagePath: magpiePath,
      antigravityDirs: []
    });
    const rate = (input) => ({ input_cost_per_token: input, output_cost_per_token: input });
    fs.writeFileSync(ratesPath, JSON.stringify({
      'gpt-6.2-sol': rate(1e-6),
      'claude-sonnet-5-5': rate(3e-6)
    }));
    fs.writeFileSync(scanPath, JSON.stringify({
      models: [group, auto, review, 'group/mixed'],
      sessions: ['session-a', 'session-b'],
      files: {
        [path.join(dir, 'session-a.jsonl')]: {
          p: 'codex',
          r: [
            [ts, 0, 0, 1000, 500, 0, 10, 0],
            [ts, 1, 0, 2000, 500, 0, 20, 0],
            [ts, 2, 0, 3000, 0, 0, 30, 0],
            [ts, 2, 0, 4000, 0, 0, 40, 0, null, 0],
            [ts, 3, 0, 5000, 0, 0, 50, 0]
          ]
        }
      }
    }));
    const routed = (req, served, session, input, out) => ({
      t: new Date(ts - 20_000).toISOString(),
      status: 200,
      agent: 'codex',
      req,
      served,
      native_session: session,
      in: input,
      cache_read: 500,
      out
    });
    assert.equal(snapshot().facts.find((fact) => fact.m === group).unpriced, 1);
    const records = [
      routed(group, 'gpt-6.2-sol', 'session-b', 1000, 10),
      { ...routed(group, 'claude-sonnet-5-5', 'session-a', 1000, 10), status: 429 },
      routed(auto, 'claude-sonnet-5-5', 'session-a', 2000, 20),
      routed(auto, 'gpt-6.2-sol', 'session-b', 2000, 20),
      routed('group/mixed', 'gpt-6.2-sol', 'session-b', 5000, 50),
      routed('group/mixed', 'claude-sonnet-5-5', 'session-b', 5000, 50)
    ];
    fs.writeFileSync(magpiePath, `${records.map((r) => JSON.stringify(r)).join('\n')}\n`);
    const facts = new Map(snapshot().facts.map((fact) => [fact.m, fact]));
    assert.equal(facts.get(group).unpriced, 0);
    assert.equal(facts.get(group).estimated, 1);
    assert.ok(Math.abs(facts.get(auto).cost - 0.00621) < 1e-9);
    assert.equal(facts.get(auto).estimated, 0);
    assert.equal(facts.get('group/mixed').unpriced, 1);
    assert.equal(facts.get(review).unpriced, 1);
    const billed = { ...routed(group, 'gpt-6.2-sol', 'session-a', 1000, 10), cost: 0 };
    fs.appendFileSync(magpiePath, `${JSON.stringify(billed)}\n`);
    const free = snapshot().facts.find((fact) => fact.m === group);
    assert.equal(free.unpriced, 0);
    assert.equal(free.estimated, 0);
    assert.equal(free.cost, 0);
    fs.appendFileSync(magpiePath, `${JSON.stringify({ ...billed, served: 'claude-sonnet-5-5' })}\n`);
    assert.equal(snapshot().facts.find((fact) => fact.m === group).unpriced, 1);
    fs.appendFileSync(magpiePath, `${JSON.stringify({
      ...routed('codex/codex-auto-review', 'gpt-6.2-sol', 'session-a', 3000, 30),
      cache_read: 0,
      cost: 0.015
    })}\n`);
    const revFact = snapshot().facts.find((fact) => fact.m === review);
    assert.equal(revFact.unpriced, 0);
    assert.ok(Math.abs(revFact.cost - 0.015) < 1e-9);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('relay billing import parses CSV/JSON/JSONL and backfills unpriced calls', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't3lui-relay-bill-'));
  try {
    const csv = '\uFEFFcreated_at,model_name,prompt_tokens,cached_tokens,completion_tokens,quota,status\n'
      + '"2026-10-10T10:00:00Z","codex-auto-review",5000,3000,120,25000,200\n'
      + '"2026-10-10T10:01:00Z","codex-auto-review",4000,0,80,0,499\n';
    const parsedCsv = parseRelayBillingContent(csv, 'packycode.csv');
    assert.equal(parsedCsv.records.length, 1);
    assert.equal(parsedCsv.skipped, 1);
    assert.ok(Math.abs(parsedCsv.records[0].costUsd - 0.05) < 1e-9);
    assert.equal(parsedCsv.records[0].inTok, 5000);
    assert.equal(parsedCsv.records[0].crTok, 3000);

    const apiJson = JSON.stringify({
      data: [
        { created_at: Math.floor(Date.parse('2026-10-10T10:05:00Z') / 1000), model_name: 'codex/codex-auto-review', prompt_tokens: 1500, completion_tokens: 45, cost_cny: 0.725 }
      ]
    });
    const sourceJson = path.join(dir, 'coderelay.json');
    fs.writeFileSync(sourceJson, apiJson, 'utf8');

    const billingDir = path.join(dir, 'billing');
    const imported = importRelayBillingFile(sourceJson, billingDir, { provider: 'codex', cnyRate: 7.25 });
    assert.equal(imported.records.length, 1);
    assert.ok(fs.existsSync(imported.outPath));
    fs.writeFileSync(path.join(billingDir, 'packycode.csv'), csv, 'utf8');

    const scanPath = path.join(dir, 'scan.json');
    const rolloutPath = path.join(dir, 'rollout.jsonl');
    fs.writeFileSync(rolloutPath, JSON.stringify({ type: 'session_meta', payload: { model_provider: 'packycode' } }) + '\n');
    const t1 = Date.parse('2026-10-10T10:00:05Z');
    const t2 = Date.parse('2026-10-10T10:05:10Z');
    const t3 = Date.parse('2026-10-10T10:05:12Z'); // second identical call without a second bill row
    fs.writeFileSync(scanPath, JSON.stringify({
      models: ['codex-auto-review'],
      sessions: ['sess-1'],
      files: {
        [rolloutPath]: {
          p: 'codex',
          r: [
            // Scan stores uncached inTok=2000, crTok=3000; CSV prompt_tokens=5000 matches inTok + crTok
            [t1, 0, 0, 2000, 3000, 0, 120, 0],
            // JSON row has no cached_tokens column and prompt_tokens=1500 (uncached=1000 + crTok=500)
            [t2, 0, 0, 1000, 500, 0, 45, 0],
            // Duplicate call should NOT reuse the same single bill row
            [t3, 0, 0, 1000, 500, 0, 45, 0]
          ]
        }
      }
    }));

    const snap = getTokenAnalyticsSnapshot({
      force: true,
      nowMs: t3 + 60_000,
      cachePath: path.join(dir, 'index.json'),
      stateDbPath: path.join(dir, 'no-state.sqlite'),
      modelRatesPath: path.join(dir, 'no-rates.json'),
      usageScanCachePath: scanPath,
      magpieUsagePath: '',
      billingDir,
      antigravityDirs: []
    });
    const fact = snap.facts.find((f) => f.m === 'codex-auto-review');
    assert.equal(fact.calls, 3);
    assert.equal(fact.unpriced, 1);
    assert.ok(Math.abs(fact.cost - 0.15) < 1e-9);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('analytics applies the Codex review waiver only to matching paid ChatGPT usage', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't3lui-review-rates-'));
  try {
    const review = 'codex-auto-review';
    const ts = Date.parse('2026-10-07T00:00:00Z');
    const scanPath = path.join(dir, 'usage.json');
    const makeEntry = (name, options = {}) => {
      const file = path.join(dir, `${name}.jsonl`);
      const eventTs = options.ts ?? ts;
      const rows = [
        { type: 'session_meta', payload: { model_provider: options.provider ?? 'openai', creator_account_id: options.account ?? 'account' } },
        { type: 'turn_context', payload: { model: review } },
        { type: 'event_msg', timestamp: new Date(eventTs + 48).toISOString(), payload: {
          type: 'token_count',
          info: { last_token_usage: { input_tokens: 150, cached_input_tokens: 50, output_tokens: 20, reasoning_output_tokens: 5 } },
          rate_limits: { limit_id: 'codex', plan_type: options.plan ?? 'pro', primary: { used_percent: 10 } }
        } }
      ];
      const jsonl = Buffer.from(rows.map((r) => JSON.stringify(r)).join('\n'));
      if (options.compressed) {
        // A single-segment Zstandard frame containing one raw block.
        const frame = Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x60, 0, 0, 0, 0, 0]);
        frame.writeUInt16LE(jsonl.length - 256, 5);
        frame.writeUIntLE((jsonl.length << 3) | 1, 7, 3);
        fs.writeFileSync(file, Buffer.concat([frame, jsonl]));
      } else {
        fs.writeFileSync(file, jsonl);
      }
      return [file, { p: 'codex', r: [[eventTs, 0, 0, 100, 50, 0, options.output ?? 20, 5, name, options.cost]] }];
    };
    fs.writeFileSync(scanPath, JSON.stringify({
      models: [review],
      sessions: ['review-session'],
      files: Object.fromEntries([
        makeEntry('subscription', { compressed: true }),
        makeEntry('older', { ts: Date.parse('2026-10-05T00:00:00Z') }),
        makeEntry('relay', { provider: 'custom' }),
        makeEntry('free', { plan: 'free' }),
        makeEntry('api', { account: '' }),
        makeEntry('other-call', { output: 21 }),
        makeEntry('reported', { cost: 0.18 })
      ])
    }));
    const snapshot = getTokenAnalyticsSnapshot({
      nowMs: ts + 60_000,
      cachePath: path.join(dir, 'index.json'),
      stateDbPath: path.join(dir, 'state.sqlite'),
      modelRatesPath: path.join(dir, 'prices.json'),
      usageScanCachePath: scanPath,
      magpieUsagePath: path.join(dir, 'magpie.jsonl'),
      antigravityDirs: []
    });
    const totals = snapshot.facts.reduce((sum, fact) => ({
      calls: sum.calls + fact.calls,
      unpriced: sum.unpriced + fact.unpriced,
      cost: sum.cost + fact.cost
    }), { calls: 0, unpriced: 0, cost: 0 });
    assert.deepEqual(totals, { calls: 7, unpriced: 5, cost: 0.18 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Antigravity shows the first call TTFT and accumulates only generation time', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't3lui-agy-timing-'));
  const id = '81818181-8181-4181-8181-818181818181';
  const db = new DatabaseSync(path.join(dir, `${id}.db`));
  try {
    db.exec(`
      CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB);
      CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
    `);
    const step = db.prepare('INSERT INTO steps VALUES (?, ?, ?)');
    step.run(0, 14, encodeFieldBytes(1, encodeFieldVarint(1, 1796270523)));
    const insert = db.prepare('INSERT INTO gen_metadata VALUES (?, ?)');
    for (const [index, ttft, stream] of [[1, 4, 2], [2, 7, 3]]) {
      step.run(index, 15, null);
      insert.run(index, encodeFieldBytes(1, Buffer.concat([
        encodeFieldBytes(4, encodeFieldVarint(3, 20)),
        encodeFieldBytes(11, encodeFieldVarint(1, ttft)),
        encodeFieldBytes(12, encodeFieldVarint(1, stream))
      ])));
    }
    const turn = parseAntigravityConversationMetrics(id, [dir]).currentTurn;
    assert.equal(turn.startedAtMs, 1796270523000);
    assert.equal(turn.stepCount, 2);
    assert.equal(turn.ttftSec, 4);
    assert.equal(turn.streamSec, 5);
    assert.equal(turn.streamingTps, 8);
    assert.equal(turn.totalSec, null);
    step.run(3, 14, encodeFieldBytes(1, encodeFieldVarint(1, 1796270600)));
    const nextTurn = parseAntigravityConversationMetrics(id, [dir]).currentTurn;
    assert.equal(nextTurn.stepCount, 0);
    assert.equal(nextTurn.ttftSec, null);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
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
    const createAgDb = (id, parentId, stepType, slug, model) => {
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
      const metadata = (key, value) => encodeFieldBytes(20, Buffer.concat([
        encodeFieldBytes(1, key), encodeFieldBytes(2, value)
      ]));
      const chat = Buffer.concat([
        encodeFieldBytes(4, usage),
        encodeFieldBytes(11, ttft),
        encodeFieldBytes(12, stream),
        encodeFieldBytes(19, slug),
        metadata('request_id', `request-${id}`),
        metadata('cascade_id', id),
        encodeFieldBytes(21, model)
      ]);
      const genBlob = Buffer.concat([encodeFieldBytes(1, chat), encodeFieldBytes(2, encodePackedVarints([0]))]);
      db.prepare('INSERT INTO gen_metadata VALUES (?, ?)').run(0, genBlob);
      if (parentId) {
        const parentDb = new DatabaseSync(path.join(agConvDir, `${parentId}.db`), { readOnly: true });
        const inherited = parentDb.prepare('SELECT data FROM gen_metadata WHERE idx = 0').get();
        parentDb.close();
        db.prepare('INSERT INTO gen_metadata VALUES (?, ?)').run(1, inherited.data);
      }
      db.close();
    };

    createAgDb('11111111-1111-4111-8111-111111111111', '', 132, 'gemini-pro-orchestrator-neon', 'Orchestrator (Neon)');
    createAgDb('22222222-2222-4222-8222-222222222222', '11111111-1111-4111-8111-111111111111', 15, 'gemini-flash-worker-agy', 'Gemini 4 Hydrogen (Orchestrator)');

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
    assert.equal(snap1.sources.antigravityDuplicateCalls, 1);
    assert.equal(snap1.sessions.length, 4); // 2 AG + 1 Codex + 1 Claude subagent
    // Verify dedupeKey suppressed duplicate codex record (only 2 codex + 1 claude + 2 AG = 5 calls)
    const totalCalls = snap1.facts.reduce((a, f) => a + f.calls, 0);
    assert.equal(totalCalls, 5);
    assert.ok(snap1.recentBurn.byProviderPool['antigravity:Gemini']);
    assert.ok(snap1.recentBurn.byProviderPool.codex);
    const agWindow = snap1.blocks.find((block) => block.provider === 'antigravity');
    assert.ok(Math.abs(agWindow.cost - 0.02205) < 1e-9);
    assert.equal(agWindow.unpriced, 0);
    assert.deepEqual(agWindow.modelCosts.map(({ model, calls }) => [model, calls]), [
      ['Orchestrator (Neon)', 1],
      ['Gemini 4 Hydrogen (Orchestrator)', 1]
    ]);
    assert.ok(Math.abs(agWindow.modelCosts.reduce((sum, item) => sum + item.cost, 0) - agWindow.cost) < 1e-9);
    assert.equal(snap1.sessions.find((session) => session.id === '11111111-1111-4111-8111-111111111111').calls, 1);
    assert.equal(snap1.sessions.find((session) => session.id === '22222222-2222-4222-8222-222222222222').calls, 1);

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

    ui.filters.scenario = 'planning';
    const vmPlanning = computeAnalyticsViewModel(snap2, ui, liveAccounts, { nowMs: fixedNow, zh: true });
    assert.equal(vmPlanning.totals.calls, 1);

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

    // Blocks & Markdown summary present in snapshot/viewModel
    assert.ok(Array.isArray(snap2.blocks) && snap2.blocks.length >= 1);
    assert.ok(Array.isArray(vmAll.blocks) && vmAll.blocks.length >= 1);
    assert.ok(vmAll.heatmap.weeks.length === 26);
    assert.ok(vmAll.selectedDayDetail && vmAll.selectedDayDetail.vitality.score > 0);
    const md = formatMarkdownSummary(vmAll, ui, true);
    assert.ok(md.includes('T3 Code Token 统计摘要'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('paginateItems enforces 10-per-page slicing, clamping, and ellipsis buttons', () => {
  const arr = Array.from({ length: 125 }, (_, i) => i + 1);
  const p1 = paginateItems(arr, 1, 10);
  assert.equal(p1.page, 1);
  assert.equal(p1.totalPages, 13);
  assert.equal(p1.items.length, 10);
  assert.equal(p1.items[0], 1);
  assert.equal(p1.items[9], 10);
  assert.ok(p1.pageButtons.includes('...'));
  assert.equal(p1.pageButtons[p1.pageButtons.length - 1], 13);

  const pClamped = paginateItems(arr, 99, 10);
  assert.equal(pClamped.page, 13);
  assert.deepEqual(pClamped.items, [121, 122, 123, 124, 125]);

  const pEmpty = paginateItems([], 2, 10);
  assert.equal(pEmpty.page, 1);
  assert.equal(pEmpty.totalPages, 1);
  assert.deepEqual(pEmpty.items, []);
});

test('half-year fixed heatmap, day vitality, streaks, and cross-range date filtering', () => {
  const fixedNow = new Date(2026, 10, 29, 14, 0, 0).getTime(); // 2026-11-29 (Sunday)
  const halfBounds = calcHalfYearBounds(fixedNow);
  assert.equal(halfBounds.endDate, '2026-11-29');

  const todayStr = '2026-11-29';
  const yesterdayStr = '2026-11-28';
  const oldDateStr = '2026-10-10'; // 50 days ago (> 7d rangeDays)

  const oldTs = new Date(2026, 9, 10, 23, 15, 0).getTime();
  const todayTs = new Date(2026, 10, 29, 10, 0, 0).getTime();
  const yestTs = new Date(2026, 10, 28, 10, 0, 0).getTime();

  const payload = {
    facts: [
      { d: oldDateStr, p: 'codex', pl: 'Codex', m: 'gpt-6-astra', sc: 'tools', pk: 'p1', pn: 'RepoA', calls: 12, inTok: 5000, crTok: 15000, cwTok: 0, outTok: 2000, thTok: 500, rsTok: 1500, w: 30000, cost: 2.5, save: 0.4, unpriced: 0 },
      { d: yesterdayStr, p: 'codex', pl: 'Codex', m: 'gpt-6-astra', sc: 'chat', pk: 'p1', pn: 'RepoA', calls: 5, inTok: 1000, crTok: 9000, cwTok: 0, outTok: 500, thTok: 0, rsTok: 500, w: 5000, cost: 0.5, save: 0.1, unpriced: 0 },
      { d: todayStr, p: 'claude', pl: 'Claude', m: 'claude-sonnet-5-5', sc: 'tools', pk: 'p1', pn: 'RepoA', calls: 8, inTok: 4000, crTok: 2000, cwTok: 0, outTok: 1000, thTok: 300, rsTok: 700, w: 12000, cost: 1.5, save: 0.05, unpriced: 0 }
    ],
    hourly: [
      { d: oldDateStr, h: 23, p: 'codex', pk: 'p1', calls: 12, inTok: 5000, crTok: 15000, cwTok: 0, outTok: 2000, w: 30000, cost: 2.5 },
      { d: todayStr, h: 10, p: 'claude', pk: 'p1', calls: 8, inTok: 4000, crTok: 2000, cwTok: 0, outTok: 1000, w: 12000, cost: 1.5 }
    ],
    sessions: [
      { id: 's-old', title: 'Old Session', provider: 'codex', pool: 'Codex', primaryModel: 'gpt-6-astra', models: ['gpt-6-astra'], scenarios: ['tools'], projectKey: 'p1', projectName: 'RepoA', firstTs: oldTs, lastTs: oldTs, lastDate: oldDateStr, calls: 12, inTok: 5000, crTok: 15000, cwTok: 0, outTok: 2000, thTok: 500, rsTok: 1500, w: 30000, cost: 2.5, save: 0.4 },
      { id: 's-today', title: 'Today Session', provider: 'claude', pool: 'Claude', primaryModel: 'claude-sonnet-5-5', models: ['claude-sonnet-5-5'], scenarios: ['tools'], projectKey: 'p1', projectName: 'RepoA', firstTs: todayTs, lastTs: todayTs, lastDate: todayStr, calls: 8, inTok: 4000, crTok: 2000, cwTok: 0, outTok: 1000, thTok: 300, rsTok: 700, w: 12000, cost: 1.5, save: 0.05 },
      { id: 's-yest', title: 'Yest Session', provider: 'codex', pool: 'Codex', primaryModel: 'gpt-6-astra', models: ['gpt-6-astra'], scenarios: ['chat'], projectKey: 'p1', projectName: 'RepoA', firstTs: yestTs, lastTs: yestTs, lastDate: yesterdayStr, calls: 5, inTok: 1000, crTok: 9000, cwTok: 0, outTok: 500, thTok: 0, rsTok: 500, w: 5000, cost: 0.5, save: 0.1 }
    ],
    blocks: []
  };

  const ui = createDefaultAnalyticsState({ analytics: { defaultRangeDays: 7 } });
  assert.equal(ui.sort, 'recent');
  const sessions = (sort) => computeAnalyticsViewModel(payload, { ...ui, rangeDays: 90, sort }, [], { nowMs: fixedNow })
    .sessions.map(({ id }) => id);
  assert.deepEqual(sessions(ui.sort), ['s-today', 's-yest', 's-old']);
  assert.deepEqual(sessions('metric'), ['s-old', 's-today', 's-yest']);
  const vm7 = computeAnalyticsViewModel(payload, ui, [], { nowMs: fixedNow, zh: true });
  // Fixed 26 weeks regardless of rangeDays=7
  assert.equal(vm7.heatmap.weeks.length, 26);
  assert.equal(vm7.streaks.currentStreak, 2); // today + yesterday
  assert.equal(vm7.streaks.longestStreak, 2);
  assert.equal(vm7.streaks.peakDay.date, oldDateStr);
  assert.equal(vm7.selectedDayDetail.date, todayStr);
  assert.ok(vm7.selectedDayDetail.vitality.score > 0);
  assert.equal(vm7.insights.length >= 1, true);

  // Clicking a 50-day-old date on the 6-month heatmap must still filter properly even when rangeDays=7
  ui.filters.date = oldDateStr;
  const vmOld = computeAnalyticsViewModel(payload, ui, [], { nowMs: fixedNow, zh: true });
  assert.equal(vmOld.totals.calls, 12);
  assert.equal(vmOld.sessions.length, 1);
  assert.equal(vmOld.sessions[0].id, 's-old');
  assert.equal(vmOld.selectedDayDetail.date, oldDateStr);
  assert.equal(vmOld.selectedDayDetail.isFiltered, true);
  assert.ok(vmOld.weekdayHourMatrix.nightSharePct > 99);

  // Monthly summary & idle vitality
  assert.equal(computeDayVitality({ calls: 0, cost: 0 }, 0, { refMetric: 10 }, 'cost').tier, 'idle');
  const monthly = computeMonthlySummary(new Map([[oldDateStr, payload.facts[0]], [todayStr, payload.facts[2]]]), 'cost');
  assert.equal(monthly.bars.length, 2);
  const insights = computeDiagnosticInsights(vm7, ui, true);
  assert.ok(Array.isArray(insights));
  const mx = buildWeekdayHourMatrix(payload.hourly, { ...ui, filters: {} }, { startDate: oldDateStr, endDate: todayStr }, 'cost');
  assert.equal(mx.grid.length, 7);
});

test('request windows require reported subscription quotas and include quota-only subscriptions', () => {
  const nowMs = new Date(2026, 10, 29, 16).getTime();
  const hour = 3_600_000;
  const date = toLocalDateStr(nowMs);
  const blocks = [
    { id: 'ag-live', provider: 'antigravity', date, startMs: nowMs - hour, endMs: nowMs + 4 * hour },
    { id: 'codex-ended', provider: 'codex', date, startMs: nowMs - 6 * hour, endMs: nowMs - hour },
    { id: 'claude-live', provider: 'claude', date, startMs: nowMs - hour, endMs: nowMs + 4 * hour },
    { id: 'claude-ended', provider: 'claude', date, startMs: nowMs - 6 * hour, endMs: nowMs - hour }
  ];
  const codexWindow = { id: 'codex-5h', span: '5h', remainingPctExact: 100, resetMs: nowMs + 2 * hour };
  const liveAccounts = [
    { id: 'ag', displayName: 'Antigravity', driver: 'antigravity', windows: [{ ...codexWindow, id: 'ag-5h' }] },
    { id: 'codex', displayName: 'ChatGPT - Personal', driver: 'codex', windows: [
      codexWindow, { id: 'codex-weekly', span: 'weekly', remainingPctExact: 72 }
    ] },
    { id: 'claude', displayName: 'Claude Code', driver: 'claude', windows: [] }
  ];
  const ui = createDefaultAnalyticsState();
  const view = (state, clock = nowMs, accounts = liveAccounts) =>
    computeAnalyticsViewModel({ blocks }, state, accounts, { nowMs: clock }).requestWindows;

  const all = view(ui);
  assert.deepEqual(all.active, [blocks[0]]);
  assert.deepEqual(all.ended, [blocks[1]]);
  assert.deepEqual(all.quotaOnly, [{ name: 'ChatGPT - Personal', windows: [codexWindow] }]);
  assert.deepEqual(view({ ...ui, provider: 'codex' }).quotaOnly, all.quotaOnly);
  assert.deepEqual(view({ ...ui, provider: 'antigravity' }).quotaOnly, []);
  assert.deepEqual(view({ ...ui, provider: 'claude' }), { active: [], ended: [], quotaOnly: [] });
  assert.deepEqual(view(ui, nowMs, []), { active: [], ended: [], quotaOnly: [] });
  const withClaudeQuota = [...liveAccounts.slice(0, 2), { ...liveAccounts[2], windows: [codexWindow] }];
  assert.deepEqual(view(ui, nowMs, withClaudeQuota).active, [blocks[0], blocks[2]]);
  assert.deepEqual(view(ui, nowMs, withClaudeQuota).ended, [blocks[1], blocks[3]]);
  assert.deepEqual(view({ ...ui, filters: { date: '2026-11-28' } }).quotaOnly, []);
  assert.deepEqual(view(ui, nowMs + 4 * hour).quotaOnly.map(({ name }) => name), ['Antigravity', 'ChatGPT - Personal']);
});

test('buildFiveHourBlocks splits provider calls into 5-hour rolling blocks', () => {
  const base = new Date(2026, 10, 29, 9, 15, 0).getTime();
  const events = [
    { provider: 'codex', tsMs: base, model: 'gpt-6-astra', calls: 2, inTok: 100, crTok: 0, cwTok: 0, outTok: 50, thTok: 0, weighted: 350, costUsd: 0.4, saveUsd: 0 },
    { provider: 'codex', tsMs: base + 2 * 3_600_000, model: 'gpt-6-astra', calls: 1, inTok: 50, crTok: 0, cwTok: 0, outTok: 25, thTok: 0, weighted: 175, costUsd: 0.2, saveUsd: 0 },
    { provider: 'codex', tsMs: base + 6 * 3_600_000, model: 'gpt-6.2-sol', calls: 3, inTok: 300, crTok: 0, cwTok: 0, outTok: 100, thTok: 0, weighted: 800, costUsd: 0.9, saveUsd: 0 },
    { provider: 'claude', tsMs: base + 1000, model: 'claude-sonnet-5-5', calls: 1, inTok: 200, crTok: 0, cwTok: 0, outTok: 80, thTok: 0, weighted: 600, costUsd: 0.5, saveUsd: 0 }
  ];
  const blocks = buildFiveHourBlocks(events, base + 6.5 * 3_600_000);
  assert.equal(blocks.length, 3);
  assert.equal(blocks[0].provider, 'codex');
  assert.equal(blocks[0].isActive, true);
  assert.equal(blocks[0].calls, 3);
  const olderCodex = blocks.find((b) => b.provider === 'codex' && !b.isActive);
  assert.ok(olderCodex);
  assert.equal(olderCodex.startMs, base);
  assert.equal(olderCodex.endMs, base + 5 * 3_600_000);
  assert.equal(olderCodex.calls, 3);
  assert.ok(Math.abs(olderCodex.cost - 0.6) < 1e-9);
});

test('loadT3TurnActivityIndex extracts tools, skills, and messages from orchestration_v2_projection_turn_items', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 't3lui-turn-act-'));
  try {
    const dbPath = path.join(tmpDir, 'statev2.sqlite');
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE orchestration_v2_projection_turn_items (
        turn_item_id TEXT PRIMARY KEY,
        thread_id TEXT,
        type TEXT,
        payload_json TEXT
      );
    `);
    const ins = db.prepare('INSERT INTO orchestration_v2_projection_turn_items VALUES (?, ?, ?, ?)');
    ins.run('1', 't-1', 'user_message', JSON.stringify({ text: '/magpie-setup check' }));
    ins.run('2', 't-1', 'user_message', JSON.stringify({ text: '/model gpt-6' })); // built-in cmd ignored
    ins.run('3', 't-1', 'assistant_message', JSON.stringify({ text: 'ok' }));
    ins.run('4', 't-1', 'command_execution', JSON.stringify({ title: 'Workspace ready', input: 'Preparing workspace' })); // warmup ignored
    ins.run('5', 't-1', 'command_execution', JSON.stringify({ title: 'Run tests', input: 'npm test' }));
    ins.run('6', 't-1', 'dynamic_tool', JSON.stringify({ toolName: 'Run read_file', input: { path: 'C:/skills/run-workflow/SKILL.md' } }));
    ins.run('7', 't-1', 'file_change', JSON.stringify({ fileName: 'foo.js' }));
    db.close();

    const idx = loadT3TurnActivityIndex(dbPath);
    const act = idx.get('t-1');
    assert.ok(act);
    assert.equal(act.messageCount, 3);
    assert.equal(act.toolTotal, 3);
    assert.equal(act.tools.exec_command, 1);
    assert.equal(act.tools.read_file, 1);
    assert.equal(act.tools.file_change, 1);
    assert.equal(act.skills['magpie-setup'], 1);
    assert.equal(act.skills['run-workflow'], 1);
    assert.equal(act.skills.model, undefined);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Magpie metrics: active duration, quantiles, session shape, tools/skills, context, and top sessions', () => {
  const t0 = 1_700_000_000_000;
  // Two calls 3 min apart + one call 2 hours later (idle gap > 10m counts as 60s)
  const dur = computeActiveDurationMs([t0, t0 + 3 * 60_000, t0 + 123 * 60_000]);
  assert.equal(dur, 60_000 + 3 * 60_000 + 60_000);
  assert.equal(formatDurationShort(dur, true), '5 分钟');
  assert.equal(computeQuantile([10, 20, 30, 40, 50], 0.5), 30);
  assert.equal(computeQuantile([10, 20, 30, 40, 50], 0.9), 46);
  assert.equal(classifyToolCategory('exec_command'), 'bash');
  assert.equal(classifyToolCategory('read_file'), 'file');
  assert.equal(classifyToolCategory('web_search'), 'search');
  assert.equal(classifyToolCategory('exit_plan_mode'), 'agent');

  const sessions = [
    {
      id: 'a',
      title: 'Session A',
      inTok: 100_000,
      crTok: 50_000,
      cwTok: 0,
      outTok: 5_000,
      cost: 2.5,
      calls: 40,
      messageCount: 40,
      activeDurationMs: 25 * 60_000,
      maxPromptTok: 150_000,
      avgPromptTok: 60_000,
      toolTotal: 20,
      tools: { exec_command: 12, read_file: 8 },
      skills: { 'run-workflow': 2 },
      children: []
    },
    {
      id: 'b',
      title: 'Session B',
      inTok: 2_000,
      crTok: 98_000,
      cwTok: 0,
      outTok: 2_000,
      cost: 0.4,
      calls: 10,
      messageCount: 10,
      activeDurationMs: 5 * 60_000,
      maxPromptTok: 30_000,
      avgPromptTok: 15_000,
      toolTotal: 3,
      tools: { web_search: 3 },
      skills: {},
      children: []
    }
  ];

  const shapeMsg = computeSessionShapeHistogram(sessions, 'messages', true);
  assert.equal(shapeMsg.sessionCount, 2);
  assert.equal(shapeMsg.buckets.find((b) => b.label === '31–60')?.count, 1);

  const shapeDur = computeSessionShapeHistogram(sessions, 'duration', false);
  assert.equal(shapeDur.buckets.find((b) => b.label === '10–30m')?.count, 1);

  const tu = computeToolAndSkillUsage(sessions);
  assert.equal(tu.totalToolCalls, 23);
  assert.equal(tu.tools[0].name, 'exec_command');
  assert.equal(tu.skills[0].name, 'run-workflow');

  const ctx = computeContextAnalytics(sessions);
  assert.equal(ctx.peakPromptTok, 150_000);
  assert.equal(ctx.heavySessionCount, 1);
  assert.equal(ctx.lowCacheSessions.length, 1);
  assert.equal(ctx.lowCacheSessions[0].id, 'a');

  const topCost = computeTopSessions(sessions, 'cost', 1);
  assert.equal(topCost[0].id, 'a');
  const topActive = computeTopSessions(sessions, 'active', 1);
  assert.equal(topActive[0].id, 'a');
});
