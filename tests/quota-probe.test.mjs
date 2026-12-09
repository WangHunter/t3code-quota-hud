import assert from 'node:assert/strict';
import test from 'node:test';
import { createQuotaReader, normalizeAntigravityCliQuota, normalizeCodexQuota } from '../core/quota-probe.mjs';
import { computeWindowPace } from '../core/quota-logic.mjs';

const NOW = Date.parse('2026-12-06T09:00:00Z');

test('local Codex quota uses account limits, actual durations, and absent reset timestamps', () => {
  const result = normalizeCodexQuota({ rateLimitsByLimitId: { codex: {
    primary: { usedPercent: 1.2, windowDurationMins: 300, resetsAt: NOW / 1000 + 3600 },
    secondary: { usedPercent: 21.5, windowDurationMins: 10080 }
  } } }, NOW);
  assert.deepEqual(result.windows.map(({ span, remainingPctExact, resetMs }) => [span, remainingPctExact, resetMs]), [
    ['5h', 98.8, NOW + 3_600_000], ['weekly', 78.5, null]
  ]);
  assert.equal(normalizeCodexQuota({ rateLimits: { planType: 'go', primary: { usedPercent: 0 } } }, NOW).windows[0].span, 'monthly');
  assert.equal(normalizeCodexQuota({ rateLimits: { limitId: 'model-specific', primary: { usedPercent: 10 } } }), null);
  assert.equal(normalizeCodexQuota({ rateLimits: {} }), null);
});

test('Codex reset credits use the account count and the earliest available expiry', () => {
  const rateLimits = { primary: { usedPercent: 12 }, credits: { hasCredits: true, balance: '25' } };
  const read = (rateLimitResetCredits) => normalizeCodexQuota({ rateLimits, rateLimitResetCredits }, NOW).resetCredits;
  const expiry = NOW / 1000 + 3600;
  const credits = [
    { status: 'available', resetType: 'codexRateLimits', expiresAt: expiry + 3600 },
    { status: 'available', resetType: 'codexRateLimits', expiresAt: null },
    { status: 'redeemed', resetType: 'codexRateLimits', expiresAt: expiry - 1800 },
    { status: 'available', resetType: 'codexRateLimits', expiresAt: expiry }
  ];
  assert.deepEqual(read({ availableCount: 3, credits }), {
    availableCount: 3, nextExpiryMs: expiry * 1000, resetType: 'codexRateLimits'
  });
  assert.deepEqual(read({ availableCount: 5, credits }), {
    availableCount: 5, nextExpiryMs: expiry * 1000, resetType: null
  });
  assert.deepEqual(read({ availableCount: 1, credits: null }), {
    availableCount: 1, nextExpiryMs: null, resetType: null
  });
  assert.deepEqual(read({ availableCount: 1, credits: [] }), {
    availableCount: 1, nextExpiryMs: null, resetType: null
  });
  assert.equal(read({ availableCount: 0, credits }), null);
  assert.equal(read({ availableCount: -1, credits }), null);
  assert.equal(read({ availableCount: '1', credits }), null);
  assert.equal(read(undefined), null);
});

test('local Antigravity quota preserves both pools and treats the epoch timestamp as idle', () => {
  const result = normalizeAntigravityCliQuota({ command: { name: 'usage', data: { groups: [
    { name: 'Gemini Models', buckets: [
      { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.975, reset_time: '2026-12-13T09:00:00Z' }
    ] },
    { name: 'Claude and GPT models', buckets: [
      { id: '3p-5h', window: '5h', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' }
    ] }
  ] } } }, NOW);
  assert.deepEqual(result.windows.map(({ pool, span, remainingPctExact, resetMs }) => [pool, span, remainingPctExact, resetMs]), [
    ['gemini', 'weekly', 97.5, NOW + 604_800_000], ['3p', '5h', 100, null]
  ]);
  assert.equal(computeWindowPace(result.windows[1], NOW).idleFull, true);
  assert.equal(normalizeAntigravityCliQuota({ command: { name: 'usage', data: { groups: [] } } }), null);
});

test('quota reader coalesces requests, throttles manual probes, and retains last good data on failure', async () => {
  let now = NOW;
  let calls = 0;
  let complete;
  const sample = {
    driver: 'codex', windows: [{ remainingPct: 79 }],
    resetCredits: { availableCount: 1, nextExpiryMs: NOW + 3_600_000, resetType: 'codexRateLimits' }
  };
  const read = createQuotaReader({
    readers: { codex: () => {
      calls += 1;
      if (calls > 1) throw new Error('offline');
      return new Promise((resolve) => { complete = resolve; });
    } },
    readDesktop: () => [],
    clock: () => now
  });
  assert.deepEqual((await read()).accounts, []);
  const first = read({ refresh: true });
  const second = read({ refresh: true });
  complete(sample);
  assert.deepEqual((await first).accounts, [{ ...sample, stale: false }]);
  assert.equal((await second).freshCount, 1);
  assert.equal((await read({ refresh: true })).freshCount, 1);
  assert.equal(calls, 1);

  now += 16_000;
  assert.equal((await read()).freshCount, 1);
  assert.equal(calls, 1);
  const offline = await read({ refresh: true });
  assert.deepEqual(offline.accounts, [{ ...sample, stale: true }]);
  assert.equal(offline.freshCount, 0);
  assert.equal(calls, 2);
});

test('desktop cache can render while the Antigravity CLI query is still pending', async () => {
  const sample = { driver: 'antigravity', windows: [{ remainingPct: 98 }] };
  let complete;
  const read = createQuotaReader({
    readers: { antigravity: () => new Promise((resolve) => { complete = resolve; }) },
    readDesktop: () => [sample],
    clock: () => NOW
  });
  await read();
  await Promise.resolve();
  assert.deepEqual((await read()).accounts, [{ ...sample, stale: true }]);
  const refresh = read({ refresh: true });
  complete(sample);
  assert.deepEqual((await refresh).accounts, [{ ...sample, stale: false }]);
});

test('manual-only mode keeps polling quiet and marks an aging manual reading stale', async () => {
  let now = NOW;
  let calls = 0;
  const sample = { driver: 'antigravity', windows: [{ remainingPct: 96 }] };
  const read = createQuotaReader({
    readers: { antigravity: () => { calls += 1; return sample; } },
    readDesktop: () => [],
    clock: () => now
  });

  assert.deepEqual((await read({ autoRefresh: false })).accounts, []);
  now += 60_000;
  assert.deepEqual((await read({ autoRefresh: false })).accounts, []);
  assert.equal(calls, 0);
  const manual = await read({ autoRefresh: false, refresh: true });
  assert.deepEqual(manual.accounts, [{ ...sample, stale: false }]);
  assert.equal(manual.freshCount, 1);
  now += 60_000;
  const aged = await read({ autoRefresh: false });
  assert.deepEqual(aged.accounts, [{ ...sample, stale: true }]);
  assert.equal(aged.freshCount, 0);
  assert.equal(calls, 1);
});
