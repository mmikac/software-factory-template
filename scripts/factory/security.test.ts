// Tests for the ticket security checks (scripts/factory/security.ts).
// Secret-like values are built at runtime so this file holds no literal token.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { addedDeps, licenseVerdict, parseAudit, scanSecrets, securityCheck, toMarkdown } from './security.ts';
import { createWorktrees, type Exec } from './workspace.ts';

const AWS = 'AKIA' + 'Q'.repeat(16);
const GH = 'ghp' + '_' + 'a1'.repeat(20);
const POLICY = { allow: ['MIT', 'Apache-2.0', 'ISC'], deny: ['GPL', 'AGPL'] };

const sh = (cwd: string, ...args: string[]): string => {
  const r = spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

test('scanSecrets finds secrets on added lines only, with line numbers, redacted', () => {
  const diff = [
    'diff --git a/src/a.ts b/src/a.ts',
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -1,0 +10,2 @@',
    `-const old = '${AWS}';`,
    `+const key = '${AWS}';`,
    `+const t = "${GH}";`,
  ].join('\n');
  const f = scanSecrets(diff);
  assert.deepEqual(
    f.map((x) => [x.severity, x.message.split(' (')[0]]),
    [
      ['block', 'AWS access key id in src/a.ts:10'],
      ['block', 'GitHub token in src/a.ts:11'],
    ],
  );
  assert.ok(f.every((x) => !x.message.includes(AWS) && !x.message.includes(GH)));
});

test('scanSecrets flags credentials and env files, but not placeholders or examples', () => {
  const diff = ['+++ b/config.ts', '@@ -0,0 +1,3 @@', `+password: "${'s3cr3t-'.repeat(3)}"`, '+apiKey = "changeme"', '+secret: "${SECRET_FROM_ENV}"'].join('\n');
  const f = scanSecrets(diff, [
    { file: '.env', text: 'A=1' },
    { file: '.env.example', text: 'A=' },
    { file: 'k.pem', text: '-----BEGIN RSA PRIVATE ' + 'KEY-----\nabc' },
  ]);
  const msgs = f.map((x) => `${x.severity} ${x.message}`);
  assert.equal(msgs.length, 3, msgs.join('\n'));
  assert.match(msgs[0], /^warn hard-coded credential in config\.ts:1/);
  assert.match(msgs[1], /^block private key in k\.pem:1/);
  assert.match(msgs[2], /^block \.env: an env file/);
});

test('parseAudit reads pnpm and npm audit JSON', () => {
  const pnpm = parseAudit(JSON.stringify({ advisories: { 1: { module_name: 'lodash', severity: 'high', title: 'Prototype pollution', github_advisory_id: 'GHSA-1' } } }));
  assert.deepEqual(pnpm, [{ key: 'lodash:GHSA-1', severity: 'high', text: 'lodash: Prototype pollution' }]);
  const npm = parseAudit(
    JSON.stringify({ vulnerabilities: { a: { name: 'a', severity: 'moderate', via: ['b', { title: 'ReDoS', url: 'https://x/GHSA-2', severity: 'moderate' }] } } }),
  );
  assert.deepEqual(npm, [{ key: 'a:https://x/GHSA-2', severity: 'moderate', text: 'a: ReDoS (https://x/GHSA-2)' }]);
  assert.throws(() => parseAudit('ERR_PNPM_AUDIT'), /not JSON/);
});

test('licenseVerdict applies the policy to SPDX expressions', () => {
  assert.equal(licenseVerdict('MIT', POLICY), 'ok');
  assert.equal(licenseVerdict('(MIT OR GPL-3.0)', POLICY), 'ok');
  assert.equal(licenseVerdict('MIT AND GPL-2.0', POLICY), 'block');
  assert.equal(licenseVerdict('AGPL-3.0-only', POLICY), 'block');
  assert.equal(licenseVerdict('WTFPL', POLICY), 'warn');
  assert.equal(licenseVerdict(undefined, POLICY), 'warn');
});

test('addedDeps lists only new dependencies of any kind', () => {
  const base = JSON.stringify({ dependencies: { a: '1' } });
  const head = JSON.stringify({ dependencies: { a: '2', b: '^1' }, devDependencies: { c: '3' } });
  assert.deepEqual(addedDeps(base, head), { b: '^1', c: '3' });
  assert.deepEqual(addedDeps(undefined, head), { a: '2', b: '^1', c: '3' });
});

// ---- securityCheck on a real ticket worktree ---------------------------------------

let hub = '';
let prevWs: string | undefined;

before(() => {
  hub = mkdtempSync(path.join(tmpdir(), 'sec-hub-'));
  prevWs = process.env.FACTORY_WORKSPACE;
  process.env.FACTORY_WORKSPACE = path.join(hub, '..', `${path.basename(hub)}-ws`);
  writeFileSync(path.join(hub, 'factory.config.yaml'), 'git:\n  branch_prefix: claude/\nsecurity:\n  licenses:\n    allow: [MIT]\n    deny: [GPL]\n');
  mkdirSync(path.join(hub, 'projects/shop/profiles'), { recursive: true });
  const bare = path.join(hub, '..', `${path.basename(hub)}-origin`, 'api.git');
  mkdirSync(bare, { recursive: true });
  sh(bare, 'init', '-q', '--bare', '-b', 'main');
  const seed = mkdtempSync(path.join(tmpdir(), 'seed-'));
  sh(seed, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(seed, 'package.json'), JSON.stringify({ name: 'api', dependencies: { a: '1.0.0' } }));
  writeFileSync(path.join(seed, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
  sh(seed, 'add', '.');
  sh(seed, 'commit', '-q', '-m', 'init');
  sh(seed, 'push', '-q', bare, 'main');
  writeFileSync(
    path.join(hub, 'projects/shop/project.yaml'),
    `tracker: linear\nboard: { team: SHOP }\nkeys: [SHOP]\nrepos:\n  - { name: api, owner: acme, repo: api, url: ${bare}, role: api, default_branch: main }\n`,
  );
});

after(() => {
  if (prevWs === undefined) delete process.env.FACTORY_WORKSPACE;
  else process.env.FACTORY_WORKSPACE = prevWs;
});

test('securityCheck reports new secrets, only new advisories, and new licenses; blocks on any block', () => {
  const r0 = createWorktrees(hub, 'shop', 'SHOP-1', [], undefined, () => ({ status: 0, out: '' }));
  const wt = path.join(r0.dir, 'api');
  writeFileSync(path.join(wt, 'package.json'), JSON.stringify({ name: 'api', dependencies: { a: '1.0.0', gpl: '^2', ok: '^1' } }));
  writeFileSync(path.join(wt, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n# changed\n');
  writeFileSync(path.join(wt, 'conf.ts'), `export const k = '${AWS}';\n`);
  sh(wt, 'add', '.');
  sh(wt, 'commit', '-q', '-m', 'change');

  const calls: string[] = [];
  const exec: Exec = (cmd, args, cwd) => {
    if (cmd === 'git') {
      const r = spawnSync(cmd, args, { cwd, encoding: 'utf8' });
      return { status: r.status, out: `${r.stdout}${r.stderr}`.trim() };
    }
    calls.push(`${cmd} ${args[0]}`);
    if (cmd === 'pnpm') {
      const old = { 1: { module_name: 'a', severity: 'critical', title: 'old', github_advisory_id: 'GHSA-old' } };
      const fresh = { 2: { module_name: 'gpl', severity: 'high', title: 'new', github_advisory_id: 'GHSA-new' } };
      return { status: 1, out: JSON.stringify({ advisories: cwd.endsWith('-base') ? old : { ...old, ...fresh } }) };
    }
    if (cmd === 'npm') return { status: 0, out: JSON.stringify(args[1].startsWith('gpl@') ? 'GPL-3.0' : 'MIT') };
    return { status: null, out: '' }; // gitleaks not installed
  };
  const r = securityCheck(hub, 'shop', 'shop-1', exec);
  assert.equal(r.blocked, true);
  assert.equal(r.repos.length, 1);
  const msgs = r.repos[0].findings.map((f) => `${f.severity} ${f.check}: ${f.message}`);
  assert.equal(msgs.length, 3, msgs.join('\n'));
  assert.match(msgs[0], /^block secrets: AWS access key id in conf\.ts:1/);
  assert.match(msgs[1], /^block dependencies: new high advisory: gpl: new/);
  assert.match(msgs[2], /^block licenses: gpl@\^2 \(package\.json\): license GPL-3\.0 is not allowed/);
  assert.deepEqual(calls.sort(), ['gitleaks version', 'npm view', 'npm view', 'pnpm audit', 'pnpm audit']);
  const md = toMarkdown(r);
  assert.match(md, /BLOCKED/);
  assert.match(md, /\*\*api\*\* \(vs main\): secret scan \(built-in patterns\); pnpm audit \(advisories new in this change: 1\); license check \(2 new dependencies\)/);
  assert.ok(!md.includes(AWS));
});

test('securityCheck skips the audit when no manifest changed, and passes clean changes', () => {
  const r0 = createWorktrees(hub, 'shop', 'SHOP-2', [], undefined, () => ({ status: 0, out: '' }));
  writeFileSync(path.join(r0.dir, 'api', 'feature.ts'), 'export const x = 1;\n');
  const r = securityCheck(hub, 'shop', 'SHOP-2', (cmd, args, cwd) => {
    if (cmd !== 'git') return { status: null, out: '' };
    const g = spawnSync(cmd, args, { cwd, encoding: 'utf8' });
    return { status: g.status, out: g.stdout.trim() };
  });
  assert.equal(r.blocked, false);
  assert.deepEqual(r.repos[0].findings, []);
  assert.match(r.repos[0].ran.join(), /no manifest or lockfile changed/);
});
