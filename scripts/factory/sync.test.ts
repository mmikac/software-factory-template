import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { readEvents, recordEvent } from './events.ts';
import { readRollup } from './github.ts';
import type { Exec } from './graph.ts';
import { openStore } from './store.ts';
import { noteSync, sync } from './sync.ts';
import type { Ticket, TrackerAdapter } from './tracker/adapter.ts';

const board = (ids: string[]): TrackerAdapter => ({ listTickets: async () => ids.map((id): Ticket => ({ id, title: id, url: 'https://x.dev', status: 'todo', statusName: 'Todo', scope: 'active', labels: ['claude'], links: id === 'SHOP-2' ? [{ kind: 'blocked_by', label: 'is blocked by', id: 'SHOP-1', title: 'T', url: 'https://x.dev', statusName: 'Todo', done: false }] : [], createdAt: '', updatedAt: '2026-01-01' })) }) as unknown as TrackerAdapter;
const gh = (state: string): Exec => () => ({ status: 0, out: JSON.stringify({ url: 'u', state, headRefOid: 'x', statusCheckRollup: [] }) });

test('sync mirrors the board, follows open PRs, and notices the merge once', async () => {
  const f = mkdtempSync(path.join(tmpdir(), 'sync-'));
  writeFileSync(path.join(f, 'project.yaml'), 'name: shop\ntracker: linear\nboard: { team: SHOP }\nkeys: [SHOP]\nrepos: []\n');
  const db = openStore(f);
  const ids = () => (db.prepare('SELECT id FROM tickets ORDER BY id').all() as { id: string }[]).map((r) => r.id);
  recordEvent(f, { ticket: 'SHOP-1', step: 'in-review' });
  db.prepare("INSERT INTO prs VALUES ('SHOP-1', 'api', 'https://github.com/a/api/pull/1', 'open', 'pending', '')").run();
  await sync(f, board(['SHOP-1', 'SHOP-2']), gh('OPEN'));
  assert.deepEqual(ids(), ['SHOP-1', 'SHOP-2']);
  assert.match((db.prepare("SELECT links FROM tickets WHERE id = 'SHOP-2'").get() as { links: string }).links, /blocked_by.*SHOP-1/);
  assert.equal(readEvents(f).length, 1);
  await sync(f, board(['SHOP-2']), gh('MERGED'));
  await sync(f, board(['SHOP-2']), gh('MERGED'));
  assert.deepEqual(ids(), ['SHOP-2']);
  assert.deepEqual(readEvents(f).map((e) => e.step), ['in-review', 'merged']);

  noteSync(f, '', new Date('2026-01-01T00:00:00Z'));
  noteSync(f, 'tracker down', new Date('2026-01-02T00:00:00Z'));
  const meta = Object.fromEntries((db.prepare('SELECT key, value FROM meta').all() as { key: string; value: string }[]).map((r) => [r.key, r.value]));
  assert.deepEqual(meta, { synced_at: '2026-01-01T00:00:00.000Z', sync_error: 'tracker down' });
});

test('readRollup reads both check runs and commit statuses', () => {
  const run = (status: string, conclusion = '') => ({ name: 'r', status, conclusion, detailsUrl: 'd' });
  assert.equal(readRollup([]).checks, 'none');
  assert.equal(readRollup([run('COMPLETED', 'SUCCESS'), run('COMPLETED', 'SKIPPED'), { context: 'c', state: 'SUCCESS' }]).checks, 'passed');
  assert.equal(readRollup([run('IN_PROGRESS'), run('COMPLETED', 'SUCCESS')]).checks, 'pending');
  assert.equal(readRollup([{ context: 'c', state: 'PENDING' }]).checks, 'pending');
  assert.deepEqual(readRollup([run('IN_PROGRESS'), { context: 'c', state: 'FAILURE', targetUrl: 't' }]), { checks: 'failed', failed: [{ name: 'c', url: 't' }] });
});
