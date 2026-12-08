'use strict';
// Windows-only CPU helpers: overall load, the busiest processes, and changing a
// process's priority class (which does not stop or kill anything).

const { execFile } = require('child_process');

const SNAPSHOT_SCRIPT = `
$cores = [Environment]::ProcessorCount
$before = @{}
foreach ($p in Get-Process -ErrorAction SilentlyContinue) {
  try { $before[$p.Id] = $p.TotalProcessorTime.TotalSeconds } catch {}
}
$load = (Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average
Start-Sleep -Seconds 2
$rows = foreach ($p in Get-Process -ErrorAction SilentlyContinue) {
  if (-not $before.ContainsKey($p.Id)) { continue }
  try {
    $d = $p.TotalProcessorTime.TotalSeconds - $before[$p.Id]
    if ($d -gt 0) {
      $prio = 'unknown'
      try { $prio = [string]$p.PriorityClass } catch {}
      [pscustomobject]@{ id = $p.Id; name = $p.ProcessName; pct = [math]::Round($d / (2 * $cores) * 100, 1); priority = $prio }
    }
  } catch {}
}
[pscustomobject]@{ cores = $cores; load = [math]::Round([double]$load, 1); procs = @($rows | Sort-Object pct -Descending | Select-Object -First 15) } | ConvertTo-Json -Depth 4 -Compress
`;

function runPowerShell(script, timeoutMs) {
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout) => (err ? reject(err) : resolve(stdout.trim()))
    );
  });
}

// Overall load (0-100) and the top processes by share of total CPU, sampled over 2 seconds.
async function snapshot() {
  const o = JSON.parse(await runPowerShell(SNAPSHOT_SCRIPT, 60000));
  return { cores: o.cores, load: o.load, procs: [].concat(o.procs || []) };
}

const ALLOWED_CLASSES = ['Idle', 'BelowNormal', 'Normal', 'AboveNormal', 'High'];

// Returns true if the priority was changed. Fails quietly for processes we are not allowed to change.
async function setPriority(id, className) {
  if (!Number.isInteger(id) || !ALLOWED_CLASSES.includes(className)) throw new Error('bad priority request');
  const script = `try { (Get-Process -Id ${id} -ErrorAction Stop).PriorityClass = '${className}'; 'ok' } catch { 'fail' }`;
  return (await runPowerShell(script, 15000)) === 'ok';
}

// Reads a process's name and priority class, or null if it has exited or cannot be read.
async function getProcess(id) {
  if (!Number.isInteger(id)) return null;
  const out = await runPowerShell(
    `try { $p = Get-Process -Id ${id} -ErrorAction Stop; $p.ProcessName + '|' + [string]$p.PriorityClass } catch { 'none' }`,
    15000
  );
  const [name, priority] = out.split('|');
  return out === 'none' || !priority ? null : { name, priority };
}

module.exports = { snapshot, setPriority, getProcess, ALLOWED_CLASSES };
