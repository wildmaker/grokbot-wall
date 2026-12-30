// A wall and an optional keyboard player share one socket. The server alone
// owns collisions, lives, cooldowns and the boss timeline.
const arena = (() => {
  const W = 1920, H = 1080;
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const el = $('#arena'), layer = $('#arena-canvas'), ctx = layer.getContext('2d');
  const toggleButton = $('#game-mode'), joinButton = $('#game-join');
  const hints = $('#game-keys'), defaultHints = hints.textContent;
  const status = $('#game-status'), arrival = $('#game-arrival');
  const phase = $('#game-phase'), wave = $('#game-wave'), alive = $('#game-alive'), online = $('#game-online');
  const keys = new Set(), arrivals = new Map(), previousPlayers = new Map();
  const idle = { x: .5, y: .46, radius: .34, state: 'fan', progress: 0 };
  const originalPeak = compMat.uniforms.uMarkPeak.value;
  const trails = [.27, .13].map(opacity => {
    const ghost = new THREE.Mesh(mark.geometry, new THREE.MeshBasicMaterial({
      color: '#88ceff', transparent: true, opacity, depthWrite: false,
    }));
    ghost.visible = false;
    scene.add(ghost);
    return ghost;
  });
  let socket, connection, timer, retry, pausedAt, joined, joining, resumeToken;
  let latest, previous, received, noticeUntil, width, height, impactAt = -1;
  const text = (node, value) => { if (node.textContent !== value) node.textContent = value; };
  const mix = (a, b, f) => a + (b - a) * f;

  function toggle() {
    const active = el.hidden;
    el.hidden = !active;
    document.body.classList.toggle('gaming', active);
    toggleButton.textContent = active ? '默认模式 [G]' : '游戏模式 [G]';
    toggleButton.setAttribute('aria-pressed', String(active));
    toggleButton.blur();
    const url = new URL(location.href);
    if (active) url.searchParams.set('mode', 'game');
    else url.searchParams.delete('mode');
    if (location.protocol !== 'file:') history.replaceState(null, '', url);
    pts.visible = !active;
    face.color.set(active ? '#ffffff' : accent().hex);
    side.color.copy(face.color);
    compMat.uniforms.uMarkPeak.value = active ? 1 : originalPeak;
    if (active) {
      pausedAt = nowS();
      connection = new AbortController();
      connect(connection.signal);
      timer = setInterval(sendInput, 1000 / 20);
    } else {
      // Freeze the compiler queue during play, including a name mid-decode.
      if (celeb.active) celeb.t0 += nowS() - pausedAt;
      compMat.uniforms.uBossTint.value.set(1, 1, 1);
      for (const ghost of trails) ghost.visible = false;
      connection.abort();
      clearInterval(timer);
      clearTimeout(retry);
      socket?.removeAllListeners().disconnect();
      socket = latest = previous = joined = joining = null;
      previousPlayers.clear();
      arrivals.clear();
      keys.clear();
      $('#game-card').hidden = true;
      $('#game-qr').removeAttribute('src');
      el.classList.remove('alert');
      arrival.textContent = '';
      phase.textContent = 'NORMAL';
      wave.textContent = '01';
      online.textContent = '0';
      alive.textContent = '0/0';
      joinButton.disabled = true;
      joinButton.textContent = '本地试玩';
      hints.textContent = defaultHints;
    }
  }

  async function connect(signal) {
    status.textContent = '正在连接游戏服务…';
    if (location.protocol === 'file:') {
      status.textContent = '静态预览 · 运行 npm run game-server 后，打开 http://localhost:3100/?mode=game';
      return;
    }
    const request = new AbortController();
    const cancel = () => request.abort();
    const timeout = setTimeout(cancel, 6500);
    signal.addEventListener('abort', cancel);
    try {
      // Only this same-origin discovery request can carry the desk key.
      const r = await api('/api/game-server', { signal: request.signal, cache: 'no-store' });
      if (!r.ok) throw Error();
      const { gamePort } = await r.json();
      const url = new URL(location.origin);
      if (gamePort) url.port = gamePort;
      const base = url.origin;
      const response = await fetch(base + '/api/game/config', { signal: request.signal, cache: 'no-store' });
      if (!response.ok) throw Error();
      const config = await response.json();
      if (signal.aborted) return;
      const target = config.lanUrl + '/play';
      $('#game-route').textContent = '局域网';
      $('#game-url').textContent = target;
      const wallToken = new URLSearchParams(location.hash.slice(1)).get('wallToken');
      socket = io(base, { auth: { wallToken }, transports: ['websocket', 'polling'], tryAllTransports: true });
      socket.on('connect', () => {
        status.textContent = '';
        socket.emit('wall:join');
        $('#game-qr').src = config.qrDataUrl;
        $('#game-card').hidden = false;
        joinButton.disabled = false;
        if (joined) join();
      });
      socket.on('disconnect', offline);
      socket.on('connect_error', offline);
      socket.on('snapshot', snapshot);
      socket.on('arrival', ({id, name}) => {
        arrivals.set(id, nowS());
        noticeUntil = nowS() + 2.6;
        arrival.textContent = '+ ' + name + '  已加入竞技场';
      });
    } catch {
      if (signal.aborted) return;
      status.textContent = '游戏服务未连接 · 请运行 npm run game-server，正在重试…';
      retry = setTimeout(() => connect(signal), 5000);
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener('abort', cancel);
    }
  }

  function offline() {
    keys.clear();
    joining = false;
    joinButton.disabled = true;
    $('#game-card').hidden = true;
    status.textContent = '游戏连接中断 · 正在重连…';
  }

  function snapshot(data) {
    previous = latest;
    latest = data;
    received = nowS();
    previousPlayers.clear();
    if (previous) for (const p of previous.players) previousPlayers.set(p[0], p);
    const b = data.boss;
    if (previous && previous.boss.state !== b.state && (b.state === 'aoe_fire' || b.state === 'ram_dash')) {
      impactAt = received;
    }
    const ram = b.state.startsWith('ram_');
    el.classList.toggle('alert', b.isRedAlert || b.state === 'ram_telegraph');
    text(phase, b.isRedAlert ? 'RED ALERT AOE' : ram ? 'CHARGE RAM' : b.state === 'spiral' ? 'SPIRAL' : 'NORMAL');
    text(wave, pad2(data.wave));
    text(online, String(data.online));
    let n = 0;
    for (const p of data.players) {
      if (p[4]) n++;
      if (joined === p[0]) text(joinButton, p[4] ? '试玩中' : '复活 [Y]');
    }
    text(alive, n + '/' + data.players.length);
  }

  function sendInput() {
    if (!joined || !socket?.connected) return;
    const held = (a, b) => Number(keys.has(a) || keys.has(b));
    socket.volatile.emit('input', {
      x: held('d', 'arrowright') - held('a', 'arrowleft'),
      y: held('s', 'arrowdown') - held('w', 'arrowup'),
      focus: keys.has('b'),
    });
  }

  function join() {
    if (joining || !socket?.connected) return;
    joining = true;
    const client = socket;
    const credentials = resumeToken ? { resumeToken } : { name: '本地试玩' };
    client.timeout(4000).emit('player:join', credentials, (err, reply) => {
      if (socket !== client || !client.connected) return;
      joining = false;
      if (err || !reply?.ok) {
        joined = null;
        if (resumeToken && !err) { resumeToken = null; join(); return; }
        toast(reply?.error || '加入超时，请重试');
        return;
      }
      joined = reply.id;
      resumeToken = reply.resumeToken;
      hints.textContent = 'WASD 移动　 SHIFT 冲刺　 B 慢移　 X 气泡　 Y 复活　 SPACE 签到　 R 重置';
      sendInput();
    });
  }

  function keydown(e, k) {
    if (e.ctrlKey || e.altKey || e.metaKey) return false;
    if (k === 'g') {
      e.preventDefault();
      if (!e.repeat) toggle();
      return true;
    }
    if (el.hidden) return false;
    const movement = ['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'b'].includes(k);
    const action = { shift: 'dash', x: 'emote', y: 'respawn' }[k];
    if (!movement && !action && k !== ' ' && k !== 'r') return false;
    e.preventDefault();
    if (e.repeat || !socket?.connected) return true;
    if (movement) {
      keys.add(k);
      if (!joined) join(); else sendInput();
    } else if (action) {
      if (joined) socket.emit('action', action);
    } else {
      socket.timeout(3000).emit(k === 'r' ? 'wall:reset' : 'wall:simulate', (err, reply) => {
        if (!el.hidden && (err || !reply?.ok)) toast(reply?.error || '操作超时');
      });
    }
    return true;
  }
  addEventListener('keyup', e => { if (keys.delete(e.key.toLowerCase())) sendInput(); });
  addEventListener('blur', () => { keys.clear(); sendInput(); });
  toggleButton.onclick = toggle;
  joinButton.onclick = () => {
    joinButton.blur();
    if (joined) socket.emit('action', 'respawn'); else join();
  };

  // Fit a 16:9 court inside the original glyph grid. Canvas and Three.js
  // coordinates use the same fitted rectangle even on an ultrawide screen.
  function resize() {
    width = Math.min(G.W, G.H * W / H);
    height = width * H / W;
    layer.style.width = width + 'px';
    layer.style.height = height + 'px';
    layer.width = Math.round(width * DPR);
    layer.height = Math.round(height * DPR);
    ctx.setTransform(layer.width / W, 0, 0, layer.height / H, 0, 0);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
  }

  function bossArt(b, x, y, t) {
    const dash = b.state === 'ram_dash';
    const pulse = b.isRedAlert ? .5 + .5 * Math.sin(t * 19) : 0;
    const hold = params.has('hold');
    const phase = hold ? 0 : t * .44;
    const tilt = dash && !hold ? Math.sign(b.toX - b.fromX) : 0;
    const rad = pxToWorld(b.radius * height);
    const units = pxToWorld(height);
    mark.position.set((x - .5) * width / height * units, (.5 - y) * units, 0);
    poseMark(rad, phase, 0, tilt);
    key.position.set(mark.position.x + rad * 1.55 * Math.sin(t), mark.position.y + rad, 2.25);
    const u = compMat.uniforms;
    // Tint the shaded glyphs in display space so specular highlights stay
    // #FF2A3C throughout charge and release, including the extruded edges.
    if (b.isRedAlert) u.uBossTint.value.set(1, 42 / 255, 60 / 255);
    else u.uBossTint.value.set(.84, .94, 1);
    u.uSurface.value = .28 + pulse * .33;
    u.uShock.value.z = -1;
    const shake = hold || reduceMotion.matches ? 0 : Math.max(0, 1 - (t - impactAt) / .18);
    u.uShake.value.set(shake * .18 * Math.sin(t * 86), shake * .09 * Math.cos(t * 72));
    u.uFlash.value = 0;
    u.uTime.value = t;
    for (let i = 0; i < trails.length; i++) {
      const ghost = trails[i];
      ghost.visible = dash;
      if (!dash) continue;
      const offset = Math.min(b.progress, (i + 1) * .11);
      ghost.position.set(mark.position.x - (b.toX - b.fromX) * units * W / H * offset,
        mark.position.y + (b.toY - b.fromY) * units * offset, -.15);
      ghost.rotation.copy(mark.rotation);
      ghost.scale.copy(mark.scale);
    }
  }

  function ring(x, y, r, color, line = 2) {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.strokeStyle = color;
    ctx.lineWidth = line;
    ctx.stroke();
  }

  function warning(b, x, y, t) {
    const red = '#ff2a3c', radius = b.radius * H;
    if (b.isRedAlert) {
      const r = b.ringRadius * H;
      const glow = ctx.createRadialGradient(x, y, radius * .45, x, y, radius * 2);
      glow.addColorStop(0, '#ff2a3c42');
      glow.addColorStop(1, '#ff2a3c00');
      ctx.fillStyle = glow;
      ctx.fillRect(x - radius * 2, y - radius * 2, radius * 4, radius * 4);
      ring(x, y, r, '#ff2a3c44', 12);
      ring(x, y, r, red, 3);
      ctx.setLineDash([3, 11]);
      ring(x, y, radius + 12 + 6 * Math.sin(t * 19), red, 6);
      ctx.setLineDash([]);
    } else if (b.state === 'ram_telegraph') {
      const dx = (b.toX - b.fromX) * W, dy = (b.toY - b.fromY) * H;
      const distance = Math.hypot(dx, dy);
      ctx.save();
      ctx.translate(b.fromX * W, b.fromY * H);
      ctx.rotate(Math.atan2(dy, dx));
      ctx.fillStyle = '#ff2a3c24';
      ctx.beginPath();
      ctx.arc(0, 0, radius, Math.PI / 2, 3 * Math.PI / 2);
      ctx.arc(distance, 0, radius, -Math.PI / 2, Math.PI / 2);
      ctx.fill();
      ctx.setLineDash([20, 12]);
      ctx.lineDashOffset = -t * 90;
      ctx.strokeStyle = red;
      ctx.lineWidth = 3;
      ctx.beginPath();
      for (const edge of [-radius, radius]) {
        ctx.moveTo(0, edge);
        ctx.lineTo(distance, edge);
      }
      ctx.stroke();
      ctx.setLineDash([]);
      ring(distance, 0, radius, red);
      ring(distance, 0, radius * (1 - b.progress) + 10, '#ff8a94');
      ctx.restore();
    } else if (b.state === 'ram_return' && b.progress < .4) {
      ctx.globalAlpha = 1 - b.progress / .4;
      ring(b.toX * W, b.toY * H, radius + 680 * b.progress, '#c5eeff', 5);
      ring(b.toX * W, b.toY * H, radius + 500 * b.progress, '#7dcfff');
      ctx.globalAlpha = 1;
    }
  }

  const shots = ['#9de6ff', '#b4a1ff', '#ff2a3c'].map(color => {
    const sprite = document.createElement('canvas');
    sprite.width = sprite.height = 48;
    const c = sprite.getContext('2d');
    c.shadowBlur = 11;
    c.shadowColor = c.fillStyle = color;
    c.beginPath();
    c.arc(24, 24, 8, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = '#fff';
    c.fillRect(20, 20, 8, 8);
    return sprite;
  });

  function drawPlayers(t, f) {
    const crowded = latest.players.length > 48;
    const size = crowded ? 27 : 36;
    for (const p of latest.players) {
      const [id, px, py, name, lives, invuln, dash, emote, connected] = p;
      if (!lives) continue;
      const prev = previousPlayers.get(id);
      const old = prev?.[4] ? prev : p;
      const x = mix(old[1], px, f) * W, y = mix(old[2], py, f) * H;
      if (arrivals.has(id)) {
        const age = t - arrivals.get(id);
        ctx.globalAlpha = 1 - age;
        ring(x, y, size * (.7 + age * 1.5), '#bdff62', 3);
        ctx.globalAlpha = 1;
      }
      if (dash) {
        for (let i = 1; i < 4; i++) {
          ctx.globalAlpha = .52 - .13 * i;
          drawAvatar(ctx, id, x - (px - old[1]) * W * i * .45, y - (py - old[2]) * H * i * .45, size);
        }
      }
      if (joined === id) ring(x, y, size * .7, '#bdff62', 2);
      ctx.globalAlpha = invuln && Math.floor(t * 14) % 2 ? .35 : 1;
      drawAvatar(ctx, id, x, y, size, Math.floor(t * 7 + id));
      ctx.globalAlpha = 1;
      const label = y - size / 2 - 14;
      ctx.font = crowded ? '600 14px sans-serif' : '600 18px sans-serif';
      ctx.fillStyle = '#000c';
      const nameWidth = Math.min(crowded ? 90 : 136, ctx.measureText(name).width);
      const cx = clamp(x, nameWidth / 2 + 4, W - nameWidth / 2 - 4);
      ctx.fillRect(cx - nameWidth / 2 - 4, label - 10, nameWidth + 8, 21);
      ctx.fillStyle = joined === id ? '#bdff62' : connected ? '#fff' : '#c0ccd9';
      ctx.fillText(name, cx, label, nameWidth + 1);
      ctx.font = crowded ? '14px sans-serif' : '18px sans-serif';
      ctx.fillStyle = '#ff5266';
      ctx.fillText('♥'.repeat(lives), x, y + size / 2 + 13);
      if (emote) {
        ctx.font = 'bold 19px sans-serif';
        const w = ctx.measureText(emote).width + 22;
        ctx.fillStyle = '#effaff';
        ctx.fillRect(x - w / 2, label - 47, w, 29);
        ctx.fillRect(x - 5, label - 18, 10, 5);
        ctx.fillStyle = '#09101c';
        ctx.fillText(emote, x, label - 32);
      }
    }
  }

  function render(t) {
    if (width !== Math.min(G.W, G.H * W / H)) resize();
    ctx.clearRect(0, 0, W, H);
    if (t >= noticeUntil) text(arrival, '');
    for (const [id, start] of arrivals) if (t - start > 1) arrivals.delete(id);
    const b = latest?.boss || idle;
    const last = previous?.boss || b;
    // Interpolate only positions across one 20 Hz interval. Phase changes,
    // warning colors, lives and actions apply as soon as the snapshot arrives.
    const f = latest ? clamp((t - received) * 20, 0, 1) : 1;
    const x = mix(last.x, b.x, f), y = mix(last.y, b.y, f);
    bossArt(b, x, y, t);
    if (!latest) return;
    warning(b, x * W, y * H, t);
    for (let i = 0; i < latest.bullets.length; i++) {
      const bullet = latest.bullets[i];
      const [bx, by, r, kind] = bullet;
      const old = previous?.bullets[i];
      // Swap-removal can replace a pool slot with an unrelated projectile.
      const same = old && old[3] === kind && Math.abs(old[0] - bx) < .02 && Math.abs(old[1] - by) < .035;
      const sx = (same ? mix(old[0], bx, f) : bx) * W;
      const sy = (same ? mix(old[1], by, f) : by) * H;
      const span = r * H * 3;
      // Fade only beyond the playable y interval [.135, .91].
      ctx.globalAlpha = clamp(Math.min((sy / H - .055) / .025, (.96 - sy / H) / .02), 0, 1);
      ctx.drawImage(shots[kind], sx - span, sy - span, span * 2, span * 2);
    }
    ctx.globalAlpha = 1;
    drawPlayers(t, f);
  }

  return { get active() { return !el.hidden; }, get boss() { return latest?.boss || idle; }, render, toggle, keydown };
})();
