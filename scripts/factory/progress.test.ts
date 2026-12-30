// Tests for the progress line (progress.ts and its worker) and for what an agent's stream shows.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createProgress, watchExec, watchShell, type Progress } from './progress.ts';
import { activityOf, parseEvent } from './stream.ts';

const screen = (columns = 80) => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'progress-')), 'screen');
  const fd = openSync(file, 'w');
  return { p: createProgress({ fd, animate: true, columns }), text: () => readFileSync(file, 'utf8'), frames: () => readFileSync(file, 'utf8').split(/\r|\n/).map((l) => l.replace('\u001b[K', '')) };
};
const block = (seconds: number): void => void spawnSync('sleep', [String(seconds)]);

test('the line keeps moving while a command blocks the program', () => {
  const s = screen();
  s.p.step('indexing', { n: 2, of: 4 });
  s.p.detail('shop-api');
  block(1.6);
  s.p.stop();
  const drawn = s.frames().filter((f) => f.includes('indexing · shop-api'));
  assert.ok(new Set(drawn.map((f) => f[0])).size >= 4, `the spinner moved: ${drawn.length} frames`);
  assert.ok(drawn.some((f) => /\[█+░+\] 2\/4 {2}0:01 {2}indexing/.test(f)), drawn.at(-1));
  assert.match(s.text(), /✓ indexing 0:0\d\n$/, 'and ends as one finished line');
});

test('steps finish one after the other; moving within a step does not end it', () => {
  const s = screen();
  s.p.step('scan', { n: 1, of: 3 });
  s.p.step('scan', { n: 2, of: 3 });
  s.p.log('shop-api: done');
  s.p.step('open the PR', { n: 3, of: 3 });
  s.p.stop(false);
  s.p.stop();
  assert.deepEqual(s.frames().filter((f) => /^(✓|✗|shop)/.test(f)).map((f) => f.replace(/ \d.*/, '')), ['shop-api: done', '✓ scan', '✗ open the PR']);
});

test('text from outside cannot control the terminal or wrap the line', () => {
  const s = screen(40);
  s.p.step('scan');
  s.p.activity(`Read \u001b[2J\u0007evil\n${'x'.repeat(200)}`);
  block(0.3);
  s.p.stop();
  assert.ok(!s.text().includes('\u001b[2J') && !s.text().includes('\u0007'));
  assert.ok(s.frames().every((f) => f.length < 40));
});

test('without a terminal it prints one line per step, and no animation', () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'progress-')), 'log');
  const p = createProgress({ fd: openSync(file, 'w'), animate: false });
  p.step('api', { n: 1, of: 2 });
  p.detail('fetching');
  p.log('warning: x');
  p.step('web', { n: 2, of: 2 });
  p.stop();
  assert.equal(readFileSync(file, 'utf8'), '[1/2] api\nwarning: x\n[2/2] web\n');
});

test('slow commands are named while they run', () => {
  const seen: string[] = [];
  const p: Progress = { step: () => {}, detail: (t) => void seen.push(t), activity: () => {}, log: () => {}, stop: () => {} };
  const exec = watchExec(() => ({ status: 0, out: 'x' }), p);
  assert.deepEqual(exec('git', ['fetch', '--quiet', 'origin', 'main'], '/ws/api'), { status: 0, out: 'x' });
  exec('git', ['rev-parse', 'HEAD'], '/ws/api');
  exec('graphify', ['update', '/ws/web', '--no-cluster'], '/ws');
  exec('gh', ['pr', 'view', 'u'], '/ws/api');
  watchShell(() => ({ status: 0, out: '' }), p)('pnpm test', '/ws/api');
  assert.deepEqual(seen, ['fetching api', '', 'indexing web', '', 'asking GitHub', '', 'api: pnpm test', '']);
});

const tool = (name: string, input: object, parent: string | null = null): string => JSON.stringify({ type: 'assistant', parent_tool_use_id: parent, message: { content: [{ type: 'tool_use', name, input }] } });

test('an agent\'s stream says what it is doing', () => {
  const shows = (line: string): string | undefined => {
    const e = parseEvent(line);
    return e && activityOf(e, '/f');
  };
  assert.equal(shows(tool('Read', { file_path: '/f/workspace/api/package.json' }, 't1')), 'Read workspace/api/package.json');
  assert.equal(shows(tool('Bash', { command: 'pnpm test\nx', description: 'Run the tests' })), 'Run the tests');
  assert.equal(shows(tool('Bash', { command: 'pnpm test' })), 'pnpm test');
  assert.equal(shows(tool('Grep', { pattern: 'orders' })), 'Grep orders');
  assert.equal(shows(tool('Agent', { subagent_type: 'scout', description: 'Profile api' })), 'scout: Profile api');
  assert.equal(shows(tool('mcp__graph__affected', { label: 'getOrder' })), 'graph: affected');
  assert.equal(shows(tool('TodoWrite', {})), 'TodoWrite');
  assert.equal(shows(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'x' }] } })), 'thinking');
  assert.equal(shows(JSON.stringify({ type: 'user', message: { content: 'x' } })), undefined);
  for (const odd of ['', 'not json', '[]', 'null', '{"type":"assistant"}', '{"type":"assistant","message":{"content":"x"}}', '{"type":"assistant","message":{"content":[null]}}']) assert.equal(shows(odd), undefined, odd);
});

/** A factory with the scan script and a fake `claude` that prints `lines`. */
function scan(lines: string[], exit = 0) {
  const dir = mkdtempSync(path.join(tmpdir(), 'scan-'));
  cpSync(import.meta.dirname, path.join(dir, 'scripts/factory'), { recursive: true });
  symlinkSync(path.resolve(import.meta.dirname, '../../node_modules'), path.join(dir, 'node_modules'));
  writeFileSync(path.join(dir, 'factory.config.yaml'), 'budgets: { max_turns_per_step: 9 }\n');
  writeFileSync(path.join(dir, 'project.yaml'), 'name: shop\ntracker: linear\nkeys: [SHOP]\nrepos: [{ name: api, role: api }, { name: web, role: web }]\n');
  mkdirSync(path.join(dir, 'bin'));
  writeFileSync(path.join(dir, 'stream'), lines.map((l) => `${l}\n`).join(''));
  writeFileSync(path.join(dir, 'bin/claude'), `#!/bin/sh\nprintf '%s\\n' "$@" > "${dir}/args"\ncat "${dir}/stream"\nexit ${exit}\n`);
  chmodSync(path.join(dir, 'bin/claude'), 0o755);
  spawnSync('git', ['init', '-q'], { cwd: dir });
  const r = spawnSync('bash', [path.join(dir, 'scripts/factory/scan.sh')], { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${dir}/bin:${process.env.PATH}` } });
  return { ...r, args: existsSync(path.join(dir, 'args')) ? readFileSync(path.join(dir, 'args'), 'utf8') : '' };
}
const DONE = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Opened the PR' });

test('scan counts the repos as their profiles are written, then shows the answer', () => {
  const r = scan([tool('Agent', { subagent_type: 'scout' }), tool('Write', { file_path: '.factory/scan/api.yaml' }), tool('Bash', { command: 'node scripts/factory/profile.ts validate .factory/scan/api.yaml api' }), tool('Write', { file_path: '/x/.factory/scan/web.yaml' }), tool('Bash', { command: 'node scripts/factory/profiles-pr.ts' }), DONE]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stderr.trim().split('\n'), ['[1/3] scouting 2 repos', 'api: profile written (1 of 2)', 'web: profile written (2 of 2)', '[3/3] opening the profiles PR']);
  assert.match(r.stdout, /Opened the PR/);
  assert.match(r.args, /stream-json/);
});

test('a scan that fails says so and fails', () => {
  const none = scan(['{"type":"system"}'], 1);
  assert.notEqual(none.status, 0);
  assert.match(none.stderr, /scan: Claude Code stopped without an answer/);
  const error = scan([JSON.stringify({ type: 'result', is_error: true, subtype: 'error_max_turns' })]);
  assert.equal(error.status, 1);
  assert.match(error.stderr, /error_max_turns/);
});
