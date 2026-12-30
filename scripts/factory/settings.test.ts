// Tests for the settings people change in the Factory UI (scripts/factory/settings.ts).
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { getPath, loadConfig } from './config.ts';
import { readSettings, saveSettings, SETTINGS, SettingsError } from './settings.ts';

const template = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PROJECT = `# my project
name: shop
tracker: linear
board: { team: SHOP } # the board
keys: [SHOP]
repos:
  - { name: api, owner: acme, repo: api, url: https://github.com/acme/api.git, role: api }
compliance: []
storage:
  s3:
    provider: hetzner
`;

function factory(project = PROJECT): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'settings-'));
  writeFileSync(path.join(dir, 'factory.config.yaml'), readFileSync(path.join(template, 'factory.config.yaml'), 'utf8'));
  writeFileSync(path.join(dir, 'project.yaml'), project);
  return dir;
}
const text = (dir: string) => readFileSync(path.join(dir, 'project.yaml'), 'utf8');
const save = (dir: string, values: unknown) => saveSettings(dir, { revision: readSettings(dir).revision, values });
const value = (dir: string, id: string) => readSettings(dir).settings.find((s) => s.id === id);
const status = (n: number) => (e: unknown) => e instanceof SettingsError && e.status === n;

test('readSettings gives every setting its value and the template default', () => {
  const dir = factory();
  assert.deepEqual(
    readSettings(dir).settings.map((s) => [s.id, s.value, s.isDefault]),
    [
      ['compliance', [], true],
      ['storage', 'hetzner', true],
      ['label', '', true],
      ['codeOnlyInActiveSprint', true, true],
      ['autopilotMaxWaiting', 3, true],
      ['branchFeature', 'feature/', true],
      ['branchBugfix', 'bugfix/', true],
      ['branchHotfix', 'hotfix/', true],
      ['branchChore', 'chore/', true],
      ['maxTokensPerTicket', 2_000_000, true],
      ['maxTurnsPerStep', 60, true],
      ['maxFixRounds', 3, true],
      ['uiPort', 4310, true],
    ],
  );
});

test('the defaults are valid settings themselves', () => {
  const dir = factory();
  const s = readSettings(dir).settings;
  assert.equal(s.length, SETTINGS.length);
  save(dir, Object.fromEntries(s.map((x) => [x.id, x.default])));
});

test('saveSettings writes only what changed, keeps comments, and config reads it', () => {
  const dir = factory();
  save(dir, { compliance: ['hipaa', 'gdpr'], maxFixRounds: 5, codeOnlyInActiveSprint: false });
  const out = text(dir);
  assert.match(out, /^# my project\n/);
  assert.match(out, /# the board/);
  const doc = parse(out) as Record<string, unknown>;
  assert.deepEqual(doc.compliance, ['gdpr', 'hipaa'], 'in a fixed order, so diffs stay small');
  assert.deepEqual(doc.settings, { scope: { code_only_in_active_sprint: false }, budgets: { max_fix_rounds: 5 } });
  assert.equal(getPath(loadConfig(dir), 'budgets.max_fix_rounds'), 5);
  assert.equal(getPath(loadConfig(dir), 'budgets.max_turns_per_step'), 60);
  assert.deepEqual([value(dir, 'maxFixRounds')?.isDefault, value(dir, 'maxTurnsPerStep')?.isDefault], [false, true]);
  assert.deepEqual(readdirSync(dir).sort(), ['factory.config.yaml', 'project.yaml'], 'no temporary file left');
});

test('going back to the default removes the override, and other settings stay', () => {
  const dir = factory(`${PROJECT}settings:\n  statuses: { todo: To Do } # ours\n  budgets:\n    max_fix_rounds: 5\n`);
  save(dir, { maxFixRounds: 3 });
  assert.deepEqual((parse(text(dir)) as { settings: unknown }).settings, { statuses: { todo: 'To Do' } });
  assert.match(text(dir), /# ours/);
});

test('an empty settings block is filled in', () => {
  const dir = factory(`${PROJECT}settings:\n`);
  save(dir, { uiPort: 5000 });
  assert.equal(value(dir, 'uiPort')?.value, 5000);
});

test('nothing is written when any value is wrong', () => {
  const dir = factory();
  const bad: Record<string, unknown>[] = [
    { maxFixRounds: 0 },
    { maxFixRounds: 2.5 },
    { maxFixRounds: '3' },
    { maxTokensPerTicket: 1e12 },
    { uiPort: 80 },
    { branchBugfix: 'claude' },
    { branchBugfix: '../x/' },
    { branchBugfix: 'a//' },
    { branchBugfix: '-x/' },
    { label: 'a" OR x = "b' },
    { label: ' x' },
    { compliance: ['iso9001'] },
    { compliance: 'gdpr' },
    { storage: 'floppy' },
    { codeOnlyInActiveSprint: 'yes' },
    { statuses: { todo: 'x' } },
    { __proto__x: 1 },
    { maxTurnsPerStep: 10, uiPort: 1 },
  ];
  for (const values of bad) assert.throws(() => save(dir, values), status(400), JSON.stringify(values));
  for (const values of [null, [], 'x']) assert.throws(() => save(dir, values), status(400));
  assert.equal(text(dir), PROJECT);
});

test('a file that changed since the page read it is not overwritten', () => {
  const dir = factory();
  const { revision } = readSettings(dir);
  writeFileSync(path.join(dir, 'project.yaml'), `${PROJECT}# edited by hand\n`);
  assert.throws(() => saveSettings(dir, { revision, values: { maxFixRounds: 4 } }), status(409));
  assert.throws(() => saveSettings(dir, { values: { maxFixRounds: 4 } }), status(409));
  assert.match(text(dir), /edited by hand/);
});

test('without a project it says to run make init; a broken file is reported, not replaced', () => {
  const empty = mkdtempSync(path.join(tmpdir(), 'settings-'));
  assert.throws(() => readSettings(empty), /make init/);
  const dir = factory();
  writeFileSync(path.join(dir, 'project.yaml'), 'name: [oops\n');
  assert.throws(() => readSettings(dir), /project\.yaml is not valid YAML/);
});
