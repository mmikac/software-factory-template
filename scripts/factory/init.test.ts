// Tests for `make init` (scripts/factory/init.ts). Run with `make test-hooks`.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { DEFAULTS, applyConfig, enableGraphDb, installIntoExisting, removeExample, type Answers } from './init.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p: string): string => readFileSync(p, 'utf8');
const tmp = (name: string): string => mkdtempSync(path.join(tmpdir(), `init-${name}-`));

interface Compose {
  services: Record<string, unknown>;
  volumes: Record<string, unknown>;
}

test('applyConfig writes the answers and keeps comments', () => {
  const a: Answers = { ...DEFAULTS, linearTeam: 'APP', maxFixRounds: 5, branchPrefix: 'bot/', graphDb: 'neo4j', codeOnlyInActiveSprint: false };
  const out = applyConfig(read(path.join(root, 'factory.config.yaml')), a);
  const cfg = parse(out) as Record<string, Record<string, unknown>>;
  assert.equal(cfg.linear.team, 'APP');
  assert.equal(cfg.budgets.max_fix_rounds, 5);
  assert.equal(cfg.git.branch_prefix, 'bot/');
  assert.equal(cfg.app.graph_db, 'neo4j');
  assert.equal(cfg.scope.code_only_in_active_sprint, false);
  assert.match(out, /# Software factory configuration/, 'header comment kept');
});

test('applyConfig switches to jira', () => {
  const out = applyConfig(read(path.join(root, 'factory.config.yaml')), { ...DEFAULTS, tracker: 'jira', jiraSite: 'acme.atlassian.net', jiraProject: 'OPS' });
  const cfg = parse(out) as { tracker: string; jira: { site: string; project: string } };
  assert.equal(cfg.tracker, 'jira');
  assert.deepEqual(cfg.jira, { site: 'acme.atlassian.net', project: 'OPS' });
});

test('enableGraphDb uncomments exactly one option and the volume', () => {
  const compose = read(path.join(root, 'docker-compose.yml'));
  assert.equal(enableGraphDb(compose, 'none'), compose);
  for (const db of ['neo4j', 'memgraph'] as const) {
    const c = parse(enableGraphDb(compose, db)) as Compose;
    const other = db === 'neo4j' ? 'memgraph' : 'neo4j';
    assert.ok(c.services[db], `${db} enabled`);
    assert.ok(!c.services[other], `${other} still disabled`);
    assert.ok('graphdb-data' in c.volumes);
    assert.ok(c.services.postgres && c.services.hasura, 'other services untouched');
  }
});

test('removeExample removes the notes module everywhere and unregisters it', () => {
  const dir = tmp('example');
  for (const rel of ['apps/api/src/app', 'hasura']) cpSync(path.join(root, rel), path.join(dir, rel), { recursive: true });
  const removed = removeExample(dir);
  assert.ok(removed.includes('apps/api/src/app/notes'));
  assert.ok(!existsSync(path.join(dir, 'hasura/migrations/default/1700000000000_create_notes')));
  const appModule = read(path.join(dir, 'apps/api/src/app/app.module.ts'));
  assert.doesNotMatch(appModule, /Notes/);
  assert.match(appModule, /imports: \[DatabaseModule, HealthModule\]/);
  assert.equal(read(path.join(dir, 'hasura/metadata/databases/default/tables/tables.yaml')).trim(), '[]');
});

function existingRepo(): string {
  const dir = tmp('existing');
  spawnSync('git', ['init', '-q'], { cwd: dir });
  writeFileSync(path.join(dir, 'CLAUDE.md'), '# My project\nOur rules.\n');
  writeFileSync(path.join(dir, 'Makefile'), 'build:\n\techo build\n');
  writeFileSync(path.join(dir, '.mcp.json'), JSON.stringify({ mcpServers: { mine: { type: 'http', url: 'https://example.com' } } }));
  writeFileSync(path.join(dir, '.gitignore'), 'node_modules/\n');
  // The project's own notes module must never be touched.
  mkdirSync(path.join(dir, 'apps/api/src/app/notes'), { recursive: true });
  writeFileSync(path.join(dir, 'apps/api/src/app/notes/mine.ts'), 'export const mine = 1;\n');
  return dir;
}

test('installIntoExisting adds the factory without overwriting the project', () => {
  const target = existingRepo();
  const report = installIntoExisting(root, target, { ...DEFAULTS, mode: 'existing', linearTeam: 'APP', graphDb: 'memgraph' });

  assert.ok(existsSync(path.join(target, '.claude/agents/coder.md')));
  assert.ok(existsSync(path.join(target, '.claude/hooks/guard.ts')));
  assert.ok(existsSync(path.join(target, '.claude/rules/testing.md')));
  assert.ok(existsSync(path.join(target, 'scripts/factory/budget.ts')));
  assert.ok(existsSync(path.join(target, '.claude/settings.json')), 'settings copied when missing');

  assert.equal(read(path.join(target, 'Makefile')), 'build:\n\techo build\n', 'own Makefile untouched');
  assert.ok(existsSync(path.join(target, 'factory.mk')));
  assert.ok(report.sideBySide.some((s) => s.file === 'Makefile'));

  assert.match(read(path.join(target, 'CLAUDE.md')), /^# My project[\s\S]*@CLAUDE\.factory\.md/);
  assert.ok(existsSync(path.join(target, 'CLAUDE.factory.md')));

  const mcp = JSON.parse(read(path.join(target, '.mcp.json'))) as { mcpServers: Record<string, unknown> };
  assert.deepEqual(Object.keys(mcp.mcpServers).sort(), ['linear', 'mine']);

  assert.match(read(path.join(target, '.gitignore')), /^node_modules\/\n# software factory\n[\s\S]*\.factory\//);
  assert.equal(read(path.join(target, 'apps/api/src/app/notes/mine.ts')), 'export const mine = 1;\n', 'own code untouched');
  assert.ok(!existsSync(path.join(target, 'hasura/migrations/default/1700000000000_create_notes')), 'no example table');

  const cfg = parse(read(path.join(target, 'factory.config.yaml'))) as { linear: { team: string } };
  assert.equal(cfg.linear.team, 'APP');
  const compose = parse(read(path.join(target, 'docker-compose.yml'))) as Compose;
  assert.ok(compose.services.memgraph);
  assert.ok(report.notes.some((n) => n.includes('nx.json')), 'warns about a non-Nx repo');
});

test('installIntoExisting can run twice without duplicating anything', () => {
  const target = existingRepo();
  const a: Answers = { ...DEFAULTS, mode: 'existing' };
  installIntoExisting(root, target, a);
  installIntoExisting(root, target, a);
  assert.equal(read(path.join(target, 'CLAUDE.md')).match(/@CLAUDE\.factory\.md/g)?.length, 1);
  assert.equal(read(path.join(target, '.gitignore')).match(/# software factory/g)?.length, 1);
});

test('the CLI installs from an answers file', () => {
  const target = existingRepo();
  const answers = path.join(tmp('answers'), 'answers.json');
  writeFileSync(answers, JSON.stringify({ mode: 'existing', target, linearTeam: 'CLI' }));
  const res = spawnSync('node', [path.join(root, 'scripts/factory/init.ts'), '--answers', answers], { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /Installed the factory/);
  assert.equal((parse(read(path.join(target, 'factory.config.yaml'))) as { linear: { team: string } }).linear.team, 'CLI');
});
