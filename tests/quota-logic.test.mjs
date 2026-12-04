import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyWindowSpan,
  computeWindowPace,
  extractAccountDisplayBuckets,
  formatCompactCountdown,
  formatQuotaUpdateAge,
  formatResetCountdown,
  getWindowDurationMs,
  groupAntigravityQuotaWindows,
  levelOfRemaining,
  normalizeProvidersQuota,
  remainingPctFromWindow,
  selectPrimaryAccount
} from '../core/quota-logic.mjs';

test('remainingPctFromWindow handles usedPercent, remainingFraction, and remainingPercent', () => {
  assert.equal(remainingPctFromWindow({ usedPercent: 25 }), 75);
  assert.equal(remainingPctFromWindow({ remainingFraction: 0.994 }), 99);
  assert.equal(remainingPctFromWindow({ remainingPercent: 12.6 }), 13);
  assert.equal(remainingPctFromWindow({ usedPercent: 120 }), 0);
  assert.equal(remainingPctFromWindow({}), null);
});

test('classifyWindowSpan detects 5h and weekly windows accurately', () => {
  assert.equal(classifyWindowSpan({ id: 'gemini-weekly', windowDurationMins: 10080 }), 'weekly');
  assert.equal(classifyWindowSpan({ id: 'gemini-5h', windowDurationMins: 300 }), '5h');
  assert.equal(classifyWindowSpan({ id: 'primary' }), '5h');
  assert.equal(classifyWindowSpan({ id: 'secondary' }), 'weekly');
});

test('normalizeProvidersQuota + selectPrimaryAccount auto-follow and pin modes', () => {
  const rawProviders = [
    {
      instanceId: 'antigravity',
      driver: 'antigravity',
      displayName: 'Antigravity',
      enabled: true,
      usageLimits: {
        windows: [
          { id: 'gemini-weekly', label: 'Gemini Weekly', usedPercent: 25, windowDurationMins: 10080, resetsAt: '2026-12-02T10:00:00Z' },
          { id: 'gemini-5h', label: 'Gemini 5h', usedPercent: 1, windowDurationMins: 300, resetsAt: '2026-11-26T15:00:00Z' },
          { id: 'claude-weekly', label: 'Claude Pool', usedPercent: 40, windowDurationMins: 10080 }
        ]
      }
    },
    {
      instanceId: 'codex_personal',
      driver: 'codex',
      displayName: 'ChatGPT - 个人',
      enabled: true,
      usageLimits: {
        windows: [
          { id: 'primary', label: '5h', usedPercent: 15, windowDurationMins: 300 },
          { id: 'secondary', label: 'Weekly', usedPercent: 52, windowDurationMins: 10080 }
        ]
      }
    }
  ];

  const accounts = normalizeProvidersQuota(rawProviders, []);
  assert.equal(accounts.length, 2);

  // Auto-follow active codex_personal
  const followed = selectPrimaryAccount(accounts, {
    autoFollowProvider: true,
    activeProviderInstanceId: 'codex_personal',
    activeDriver: 'codex'
  });
  assert.equal(followed.id, 'codex_personal');

  // Pinned overrides active thread
  const pinned = selectPrimaryAccount(accounts, {
    autoFollowProvider: false,
    pinnedProviderId: 'antigravity',
    activeProviderInstanceId: 'codex_personal',
    activeDriver: 'codex'
  });
  assert.equal(pinned.id, 'antigravity');

  // Independent pool pill appears for Claude model under Antigravity
  const bucketsClaude = extractAccountDisplayBuckets(pinned, 'claude-opus-5-5');
  assert.equal(bucketsClaude.weekly.remainingPct, 75);
  assert.equal(bucketsClaude.fiveHour.remainingPct, 99);
  assert.equal(bucketsClaude.independentPool.poolLabel, 'Claude');
  assert.equal(bucketsClaude.independentPool.remainingPct, 60);

  // Hidden when using Gemini model
  const bucketsGemini = extractAccountDisplayBuckets(pinned, 'gemini-4-neon');
  assert.equal(bucketsGemini.independentPool, null);
});

test('countdown and severity level formatting', () => {
  const now = Date.parse('2026-11-26T10:00:00Z');
  const sixDaysSixHours = now + (6 * 24 + 6) * 3600 * 1000;
  assert.equal(formatResetCountdown(sixDaysSixHours, now, true), '6天6小时');
  assert.equal(formatResetCountdown(sixDaysSixHours, now, false), '6d 6h');
  assert.equal(formatCompactCountdown(now + 2 * 3600 * 1000 + 15 * 60 * 1000, now), '2h15m');
  assert.equal(formatQuotaUpdateAge(now - 34000, now), '34秒前');
  assert.equal(formatQuotaUpdateAge(now - 120000, now, 'en-GB'), '2 min ago');

  assert.equal(levelOfRemaining(75), 'ok');
  assert.equal(levelOfRemaining(20), 'warn');
  assert.equal(levelOfRemaining(8), 'crit');
  assert.equal(levelOfRemaining(null), 'muted');
});

test('Antigravity model cards group the shared window and list weekly quotas first', () => {
  const checkedAt = '2026-11-26T04:00:00Z';
  const [account] = normalizeProvidersQuota([{
    driver: 'antigravity',
    usageLimits: {
      checkedAt,
      windows: [
        { id: '3p-5h', label: 'Claude & GPT (shared) · 5-hour', usedPercent: 0 },
        { id: 'gemini-5h', usedPercent: 38.68 },
        { id: '3p-weekly', label: 'Claude & GPT (shared) · Weekly', usedPercent: 24.9 },
        { id: 'gemini-weekly', usedPercent: 35 }
      ]
    }
  }]);
  const groups = groupAntigravityQuotaWindows(account.windows);
  assert.deepEqual(groups.map(({ pool, windows }) => [pool, windows.map((w) => w.span)]), [
    ['gemini', ['weekly', '5h']],
    ['3p', ['weekly', '5h']]
  ]);
  assert.equal(groups[0].windows[1].remainingPct, 61);
  assert.equal(groups[0].windows[1].remainingPctExact.toFixed(1), '61.3');
  assert.equal(account.updatedAt, checkedAt);
  assert.equal(extractAccountDisplayBuckets(account, 'gpt-5').independentPool?.remainingPct, 75);
});

test('normalizeProvidersQuota omits enabled providers without quota windows', () => {
  const accounts = normalizeProvidersQuota([
    {
      instanceId: 'codex_personal',
      driver: 'codex',
      displayName: 'ChatGPT - 个人',
      enabled: true,
      usageLimits: {
        windows: [{ id: 'primary', usedPercent: 10, windowDurationMins: 300 }]
      }
    },
    {
      instanceId: 'codex',
      driver: 'codex',
      displayName: 'Codex',
      enabled: true,
      usageLimits: { unavailable: { reason: 'unsupported' }, windows: [] }
    },
    {
      instanceId: 'claudeAgent',
      driver: 'claudeAgent',
      displayName: 'Claude',
      enabled: true,
      usageLimits: { windows: [] }
    }
  ]);
  assert.deepEqual(accounts.map((a) => a.displayName), ['ChatGPT - 个人']);
});

test('computeWindowPace compares remaining quota against uniform window time progress', () => {
  const now = Date.parse('2026-11-29T12:00:00Z');
  const fiveH = 5 * 3600_000;
  const weekMs = 7 * 24 * 3600_000;

  assert.equal(getWindowDurationMs({ span: '5h' }), fiveH);
  assert.equal(getWindowDurationMs({ span: 'weekly' }), weekMs);
  assert.equal(getWindowDurationMs({ windowDurationMins: 120, span: 'other' }), 120 * 60_000);

  // 54% remaining at 2.5h left (50% time left) -> even pace, marker shown at 50%
  const evenPace = computeWindowPace({
    span: '5h',
    remainingPctExact: 54,
    remainingPct: 54,
    resetMs: now + 2.5 * 3600_000
  }, now);
  assert.equal(evenPace.status, 'even');
  assert.equal(evenPace.severity, 'normal');
  assert.equal(evenPace.timeRemainingPctRound, 50);
  assert.equal(evenPace.showMarker, true);

  // 80% remaining with 5d4h left (~73.8% time left) -> under pace (headroom left)
  const underPace = computeWindowPace({
    span: 'weekly',
    remainingPctExact: 80,
    remainingPct: 80,
    resetMs: now + (5 * 24 + 4) * 3600_000
  }, now);
  assert.equal(underPace.status, 'under');
  assert.equal(underPace.showMarker, true);

  // 44.3% remaining with 3h25m left (~68.3% time left) -> over pace (delta -24pp, high severity)
  const overPace = computeWindowPace({
    span: '5h',
    remainingPctExact: 44.3,
    remainingPct: 44,
    resetMs: now + (3 * 60 + 25) * 60_000
  }, now);
  assert.equal(overPace.status, 'over');
  assert.equal(overPace.severity, 'high');
  assert.equal(overPace.showMarker, true);

  // Freshly reset window should still show the pace marker at the edge.
  const freshPace = computeWindowPace({
    span: '5h',
    remainingPctExact: 100,
    remainingPct: 100,
    resetMs: now + (4 * 60 + 59) * 60_000
  }, now);
  assert.equal(freshPace.status, 'even');
  assert.equal(freshPace.showMarker, true);

  const weeklyPace = computeWindowPace({
    span: 'weekly',
    remainingPct: 94,
    resetMs: now + (6 * 24 + 22) * 3600_000
  }, now);
  assert.equal(weeklyPace.showMarker, true);

  // Full idle window without a reported resetMs (e.g. Antigravity Claude/GPT at 100%)
  // still gets an even/ready pace icon and edge marker.
  const idleFullPace = computeWindowPace({
    span: 'weekly',
    remainingPctExact: 100,
    remainingPct: 100,
    resetMs: null
  }, now);
  assert.equal(idleFullPace.status, 'even');
  assert.equal(idleFullPace.timeRemainingPctRound, 100);
  assert.equal(idleFullPace.showMarker, true);
  assert.equal(idleFullPace.idleFull, true);

  // Partial window without resetMs still returns null (cannot infer window progress)
  assert.equal(computeWindowPace({
    span: '5h',
    remainingPctExact: 80,
    remainingPct: 80,
    resetMs: null
  }, now), null);
});
