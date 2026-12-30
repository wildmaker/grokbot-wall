// Produce two standalone pages. Only the wall can embed referral codes.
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

let embedded = { A: [], B: [] };
if (!noCodes) {
  const codesFile = fs.existsSync(path.join(ROOT, 'data/codes.json')) ? 'data/codes.json' : 'data/codes.example.json';
  embedded = JSON.parse(read(codesFile));
}

fs.mkdirSync(path.join(ROOT, 'dist'), { recursive: true });
for (const name of ['index', 'play']) {
  let html = read(`src/${name}.html`);
  for (const asset of ['logo-mark', 'wordmark']) {
    html = html.replaceAll(`<!--@${asset}-->`, () => read(`assets/brand/grok-build-${asset}-white.svg`));
  }
  html = html.replace('<!--SOCKET_IO-->', () => script('node_modules/socket.io/client-dist/socket.io.min.js'))
    .replace('<!--AVATAR-->', () => script('src/avatar.js'))
    .replace(/<script src="([^"]+)" data-inline><\/script>/g, (_, src) => script('src/' + src));
  if (name === 'index') {
    if (noCodes) html = html.replace('<head>', '<head>\n<!--public-game-wall-->');
    html = html.replace('/*@codes*/null', () => JSON.stringify(embedded).replaceAll('<', '\\u003c'));
  }
  fs.writeFileSync(path.join(ROOT, `dist/${name}.html`), html);
  console.log(`built dist/${name}.html (${(html.length / 1024).toFixed(0)} KB)${noCodes || name === 'play' ? ' without codes' : ''}`);
}
