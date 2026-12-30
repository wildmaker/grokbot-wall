import test from 'node:test';
import assert from 'node:assert/strict';
import { GameEngine } from '../server/game-engine.mjs';

const distance = (a, b) => Math.hypot((a.x - b.x) * 16 / 9, a.y - b.y);

function addHuman(game, id = 1) {
  const player = game.add(id, '小明', 'guest');
  game.connect(player, {}, 'token');
  return player;
}

test('one wave has two alert phases, a locked dash and a smooth return', () => {
  const game = new GameEngine();
  const counts = new Map();
  let path, previousDistance = Infinity, peak = 0;
  for (let frame = 0; frame < 900; frame++) {
    game.tick();
    const b = game.boss;
    if (game.wave > 1) break;
    counts.set(b.state, (counts.get(b.state) || 0) + 1);
    const alert = ['aoe_charge', 'aoe_fire'].includes(b.state);
    assert.equal(b.isRedAlert, alert);
    if (alert) assert.ok(b.ringRadius > 0);
    if (b.state === 'ram_telegraph') {
      path ??= [b.fromX, b.fromY, b.toX, b.toY];
      assert.deepEqual([b.x, b.y, b.toX, b.toY], path);
    }
    if (b.state === 'ram_dash') {
      assert.notDeepEqual([b.x, b.y], path.slice(0, 2));
      if (b.progress === 1) assert.deepEqual([b.x, b.y], path.slice(2));
    }
    if (b.state === 'ram_return') {
      const distance = Math.hypot(b.x - path[0], b.y - path[1]);
      assert.ok(distance < previousDistance);
      previousDistance = distance;
    }
    if (b.state === 'aoe_fire') peak = Math.max(peak, game.count);
    assert.ok(game.count <= 260);
  }
  assert.deepEqual([...counts.keys()], ['fan', 'spiral', 'aoe_charge', 'aoe_fire',
    'ram_telegraph', 'ram_dash', 'ram_return']);
  assert.equal(counts.get('aoe_charge'), 39);
  assert.equal(counts.get('ram_telegraph'), 33);
  assert.ok(peak >= 150);
  assert.equal(previousDistance, 0);
  assert.equal(game.wave, 2);
});

test('ram deals one hit, immunity lasts 36 ticks and only eliminated players can respawn', () => {
  const game = new GameEngine();
  const p = addHuman(game);
  while (game.boss.state !== 'ram_telegraph' && game.elapsed < 600) game.tick();
  Object.assign(p, { x: game.boss.toX, y: game.boss.toY, lives: 3, invuln: 0 });
  game.count = 0;
  while (p.lives === 3 && game.elapsed < 600) game.tick();
  assert.equal(game.boss.state, 'ram_dash');
  assert.equal(p.lives, 2);
  assert.equal(game.self(p).invuln, 1.2);
  game.action(p, 'respawn');
  for (let i = 0; i < 35; i++) {
    game.tick();
    game.collide(p.x, p.y, .005);
    assert.equal(p.lives, 2);
  }
  game.tick();
  game.collide(p.x, p.y, .005);
  assert.equal(p.lives, 1);
  for (let i = 0; i < 36; i++) game.tick();
  game.collide(p.x, p.y, .005);
  assert.equal(p.lives, 0);
  game.action(p, 'respawn');
  assert.equal(p.lives, 3);
});

test('stick, focus, dash cooldown, emote, stale input and disconnect cleanup', () => {
  const game = new GameEngine();
  const p = addHuman(game);
  p.x = .2;
  p.y = .4;
  game.input(p, { x: 1, y: 0 });
  game.tick();
  const first = p.x;
  game.input(p, { x: 1, y: 0, focus: true });
  game.tick();
  assert.ok(p.x > first && p.x - first < first - .2);
  game.action(p, 'dash');
  game.action(p, 'emote');
  assert.equal(game.self(p).dashCd, 1.5);
  assert.ok(game.snapshot().players[0][7]);
  for (let i = 0; i < 20; i++) game.tick();
  const stopped = p.x;
  game.action(p, 'dash');
  game.tick();
  assert.equal(p.x, stopped);
  game.disconnect(p);
  for (let i = 0; i < 630; i++) game.tick();
  assert.equal(game.players.size, 0);
});

test('full arena never evicts a live controller or exceeds capacity', () => {
  const game = new GameEngine();
  for (let i = 1; i <= 100; i++) addHuman(game, i);
  assert.equal(game.add(101, 'Over', 'guest'), null);
  assert.equal(game.online, 100);
  assert.equal(game.snapshot().players.length, 100);
});

test('100 idle nameplates stay separated during the opening patrol', () => {
  const game = new GameEngine();
  for (let id = 1; id <= 100; id++) game.add(id, '用户' + id, 'checkin');
  for (let tick = 0; tick < 30; tick++) {
    game.tick();
    const players = [...game.players.values()];
    for (let i = 0; i < players.length; i++) {
      assert.ok(distance(players[i], game.boss) > game.boss.radius + .02);
      assert.ok(players[i].x >= .16 || players[i].y <= .7);
      for (let j = 0; j < i; j++) {
        const dx = Math.abs(players[i].x - players[j].x) * 1920;
        const dy = Math.abs(players[i].y - players[j].y) * 1080;
        assert.ok(dx > 50 || dy > 50, 'overlapping idle players ' + i + ', ' + j);
      }
    }
  }
});

test('the wall, launch perimeter, AOE and private warnings use the same boss', () => {
  const game = new GameEngine(), p = addHuman(game);
  const b = game.snapshot().boss;
  assert.ok(Math.abs(b.radius * 1080 - 367.2) < 1e-6);
  game.volley(24, 0, Math.PI / 12, .24, 0);
  for (const shot of game.pool.slice(0, game.count)) {
    assert.ok(Math.abs(distance(shot, b) - b.radius) < 1e-6);
  }
  Object.assign(p, { x: .22, y: b.y });
  for (let frame = 0; frame < 60; frame++) {
    game.input(p, { x: 1, y: 0 });
    if (frame === 10) game.action(p, 'dash');
    game.move(p);
    assert.ok(distance(p, b) >= b.radius + .01);
  }
  assert.ok(distance(p, b) < b.radius + .012);
  for (let frame = 0; frame < 560; frame++) {
    game.advanceBoss();
    assert.equal(game.self(p).bossState, game.boss.state);
    if (game.boss.isRedAlert) assert.ok(game.boss.ringRadius >= b.radius);
  }
});

test('dashes stay on court and clear the QR card, including respawns during the dash', () => {
  for (let angle = 0; angle < 2 * Math.PI; angle += Math.PI / 24) {
    const game = new GameEngine(), target = addHuman(game);
    const b = game.boss;
    target.x = b.x + Math.cos(angle) * .25;
    target.y = b.y + Math.sin(angle) * .4;
    for (let frame = 0; frame < 600 && b.state !== 'ram_dash'; frame++) game.advanceBoss();
    assert.equal(b.state, 'ram_dash');
    for (let frame = 0; frame < 30 && b.state === 'ram_dash'; frame++) {
      assert.ok(Math.min(b.x, 1 - b.x) * 16 / 9 > b.radius);
      assert.ok(Math.min(b.y, 1 - b.y) > b.radius);
      assert.ok(distance(b, { x: .16, y: .7 }) > b.radius);
      game.advanceBoss();
    }
    assert.equal(b.state, 'ram_return');
    for (let id = 2; id <= 100; id++) {
      const p = addHuman(game, id);
      p.lives = 0;
      game.action(p, 'respawn');
      assert.ok(distance(p, b) > b.radius + .011);
    }
  }
});
