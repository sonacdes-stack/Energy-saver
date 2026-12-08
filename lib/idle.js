'use strict';
// Windows-only helpers: how long since the last keyboard/mouse input,
// whether any "keep awake" programs are running, and putting the PC to sleep.

const { execFile } = require('child_process');

const CSHARP = `using System;
using System.Runtime.InteropServices;
public static class GreenIdle {
  [StructLayout(LayoutKind.Sequential)]
  struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
  [DllImport("user32.dll")]
  static extern bool GetLastInputInfo(ref LASTINPUTINFO p);
  public static double IdleSeconds() {
    LASTINPUTINFO l = new LASTINPUTINFO();
    l.cbSize = (uint)Marshal.SizeOf(l);
    if (!GetLastInputInfo(ref l)) return -1;
    return ((uint)Environment.TickCount - l.dwTime) / 1000.0;
  }
}`;

function buildScript(names) {
  // Only plain process names are allowed, so nothing can be injected into the script.
  const list = names.filter((n) => /^[\w.-]+$/.test(n)).map((n) => `'${n}'`).join(',');
  return [
    'Add-Type -TypeDefinition @"',
    CSHARP,
    '"@',
    '$idle = [GreenIdle]::IdleSeconds()',
    `$names = @(${list})`,
    '$busy = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $names -contains $_.ProcessName } | ForEach-Object { $_.ProcessName } | Sort-Object -Unique)',
    '[pscustomobject]@{ idle = $idle; busy = $busy } | ConvertTo-Json -Compress',
  ].join('\n');
}

// Resolves { idle: seconds or null, busy: [running keep-awake process names] }.
function check(keepAwakeNames) {
  return new Promise((resolve, reject) => {
    const encoded = Buffer.from(buildScript(keepAwakeNames), 'utf16le').toString('base64');
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { timeout: 30000, windowsHide: true },
      (err, stdout) => {
        if (err) return reject(err);
        try {
          const o = JSON.parse(stdout.trim());
          resolve({
            idle: typeof o.idle === 'number' && o.idle >= 0 ? o.idle : null,
            busy: [].concat(o.busy || []),
          });
        } catch (e) {
          reject(e);
        }
      }
    );
  });
}

// Puts the PC to sleep (S3). The 'force' and 'wake events enabled' flags keep Wake-on-LAN working.
function sleep() {
  execFile('rundll32.exe', ['powrprof.dll,SetSuspendState', '0,1,0'], { windowsHide: true }, () => {});
}

module.exports = { check, sleep };
