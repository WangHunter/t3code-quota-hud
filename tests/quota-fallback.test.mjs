import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  extractLastJsonAfterKey,
  normalizeAntigravityCachePayload,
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
