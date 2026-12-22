import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { appendEvent, eventsFile, makeEvent, readEvents } from './events.ts';

function factory(): string {
  const f = mkdtempSync(path.join(tmpdir(), 'events-factory-'));
  writeFileSync(path.join(f, 'project.yaml'), 'name: shop\ntracker: linear\nboard: { team: SHOP }\nkeys: [SHOP]\nrepos: []\n');
  return f;
}

test('makeEvent records a step of a ticket on this board, and validates flags', () => {
  const f = factory();
  const at = new Date('2026-01-02T03:04:05Z');
  assert.deepEqual(makeEvent(f, ['shop-4', 'pr', '--title', 'Add notes', '--url', 'https://linear.app/x/SHOP-4', '--pr', 'api=https://github.com/a/api/pull/1', '--pr', 'web=https://github.com/a/web/pull/2'], at), {
    at: '2026-01-02T03:04:05.000Z',
    ticket: 'SHOP-4',
    step: 'pr',
    title: 'Add notes',
    url: 'https://linear.app/x/SHOP-4',
    prs: { api: 'https://github.com/a/api/pull/1', web: 'https://github.com/a/web/pull/2' },
  });
  assert.throws(() => makeEvent(f, ['OPS-1', 'triage']), /not on this project's board/);
  assert.throws(() => makeEvent(f, ['SHOP-1', 'deploy']), /unknown step/);
  assert.throws(() => makeEvent(f, ['SHOP-1', 'pr', '--url', 'javascript:alert(1)']), /http\(s\) URL/);
  assert.throws(() => makeEvent(f, ['SHOP-1', 'pr', '--pr', 'api=file:///etc/passwd']), /repo=https/);
  assert.throws(() => makeEvent(f, ['SHOP-1', 'pr', '--title']), /needs a value/);
});

test('readEvents returns appended events and skips broken lines', () => {
  const f = factory();
  appendEvent(f, makeEvent(f, ['SHOP-1', 'triage']));
  appendFileSync(eventsFile(f), 'not json\n{"nope":1}\n');
  appendEvent(f, makeEvent(f, ['SHOP-1', 'plan', '--note', 'plan written']));
  assert.deepEqual(
    readEvents(f).map((e) => [e.ticket, e.step, e.note]),
    [
      ['SHOP-1', 'triage', undefined],
      ['SHOP-1', 'plan', 'plan written'],
    ],
  );
});
