'use strict';
// Usage:
//   node cli.js            dry run: shows what would be deleted
//   node cli.js --apply    actually deletes the matched files

const { loadConfig, scanAndClean } = require('./lib/cleaner');

const apply = process.argv.includes('--apply');
const report = scanAndClean(loadConfig(__dirname), { apply, root: __dirname });

for (const t of report.targets) {
  const mb = (apply ? t.freedBytes : t.matchedBytes) / 1048576;
  const count = apply ? t.deleted : t.matchedFiles;
  const note = t.missing ? 'folder not found' : t.errors.join('; ');
  console.log(`${t.name.padEnd(28)} ${String(count).padStart(6)} files  ${mb.toFixed(1).padStart(8)} MB  ${note}`);
}
console.log('');
console.log(apply
  ? `Deleted ${report.totalFiles} files, freed ${(report.totalBytes / 1048576).toFixed(1)} MB.`
  : `Dry run: ${report.totalFiles} files (${(report.totalBytes / 1048576).toFixed(1)} MB) would be deleted. Add --apply to delete.`);
