'use strict';
// Finds and (optionally) deletes old cache files and rotated logs.
// Safety rules: dry run unless apply is true, never follow symlinks,
// refuse broad roots such as C:\, and only touch files matching the target's regex.

const fs = require('fs');
const path = require('path');

function loadConfig(root) {
  const file = process.env.GREEN_CONFIG
    || (fs.existsSync(path.join(root, 'config.json'))
      ? path.join(root, 'config.json')
      : path.join(root, 'config.example.json'));
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// Expands %VAR% using environment variables; unknown names are left as-is.
function expandPath(p) {
  return p.replace(/%([^%]+)%/g, (m, name) => (process.env[name] !== undefined ? process.env[name] : m));
}

function isTooBroad(p) {
  return p === path.parse(p).root || p.length < 4;
}

function listFiles(dir, recursive, out) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.isSymbolicLink()) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (recursive) listFiles(full, true, out);
    } else if (e.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function scanTarget(target, cutoffMs) {
  const expanded = expandPath(String(target.path || ''));
  const root = path.resolve(expanded);
  const result = {
    name: target.name,
    path: root,
    olderThanDays: target.olderThanDays ?? 7,
    candidates: [],
    bytes: 0,
    deleted: 0,
    freedBytes: 0,
    skipped: 0,
    errors: [],
    missing: false,
  };
  // A relative or empty path would resolve to the current folder, and an unknown %VAR%
  // stays in the path; both mean the config is wrong, so refuse rather than guess.
  if (!path.isAbsolute(expanded) || expanded.includes('%')) {
    result.errors.push('refused: path must be absolute and all %VARIABLES% must exist');
    return result;
  }
  if (isTooBroad(root)) {
    result.errors.push('refused: this path is too broad');
    return result;
  }
  if (!fs.existsSync(root)) {
    result.missing = true;
    return result;
  }
  const re = new RegExp(target.match || '.', 'i');
  for (const file of listFiles(root, target.recursive !== false, [])) {
    if (!re.test(path.basename(file))) continue;
    let st;
    try {
      st = fs.lstatSync(file);
    } catch {
      continue;
    }
    if (!st.isFile() || st.mtimeMs > cutoffMs) continue;
    result.candidates.push({ file, size: st.size });
    result.bytes += st.size;
  }
  return result;
}

function deleteCandidates(result) {
  for (const c of result.candidates) {
    try {
      fs.unlinkSync(c.file);
      result.deleted++;
      result.freedBytes += c.size;
    } catch (e) {
      // Files in use by another program are locked on Windows; skip them.
      result.skipped++;
      if (result.errors.length < 5) result.errors.push(`${path.basename(c.file)}: ${e.code || e.message}`);
    }
  }
}

function scanAndClean(cfg, { apply, root }) {
  const now = Date.now();
  const targets = [];
  for (const t of cfg.targets || []) {
    const cutoff = now - (t.olderThanDays ?? 7) * 24 * 60 * 60 * 1000;
    const r = scanTarget(t, cutoff);
    if (apply) deleteCandidates(r);
    targets.push({
      name: r.name,
      path: r.path,
      olderThanDays: r.olderThanDays,
      missing: r.missing,
      matchedFiles: r.candidates.length,
      matchedBytes: r.bytes,
      deleted: r.deleted,
      freedBytes: r.freedBytes,
      skipped: r.skipped,
      errors: r.errors,
      sample: r.candidates.slice(0, 5).map((c) => path.basename(c.file)),
    });
  }
  const report = {
    apply: !!apply,
    at: new Date(now).toISOString(),
    totalFiles: apply ? targets.reduce((n, t) => n + t.deleted, 0) : targets.reduce((n, t) => n + t.matchedFiles, 0),
    totalBytes: apply ? targets.reduce((n, t) => n + t.freedBytes, 0) : targets.reduce((n, t) => n + t.matchedBytes, 0),
    targets,
  };
  if (apply) {
    const dir = path.join(root, 'data');
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 'cleanup-log.jsonl'), JSON.stringify(report) + '\n');
  }
  return report;
}

module.exports = { loadConfig, scanAndClean };
