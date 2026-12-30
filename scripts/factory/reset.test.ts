// Tests for `make reset` (scripts/factory/reset.ts), with real git repos in temporary folders.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { reset } from './reset.ts';
import { lock } from './store.ts';

const git = (cwd: string, ...args: string[]): void => {
  const r = spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
};

/** A factory that is set up, with one cloned repo and one ticket worktree without changes. */
function factory() {
  const dir = mkdtempSync(path.join(tmpdir(), 'reset-'));
  for (const f of ['project.yaml', '.mcp.json', '.env', 'factory.config.yaml', 'Makefile']) writeFileSync(path.join(dir, f), 'x: [broken is fine\n');
  for (const d of ['profiles', '.factory', 'workspace', 'scripts']) mkdirSync(path.join(dir, d));
  const origin = mkdtempSync(path.join(tmpdir(), 'reset-origin-'));
  git(origin, 'init', '-q', '-b', 'main');
  git(origin, 'commit', '-q', '--allow-empty', '-m', 'init');
  const clone = path.join(dir, 'workspace', 'api');
  git(dir, 'clone', '-q', origin, clone);
  const tree = path.join(dir, 'workspace', '.worktrees', 'SHOP-1', 'api');
  git(clone, 'worktree', 'add', '-q', '-b', 'feature/shop-1', tree, 'origin/main');
  return { dir, clone, tree, left: () => ['project.yaml', '.mcp.json', 'profiles', 'workspace', '.factory', '.env', 'factory.config.yaml', 'Makefile', 'scripts'].filter((f) => existsSync(path.join(dir, f))) };
}
const KEPT = ['.env', 'factory.config.yaml', 'Makefile', 'scripts'];
const yes = async () => true;

test('reset removes what make init and the factory made, and keeps the key and the template', async () => {
  const f = factory();
  const shown: string[][] = [];
  const r = await reset(f.dir, { confirm: async (paths) => (shown.push(paths), true) });
  assert.deepEqual(r.map((p) => path.relative(f.dir, p)), ['project.yaml', '.mcp.json', 'profiles', 'workspace', '.factory']);
  assert.deepEqual(shown, [r], 'people see exactly what goes');
  assert.deepEqual(f.left(), KEPT);
  assert.deepEqual(await reset(f.dir, { confirm: () => assert.fail('nothing to ask about') }), []);
});

test('the key goes only when asked for, and nothing goes without a yes', async () => {
  const f = factory();
  const all = f.left();
  assert.deepEqual(await reset(f.dir, { key: true, confirm: async () => false }), []);
  assert.deepEqual(f.left(), all);
  await reset(f.dir, { key: true, confirm: yes });
  assert.deepEqual(f.left(), KEPT.slice(1));
});

test('work that is only on this laptop stops it, unless forced', async () => {
  const f = factory();
  writeFileSync(path.join(f.tree, 'a.ts'), 'x');
  await assert.rejects(reset(f.dir, { confirm: yes }), /SHOP-1\/api: uncommitted changes/);
  git(f.tree, 'add', '.');
  git(f.tree, 'commit', '-q', '-m', 'work');
  await assert.rejects(reset(f.dir, { confirm: yes }), /api: 1 commit that is not pushed[\s\S]*FORCE=1/);
  // wt-clean keeps the branch, so its commits still count without the worktree.
  git(f.clone, 'worktree', 'remove', f.tree);
  await assert.rejects(reset(f.dir, { confirm: yes }), /not pushed/);
  assert.ok(f.left().includes('project.yaml'));
  await reset(f.dir, { force: true, confirm: yes });
  assert.deepEqual(f.left(), KEPT);
});

test('a clone that git cannot read counts as work', async () => {
  const f = factory();
  writeFileSync(path.join(f.clone, '.git', 'HEAD'), 'garbage');
  await assert.rejects(reset(f.dir, { confirm: yes }), /api: could not check/);
});

test('a running make pick stops it, even when forced', async () => {
  const f = factory();
  lock(f.dir, 'SHOP-1');
  await assert.rejects(reset(f.dir, { force: true, confirm: yes }), /make pick is working on SHOP-1/);
});

test('a workspace outside the factory is left alone', async () => {
  const f = factory();
  const elsewhere = mkdtempSync(path.join(tmpdir(), 'reset-ws-'));
  const before = process.env.FACTORY_WORKSPACE;
  process.env.FACTORY_WORKSPACE = elsewhere;
  try {
    assert.ok(!(await reset(f.dir, { confirm: yes })).includes(elsewhere));
    assert.ok(existsSync(elsewhere));
  } finally {
    if (before === undefined) delete process.env.FACTORY_WORKSPACE;
    else process.env.FACTORY_WORKSPACE = before;
  }
});

test('the command: without a terminal it needs YES=1, and it says what it did', () => {
  const f = factory();
  const root = path.resolve(import.meta.dirname, '../..');
  cpSync(import.meta.dirname, path.join(f.dir, 'scripts', 'factory'), { recursive: true });
  symlinkSync(path.join(root, 'node_modules'), path.join(f.dir, 'node_modules'));
  const run = (...args: string[]) => spawnSync(process.execPath, [path.join(f.dir, 'scripts/factory/reset.ts'), ...args], { cwd: f.dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const asked = run();
  assert.equal(asked.status, 1);
  assert.match(asked.stderr, /YES=1/);
  assert.ok(f.left().includes('project.yaml'));
  const done = run('--yes');
  assert.equal(done.status, 0, done.stderr);
  assert.match(done.stdout, /project\.yaml\n[\s\S]*workspace\n[\s\S]*still in \.env[\s\S]*make init/);
  assert.deepEqual(f.left(), KEPT);
  assert.match(run('--yes').stdout, /Nothing deleted/);
});
