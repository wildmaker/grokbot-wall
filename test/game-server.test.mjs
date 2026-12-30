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
