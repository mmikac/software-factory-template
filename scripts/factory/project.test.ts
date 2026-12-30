import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { isInside, workspaceRoot, worktreesRoot } from './paths.ts';
import { checkTicket, hasProject, readProject, ticketKey } from './project.ts';

test('ticketKey reads the prefix of a ticket id', () => {
  assert.equal(ticketKey('SHOP-12'), 'SHOP');
  assert.equal(ticketKey('shop-12'), 'SHOP');
  assert.equal(ticketKey('OPS2-7'), 'OPS2');
  assert.equal(ticketKey('SHOP'), undefined);
  assert.equal(ticketKey('12-SHOP'), undefined);
});

test('readProject reads project.yaml at the factory root, and says what to do without one', () => {
  const f = mkdtempSync(path.join(tmpdir(), 'factory-'));
  assert.equal(hasProject(f), false);
  assert.throws(() => readProject(f), /make init/);
  writeFileSync(path.join(f, 'project.yaml'), 'name: shop\ntracker: jira\nboard: { site: a.atlassian.net, project: SHOP }\nkeys: [shop]\nrepos: []\n');
  const p = readProject(f);
  assert.deepEqual([p.name, p.tracker, p.keys, p.compliance, p.storage], ['shop', 'jira', ['SHOP'], [], 'hetzner']);
  writeFileSync(path.join(f, 'project.yaml'), 'name: shop\ntracker: jira\nrepos: []\nstorage: { s3: { provider: none } }\n');
  assert.equal(readProject(f).storage, 'none');
  writeFileSync(path.join(f, 'project.yaml'), 'tracker: jira\nrepos: [{ name: a, role: Documentation }, { name: b }]\n');
  assert.deepEqual(readProject(f).repos.map((r) => r.role), ['docs', 'other'], 'a role edited by hand works too');
  writeFileSync(path.join(f, 'project.yaml'), 'tracker: trello\nrepos: []\n');
  assert.throws(() => readProject(f), /tracker must be linear or jira/);
});

test('checkTicket accepts only ids on this board', () => {
  const p = { name: 'shop', tracker: 'linear' as const, board: {}, keys: ['SHOP'], repos: [], compliance: [], storage: 'none' };
  checkTicket(p, 'shop-3');
  assert.throws(() => checkTicket(p, 'OPS-1'), /not on this project's board/);
  assert.throws(() => checkTicket(p, 'nope'), /not a ticket id/);
});

test('the workspace is inside the factory unless FACTORY_WORKSPACE moves it', () => {
  assert.equal(workspaceRoot('/f', {}), '/f/workspace');
  assert.equal(worktreesRoot('/f', {}), '/f/workspace/.worktrees');
  assert.equal(workspaceRoot('/f', { FACTORY_WORKSPACE: '/ws' }), '/ws');
  assert.equal(isInside('/f/workspace/api', '/f/workspace'), true);
  assert.equal(isInside('/f/workspace', '/f/workspace'), false);
  assert.equal(isInside('/f/workspace2/x', '/f/workspace'), false);
});
