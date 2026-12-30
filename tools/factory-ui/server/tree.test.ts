// Tests for the order and nesting of the ticket list (tree.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TicketLink } from '../../../scripts/factory/tracker/adapter.ts';
import { ticketTree } from './tree.ts';

const link = (kind: TicketLink['kind'], id: string, done = false): TicketLink => ({ kind, label: kind, id, title: id, url: '', statusName: '', done });
const t = (id: string, ...links: TicketLink[]) => ({ id, links });
/** "id" indented by depth; "*" marks a ticket that is not yours. */
const shape = (tickets: Parameters<typeof ticketTree>[0]): string[] => ticketTree(tickets).map((r) => `${'-'.repeat(r.depth)}${r.id}${r.other ? '*' : ''}`);

test('sub-tickets stand under their parent, also when the parent or a sibling is not yours', () => {
  const rows = [t('S-9'), t('S-2', link('parent', 'E-1')), t('S-5'), t('S-1', link('parent', 'E-1')), t('S-3', link('child', 'S-31'), link('child', 'S-32', true), link('child', 'S-33')), t('S-31', link('parent', 'S-3'))];
  assert.deepEqual(shape(rows), ['S-9', 'E-1*', '-S-2', '-S-1', 'S-5', 'S-3', '-S-31', '-S-33*'], 'finished sub-tickets of others are only counted');
  assert.deepEqual(ticketTree(rows).find((r) => r.id === 'S-3')?.subs, { done: 1, total: 3 });
});

test('a blocker comes before what it blocks', () => {
  assert.deepEqual(shape([t('S-1', link('blocked_by', 'S-2')), t('S-2', link('blocked_by', 'S-3')), t('S-3'), t('S-4', link('blocked_by', 'X-1'))]), ['S-3', 'S-2', 'S-1', 'S-4']);
});

test('circles on the board lose no ticket and do not hang', () => {
  assert.deepEqual(shape([t('S-1', link('blocked_by', 'S-2')), t('S-2', link('blocked_by', 'S-1'))]).sort(), ['S-1', 'S-2']);
  assert.deepEqual(shape([t('S-1', link('parent', 'S-2')), t('S-2', link('parent', 'S-1')), t('S-3', link('parent', 'S-3'))]).map((x) => x.replace('-S', 'S')).sort(), ['S-1', 'S-2', 'S-3']);
});
