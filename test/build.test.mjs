import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('a normal desk build keeps referral codes out of both LAN pages', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'wall-build-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  copyFileSync(new URL('../build.mjs', import.meta.url), join(cwd, 'build.mjs'));
  for (const dir of ['assets', 'src', 'node_modules']) {
    symlinkSync(new URL('../' + dir, import.meta.url), join(cwd, dir), 'dir');
  }
  mkdirSync(join(cwd, 'data'));
  writeFileSync(join(cwd, 'data/codes.json'), JSON.stringify({ A: [{ code: 'desk-only-test-code' }], B: [] }));
  const page = name => readFileSync(join(cwd, 'dist', name + '.html'), 'utf8');
  execFileSync(process.execPath, ['build.mjs'], { cwd });
  assert.match(page('index'), /desk-only-test-code/);
  assert.doesNotMatch(page('play'), /desk-only-test-code/);
  assert.doesNotMatch(page('game'), /desk-only-test-code/);
  execFileSync(process.execPath, ['build.mjs', '--no-codes'], { cwd });
  assert.doesNotMatch(page('index'), /desk-only-test-code/);
  assert.ok(page('game') === page('index'));
});
