// Shared by the controller and the arena. Bake each two-frame pilot into a
// tiny sprite so drawing a crowd takes one blit per player per frame.
(() => {
  const sprites = new Map();
  const helmets = [
    ['.L....', '.ML...', '.MMLLL'],
    ['...HL.', '...M..', '..LMMM'],
    ['......', '..LLL.', '.LMMMM'],
    ['....HL', '....MS', '..LMMM'],
  ];
  const visors = [
    ['LMDDDD', 'SMDHHD', 'SSDDDD'],
    ['.MDDDD', 'LMDDHL', 'SMDLLD'],
    ['LMDDDD', 'SMHLLD', '.SDDDD'],
    ['.MDDDD', 'LSMDHH', 'SSMDDD'],
  ];
  function pilot(id, step) {
    const hue = (id * 137.508 + 48) % 360;
    const colors = {
      H: '#fff', L: `hsl(${hue},100%,79%)`, M: `hsl(${hue},97%,59%)`,
      S: `hsl(${hue + 9},79%,36%)`, D: '#091122',
    };
    const rows = [
      ...helmets[id % 4], '.LMMMM', ...visors[(id + Math.floor(id / 4)) % 4],
      '..SMMM', '.LMMHL', '.MSMMM', '...MS.', '..LLM.',
    ];
    const sprite = document.createElement('canvas');
    sprite.width = sprite.height = 12;
    const pen = sprite.getContext('2d');
    for (let y = 0; y < 12; y++) {
      for (let x = 0; x < 6; x++) {
        const color = colors[rows[y][x]];
        if (!color) continue;
        pen.fillStyle = color;
        pen.fillRect(x, y - (step && y > 9 ? 1 : 0), 1, 1);
        pen.fillRect(11 - x, y - (step && x < 3 && y > 7 ? 1 : 0), 1, 1);
      }
    }
    return sprite;
  }
  window.drawAvatar = (ctx, id, cx, cy, size, frame = 0) => {
    const step = frame & 1;
    const key = id * 2 + step;
    if (!sprites.has(key)) {
      if (sprites.size >= 512) sprites.delete(sprites.keys().next().value);
      sprites.set(key, pilot(id, step));
    }
    const smooth = ctx.imageSmoothingEnabled;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(sprites.get(key), Math.round(cx - size / 2), Math.round(cy - size / 2), size, size);
    ctx.imageSmoothingEnabled = smooth;
  };
})();
