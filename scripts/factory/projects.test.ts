// Tests for the project registry and its shortcuts (scripts/factory/projects.ts). Run with `make test`.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { projectOfPath } from './paths.ts';
import { listProjects, resolveProject, ticketKey, type Project } from './projects.ts';

const project = (name: string, keys: string[]): Project => ({ name, tracker: 'linear', board: { team: keys[0] }, keys, repos: [], compliance: [] });
const shop = project('shop', ['SHOP']);
const crm = project('crm', ['CRM', 'SALES']);

test('ticketKey reads the prefix of a ticket id', () => {
  assert.equal(ticketKey('SHOP-12'), 'SHOP');
  assert.equal(ticketKey('shop-12'), 'SHOP');
  assert.equal(ticketKey('OPS2-7'), 'OPS2');
  assert.equal(ticketKey('SHOP'), undefined);
  assert.equal(ticketKey('12-SHOP'), undefined);
});

test('P given: that project, and the ticket must be on its board', () => {
  assert.equal(resolveProject([shop, crm], { project: 'crm' }).name, 'crm');
  assert.equal(resolveProject([shop, crm], { project: 'crm', ticket: 'SALES-3' }).name, 'crm');
  assert.throws(() => resolveProject([shop, crm], { project: 'crm', ticket: 'SHOP-3' }), /not on crm's board/);
  assert.throws(() => resolveProject([shop, crm], { project: 'nope' }), /no project 'nope'.*shop/);
});

test('shortcut: the ticket key finds the project', () => {
  assert.equal(resolveProject([shop, crm], { ticket: 'SHOP-12' }).name, 'shop');
  assert.equal(resolveProject([shop, crm], { ticket: 'sales-4' }).name, 'crm');
  assert.throws(() => resolveProject([shop, crm], { ticket: 'OPS-1' }), /no project has the ticket key OPS/);
  assert.throws(() => resolveProject([shop, project('shop2', ['SHOP'])], { ticket: 'SHOP-1' }), /several projects/);
});

test('shortcut: with only one project, P is optional', () => {
  assert.equal(resolveProject([shop], {}).name, 'shop');
  assert.throws(() => resolveProject([shop, crm], {}), /several projects are linked \(shop, crm\); add P=<project>/);
  assert.throws(() => resolveProject([], {}), /make add-project/);
});

test('listProjects reads projects/<name>/project.yaml', () => {
  const hub = mkdtempSync(path.join(tmpdir(), 'projects-hub-'));
  for (const [name, team] of [['shop', 'shop'], ['crm', 'CRM']]) {
    mkdirSync(path.join(hub, 'projects', name), { recursive: true });
    writeFileSync(path.join(hub, 'projects', name, 'project.yaml'), `tracker: linear\nboard: { team: ${team} }\nkeys: [${team}]\nrepos: []\n`);
  }
  mkdirSync(path.join(hub, 'projects', 'not-a-project'));
  const all = listProjects(hub);
  assert.deepEqual(all.map((p) => p.name), ['crm', 'shop']);
  assert.deepEqual(all[1].keys, ['SHOP'], 'keys are upper-cased');
});

test('projectOfPath knows which project a path belongs to', () => {
  const env = { FACTORY_WORKSPACE: '/ws' };
  assert.equal(projectOfPath('/hub/projects/shop/project.yaml', '/hub', env), 'shop');
  assert.equal(projectOfPath('/ws/crm/api/src/a.ts', '/hub', env), 'crm');
  assert.equal(projectOfPath('/hub/CLAUDE.md', '/hub', env), undefined);
  assert.equal(projectOfPath('/hub/projects', '/hub', env), undefined);
  assert.equal(projectOfPath('/hub.workspace/shop/x', '/hub', {}), 'shop', 'default workspace next to the hub');
});
