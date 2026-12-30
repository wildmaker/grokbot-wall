import test from 'node:test';
import assert from 'node:assert/strict';
import { GameEngine } from '../server/game-engine.mjs';

const distance = (a, b) => Math.hypot((a.x - b.x) * 16 / 9, a.y - b.y);

function addHuman(game, id = 1) {
  const player = game.add(id, '小明', 'guest');
  game.connect(player, {}, 'token');
  return player;
}

function advance(game, ticks) {
  for (let i = 0; i < ticks; i++) game.tick();
}

test('fire aims at the boss while moving, enforces seven ticks per player and rejects dead shots', () => {
  const game = new GameEngine(), p = addHuman(game), other = addHuman(game, 2);
  Object.assign(p, { x: .032, y: game.boss.y });
  game.input(p, { x: 0, y: 1 });
  game.action(p, 'fire');
  for (let i = 0; i < 7; i++) {
    game.action(p, 'fire');
    game.tick();
  }
  const [[x, y]] = game.snapshot().playerBullets;
  assert.ok(x > .032 && p.y > y);
  assert.equal(y, game.boss.y);
  assert.equal(game.shotCount, 1);
  game.action(p, 'fire');
  game.action(other, 'fire');
  assert.equal(game.shotCount, 3);
  p.lives = 0;
  advance(game, 45);
  game.action(p, 'fire');
  assert.equal(game.shotCount, 0);
});

test('leaving and reclaiming the same identity cannot bypass the fire cooldown', () => {
  const game = new GameEngine(), p = game.add(1, '小明', 'checkin');
  game.connect(p, {}, 'first');
  game.action(p, 'fire');
  game.remove(p);
  const reclaimed = game.add(1, '小明', 'checkin');
  game.connect(reclaimed, {}, 'second');
  game.action(reclaimed, 'fire');
  assert.equal(game.shotCount, 1);
});

test('edge shots hit once and snapshots share a short-lived contact flash without consuming it', () => {
  const game = new GameEngine(), p = addHuman(game);
  Object.assign(p, { x: .968, y: .91 });
  game.action(p, 'fire');
  while (game.shotCount && game.elapsed < 45) game.tick();
  const hits = game.snapshot().playerHits;
  assert.equal(hits.length, 1);
  const [[id, x, y]] = hits;
  assert.ok(Math.abs(distance({ x, y }, game.boss) - game.boss.radius) < .0002);
  advance(game, 5);
  assert.deepEqual(game.snapshot().playerHits, hits);
  game.tick();
  assert.deepEqual(game.snapshot().playerHits, []);

  // One tick crosses the entire diameter. Neither endpoint is inside the boss.
  Object.assign(p, { x: .1, y: game.boss.y });
  game.action(p, 'fire');
  game.shotPool[0].vx = .8;
  game.tick();
  assert.equal(game.shotCount, 0);
  const [[next, impact]] = game.snapshot().playerHits;
  assert.ok(next > id);
  assert.ok(Math.abs(impact - (.5 - game.boss.radius * 9 / 16)) < .0001);
});

test('hits carve a local breach across the angular seam and complete snapshots retain it', () => {
  const game = new GameEngine(), p = addHuman(game);
  const pristine = game.snapshot().boss;
  assert.equal(pristine.maxHp, 96 * 255);
  assert.equal(pristine.hp, pristine.maxHp);
  Object.assign(p, { x: .66, y: game.boss.y });
  game.action(p, 'fire');
  game.tick();
  const hit = game.snapshot().boss;
  assert.equal(hit.hp, pristine.hp - 200);
  assert.deepEqual(hit.shell.slice(-2).concat(hit.shell.slice(0, 3)), [20, 40, 80, 40, 20]);
  assert.ok(hit.shell.slice(3, -2).every(n => n === 0));
  assert.ok(pristine.shell.every(n => n === 0), 'snapshot did not mutate retroactively');
  advance(game, 6);
  assert.deepEqual(game.snapshot().playerHits, []);
  assert.deepEqual(game.snapshot().boss.shell, hit.shell);
  for (let i = 0; i < 6; i++) {
    game.action(p, 'fire');
    advance(game, 7);
  }
  assert.equal(game.boss.shell[0], 255);
  assert.ok(game.boss.shell[3] > 0 && game.boss.shell.at(-3) > 0);
  assert.equal(game.boss.shell[48], 0);
});

test('ram hits use the boss center at contact and compensate its tilt', () => {
  const game = new GameEngine(), p = addHuman(game), b = game.boss;
  game.action(p, 'fire');
  // Mid-tick the mark is at (.52, .48) and the shot touches its right edge.
  Object.assign(b, { state: 'ram_dash', toX: .7, x: .54, y: .5 });
  Object.assign(game.shotPool[0], { x: .52 + b.radius * 9 / 16 + .04, y: .48, vx: -.08, vy: 0 });
  game.advanceShots(.5, .46);
  assert.equal(b.shell[93], 80);
  assert.equal(b.shell[0], 0);
  assert.equal(game.shotCount, 0);
});

test('100 sustained shooters cannot instantly defeat the boss or overflow any sector', () => {
  const game = new GameEngine();
  for (let id = 1; id <= 100; id++) {
    const p = addHuman(game, id);
    Object.assign(p, { x: .66, y: game.boss.y, invuln: 500 });
  }
  for (let i = 0; i < 300; i++) {
    for (const p of game.players.values()) game.action(p, 'fire');
    game.tick();
  }
  const b = game.boss;
  assert.equal(game.hitSequence, 4300);
  assert.equal(b.hp, b.maxHp - 4300 * 4);
  assert.ok(b.hp > 0 && b.shell.every(n => n >= 0 && n <= 255));
  assert.equal(b.shell.reduce((sum, n) => sum + n, 0), b.maxHp - b.hp);
});

test('a solo player can finish a breached shell, stopping attacks and the score clock until reset', () => {
  const game = new GameEngine(), p = addHuman(game);
  Object.assign(p, { x: .66, y: game.boss.y, invuln: 2000 });
  for (let i = 0; i < 1200 && game.boss.hp; i++) {
    game.action(p, 'fire');
    game.tick();
    const { shell, hp, maxHp } = game.boss;
    assert.equal(shell.reduce((sum, n) => sum + n, 0), maxHp - hp);
  }
  const beaten = game.snapshot();
  assert.equal(beaten.boss.state, 'defeated');
  assert.equal(beaten.boss.hp, 0);
  assert.equal(beaten.boss.isRedAlert, false);
  assert.ok(beaten.boss.shell.every(n => n === 255));
  assert.deepEqual(beaten.bullets, []);
  assert.deepEqual(beaten.playerBullets, []);
  game.action(p, 'fire');
  advance(game, 620);
  assert.deepEqual(game.snapshot().boss, beaten.boss);
  assert.deepEqual(game.snapshot().leaderboard, beaten.leaderboard);
  assert.equal(game.wave, beaten.wave);
  assert.equal(game.shotCount + game.count, 0);
  game.reset();
  assert.equal(game.boss.hp, game.boss.maxHp);
  game.tick();
  assert.ok(game.count > 0);
});

test('global reset restores spawn slots, lives and shell without losing identities, scores or sockets', () => {
  const game = new GameEngine(), p = addHuman(game), dead = addHuman(game, 2);
  const initial = game.snapshot(), socket = p.socket, token = p.token;
  advance(game, 30);
  Object.assign(p, { x: .66, y: game.boss.y });
  game.action(p, 'fire');
  game.tick();
  advance(game, 5);
  Object.assign(dead, { x: .66, y: game.boss.y });
  game.action(dead, 'fire');
  game.tick();
  dead.lives = 0;
  game.input(p, { x: 1, y: .3, focus: true });
  game.action(p, 'dash');
  game.action(p, 'fire');
  game.action(p, 'emote');
  const before = game.snapshot();
  assert.ok(before.bullets.length && before.playerBullets.length && before.playerHits.length);
  assert.ok(before.boss.hp < before.boss.maxHp);
  game.reset();
  const after = game.snapshot();
  assert.equal(after.round, before.round + 1);
  assert.equal(game.self(p).round, after.round);
  assert.deepEqual(after.boss, initial.boss);
  assert.deepEqual(after.players, initial.players);
  assert.equal(after.online, 2);
  assert.deepEqual([after.bullets, after.playerBullets, after.playerHits], [[], [], []]);
  assert.equal(game.players.get(p.id), p);
  assert.equal(p.socket, socket);
  assert.equal(p.token, token);
  assert.deepEqual([p.dx, p.dy, p.dash, p.dashCd, p.focus, p.survivalTicks], [0, 0, 0, 0, false, 0]);
  assert.deepEqual(after.leaderboard, before.leaderboard.map(row => ({ ...row, status: 'alive' })));
  game.tick();
  assert.equal(p.survivalTicks, 1);
  assert.equal(game.shotCount, 0);
  game.action(p, 'fire');
  assert.equal(game.shotCount, 1, 'new fire is independent of old cooldown');
});

test('100 players cannot exhaust the boss pool, missed shots expire or leave the court', () => {
  const game = new GameEngine();
  for (let id = 1; id <= 100; id++) addHuman(game, id);
  for (let volley = 0; volley < 4; volley++) {
    if (volley) advance(game, 7);
    for (const p of game.players.values()) game.action(p, 'fire');
    // Simulate slow misses to exercise saturation and the TTL independently.
    for (let i = 0; i < game.shotCount; i++) Object.assign(game.shotPool[i], { vx: 0, vy: 0 });
  }
  assert.equal(game.snapshot().playerBullets.length, 360);
  game.volley(300, 0, .1, .24, 0);
  assert.equal(game.snapshot().bullets.length, 260);
  Object.assign(game.shotPool[0], { x: .99, vx: .1 });
  game.tick();
  assert.equal(game.shotCount, 359);
  advance(game, 22);
  assert.equal(game.shotCount, 359);
  game.tick();
  assert.equal(game.shotCount, 260);
  advance(game, 21);
  assert.equal(game.shotCount, 0);
  assert.deepEqual(game.snapshot().playerHits, []);
});

test('survival ranks live runs, freezes after death and keeps the longest single run on respawn', () => {
  const game = new GameEngine(), first = addHuman(game);
  const scores = () => game.snapshot().leaderboard.map(r => [r.id, r.bestSurvivalMs, r.status]);
  game.add(3, 'Demo', 'demo');
  advance(game, 15);
  const second = addHuman(game, 2);
  second.invuln = 300;
  advance(game, 15);
  assert.deepEqual(scores(), [[1, 1000, 'alive'], [2, 500, 'alive']]);
  Object.assign(first, { lives: 1, invuln: 0 });
  game.collide(first.x, first.y, .005);
  advance(game, 30);
  assert.deepEqual(scores(), [[2, 1500, 'alive'], [1, 1000, 'dead']]);
  game.action(first, 'respawn');
  advance(game, 15);
  assert.deepEqual(scores()[1], [1, 1000, 'alive']);
  advance(game, 18);
  assert.deepEqual(scores()[1], [1, 1100, 'alive']);
  game.remove(second);
  advance(game, 2);
  game.reset();
  assert.deepEqual(scores(), [[2, 2600, 'left'], [1, 1167, 'alive']]);
});

test('evictions and guest timeouts keep high scores, with bounded history and eight ranked entries', () => {
  const game = new GameEngine(), first = addHuman(game);
  first.invuln = 1000;
  game.disconnect(first);
  advance(game, 601);
  assert.deepEqual(game.snapshot().leaderboard[0], { id: 1, name: first.name, bestSurvivalMs: 20000, status: 'left' });
  const second = addHuman(game, 2);
  game.disconnect(second);
  advance(game, 30);
  for (let i = 3; i <= 1100; i++) game.add(i, '同名', 'guest');
  assert.equal(game.history.length, 1000);
  const board = game.snapshot().leaderboard;
  assert.equal(board.length, 8);
  assert.deepEqual(board.map(row => row.id), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(board[1].bestSurvivalMs, 1000);
  assert.equal(board[1].status, 'left');
});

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
      assert.ok(players[i].x <= .778 || players[i].y >= .51, 'player behind leaderboard');
      for (let j = 0; j < i; j++) {
        const dx = Math.abs(players[i].x - players[j].x) * 1920;
        const dy = Math.abs(players[i].y - players[j].y) * 1080;
        assert.ok(dx > 50 || dy > 50, 'overlapping idle players ' + i + ', ' + j);
      }
    }
  }
});

test('moving players slide along the leaderboard from either side', () => {
  const game = new GameEngine(), p = addHuman(game);
  for (const [x, y, dx, dy] of [[.77, .3, 1, 0], [.9, .52, 0, -1]]) {
    Object.assign(p, { x, y });
    game.input(p, { x: dx, y: dy });
    game.action(p, 'dash');
    advance(game, 10);
    assert.equal(dx ? p.x : p.y, dx ? .778 : .51);
  }
});

test('the 75% game radius drives the launch perimeter, collision, AOE and private warnings', () => {
  const game = new GameEngine(), p = addHuman(game);
  const b = game.snapshot().boss;
  assert.ok(Math.abs(b.radius * 1080 - 275.4) < 1e-6);
  assert.equal(b.radius, .34 * .75);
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
      assert.ok(b.y - b.radius >= .16 - .0001, 'room above the mark for the health bar');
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
