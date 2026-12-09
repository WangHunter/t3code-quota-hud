#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { getTokenAnalyticsSnapshot } from './core/analytics.mjs';
import { CdpPageClient, discoverT3CodeTargets } from './core/cdp.mjs';
import { loadConfig } from './core/config.mjs';
import {
  CORE_DIR,
  PROJECT_ROOT,
  findDevToolsActivePortFiles,
  findT3CodeExecutable,
  findWindowsT3Shortcuts,
  getAntigravityConversationDirs,
  getClaudeProjectDirs,
  getCodexSessionDirs,
  getPluginBillingDir,
  getPluginHomeDir,
  getPluginPidPath,
  getPluginRuntimeStatePath,
  getPluginUserDir,
  getT3StateDbPath
} from './core/paths.mjs';
import { importRelayBillingFile } from './core/relay-billing.mjs';
import { prepareWindowsQuotaHost } from './core/quota-windows.mjs';
import { hasSqliteSupport } from './core/telemetry.mjs';

const args = process.argv.slice(2);
const command = args.find((a) => !a.startsWith('-')) || 'status';
const JSON_MODE = args.includes('--json');
const FORCE = args.includes('--force');
const NO_STARTUP = args.includes('--no-startup');
const PURGE = args.includes('--purge');
const AUTO_RELAUNCH = args.includes('--relaunch');

const DAEMON_TASK_NAME = 'T3LocalUiDaemon';
const RELAUNCH_TASK_NAME = 'T3LocalUiRelaunch';
const RELAUNCH_PROXY_VARIABLES = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'NODE_USE_ENV_PROXY'];

function out(obj, humanLines = []) {
  if (JSON_MODE) {
    process.stdout.write(JSON.stringify(obj, null, 2) + '\n');
  } else {
    for (const line of humanLines) {
      process.stdout.write(line + '\n');
    }
  }
}

function isPidAlive(pid) {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function readRuntimeState() {
  const p = getPluginRuntimeStatePath();
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
}

function httpGetJson(url, headers = {}, timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { headers, timeout: timeoutMs }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (body += c));
      res.on('end', () => {
        if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
          try {
            resolve(JSON.parse(body));
          } catch (e) {
            reject(e);
          }
        } else {
          reject(new Error(`HTTP ${res.statusCode}`));
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

async function queryDaemonHealth() {
  const st = readRuntimeState();
  if (!st?.port || !isPidAlive(st.pid)) return { running: false, state: st };
  try {
    const health = await httpGetJson(`http://127.0.0.1:${st.port}/api/health`);
    return { running: true, state: st, health };
  } catch {
    return { running: false, state: st };
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function runPowerShell(script) {
  return spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true
  });
}

export function buildWindowsProxyEnvironmentScript(env = process.env) {
  // The scheduled task starts with the login environment. Pass the caller's
  // proxy overrides to its child process using PowerShell-safe UTF-8 values.
  const lines = [];
  for (const name of RELAUNCH_PROXY_VARIABLES) {
    const value = env[name];
    if (typeof value !== 'string') continue;
    const encoded = Buffer.from(value, 'utf8').toString('base64');
    lines.push(`$env:${name} = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}'))`);
  }
  return lines;
}

function checkRunningT3CdpFlag() {
  if (process.platform !== 'win32') return { running: false, hasCdpFlag: false };
  const ps = `
    $procs = Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'T3 Code' -and $_.CommandLine -notmatch '--type=' -and $_.CommandLine -notmatch 'server\\.asar' }
    if (-not $procs) { Write-Output '{"running":false,"hasCdpFlag":false}'; exit 0 }
    $hasFlag = $false
    foreach ($p in $procs) {
      if ($p.CommandLine -match '--remote-debugging-port') { $hasFlag = $true }
    }
    Write-Output (@{ running = $true; hasCdpFlag = $hasFlag; count = @($procs).Count } | ConvertTo-Json -Compress)
  `;
  const res = runPowerShell(ps);
  try {
    return JSON.parse((res.stdout || '').trim());
  } catch {
    return { running: false, hasCdpFlag: false };
  }
}

export function addCdpArgToString(existingArgs) {
  const raw = String(existingArgs || '').trim();
  if (/--remote-debugging-port(?:=|\s|$)/i.test(raw)) return raw;
  return raw ? `${raw} --remote-debugging-port=0` : '--remote-debugging-port=0';
}

export function removeCdpArgFromString(existingArgs) {
  return String(existingArgs || '')
    .replace(/(?:^|\s)--remote-debugging-port(?:=\d+)?(?=\s|$)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function patchWindowsShortcuts() {
  if (process.platform !== 'win32') return { patched: [], skipped: true };
  const shortcuts = findWindowsT3Shortcuts();
  const backupPath = path.join(getPluginHomeDir(), 'shortcuts-backup.json');
  let backup = {};
  if (fs.existsSync(backupPath)) {
    try {
      backup = JSON.parse(fs.readFileSync(backupPath, 'utf8'));
    } catch {
      backup = {};
    }
  }

  const patched = [];
  for (const lnk of shortcuts) {
    const escaped = lnk.replace(/'/g, "''");
    const readRes = runPowerShell(`
      $wsh = New-Object -ComObject WScript.Shell
      $s = $wsh.CreateShortcut('${escaped}')
      @{ TargetPath = $s.TargetPath; Arguments = $s.Arguments } | ConvertTo-Json -Compress
    `);
    let info = null;
    try {
      info = JSON.parse((readRes.stdout || '').trim());
    } catch {
      continue;
    }
    if (!info?.TargetPath || !/t3\s*code/i.test(info.TargetPath)) continue;

    const origArgs = String(info.Arguments || '');
    if (!(lnk in backup)) {
      backup[lnk] = { originalArguments: origArgs };
    }
    const nextArgs = addCdpArgToString(origArgs);
    if (nextArgs !== origArgs) {
      const escArgs = nextArgs.replace(/'/g, "''");
      runPowerShell(`
        $wsh = New-Object -ComObject WScript.Shell
        $s = $wsh.CreateShortcut('${escaped}')
        $s.Arguments = '${escArgs}'
        $s.Save()
      `);
      patched.push({ path: lnk, arguments: nextArgs });
    } else {
      patched.push({ path: lnk, arguments: origArgs, alreadyPatched: true });
    }
  }

  fs.mkdirSync(getPluginHomeDir(), { recursive: true });
  fs.writeFileSync(backupPath, JSON.stringify(backup, null, 2) + '\n', 'utf8');
  return { patched, backupPath };
}

function restoreWindowsShortcuts() {
  if (process.platform !== 'win32') return [];
  const backupPath = path.join(getPluginHomeDir(), 'shortcuts-backup.json');
  const restored = [];
  let backup = {};
  if (fs.existsSync(backupPath)) {
    try {
      backup = JSON.parse(fs.readFileSync(backupPath, 'utf8'));
    } catch {
      backup = {};
    }
  }
  const allTargets = new Set([...Object.keys(backup), ...findWindowsT3Shortcuts()]);
  for (const lnk of allTargets) {
    if (!fs.existsSync(lnk)) continue;
    const escaped = lnk.replace(/'/g, "''");
    const origArgs =
      lnk in backup
        ? String(backup[lnk].originalArguments || '')
        : removeCdpArgFromString(
            runPowerShell(`
              $wsh = New-Object -ComObject WScript.Shell
              ($wsh.CreateShortcut('${escaped}')).Arguments
            `).stdout
          );
    const escArgs = origArgs.replace(/'/g, "''");
    runPowerShell(`
      $wsh = New-Object -ComObject WScript.Shell
      $s = $wsh.CreateShortcut('${escaped}')
      $s.Arguments = '${escArgs}'
      $s.Save()
    `);
    restored.push(lnk);
  }
  try {
    if (fs.existsSync(backupPath)) fs.unlinkSync(backupPath);
  } catch {
    // ignore
  }
  return restored;
}

function getStartupVbsPath() {
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'T3LocalUiDaemon.vbs');
}

export function buildDaemonVbsContent(nodeExe, daemonPath) {
  const cmd = `"${nodeExe}" "${daemonPath}"`.replace(/"/g, '""');
  return `\uFEFFSet WshShell = CreateObject("WScript.Shell")\r\nWScript.Quit WshShell.Run("${cmd}", 0, True)\r\n`;
}

function xmlEscape(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function formatLocalStartBoundary(date = new Date()) {
  const pad2 = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}:00`;
}

export function buildScheduledTaskXml({
  taskName = DAEMON_TASK_NAME,
  vbsPath,
  userAuthor = '',
  principalId = '',
  userSid = '',
  includeTriggers = true,
  startBoundary = '',
  existingTriggers = ''
}) {
  const author = userAuthor || principalId || os.userInfo().username;
  const principal = principalId || userSid || author;
  const sddl = `D:(A;;FA;;;BA)(A;;FA;;;SY)(A;;FA;;;IU)${userSid ? `(A;;FA;;;${userSid})` : ''}S:(ML;;NW;;;ME)`;
  const boundary = startBoundary || formatLocalStartBoundary();

  const triggersBlock = includeTriggers
    ? [
        '  <Triggers>',
        '    <LogonTrigger>',
        '      <Enabled>true</Enabled>',
        `      <UserId>${xmlEscape(principal)}</UserId>`,
        '    </LogonTrigger>',
        '    <TimeTrigger>',
        '      <Repetition>',
        '        <Interval>PT5M</Interval>',
        '        <StopAtDurationEnd>false</StopAtDurationEnd>',
        '      </Repetition>',
        `      <StartBoundary>${xmlEscape(boundary)}</StartBoundary>`,
        '      <Enabled>true</Enabled>',
        '    </TimeTrigger>',
        '    <SessionStateChangeTrigger>',
        '      <Enabled>true</Enabled>',
        '      <StateChange>SessionUnlock</StateChange>',
        `      <UserId>${xmlEscape(principal)}</UserId>`,
        '    </SessionStateChangeTrigger>',
        '  </Triggers>'
      ]
    : ['  <Triggers />'];

  return [
    '\uFEFF<?xml version="1.0" encoding="UTF-16"?>',
    '<Task version="1.3" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
    '  <RegistrationInfo>',
    `    <Author>${xmlEscape(author)}</Author>`,
    `    <URI>\\${xmlEscape(taskName)}</URI>`,
    `    <SecurityDescriptor>${xmlEscape(sddl)}</SecurityDescriptor>`,
    '  </RegistrationInfo>',
    '  <Principals>',
    '    <Principal id="Author">',
    `      <UserId>${xmlEscape(principal)}</UserId>`,
    '      <LogonType>InteractiveToken</LogonType>',
    '      <RunLevel>LeastPrivilege</RunLevel>',
    '    </Principal>',
    '  </Principals>',
    '  <Settings>',
    `    <MultipleInstancesPolicy>${taskName === DAEMON_TASK_NAME ? 'IgnoreNew' : 'Parallel'}</MultipleInstancesPolicy>`,
    '    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>',
    '    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>',
    '    <StartWhenAvailable>true</StartWhenAvailable>',
    '    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>',
    '    <Enabled>true</Enabled>',
    '    <UseUnifiedSchedulingEngine>true</UseUnifiedSchedulingEngine>',
    '  </Settings>',
    ...(includeTriggers && existingTriggers ? [existingTriggers] : triggersBlock),
    '  <Actions Context="Author">',
    '    <Exec>',
    '      <Command>wscript.exe</Command>',
    `      <Arguments>//B //NoLogo &quot;${xmlEscape(vbsPath)}&quot;</Arguments>`,
    '    </Exec>',
    '  </Actions>',
    '</Task>',
    ''
  ].join('\r\n');
}

function resolveWindowsUserIdentity() {
  let userAuthor =
    (process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\` : '') +
    (process.env.USERNAME || os.userInfo().username);
  let userSid = '';
  try {
    const whoRes = spawnSync('whoami', ['/user', '/fo', 'csv', '/nh'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 3000
    });
    if (whoRes.status === 0) {
      const m = String(whoRes.stdout || '')
        .trim()
        .match(/^"([^"]+)","(S-1-[^"]+)"/);
      if (m) {
        userAuthor = m[1];
        userSid = m[2];
      }
    }
  } catch {
    // ignore whoami error
  }
  return {
    userAuthor,
    userSid,
    principalId: userSid || userAuthor
  };
}

function writeWindowsDaemonVbs(installedDaemonPath) {
  const pluginHome = getPluginHomeDir();
  fs.mkdirSync(pluginHome, { recursive: true });
  const localVbs = path.join(pluginHome, 'T3LocalUiDaemon.vbs');
  const content = buildDaemonVbsContent(process.execPath, installedDaemonPath);
  fs.writeFileSync(localVbs, content, 'utf16le');
  return localVbs;
}

function queryWindowsScheduledTask(taskName = DAEMON_TASK_NAME) {
  if (process.platform !== 'win32') {
    return { supported: false, registered: false, status: 'unsupported', taskName };
  }
  const res = spawnSync('schtasks', ['/Query', '/TN', taskName], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 3000
  });
  const registered = res.status === 0;
  return {
    supported: true,
    registered,
    status: registered ? 'registered' : 'missing',
    taskName
  };
}

function installWindowsScheduledTask(vbsPath, { noStartup = NO_STARTUP } = {}) {
  if (process.platform !== 'win32') {
    return { ok: false, method: 'unsupported', taskName: DAEMON_TASK_NAME };
  }
  const previous = spawnSync('schtasks', ['/Query', '/TN', DAEMON_TASK_NAME, '/XML'], {
    windowsHide: true, timeout: 4000
  });
  const previousXml = previous.status === 0
    ? previous.stdout.toString(previous.stdout[0] === 0xff || previous.stdout[1] === 0 ? 'utf16le' : 'utf8')
    : '';
  const existingTriggers = /t3localuidaemon\.vbs/i.test(previousXml)
    ? previousXml.match(/<Triggers(?:\s*\/>|>[\s\S]*?<\/Triggers>)/i)?.[0]
    : '';
  const identity = resolveWindowsUserIdentity();
  const xml = buildScheduledTaskXml({
    taskName: DAEMON_TASK_NAME,
    vbsPath,
    userAuthor: identity.userAuthor,
    principalId: identity.principalId,
    userSid: identity.userSid,
    includeTriggers: !noStartup,
    existingTriggers
  });

  const tmpXmlPath = path.join(os.tmpdir(), `t3lui-task-${process.pid}.xml`);
  let createRes = null;
  try {
    fs.writeFileSync(tmpXmlPath, xml, 'utf16le');
    createRes = spawnSync('schtasks', ['/Create', '/TN', DAEMON_TASK_NAME, '/XML', tmpXmlPath, '/F'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 6000
    });
  } finally {
    try {
      if (fs.existsSync(tmpXmlPath)) fs.unlinkSync(tmpXmlPath);
    } catch {
      // ignore temp cleanup errors
    }
  }

  if (createRes && createRes.status === 0) {
    // Avoid duplicate Startup launch when Task Scheduler is registered
    try {
      const sp = getStartupVbsPath();
      if (fs.existsSync(sp)) fs.unlinkSync(sp);
    } catch {
      // ignore
    }
    return { ok: true, method: 'schtasks', taskName: DAEMON_TASK_NAME };
  }

  const errMsg =
    String(createRes?.stderr || createRes?.stdout || '').trim() ||
    `schtasks /Create exited with code ${createRes?.status ?? 'unknown'}`;

  // Reuse an already-registered task pointing to our VBS if present
  const queryRes = spawnSync('schtasks', ['/Query', '/TN', DAEMON_TASK_NAME, '/XML'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 4000
  });
  if (
    queryRes.status === 0 &&
    String(queryRes.stdout || '')
      .replace(/\0/g, '')
      .toLowerCase()
      .includes('t3localuidaemon.vbs')
  ) {
    return { ok: true, method: 'schtasks', taskName: DAEMON_TASK_NAME, reused: true };
  }

  // Fallback to Startup folder VBS unless --no-startup is specified
  if (!noStartup) {
    try {
      const startupPath = getStartupVbsPath();
      fs.mkdirSync(path.dirname(startupPath), { recursive: true });
      fs.copyFileSync(vbsPath, startupPath);
      return { ok: false, method: 'startup-vbs', taskName: DAEMON_TASK_NAME, error: errMsg };
    } catch {
      // ignore startup error
    }
  }
  return { ok: false, method: 'none', taskName: DAEMON_TASK_NAME, error: errMsg };
}

function deleteWindowsScheduledTask(taskName) {
  if (process.platform !== 'win32') return false;
  const res = spawnSync('schtasks', ['/Delete', '/TN', taskName, '/F'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 4000
  });
  return res.status === 0;
}

function copyDirFiles(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const src = path.join(srcDir, entry.name);
    const dst = path.join(dstDir, entry.name);
    if (entry.isDirectory()) copyDirFiles(src, dst);
    else fs.copyFileSync(src, dst);
  }
}

async function stopDaemon() {
  const pidPath = getPluginPidPath();
  let stoppedPid = null;
  if (fs.existsSync(pidPath)) {
    const pid = Number(fs.readFileSync(pidPath, 'utf8').trim());
    if (isPidAlive(pid)) {
      try {
        process.kill(pid, 'SIGTERM');
        stoppedPid = pid;
      } catch {
        // fallback Windows taskkill
        if (process.platform === 'win32') {
          spawnSync('taskkill', ['/PID', String(pid), '/F'], { windowsHide: true });
          stoppedPid = pid;
        }
      }
      for (let i = 0; i < 15 && isPidAlive(pid); i++) await sleep(120);
    }
    try {
      fs.unlinkSync(pidPath);
    } catch {
      // ignore
    }
  }
  return stoppedPid;
}

async function startDaemon(daemonEntryPath, { noStartup = NO_STARTUP } = {}) {
  await stopDaemon();

  let launchMethod = 'spawn';
  let scheduledTask = queryWindowsScheduledTask(DAEMON_TASK_NAME);

  if (process.platform === 'win32') {
    const vbsPath = writeWindowsDaemonVbs(daemonEntryPath);
    const taskReg = installWindowsScheduledTask(vbsPath, { noStartup });
    scheduledTask = queryWindowsScheduledTask(DAEMON_TASK_NAME);

    if (taskReg.ok) {
      const runRes = spawnSync('schtasks', ['/Run', '/TN', DAEMON_TASK_NAME], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 5000
      });
      if (runRes.status === 0) {
        launchMethod = 'schtasks';
        for (let i = 0; i < 25; i++) {
          await sleep(160);
          const h = await queryDaemonHealth();
          if (h.running) {
            return { ...h, launchMethod, scheduledTask, vbsPath };
          }
        }
      }
    }
  }

  // Fallback to detached spawn (non-Windows or if schtasks unavailable)
  const child = spawn(process.execPath, [daemonEntryPath], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true
  });
  child.unref();

  for (let i = 0; i < 25; i++) {
    await sleep(160);
    const h = await queryDaemonHealth();
    if (h.running) {
      return { ...h, launchMethod, scheduledTask };
    }
  }
  return { running: false, launchMethod, scheduledTask };
}

async function cmdDoctor() {
  const nodeParts = process.versions.node.split('.').map(Number);
  const nodeOk = nodeParts[0] > 22 || (nodeParts[0] === 22 && nodeParts[1] >= 13);
  const exe = findT3CodeExecutable();
  const stateDb = getT3StateDbPath();
  const shortcuts = findWindowsT3Shortcuts();
  const portFiles = findDevToolsActivePortFiles();
  const t3Proc = checkRunningT3CdpFlag();
  const cdpProbe = await discoverT3CodeTargets();
  const daemon = await queryDaemonHealth();
  const scheduledTask = queryWindowsScheduledTask(DAEMON_TASK_NAME);

  const report = {
    ok: nodeOk && Boolean(exe) && fs.existsSync(stateDb),
    nodeVersion: process.versions.node,
    nodeOk,
    sqliteSupported: hasSqliteSupport(),
    t3CodeExecutable: exe,
    stateDbExists: fs.existsSync(stateDb),
    antigravityDirs: getAntigravityConversationDirs(),
    codexDirs: getCodexSessionDirs(),
    claudeDirs: getClaudeProjectDirs(),
    windowsShortcuts: shortcuts,
    t3Process: t3Proc,
    devToolsActivePortFiles: portFiles,
    cdpReachable: cdpProbe.targets.length > 0,
    cdpTargets: cdpProbe.targets.length,
    daemonRunning: daemon.running,
    daemonPort: daemon.state?.port || null,
    scheduledTask
  };

  out(report, [
    '=== t3code-local-ui Doctor ===',
    `Node.js       : v${report.nodeVersion} (${nodeOk ? 'OK' : 'Need >=22.13.0'}) | node:sqlite: ${report.sqliteSupported ? 'OK' : 'Unavailable'}`,
    `T3 Code Exe   : ${exe || 'Not found'}`,
    `statev2.sqlite: ${report.stateDbExists ? stateDb : 'Missing'}`,
    `Antigravity   : ${report.antigravityDirs.length} dir(s)`,
    `Codex Logs    : ${report.codexDirs.length} dir(s)`,
    `Claude Logs   : ${report.claudeDirs.length} dir(s)`,
    `Shortcuts     : ${shortcuts.length} found`,
    `T3 CDP Flag   : ${t3Proc.running ? (t3Proc.hasCdpFlag ? 'Enabled' : 'Running WITHOUT --remote-debugging-port') : 'Not running'}`,
    `CDP Targets   : ${report.cdpTargets} reachable`,
    `Daemon        : ${daemon.running ? `Running (pid=${daemon.state.pid}, port=${daemon.state.port})` : 'Stopped'}`,
    ...(scheduledTask.supported ? [`ScheduledTask : ${scheduledTask.status} (${scheduledTask.taskName})`] : [])
  ]);
}

async function cmdInstall() {
  const pluginHome = getPluginHomeDir();
  const installedCore = path.join(pluginHome, 'core');
  const installedUser = getPluginUserDir();
  const userCfgPath = path.join(installedUser, 'config.json');

  copyDirFiles(CORE_DIR, installedCore);
  const quotaHostReady = process.platform !== 'win32' || Boolean(await prepareWindowsQuotaHost(installedCore).catch(() => null));
  fs.mkdirSync(installedUser, { recursive: true });
  if (!fs.existsSync(userCfgPath)) {
    fs.copyFileSync(path.join(PROJECT_ROOT, 'user', 'config.json'), userCfgPath);
  }

  const shortcutRes = patchWindowsShortcuts();
  const daemonEntry = path.join(installedCore, 'daemon.mjs');
  const daemonStatus = await startDaemon(daemonEntry, { noStartup: NO_STARTUP });
  const vbsPath = daemonStatus.vbsPath || (process.platform === 'win32' ? path.join(pluginHome, 'T3LocalUiDaemon.vbs') : null);
  const scheduledTask = daemonStatus.scheduledTask || queryWindowsScheduledTask(DAEMON_TASK_NAME);

  const t3Proc = checkRunningT3CdpFlag();
  const cdpProbe = await discoverT3CodeTargets();
  const cdpStatus =
    cdpProbe.targets.length > 0
      ? 'ready'
      : t3Proc.running && !t3Proc.hasCdpFlag
        ? 'missing_opt_in_flag'
        : 'waiting_for_t3code';

  const result = {
    ok: daemonStatus.running,
    installedDir: pluginHome,
    configPath: userCfgPath,
    quotaHostReady,
    vbsPath,
    scheduledTask,
    launchMethod: daemonStatus.launchMethod,
    shortcutsPatched: shortcutRes.patched,
    daemon: daemonStatus.running ? { pid: daemonStatus.state.pid, port: daemonStatus.state.port } : null,
    cdpStatus,
    needsRelaunch: cdpStatus === 'missing_opt_in_flag'
  };

  out(result, [
    '=== t3code-quota-hud Installed ===',
    `Install Dir  : ${pluginHome}`,
    `Config File  : ${userCfgPath}`,
    ...(quotaHostReady ? [] : ['Silent quota host could not be prepared. Local readers will retry on refresh.']),
    `Shortcuts    : ${shortcutRes.patched.length} patched (--remote-debugging-port=0)`,
    ...(scheduledTask.supported
      ? [`ScheduledTask: ${scheduledTask.registered ? 'Registered' : 'Missing'} (${scheduledTask.taskName})`]
      : []),
    `Daemon       : ${daemonStatus.running ? `Running (pid=${daemonStatus.state.pid}, port=${daemonStatus.state.port}, via=${daemonStatus.launchMethod})` : 'Failed to start'}`,
    `CDP Status   : ${cdpStatus}`,
    ...(cdpStatus === 'missing_opt_in_flag' && !AUTO_RELAUNCH
      ? [
          '',
          'Next Step: T3 Code is currently running without --remote-debugging-port=0.',
          'When idle, run:',
          `  node "${path.join(PROJECT_ROOT, 'install.mjs')}" relaunch`
        ]
      : [])
  ]);

  if (AUTO_RELAUNCH && cdpStatus === 'missing_opt_in_flag') {
    await cmdRelaunch();
  }
}

async function cmdStatus() {
  const daemon = await queryDaemonHealth();
  const cdpProbe = await discoverT3CodeTargets();
  const cfg = loadConfig();
  const scheduledTask = queryWindowsScheduledTask(DAEMON_TASK_NAME);
  const result = {
    ok: daemon.running,
    installed: fs.existsSync(path.join(getPluginHomeDir(), 'core', 'daemon.mjs')),
    daemonRunning: daemon.running,
    daemonPid: daemon.state?.pid || null,
    daemonPort: daemon.state?.port || null,
    scheduledTask,
    health: daemon.health || null,
    cdpTargets: cdpProbe.targets.length,
    config: cfg
  };
  out(result, [
    '=== t3code-local-ui Status ===',
    `Installed    : ${result.installed ? 'Yes' : 'No'}`,
    `Daemon       : ${result.daemonRunning ? `Running (pid=${result.daemonPid}, port=${result.daemonPort})` : 'Stopped'}`,
    ...(scheduledTask.supported ? [`ScheduledTask: ${scheduledTask.status} (${scheduledTask.taskName})`] : []),
    `CDP Targets  : ${result.cdpTargets}`,
    `Quota Style  : ${cfg.quota.style} | Auto-follow: ${cfg.quota.autoFollowProvider ? 'On' : 'Pinned'}`
  ]);
}

async function cmdVerify() {
  const daemon = await queryDaemonHealth();
  if (!daemon.running) {
    out({ ok: false, error: 'Daemon is not running. Run `node install.mjs install` first.' }, [
      'FAIL: Daemon is not running. Run `node install.mjs install` first.'
    ]);
    process.exit(1);
  }
  const verify = await httpGetJson(
    `http://127.0.0.1:${daemon.state.port}/api/verify-injection`,
    { 'X-T3-Local-UI-Token': daemon.state.token }
  );
  const targets = verify?.targets || [];
  const anyOk = targets.some((t) => t.ok && t.probe?.hasStyle);
  const res = {
    ok: anyOk,
    daemonPort: daemon.state.port,
    targets
  };
  out(res, [
    `=== t3code-local-ui Verify (${anyOk ? 'PASS' : 'WAITING'}) ===`,
    `Injected Targets: ${targets.length}`,
    ...targets.map(
      (t) =>
        `  - ${t.targetId}: style=${t.probe?.hasStyle} quotaCard=${t.probe?.hasQuotaCard} telemetry=${t.probe?.hasTelemetryPill} accounts=${t.probe?.quotaAccounts}`
    ),
    ...(targets.length === 0
      ? ['No CDP target detected yet. Relaunch T3 Code with --remote-debugging-port=0 and re-run verify.']
      : [])
  ]);
}

async function cmdRelaunch() {
  const exe = findT3CodeExecutable();
  if (!exe) {
    out({ ok: false, error: 'T3 Code executable not found.' }, ['ERROR: T3 Code executable not found.']);
    process.exit(1);
  }
  if ((process.env.T3_ACP_MCP_NODE || process.env.T3_ACP_MCP_CALL) && !FORCE) {
    const msg =
      'Refusing to kill T3 Code from inside an active T3 Code agent session without --force. Run this command in your terminal when idle.';
    out({ ok: false, blocked: true, error: msg }, [`BLOCKED: ${msg}`]);
    process.exit(2);
  }
  if (process.platform === 'win32') {
    const stamp = `${process.pid}-${Date.now()}`;
    const ps1Path = path.join(os.tmpdir(), `t3lui-relaunch-${stamp}.ps1`);
    const vbsPath = path.join(os.tmpdir(), `t3lui-relaunch-${stamp}.vbs`);
    const xmlPath = path.join(os.tmpdir(), `t3lui-relaunch-${stamp}.xml`);
    const escPs = (s) => String(s || '').replace(/'/g, "''");

    const ps1Content = [
      ...buildWindowsProxyEnvironmentScript(),
      `Remove-Item -LiteralPath '${escPs(ps1Path)}' -Force -ErrorAction SilentlyContinue`,
      'Start-Sleep -Milliseconds 800',
      "Get-Process | Where-Object { $_.Name -like 'T3 Code*' } | Stop-Process -Force -ErrorAction SilentlyContinue",
      'Start-Sleep -Milliseconds 1200',
      `Start-Process -FilePath '${escPs(exe)}' -ArgumentList '--remote-debugging-port=0'`,
      `schtasks /Delete /TN ${RELAUNCH_TASK_NAME} /F 2>$null | Out-Null`,
      `Remove-Item -LiteralPath '${escPs(vbsPath)}' -Force -ErrorAction SilentlyContinue`
    ].join('\r\n');

    const psCmd = `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "${ps1Path}"`.replace(
      /"/g,
      '""'
    );
    const vbsContent = `\uFEFFSet WshShell = CreateObject("WScript.Shell")\r\nWshShell.Run "${psCmd}", 0, False\r\n`;

    let taskLaunched = false;
    try {
      fs.writeFileSync(ps1Path, '\uFEFF' + ps1Content, 'utf8');
      fs.writeFileSync(vbsPath, vbsContent, 'utf16le');

      const identity = resolveWindowsUserIdentity();
      const xml = buildScheduledTaskXml({
        taskName: RELAUNCH_TASK_NAME,
        vbsPath,
        userAuthor: identity.userAuthor,
        principalId: identity.principalId,
        userSid: identity.userSid,
        includeTriggers: false
      });
      fs.writeFileSync(xmlPath, xml, 'utf16le');

      const createRes = spawnSync('schtasks', ['/Create', '/TN', RELAUNCH_TASK_NAME, '/XML', xmlPath, '/F'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 5000
      });
      if (createRes.status === 0) {
        const runRes = spawnSync('schtasks', ['/Run', '/TN', RELAUNCH_TASK_NAME], {
          encoding: 'utf8',
          windowsHide: true,
          timeout: 5000
        });
        if (runRes.status === 0) {
          taskLaunched = true;
        }
      }
    } finally {
      try {
        if (fs.existsSync(xmlPath)) fs.unlinkSync(xmlPath);
      } catch {
        // ignore
      }
    }

    if (!taskLaunched) {
      for (const f of [ps1Path, vbsPath]) {
        try {
          if (fs.existsSync(f)) fs.unlinkSync(f);
        } catch {
          // ignore
        }
      }
      deleteWindowsScheduledTask(RELAUNCH_TASK_NAME);
      runPowerShell(
        `Get-Process | Where-Object { $_.Name -like 'T3 Code*' } | Stop-Process -Force -ErrorAction SilentlyContinue`
      );
      await sleep(1200);
      const child = spawn(exe, ['--remote-debugging-port=0'], {
        detached: true,
        stdio: 'ignore',
        windowsHide: false
      });
      child.unref();
    }

    out(
      {
        ok: true,
        method: taskLaunched ? 'schtasks' : 'direct-spawn',
        launched: exe,
        args: ['--remote-debugging-port=0']
      },
      [
        `Relaunch scheduled (${taskLaunched ? 'Task Scheduler' : 'direct'}): ${exe} --remote-debugging-port=0`,
        'T3 Code will restart momentarily with remote debugging enabled.'
      ]
    );
    return;
  } else if (process.platform === 'darwin') {
    spawnSync('osascript', ['-e', 'tell application "T3 Code (Beta)" to quit']);
    await sleep(1200);
    spawn('open', ['-a', exe, '--args', '--remote-debugging-port=0'], { detached: true, stdio: 'ignore' }).unref();
  }
  out({ ok: true, launched: exe, args: ['--remote-debugging-port=0'] }, [
    `Relaunched T3 Code with --remote-debugging-port=0: ${exe}`
  ]);
}

function getArgValue(flag) {
  const prefix = `${flag}=`;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === flag && args[i + 1] && !args[i + 1].startsWith('-')) return args[i + 1];
    if (args[i].startsWith(prefix)) return args[i].slice(prefix.length);
  }
  return '';
}

function getPositionalArgs() {
  const flagsWithValue = new Set(['--provider', '--quota-per-usd', '--cny-rate']);
  const pos = [];
  for (let i = 0; i < args.length; i += 1) {
    if (flagsWithValue.has(args[i])) {
      i += 1;
      continue;
    }
    if (!args[i].startsWith('-')) pos.push(args[i]);
  }
  return pos;
}

async function cmdImportBilling() {
  const [, fileArg] = getPositionalArgs();
  if (!fileArg) {
    out(
      { ok: false, error: 'Missing billing file path' },
      [
        'Usage: node install.mjs import-billing <file.csv|file.json|file.jsonl> [--provider codex] [--quota-per-usd 500000] [--cny-rate 7.25] [--dry-run] [--json]',
        `Billing Dir: ${getPluginBillingDir()}`
      ]
    );
    process.exit(1);
  }
  const sourcePath = path.resolve(fileArg);
  if (!fs.existsSync(sourcePath)) {
    out({ ok: false, error: `File not found: ${sourcePath}` }, [`File not found: ${sourcePath}`]);
    process.exit(1);
  }

  const dryRun = args.includes('--dry-run');
  const provider = getArgValue('--provider') || '';
  const quotaPerUsd = Number(getArgValue('--quota-per-usd') || 500_000);
  const cnyRate = Number(getArgValue('--cny-rate') || 7.25);
  const billingDir = getPluginBillingDir();

  const beforeSnap = getTokenAnalyticsSnapshot({ force: true });
  const beforeUnpriced = beforeSnap.facts.reduce((n, f) => n + f.unpriced, 0);

  let imported;
  let afterUnpriced = beforeUnpriced;
  let matchedCalls = 0;

  if (dryRun) {
    const tmpBillingDir = fs.mkdtempSync(path.join(os.tmpdir(), 't3lui-bill-dry-'));
    try {
      for (const existing of fs.existsSync(billingDir) ? fs.readdirSync(billingDir) : []) {
        const src = path.join(billingDir, existing);
        if (fs.statSync(src).isFile()) fs.copyFileSync(src, path.join(tmpBillingDir, existing));
      }
      imported = importRelayBillingFile(sourcePath, tmpBillingDir, {
        dryRun: false,
        provider,
        quotaPerUsd,
        cnyRate
      });
      if (imported.records.length > 0) {
        const drySnap = getTokenAnalyticsSnapshot({ force: true, billingDir: tmpBillingDir });
        afterUnpriced = drySnap.facts.reduce((n, f) => n + f.unpriced, 0);
        matchedCalls = Math.max(0, beforeUnpriced - afterUnpriced);
      }
    } finally {
      fs.rmSync(tmpBillingDir, { recursive: true, force: true });
    }
  } else {
    imported = importRelayBillingFile(sourcePath, billingDir, {
      dryRun: false,
      provider,
      quotaPerUsd,
      cnyRate
    });
    if (imported.records.length > 0) {
      const afterSnap = getTokenAnalyticsSnapshot({ force: true });
      afterUnpriced = afterSnap.facts.reduce((n, f) => n + f.unpriced, 0);
      matchedCalls = Math.max(0, beforeUnpriced - afterUnpriced);
    }
  }

  const result = {
    ok: true,
    dryRun,
    sourcePath,
    billingDir,
    outPath: dryRun ? null : imported.outPath,
    totalRows: imported.totalRows,
    parsedRecords: imported.records.length,
    skippedRows: imported.skipped,
    beforeUnpriced,
    afterUnpriced,
    matchedCalls
  };
  out(result, [
    `=== Relay Billing Import${dryRun ? ' (Dry Run)' : ''} ===`,
    `Source        : ${sourcePath}`,
    ...(dryRun ? [] : [`Saved To      : ${imported.outPath}`]),
    `Parsed Rows   : ${imported.records.length} / ${imported.totalRows} (skipped ${imported.skipped})`,
    `Matched Calls : ${matchedCalls} (unpriced ${beforeUnpriced} -> ${afterUnpriced})`
  ]);
}

async function cmdUninstall() {
  // 1. Live teardown on any connected T3 Code windows
  let tornDown = 0;
  try {
    const { targets } = await discoverT3CodeTargets();
    for (const t of targets) {
      const client = new CdpPageClient(t);
      try {
        await client.connect(2000);
        await client.evaluate(`typeof window.__t3LocalUiTeardown === 'function' && window.__t3LocalUiTeardown()`);
        tornDown += 1;
      } catch {
        // ignore
      } finally {
        client.close();
      }
    }
  } catch {
    // ignore
  }

  // 2. Stop daemon & remove Windows Scheduled Tasks
  const stoppedPid = await stopDaemon();
  const taskDeleted = deleteWindowsScheduledTask(DAEMON_TASK_NAME);
  deleteWindowsScheduledTask(RELAUNCH_TASK_NAME);

  // 3. Restore shortcuts & remove Startup VBS
  const restoredShortcuts = restoreWindowsShortcuts();
  if (process.platform === 'win32') {
    try {
      const sp = getStartupVbsPath();
      if (fs.existsSync(sp)) fs.unlinkSync(sp);
    } catch {
      // ignore
    }
  }

  // 4. Clean installed files
  const pluginHome = getPluginHomeDir();
  if (PURGE) {
    fs.rmSync(pluginHome, { recursive: true, force: true });
  } else {
    fs.rmSync(path.join(pluginHome, 'core'), { recursive: true, force: true });
    for (const f of ['daemon-state.json', 'T3LocalUiDaemon.vbs']) {
      try {
        fs.unlinkSync(path.join(pluginHome, f));
      } catch {
        // ignore
      }
    }
  }

  const res = {
    ok: true,
    tornDownTargets: tornDown,
    stoppedPid,
    taskDeleted,
    restoredShortcuts,
    purged: PURGE
  };
  out(res, [
    '=== t3code-local-ui Uninstalled ===',
    `Live UI Removed   : ${tornDown} window(s)`,
    `Daemon Stopped    : ${stoppedPid || 'Already stopped'}`,
    ...(process.platform === 'win32' ? [`ScheduledTask Del : ${taskDeleted ? 'Removed' : 'Not present'}`] : []),
    `Shortcuts Restored: ${restoredShortcuts.length}`,
    `Config Preserved  : ${PURGE ? 'Purged' : path.join(pluginHome, 'user', 'config.json')}`
  ]);
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));

if (isMain) {
  (async () => {
    switch (command) {
      case 'doctor':
        await cmdDoctor();
        break;
      case 'install':
        await cmdInstall();
        break;
      case 'status':
        await cmdStatus();
        break;
      case 'verify':
        await cmdVerify();
        break;
      case 'relaunch':
        await cmdRelaunch();
        break;
      case 'start-daemon': {
        const entry = fs.existsSync(path.join(getPluginHomeDir(), 'core', 'daemon.mjs'))
          ? path.join(getPluginHomeDir(), 'core', 'daemon.mjs')
          : path.join(CORE_DIR, 'daemon.mjs');
        const st = await startDaemon(entry);
        out({ ok: st.running, ...st }, [st.running ? `Daemon started on port ${st.state.port}` : 'Failed to start daemon']);
        break;
      }
      case 'stop-daemon': {
        const pid = await stopDaemon();
        out({ ok: true, stoppedPid: pid }, [pid ? `Stopped daemon pid=${pid}` : 'Daemon was not running']);
        break;
      }
      case 'import-billing':
        await cmdImportBilling();
        break;
      case 'uninstall':
        await cmdUninstall();
        break;
      default:
        out(
          { ok: false, error: `Unknown command: ${command}` },
          ['Usage: node install.mjs <doctor|install|status|verify|relaunch|start-daemon|stop-daemon|import-billing|uninstall> [--json]']
        );
        process.exit(1);
    }
  })().catch((err) => {
    out({ ok: false, error: String(err?.stack || err) }, [`ERROR: ${err?.message || err}`]);
    process.exit(1);
  });
}
