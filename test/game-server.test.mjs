import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import QRCode from 'qrcode';
import { io } from 'socket.io-client';
import { createGameServer } from '../game-server.mjs';
import { loopback } from '../scripts/in-memory-http.mjs';

const url = 'http://127.0.0.1:3100';
const guest = { email: 'Test@example.invalid', name: '阿武', checkedInAt: '2026-10-01T06:00:00Z' };
const sync = (request, body) => request(url + '/api/checkins/sync', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

function setup(t, options) {
  const server = createGameServer(options);
  const { agent, request } = loopback(server);
  const clients = [];
  t.after(async () => {
    for (const socket of clients) socket.disconnect();
    await server.io.close();
    agent.destroy();
  });
  function client(auth = {}) {
    const socket = io(url, { agent, auth, transports: ['websocket'], forceNew: true, reconnection: false });
    clients.push(socket);
    return socket;
  }
  return { server, request, client };
}

test('check-ins accept local JSON without credentials and reject forwarded requests', async t => {
  const { server, request } = setup(t);
  assert.equal((await sync(request, { checkins: [guest] })).status, 200);
  const remote = loopback(server, '192.168.1.23');
  assert.equal((await sync(remote.request, guest)).status, 401);
  assert.equal((await request(url + '/api/checkins/sync', {
    method: 'POST', headers: { 'x-forwarded-for': '192.168.1.23' }, body: JSON.stringify(guest),
  })).status, 401);
});

test('the game accepts LAN connections and rejects external HTTP and socket clients', { timeout: 3000 }, async t => {
  const { server } = setup(t);
  const lan = loopback(server, '::ffff:192.168.0.22');
  const external = loopback(server, '203.0.113.7');
  t.after(() => { lan.agent.destroy(); external.agent.destroy(); });
  assert.equal((await lan.request(url + '/health')).status, 200);
  assert.equal((await external.request(url + '/health')).status, 403);
  const client = io(url, { agent: external.agent, transports: ['websocket'], reconnection: false });
  t.after(() => client.disconnect());
  await once(client, 'connect_error');
});

async function checkQr(request, expected) {
  const config = await (await request(url + '/api/game/config')).json();
  assert.equal(config.lanUrl, expected);
  assert.equal(config.qrDataUrl, await QRCode.toDataURL(expected + '/play', {
    margin: 4, width: 384, errorCorrectionLevel: 'M',
  }));
  return config;
}

test('automatic QR uses the actual listening port, manual QR accepts LAN origins only', async t => {
  const { server, request } = setup(t, { port: 3100 });
  t.mock.method(server, 'address', () => ({ port: 40123 }));
  const { lanIp } = await (await request(url + '/api/game/config')).json();
  await checkQr(request, 'http://' + lanIp + ':40123');
  assert.deepEqual(await (await request(url + '/api/game-server')).json(), {});
  for (const lanUrl of ['https://example.org', 'http://8.8.8.8', 'http://192.168.1.1.example.org',
    'http://user@192.168.1.2', 'http://10.0.0.1/play']) {
    assert.throws(() => createGameServer({ lanUrl }), /LAN_GAME_URL/);
  }
});

test('LAN proxy QR, redacted stats and arrivals, idempotent sync',
  { timeout: 5000 }, async t => {
    const lanUrl = 'http://192.168.1.20:4191';
    const { client, request } = setup(t, { lanUrl });
    const wall = client();
    const initial = once(wall, 'snapshot');
    wall.emit('wall:join');
    await initial;
    const arrivals = [];
    wall.on('arrival', data => arrivals.push(data));
    assert.equal((await sync(request, { email: 'invalid' })).status, 400);
    const start = once(wall, 'arrival');
    assert.equal((await (await sync(request, guest)).json()).added, 1);
    const [arrival] = await start;
    const duplicate = { ...guest, email: guest.email.toLowerCase() };
    assert.equal((await (await sync(request, { checkins: [duplicate] })).json()).added, 0);
    const updated = once(wall, 'arrival');
    await sync(request, { email: 'private@example.invalid', name: 'private@example.invalid' });
    await updated;
    assert.equal(arrivals.length, 2);
    const [snapshot] = await once(wall, 'snapshot');
    assert.equal(snapshot.players.length, 2);
    assert.equal(snapshot.players[0][0], arrival.id);
    assert.equal(snapshot.players[0][3], guest.name);
    const summary = await (await request(url + '/api/checkins/summary')).json();
    assert.equal(summary.syncedCheckins, 2);
    assert.doesNotMatch(JSON.stringify({ summary, snapshot, arrivals }), /@|resumeToken/);
    const config = await checkQr(request, lanUrl);
    assert.equal(config.syncedCheckins, 2);
  });

test('role claims, reconnect, private state and wall permissions', { timeout: 5000 }, async t => {
  const { request, client } = setup(t, { wallToken: 'control' });
  await sync(request, guest);
  const phone = client(), other = client(), wall = client({ wallToken: 'control' });
  const join = (socket, data) => socket.timeout(1500).emitWithAck('player:join', data);
  const claim = await join(phone, { email: guest.email.toLowerCase(), name: 'spoof' });
  assert.equal(claim.name, guest.name);
  assert.equal((await join(other, { email: guest.email })).code, 'IN_USE');
  const anon = await join(other, {});
  assert.ok(anon.ok && anon.name);
  const [state] = await once(phone, 'self');
  assert.equal(state.lives, 3);
  assert.equal(state.id, claim.id);
  phone.disconnect();
  const resumed = await join(client(), { resumeToken: claim.resumeToken });
  assert.equal(resumed.id, claim.id);
  assert.notEqual(resumed.resumeToken, claim.resumeToken);
  const missing = await join(client(), { email: 'unlisted@example.invalid' });
  assert.equal(missing.code, 'NOT_SYNCED');
  other.emit('wall:join');
  wall.emit('wall:join');
  assert.equal((await other.timeout(1500).emitWithAck('wall:simulate')).code, 'FORBIDDEN');
  assert.ok((await wall.timeout(1500).emitWithAck('wall:simulate')).ok);
  assert.ok((await wall.timeout(1500).emitWithAck('wall:reset')).ok);
  const health = await (await request(url + '/health')).json();
  assert.equal(health.online, 2);
  assert.equal(health.players, 3);
});

test('only a wall can reset, including a wall with a local keyboard player', { timeout: 3000 }, async t => {
  const { client } = setup(t);
  const phone = client(), wall = client();
  await phone.timeout(1000).emitWithAck('player:join', {});
  phone.emit('wall:join');
  assert.equal((await phone.timeout(1000).emitWithAck('wall:reset')).code, 'FORBIDDEN');
  wall.emit('wall:join');
  await wall.timeout(1000).emitWithAck('player:join', {});
  assert.ok((await wall.timeout(1000).emitWithAck('wall:reset')).ok);
  assert.equal((await wall.timeout(1000).emitWithAck('wall:reset')).code, 'RATE_LIMIT');
});

test('late walls see persistent damage and reset reaches everyone without replacing controllers',
  { timeout: 5000 }, async t => {
    const { client, request } = setup(t, { wallToken: 'control' });
    await sync(request, guest);
    const wall = client({ wallToken: 'control' }), phone = client(), other = client();
    const join = (socket, data) => socket.timeout(1000).emitWithAck('player:join', data);
    const claim = await join(phone, { email: guest.email }), anon = await join(other, { name: '玩家' });
    const { round } = claim;
    assert.ok(Number.isInteger(round));
    const ids = [phone.id, other.id];
    wall.emit('wall:join');
    await once(wall, 'snapshot');
    phone.emit('action', 'fire', round);
    let damaged;
    do { [damaged] = await once(wall, 'snapshot'); } while (damaged.boss.hp === damaged.boss.maxHp || damaged.playerHits.length);
    assert.ok(damaged.boss.shell.some(value => value > 0));
    const late = client({ wallToken: 'wrong' });
    late.emit('wall:join');
    const [initial] = await once(late, 'snapshot');
    assert.deepEqual(initial.boss.shell, damaged.boss.shell);
    assert.equal(initial.boss.hp, damaged.boss.hp);
    assert.equal((await late.timeout(1000).emitWithAck('wall:reset')).code, 'FORBIDDEN');

    async function nextRound(socket, event) {
      let packet;
      do { [packet] = await once(socket, event); } while (packet.round === round);
      assert.equal(packet.round, round + 1);
      return packet;
    }
    phone.emit('action', 'dash', round);
    other.emit('action', 'fire', round);
    const [fresh, second, self, peer, reply] = await Promise.all([
      nextRound(wall, 'snapshot'), nextRound(late, 'snapshot'),
      nextRound(phone, 'self'), nextRound(other, 'self'), wall.timeout(1000).emitWithAck('wall:reset'),
    ]);
    assert.ok(reply.ok);
    assert.deepEqual(fresh, second);
    assert.equal(fresh.boss.hp, fresh.boss.maxHp);
    assert.ok(fresh.boss.shell.every(value => value === 0));
    assert.deepEqual([fresh.bullets, fresh.playerBullets, fresh.playerHits], [[], [], []]);
    assert.equal(fresh.online, 2);
    for (const record of damaged.leaderboard) {
      assert.ok(fresh.leaderboard.find(row => row.id === record.id).bestSurvivalMs >= record.bestSurvivalMs);
    }
    for (const [state, before] of [[self, claim], [peer, anon]]) {
      assert.equal(state.id, before.id);
      assert.equal(state.name, before.name);
      assert.equal(state.lives, 3);
      assert.equal(state.dashCd, 0);
    }
    assert.deepEqual([phone.id, other.id], ids);
    assert.deepEqual(await join(phone, {}), { ...claim, round: fresh.round });
    assert.deepEqual(await join(other, {}), { ...anon, round: fresh.round });

    // Old packets crossing the reset boundary must not revive held controls.
    phone.emit('input', { x: 1, y: 0, round });
    phone.emit('action', 'dash', round);
    phone.emit('action', 'fire', round);
    await phone.timeout(1000).emitWithAck('latency');
    await once(wall, 'snapshot');
    const [idle] = await once(wall, 'snapshot');
    assert.deepEqual(idle.players[0].slice(1, 3), fresh.players[0].slice(1, 3));
    assert.deepEqual([idle.playerBullets, idle.playerHits], [[], []]);
    phone.emit('action', 'fire', fresh.round);
    let continued;
    do { [continued] = await once(wall, 'snapshot'); } while (!continued.playerBullets.length);
    assert.equal(continued.online, 2);
  });

test('leave releases a check-in immediately, revokes resume and removes anonymous players', { timeout: 5000 }, async t => {
  const { client, request } = setup(t);
  await sync(request, { checkins: [guest] });
  const phone = client(), wall = client();
  const join = data => phone.timeout(1000).emitWithAck('player:join', data);
  const first = await join({ email: guest.email });
  assert.ok(first.ok);
  assert.deepEqual(await phone.timeout(1000).emitWithAck('player:leave'), { ok: true });
  const second = await join({ email: guest.email });
  assert.equal(second.id, first.id);
  assert.notEqual(second.resumeToken, first.resumeToken);
  await phone.timeout(1000).emitWithAck('player:leave', { resumeToken: second.resumeToken });
  assert.equal((await join({ resumeToken: second.resumeToken })).code, 'SESSION_EXPIRED');
  const anon = await join({ name: '新玩家' });
  assert.notEqual(anon.id, first.id);
  assert.equal(anon.name, '新玩家');
  wall.emit('wall:join');
  const [snapshot] = await once(wall, 'snapshot');
  assert.deepEqual(snapshot.players.map(p => p[3]), ['新玩家']);
  await phone.timeout(1000).emitWithAck('player:leave');
  assert.equal((await (await request(url + '/health')).json()).players, 0);
  assert.equal((await client().timeout(1000).emitWithAck('player:join', { email: guest.email })).id, first.id);
});

test('a phone shot reaches the wall and reclaiming a check-in reuses the same ranked identity', { timeout: 5000 }, async t => {
  const { client, request } = setup(t);
  await sync(request, guest);
  const phone = client(), wall = client();
  const first = await phone.timeout(1000).emitWithAck('player:join', { email: guest.email });
  wall.emit('wall:join');
  await once(wall, 'snapshot');
  phone.emit('action', 'fire');
  let snapshot;
  do { [snapshot] = await once(wall, 'snapshot'); } while (!snapshot.playerHits.length);
  assert.equal(snapshot.playerHits.length, 1);
  assert.ok(snapshot.leaderboard[0].bestSurvivalMs > 0);
  await phone.timeout(1000).emitWithAck('player:leave');
  const [left] = await once(wall, 'snapshot');
  assert.equal(left.leaderboard[0].status, 'left');
  assert.ok(left.leaderboard[0].bestSurvivalMs >= snapshot.leaderboard[0].bestSurvivalMs);

  await sync(request, { ...guest, name: '新昵称' });
  const next = await phone.timeout(1000).emitWithAck('player:join', { email: guest.email.toLowerCase() });
  assert.equal(next.id, first.id);
  const [rejoined] = await once(wall, 'snapshot');
  assert.deepEqual(rejoined.leaderboard, [{ ...left.leaderboard[0], name: '新昵称', status: 'alive' }]);
  assert.doesNotMatch(JSON.stringify(rejoined), /@|token|checkedInAt/i);
});

test('offline leave cannot remove another active session or a reclaimed role', { timeout: 5000 }, async t => {
  const { client, request, server } = setup(t);
  await sync(request, guest);
  const phone = client(), other = client();
  const { resumeToken } = await phone.timeout(1000).emitWithAck('player:join', { email: guest.email });
  const leave = () => other.timeout(1000).emitWithAck('player:leave', { resumeToken });
  const count = async () => (await (await request(url + '/health')).json()).players;
  await leave();
  assert.equal(await count(), 1);
  const disconnected = once(server.io.sockets.sockets.get(phone.id), 'disconnect');
  phone.disconnect();
  await disconnected;
  await leave();
  assert.equal(await count(), 0);
  const reclaimed = await client().timeout(1000).emitWithAck('player:join', { email: guest.email });
  assert.ok(reclaimed.ok);
  await leave();
  assert.equal(await count(), 1);
});
