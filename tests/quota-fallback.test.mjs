import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  extractLastJsonAfterKey,
  normalizeAntigravityBeautifyQuota,
  normalizeAntigravityCachePayload,
  parseBeautifyResetText,
  pickPreferredAntigravityAccount,
  readAntigravityQuotaFromLevelDb
} from '../core/quota-fallback.mjs';

test('extractLastJsonAfterKey extracts the newest valid ag-quota-cache-v1 entry from LevelDB bytes', () => {
  const older = JSON.stringify({
    v: 1,
    updatedAtSec: 1700000000,
    groups: [{ displayName: 'Gemini Models', buckets: [{ bucketId: 'gemini-weekly', window: 'weekly', remainingFraction: 0.9 }] }]
  });
  const newer = JSON.stringify({
    v: 1,
    updatedAtSec: 1700003600,
    account: { tierLabel: 'Pro', maskedEmail: 'de***@example.com' },
    groups: [
      {
        displayName: 'Gemini Models',
        buckets: [
          { bucketId: 'gemini-weekly', window: 'weekly', remainingFraction: 0.628, resetSec: 1700500000 },
          { bucketId: 'gemini-5h', window: '5h', remainingFraction: 0.524, resetSec: 1700020000 }
        ]
      },
      {
        displayName: 'Claude and GPT models',
        buckets: [
          { bucketId: '3p-weekly', window: 'weekly', remainingFraction: 0.751, resetSec: 1700500000 },
          { bucketId: '3p-5h', window: '5h', remainingFraction: 1, resetSec: null }
        ]
      }
    ]
  });

  const buf = Buffer.concat([
    Buffer.from('\x00\x01ag-quota-cache-v1\x01'),
    Buffer.from(older, 'utf8'),
    Buffer.from('\x00noise\xffag-quota-cache-v1\x01'),
    Buffer.from(newer, 'utf8'),
    Buffer.from('\x00trailing')
  ]);

  const parsed = extractLastJsonAfterKey(buf);
  assert.equal(parsed.updatedAtSec, 1700003600);

  const acc = normalizeAntigravityCachePayload(parsed);
  assert.equal(acc.driver, 'antigravity');
  assert.equal(acc.sourceKind, 'antigravity-local-cache');
  assert.equal(acc.localProfile.plan, 'Pro');
  assert.equal(acc.localProfile.maskedEmail, 'de***@example.com');
  assert.equal(acc.windows.length, 4);
  assert.equal(acc.windows.find((w) => w.id === 'gemini-weekly').remainingPct, 63);
  assert.equal(acc.windows.find((w) => w.id === '3p-weekly').pool, '3p');
});

test('readAntigravityQuotaFromLevelDb reads synthetic LevelDB log directory', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 't3lui-ldb-'));
  try {
    const payload = JSON.stringify({
      v: 1,
      updatedAtSec: 1795667929,
      account: { tierLabel: 'Pro', maskedEmail: 'ab***@example.com' },
      groups: [
        {
          displayName: 'Gemini Models',
          buckets: [{ bucketId: 'gemini-weekly', window: 'weekly', remainingFraction: 0.75, resetSec: 1796200000 }]
        }
      ]
    });
    fs.writeFileSync(path.join(tmpDir, '000005.log'), `\x01ag-quota-cache-v1\x01${payload}`, 'latin1');
    const acc = readAntigravityQuotaFromLevelDb([tmpDir]);
    assert.ok(acc);
    assert.equal(acc.displayName, 'Antigravity');
    assert.equal(acc.windows[0].remainingPct, 75);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('quota fallback preserves the Antigravity desktop Claude/GPT windows', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 't3lui-quota-fallback-'));
  try {
    const weeklyReset = 1796200000;
    const payload = JSON.stringify({
      v: 1,
      updatedAtSec: 1795667929,
      groups: [{
        displayName: 'Claude and GPT models',
        buckets: [
          { bucketId: '3p-weekly', window: 'weekly', remainingFraction: 0.431, resetSec: weeklyReset },
          { bucketId: '3p-5h', window: '5h', remainingFraction: 1, resetSec: null }
        ]
      }]
    });
    fs.writeFileSync(path.join(tmpDir, '000005.log'), `\x01ag-quota-cache-v1\x01${payload}`, 'latin1');

    const moduleUrl = new URL('../core/quota-fallback.mjs', import.meta.url).href;
    const result = execFileSync(process.execPath, ['--input-type=module', '--eval', `
      import { getFallbackQuotaAccounts } from ${JSON.stringify(moduleUrl)};
      process.stdout.write(JSON.stringify(await getFallbackQuotaAccounts()));
    `], {
      encoding: 'utf8',
      env: {
        ...process.env,
        HOME: tmpDir,
        USERPROFILE: tmpDir,
        APPDATA: tmpDir,
        LOCALAPPDATA: tmpDir,
        XDG_CONFIG_HOME: tmpDir,
        ANTIGRAVITY_LOCAL_STORAGE_DIR: tmpDir
      }
    });
    const accounts = JSON.parse(result);
    assert.equal(accounts.length, 1);
    assert.equal(accounts[0].sourceKind, 'antigravity-local-cache');
    assert.deepEqual(accounts[0].windows.map(({ id, remainingPctExact, resetMs }) => ({
      id, remainingPctExact: Number(remainingPctExact.toFixed(1)), resetMs
    })), [
      { id: '3p-weekly', remainingPctExact: 43.1, resetMs: weeklyReset * 1000 },
      { id: '3p-5h', remainingPctExact: 100, resetMs: null }
    ]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('parseBeautifyResetText parses relative durations, wall-clock resets, and full states', () => {
  const now = new Date(2026, 11, 2, 15, 14, 0, 0).getTime();

  assert.equal(parseBeautifyResetText('满额', now), null);
  assert.equal(parseBeautifyResetText('', now), null);
  assert.equal(parseBeautifyResetText('即将重置', now), now + 30_000);

  const reset5h = parseBeautifyResetText('19m 后 (15:33)', now);
  assert.equal(reset5h, new Date(2026, 11, 2, 15, 33, 30, 0).getTime());

  const resetWeekly = parseBeautifyResetText('6天19h 后 (12-09 10:33)', now);
  assert.equal(resetWeekly, new Date(2026, 11, 9, 10, 33, 30, 0).getTime());

  const relOnly = parseBeautifyResetText('2h15m 后', now);
  assert.equal(relOnly, now + (2 * 60 + 15) * 60_000);
});

test('normalizeAntigravityBeautifyQuota normalizes pools, inherits profile/exact resets, and prefers fresher live DOM', () => {
  const now = new Date(2026, 11, 2, 15, 14, 0, 0).getTime();
  const staleCache = normalizeAntigravityCachePayload({
    v: 1,
    updatedAtSec: Math.floor((now - 26 * 60_000) / 1000),
    account: { tierLabel: 'Pro', maskedEmail: 'wa***@gmail.com' },
    groups: [
      {
        displayName: 'Gemini Models',
        buckets: [
          { bucketId: 'gemini-weekly', window: 'weekly', remainingFraction: 0.963155, resetSec: Math.floor(new Date(2026, 11, 9, 10, 33, 55, 0).getTime() / 1000) },
          { bucketId: 'gemini-5h', window: '5h', remainingFraction: 0.88262, resetSec: Math.floor(new Date(2026, 11, 2, 15, 33, 55, 0).getTime() / 1000) }
        ]
      },
      {
        displayName: 'Claude and GPT models',
        buckets: [
          { bucketId: '3p-weekly', window: 'weekly', remainingFraction: 0, resetSec: Math.floor(new Date(2026, 11, 2, 15, 54, 22, 0).getTime() / 1000) },
          { bucketId: '3p-5h', window: '5h', remainingFraction: 1, resetSec: null }
        ]
      }
    ]
  });

  const beautify = normalizeAntigravityBeautifyQuota([
    {
      name: 'Gemini Models',
      rows: [
        { label: '5 小时', remainingPct: 76, resetText: '19m 后 (15:33)' },
        { label: '周额度', remainingPct: 93, resetText: '6天19h 后 (12-09 10:33)' }
      ]
    },
    {
      name: 'Claude and GPT models',
      rows: [
        { label: '5 小时', remainingPct: 100, resetText: '满额' },
        { label: '周额度', remainingPct: 0, resetText: '40m 后 (15:54)' }
      ]
    }
  ], { nowMs: now, cacheAccount: staleCache });

  assert.equal(beautify.sourceKind, 'antigravity-beautify-dom');
  assert.deepEqual(beautify.localProfile, { plan: 'Pro', maskedEmail: 'wa***@gmail.com' });
  assert.equal(beautify.windows.find((w) => w.id === 'gemini-5h').remainingPct, 76);
  assert.equal(beautify.windows.find((w) => w.id === 'gemini-5h').resetMs, new Date(2026, 11, 2, 15, 33, 55, 0).getTime());
  assert.equal(beautify.windows.find((w) => w.id === 'gemini-weekly').remainingPct, 93);
  assert.equal(beautify.windows.find((w) => w.id === '3p-weekly').pool, '3p');
  assert.equal(beautify.windows.find((w) => w.id === '3p-weekly').resetMs, new Date(2026, 11, 2, 15, 54, 22, 0).getTime());

  // Stale cache (26m old) must yield to live beautify data
  const pickedStale = pickPreferredAntigravityAccount(beautify, staleCache, now);
  assert.equal(pickedStale.sourceKind, 'antigravity-beautify-dom');

  // Fresh cache with identical rounded values preserves 0.1% precision
  const freshMatchingCache = {
    ...staleCache,
    updatedAt: new Date(now - 20_000).toISOString(),
    windows: staleCache.windows.map((w) => (
      w.id === 'gemini-5h' ? { ...w, remainingPct: 76, remainingPctExact: 76.4 }
      : w.id === 'gemini-weekly' ? { ...w, remainingPct: 93, remainingPctExact: 93.2 }
      : w
    ))
  };
  const pickedFresh = pickPreferredAntigravityAccount(beautify, freshMatchingCache, now);
  assert.equal(pickedFresh.sourceKind, 'antigravity-local-cache');
  assert.equal(pickedFresh.windows.find((w) => w.id === 'gemini-5h').remainingPctExact, 76.4);
});
