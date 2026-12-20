import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { appendEvent, eventsFile, makeEvent, readEvents } from './events.ts';

function hub(): string {
  const h = mkdtempSync(path.join(tmpdir(), 'events-hub-'));
  mkdirSync(path.join(h, 'projects', 'shop'), { recursive: true });
  writeFileSync(path.join(h, 'projects', 'shop', 'project.yaml'), 'tracker: linear\nboard: { team: SHOP }\nkeys: [SHOP]\nrepos: []\n');
  return h;
}

test('makeEvent takes the project from FACTORY_PROJECT or the ticket key, and validates flags', () => {
  const h = hub();
  const at = new Date('2026-01-02T03:04:05Z');
  assert.deepEqual(makeEvent(h, ['shop-4', 'pr', '--title', 'Add notes', '--url', 'https://linear.app/x/SHOP-4', '--pr', 'api=https://github.com/a/api/pull/1', '--pr', 'web=https://github.com/a/web/pull/2'], {}, at), {
    at: '2026-01-02T03:04:05.000Z',
    project: 'shop',
    ticket: 'SHOP-4',
    step: 'pr',
    title: 'Add notes',
    url: 'https://linear.app/x/SHOP-4',
    prs: { api: 'https://github.com/a/api/pull/1', web: 'https://github.com/a/web/pull/2' },
  });
  assert.equal(makeEvent(h, ['OPS-1', 'triage'], { FACTORY_PROJECT: 'ops' }).project, 'ops');
  assert.throws(() => makeEvent(h, ['OPS-1', 'triage'], {}), /no linked project/);
  assert.throws(() => makeEvent(h, ['SHOP-1', 'deploy'], {}), /unknown step/);
  assert.throws(() => makeEvent(h, ['SHOP-1', 'pr', '--url', 'javascript:alert(1)'], {}), /http\(s\) URL/);
  assert.throws(() => makeEvent(h, ['SHOP-1', 'pr', '--pr', 'api=file:///etc/passwd'], {}), /repo=https/);
  assert.throws(() => makeEvent(h, ['SHOP-1', 'pr', '--title'], {}), /needs a value/);
});

test('readEvents returns appended events and skips broken lines', () => {
  const h = hub();
  appendEvent(h, makeEvent(h, ['SHOP-1', 'triage'], {}));
  appendFileSync(eventsFile(h), 'not json\n{"nope":1}\n');
  appendEvent(h, makeEvent(h, ['SHOP-1', 'plan', '--note', 'plan written'], {}));
  assert.deepEqual(
    readEvents(h).map((e) => [e.ticket, e.step, e.note]),
    [
      ['SHOP-1', 'triage', undefined],
      ['SHOP-1', 'plan', 'plan written'],
    ],
  );
});
