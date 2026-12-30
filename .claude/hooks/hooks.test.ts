// Self-test for the Claude Code hooks. Run with `make test` (part of `make check`).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const guard = path.join(here, 'guard.ts');

// A throwaway git repo on a feature branch, so "current branch" checks are deterministic.
const repo = mkdtempSync(path.join(tmpdir(), 'guard-test-'));
const git = (...args: string[]) => spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
git('init', '-q', '-b', 'main');
git('-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init');
git('switch', '-q', '-c', 'claude/eng-1');

interface Result {
  code: number | null;
  stderr: string;
}

function run(input: Record<string, unknown>, cwd: string = repo): Result {
  const res = spawnSync('node', [guard], {
    input: JSON.stringify({ cwd, ...input }),
    env: { ...process.env, CLAUDE_PROJECT_DIR: cwd },
    encoding: 'utf8',
  });
  return { code: res.status, stderr: res.stderr };
}
const bash = (command: string, extra: Record<string, unknown> = {}): Result => run({ tool_name: 'Bash', tool_input: { command }, ...extra });

const blocked = [
  'git push origin main',
  'git push origin HEAD:main',
  'git push origin feature:refs/heads/main',
  'git push --force origin claude/eng-1',
  'git push -f',
  'git push --force-with-lease origin claude/eng-1',
  'git push origin +claude/eng-1',
  'git push origin :claude/eng-1',
  'cd /tmp && git push origin master',
  'gh pr merge 12 --squash',
  'gh api -X PUT repos/o/r/pulls/12/merge',
  'rm -rf /',
  'rm -rf ~/projects',
  'rm -rf ../other-worktree',
  'rm -rf .git',
  'docker system prune -af',
  'docker volume rm foo',
  'docker compose -p other down -v',
  'docker compose down -v',
  'docker ps',
  'docker compose up -d',
  'make deploy-prod',
  'cat .env',
  'FOO=1 sudo git push origin main',
  'make budget-reset T=ENG-1',
  'curl -X POST -H "X-Factory-Token: abc" http://localhost:4310/api/run/ENG-1/start',
  'node scripts/factory/budget.ts reset ENG-1',
  'rm -f .factory/factory.db',
  'sqlite3 .factory/factory.db "DELETE FROM budgets"',
  'node scripts/factory/workflow.ts ENG-1',
  'node --no-warnings ./scripts/factory/workflow.ts',
  './scripts/factory/workflow.ts ENG-1',
  'make claude',
  'make reset',
  'make reset YES=1 FORCE=1',
  'make -s reset',
  'node scripts/factory/reset.ts --yes',
  'make pick T=ENG-1',
];
for (const command of blocked) {
  test(`blocks: ${command}`, () => {
    const { code, stderr } = bash(command);
    assert.equal(code, 2, `expected block, stderr: ${stderr}`);
    assert.match(stderr, /Blocked by/);
  });
}

const allowed = [
  'git push -u origin claude/eng-1',
  'git push origin HEAD',
  'git status && git diff',
  'make check',
  'rm -rf dist coverage',
  'pnpm exec eslint .',
  'gh pr create --fill',
  'cat .env.example',
  'grep -n pick scripts/factory/workflow.ts',
  'node scripts/factory/budget.ts check ENG-1',
  'node scripts/factory/budget.ts fix-round ENG-1 --reason lint',
  'make budget T=ENG-1',
];
for (const command of allowed) {
  test(`allows: ${command}`, () => {
    const { code, stderr } = bash(command);
    assert.equal(code, 0, stderr);
  });
}

test('blocks a bare git push from main', () => {
  git('switch', '-q', 'main');
  try {
    assert.equal(bash('git push').code, 2);
    assert.equal(bash('git push origin HEAD').code, 2);
  } finally {
    git('switch', '-q', 'claude/eng-1');
  }
});

test('blocks edits outside the worktree and to .env', () => {
  assert.equal(run({ tool_name: 'Write', tool_input: { file_path: '/etc/passwd' } }).code, 2);
  assert.equal(run({ tool_name: 'Edit', tool_input: { file_path: path.join(repo, '.env') } }).code, 2);
  assert.equal(run({ tool_name: 'Read', tool_input: { file_path: path.join(repo, '.env') } }).code, 2);
  assert.equal(run({ tool_name: 'Edit', tool_input: { file_path: path.join(repo, 'src/a.ts') } }).code, 0);
});

test('edits go to the factory or a ticket worktree, never the clones in workspace/', () => {
  const ws = mkdtempSync(path.join(tmpdir(), 'guard-ws-'));
  const call = (input: Record<string, unknown>): number | null =>
    spawnSync('node', [guard], {
      input: JSON.stringify({ cwd: repo, ...input }),
      env: { ...process.env, CLAUDE_PROJECT_DIR: repo, FACTORY_WORKSPACE: ws },
      encoding: 'utf8',
    }).status;
  const edit = (file_path: string) => call({ tool_name: 'Edit', tool_input: { file_path } });
  const sh = (command: string) => call({ tool_name: 'Bash', tool_input: { command } });
  assert.equal(edit(path.join(ws, '.worktrees/SHOP-1/api/src/a.ts')), 0, 'ticket worktree');
  assert.equal(edit(path.join(ws, '.worktrees/SHOP-1/ticket.json')), 2, 'the ticket folder itself is not a repo');
  assert.equal(edit(path.join(ws, 'api/src/a.ts')), 2, 'clone is read-only');
  assert.equal(edit(path.join(repo, 'profiles/api.yaml')), 0, 'factory files');
  assert.equal(edit('/etc/hosts'), 2, 'outside');
  assert.equal(call({ tool_name: 'Read', tool_input: { file_path: path.join(ws, 'api/src/a.ts') } }), 0, 'reading a clone is fine');
  assert.equal(sh(`rm -rf ${ws}/.worktrees/SHOP-1/api/dist`), 0, 'build output inside a worktree');
  assert.equal(sh(`rm -rf ${ws}/.worktrees/SHOP-1/api`), 2, 'the worktree itself');
  assert.equal(sh(`rm -rf ${ws}/api/dist`), 2, 'inside a clone');
});

test('the default workspace is workspace/ inside the factory, and its clones are read-only', () => {
  const edit = (file_path: string) =>
    spawnSync('node', [guard], {
      input: JSON.stringify({ cwd: repo, tool_name: 'Write', tool_input: { file_path } }),
      env: { ...process.env, CLAUDE_PROJECT_DIR: repo, FACTORY_WORKSPACE: '' },
      encoding: 'utf8',
    }).status;
  assert.equal(edit(path.join(repo, 'workspace/api/a.ts')), 2);
  assert.equal(edit(path.join(repo, 'workspace/.worktrees/SHOP-1/api/a.ts')), 0);
});

test('agents may not start Claude sessions', () => {
  for (const c of ['make claude', 'make pick T=SHOP-1', 'make scan', 'scripts/factory/claude.sh', 'node scripts/factory/scan.ts', 'node scripts/factory/workflow.ts']) {
    assert.equal(bash(c).code, 2, c);
  }
});

test('in a workflow run the factory itself pushes and opens PRs, not the agent', () => {
  const call = (command: string) => spawnSync('node', [guard], { input: JSON.stringify({ cwd: repo, tool_name: 'Bash', tool_input: { command }, agent_type: 'coder' }), env: { ...process.env, CLAUDE_PROJECT_DIR: repo, FACTORY_RUN: '1' }, encoding: 'utf8' }).status;
  for (const c of ['git push -u origin claude/eng-1', 'gh pr create --fill', 'gh api repos/o/r/issues -f title=x']) assert.equal(call(c), 2, c);
  for (const c of ['git commit -m x', 'gh pr view 1']) assert.equal(call(c), 0, c);
});

test('keeps read-only agents read-only', () => {
  for (const agent of ['advisor', 'reviewer', 'compliance', 'scout']) {
    const as = { agent_type: agent };
    assert.equal(bash('git commit -m x', as).code, 2, agent);
    assert.equal(bash('make wt T=ENG-1', as).code, 2, agent);
    assert.equal(bash('touch x', as).code, 2, agent);
    assert.equal(bash('gh pr create --fill', as).code, 2, agent);
    assert.equal(run({ tool_name: 'Write', tool_input: { file_path: path.join(repo, 'a') }, ...as }).code, 2, agent);
    assert.equal(bash('git diff main...HEAD', as).code, 0, agent);
    assert.equal(bash('make test', as).code, 0, agent);
    assert.equal(bash('make security T=ENG-1', as).code, 0, agent);
  }
  assert.equal(bash('git commit -m x', { agent_type: 'coder' }).code, 0);
});

// ---- Stop hook ---------------------------------------------------------------
const stopHook = path.join(here, 'stop-check.sh');

function stopRepo(makefile: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'stop-test-'));
  writeFileSync(path.join(dir, 'Makefile'), makefile);
  writeFileSync(path.join(dir, 'factory.config.yaml'), 'budgets:\n  max_fix_rounds: 2\n');
  return dir;
}
const stop = (dir: string, input: Record<string, unknown>) =>
  spawnSync('bash', [stopHook], {
    input: JSON.stringify(input),
    env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
    encoding: 'utf8',
  });

test('stop hook allows the stop when make check passes', () => {
  const dir = stopRepo('check:\n\t@true\n');
  assert.equal(stop(dir, { session_id: 's1', stop_hook_active: false }).status, 0);
});

test('stop hook leaves the checks of a workflow run to the workflow', () => {
  const dir = stopRepo('check:\n\t@echo should-not-run; exit 1\n');
  const r = spawnSync('bash', [stopHook], { input: JSON.stringify({ session_id: 'ro', stop_hook_active: false }), env: { ...process.env, CLAUDE_PROJECT_DIR: dir, FACTORY_RUN: '1' }, encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.doesNotMatch(r.stderr, /should-not-run/);
});

test('stop hook blocks with exit 2 when make check fails, then gives up after max_fix_rounds', () => {
  const dir = stopRepo('check:\n\t@echo boom; exit 1\n');
  const first = stop(dir, { session_id: 's2', stop_hook_active: false });
  assert.equal(first.status, 2);
  assert.match(first.stderr, /boom/);
  assert.equal(stop(dir, { session_id: 's2', stop_hook_active: true }).status, 2);
  const third = stop(dir, { session_id: 's2', stop_hook_active: true });
  assert.equal(third.status, 0);
  assert.match(third.stderr, /circuit-breaker/);
});

test('stop hook in a factory checks the ticket worktrees, and make check only when the factory itself changed', () => {
  const dir = stopRepo('check:\n\t@echo factory-check-failed; exit 1\n');
  writeFileSync(path.join(dir, 'project.yaml'), 'name: shop\ntracker: linear\nkeys: [SHOP]\nrepos: []\n');
  symlinkSync(path.join(root, 'scripts'), path.join(dir, 'scripts'));
  symlinkSync(path.join(root, 'node_modules'), path.join(dir, 'node_modules'));
  spawnSync('git', ['init', '-q'], { cwd: dir });
  writeFileSync(path.join(dir, '.gitignore'), 'scripts\nnode_modules\nworkspace/\n.factory/\n');
  spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', 'add', '.'], { cwd: dir });
  spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-qm', 'init'], { cwd: dir });
  const clean = stop(dir, { session_id: 'f1', stop_hook_active: false });
  assert.equal(clean.status, 0, `no ticket work and no factory change: ${clean.stderr}`);
  writeFileSync(path.join(dir, 'notes.md'), 'changed\n');
  const changed = stop(dir, { session_id: 'f2', stop_hook_active: false });
  assert.equal(changed.status, 2);
  assert.match(changed.stderr, /factory-check-failed/);
});

test('repo root resolves for the real hooks', () => {
  assert.ok(root.length > 0);
});
