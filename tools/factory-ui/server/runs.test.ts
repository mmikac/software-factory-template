// Tests for runs started from the page (runs.ts) and their routes. A small real program
// stands in for the workflow, so starting, watching and stopping processes is not faked.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { lock } from '../../../scripts/factory/store.ts';
import { RunService, type RunDeps, type RunView } from './runs.ts';
import { handler } from './server.ts';

/** `program` is the body of the stand-in; `say` prints one report line. */
function world(t: TestContext, program: string, release: RunDeps['release'] = async () => {}): { f: string; runs: RunService; released: string[]; ended: () => number } {
  const f = mkdtempSync(path.join(tmpdir(), 'runs-'));
  writeFileSync(path.join(f, 'factory.config.yaml'), 'lock_label: claude-working\n');
  writeFileSync(path.join(f, 'project.yaml'), 'name: shop\ntracker: linear\nboard: { team: SHOP }\nkeys: [SHOP]\nrepos: []\n');
  const file = path.join(f, 'program.ts');
  writeFileSync(file, `const say = (r: unknown): void => console.log(JSON.stringify(r));\nconst step = (label: string, n: number): void => say({ progress: { type: 'step', label, at: { n, of: 6 }, columns: 0 } });\n${program}\n`);
  const released: string[] = [];
  let ended = 0;
  const runs = new RunService(f, {
    command: (id) => ({ cmd: process.execPath, args: [file, id] }),
    release: async (id) => {
      released.push(id);
      await release(id);
    },
    ended: () => void ended++,
  });
  t.after(() => runs.close());
  return { f, runs, released, ended: () => ended };
}

async function until(runs: RunService, ok: (r: RunView) => boolean): Promise<RunView> {
  for (let i = 0; i < 400; i++) {
    const [r] = runs.list();
    if (r && ok(r)) return r;
    await new Promise((done) => setTimeout(done, 25));
  }
  throw new Error(`timed out: ${JSON.stringify(runs.list())}`);
}
const over = (r: RunView): boolean => r.endedAt !== null;
const refused = (status: number, why: RegExp) => (e: Error & { status: number }) => e.status === status && why.test(e.message);

test('a run shows its step, what it is doing and its warnings, then the outcome', async (t) => {
  const w = world(t, `step(process.argv[2] + ': coding', 2); say({ progress: { type: 'activity', text: 'Edit \\u001b[31ma.ts' } }); say({ progress: { type: 'log', text: 'no CI in web' } });
    setTimeout(() => { say({ outcome: { state: 'waiting', message: 'the PRs are open' } }); }, 300);`);
  w.runs.start('shop-1');
  const during = structuredClone(await until(w.runs, (r) => r.lines.length > 0));
  assert.deepEqual([during.ticket, during.state, during.step, during.at, during.now, during.lines], ['SHOP-1', 'running', 'SHOP-1: coding', { n: 2, of: 6 }, 'Edit a.ts', ['no CI in web']]);
  const after = await until(w.runs, over);
  assert.deepEqual([after.state, after.message, after.now], ['waiting', 'the PRs are open', null]);
  assert.deepEqual([w.released, w.ended()], [[], 1], 'it cleaned up itself; the board is copied again');
});

test('one ticket at a time, only this board\'s tickets, and none that a terminal works on', async (t) => {
  const w = world(t, 'setTimeout(() => {}, 60_000);');
  assert.throws(() => w.runs.start('OPS-1'), refused(400, /OPS/));
  lock(w.f, 'SHOP-3');
  assert.throws(() => w.runs.start('SHOP-3'), refused(409, /in a terminal/));
  assert.throws(() => w.runs.stop('SHOP-1'), refused(409, /not running from this page/));
  w.runs.start('SHOP-1');
  assert.throws(() => w.runs.start('SHOP-2'), refused(409, /SHOP-1 is running/));
  assert.equal(w.runs.list().length, 1);
});

test('stop also ends what the run started, and takes the lock label off', async (t) => {
  const w = world(
    t,
    `const { spawn } = await import('node:child_process'); const { writeFileSync } = await import('node:fs');
    const agent = spawn('sleep', ['60'], { stdio: 'ignore' }); writeFileSync('agent.pid', String(agent.pid)); step('SHOP-1: coding', 2);`,
    () => Promise.reject(new Error('offline')),
  );
  w.runs.start('SHOP-1');
  await until(w.runs, (r) => r.step !== null);
  assert.equal(w.runs.stop('SHOP-1').state, 'stopping');
  const r = await until(w.runs, over);
  assert.deepEqual([r.state, w.released, r.lines], ['stopped', ['SHOP-1'], ['the lock label is still on the ticket: offline']]);
  assert.match(r.message ?? '', /start it again to continue/);
  const pid = readFileSync(path.join(w.f, 'agent.pid'), 'utf8');
  // Gone, or a zombie that waits for init.
  const stat = `/proc/${pid}/stat`;
  if (existsSync('/proc/self/stat')) assert.ok(!existsSync(stat) || / Z /.test(readFileSync(stat, 'utf8')));
  w.runs.start('SHOP-1'); // and the ticket is free again
});

test('a run that dies without an outcome has failed, with its last words', async (t) => {
  const w = world(t, "throw new Error('Cannot find package yaml');");
  w.runs.start('SHOP-1');
  const r = await until(w.runs, over);
  assert.equal(r.state, 'failed');
  assert.ok(r.lines.some((l) => l.includes('Cannot find package yaml')) && r.message);
});

test('run routes: the same protection as the chat', async (t) => {
  const w = world(t, 'setTimeout(() => {}, 60_000);');
  let port = 0;
  const server = createServer((req, res) => void handler(w.f, port, { runs: w.runs, token: 'tok' })(req, res));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  t.after(() => server.close());
  port = (server.address() as AddressInfo).port;
  const url = `http://127.0.0.1:${port}`;
  const post = (p: string, headers: Record<string, string> = {}) => fetch(url + p, { method: 'POST', headers: { 'content-type': 'application/json', origin: url, 'x-factory-token': 'tok', ...headers }, body: '{}' });
  assert.equal((await post('/api/run/SHOP-1/start', { origin: 'https://evil.example' })).status, 403);
  assert.equal((await post('/api/run/SHOP-1/start', { 'x-factory-token': 'x' })).status, 403);
  assert.equal((await fetch(`${url}/api/run/SHOP-1/start`)).status, 404);
  assert.equal((await post('/api/run/SHOP-1/merge')).status, 405);
  assert.deepEqual(w.runs.list(), []);
  assert.equal((await post('/api/run/shop-1/start')).status, 200);
  assert.equal((await post('/api/run/SHOP-1/start')).status, 409);
  const list = (await (await fetch(`${url}/api/runs`)).json()) as RunView[];
  assert.deepEqual(list.map((r) => [r.ticket, r.state]), [['SHOP-1', 'running']]);
  assert.equal((await post('/api/run/SHOP-1/stop')).status, 200);
  await until(w.runs, over);
});
