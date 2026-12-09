import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import vm from 'node:vm';
import { loadConfig, mergeConfig, saveConfig } from '../core/config.mjs';
import { buildInjectionBundle, evaluateColdStartRelaunchDecision } from '../core/daemon.mjs';
import * as quotaLogic from '../core/quota-logic.mjs';
import {
  addCdpArgToString,
  buildDaemonVbsContent,
  buildScheduledTaskXml,
  buildWindowsProxyEnvironmentScript,
  removeCdpArgFromString
} from '../install.mjs';

test('config merge, save, and reload round-trip', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 't3lui-cfg-'));
  try {
    const cfgPath = path.join(tmpDir, 'config.json');
    const saved = saveConfig(
      {
        language: 'en',
        quota: { style: 'ring', show5hReset: true, autoFollowProvider: false, pinnedProviderId: 'antigravity', clickAction: 'analytics' },
        analytics: { currency: 'cny', usdToCnyRate: 7.15, defaultRangeDays: 7, defaultMetric: 'weighted' }
      },
      cfgPath
    );
    assert.equal(saved.language, 'en');
    assert.equal(saved.quota.style, 'ring');
    assert.equal(saved.quota.show5hReset, true);
    assert.equal(saved.quota.pinnedProviderId, 'antigravity');
    assert.equal(saved.quota.clickAction, 'analytics');
    assert.equal(saved.analytics.currency, 'CNY');
    assert.equal(saved.analytics.usdToCnyRate, 7.15);
    assert.equal(saved.analytics.defaultRangeDays, 7);
    assert.equal(saved.analytics.defaultMetric, 'weighted');

    const reloaded = loadConfig(cfgPath);
    assert.deepEqual(reloaded, saved);

    const clamped = mergeConfig({
      telemetry: { pollIntervalMs: 50 },
      quota: { warnThresholdPct: 999 },
      analytics: { currency: 'eur', usdToCnyRate: 999, defaultRangeDays: 123, defaultMetric: 'invalid' }
    });
    assert.equal(clamped.telemetry.pollIntervalMs, 800);
    assert.equal(clamped.quota.warnThresholdPct, 80);
    assert.equal(clamped.analytics.currency, 'USD');
    assert.equal(clamped.analytics.usdToCnyRate, 7.25);
    assert.equal(clamped.analytics.defaultRangeDays, 1);
    assert.equal(clamped.analytics.defaultMetric, 'cost');
    const profile = { instanceId: 'antigravity', fingerprint: 'test-fingerprint', plan: 'Pro', maskedEmail: 'te***@example.com' };
    assert.deepEqual(mergeConfig({ quota: { antigravityProfile: profile } }).quota.antigravityProfile, profile);
    assert.equal(mergeConfig({
      quota: { antigravityProfile: { ...profile, maskedEmail: 'test@example.com' } }
    }).quota.antigravityProfile.maskedEmail, '');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Windows shortcut CDP argument add/remove is idempotent and lossless', () => {
  assert.equal(addCdpArgToString(''), '--remote-debugging-port=0');
  assert.equal(addCdpArgToString('--foo'), '--foo --remote-debugging-port=0');
  assert.equal(addCdpArgToString('--foo --remote-debugging-port=0'), '--foo --remote-debugging-port=0');
  assert.equal(removeCdpArgFromString('--foo --remote-debugging-port=0 --bar'), '--foo --bar');
  assert.equal(removeCdpArgFromString('--remote-debugging-port=9222'), '');
});

test('buildInjectionBundle emits syntactically valid browser JS', () => {
  const bundle = buildInjectionBundle('http://127.0.0.1:45678', 'test-token-123');
  assert.ok(bundle.version.startsWith('0.3.1-'));
  assert.ok(bundle.script.includes('__T3LUI_BOOT__'));
  assert.ok(bundle.script.includes('__T3LUI_QUOTA_LOGIC__'));
  assert.ok(bundle.script.includes('computeWindowPace'));
  assert.ok(bundle.script.includes('t3lui-qb-pace-tick'));
  assert.ok(bundle.script.includes('quotaFullIdle'));
  assert.ok(bundle.script.includes('paceIdleFull'));
  assert.ok(bundle.script.includes('__T3LUI_ANALYTICS_LOGIC__'));
  assert.ok(bundle.script.includes('paginateItems'));
  assert.ok(bundle.script.includes('computeDayVitality'));
  assert.ok(bundle.script.includes('computeSessionShapeHistogram'));
  assert.ok(bundle.script.includes('computeContextAnalytics'));
  assert.ok(bundle.script.includes('t3lui-ta-metric-help'));
  assert.ok(bundle.script.includes('全部 Agent'));
  assert.ok(bundle.script.includes('#t3lui-sidebar-quota'));
  assert.ok(bundle.script.includes('t3lui-token-nav-btn'));
  assert.ok(bundle.script.includes('t3lui-token-analytics-panel'));
  assert.ok(bundle.script.includes('__t3LocalUiTeardown'));
  assert.ok(!bundle.script.includes('data-t3lui-act="usage"'));
  // Parse syntax via Function constructor (does not execute)
  assert.doesNotThrow(() => new Function(bundle.script));
});

test('injected telemetry polls the thread from desktop, web and linked routes', () => {
  const bundle = buildInjectionBundle('http://127.0.0.1:45678', 'test-token');
  const envId = '11111111-1111-4111-8111-111111111111';
  const threadId = '22222222-2222-4222-8222-222222222222';
  const routes = [
    [`t3code://app/#/${envId}/${threadId}?tab=chat`, threadId],
    [`http://localhost/${envId}/${threadId}`, threadId],
    [`t3code://app/#/linked/relay/${envId}/${threadId}`, threadId],
    [`t3code://app/#/${envId}`, null]
  ];
  for (const [url, expected] of routes) {
    const window = { location: new URL(url) };
    window.top = window;
    const mount = { appendChild() {} };
    const document = {
      head: mount,
      body: mount,
      getElementById: () => null,
      querySelector: () => null,
      createElement: () => ({ setAttribute() {}, addEventListener() {}, classList: { contains: () => false } }),
      addEventListener() {}
    };
    const requests = [];
    const result = vm.runInNewContext(bundle.script, {
      AbortSignal,
      window,
      document,
      setInterval() {},
      fetch(url) {
        const requestUrl = new URL(url);
        if (requestUrl.pathname === '/api/metrics') requests.push(requestUrl.searchParams.get('threadId'));
        return new Promise(() => {});
      }
    });
    assert.equal(result.status, 'injected', result.error);
    assert.deepEqual(requests, expected ? [expected] : []);
  }
});

test('an old quota response cannot remount the sidebar after hot reinjection', async () => {
  const runtime = fs.readFileSync(new URL('../core/runtime.js', import.meta.url), 'utf8');
  const window = { location: new URL('t3code://app/#/') };
  window.top = window;
  const elements = new Map();
  const mount = {
    appendChild(element) {
      element.parentElement = this;
      elements.set(element.id, element);
    }
  };
  const sidebar = { ...mount, querySelector: () => null };
  const document = {
    head: mount,
    body: mount,
    getElementById: (id) => elements.get(id),
    querySelector: (selector) => selector === '[data-slot="sidebar-inner"]' ? sidebar : null,
    createElement: () => ({
      ...mount,
      classList: { contains: () => false, toggle() {} },
      setAttribute() {},
      addEventListener() {},
      remove() { elements.delete(this.id); }
    }),
    addEventListener() {},
    removeEventListener() {}
  };
  const oldQuota = Promise.withResolvers();
  const newQuota = Promise.withResolvers();
  const replies = [oldQuota.promise, newQuota.promise];
  const context = vm.createContext({
    AbortSignal, window, document,
    __T3LUI_QUOTA_LOGIC__: quotaLogic,
    setInterval() {},
    clearInterval() {},
    fetch: () => replies.shift()
  });
  const inject = (version) => {
    window.__t3LocalUiTeardown?.();
    context.__T3LUI_BOOT__ = {
      version,
      css: version,
      apiBase: 'http://127.0.0.1:45678',
      config: { modules: { headerPoolPill: false, telemetryPill: false, tokenAnalytics: false } }
    };
    vm.runInContext(runtime, context);
  };

  inject('old');
  inject('new');
  assert.equal(replies.length, 0);
  const quotaResponse = { ok: true, json: async () => ({ accounts: [] }) };
  oldQuota.resolve(quotaResponse);
  await setImmediate();
  assert.equal(document.getElementById('t3lui-sidebar-quota-btn'), undefined);
  assert.equal(document.getElementById('t3lui-style').textContent, 'new');

  newQuota.resolve(quotaResponse);
  await setImmediate();
  assert.ok(document.getElementById('t3lui-sidebar-quota-btn'));
});

test('Windows relaunch passes proxy values literally to PowerShell', { skip: process.platform !== 'win32' }, () => {
  const proxy = "http://user: p'$`%&汉字@127.0.0.1:2080";
  const lines = buildWindowsProxyEnvironmentScript({
    HTTPS_PROXY: proxy,
    NO_PROXY: 'localhost,127.0.0.1',
    NODE_USE_ENV_PROXY: '1',
    UNRELATED: 'do not forward'
  });
  assert.equal(lines.length, 3);
  const ps = [...lines, '$env:HTTPS_PROXY', '$env:NO_PROXY', '$env:NODE_USE_ENV_PROXY'].join('\n');
  const encoded = Buffer.from("[Console]::OutputEncoding = [Text.Encoding]::UTF8\n" + ps, 'utf16le').toString('base64');
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
    encoding: 'utf8',
    windowsHide: true
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split(/\r?\n/), [proxy, 'localhost,127.0.0.1', '1']);
});

test('buildDaemonVbsContent launches the daemon hidden and keeps the task running', () => {
  const vbs = buildDaemonVbsContent('C:\\Program Files\\Node "v22"\\node.exe', 'C:\\Users\\demo\\.t3\\local-ui\\core\\daemon.mjs');
  assert.ok(vbs.startsWith('\uFEFF'));
  assert.ok(vbs.includes('CreateObject("WScript.Shell")'));
  assert.ok(vbs.includes('WshShell.Run(""'));
  assert.ok(vbs.includes('""C:\\Program Files\\Node ""v22""\\node.exe"" ""C:\\Users\\demo\\.t3\\local-ui\\core\\daemon.mjs""'));
  assert.ok(vbs.trimEnd().endsWith(', 0, True)'));
});

test('buildScheduledTaskXml generates valid UTF-16 Task Scheduler XML with optional triggers', () => {
  const xmlWithTriggers = buildScheduledTaskXml({
    taskName: 'T3LocalUiDaemon',
    vbsPath: 'C:\\Users\\demo\\.t3\\local-ui\\T3LocalUiDaemon.vbs',
    userAuthor: 'PC\\demo',
    principalId: 'S-1-5-21-1234',
    userSid: 'S-1-5-21-1234',
    includeTriggers: true,
    startBoundary: '2026-11-26T11:00:00'
  });

  assert.ok(xmlWithTriggers.startsWith('\uFEFF<?xml version="1.0" encoding="UTF-16"?>'));
  assert.ok(xmlWithTriggers.includes('<URI>\\T3LocalUiDaemon</URI>'));
  assert.ok(xmlWithTriggers.includes('<Command>wscript.exe</Command>'));
  assert.ok(xmlWithTriggers.includes('T3LocalUiDaemon.vbs'));
  assert.ok(xmlWithTriggers.includes('S:(ML;;NW;;;ME)'));
  assert.ok(xmlWithTriggers.includes('(A;;FA;;;S-1-5-21-1234)'));
  assert.ok(xmlWithTriggers.includes('<LogonTrigger>'));
  assert.ok(xmlWithTriggers.includes('<Interval>PT5M</Interval>'));
  assert.ok(xmlWithTriggers.includes('<StateChange>SessionUnlock</StateChange>'));
  assert.ok(xmlWithTriggers.includes('<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>'));

  const existingTriggers = '<Triggers><LogonTrigger><Enabled>true</Enabled></LogonTrigger></Triggers>';
  const xmlWithExistingTriggers = buildScheduledTaskXml({ vbsPath: 'T3LocalUiDaemon.vbs', existingTriggers });
  assert.ok(xmlWithExistingTriggers.includes(existingTriggers));
  assert.ok(!xmlWithExistingTriggers.includes('<TimeTrigger>'));
  const xmlWithDisabledTriggers = buildScheduledTaskXml({ vbsPath: 'T3LocalUiDaemon.vbs', existingTriggers, includeTriggers: false });
  assert.ok(xmlWithDisabledTriggers.includes('<Triggers />'));
  assert.ok(!xmlWithDisabledTriggers.includes('<LogonTrigger>'));

  const xmlNoTriggers = buildScheduledTaskXml({
    taskName: 'T3LocalUiRelaunch',
    vbsPath: 'C:\\Temp\\relaunch.vbs',
    userAuthor: 'PC\\demo',
    principalId: 'S-1-5-21-1234',
    userSid: 'S-1-5-21-1234',
    includeTriggers: false
  });
  assert.ok(xmlNoTriggers.includes('<URI>\\T3LocalUiRelaunch</URI>'));
  assert.ok(xmlNoTriggers.includes('<Triggers />'));
  assert.ok(!xmlNoTriggers.includes('<LogonTrigger>'));
  assert.ok(!xmlNoTriggers.includes('<TimeTrigger>'));
});

test('evaluateColdStartRelaunchDecision enforces startup window, WAL write, and cooldown guards', () => {
  const now = 1_700_000_000_000;
  const baseProc = {
    pid: 1234,
    exePath: 'C:\\Apps\\T3 Code (Nightly).exe',
    hasCdpFlag: false,
    hasUpdatedFlag: true,
    elapsedSec: 5
  };

  // Fresh --updated start within 25s -> allowed
  assert.deepEqual(evaluateColdStartRelaunchDecision(baseProc, { nowMs: now }), {
    allow: true,
    reason: 'cold-start-post-update'
  });

  // Already has CDP -> blocked
  assert.equal(
    evaluateColdStartRelaunchDecision({ ...baseProc, hasCdpFlag: true }, { nowMs: now }).reason,
    'already-has-cdp'
  );

  // Outside cold-start window (active user session) -> blocked & ignored
  assert.equal(
    evaluateColdStartRelaunchDecision({ ...baseProc, hasUpdatedFlag: false, elapsedSec: 15 }, { nowMs: now }).reason,
    'outside-cold-start-window'
  );

  // Active WAL write after process birth -> blocked
  assert.equal(
    evaluateColdStartRelaunchDecision(baseProc, { nowMs: now, walMtimeMs: now - 1000 }).reason,
    'active-wal-write'
  );

  // Within 60s cooldown -> blocked
  assert.equal(
    evaluateColdStartRelaunchDecision(baseProc, { nowMs: now, lastRelaunchAtMs: now - 10000 }).reason,
    'cooldown-guard'
  );
});

test('theme.css and runtime.js enforce design-taste visual rules (no violet/lavender, focus-visible, reduced-motion)', () => {
  const themeCss = fs.readFileSync(new URL('../core/theme.css', import.meta.url), 'utf8');
  const runtimeJs = fs.readFileSync(new URL('../core/runtime.js', import.meta.url), 'utf8');
  assert.ok(!themeCss.startsWith('\uFEFF'), 'theme.css must not start with UTF-8 BOM (breaks first :root rule)');
  assert.ok(!themeCss.toLowerCase().includes('#a855f7'));
  assert.ok(!themeCss.toLowerCase().includes('#818cf8'));
  assert.ok(!runtimeJs.toLowerCase().includes('#a855f7'));
  assert.ok(!runtimeJs.toLowerCase().includes('#818cf8'));
  assert.ok(themeCss.includes(':focus-visible'));
  assert.ok(themeCss.includes('prefers-reduced-motion: reduce'));
});
