'use strict';
// Wake relay: a tiny server that runs on a device that stays on (router, Raspberry Pi, or
// another PC). It sends a Wake-on-LAN "magic packet" to the sleeping PC.
// Run:  set GREEN_TOKEN and WOL_MAC, then  node wake-relay.js

const http = require('http');
const dgram = require('dgram');
const crypto = require('crypto');

const TOKEN = process.env.GREEN_TOKEN || '';
const MAC = process.env.WOL_MAC || '';
const BROADCAST = process.env.WOL_BROADCAST || '255.255.255.255';
const PORT = Number(process.env.WAKE_PORT || 8091);
const HOST = process.env.HOST || '0.0.0.0';

if (TOKEN.length < 8 || !/^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(MAC)) {
  console.error('Set GREEN_TOKEN (8+ characters) and WOL_MAC (for example AA-BB-CC-DD-EE-FF).');
  process.exit(1);
}

function tokenMatches(given) {
  const a = Buffer.from(String(given || ''));
  const b = Buffer.from(TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const failures = new Map(); // ip -> { count, lockedUntil }

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function magicPacket() {
  const mac = Buffer.from(MAC.replace(/[:-]/g, ''), 'hex');
  const packet = Buffer.alloc(102, 0xff); // 6 bytes of 0xFF, then the MAC repeated 16 times
  for (let i = 6; i < 102; i += 6) mac.copy(packet, i);
  return packet;
}

function sendWake() {
  return new Promise((resolve, reject) => {
    const sock = dgram.createSocket('udp4');
    sock.once('error', (e) => {
      sock.close();
      reject(e);
    });
    sock.bind(() => {
      sock.setBroadcast(true);
      sock.send(magicPacket(), 9, BROADCAST, (err) => {
        sock.close();
        if (err) reject(err);
        else resolve();
      });
    });
  });
}

const PAGE = `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Wake PC</title>
<style>body{font-family:system-ui;margin:0;padding:16px;background:#f4f6f3;color:#1d2a1f}
.card{max-width:420px;margin:40px auto;background:#fff;border-radius:12px;padding:20px;box-shadow:0 1px 4px #0002}
input,button{font-size:18px;padding:12px;width:100%;box-sizing:border-box;margin-top:10px;border-radius:8px;border:1px solid #bbb}
button{background:#2f7d3a;color:#fff;border:0}</style></head>
<body><div class="card"><h2>Wake PC</h2>
<form method="POST" action="/wake"><input type="password" name="token" placeholder="Password" autocomplete="current-password" required>
<button type="submit">Wake the PC</button></form></div></body></html>`;

function readForm(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 4096) {
        req.destroy();
        resolve(new URLSearchParams());
      }
    });
    req.on('end', () => resolve(new URLSearchParams(data)));
    req.on('error', () => resolve(new URLSearchParams()));
  });
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(PAGE);
  }
  if (req.method === 'POST' && req.url === '/wake') {
    const ip = req.socket.remoteAddress;
    const f = failures.get(ip) || { count: 0, lockedUntil: 0 };
    if (Date.now() < f.lockedUntil) {
      res.writeHead(429, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<p>Too many wrong passwords. Wait a few minutes. <a href="/">Back</a></p>');
    }
    const form = await readForm(req);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    if (!tokenMatches(form.get('token'))) {
      if (++f.count >= 5) {
        f.lockedUntil = Date.now() + 5 * 60 * 1000;
        f.count = 0;
      }
      failures.set(ip, f);
      return res.end('<p>Wrong password. <a href="/">Back</a></p>');
    }
    failures.delete(ip);
    try {
      await sendWake();
      console.log(new Date().toISOString(), 'magic packet sent');
      return res.end('<p>Wake signal sent. The PC should start in about 30 seconds. <a href="/">Back</a></p>');
    } catch (e) {
      return res.end(`<p>Could not send the signal: ${escapeHtml(e.message)}</p>`);
    }
  }
  res.writeHead(404);
  res.end('Not found');
});

server.listen(PORT, HOST, () => {
  console.log(`Wake relay on http://${HOST}:${PORT} for ${MAC}`);
});
