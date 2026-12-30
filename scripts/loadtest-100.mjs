import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';
import { io } from 'socket.io-client';
import { createGameServer, lanOrigin } from '../game-server.mjs';

const CLIENTS = 100, SECONDS = 6, HZ = 15;

// Use a dedicated test server. The fixture check-ins live for the lifetime of its process.
export async function runLoadtest(url, { gamePort = 3100, agent, request = fetch } = {}) {
  const target = lanOrigin(url);
  // A LAN proxy may expose a different port. Only send the fixtures to loopback.
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(target).hostname);
  const syncBase = local ? target : 'http://127.0.0.1:' + Number(gamePort);
  const checkins = Array.from({ length: CLIENTS / 2 }, (_, i) => ({
    email: 'test-' + i + '@loadtest.invalid', name: 'Test ' + i, checkedInAt: new Date().toISOString(),
  }));
  const headers = { 'Content-Type': 'application/json' };
  const sync = await request(syncBase + '/api/checkins/sync', {
    method: 'POST', headers, redirect: 'error', body: JSON.stringify({ checkins }), signal: AbortSignal.timeout(8000),
  });
  if (!sync.ok || !(await sync.json()).ok) throw new Error('压测签到同步失败 HTTP ' + sync.status);

  const clients = [], errors = [], received = new Uint32Array(CLIENTS);
  let connected = 0, joined = 0, disconnected = 0, snapshots = 0, selfPackets = 0, inputs = 0;
  let peakShots = 0, lastHit = 0, ranked = 0;
  try {
    const results = await Promise.allSettled(Array.from({ length: CLIENTS }, async (_, i) => {
      const s = io(target, { agent, forceNew: true, reconnection: false, transports: ['websocket'], timeout: 8000, autoConnect: false });
      clients.push(s);
      s.on('disconnect', reason => { disconnected++; errors.push(reason); });
      s.on('error', err => errors.push(String(err)));
      s.on('self', () => { received[i]++; selfPackets++; });
      s.on('snapshot', ({ playerBullets, playerHits, leaderboard }) => {
        snapshots++;
        peakShots = Math.max(peakShots, playerBullets?.length || 0);
        lastHit = playerHits?.at(-1)?.[0] ?? lastHit;
        ranked = leaderboard?.length || 0;
      });
      await new Promise((resolve, reject) => {
        s.once('connect', resolve);
        s.once('connect_error', reject);
        s.connect();
      });
      connected++;
      // One projected wall, 100 personal status streams.
      if (i === 0) s.emit('wall:join');
      const credentials = i < checkins.length ? { email: checkins[i].email } : { name: 'Guest ' + i };
      const reply = await s.timeout(5000).emitWithAck('player:join', credentials);
      if (!reply?.ok) throw new Error(reply?.error || '加入失败');
      joined++;
    }));
    for (const result of results) if (result.status === 'rejected') errors.push(result.reason.message);
    if (joined) {
      const start = performance.now();
      for (let n = 1; n <= SECONDS * HZ; n++) {
        for (const s of clients) {
          if (!s.connected) continue;
          const angle = Math.random() * Math.PI * 2;
          s.emit('input', { x: Math.cos(angle), y: Math.sin(angle), focus: Math.random() < .1 });
          if (n % 4 === 1) s.emit('action', 'fire');
          inputs++;
        }
        await sleep(Math.max(0, start + n * 1000 / HZ - performance.now()));
      }
    }
    const response = await request(target + '/health', { signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error('健康检查失败 HTTP ' + response.status);
    const health = await response.json();
    const { tickAvgMs, tickP95Ms } = health;
    const report = { connected, joined, disconnected, snapshots, selfPackets, inputs, peakShots, lastHit, ranked, tickAvgMs, tickP95Ms };
    console.log('Grok Build · ' + SECONDS + 's · ' + HZ + ' Hz · 50 邮箱认领 + 50 匿名');
    console.table(report);
    if (received.some(n => n < 2)) errors.push('部分手柄未持续收到个人状态');
    if (!peakShots || !lastHit || ranked !== 8) errors.push('大屏未收到玩家子弹、命中或完整榜单');
    if (connected !== CLIENTS || joined !== CLIENTS || disconnected || errors.length || snapshots < 2 ||
        health.online !== CLIENTS || !Number.isFinite(tickAvgMs) || !Number.isFinite(tickP95Ms)) {
      throw new Error('百人压测未通过。' + [...new Set(errors)].slice(0, 3).join(' / '));
    }
    return report;
  } finally {
    for (const s of clients) s.removeAllListeners().disconnect();
  }
}

async function main() {
  if (process.argv[2] === '--in-memory') {
    const { loopback } = await import('./in-memory-http.mjs');
    const server = createGameServer();
    console.log('进程内 HTTP / WebSocket 压测，不含 TCP 和无线网络延迟');
    try {
      await runLoadtest('http://127.0.0.1:3100', loopback(server));
    } finally {
      await server.io.close();
    }
    return;
  }
  let env = {};
  try { env = parseEnv(readFileSync(new URL('../.env', import.meta.url), 'utf8')); }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
  const { GAME_PORT } = { ...env, ...process.env };
  const target = process.argv[2] || 'http://127.0.0.1:' + (GAME_PORT || 3100);
  await runLoadtest(target, { gamePort: GAME_PORT || 3100 });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { await main(); }
  catch (e) { console.error(e.message); process.exitCode = 1; }
}
