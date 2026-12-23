import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { readEvents, recordEvent, type Step } from './events.ts';

function factory(): string {
  const f = mkdtempSync(path.join(tmpdir(), 'events-factory-'));
  writeFileSync(path.join(f, 'project.yaml'), 'name: shop\ntracker: linear\nboard: { team: SHOP }\nkeys: [SHOP]\nrepos: []\n');
  return f;
}

test('events are kept in order, with their links and notes', () => {
  const f = factory();
  const at = new Date('2026-01-02T03:04:05Z');
  recordEvent(f, { ticket: 'shop-4', step: 'triage', title: 'Add notes', url: 'https://linear.app/x/SHOP-4' }, at);
  recordEvent(f, { ticket: 'SHOP-4', step: 'pr', prs: { api: 'https://github.com/a/api/pull/1' }, note: 'n' }, at);
  assert.deepEqual(readEvents(f), [
    { at: '2026-01-02T03:04:05.000Z', ticket: 'SHOP-4', step: 'triage', title: 'Add notes', url: 'https://linear.app/x/SHOP-4' },
    { at: '2026-01-02T03:04:05.000Z', ticket: 'SHOP-4', step: 'pr', prs: { api: 'https://github.com/a/api/pull/1' }, note: 'n' },
  ]);
});

test('events of other boards, unknown steps and links that are not http(s) are refused', () => {
  const f = factory();
  assert.throws(() => recordEvent(f, { ticket: 'OPS-1', step: 'triage' }), /not on this project's board/);
  assert.throws(() => recordEvent(f, { ticket: 'SHOP-1', step: 'deploy' as Step }), /unknown step/);
  assert.throws(() => recordEvent(f, { ticket: 'SHOP-1', step: 'pr', url: 'javascript:alert(1)' }), /http\(s\)/);
  assert.throws(() => recordEvent(f, { ticket: 'SHOP-1', step: 'pr', prs: { api: 'file:///etc/passwd' } }), /http\(s\)/);
  assert.deepEqual(readEvents(f), []);
});
