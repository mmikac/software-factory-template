// Tests for make factory-update (scripts/factory/update.ts), with real git repos
// standing in for the template and a factory; make and pnpm are faked.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { factoryUpdate, type Exec } from './update.ts';

const ID = ['-c', 'user.email=t@example.com', '-c', 'user.name=t'];
const git = (cwd: string, ...args: string[]): string => {
  const r = spawnSync('git', [...ID, ...args], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const write = (dir: string, file: string, text: string) => {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), text);
};

/** git runs for real (with an identity); make and pnpm are recorded and succeed unless told. */
function exec(calls: string[], failMake = false): Exec {
  return (cmd, args, cwd) => {
    if (cmd === 'git') {
      const r = spawnSync('git', [...ID, ...args], { cwd, encoding: 'utf8' });
      return { status: r.status, out: `${r.stdout}${r.stderr}`.trim() };
    }
    calls.push(`${cmd} ${args.join(' ')}`);
    return { status: cmd === 'make' && failMake ? 2 : 0, out: failMake ? 'lint failed' : '' };
  };
}

/** A template repo with a few files, and a factory cloned from it with its own project files. */
function setup(): { template: string; factory: string } {
  const base = mkdtempSync(path.join(tmpdir(), 'update-'));
  const template = path.join(base, 'template');
  mkdirSync(template);
  git(template, 'init', '-q', '-b', 'main');
  write(template, 'CLAUDE.md', 'rules v1\n');
  write(template, 'factory.config.yaml', 'git:\n  branches: { chore: chore/ }\n');
  write(template, 'pnpm-lock.yaml', 'lock v1\n');
  git(template, 'add', '.');
  git(template, 'commit', '-q', '-m', 'template v1');
  const factory = path.join(base, 'factory');
  git(base, 'clone', '-q', template, 'factory');
  git(factory, 'remote', 'rename', 'origin', 'template');
  write(factory, 'project.yaml', 'name: shop\ntracker: linear\nrepos: []\n');
  write(factory, '.mcp.json', '{"mcpServers":{}}\n');
  write(factory, 'profiles/api.yaml', 'repo: api\napproved: true\ncheck: [x]\n');
  git(factory, 'add', '.');
  git(factory, 'commit', '-q', '-m', 'factory setup');
  return { template, factory };
}

test('merges new template commits on a new branch, keeps the factory files, and runs make check', () => {
  const { template, factory } = setup();
  write(template, 'CLAUDE.md', 'rules v2\n');
  write(template, 'pnpm-lock.yaml', 'lock v2\n');
  git(template, 'commit', '-qam', 'template v2');
  const calls: string[] = [];
  const r = factoryUpdate(factory, { exec: exec(calls), now: new Date('2026-12-22T10:00:00Z') });
  assert.equal(r.status, 'merged', r.message);
  assert.equal(r.branch, 'chore/template-update-20261222t100000');
  assert.equal(git(factory, 'branch', '--show-current'), r.branch);
  assert.equal(readFileSync(path.join(factory, 'CLAUDE.md'), 'utf8'), 'rules v2\n');
  assert.equal(readFileSync(path.join(factory, 'project.yaml'), 'utf8'), 'name: shop\ntracker: linear\nrepos: []\n');
  assert.deepEqual(calls, ['pnpm install --frozen-lockfile', 'make check'], 'lockfile changed: install, then check');
  assert.equal(git(factory, 'rev-parse', '--abbrev-ref', 'main'), 'main', 'main untouched');
  assert.notEqual(git(factory, 'rev-parse', 'main'), git(factory, 'rev-parse', 'HEAD'));
  assert.equal(factoryUpdate(factory, { exec: exec([]) }).status, 'up-to-date');
});

test('a template that ships a factory-owned file never overwrites this factory\'s', () => {
  const { template, factory } = setup();
  write(template, 'project.yaml', 'name: template-example\n');
  write(template, 'profiles/web.yaml', 'repo: web\n');
  git(template, 'add', '.');
  git(template, 'commit', '-qm', 'template ships an example project');
  const r = factoryUpdate(factory, { exec: exec([]), check: false });
  assert.equal(r.status, 'merged', r.message);
  assert.deepEqual(r.kept?.sort(), ['profiles', 'project.yaml']);
  assert.equal(readFileSync(path.join(factory, 'project.yaml'), 'utf8'), 'name: shop\ntracker: linear\nrepos: []\n');
  assert.equal(existsSync(path.join(factory, 'profiles/web.yaml')), false);
  assert.equal(git(factory, 'status', '--porcelain'), '');
});

test('a factory made from "Use this template" (no shared history) is merged, the template winning differences', () => {
  const { template } = setup();
  const factory = mkdtempSync(path.join(tmpdir(), 'update-copy-'));
  git(factory, 'init', '-q', '-b', 'main');
  write(factory, 'CLAUDE.md', 'rules v1\n');
  write(factory, 'factory.config.yaml', 'git:\n  branches: { chore: chore/ }\n');
  write(factory, 'project.yaml', 'name: shop\n');
  git(factory, 'add', '.');
  git(factory, 'commit', '-q', '-m', 'initial commit from template');
  write(template, 'CLAUDE.md', 'rules v2\n');
  git(template, 'commit', '-qam', 'template v2');
  const r = factoryUpdate(factory, { template, exec: exec([]), check: false });
  assert.equal(r.status, 'merged', r.message);
  assert.equal(r.unrelated, true);
  assert.equal(readFileSync(path.join(factory, 'CLAUDE.md'), 'utf8'), 'rules v2\n');
  assert.equal(readFileSync(path.join(factory, 'project.yaml'), 'utf8'), 'name: shop\n');
  assert.equal(git(factory, 'remote', 'get-url', 'template'), template);
});

test('a conflicting local change stops with the conflicts listed, on the update branch', () => {
  const { template, factory } = setup();
  write(template, 'CLAUDE.md', 'rules v2\n');
  git(template, 'commit', '-qam', 'template v2');
  write(factory, 'CLAUDE.md', 'our own rules\n');
  git(factory, 'commit', '-qam', 'local rules');
  const r = factoryUpdate(factory, { exec: exec([]) });
  assert.equal(r.status, 'conflicts');
  assert.deepEqual(r.conflicts, ['CLAUDE.md']);
  assert.match(r.message, /git merge --abort/);
});

test('refuses a dirty tree, a missing template remote and odd input; reports a failing check', () => {
  const { template, factory } = setup();
  write(factory, 'notes.md', 'wip\n');
  assert.throws(() => factoryUpdate(factory, { exec: exec([]) }), /commit or stash/);
  git(factory, 'add', '.');
  git(factory, 'commit', '-qm', 'notes');
  git(factory, 'remote', 'remove', 'template');
  assert.throws(() => factoryUpdate(factory, { exec: exec([]) }), /TEMPLATE=/);
  assert.throws(() => factoryUpdate(factory, { template: 'not a url', exec: exec([]) }), /not a git URL/);
  assert.throws(() => factoryUpdate(factory, { template, branch: 'main; rm -rf /', exec: exec([]) }), /not a branch name/);
  write(template, 'CLAUDE.md', 'rules v2\n');
  git(template, 'commit', '-qam', 'template v2');
  const r = factoryUpdate(factory, { template, exec: exec([], true) });
  assert.equal(r.status, 'check-failed');
  assert.match(r.message, /lint failed/);
});
