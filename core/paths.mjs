import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const PROJECT_ROOT = path.resolve(__dirname, '..');
export const CORE_DIR = path.join(PROJECT_ROOT, 'core');

export function getHomeDir() {
  return os.homedir();
}

export function getT3HomeDir() {
  if (process.env.T3_HOME && process.env.T3_HOME.trim()) {
    return path.resolve(process.env.T3_HOME.trim());
  }
  return path.join(getHomeDir(), '.t3');
}

export function getT3UserDataDir() {
  return path.join(getT3HomeDir(), 'userdata');
}

export function getPluginHomeDir() {
  if (process.env.T3_LOCAL_UI_HOME && process.env.T3_LOCAL_UI_HOME.trim()) {
    return path.resolve(process.env.T3_LOCAL_UI_HOME.trim());
  }
  return path.join(getT3HomeDir(), 'local-ui');
}

export function getPluginUserDir() {
  return path.join(getPluginHomeDir(), 'user');
}

export function getPluginBillingDir() {
  return path.join(getPluginUserDir(), 'billing');
}

export function getPluginConfigPath() {
  const installed = path.join(getPluginUserDir(), 'config.json');
  if (fs.existsSync(installed)) return installed;
  return path.join(PROJECT_ROOT, 'user', 'config.json');
}

export function getPluginRuntimeStatePath() {
  return path.join(getPluginHomeDir(), 'daemon-state.json');
}

export function getPluginPidPath() {
  return path.join(getPluginHomeDir(), 'daemon.pid');
}

export function getPluginLogPath() {
  return path.join(getPluginHomeDir(), 'daemon.log');
}

export function getPluginAnalyticsCachePath() {
  return path.join(getPluginHomeDir(), '.cache', 'token-analytics-index.json');
}

export function getT3StateDbPath() {
  return path.join(getT3UserDataDir(), 'statev2.sqlite');
}

export function getT3ModelRatesPath() {
  return path.join(getT3UserDataDir(), 'usage-model-rates.json');
}

export function getT3SettingsPath() {
  return path.join(getT3UserDataDir(), 'settings.json');
}

export function getT3UsageScanCachePath() {
  const userData = getT3UserDataDir();
  if (!fs.existsSync(userData)) return path.join(userData, 'usage-scan-cache-v17.json');
  const candidates = fs
    .readdirSync(userData)
    .filter((name) => /^usage-scan-cache-v\d+\.json$/i.test(name))
    .sort((a, b) => {
      const va = Number(a.match(/v(\d+)/i)?.[1] || 0);
      const vb = Number(b.match(/v(\d+)/i)?.[1] || 0);
      return vb - va;
    });
  return path.join(userData, candidates[0] || 'usage-scan-cache-v17.json');
}

export function getElectronUserDataCandidates() {
  const home = getHomeDir();
  const candidates = [];
  if (process.env.T3_ELECTRON_USER_DATA) {
    candidates.push(path.resolve(process.env.T3_ELECTRON_USER_DATA));
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    candidates.push(
      path.join(appData, 't3code-v2'),
      path.join(appData, 'T3 Code (Beta)'),
      path.join(appData, 'T3 Code'),
      path.join(appData, 't3code')
    );
  } else if (process.platform === 'darwin') {
    const appSupport = path.join(home, 'Library', 'Application Support');
    candidates.push(
      path.join(appSupport, 't3code-v2'),
      path.join(appSupport, 'T3 Code (Beta)'),
      path.join(appSupport, 'T3 Code'),
      path.join(appSupport, 't3code')
    );
  } else {
    const cfg = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
    candidates.push(
      path.join(cfg, 't3code-v2'),
      path.join(cfg, 'T3 Code (Beta)'),
      path.join(cfg, 'T3 Code'),
      path.join(cfg, 't3code')
    );
  }
  return Array.from(new Set(candidates));
}

export function findDevToolsActivePortFiles() {
  const out = [];
  for (const dir of getElectronUserDataCandidates()) {
    const p = path.join(dir, 'DevToolsActivePort');
    if (fs.existsSync(p)) out.push(p);
  }
  return out;
}

export function getAntigravityConversationDirs() {
  const dirs = [];
  const agProvidersRoot = path.join(getT3UserDataDir(), 'providers', 'antigravity');
  if (fs.existsSync(agProvidersRoot)) {
    for (const entry of fs.readdirSync(agProvidersRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const convDir = path.join(agProvidersRoot, entry.name, 'antigravity-acp', 'conversations');
      if (fs.existsSync(convDir)) dirs.push(convDir);
    }
  }
  const fallback = path.join(getHomeDir(), '.gemini', 'antigravity', 'conversations');
  if (fs.existsSync(fallback)) dirs.push(fallback);
  return dirs;
}

export function getCodexSessionDirs() {
  const dirs = new Set();
  const home = getHomeDir();
  const defaultDir = path.join(home, '.codex', 'sessions');
  if (fs.existsSync(defaultDir)) dirs.add(defaultDir);

  if (process.env.CODEX_HOME) {
    const envDir = path.join(process.env.CODEX_HOME, 'sessions');
    if (fs.existsSync(envDir)) dirs.add(envDir);
  }

  // Also discover configured/scanned directories from T3's usage-scan-cache
  try {
    const cachePath = getT3UsageScanCachePath();
    if (fs.existsSync(cachePath)) {
      const raw = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
      const sources = raw?.sources || {};
      for (const [k, v] of Object.entries(sources)) {
        if (k.startsWith('codex\u0000') && v?.dir && fs.existsSync(v.dir)) {
          dirs.add(v.dir);
        }
      }
      const covered = raw?.coveredSince || {};
      for (const k of Object.keys(covered)) {
        if (k.startsWith('codex\u0000')) {
          const d = k.slice('codex\u0000'.length);
          if (d && fs.existsSync(d)) dirs.add(d);
        }
      }
    }
  } catch {
    // ignore malformed cache
  }
  return Array.from(dirs);
}

export function getClaudeProjectDirs() {
  const dirs = new Set();
  const home = getHomeDir();
  const defaultDir = path.join(home, '.claude', 'projects');
  if (fs.existsSync(defaultDir)) dirs.add(defaultDir);

  if (process.env.CLAUDE_CONFIG_DIR) {
    const envDir = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects');
    if (fs.existsSync(envDir)) dirs.add(envDir);
  }

  try {
    const cachePath = getT3UsageScanCachePath();
    if (fs.existsSync(cachePath)) {
      const raw = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
      for (const [k, v] of Object.entries(raw?.sources || {})) {
        if (k.startsWith('claude\u0000') && v?.dir && fs.existsSync(v.dir)) {
          dirs.add(v.dir);
        }
      }
    }
  } catch {
    // ignore
  }
  return Array.from(dirs);
}

export function findT3CodeExecutable() {
  if (process.env.T3_CODE_EXE && fs.existsSync(process.env.T3_CODE_EXE)) {
    return process.env.T3_CODE_EXE;
  }
  if (process.platform === 'win32') {
    const home = getHomeDir();
    const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
    const candidates = [
      path.join(localAppData, 'Programs', 't3code', 'T3 Code (Beta).exe'),
      path.join(localAppData, 'Programs', 't3code', 'T3 Code.exe'),
      path.join(localAppData, 'Programs', 'T3 Code (Beta)', 'T3 Code (Beta).exe'),
      path.join(localAppData, 'Programs', 'T3 Code', 'T3 Code.exe'),
      path.join(programFiles, 'T3 Code (Beta)', 'T3 Code (Beta).exe'),
      path.join(programFiles, 'T3 Code', 'T3 Code.exe')
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }

    // Discover custom install locations (e.g. non-system drives) from running process or shortcuts
    try {
      const ps = `
        $p = Get-CimInstance Win32_Process | Where-Object { $_.Name -match '^T3\\s*Code' -and $_.ExecutablePath } | Select-Object -First 1 -ExpandProperty ExecutablePath
        if ($p) { Write-Output $p; exit 0 }
      `;
      const procRes = spawnSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps],
        { encoding: 'utf8', windowsHide: true, timeout: 4000 }
      );
      const fromProc = (procRes.stdout || '').trim();
      if (fromProc && fs.existsSync(fromProc)) return fromProc;
    } catch {
      // ignore process lookup failure
    }

    for (const lnk of findWindowsT3Shortcuts()) {
      try {
        const escaped = lnk.replace(/'/g, "''");
        const res = spawnSync(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-ExecutionPolicy',
            'Bypass',
            '-Command',
            `$wsh = New-Object -ComObject WScript.Shell; ($wsh.CreateShortcut('${escaped}')).TargetPath`
          ],
          { encoding: 'utf8', windowsHide: true, timeout: 4000 }
        );
        const target = (res.stdout || '').trim();
        if (target && fs.existsSync(target)) return target;
      } catch {
        // ignore shortcut lookup failure
      }
    }
  } else if (process.platform === 'darwin') {
    const candidates = [
      '/Applications/T3 Code (Beta).app',
      '/Applications/T3 Code.app',
      path.join(getHomeDir(), 'Applications', 'T3 Code (Beta).app'),
      path.join(getHomeDir(), 'Applications', 'T3 Code.app')
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
  }
  return null;
}

export function getWindowsShortcutSearchRoots(extraRoots = []) {
  if (process.platform !== 'win32') return [];
  const home = getHomeDir();
  const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const roots = [
    path.join(home, 'Desktop'),
    path.join(home, 'OneDrive', 'Desktop'),
    'C:\\Users\\Public\\Desktop',
    path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    path.join(appData, 'Microsoft', 'Internet Explorer', 'Quick Launch', 'User Pinned', 'TaskBar'),
    'C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs'
  ];

  for (const envKey of ['OneDrive', 'OneDriveConsumer', 'OneDriveCommercial']) {
    const val = process.env[envKey];
    if (val && val.trim()) {
      roots.push(path.join(val.trim(), 'Desktop'));
    }
  }

  for (const r of Array.isArray(extraRoots) ? extraRoots : []) {
    if (r && typeof r === 'string' && r.trim()) {
      roots.push(r.trim());
    }
  }

  return Array.from(new Set(roots.map((r) => path.resolve(r))));
}

function collectLnkFiles(roots) {
  const lnks = [];
  function walk(dir, depth = 0) {
    if (depth > 3 || !fs.existsSync(dir)) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full, depth + 1);
      else if (e.name.toLowerCase().endsWith('.lnk')) {
        lnks.push(full);
      }
    }
  }
  for (const r of roots) walk(r, 0);
  return Array.from(new Set(lnks));
}

export function findWindowsT3Shortcuts(extraRoots = []) {
  if (process.platform !== 'win32') return [];
  const shellDesktops = [];
  try {
    const ps = [
      "[Environment]::GetFolderPath('Desktop')",
      "[Environment]::GetFolderPath('CommonDesktopDirectory')"
    ].join('; ');
    const res = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps],
      { encoding: 'utf8', windowsHide: true, timeout: 4000 }
    );
    if (res.status === 0 && res.stdout) {
      for (const line of res.stdout.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed) shellDesktops.push(trimmed);
      }
    }
  } catch {
    // ignore PowerShell error and use static roots
  }

  const roots = getWindowsShortcutSearchRoots([...extraRoots, ...shellDesktops]);
  const allLnks = collectLnkFiles(roots);
  if (allLnks.length === 0) return [];

  // Batch-inspect shortcut TargetPath in a single PowerShell call so renamed shortcuts
  // pointing to T3 Code are also discovered cleanly.
  try {
    const b64 = Buffer.from(JSON.stringify(allLnks), 'utf8').toString('base64');
    const ps = `
      $paths = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${b64}')) | ConvertFrom-Json
      $wsh = New-Object -ComObject WScript.Shell
      $hits = @()
      foreach ($p in $paths) {
        try {
          $s = $wsh.CreateShortcut($p)
          $tp = [string]$s.TargetPath
          if ($tp -match 'T3\\s*Code' -or $tp -match '\\\\t3code(\\.exe)?$') {
            $hits += $p
          }
        } catch {}
      }
      $hits | ConvertTo-Json -Compress
    `;
    const res = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps],
      { encoding: 'utf8', windowsHide: true, timeout: 6000 }
    );
    if (res.status === 0) {
      const stdout = (res.stdout || '').trim();
      if (!stdout) return [];
      const parsed = JSON.parse(stdout);
      const list = Array.isArray(parsed) ? parsed : typeof parsed === 'string' ? [parsed] : [];
      return Array.from(new Set(list));
    }
  } catch {
    // fall back to filename match
  }

  return allLnks.filter((full) => /t3\s*code/i.test(path.basename(full)));
}
