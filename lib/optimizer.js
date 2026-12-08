'use strict';
// CPU optimizer rules. When the whole machine is busy, it lowers the priority of
// listed programs that are using a lot of CPU, so they stop competing with other work.
// It never stops or kills anything, and it puts priorities back when the load drops.
// Every change is recorded in data/cpu-state.json so it can be undone.

const fs = require('fs');
const path = require('path');
const cpu = require('./cpu');

const STATE_FILE = (root) => path.join(root, 'data', 'cpu-state.json');

function readState(root) {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE(root), 'utf8'));
  } catch {
    return { lowered: [] };
  }
}

function writeState(root, state) {
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  fs.writeFileSync(STATE_FILE(root), JSON.stringify(state, null, 2));
}

// Decides what to lower. Only names from the config list are candidates, and processes
// already at Idle or BelowNormal are left alone.
function plan(snap, cfg) {
  const names = new Set((cfg.lowerNames || []).map((n) => n.toLowerCase()));
  return snap.procs
    .filter((p) => names.has(p.name.toLowerCase()))
    .filter((p) => p.pct >= cfg.procMinPct)
    .filter((p) => p.priority === 'Normal' || p.priority === 'AboveNormal' || p.priority === 'High')
    .map((p) => ({ id: p.id, name: p.name, pct: p.pct, from: p.priority, to: 'BelowNormal' }));
}

// One pass: lower busy listed programs while the machine is loaded, restore them once it calms down.
async function run(root, cfg, { apply }) {
  const snap = await cpu.snapshot();
  const state = readState(root);
  const report = {
    at: new Date().toISOString(),
    apply: !!apply,
    load: snap.load,
    lowerAt: cfg.loadPct,
    restoreBelow: cfg.restoreBelowLoad,
    lowered: [],
    restored: [],
    dropped: [],
    wouldLower: [],
  };

  // Restore first: forget processes that have exited, and restore the rest once load is low.
  const kept = [];
  for (const entry of state.lowered) {
    // A process that exited, or whose id now belongs to a different program, is forgotten.
    const current = await cpu.getProcess(entry.id);
    if (current === null || current.name.toLowerCase() !== String(entry.name).toLowerCase()) {
      report.dropped.push(entry);
      continue;
    }
    if (snap.load < cfg.restoreBelowLoad) {
      if (!apply || (await cpu.setPriority(entry.id, entry.from))) report.restored.push(entry);
      else kept.push(entry);
      continue;
    }
    kept.push(entry);
  }

  // Lower only while the machine is loaded.
  if (snap.load >= cfg.loadPct) {
    for (const p of plan(snap, cfg)) {
      if (kept.some((k) => k.id === p.id)) continue;
      if (!apply) {
        report.wouldLower.push(p);
        continue;
      }
      if (await cpu.setPriority(p.id, 'BelowNormal')) {
        kept.push({ id: p.id, name: p.name, from: p.from, loweredAt: new Date().toISOString() });
        report.lowered.push(p);
      }
    }
  }

  if (apply) writeState(root, { lowered: kept });
  report.stillLowered = kept.map((k) => ({ id: k.id, name: k.name, from: k.from }));
  report.topProcesses = snap.procs.slice(0, 8);
  return report;
}

// Put back every priority this tool changed, regardless of load.
async function restoreAll(root) {
  const state = readState(root);
  const restored = [];
  for (const entry of state.lowered) {
    const current = await cpu.getProcess(entry.id);
    if (current === null || current.name.toLowerCase() !== String(entry.name).toLowerCase()) continue;
    try {
      if (await cpu.setPriority(entry.id, entry.from)) restored.push(entry);
    } catch {
      // A bad entry in the state file must not block restoring the others.
    }
  }
  writeState(root, { lowered: [] });
  return { restored, count: restored.length };
}

module.exports = { run, restoreAll, plan };
