import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { prepareWindowsQuotaHost } from '../core/quota-windows.mjs';

const execFileAsync = promisify(execFile);

test('Windows quota host keeps the CLI and its descendants off the interactive desktop', {
  skip: process.platform !== 'win32'
}, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 't3-quota-host-test-'));
  let host;
  try {
    host = await prepareWindowsQuotaHost(dir);
    const readDesktopName = `
Add-Type -Namespace QuotaTest -Name Desktop -MemberDefinition @'
[DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
[DllImport("user32.dll")] public static extern IntPtr GetThreadDesktop(uint thread);
[DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern bool GetUserObjectInformation(
    IntPtr handle, int property, System.Text.StringBuilder buffer, uint size, out uint used);
public static string Current() {
    System.Text.StringBuilder name = new System.Text.StringBuilder(256);
    uint used;
    if (!GetUserObjectInformation(GetThreadDesktop(GetCurrentThreadId()), 2, name, 512, out used)) {
        throw new InvalidOperationException("Could not read the thread desktop.");
    }
    return name.ToString();
}
'@
[QuotaTest.Desktop]::Current()`;
    const script = `
$desktop = & ([scriptblock]::Create($env:T3LUI_TEST_DESKTOP))
[Console]::WriteLine($desktop + '|' + [Console]::ReadLine())
$encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($env:T3LUI_TEST_DESKTOP))
& powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand $encoded`;
    const powershell = ['powershell.exe', '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script];
    const run = execFileAsync(host, ['15000', ...powershell], {
      env: { ...process.env, T3LUI_TEST_DESKTOP: readDesktopName }, windowsHide: true, timeout: 17_000
    });
    run.child.stdin.end('request-1\n');
    const { stdout } = await run;
    const [reply, descendant] = stdout.trim().split(/\r?\n/);
    const [desktop, request] = reply.split('|');
    assert.match(desktop, /^T3LocalUiQuota-\d+$/);
    assert.equal(request, 'request-1');
    assert.equal(descendant, desktop);
  } finally {
    if (host) await fs.rm(host, { force: true });
    await fs.rmdir(dir);
  }
});
