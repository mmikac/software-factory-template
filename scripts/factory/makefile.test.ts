// The Makefile installs the factory's packages itself when they are missing or out of date,
// so a fresh clone can start with `make init`. pnpm and the script that runs are faked.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '../..');
const TOOLS = ['bash', 'make', 'sort', 'head', 'touch', 'mkdir'];

/** A fresh clone reduced to what the Makefile needs, with only these tools (and maybe a fake pnpm) on PATH. */
function clone(pnpm: 'works' | 'fails' | 'missing') {
  const dir = mkdtempSync(path.join(tmpdir(), 'makefile-'));
  const bin = path.join(dir, 'bin');
  for (const d of ['bin', 'scripts/check', 'scripts/factory'])
    mkdirSync(path.join(dir, d), { recursive: true });
  for (const f of ['Makefile', 'scripts/check/node-version.sh'])
    copyFileSync(path.join(ROOT, f), path.join(dir, f));
  chmodSync(path.join(dir, 'scripts/check/node-version.sh'), 0o755);
  writeFileSync(path.join(dir, 'package.json'), '{}');
  writeFileSync(path.join(dir, 'pnpm-lock.yaml'), 'lock v1\n');
  writeFileSync(path.join(dir, 'scripts/factory/init.ts'), `console.log('init ran');\n`);
  symlinkSync(process.execPath, path.join(bin, 'node'));
  for (const t of TOOLS) {
    const found = spawnSync('bash', ['-c', `type -P ${t}`], { encoding: 'utf8' }).stdout.trim();
    assert.ok(found, `${t} is needed to run this test`);
    symlinkSync(found, path.join(bin, t));
  }
  if (pnpm !== 'missing') {
    writeFileSync(
      path.join(bin, 'pnpm'),
      `#!/usr/bin/env bash\necho "$*" >> pnpm.log\necho "pnpm output"\n${pnpm === 'fails' ? 'exit 1' : 'mkdir -p node_modules'}\n`,
      { mode: 0o755 },
    );
  }
  const make = (...args: string[]) =>
    spawnSync('make', args, {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { PATH: bin, HOME: dir },
    });
  const installs = () =>
    existsSync(path.join(dir, 'pnpm.log'))
      ? readFileSync(path.join(dir, 'pnpm.log'), 'utf8').trim().split('\n')
      : [];
  return { dir, make, installs };
}

test('make init in a fresh clone installs the packages first, then runs; the next run does not install again', () => {
  const { make, installs } = clone('works');
  const first = make('init');
  assert.equal(first.status, 0, first.stderr);
  assert.equal(first.stdout, 'init ran\n', 'install output must stay out of stdout');
  assert.deepEqual(installs(), ['install --frozen-lockfile']);
  assert.equal(make('init').status, 0);
  assert.equal(installs().length, 1);
});

test('a changed lockfile installs again', () => {
  const { dir, make, installs } = clone('works');
  make('init');
  const later = new Date(Date.now() + 60_000);
  utimesSync(path.join(dir, 'pnpm-lock.yaml'), later, later);
  assert.equal(make('init').status, 0);
  assert.equal(installs().length, 2);
});

test('make install always installs', () => {
  const { make, installs } = clone('works');
  for (let i = 0; i < 2; i++) {
    const r = make('install');
    assert.equal(r.status, 0, r.stderr);
  }
  assert.equal(installs().length, 2);
});

test('a failed install stops the command and is tried again next time', () => {
  const { make, installs } = clone('fails');
  for (const n of [1, 2]) {
    const r = make('init');
    assert.notEqual(r.status, 0);
    assert.doesNotMatch(r.stdout, /init ran/);
    assert.equal(installs().length, n);
  }
});

test('without pnpm it says how to get it', () => {
  const r = clone('missing').make('init');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /corepack enable/);
  assert.doesNotMatch(r.stdout, /init ran/);
});

test("every target that runs the factory's TypeScript depends on the packages", () => {
  const rules = readFileSync(path.join(ROOT, 'Makefile'), 'utf8').matchAll(
    /^([a-z][a-z-]*):([^\n]*)\n((?:(?:\t|ifn?eq|else|endif)[^\n]*\n)*)/gm,
  );
  const missing = [...rules]
    .filter(([, , , recipe]) =>
      /\bnode scripts|\bnode --test|\bnode tools|pnpm exec|(?:claude|scan)\.sh/.test(recipe ?? ''),
    )
    .filter(([, , head]) => !/^[^#]*(?:\$\(DEPS\)|ui-build)/.test(head ?? ''))
    .map(([, name]) => name);
  assert.deepEqual(missing, []);
});
