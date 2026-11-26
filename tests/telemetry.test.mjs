import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { getT3StateDbPath } from '../core/paths.mjs';
import {
  getThreadTelemetry,
  hasSqliteSupport,
  parseClaudeSessionMetrics,
  parseCodexSessionMetrics
} from '../core/telemetry.mjs';

test('parseCodexSessionMetrics parses synthetic Codex rollout JSONL', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 't3lui-codex-'));
  try {
    const sid = '11111111-2222-3333-4444-555555555555';
    const fp = path.join(tmpDir, `rollout-2026-11-26-${sid}.jsonl`);
    const lines = [
      JSON.stringify({ timestamp: '2026-11-26T02:00:00.000Z', type: 'session_meta', payload: { model: 'gpt-6.2-sol' } }),
      JSON.stringify({ timestamp: '2026-11-26T02:00:01.000Z', type: 'event_msg', payload: { type: 'user_message' } }),
      JSON.stringify({
        timestamp: '2026-11-26T02:00:11.000Z',
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: {
              input_tokens: 100000,
              cached_input_tokens: 80000,
              output_tokens: 1000,
              reasoning_output_tokens: 400,
              total_tokens: 101000
            },
            last_token_usage: {
              input_tokens: 100000,
              cached_input_tokens: 80000,
              output_tokens: 1000,
              reasoning_output_tokens: 400,
              total_tokens: 101000
            },
            model_context_window: 400000
          }
        }
      })
    ];
    fs.writeFileSync(fp, lines.join('\n') + '\n', 'utf8');

    const res = parseCodexSessionMetrics(sid, [tmpDir]);
    assert.ok(res);
    assert.equal(res.source, 'codex-jsonl');
    assert.equal(res.session.turnCount, 1);
    assert.equal(res.session.callCount, 1);
    assert.equal(res.session.ctxUsedTok, 100000);
    assert.equal(res.session.ctxMaxTok, 400000);
    assert.equal(res.currentTurn.thinkPct, 40);
    assert.equal(res.currentTurn.respPct, 60);
    assert.equal(Math.round(res.currentTurn.cacheRatePct), 80);
    assert.ok(res.currentTurn.e2eTps > 90 && res.currentTurn.e2eTps < 110);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Codex task events provide current-turn throughput and completion timings', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 't3lui-codex-timing-'));
  const sid = '33333333-3333-4333-8333-333333333333';
  const fp = path.join(tmpDir, `rollout-${sid}.jsonl`);
  const event = (second, type, fields = {}) => JSON.stringify({
    timestamp: new Date(Date.UTC(2026, 10, 26, 2, 0, second)).toISOString(),
    type: 'event_msg',
    payload: { type, ...fields }
  });
  const tokenCount = (second, output) => event(second, 'token_count', {
    info: { total_token_usage: { total_tokens: output + 1000, output_tokens: output } }
  });
  try {
    const rows = [
      event(0, 'task_started', { turn_id: 'first' }),
      event(1, 'user_message'),
      tokenCount(4, 60),
      event(5, 'task_complete', { turn_id: 'first', duration_ms: 5000, time_to_first_token_ms: 2000 })
    ];
    fs.writeFileSync(fp, rows.join('\n') + '\n');
    const first = parseCodexSessionMetrics(sid, [tmpDir]).currentTurn;
    assert.equal(first.turnIndex, 1);
    assert.equal(first.streamingTps, 20);
    assert.equal(first.streamingEstimated, true);
    assert.equal(first.ttftSec, 2);
    assert.equal(first.totalSec, 5);

    fs.appendFileSync(fp, [
      event(10, 'task_started', { turn_id: 'second' }),
      tokenCount(13, 100),
      tokenCount(19, 150),
      tokenCount(27, 150)
    ].join('\n') + '\n');
    const second = parseCodexSessionMetrics(sid, [tmpDir]).currentTurn;
    assert.equal(second.turnIndex, 2);
    assert.equal(second.stepCount, 2);
    assert.equal(second.outTok, 90);
    assert.equal(second.totalSec, 9);
    assert.equal(second.e2eTps, 10);
    assert.equal(second.streamingTps, null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('parseClaudeSessionMetrics parses synthetic Claude JSONL', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 't3lui-claude-'));
  try {
    const sid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    const fp = path.join(tmpDir, `${sid}.jsonl`);
    const lines = [
      JSON.stringify({ timestamp: '2026-11-26T02:00:00.000Z', type: 'user', uuid: 'u1' }),
      JSON.stringify({
        timestamp: '2026-11-26T02:00:05.000Z',
        type: 'assistant',
        message: {
          id: 'msg_1',
          model: 'claude-sonnet-5-5',
          usage: {
            input_tokens: 2000,
            cache_creation_input_tokens: 8000,
            cache_read_input_tokens: 40000,
            output_tokens: 500,
            output_tokens_details: { thinking_tokens: 250 }
          }
        }
      })
    ];
    fs.writeFileSync(fp, lines.join('\n') + '\n', 'utf8');

    const res = parseClaudeSessionMetrics(sid, [tmpDir]);
    assert.ok(res);
    assert.equal(res.source, 'claude-jsonl');
    assert.equal(res.session.ctxUsedTok, 50000);
    assert.equal(Math.round(res.currentTurn.cacheRatePct), 80);
    assert.equal(res.currentTurn.thinkPct, 50);
    assert.equal(res.currentTurn.respPct, 50);
    assert.equal(Math.round(res.currentTurn.e2eTps), 100);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('live read-only integration: getThreadTelemetry against local T3 statev2.sqlite', async (t) => {
  const stateDb = getT3StateDbPath();
  if (!hasSqliteSupport() || !fs.existsSync(stateDb)) {
    t.skip('Local T3 statev2.sqlite or node:sqlite unavailable');
    return;
  }
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(stateDb, { readOnly: true });
  const latest = db
    .prepare(
      'SELECT thread_id FROM orchestration_v2_projection_provider_threads ORDER BY updated_at DESC LIMIT 1'
    )
    .get();
  db.close();
  if (!latest?.thread_id) {
    t.skip('No provider threads in local statev2.sqlite');
    return;
  }

  const telemetry = getThreadTelemetry(latest.thread_id);
  assert.equal(telemetry.ok, true);
  assert.equal(telemetry.hasData, true);
  assert.ok(telemetry.context?.driver);
  assert.ok(telemetry.metrics?.session?.ctxUsedTok >= 0);
  assert.ok(telemetry.metrics?.session?.ctxMaxTok > 0);
});
