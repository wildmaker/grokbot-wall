// Best-effort, process-local delivery. Only these three fields may leave the desk.
import { setTimeout as delay } from 'node:timers/promises';

export function createGameSync({ GAME_PORT } = process.env) {
  const gamePort = Number(GAME_PORT || 3100);
  if (!Number.isInteger(gamePort) || gamePort < 1 || gamePort > 65535) throw new Error('Invalid GAME_PORT');
  const endpoint = 'http://127.0.0.1:' + gamePort + '/api/checkins/sync';
  const pending = new Map();
  let last = null, inFlight = 0, timer;
  const status = () => ({ pending: pending.size + inFlight, last });

  async function send(checkins) {
    const headers = { 'content-type': 'application/json' };
    const body = JSON.stringify({ checkins });
    for (let attempts = 1; attempts <= 3; attempts++) {
      let error;
      try {
        const res = await fetch(endpoint, {
          method: 'POST', headers, body, redirect: 'error', signal: AbortSignal.timeout(3000),
        });
        await res.body?.cancel();
        if (!res.ok) error = 'HTTP ' + res.status;
      } catch (err) {
        error = err.name === 'TimeoutError' ? 'timeout' : 'connection failed';
      }
      // Never log guest details.
      const count = checkins.length;
      if (!error || attempts === 3) {
        last = { at: new Date().toISOString(), count, attempts, ok: !error, error };
        console.error(`[game-sync] ${count} check-in(s), attempt ${attempts}: ${error || 'OK'}`);
        return;
      }
      console.warn(`[game-sync] ${error}, retry ${attempts}/2`);
      await delay(250 * attempts);
    }
  }

  async function flush() {
    timer = null;
    while (pending.size) {
      const batch = [];
      for (const [email, guest] of pending) {
        batch.push(guest);
        pending.delete(email);
        if (batch.length === 100) break;
      }
      inFlight = batch.length;
      await send(batch);
      inFlight = 0;
    }
  }

  function enqueue(guests) {
    for (const g of guests) {
      const email = String(g.email || '').trim().toLowerCase();
      if (email.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) continue;
      const name = String(g.name || g.username || '').trim();
      const time = Date.parse(typeof g.checkedInAt === 'string' ? g.checkedInAt : g.at);
      pending.set(email, {
        email, name: name.includes('@') ? '' : name.slice(0, 120),
        checkedInAt: new Date(Number.isFinite(time) ? time : Date.now()).toISOString(),
      });
    }
    if (pending.size && !timer && !inFlight) timer = setTimeout(flush, 30);
  }
  return { gamePort, enqueue, status };
}
