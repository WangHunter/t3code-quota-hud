import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { normalizeProvidersQuota } from './quota-logic.mjs';
import { getFallbackQuotaAccounts, normalizeAntigravityCachePayload } from './quota-fallback.mjs';
import { quietQuotaCommand } from './quota-windows.mjs';

const execFileAsync = promisify(execFile);
const MIN_REFRESH_MS = 15_000;
const AUTO_REFRESH_MS = 60_000;
const FALLBACK_REFRESH_MS = 15_000;
const WEEK_MINS = 7 * 24 * 60;
const MONTH_MINS = 30 * 24 * 60;

function normalizeResetCredits(summary) {
  const availableCount = summary?.availableCount;
  if (!Number.isSafeInteger(availableCount) || availableCount <= 0) return null;
  const credits = Array.isArray(summary.credits)
    ? summary.credits.filter((credit) => credit?.status === 'available')
    : [];
  const expiries = credits.map(({ expiresAt }) =>
    Number.isFinite(expiresAt) && expiresAt > 0 ? new Date(expiresAt * 1000).getTime() : NaN
  ).filter(Number.isFinite);
  return {
    availableCount,
    nextExpiryMs: expiries.length ? Math.min(...expiries) : null,
    resetType: credits.length === availableCount && credits.every(({ resetType }) => resetType === 'codexRateLimits')
      ? 'codexRateLimits' : null
  };
}

export function normalizeCodexQuota(payload, now = Date.now()) {
  const limits = payload?.rateLimitsByLimitId?.codex || payload?.rateLimits;
  if (limits?.limitId && limits.limitId !== 'codex') return null;
  const monthlyPlan = limits?.planType === 'free' || limits?.planType === 'go';
  const windows = ['primary', 'secondary'].flatMap((slot) => {
    const window = limits?.[slot];
    if (!Number.isFinite(window?.usedPercent)) return [];
    const minutes = Number.isFinite(window.windowDurationMins) && window.windowDurationMins > 0
      ? window.windowDurationMins
      : slot === 'secondary' ? WEEK_MINS : monthlyPlan ? MONTH_MINS : 300;
    return [{
      id: slot,
      label: minutes >= MONTH_MINS ? 'Monthly' : minutes >= WEEK_MINS ? 'Weekly' : 'Session',
      windowDurationMins: minutes,
      usedPercent: window.usedPercent,
      resetsAt: window.resetsAt
    }];
  });
  const [account] = normalizeProvidersQuota([{
    instanceId: 'codex', driver: 'codex', displayName: 'ChatGPT',
    usageLimits: {
      windows,
      checkedAt: new Date(now).toISOString(),
      resetCredits: normalizeResetCredits(payload?.rateLimitResetCredits)
    }
  }]);
  if (!account) return null;
  for (const window of account.windows) {
    if (window.windowDurationMins >= MONTH_MINS) window.span = 'monthly';
  }
  return { ...account, sourceKind: 'codex-cli' };
}

export function normalizeAntigravityCliQuota(payload, now = Date.now()) {
  if (payload?.command?.name !== 'usage' || !Array.isArray(payload.command.data?.groups)) return null;
  const groups = payload.command.data.groups.map((group) => ({
    displayName: group?.name,
    buckets: (Array.isArray(group?.buckets) ? group.buckets : []).map((bucket) => ({
      bucketId: bucket?.id,
      displayName: bucket?.name,
      window: bucket?.window,
      remainingFraction: bucket?.remaining_fraction,
      resetSec: Date.parse(bucket?.reset_time) / 1000
    }))
  }));
  const account = normalizeAntigravityCachePayload({ groups, updatedAtSec: now / 1000 });
  return account ? { ...account, sourceKind: 'antigravity-cli' } : null;
}

async function readAntigravityQuota() {
  const userBin = path.join(process.env.LOCALAPPDATA || '', 'agy', 'bin', 'agy.exe');
  const bin = process.platform === 'win32' && process.env.LOCALAPPDATA && fs.existsSync(userBin) ? userBin : 'agy';
  const timeout = 30_000;
  const [command, args] = await quietQuotaCommand(bin, ['usage', '--json'], timeout);
  const run = execFileAsync(command, args, {
    cwd: os.homedir(), timeout, maxBuffer: 1024 * 1024, windowsHide: true
  });
  run.child.stdin.end();
  const { stdout } = await run;
  return normalizeAntigravityCliQuota(JSON.parse(stdout));
}

function codexCommand() {
  const args = ['-c', 'model_provider="openai"', '-c', 'chatgpt_base_url="https://chatgpt.com/backend-api/"',
    'app-server', '--listen', 'stdio://'];
  if (process.platform === 'win32') {
    // Resolve the npm-installed binary directly so a timed-out process can be stopped.
    const triple = { x64: 'x86_64-pc-windows-msvc', arm64: 'aarch64-pc-windows-msvc' }[process.arch];
    const binarySubpath = path.join('@openai', `codex-win32-${process.arch}`, 'vendor', triple || '', 'bin', 'codex.exe');
    const dirs = (process.env.PATH || '').split(path.delimiter);
    if (process.env.APPDATA) dirs.push(path.join(process.env.APPDATA, 'npm'));
    for (const dir of dirs.filter(Boolean)) {
      const exe = path.join(dir, 'codex.exe');
      if (fs.existsSync(exe)) return [exe, args];
      const modules = path.join(dir, 'node_modules');
      const npmBinary = [modules, path.join(modules, '@openai', 'codex', 'node_modules')]
        .map((base) => path.join(base, binarySubpath)).find((candidate) => fs.existsSync(candidate));
      if (npmBinary) return [npmBinary, args];
    }
  }
  return ['codex', args];
}

async function readCodexQuota() {
  const [command, args] = codexCommand();
  const timeout = 20_000;
  const [exe, launchArgs] = await quietQuotaCommand(command, args, timeout);
  return new Promise((resolve) => {
    const child = spawn(exe, launchArgs, { cwd: os.homedir(), stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    const lines = createInterface({ input: child.stdout });
    let finished = false;
    const finish = (result = null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      lines.close();
      child.stdin.end();
      if (child.exitCode === null && !child.killed) child.kill();
      resolve(result);
    };
    const send = (value) => child.stdin.write(`${JSON.stringify(value)}\n`);
    const timer = setTimeout(finish, timeout);
    child.on('error', () => finish());
    child.on('close', () => finish());
    child.stdin.on('error', () => finish());
    lines.on('line', (line) => {
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      if (msg?.id === 1 && msg.result) {
        send({ method: 'initialized' });
        send({ id: 2, method: 'account/read', params: { refreshToken: false } });
      } else if (msg?.id === 2 && msg.result?.account?.type === 'chatgpt') {
        send({ id: 3, method: 'account/rateLimits/read' });
      } else if (msg?.id === 3) {
        finish(normalizeCodexQuota(msg.result));
      } else if ([1, 2].includes(msg?.id)) {
        finish();
      }
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 't3code-quota-hud', version: '1' } } });
  });
}

export function createQuotaReader({
  readers = { codex: readCodexQuota, antigravity: readAntigravityQuota },
  readDesktop = getFallbackQuotaAccounts,
  clock = Date.now
} = {}) {
  const sources = Object.values(readers).map((read) => ({ read, startedAt: -Infinity, readAt: -Infinity, pending: null, account: null }));
  let desktop = null;
  let desktopReadAt = -Infinity;
  let desktopPending = null;

  const isFresh = (source) => clock() - source.readAt < AUTO_REFRESH_MS;

  function sample(source, force) {
    if (source.pending) return source.pending;
    if (clock() - source.startedAt < (force ? MIN_REFRESH_MS : AUTO_REFRESH_MS)) return null;
    source.startedAt = clock();
    source.pending = Promise.resolve().then(source.read).catch(() => null).then((account) => {
      source.readAt = account ? clock() : -Infinity;
      if (account) source.account = account;
      source.pending = null;
    });
    return source.pending;
  }

  return async function getQuotaSnapshot({ refresh = false, autoRefresh = true } = {}) {
    const reads = refresh || autoRefresh ? sources.map((source) => sample(source, refresh)) : [];
    if (!sources.some((source) => source.account?.driver === 'antigravity' && isFresh(source)) &&
        !desktopPending && clock() - desktopReadAt >= FALLBACK_REFRESH_MS) {
      desktopReadAt = clock();
      desktopPending = Promise.resolve().then(readDesktop).then(([account]) => {
        if (account) desktop = { ...account, stale: true };
      }).catch(() => {}).finally(() => { desktopPending = null; });
    }
    if (refresh) await Promise.all(reads);

    const accounts = sources.flatMap((source) => source.account ? [{ ...source.account, stale: !isFresh(source) }] : []);
    if (desktop && !accounts.some(({ driver }) => driver === 'antigravity')) accounts.push(desktop);
    return { accounts, freshCount: accounts.filter(({ stale }) => !stale).length, sourceCount: sources.length };
  };
}
