import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { clearCheckpoints, getCheckpoint, lock, MIGRATIONS, openStore, setCheckpoint, transaction, unlock } from './store.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const factory = () => mkdtempSync(path.join(tmpdir(), 'store-'));

function script(code: string): Promise<{ code: number | null; err: string }> {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, ['--input-type=module', '-e', code]);
    let err = '';
    p.stderr.on('data', (c: Buffer) => (err += c.toString()));
    p.on('close', (c) => resolve({ code: c, err }));
  });
}

test('a new database is migrated; another process reuses it, and one from a newer factory is refused', async () => {
  const f = factory();
  assert.deepEqual({ ...openStore(f).prepare('PRAGMA user_version').get() }, { user_version: MIGRATIONS.length });
  const open = `import { openStore } from ${JSON.stringify(path.join(here, 'store.ts'))}; openStore(${JSON.stringify(f)});`;
  assert.deepEqual(await script(open), { code: 0, err: '' });
  openStore(f).exec(`PRAGMA user_version = ${MIGRATIONS.length + 1}`);
  assert.match((await script(open)).err, /written by a newer factory/);
});

test('a failed transaction leaves nothing behind', () => {
  const f = factory();
  assert.throws(() =>
    transaction(openStore(f), () => {
      setCheckpoint(f, 'SHOP-1', 'a', '1');
      throw new Error('boom');
    }),
  );
  assert.equal(getCheckpoint(f, 'SHOP-1', 'a'), undefined);
});

test('processes recording at the same time lose no tokens', async () => {
  const f = factory();
  writeFileSync(path.join(f, 'factory.config.yaml'), 'budgets: { max_tokens_per_ticket: 1000000 }\n');
  const code = `import { createStore, loadBudgets, run } from ${JSON.stringify(path.join(here, 'budget.ts'))};
    const ctx = { store: createStore(${JSON.stringify(f)}), limits: loadBudgets(${JSON.stringify(f)}) };
    for (let i = 0; i < 50; i++) run(['record', 'SHOP-1', '--step', 'x', '--tokens', '10'], ctx);`;
  const all = await Promise.all([1, 2, 3].map(() => script(code)));
  assert.deepEqual(all.map((r) => r.err), ['', '', '']);
  assert.deepEqual({ ...openStore(f).prepare('SELECT tokens FROM budgets WHERE ticket = ?').get('SHOP-1') }, { tokens: 1500 });
});

test('locks: one run per ticket, and a dead run is recovered', () => {
  const f = factory();
  assert.equal(lock(f, 'SHOP-1', 100, () => true), 'taken');
  assert.equal(lock(f, 'SHOP-1', 200, () => true), 'busy');
  assert.equal(lock(f, 'SHOP-1', 200, () => false), 'recovered');
  unlock(f, 'SHOP-1');
  assert.equal(lock(f, 'SHOP-1', 300, () => true), 'taken');
});

test('checkpoints are per ticket and cleared together', () => {
  const f = factory();
  setCheckpoint(f, 'SHOP-1', 'a', '1');
  setCheckpoint(f, 'SHOP-1', 'a', '2');
  setCheckpoint(f, 'SHOP-2', 'a', '3');
  clearCheckpoints(f, 'SHOP-1');
  assert.deepEqual([getCheckpoint(f, 'SHOP-1', 'a'), getCheckpoint(f, 'SHOP-2', 'a')], [undefined, '3']);
});
