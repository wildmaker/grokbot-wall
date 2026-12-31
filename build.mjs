// Only the desk's index.html can embed referral codes.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const noCodes = process.argv.includes('--no-codes');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');

function script(file) {
  const js = read(file)
    .replace(/^console\.warn\('Scripts "build\/three\.js"[^']*'\)/, 'void 0')
    .replace(/<\/script/gi, '<\\/script')
    .replace(/^\/\/# sourceMappingURL=.*$/gm, '');
  return `<script>\n${js}\n</script>`;
}

function write(name, html) {
  fs.writeFileSync(path.join(ROOT, `dist/${name}.html`), html);
  console.log(`built dist/${name}.html (${(html.length / 1024).toFixed(0)} KB)${noCodes || name !== 'index' ? ' without codes' : ''}`);
}

fs.mkdirSync(path.join(ROOT, 'dist'), { recursive: true });
for (const name of ['index', 'play']) {
  let html = read(`src/${name}.html`);
  for (const asset of ['logo-mark', 'wordmark']) {
    html = html.replaceAll(`<!--@${asset}-->`, () => read(`assets/brand/grok-build-${asset}-white.svg`));
  }
  html = html.replace(/<!--@sponsor:([a-z0-9.-]+)-->/g, (_, file) => {
    const bytes = fs.readFileSync(path.join(ROOT, 'assets/sponsors', file));
    return `data:image/png;base64,${bytes.toString('base64')}`;
  });
  html = html.replace('<!--SOCKET_IO-->', () => script('node_modules/socket.io/client-dist/socket.io.min.js'))
    .replace('<!--AVATAR-->', () => script('src/avatar.js'))
    .replace(/<script src="([^"]+)" data-inline><\/script>/g, (_, src) => script('src/' + src));
  if (name === 'index') {
    const wall = codes => html.replace('/*@codes*/null', () => JSON.stringify(codes).replaceAll('<', '\\u003c'));
    const empty = wall({ A: [], B: [] });
    write('game', empty);
    const codesFile = fs.existsSync(path.join(ROOT, 'data/codes.json')) ? 'data/codes.json' : 'data/codes.example.json';
    html = noCodes ? empty : wall(JSON.parse(read(codesFile)));
  }
  write(name, html);
}
