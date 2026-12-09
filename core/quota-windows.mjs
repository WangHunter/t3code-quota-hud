import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { getPluginHomeDir } from './paths.mjs';

const execFileAsync = promisify(execFile);
const source = fileURLToPath(new URL('./quota-windows-host.cs', import.meta.url));
let hostPending;

export async function prepareWindowsQuotaHost(dir = path.join(getPluginHomeDir(), 'core')) {
  if (process.platform !== 'win32') return null;
  const version = createHash('sha256').update(await fs.readFile(source)).digest('hex').slice(0, 12);
  const host = path.join(dir, `quota-host-${version}.exe`);
  if (await fs.access(host).then(() => true, () => false)) return host;

  await fs.mkdir(dir, { recursive: true });
  const temp = path.join(dir, `quota-host-build-${randomBytes(6).toString('hex')}.exe`);
  try {
    const compile = 'Add-Type -Path $env:T3LUI_HOST_SOURCE -OutputAssembly $env:T3LUI_HOST_BUILD -OutputType WindowsApplication -ErrorAction Stop';
    await execFileAsync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', compile], {
      env: { ...process.env, T3LUI_HOST_SOURCE: source, T3LUI_HOST_BUILD: temp },
      windowsHide: true,
      timeout: 20_000
    });
    await fs.rename(temp, host).catch(async (error) => {
      if (!(await fs.access(host).then(() => true, () => false))) throw error;
    });
    return host;
  } finally {
    await fs.rm(temp, { force: true });
  }
}

export async function quietQuotaCommand(command, args, timeoutMs) {
  if (process.platform !== 'win32') return [command, args];
  hostPending ??= prepareWindowsQuotaHost().catch((error) => {
    hostPending = undefined;
    throw error;
  });
  return [await hostPending, [String(timeoutMs), command, ...args]];
}
