// Tests for opening scanned profiles as a PR on the factory (scripts/factory/profiles-pr.ts).
// Real git against a local bare "hub origin"; gh is faked.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { openProfilesPr } from './profiles-pr.ts';
import type { Exec } from './workspace.ts';

const git = (cwd: string, ...args: string[]): string => {
  const r = spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

test('opens the scanned profiles as a PR from a new branch, leaving the working copy alone', () => {
  const base = mkdtempSync(path.join(tmpdir(), 'ppr-'));
  const origin = path.join(base, 'origin.git');
  const hub = path.join(base, 'hub');
  mkdirSync(origin);
  git(origin, 'init', '-q', '--bare', '-b', 'main');
  git(base, 'clone', '-q', origin, 'hub');
  writeFileSync(path.join(hub, 'factory.config.yaml'), 'git:\n  branches: { chore: chore/ }\n');
  git(hub, 'add', '.');
  git(hub, 'commit', '-q', '-m', 'init');
  git(hub, 'push', '-q', 'origin', 'main');
  git(hub, 'remote', 'set-head', 'origin', 'main');
  mkdirSync(path.join(hub, '.factory/scan'), { recursive: true });
  writeFileSync(path.join(hub, '.factory/scan/api.yaml'), 'repo: api\napproved: false\ncheck: ["pnpm test"]\n');

  writeFileSync(path.join(hub, '.factory/scan/web.yaml'), 'repo: web\napproved: false\ncheck: ["old"]\n');

  const gh: string[][] = [];
  const exec: Exec = (cmd, args, cwd) => {
    if (cmd === 'gh') {
      gh.push(args);
      return { status: 0, out: 'https://github.com/acme/hub/pull/7' };
    }
    const r = spawnSync(cmd, ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });
    return { status: r.status, out: `${r.stdout}${r.stderr}`.trim() };
  };
  const res = openProfilesPr(hub, ['api'], exec, new Date('2026-12-20T10:00:00Z'));

  assert.ok(res);
  assert.equal(res.branch, 'chore/profiles-20261220t100000');
  assert.equal(res.pr, 'https://github.com/acme/hub/pull/7');
  assert.deepEqual(gh[0].slice(0, 5), ['pr', 'create', '--base', 'main', '--head']);
  assert.match(git(origin, 'show', `${res.branch}:profiles/api.yaml`), /approved: false/);
  assert.equal(git(origin, 'ls-tree', '--name-only', res.branch, 'profiles/'), 'profiles/api.yaml', 'an older scan of another repo stays out');
  assert.equal(git(hub, 'branch', '--show-current'), 'main', 'working copy stays on main');
  assert.equal(existsSync(path.join(hub, 'profiles')), false, 'nothing written into the working copy');
  assert.equal(git(hub, 'worktree', 'list').split('\n').length, 1, 'temporary worktree removed');

  git(origin, 'update-ref', 'refs/heads/main', res.branch);
  assert.equal(openProfilesPr(hub, ['api'], exec, new Date('2026-12-20T11:00:00Z')), undefined, 'the same profiles need no second PR');
  assert.equal(gh.length, 1);
});

test('refuses invalid or missing scans', () => {
  const hub = mkdtempSync(path.join(tmpdir(), 'ppr-'));
  assert.throws(() => openProfilesPr(hub, ['api'], () => ({ status: 0, out: '' })), /no scanned profile of api/);
  mkdirSync(path.join(hub, '.factory/scan'), { recursive: true });
  writeFileSync(path.join(hub, '.factory/scan/api.yaml'), 'repo: web\napproved: false\ncheck: []\n');
  assert.throws(() => openProfilesPr(hub, ['api'], () => ({ status: 0, out: '' })), /expected 'api'/);
});
