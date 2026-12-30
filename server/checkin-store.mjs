import { randomUUID } from 'node:crypto';

function normalizeEmail(value) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return email.length <= 254 && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ? email : '';
}

function displayName(value, id) {
  const name = typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f]/g, ' ').trim() : '';
  // Luma can fall back to an email address when the attendee has no name.
  return name && !name.includes('@') ? [...name].slice(0, 16).join('') : 'Builder ' + id;
}

export const error = (code, message) => ({ ok: false, code, error: message });

export class CheckinStore {
  records = new Map();
  nextId = 1;

  constructor(game, arrival) {
    this.game = game;
    this.arrival = arrival;
  }

  sync(payload) {
    const list = payload?.checkins ?? [payload];
    if (!Array.isArray(list) || list.length > 500 || list.some(item => !normalizeEmail(item?.email))) {
      return error('INVALID', '每批最多 500 条签到记录，请确认邮箱格式。');
    }
    let added = 0;
    for (const row of list) {
      const email = normalizeEmail(row.email);
      const previous = this.records.get(email);
      const id = previous?.id ?? this.nextId++;
      const name = displayName(row.name || previous?.name, id);
      const parsed = Date.parse(row.checkedInAt);
      const checkedInAt = Number.isFinite(parsed) ? parsed : previous?.checkedInAt ?? Date.now();
      if (previous && checkedInAt < previous.checkedInAt) continue;
      // Keep the same score across syncs, evictions and later claims.
      const record = previous ?? { id, bestSurvivalMs: 0 };
      Object.assign(record, { name, checkedInAt });
      this.records.set(email, record);
      const current = this.game.players.get(id);
      if (current) current.name = name;
      if (previous) continue;
      added++;
      if (this.game.add(id, name, 'checkin', record)) this.arrival({ id, name });
    }
    return { ok: true, added, syncedCheckins: this.records.size };
  }

  summary() {
    const recent = [...this.records.values()].sort((a, b) => b.checkedInAt - a.checkedInAt || b.id - a.id);
    return { syncedCheckins: this.records.size, activePlayers: this.game.online,
      recentNames: recent.slice(0, 8).map(r => r.name) };
  }

  byToken(token) {
    return [...this.game.players.values()].find(p => p.token === token);
  }

  join(socket, data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return error('INVALID', '请重新加入。');
    let p;
    if (data.resumeToken) {
      p = this.byToken(data.resumeToken);
      if (!p) return error('SESSION_EXPIRED', '连接已过期，请重新加入。');
    } else if (data.email) {
      const email = normalizeEmail(data.email);
      if (!email) return error('INVALID', '请输入有效的报名邮箱。');
      const record = this.records.get(email);
      if (!record) return error('NOT_SYNCED', '签到尚未同步，请稍后重试或选择匿名模式。');
      p = this.game.players.get(record.id);
      if (p?.socket) return error('IN_USE', '该角色已在另一台设备上游玩。');
      if (!p) {
        p = this.game.add(record.id, record.name, 'checkin', record);
        if (p) this.arrival({ id: p.id, name: p.name });
      }
    } else {
      const id = this.nextId++;
      p = this.game.add(id, displayName(data.name, id), 'guest');
      if (p) this.arrival({ id, name: p.name });
    }
    if (!p) return error('FULL', '场上已有 100 位玩家，请稍后重试。');
    this.game.connect(p, socket, randomUUID());
    return p;
  }

  simulate() {
    const id = this.nextId++, name = 'Demo ' + id;
    if (!this.game.add(id, name, 'demo')) return error('FULL', '场上已有 100 位玩家。');
    this.arrival({ id, name });
    return { ok: true };
  }
}
