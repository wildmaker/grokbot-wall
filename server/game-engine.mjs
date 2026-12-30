// World coordinates are normalized. Distances and speeds are measured in screen heights.
const ASPECT = 16 / 9, TAU = 2 * Math.PI, STEP = 1 / 30;
const MAX_PLAYERS = 100, MAX_BULLETS = 260, PLAYER_R = .011;
const CX = .5, CY = .46, BOSS_R = .105;
const PHASES = [
  ['fan', 180], ['spiral', 180], ['aoe_charge', 39], ['aoe_fire', 69],
  ['ram_telegraph', 33], ['ram_dash', 12], ['ram_return', 51],
];
const EMOTES = ['蛮扎实!', 'BUILD!', '冲!', 'GG'];
const round = v => Math.round(v * 10000) / 10000;
const clamp = (n, low, high) => Math.max(low, Math.min(high, n));
const axis = n => Number.isFinite(n) ? clamp(n, -1, 1) : 0;
const smooth = t => t * t * (3 - 2 * t);

function position(p, x, y) {
  p.x = clamp(x, .032, .968);
  p.y = clamp(y, .135, .91);
  // Leave the lower left corner clear for the scan-to-join card.
  if (p.x < .16 && p.y > .7) {
    if (p.x >= .16 - (p.y - .7) / ASPECT) p.x = .16;
    else p.y = .7;
  }
}

// Keep idle pilots on three separate paths. Advance the angle faster near
// the narrow ends of an ellipse to leave space for names and hearts.
const paths = [
  { count: 42, rx: .428, ry: .343, speed: .16 },
  { count: 34, rx: .33, ry: .258, speed: -.20 },
  { count: 24, rx: .222, ry: .173, speed: .24 },
];
function patrol(p, elapsed, spawn = false) {
  let index = p.slot;
  for (const path of paths) {
    if (index >= path.count) { index -= path.count; continue; }
    const angle = TAU * index / path.count + elapsed * STEP * path.speed;
    const a = angle + .16 * Math.sin(2 * angle);
    const x = CX + path.rx * Math.cos(a), y = .495 + path.ry * Math.sin(a);
    if (spawn) position(p, x, y);
    else {
      // A disconnected player rejoins the orbit without teleporting.
      const dx = (x - p.x) * ASPECT, dy = y - p.y;
      const f = Math.min(1, .31 * STEP / Math.hypot(dx, dy));
      position(p, p.x + dx * f / ASPECT, p.y + dy * f);
    }
    return;
  }
}

function respawn(p, elapsed) {
  patrol(p, elapsed, true);
  Object.assign(p, {
    lives: 3, invuln: 36, dashCd: 0, dash: 0, bubble: 0, down: 0,
    dx: 0, dy: 0, focus: false, stale: 0,
  });
}

function hit(p) {
  if (!p.lives || p.invuln) return;
  p.lives--;
  p.invuln = 36;
  p.dash = 0;
}

export class GameEngine {
  players = new Map();
  // Reuse slots and swap-remove dead bullets instead of reallocating every tick.
  pool = Array.from({ length: MAX_BULLETS }, () => ({}));
  count = 0;
  elapsed = 0;

  constructor() {
    this.reset();
  }

  get online() {
    let n = 0;
    for (const p of this.players.values()) if (p.socket) n++;
    return n;
  }

  add(id, name, kind) {
    if (this.players.size >= MAX_PLAYERS) {
      // Active controllers always take priority over idle seats.
      const idle = [...this.players.values()].filter(p => !p.socket);
      const seat = idle.find(p => p.kind === 'demo') || idle.find(p => p.kind === 'guest') || idle[0];
      if (!seat || kind === 'demo') return null;
      this.players.delete(seat.id);
    }
    const taken = new Set(Array.from(this.players.values(), p => p.slot));
    let slot = 0;
    while (taken.has(slot)) slot = (slot + 61) % MAX_PLAYERS;
    const p = { id, slot, name, kind, socket: null, token: '', emote: '', idle: 0 };
    respawn(p, this.elapsed);
    this.players.set(id, p);
    return p;
  }

  connect(p, socket, token) {
    if (!p.token) Object.assign(p, { lives: 3, invuln: 36, down: 0 });
    Object.assign(p, { socket, token, idle: 0, dx: 0, dy: 0, focus: false });
  }

  disconnect(p) {
    Object.assign(p, { socket: null, idle: 0, dx: 0, dy: 0, focus: false });
  }

  input(p, data) {
    const x = axis(data?.x), y = axis(data?.y), len = Math.max(1, Math.hypot(x, y));
    p.dx = x / len;
    p.dy = y / len;
    p.focus = data?.focus === true;
    p.stale = 0;
  }

  action(p, type) {
    if (!p.lives) {
      if (type === 'respawn') respawn(p, this.elapsed);
    } else if (type === 'dash' && !p.dashCd) {
      const len = Math.hypot(p.dx, p.dy);
      p.dashX = len ? p.dx / len : p.x < CX ? 1 : -1;
      p.dashY = len ? p.dy / len : 0;
      p.dash = 6;
      p.dashCd = 45;
      p.invuln = Math.max(p.invuln, 8);
    } else if (type === 'emote' && !p.bubble) {
      p.emote = EMOTES[Math.floor(Math.random() * EMOTES.length)];
      p.bubble = 48;
    }
  }

  reset() {
    this.wave = 1;
    this.count = this.phase = this.frame = 0;
    this.boss = { x: CX, y: CY, state: 'fan', isRedAlert: false, ringRadius: 0,
      fromX: CX, fromY: CY, toX: CX, toY: CY, progress: 0 };
    for (const p of this.players.values()) respawn(p, this.elapsed);
  }

  move(p) {
    if (!p.socket && ++p.idle > 30 * 20 && p.kind === 'guest') {
      this.players.delete(p.id);
      return;
    }
    if (!p.lives) {
      if (!p.socket && ++p.down > 120) respawn(p, this.elapsed);
      return;
    }
    if (p.bubble) p.bubble--;
    if (p.invuln) p.invuln--;
    if (p.dashCd) p.dashCd--;
    if (!p.socket && !p.dash) return patrol(p, this.elapsed);
    if (++p.stale > 15) {
      p.dx = p.dy = 0; // A lost pointer-up or background tab must not keep moving.
      p.focus = false;
    }
    const speed = p.focus ? .115 : .31;
    const vx = p.dash ? p.dashX * .96 : p.dx * speed;
    const vy = p.dash ? p.dashY * .96 : p.dy * speed;
    position(p, p.x + vx * STEP / ASPECT, p.y + vy * STEP);
    if (p.dash) p.dash--;
  }

  volley(n, angle, spacing, speed, kind) {
    for (let i = 0; i < n && this.count < MAX_BULLETS; i++) {
      const dx = Math.cos(angle + i * spacing) / ASPECT, dy = Math.sin(angle + i * spacing);
      const b = this.pool[this.count++];
      b.x = CX + dx * BOSS_R;
      b.y = CY + dy * BOSS_R;
      b.vx = dx * speed * STEP;
      b.vy = dy * speed * STEP;
      b.r = kind === 2 ? .006 : .005;
      b.kind = kind;
    }
  }

  advanceBoss() {
    const b = this.boss;
    if (this.frame === PHASES[this.phase][1]) {
      this.frame = 0;
      this.phase = (this.phase + 1) % PHASES.length;
      if (!this.phase) this.wave++;
    }
    const [state, duration] = PHASES[this.phase];
    const f = this.frame++;
    b.state = state;
    b.progress = round(this.frame / duration);
    b.isRedAlert = state === 'aoe_charge' || state === 'aoe_fire';
    b.ringRadius = 0;
    switch (state) {
      case 'fan':
        if (f % 15 === 0) {
          for (let i = 0; i < 3; i++) this.volley(5, f * .011 + i * TAU / 3, .139, .24, 0);
        }
        break;
      case 'spiral':
        if (f % 3 === 0) this.volley(4, f * .042, TAU / 4, .285, 1);
        break;
      case 'aoe_charge':
        b.ringRadius = round(.62 - .49 * b.progress);
        break;
      case 'aoe_fire':
        b.ringRadius = round(BOSS_R + .95 * b.progress);
        if (f < 32 && f % 8 === 0) this.volley(52, f * .003, TAU / 52, .42, 2);
        break;
      case 'ram_telegraph': {
        if (f) break;
        const live = [...this.players.values()].filter(p => p.lives);
        const humans = live.filter(p => p.socket);
        const targets = humans.length ? humans : live;
        const target = targets[Math.floor(Math.random() * targets.length)];
        const angle = target ? Math.atan2(target.y - CY, (target.x - CX) * ASPECT) : .4;
        b.fromX = CX;
        b.fromY = CY;
        // Trace the locked ray to its first boundary. Clamping each axis separately
        // would bend diagonal dashes away from the telegraphed player's position.
        const dx = Math.cos(angle) / ASPECT, dy = Math.sin(angle);
        let distance = Math.min(.42 / Math.abs(dx), (dy < 0 ? .29 : .40) / Math.abs(dy));
        if (dx < 0 && dy > 0) distance = Math.min(distance, Math.max(-.34 / dx, .24 / dy));
        b.toX = round(CX + dx * distance);
        b.toY = round(CY + dy * distance);
        break;
      }
      case 'ram_dash':
      case 'ram_return': {
        const t = state === 'ram_dash' ? b.progress : 1 - smooth(b.progress);
        b.x = round(CX + (b.toX - CX) * t);
        b.y = round(CY + (b.toY - CY) * t);
        if (state === 'ram_dash') this.collide(b.x, b.y, BOSS_R);
        break;
      }
    }
  }

  collide(x, y, r) {
    const threshold = (r + PLAYER_R) ** 2;
    for (const p of this.players.values()) {
      if (!p.lives || p.invuln) continue;
      const dx = (p.x - x) * ASPECT, dy = p.y - y;
      if (dx * dx + dy * dy <= threshold) hit(p);
    }
  }

  tick() {
    this.elapsed++;
    for (const p of this.players.values()) this.move(p);
    this.advanceBoss();
    for (let i = this.count - 1; i >= 0; i--) {
      const b = this.pool[i];
      b.x += b.vx;
      b.y += b.vy;
      if (b.x < 0 || b.x > 1 || b.y < 0 || b.y > 1) {
        this.pool[i] = this.pool[--this.count];
        this.pool[this.count] = b;
      } else this.collide(b.x, b.y, b.r);
    }
  }

  self(p) {
    return { id: p.id, name: p.name, lives: p.lives, dashCd: round(p.dashCd * STEP),
      invuln: round(p.invuln * STEP) };
  }

  snapshot() {
    const players = [], bullets = [];
    for (const p of this.players.values()) {
      players.push([p.id, round(p.x), round(p.y), p.name, p.lives, round(p.invuln * STEP),
        p.dash > 0, p.bubble ? p.emote : '', !!p.socket]);
    }
    for (let i = 0; i < this.count; i++) {
      const b = this.pool[i];
      bullets.push([round(b.x), round(b.y), b.r, b.kind]);
    }
    return { wave: this.wave, boss: { ...this.boss }, players, bullets, online: this.online };
  }
}
