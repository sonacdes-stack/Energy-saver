'use strict';
// Usage:
//   node cpu-cli.js             check load and show what would be lowered (no changes)
//   node cpu-cli.js --apply     lower busy listed programs now if the load is high
//   node cpu-cli.js --restore   put back every priority this tool changed

const path = require('path');
const { loadConfig } = require('./lib/cleaner');
const optimizer = require('./lib/optimizer');

async function main() {
  const root = __dirname;
  if (process.argv.includes('--restore')) {
    const r = await optimizer.restoreAll(root);
    console.log(`Restored ${r.count} program(s).`);
    return;
  }
  const cfg = loadConfig(root).cpuOptimizer;
  if (!cfg) throw new Error('config.json has no cpuOptimizer section.');
  const apply = process.argv.includes('--apply');
  const r = await optimizer.run(root, cfg, { apply });
  console.log(`CPU load: ${r.load}% (lower above ${r.lowerAt}%, restore below ${r.restoreBelow}%)`);
  const list = (items) => items.map((p) => `${p.name} (${p.pct}%, ${p.from})`).join(', ');
  if (r.wouldLower.length) console.log(`Would lower: ${list(r.wouldLower)}`);
  if (r.lowered.length) console.log(`Lowered: ${list(r.lowered)}`);
  if (r.restored.length) console.log(`Restored: ${r.restored.map((p) => p.name).join(', ')}`);
  if (!r.wouldLower.length && !r.lowered.length && !r.restored.length) console.log('No changes needed.');
  console.log('');
  console.log('Busiest processes:');
  for (const p of r.topProcesses) console.log(`  ${p.name.padEnd(28)} ${String(p.pct).padStart(5)}%  ${p.priority}`);
  if (!apply) console.log('\nDry run: nothing changed. Add --apply to lower priorities.');
}

main().catch((e) => {
  console.error(path.basename(__filename), 'error:', e.message);
  process.exit(1);
});
