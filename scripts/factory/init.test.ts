// Tests for `make init` (scripts/factory/init.ts). Run with `make test`.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { DEFAULTS, applyConfig, checkTools, type Answers } from './init.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p: string): string => readFileSync(p, 'utf8');

test('applyConfig writes the answers and keeps comments', () => {
  const a: Answers = { ...DEFAULTS, linearTeam: 'APP', maxFixRounds: 5, branchPrefix: 'bot/', uiPort: 5000, codeOnlyInActiveSprint: false };
  const out = applyConfig(read(path.join(root, 'factory.config.yaml')), a);
  const cfg = parse(out) as Record<string, Record<string, unknown>>;
  assert.equal(cfg.linear.team, 'APP');
  assert.equal(cfg.budgets.max_fix_rounds, 5);
  assert.equal(cfg.git.branch_prefix, 'bot/');
  assert.equal(cfg.ui.port, 5000);
  assert.equal(cfg.scope.code_only_in_active_sprint, false);
  assert.match(out, /# Software factory configuration/, 'header comment kept');
});

test('applyConfig switches to jira', () => {
  const out = applyConfig(read(path.join(root, 'factory.config.yaml')), { ...DEFAULTS, tracker: 'jira', jiraSite: 'acme.atlassian.net', jiraProject: 'OPS' });
  const cfg = parse(out) as { tracker: string; jira: { site: string; project: string } };
  assert.equal(cfg.tracker, 'jira');
  assert.deepEqual(cfg.jira, { site: 'acme.atlassian.net', project: 'OPS' });
});

test('checkTools reports missing tools and gh login, without running anything real', () => {
  const ok = checkTools(() => ({ status: 0, stdout: 'v1.0' }));
  assert.deepEqual(ok.map((c) => [c.tool, c.ok]), [['git', true], ['claude', true], ['gh', true], ['gh auth', true]]);
  const noGh = checkTools((cmd) => ({ status: cmd === 'gh' ? null : 0, stdout: '' }));
  assert.deepEqual(noGh.map((c) => [c.tool, c.ok]), [['git', true], ['claude', true], ['gh', false]]);
  const loggedOut = checkTools((cmd, args) => ({ status: cmd === 'gh' && args[0] === 'auth' ? 1 : 0, stdout: '' }));
  assert.equal(loggedOut.find((c) => c.tool === 'gh auth')?.ok, false);
});

test('the CLI writes the config from an answers file', () => {
  const hub = mkdtempSync(path.join(tmpdir(), 'init-hub-'));
  mkdirSync(path.join(hub, 'scripts/factory'), { recursive: true });
  copyFileSync(path.join(root, 'scripts/factory/init.ts'), path.join(hub, 'scripts/factory/init.ts'));
  copyFileSync(path.join(root, 'factory.config.yaml'), path.join(hub, 'factory.config.yaml'));
  symlinkSync(path.join(root, 'node_modules'), path.join(hub, 'node_modules'));
  const answers = path.join(hub, 'answers.json');
  writeFileSync(answers, JSON.stringify({ linearTeam: 'CLI' }));
  const res = spawnSync('node', [path.join(hub, 'scripts/factory/init.ts'), '--answers', answers], { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /factory\.config\.yaml updated/);
  assert.equal((parse(read(path.join(hub, 'factory.config.yaml'))) as { linear: { team: string } }).linear.team, 'CLI');
});
