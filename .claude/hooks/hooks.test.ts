// Self-test for the Claude Code hooks. Run with `make test` (part of `make check`).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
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
  'node scripts/factory/budget.ts reset ENG-1',
  'rm -f .factory/budget/ENG-1.json',
  'echo {} > .factory/budget/ENG-1.json',
  'scripts/factory/with-env.sh env',
  'bash scripts/factory/with-env.sh printenv LINEAR_API_KEY',
  'make claude',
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

test('a session for one project never reaches another project', () => {
  const ws = mkdtempSync(path.join(tmpdir(), 'guard-ws-'));
  const asShop = (input: Record<string, unknown>): number | null =>
    spawnSync('node', [guard], {
      input: JSON.stringify({ cwd: repo, ...input }),
      env: { ...process.env, CLAUDE_PROJECT_DIR: repo, FACTORY_PROJECT: 'shop', FACTORY_WORKSPACE: ws },
      encoding: 'utf8',
    }).status;
  const read = (file_path: string) => asShop({ tool_name: 'Read', tool_input: { file_path } });
  assert.equal(read(path.join(repo, 'projects/crm/project.yaml')), 2, 'other project config');
  assert.equal(read(path.join(ws, 'crm/api/src/a.ts')), 2, 'other project code');
  assert.equal(asShop({ tool_name: 'Grep', tool_input: { pattern: 'x', path: path.join(ws, 'crm') } }), 2, 'grep into other project');
  assert.equal(asShop({ tool_name: 'Bash', tool_input: { command: 'cat projects/crm/project.yaml' } }), 2, 'shell into other project');
  assert.equal(asShop({ tool_name: 'Bash', tool_input: { command: `ls ${ws}/crm` } }), 2, 'shell into other workspace');
  assert.equal(read(path.join(repo, 'projects/shop/project.yaml')), 0, 'own project config');
  assert.equal(read(path.join(ws, 'shop/api/src/a.ts')), 0, 'own project code');
  assert.equal(read(path.join(repo, 'CLAUDE.md')), 0, 'hub files');
  assert.equal(asShop({ tool_name: 'Bash', tool_input: { command: 'cat projects/shop/project.yaml' } }), 0, 'shell in own project');
  assert.equal(bash('cat projects/crm/project.yaml').code, 0, 'no project set: hub session');
});

test('a project session edits only its ticket worktrees, never the clones', () => {
  const ws = mkdtempSync(path.join(tmpdir(), 'guard-ws-'));
  const asShop = (input: Record<string, unknown>): number | null =>
    spawnSync('node', [guard], {
      input: JSON.stringify({ cwd: repo, ...input }),
      env: { ...process.env, CLAUDE_PROJECT_DIR: repo, FACTORY_PROJECT: 'shop', FACTORY_WORKSPACE: ws },
      encoding: 'utf8',
    }).status;
  const edit = (file_path: string) => asShop({ tool_name: 'Edit', tool_input: { file_path } });
  const rm = (command: string) => asShop({ tool_name: 'Bash', tool_input: { command } });
  assert.equal(edit(path.join(ws, 'shop/.worktrees/SHOP-1/api/src/a.ts')), 0, 'ticket worktree');
  assert.equal(edit(path.join(ws, 'shop/api/src/a.ts')), 2, 'clone is read-only');
  assert.equal(edit(path.join(ws, 'shop/.worktrees/SHOP-1/ticket.json')), 0, 'ticket folder file is inside .worktrees');
  assert.equal(edit('/etc/hosts'), 2, 'outside');
  assert.equal(rm(`rm -rf ${ws}/shop/.worktrees/SHOP-1/api/dist`), 0, 'build output inside a worktree');
  assert.equal(rm(`rm -rf ${ws}/shop/.worktrees/SHOP-1/api`), 2, 'the worktree itself');
  assert.equal(rm(`rm -rf ${ws}/shop/api/dist`), 2, 'inside a clone');
});

test('agents may not start Claude for a project', () => {
  for (const c of ['make claude P=shop', 'make pick T=SHOP-1', 'scripts/factory/claude.sh shop', 'bash scripts/factory/pick.sh SHOP-1']) {
    assert.equal(bash(c).code, 2, c);
  }
});

test('keeps read-only agents read-only', () => {
  for (const agent of ['triage', 'advisor', 'reviewer', 'compliance', 'scout']) {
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

test('repo root resolves for the real hooks', () => {
  assert.ok(root.length > 0);
});

// ---- Agent log hook (dashboard data) ------------------------------------------
const agentLog = path.join(here, 'agent-log.ts');

test('agent-log appends subagent events with the ticket, and never blocks', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-log-'));
  spawnSync('git', ['init', '-q'], { cwd: dir });
  mkdirSync(path.join(dir, '.factory'), { recursive: true });
  writeFileSync(path.join(dir, '.factory', 'worktree.env'), 'WT_ID=ENG-7\n');
  const send = (input: unknown, extra: Record<string, string> = {}) =>
    spawnSync('node', [agentLog], {
      input: typeof input === 'string' ? input : JSON.stringify(input),
      env: { ...process.env, CLAUDE_PROJECT_DIR: dir, FACTORY_PROJECT: '', FACTORY_TICKET: '', ...extra },
      encoding: 'utf8',
    });
  assert.equal(send({ hook_event_name: 'SubagentStart', agent_type: 'coder', agent_id: 'a1', session_id: 's1' }).status, 0);
  assert.equal(send({ hook_event_name: 'SubagentStop', agent_type: 'coder', agent_id: 'a1', session_id: 's1', agent_transcript_path: '/t.jsonl' }).status, 0);
  assert.equal(send('not json').status, 0, 'bad input still exits 0');
  const lines = readFileSync(path.join(dir, '.factory', 'agents.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
  assert.equal(lines.length, 2);
  assert.deepEqual([lines[0].event, lines[0].agent_type, lines[0].ticket], ['SubagentStart', 'coder', 'ENG-7']);
  assert.equal(lines[1].transcript, '/t.jsonl');
  assert.equal(lines[0].project, null);
  send({ hook_event_name: 'SubagentStart', agent_type: 'advisor', agent_id: 'a2' }, { FACTORY_PROJECT: 'shop', FACTORY_TICKET: 'shop-3' });
  const last = JSON.parse(readFileSync(path.join(dir, '.factory', 'agents.jsonl'), 'utf8').trim().split('\n').pop() ?? '{}') as Record<string, unknown>;
  assert.deepEqual([last.project, last.ticket], ['shop', 'SHOP-3']);
});
