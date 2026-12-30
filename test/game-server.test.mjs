import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { io } from 'socket.io-client';
import { createGameServer } from '../game-server.mjs';
import { loopback } from '../scripts/in-memory-http.mjs';

const url = 'http://127.0.0.1:3100';
const guest = { email: 'Test@example.invalid', name: '阿武', checkedInAt: '2026-10-01T06:00:00Z' };
const sync = (request, body, token = '') => request(url + '/api/checkins/sync', {
  method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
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

test('no token permits loopback development only', async t => {
  const { server, request } = setup(t);
  assert.equal((await sync(request, guest)).status, 200);
  const remote = loopback(server, '192.168.1.23');
  assert.equal((await sync(remote.request, guest)).status, 401);
  assert.equal((await request(url + '/api/checkins/sync', {
    method: 'POST', headers: { 'x-forwarded-for': '192.168.1.23' }, body: JSON.stringify(guest),
  })).status, 401);
});

test('config prefers explicit LAN, public stats and arrivals redact email, sync is idempotent',
  { timeout: 5000 }, async t => {
    const lanUrl = 'http://192.168.1.20:3100';
    const { client, request } = setup(t, { publicUrl: 'https://game.example.invalid', lanUrl, syncToken: 'test' });
    const wall = client();
    const initial = once(wall, 'snapshot');
    wall.emit('wall:join');
    await initial;
    const arrivals = [];
    wall.on('arrival', data => arrivals.push(data));
    assert.equal((await sync(request, guest, 'wrong')).status, 401);
    assert.equal((await sync(request, { email: 'invalid' }, 'test')).status, 400);
    const start = once(wall, 'arrival');
    assert.equal((await (await sync(request, guest, 'test')).json()).added, 1);
    const [arrival] = await start;
    const duplicate = { ...guest, email: guest.email.toLowerCase() };
    assert.equal((await (await sync(request, { checkins: [duplicate] }, 'test')).json()).added, 0);
    const updated = once(wall, 'arrival');
    await sync(request, { email: 'private@example.invalid', name: 'private@example.invalid' }, 'test');
    await updated;
    assert.equal(arrivals.length, 2);
    const [snapshot] = await once(wall, 'snapshot');
    assert.equal(snapshot.players.length, 2);
    assert.equal(snapshot.players[0][0], arrival.id);
    assert.equal(snapshot.players[0][3], guest.name);
    const summary = await (await request(url + '/api/checkins/summary')).json();
    assert.equal(summary.syncedCheckins, 2);
    assert.doesNotMatch(JSON.stringify({ summary, snapshot, arrivals }), /@|resumeToken/);
    const config = await (await request(url + '/api/game/config')).json();
    assert.equal(config.recommendedUrl, lanUrl);
    assert.match(config.qrDataUrl, /^data:image\/png;base64,/);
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
