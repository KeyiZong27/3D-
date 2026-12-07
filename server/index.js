import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createReadStream } from 'node:fs';
import { stat, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { TICK_RATE, DEFAULT_PORT } from '../shared/constants.js';
import { Hall } from './room.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT) || DEFAULT_PORT;

const MOUNTS = [
  ['/client/', path.join(ROOT, 'client')],
  ['/shared/', path.join(ROOT, 'shared')],
  ['/vendor/three/', path.join(ROOT, 'node_modules', 'three', 'build')],
  ['/vendor/three-addons/', path.join(ROOT, 'node_modules', 'three', 'examples', 'jsm')],
  ['/vendor/three-pinata/', path.join(ROOT, 'node_modules', '@dgreenheck', 'three-pinata', 'build')],
];
const ANIMATION_DIR = path.join(ROOT, 'client', 'assets', 'animations');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
};

function lanAddresses() {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal)
    .map((i) => i.address);
}

function resolveFile(urlPath) {
  if (urlPath === '/') return path.join(ROOT, 'client', 'index.html');
  for (const [prefix, dir] of MOUNTS) {
    if (!urlPath.startsWith(prefix)) continue;
    const file = path.resolve(dir, urlPath.slice(prefix.length));
    return file.startsWith(dir + path.sep) ? file : null;
  }
  return null;
}

const server = http.createServer(async (req, res) => {
  let urlPath;
  try {
    urlPath = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch {
    res.writeHead(400).end();
    return;
  }
  if (urlPath === '/info') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ addresses: lanAddresses(), port: PORT }));
    return;
  }
  if (urlPath === '/animations') {
    const files = await readdir(ANIMATION_DIR).catch(() => []);
    const names = files.filter((f) => f.toLowerCase().endsWith('.fbx')).map((f) => f.slice(0, -4));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(names));
    return;
  }
  const file = resolveFile(urlPath);
  const info = file && (await stat(file).catch(() => null));
  if (!info?.isFile()) {
    res.writeHead(404).end('Not found');
    return;
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
  createReadStream(file).pipe(res);
});

const hall = new Hall();
const wss = new WebSocketServer({ server, maxPayload: 4096 });

wss.on('connection', (ws) => {
  const visitor = hall.connect((msg) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
  });
  ws.on('message', (data) => {
    let msg;
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }
    hall.handle(visitor, msg);
  });
  ws.on('close', () => hall.disconnect(visitor));
  ws.on('error', () => ws.close());
});

// Fixed-timestep loop that catches up when the timer fires late.
const stepMs = 1000 / TICK_RATE;
let last = performance.now();
let acc = 0;
setInterval(() => {
  const now = performance.now();
  acc = Math.min(acc + now - last, stepMs * 5);
  last = now;
  while (acc >= stepMs) {
    hall.tick();
    acc -= stepMs;
  }
}, stepMs / 2);

server.on('error', (err) => {
  console.error(err.code === 'EADDRINUSE' ? `端口 ${PORT} 已被占用，请用 PORT=其他端口 npm start` : err);
  process.exit(1);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('3D 格斗游戏服务器已启动');
  console.log(`  本机:   http://localhost:${PORT}`);
  for (const ip of lanAddresses()) console.log(`  局域网: http://${ip}:${PORT}   <- 让对手在浏览器打开这个地址`);
});
