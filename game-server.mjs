import { readFileSync } from 'node:fs';
import http from 'node:http';
import { isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';
import { pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';
import { Server } from 'socket.io';
import QRCode from 'qrcode';
import { CheckinStore, error } from './server/checkin-store.mjs';
import { GameEngine } from './server/game-engine.mjs';

const privateIp = ip => isIPv4(ip) && /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/.test(ip);

function localIp() {
  const ips = Object.values(networkInterfaces()).flat().map(n => n.address).filter(privateIp);
  return ips.find(ip => ip.startsWith('192.168.')) || ips.find(ip => !ip.startsWith('169.254.')) || ips[0] || '127.0.0.1';
}

export function lanOrigin(value) {
  if (!value) return '';
  const url = URL.parse(value);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      url.search || url.hash || url.pathname !== '/' ||
      !(privateIp(url.hostname) || url.hostname.endsWith('.local') || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
    throw new Error('LAN_GAME_URL must be a local HTTP(S) origin.');
  }
  return url.origin;
}

function isLanRequest(req) {
  const ip = req.socket.remoteAddress?.replace(/^::ffff:/, '');
  return privateIp(ip) || ip === '127.0.0.1' || ip === '::1' || /^f[cd][\da-f]{2}:|^fe[89ab][\da-f]:/i.test(ip);
}

function canSync(req) {
  // Only the desk and poller on this machine may write check-ins.
  const local = ['127.0.0.1', '::ffff:127.0.0.1', '::1'].includes(req.socket.remoteAddress);
  return local && !req.headers.origin && !req.headers.forwarded && !req.headers['x-real-ip'] &&
    !req.headers['x-forwarded-for'] && !req.headers['x-forwarded-host'] &&
    /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(req.headers.host || '');
}

async function readBody(req) {
  const parts = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 512 * 1024) throw new RangeError();
    parts.push(chunk);
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8'));
}

function attachSockets(io, game, store, wallToken) {
  let lastReset = -Infinity, lastDemo = -Infinity;
  io.on('connection', socket => {
    let player, controllerOnly = false, lastJoin = -Infinity;
    const owns = () => player?.socket === socket;
    socket.on('wall:join', () => {
      if (controllerOnly || socket.rooms.has('walls')) return;
      socket.join('walls');
      socket.emit('snapshot', game.snapshot());
    });
    for (const cmd of ['wall:simulate', 'wall:reset']) {
      socket.on(cmd, ack => {
        const reply = result => { if (typeof ack === 'function') ack(result); };
        if (!socket.rooms.has('walls') || (wallToken && socket.handshake.auth?.wallToken !== wallToken)) {
          return reply(error('FORBIDDEN', '需要大屏操作权限。'));
        }
        const now = performance.now(), reset = cmd === 'wall:reset';
        if (reset ? now - lastReset < 3000 : now - lastDemo < 200) {
          return reply(error('RATE_LIMIT', '操作太快，请稍等。'));
        }
        if (!reset) {
          lastDemo = now;
          return reply(store.simulate());
        }
        lastReset = now;
        game.reset();
        // Send the empty court reliably before the next physics tick or volatile update.
        io.to('walls').emit('snapshot', game.snapshot());
        for (const p of game.players.values()) p.socket?.emit('self', game.self(p));
        reply({ ok: true });
      });
    }
    socket.on('player:join', (data, ack) => {
      if (typeof ack !== 'function') return;
      if (!owns()) {
        const now = performance.now();
        if (now - lastJoin < 500 && data?.email) return ack(error('RATE_LIMIT', '请稍后再试。'));
        lastJoin = now;
        const result = store.join(socket, data);
        if (result.ok === false) return ack(result);
        player = result;
        // A wall can add a keyboard player. A controller cannot promote itself.
        controllerOnly = !socket.rooms.has('walls');
      }
      ack({ ok: true, id: player.id, name: player.name, resumeToken: player.token, round: game.round });
      socket.emit('self', game.self(player));
    });
    socket.on('player:leave', (data, ack) => {
      if (typeof data === 'function') ack = data;
      // When leaving offline, the buffered event arrives on a fresh socket.
      const leaving = owns() ? player : data?.resumeToken && store.byToken(data.resumeToken);
      if (leaving && (!leaving.socket || leaving.socket === socket)) {
        game.remove(leaving);
        player = null;
        lastJoin = -Infinity;
      }
      if (typeof ack === 'function') ack({ ok: true });
    });
    // Older clients omit round. Drop tagged packets still in flight at reset.
    const current = round => owns() && (round === undefined || round === game.round);
    socket.on('input', data => { if (current(data?.round)) game.input(player, data); });
    socket.on('action', (type, round) => { if (current(round)) game.action(player, type); });
    socket.on('latency', ack => { if (typeof ack === 'function') ack(); });
    socket.on('disconnect', () => { if (owns()) game.disconnect(player); });
  });
}

export function createGameServer({ port = 3100, lanUrl = '', wallToken = '' } = {}) {
  const game = new GameEngine(), lanIp = localIp(), started = performance.now();
  lanUrl = lanOrigin(lanUrl);
  let qr, qrBase;
  const samples = new Float64Array(300);
  let ticks = 0;

  const server = http.createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Cache-Control', 'no-store');
    const json = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(data));
    };
    if (!isLanRequest(req)) return json(403, { error: 'LAN only' });
    const path = req.url.split('?')[0];
    try {
      if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
      if (req.method === 'POST' && path === '/api/checkins/sync') {
        if (!canSync(req)) return json(401, error('UNAUTHORIZED', 'Local check-in requests only'));
        let body;
        try { body = await readBody(req); }
        catch (e) { return json(e instanceof RangeError ? 413 : 400, error('INVALID', 'Invalid JSON or body over 512 KiB')); }
        const result = store.sync(body);
        return json(result.ok ? 200 : 400, result);
      }
      if (req.method !== 'GET') return json(405, { error: 'Method not allowed' });
      if (path === '/health') {
        const values = samples.slice(0, Math.min(ticks, samples.length)).sort();
        const avg = values.reduce((sum, value) => sum + value, 0) / (values.length || 1);
        return json(200, { ok: true, gameServer: true, tickAvgMs: +avg.toFixed(3),
          tickP95Ms: +(values[Math.ceil(values.length * .95) - 1] || 0).toFixed(3),
          players: game.players.size, online: game.online, bullets: game.count, playerBullets: game.shotCount,
          uptimeSec: Math.floor((performance.now() - started) / 1000) });
      }
      if (path === '/api/game-server') return json(200, {});
      if (path === '/api/checkins/summary') return json(200, store.summary());
      if (path === '/api/game/config') {
        const actualPort = server.address()?.port || port;
        const lan = lanUrl || 'http://' + lanIp + ':' + actualPort;
        if (qrBase !== lan) {
          qrBase = lan;
          qr = QRCode.toDataURL(lan + '/play', { margin: 4, width: 384, errorCorrectionLevel: 'M' });
        }
        return json(200, { lanUrl: lan, qrDataUrl: await qr, lanIp,
          port: actualPort, activePlayers: game.online, syncedCheckins: store.records.size });
      }
      if (path === '/' || path === '/play') {
        let page;
        try { page = readFileSync(new URL(path === '/' ? './dist/game.html' : './dist/play.html', import.meta.url)); }
        catch { /* Show the build command on an unbuilt checkout. */ }
        if (!page) {
          return json(503, { error: 'Run npm run build before serving the game.' });
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(page);
      }
      return json(404, { error: 'Not found' });
    } catch {
      return json(500, { error: 'Game service unavailable' });
    }
  });
  const io = new Server(server, {
    cors: { origin: '*' }, maxHttpBufferSize: 8192, serveClient: false,
    allowRequest: (req, done) => done(null, isLanRequest(req)),
  });
  server.io = io;
  const store = new CheckinStore(game, data => io.to('walls').emit('arrival', data));
  attachSockets(io, game, store, wallToken);

  // Fixed 30 Hz physics. Use volatile packets so a slow spectator never builds a queue.
  let due = performance.now() + 1000 / 30;
  let timer;
  function step() {
    const now = performance.now();
    game.tick();
    samples[ticks++ % samples.length] = performance.now() - now;
    due = Math.max(due + 1000 / 30, now); // discard long process suspensions
    timer = setTimeout(step, Math.max(0, due - performance.now()));
  }
  timer = setTimeout(step, 1000 / 30);
  const walls = setInterval(() => {
    if (io.sockets.adapter.rooms.has('walls')) io.to('walls').volatile.emit('snapshot', game.snapshot());
  }, 50);
  const phones = setInterval(() => {
    for (const p of game.players.values()) if (p.socket) p.socket.volatile.emit('self', game.self(p));
  }, 100);
  server.once('close', () => { clearTimeout(timer); clearInterval(walls); clearInterval(phones); });
  return server;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  let env = {};
  try { env = parseEnv(readFileSync(new URL('./.env', import.meta.url), 'utf8')); }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
  const { GAME_PORT, LAN_GAME_URL, GAME_WALL_TOKEN } = { ...env, ...process.env };
  const port = Number(GAME_PORT || 3100);
  if (!GAME_WALL_TOKEN) console.warn('GAME_WALL_TOKEN 未配置，所有大屏均可执行演示与重置。');
  const server = createGameServer({ port, lanUrl: LAN_GAME_URL, wallToken: GAME_WALL_TOKEN });
  server.listen(port, () => console.log('Grok Build · http://localhost:' + server.address().port + '/?mode=game'));
}
