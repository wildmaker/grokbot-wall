import { readFileSync } from 'node:fs';
import http from 'node:http';
import { networkInterfaces } from 'node:os';
import { pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';
import { Server } from 'socket.io';
import QRCode from 'qrcode';
import { CheckinStore, error } from './server/checkin-store.mjs';
import { GameEngine } from './server/game-engine.mjs';

function localIp() {
  const ips = Object.values(networkInterfaces()).flat().filter(n => n.family === 'IPv4' && !n.internal).map(n => n.address);
  return ips.find(ip => /^192\.168\./.test(ip)) ||
    ips.find(ip => /^(10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)) || ips[0] || '127.0.0.1';
}

function baseUrl(value) {
  if (!value) return '';
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('Game URLs must be HTTP(S) origins without credentials, paths, queries or fragments.');
  }
  return url.origin;
}

function canSync(req, token) {
  if (token) return req.headers.authorization === 'Bearer ' + token;
  // In development do not trust a loopback reverse proxy or a cross-origin web page.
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
    let player, lastJoin = -Infinity;
    const owns = () => player?.socket === socket;
    socket.on('wall:join', () => {
      if (socket.rooms.has('walls')) return;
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
      }
      ack({ ok: true, id: player.id, name: player.name, resumeToken: player.token });
      socket.emit('self', game.self(player));
    });
    socket.on('input', data => { if (owns()) game.input(player, data); });
    socket.on('action', type => { if (owns()) game.action(player, type); });
    socket.on('latency', ack => { if (typeof ack === 'function') ack(); });
    socket.on('disconnect', () => { if (owns()) game.disconnect(player); });
  });
}

export function createGameServer({ port = 3100, publicUrl = '', lanUrl = '', syncToken = '', wallToken = '' } = {}) {
  const game = new GameEngine(), lanIp = localIp(), started = performance.now();
  publicUrl = baseUrl(publicUrl);
  lanUrl = baseUrl(lanUrl);
  let qr, qrBase;
  const samples = new Float64Array(300);
  let ticks = 0;

  const server = http.createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Cache-Control', 'no-store');
    const json = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(data));
    };
    const path = req.url.split('?')[0];
    try {
      if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
      if (req.method === 'POST' && path === '/api/checkins/sync') {
        if (!canSync(req, syncToken)) return json(401, error('UNAUTHORIZED', 'Sync authorization required'));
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
          players: game.players.size, online: game.online, bullets: game.count, uptimeSec: Math.floor((performance.now() - started) / 1000) });
      }
      if (path === '/api/game-server') return json(200, { gameServerUrl: '' });
      if (path === '/api/checkins/summary') return json(200, store.summary());
      if (path === '/api/game/config') {
        const actualPort = server.address()?.port || port;
        const lan = lanUrl || 'http://' + lanIp + ':' + actualPort;
        const recommendedUrl = lanUrl || publicUrl || lan;
        if (qrBase !== recommendedUrl) {
          qrBase = recommendedUrl;
          qr = QRCode.toDataURL(recommendedUrl + '/play', { margin: 4, width: 384, errorCorrectionLevel: 'M' });
        }
        return json(200, { publicUrl, lanUrl: lan, recommendedUrl, qrDataUrl: await qr, lanIp,
          port: actualPort, activePlayers: game.online, syncedCheckins: store.records.size });
      }
      if (path === '/' || path === '/play') {
        let page;
        try { page = readFileSync(new URL(path === '/' ? './dist/index.html' : './dist/play.html', import.meta.url)); }
        catch { /* Show the build command on an unbuilt checkout. */ }
        if (!page || (path === '/' && !page.includes('<!--public-game-wall-->'))) {
          return json(503, { error: 'Run npm run build -- --no-codes before serving the game.' });
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(page);
      }
      return json(404, { error: 'Not found' });
    } catch {
      return json(500, { error: 'Game service unavailable' });
    }
  });
  const io = new Server(server, { cors: { origin: '*' }, maxHttpBufferSize: 8192, serveClient: false });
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
  const { GAME_PORT, PUBLIC_GAME_URL, LAN_GAME_URL, GAME_SYNC_TOKEN, GAME_WALL_TOKEN } = { ...env, ...process.env };
  const port = Number(GAME_PORT || 3100);
  if (!GAME_SYNC_TOKEN) console.warn('GAME_SYNC_TOKEN 未配置，仅允许本机回环开发同步。公网部署前请设置此变量。');
  if (!GAME_WALL_TOKEN) console.warn('GAME_WALL_TOKEN 未配置，所有大屏均可执行演示与重置。');
  const server = createGameServer({ port, publicUrl: PUBLIC_GAME_URL, lanUrl: LAN_GAME_URL,
    syncToken: GAME_SYNC_TOKEN, wallToken: GAME_WALL_TOKEN });
  server.listen(port, () => console.log('Grok Build · http://localhost:' + server.address().port + '/?mode=game'));
}
