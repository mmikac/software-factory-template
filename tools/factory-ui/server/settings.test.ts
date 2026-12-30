// Tests for the settings routes of the Factory UI server (docs/adr/0016).
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { SettingsState } from '../../../scripts/factory/settings.ts';
import { handler } from './server.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const PROJECT = 'name: shop\ntracker: jira\nboard: { site: acme.atlassian.net, project: SHOP }\nkeys: [SHOP]\nrepos: []\n';
let hub = '';
let server: Server;
let port = 0;

before(async () => {
  hub = mkdtempSync(path.join(tmpdir(), 'ui-settings-'));
  copyFileSync(path.join(root, 'factory.config.yaml'), path.join(hub, 'factory.config.yaml'));
  writeFileSync(path.join(hub, 'project.yaml'), PROJECT);
  server = createServer((req, res) => void handler(hub, port, { token: 'tok' })(req, res));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  port = (server.address() as AddressInfo).port;
});
after(() => server.close());

const url = () => `http://127.0.0.1:${port}/api/settings`;
const read = async () => (await (await fetch(url())).json()) as SettingsState;
const post = (body: unknown, headers: Record<string, string> = {}) => fetch(url(), { method: 'POST', headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}`, 'x-factory-token': 'tok', ...headers }, body: JSON.stringify(body) });
const file = () => readFileSync(path.join(hub, 'project.yaml'), 'utf8');

test('settings are read, saved into project.yaml and answered back', async () => {
  const { revision, settings } = await read();
  assert.equal(settings.find((s) => s.id === 'storage')?.value, 'hetzner');
  const res = await post({ revision, values: { compliance: ['gdpr'], maxFixRounds: 4 } });
  assert.equal(res.status, 200);
  const saved = (await res.json()) as SettingsState;
  assert.notEqual(saved.revision, revision);
  assert.deepEqual(saved, await read());
  assert.match(file(), /max_fix_rounds: 4/);
});

test('saving needs the same origin, the page token and valid values; a refusal writes nothing', async () => {
  const before = file();
  const { revision } = await read();
  const change = { revision, values: { maxFixRounds: 9 } };
  assert.equal((await post(change, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await post(change, { 'x-factory-token': 'wrong' })).status, 403);
  assert.equal((await post(change, { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await post({ ...change, revision: 'old' })).status, 409);
  const bad = await post({ revision, values: { maxFixRounds: -1 } });
  assert.equal(bad.status, 400);
  assert.match(((await bad.json()) as { error: string }).error, /Fix rounds: a whole number from 1 to 10/);
  assert.equal((await post({ revision, values: { tracker: 'linear' } })).status, 400, 'only the listed settings can change');
  assert.equal(file(), before);
});
