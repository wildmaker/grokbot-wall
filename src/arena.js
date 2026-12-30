// A wall and an optional keyboard player share one socket. The server alone
// owns collisions, lives, cooldowns and the boss timeline.
const arena = (() => {
  const W = 1920, H = 1080;
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const el = $('#arena'), layer = $('#arena-canvas'), ctx = layer.getContext('2d');
  const toggleButton = $('#game-mode'), joinButton = $('#game-join');
  const resetButton = $('#game-reset'), health = $('#boss-health');
  const hpValue = $('#boss-value'), hpPercent = $('#boss-percent'), hpFill = $('#boss-fill');
  const hints = $('#game-keys'), defaultHints = hints.textContent;
  const status = $('#game-status'), arrival = $('#game-arrival');
  const phase = $('#game-phase'), wave = $('#game-wave'), alive = $('#game-alive'), online = $('#game-online');
  const board = $('#game-leaderboard');
  const rankStatus = { alive: '存活', dead: '已淘汰', left: '已离开' };
  const keys = new Set(), arrivals = new Map(), previousPlayers = new Map();
  const idle = { x: .5, y: .46, radius: .34 * .75, state: 'fan', progress: 0 };
  const originalPeak = compMat.uniforms.uMarkPeak.value;
  // Sample the server's shell on the extrusion itself. The same scar then
  // survives a change of view, a charge, or a different wall's glyph density.
  const damage = new Uint8Array(96);
  const shellMap = new THREE.DataTexture(damage, damage.length, 1, THREE.RedFormat);
  shellMap.needsUpdate = true;
  const originalMaterials = mark.material;
  const shellMaterials = originalMaterials.map(original => {
    const material = original.clone();
    material.color.set('#fff');
    material.onBeforeCompile = shader => {
      shader.uniforms.uShell = { value: shellMap };
      shader.vertexShader = 'varying vec2 vLocal;\n' + shader.vertexShader.replace(
        '#include <begin_vertex>', '#include <begin_vertex>\nvLocal = position.xy;');
      shader.fragmentShader = 'varying vec2 vLocal; uniform sampler2D uShell;\n' + shader.fragmentShader.replace(
        '#include <opaque_fragment>', `
        // Distance from the hexagonal rim, with an irregular, cell-sized edge.
        vec2 p = abs(vLocal);
        float rim = max(p.x, dot(p, vec2(0.5, 0.8660254))) / 0.875;
        float sector = fract(atan(-vLocal.y, vLocal.x) / 6.2831853 + 1.0);
        float loss = texture2D(uShell, vec2(sector, 0.5)).r;
        vec2 block = floor(vLocal * vec2(42.0, 28.0));
        float noise = fract(sin(dot(block, vec2(12.9898,78.233))) * 43758.5453);
        float edge = rim + loss + 0.12 * (noise - 0.5);
        if (loss > 0.0 && (edge > 1.0 || loss >= 1.0)) {
          outgoingLight = vec3(0.004, 0.009, 0.016);
        } else if (loss > 0.0 && edge > 0.95) {
          outgoingLight = vec3(1.0, 0.49, 0.08);
        }
        #include <opaque_fragment>
      `);
    };
    return material;
  });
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
  let fireTimer, lastHit = 0, burstIndex = 0, brokenAt = -Infinity, flashUntil = 0;
  const bursts = Array.from({ length: 32 }, () => ({ start: -1 }));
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
    mark.material = active ? shellMaterials : originalMaterials;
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
      clearRound();
      resetButton.disabled = health.hidden = true;
      board.replaceChildren();
      $('#game-card').hidden = true;
      $('#game-qr').removeAttribute('src');
      el.classList.remove('alert');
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
        latest = previous = null;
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
    releaseKeys();
    joining = false;
    resetButton.disabled = joinButton.disabled = true;
    $('#game-card').hidden = true;
    status.textContent = '游戏连接中断 · 正在重连…';
  }

  function clearRound() {
    lastHit = burstIndex = flashUntil = 0;
    brokenAt = impactAt = -Infinity;
    for (const burst of bursts) burst.start = -1;
    damage.fill(0);
    shellMap.needsUpdate = true;
    arrivals.clear();
    arrival.textContent = '';
    releaseKeys();
  }

  function updateBoss(b, old) {
    if (!b.shell || !b.maxHp) return;
    if (!old || b.hp !== old.hp) {
      damage.set(b.shell);
      shellMap.needsUpdate = true;
      const ratio = b.hp / b.maxHp;
      health.hidden = false;
      health.classList.toggle('low', ratio <= .25);
      hpFill.style.transform = 'scaleX(' + ratio + ')';
      text(hpValue, b.hp + ' / ' + b.maxHp);
      const percent = b.hp && b.hp < b.maxHp ? clamp(Math.round(ratio * 1000), 1, 999) / 10 : ratio * 100;
      text(hpPercent, percent + '%');
      // Even under continuous fire, alternate white and the normal fill.
      if (old && b.hp < old.hp && received > flashUntil + .12) flashUntil = received + .085;
    }
    if (b.state === 'defeated') {
      if (old && old.state !== b.state) brokenAt = received;
      stopFire();
    }
  }

  function updateBoard(entries) {
    // Reuse the DOM by rank. Only write when a visible name, second or status changes.
    const count = Math.min(entries.length, 8);
    while (board.childElementCount > count) board.lastElementChild.remove();
    for (let i = 0; i < count; i++) {
      let row = board.children[i];
      if (!row) {
        row = document.createElement('li');
        row.append(document.createElement('span'), document.createElement('b'), document.createElement('small'));
        board.append(row);
      }
      const { name, bestSurvivalMs, status } = entries[i];
      const seconds = Math.floor(bestSurvivalMs / 1000);
      text(row.children[0], name);
      text(row.children[1], pad2(Math.floor(seconds / 60)) + ':' + pad2(seconds % 60));
      if (row.dataset.status !== status) {
        row.dataset.status = status;
        text(row.children[2], rankStatus[status]);
      }
    }
  }

  function snapshot(data) {
    previous = latest?.round === data.round ? latest : null;
    latest = data;
    if (!previous) clearRound();
    resetButton.disabled = false;
    received = nowS();
    updateBoss(data.boss, previous?.boss);
    if (data.leaderboard) updateBoard(data.leaderboard);
    // Consecutive volatile snapshots overlap so a missed packet still shows the hit.
    for (const [id, x, y] of data.playerHits || []) {
      if (id <= lastHit) continue;
      lastHit = id;
      const burst = bursts[burstIndex++ % bursts.length];
      burst.start = received;
      // Contact is on the collision circle. Start debris on the inset hexagon.
      burst.x = mix(x, data.boss.x, .085) * W;
      burst.y = mix(y, data.boss.y, .085) * H;
      burst.seed = id;
    }
    previousPlayers.clear();
    if (previous) for (const p of previous.players) previousPlayers.set(p[0], p);
    const b = data.boss;
    if (previous && previous.boss.state !== b.state && (b.state === 'aoe_fire' || b.state === 'ram_dash')) {
      impactAt = received;
    }
    const ram = b.state.startsWith('ram_');
    el.classList.toggle('alert', b.isRedAlert || b.state === 'ram_telegraph');
    text(phase, b.state === 'defeated' ? '已击破 · 等待重置' : b.isRedAlert ? 'RED ALERT AOE' : ram ? 'CHARGE RAM' : b.state === 'spiral' ? 'SPIRAL' : 'NORMAL');
    text(wave, pad2(data.wave));
    text(online, String(data.online));
    let n = 0;
    for (const p of data.players) {
      if (p[4]) n++;
      if (joined === p[0]) {
        text(joinButton, p[4] ? '试玩中' : '复活 [Y]');
        if (!p[4]) stopFire();
      }
    }
    text(alive, n + '/' + data.players.length);
  }

  function sendInput() {
    if (!joined || !socket?.connected) return;
    const held = (a, b) => Number(keys.has(a) || keys.has(b));
    socket.volatile.emit('input', {
      round: latest?.round,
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
      hints.textContent = 'WASD 移动　 SHIFT 冲刺　 B 慢移　 J 射击（按住连发）　 Y 复活　 SPACE 签到　 R 全局重置';
      sendInput();
    });
  }

  function stopFire() {
    clearInterval(fireTimer);
    fireTimer = null;
  }
  function releaseKeys() {
    keys.clear();
    stopFire();
    sendInput();
  }

  function wallCommand(command) {
    if (!socket?.connected) return;
    socket.timeout(3000).emit(command, (err, reply) => {
      if (!el.hidden && (err || !reply?.ok)) toast(reply?.error || '操作超时');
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
    const action = { shift: 'dash', j: 'fire', y: 'respawn' }[k];
    if (!movement && !action && k !== ' ' && k !== 'r') return false;
    e.preventDefault();
    if (e.repeat || !socket?.connected) return true;
    if (movement) {
      keys.add(k);
      if (!joined) join(); else sendInput();
    } else if (action === 'fire') {
      if (joined && !fireTimer && latest?.boss.state !== 'defeated') {
        const fire = () => socket.emit('action', 'fire', latest?.round);
        fire();
        fireTimer = setInterval(fire, 250);
      }
    } else if (action) {
      if (joined) socket.emit('action', action, latest?.round);
    } else {
      wallCommand(k === 'r' ? 'wall:reset' : 'wall:simulate');
    }
    return true;
  }
  addEventListener('keyup', e => {
    const k = e.key.toLowerCase();
    if (k === 'j') stopFire();
    if (keys.delete(k)) sendInput();
  });
  addEventListener('blur', releaseKeys);
  document.addEventListener('visibilitychange', () => { if (document.hidden) releaseKeys(); });
  toggleButton.onclick = toggle;
  resetButton.onclick = () => {
    resetButton.blur();
    wallCommand('wall:reset');
  };
  joinButton.onclick = () => {
    joinButton.blur();
    if (joined) socket.emit('action', 'respawn', latest?.round); else join();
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
    const tilt = dash ? Math.sign(b.toX - b.fromX) : 0;
    const rad = pxToWorld(b.radius * height);
    const units = pxToWorld(height);
    mark.position.set((x - .5) * width / height * units, (.5 - y) * units, 0);
    poseMark(rad, phase, 0, tilt);
    // Keep the bar just above the mark and clear of the top HUD and standings.
    const left = (Math.min(x, .68) - .5) * width;
    const bottom = (Math.max(.146, y - b.radius - .022) - .5) * height;
    health.style.transform = `translate(-50%, -100%) translate(${left}px, ${bottom}px)`;
    health.classList.toggle('hit', t < flashUntil);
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

  const shots = ['#9de6ff', '#b4a1ff', '#ff2a3c', '#ffcb27'].map((color, i) => {
    const sprite = document.createElement('canvas');
    sprite.width = sprite.height = 48;
    const c = sprite.getContext('2d');
    c.shadowBlur = 11;
    c.shadowColor = c.fillStyle = color;
    if (i === 3) {
      c.translate(24, 24);
      c.rotate(Math.PI / 4);
      c.fillRect(-8, -8, 16, 16);
      c.resetTransform();
    } else {
      c.beginPath();
      c.arc(24, 24, 8, 0, Math.PI * 2);
      c.fill();
    }
    c.fillStyle = '#fff';
    c.fillRect(20, 20, 8, 8);
    return sprite;
  });

  // Cache the glyphs once. A hundred controllers still draw at most 32 × 6 shards.
  const shards = Array.from('#%01+*=@').map((glyph, i) => {
    const tile = document.createElement('canvas');
    tile.width = tile.height = 28;
    const c = tile.getContext('2d');
    c.font = 'bold 22px monospace';
    c.fillStyle = ['#fff', '#ffcd42', '#a9e6ff'][i % 3];
    c.fillText(glyph, 7, 21);
    return tile;
  });
  function drawFire(t, f) {
    const bullets = latest.playerBullets || [];
    for (let i = 0; i < bullets.length; i++) {
      const [x, y] = bullets[i], old = previous?.playerBullets?.[i];
      // At most two 0.04-height steps between normal snapshots. Skip swapped slots.
      const same = old && Math.abs(old[0] - x) < .046 && Math.abs(old[1] - y) < .081;
      const px = (same ? mix(old[0], x, f) : x) * W;
      const py = (same ? mix(old[1], y, f) : y) * H;
      ctx.drawImage(shots[3], px - 24, py - 24);
    }
    const crowded = latest.players.length > 48;
    for (const burst of bursts) {
      const age = (t - burst.start) / .48;
      if (age < 0 || age >= 1) continue;
      const { x, y, seed } = burst;
      ctx.globalAlpha = 1 - age;
      const spread = reduceMotion.matches ? .25 : 1 - (1 - age) ** 2;
      const size = (crowded ? 20 : 28) * (1 - age * .5);
      for (let j = 0; j < (crowded ? 6 : 10); j++) {
        const angle = seed + j * 2.4, r = (48 + (j * 13 + seed) % 62) * spread;
        const dx = Math.cos(angle) * r, dy = Math.sin(angle) * r + 54 * age ** 2;
        ctx.drawImage(shards[(seed + j) % shards.length], x + dx - size / 2, y + dy - size / 2, size, size);
      }
    }
    ctx.globalAlpha = 1;
  }

  function victory(x, y, radius, t) {
    const age = (t - brokenAt) / 1.5;
    if (age < 1 && !reduceMotion.matches) {
      ctx.globalAlpha = 1 - age;
      ring(x, y, radius * (1 + age * 1.6), '#bdff62', 5);
      for (let i = 0; i < 96; i++) {
        const angle = i * 2.4, r = radius * (.6 + age * (1 + i % 7 * .33));
        ctx.drawImage(shards[i % shards.length], x + r * Math.cos(angle), y + r * Math.sin(angle) + age ** 2 * 280);
      }
      ctx.globalAlpha = 1;
    }
    ctx.fillStyle = '#bdff62';
    ctx.font = 'bold 46px monospace';
    ctx.fillText('BOSS 已击破', x, y);
  }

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
    drawFire(t, f);
    drawPlayers(t, f);
    if (b.state === 'defeated') victory(x * W, y * H, b.radius * H, t);
  }

  return { get active() { return !el.hidden; }, get boss() { return latest?.boss || idle; }, render, toggle, keydown };
})();
