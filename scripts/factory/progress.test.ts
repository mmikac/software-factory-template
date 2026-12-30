// Tests for the progress line (progress.ts and its worker) and for what an agent's stream shows.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, openSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createProgress, parseReport, reportTo, watchExec, watchShell, type Progress } from './progress.ts';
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

test('a program that watches gets JSON lines, and anything else is not mistaken for one', () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'progress-')), 'log');
  const r = reportTo(openSync(file, 'w'));
  r.progress.step('api', { n: 1, of: 2 });
  r.progress.activity('Read a.ts\nb');
  r.outcome({ state: 'done', message: 'merged' });
  const read = readFileSync(file, 'utf8').trim().split('\n').map(parseReport);
  assert.deepEqual(read, [{ progress: { type: 'step', label: 'api', at: { n: 1, of: 2 }, columns: 0 } }, { progress: { type: 'activity', text: 'Read a.ts\nb' } }, { outcome: { state: 'done', message: 'merged' } }]);
  for (const line of ['', 'warning', '{"a":1}', 'null', '{"progress":{"type":"st']) assert.equal(parseReport(line), undefined);
  assert.doesNotThrow(() => reportTo(9999).progress.log('nobody reads this'));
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
