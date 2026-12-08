'use strict';
// Energy Saver: LAN web app for the stale-cache cleaner, idle-sleep manager and CPU optimizer.
// Run:  set GREEN_TOKEN, then  node server.js  (see README.md)

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { loadConfig, scanAndClean } = require('./lib/cleaner');
const idle = require('./lib/idle');
const optimizer = require('./lib/optimizer');

const ROOT = __dirname;
const cfg = loadConfig(ROOT);
const TOKEN = process.env.GREEN_TOKEN || '';
const PORT = Number(process.env.PORT || 8090);
const HOST = process.env.HOST || '0.0.0.0';
// Test switch: when 1, the server logs what it would do but never sleeps the PC.
const SLEEP_DISABLED = process.env.GREEN_SLEEP_DISABLED === '1';

if (TOKEN.length < 8) {
  console.error('Set GREEN_TOKEN to a password of at least 8 characters before starting.');
  process.exit(1);
}
if (cfg.schedule && cfg.schedule.enabled && !/^\d{1,2}:\d{2}$/.test(String(cfg.schedule.time || ''))) {
  console.error('schedule.time in config.json must look like 03:00.');
  process.exit(1);
}

const sessions = new Set();
const failures = new Map(); // ip -> { count, lockedUntil }
let lastWebActivity = Date.now();
let cleaning = false;
let lastCleanup = null;
let lastScheduledDay = null;
let cpuBusy = false;
let cpuHighChecks = 0;
let lastTick = Date.now();

function log(msg) {
  console.log(new Date().toISOString(), msg);
}

function tokenMatches(given) {
  const a = Buffer.from(String(given || ''));
  const b = Buffer.from(TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function getSession(req) {
  const m = /(?:^|;\s*)gh_session=([0-9a-f]{64})/.exec(req.headers.cookie || '');
  return m && sessions.has(m[1]) ? m[1] : null;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 65536) {
        req.destroy();
        reject(new Error('body too large'));
      }
    });
    req.on('end', () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch {
        resolve({});
      }
    });
    req.on('error', reject);
  });
}

function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

// Runs the cleaner once at a time. Returns null if a run is already going.
async function runClean(apply) {
  if (cleaning) return null;
  cleaning = true;
  try {
    const report = scanAndClean(cfg, { apply, root: ROOT });
    lastCleanup = { at: report.at, apply, files: report.totalFiles, bytes: report.totalBytes };
    log(`cleanup ${apply ? 'applied' : 'dry run'}: ${report.totalFiles} files, ${report.totalBytes} bytes`);
    return report;
  } finally {
    cleaning = false;
  }
}

function sleepNow(res) {
  if (SLEEP_DISABLED) {
    return json(res, 403, { error: 'Sleep is disabled (GREEN_SLEEP_DISABLED=1, test mode).' });
  }
  json(res, 200, { ok: true, message: 'Sleeping in about 2 seconds.' });
  log('sleep requested from web app');
  setTimeout(idle.sleep, 2000);
}

async function status(res) {
  const webIdle = (Date.now() - lastWebActivity) / 1000;
  let pc = { idle: null, busy: [], error: null };
  try {
    pc = { ...(await idle.check(cfg.idleSleep.keepAwakeProcesses || [])), error: null };
  } catch (e) {
    pc.error = e.message;
  }
  const idleSec = pc.idle === null ? null : Math.min(pc.idle, webIdle);
  json(res, 200, {
    pcIdleSec: pc.idle === null ? null : Math.round(pc.idle),
    webIdleSec: Math.round(webIdle),
    idleSec: idleSec === null ? null : Math.round(idleSec),
    busy: pc.busy,
    error: pc.error,
    cleaning,
    lastCleanup,
    idleSleep: {
      enabled: cfg.idleSleep.enabled,
      afterMinutes: cfg.idleSleep.minutes,
      testMode: SLEEP_DISABLED,
    },
    schedule: cfg.schedule,
  });
}

// Called every minute. Sleeps the PC only when nothing is running and nobody has used it for long enough.
async function maybeSleep() {
  // Windows' idle timer keeps counting while the PC sleeps, so right after a wake (for example
  // from the wake relay) it looks idle for hours and would go straight back to sleep. A big gap
  // between ticks means we just woke up: count that as activity to give a full idle period.
  const now = Date.now();
  if (now - lastTick > 3 * 60 * 1000) {
    log('PC woke up, restarting the idle timer');
    lastWebActivity = now;
  }
  lastTick = now;
  if (!cfg.idleSleep.enabled) return;
  let pc;
  try {
    pc = await idle.check(cfg.idleSleep.keepAwakeProcesses || []);
  } catch (e) {
    log(`idle check failed, not sleeping: ${e.message}`);
    return;
  }
  if (pc.idle === null) return;
  const idleSec = Math.min(pc.idle, (Date.now() - lastWebActivity) / 1000);
  if (cleaning || pc.busy.length > 0) return;
  if (idleSec < cfg.idleSleep.minutes * 60) return;
  if (SLEEP_DISABLED) {
    log(`would sleep now (idle ${Math.round(idleSec)}s), but test mode is on`);
    return;
  }
  log(`idle for ${Math.round(idleSec)}s, sleeping PC`);
  idle.sleep();
}

// Scheduled daily cleanup: runs once per day after the configured time.
async function maybeScheduledClean() {
  if (!cfg.schedule.enabled || cleaning) return;
  const now = new Date();
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(cfg.schedule.time || ''));
  if (!match) return;
  const [h, m] = [Number(match[1]), Number(match[2])];
  const day = now.toDateString();
  if (now.getHours() * 60 + now.getMinutes() < h * 60 + m || day === lastScheduledDay) return;
  lastScheduledDay = day;
  log('running scheduled cleanup');
  await runClean(true);
}

// Runs the CPU optimizer once at a time. apply=false only reports what it would do.
async function runCpu(apply) {
  if (cpuBusy) return null;
  cpuBusy = true;
  try {
    const report = await optimizer.run(ROOT, cfg.cpuOptimizer, { apply });
    if (report.lowered.length || report.restored.length) {
      log(`cpu: lowered ${report.lowered.length}, restored ${report.restored.length} (load ${report.load}%)`);
    }
    return report;
  } finally {
    cpuBusy = false;
  }
}

// Automatic mode: act only after two checks in a row see high load, so short spikes are ignored.
async function maybeCpuOptimize() {
  if (!cfg.cpuOptimizer || !cfg.cpuOptimizer.enabled || cpuBusy) return;
  // Look first (dry run), then act only if the look shows something to do.
  const probe = await runCpu(false);
  if (!probe) return;
  cpuHighChecks = probe.load >= cfg.cpuOptimizer.loadPct ? cpuHighChecks + 1 : 0;
  const shouldLower = cpuHighChecks >= 2 && probe.wouldLower.length > 0;
  const shouldRestore = probe.restored.length > 0;
  if (shouldLower || shouldRestore) await runCpu(true);
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');

  if (req.method === 'GET' && url.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(fs.readFileSync(path.join(ROOT, 'public', 'index.html')));
  }

  if (req.method === 'POST' && url.pathname === '/login') {
    const ip = req.socket.remoteAddress;
    const f = failures.get(ip) || { count: 0, lockedUntil: 0 };
    if (Date.now() < f.lockedUntil) {
      return json(res, 429, { error: 'Too many wrong passwords. Wait a few minutes.' });
    }
    const body = await readBody(req);
    if (tokenMatches(body.token)) {
      failures.delete(ip);
      const id = crypto.randomBytes(32).toString('hex');
      sessions.add(id);
      res.setHeader('Set-Cookie', `gh_session=${id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000`);
      return json(res, 200, { ok: true });
    }
    f.count++;
    if (f.count >= 5) {
      f.lockedUntil = Date.now() + 5 * 60 * 1000;
      f.count = 0;
    }
    failures.set(ip, f);
    return json(res, 401, { error: 'Wrong password.' });
  }

  if (req.method === 'POST' && url.pathname === '/logout') {
    const id = getSession(req);
    if (id) sessions.delete(id);
    res.setHeader('Set-Cookie', 'gh_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
    return json(res, 200, { ok: true });
  }

  if (!url.pathname.startsWith('/api/')) return json(res, 404, { error: 'Not found.' });
  if (!getSession(req)) return json(res, 401, { error: 'Sign in first.' });

  // Refuse cross-site POSTs.
  if (req.method === 'POST' && req.headers.origin) {
    let origin = '';
    try {
      origin = new URL(req.headers.origin).host;
    } catch {}
    if (origin !== req.headers.host) return json(res, 403, { error: 'Bad origin.' });
  }

  // Status polling does not count as "using the PC", so it doesn't block sleep.
  if (!(req.method === 'GET' && url.pathname === '/api/status')) lastWebActivity = Date.now();

  if (req.method === 'GET' && url.pathname === '/api/status') return status(res);
  if (req.method === 'GET' && url.pathname === '/api/targets') {
    return json(res, 200, { targets: cfg.targets });
  }
  if (req.method === 'POST' && url.pathname === '/api/clean') {
    const body = await readBody(req);
    const report = await runClean(body.apply === true);
    if (!report) return json(res, 409, { error: 'A cleanup is already running.' });
    return json(res, 200, report);
  }
  if (req.method === 'GET' && url.pathname === '/api/cpu') {
    const report = await runCpu(false);
    if (!report) return json(res, 409, { error: 'A CPU check is already running.' });
    return json(res, 200, report);
  }
  if (req.method === 'POST' && url.pathname === '/api/cpu/apply') {
    const body = await readBody(req);
    const report = await runCpu(body.apply === true);
    if (!report) return json(res, 409, { error: 'A CPU check is already running.' });
    return json(res, 200, report);
  }
  if (req.method === 'POST' && url.pathname === '/api/cpu/restore') {
    if (cpuBusy) return json(res, 409, { error: 'A CPU check is already running.' });
    cpuBusy = true;
    try {
      return json(res, 200, await optimizer.restoreAll(ROOT));
    } finally {
      cpuBusy = false;
    }
  }
  if (req.method === 'POST' && url.pathname === '/api/sleep') return sleepNow(res);

  return json(res, 404, { error: 'Not found.' });
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    log(`error: ${e.message}`);
    if (!res.headersSent) json(res, 500, { error: 'Server error.' });
  });
});

setInterval(() => maybeSleep().catch((e) => log(e.message)), 60 * 1000);
setInterval(() => maybeScheduledClean().catch((e) => log(e.message)), 60 * 1000);
setInterval(() => maybeCpuOptimize().catch((e) => log(`cpu: ${e.message}`)), 2 * 60 * 1000);

server.listen(PORT, HOST, () => {
  log(`Energy Saver on http://${HOST}:${PORT}  (sleep test mode: ${SLEEP_DISABLED})`);
});
