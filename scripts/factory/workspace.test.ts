// Tests for ticket worktrees in linked repos and their checks (scripts/factory/workspace.ts).
// Uses real git against local bare repos standing in for GitHub; profile commands are faked.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { validateProfile } from './profile.ts';
import { branchFor, createWorktrees, hasWork, listWorktrees, removeWorktrees, runChecks } from './workspace.ts';

const sh = (cwd: string, ...args: string[]): string => {
  const r = spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

let hub = '';
let prevWs: string | undefined;

/** A bare "GitHub" repo with one commit on main. */
function origin(name: string): string {
  const bare = path.join(hub, '..', `${path.basename(hub)}-origin`, `${name}.git`);
  mkdirSync(bare, { recursive: true });
  sh(bare, 'init', '-q', '--bare', '-b', 'main');
  const seed = mkdtempSync(path.join(tmpdir(), 'seed-'));
  sh(seed, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(seed, 'README.md'), `# ${name}\n`);
  sh(seed, 'add', '.');
  sh(seed, 'commit', '-q', '-m', 'init');
  sh(seed, 'push', '-q', bare, 'main');
  return bare;
}

function profile(repo: string, approved: boolean, check: string[] = ['make test'], setup: string[] = []): void {
  const file = path.join(hub, 'projects/shop/profiles', `${repo}.yaml`);
  writeFileSync(file, `repo: ${repo}\napproved: ${approved}\nsetup: ${JSON.stringify(setup)}\ncheck: ${JSON.stringify(check)}\nci_only: ["integration tests"]\n`);
}

before(() => {
  hub = mkdtempSync(path.join(tmpdir(), 'ws-hub-'));
  prevWs = process.env.FACTORY_WORKSPACE;
  process.env.FACTORY_WORKSPACE = path.join(hub, '..', `${path.basename(hub)}-ws`);
  writeFileSync(path.join(hub, 'factory.config.yaml'), 'git:\n  branch_prefix: claude/\n');
  mkdirSync(path.join(hub, 'projects/shop/profiles'), { recursive: true });
  const api = origin('api');
  const web = origin('web');
  writeFileSync(
    path.join(hub, 'projects/shop/project.yaml'),
    `tracker: linear\nboard: { team: SHOP }\nkeys: [SHOP]\nrepos:\n` +
      `  - { name: api, owner: acme, repo: api, url: ${api}, role: api, default_branch: main }\n` +
      `  - { name: web, owner: acme, repo: web, url: ${web}, role: web, default_branch: main }\n`,
  );
});

after(() => {
  if (prevWs === undefined) delete process.env.FACTORY_WORKSPACE;
  else process.env.FACTORY_WORKSPACE = prevWs;
});

test('branchFor uses the configured prefix and a slug of the ticket', () => {
  assert.equal(branchFor(hub, 'SHOP-12'), 'claude/shop-12');
});

test('createWorktrees makes one worktree per repo on the ticket branch, and runs setup only for approved profiles', () => {
  profile('api', true, ['make test'], ['pnpm install']);
  profile('web', false);
  const ran: string[] = [];
  const res = createWorktrees(hub, 'shop', 'shop-7', [], undefined, (cmd, cwd) => {
    ran.push(`${path.basename(cwd)}: ${cmd}`);
    return { status: 0, out: '' };
  });
  assert.deepEqual(res.created, ['api', 'web']);
  assert.equal(res.branch, 'claude/shop-7');
  for (const repo of ['api', 'web']) {
    const dir = path.join(res.dir, repo);
    assert.ok(existsSync(path.join(dir, 'README.md')), repo);
    assert.equal(sh(dir, 'branch', '--show-current'), 'claude/shop-7');
  }
  assert.deepEqual(ran, ['api: pnpm install']);
  assert.match(res.setupWarnings.join(), /web: profile not approved/);
  const ticket = JSON.parse(readFileSync(path.join(res.dir, 'ticket.json'), 'utf8')) as { repos: string[] };
  assert.deepEqual(ticket.repos, ['api', 'web']);
  // Idempotent.
  assert.deepEqual(createWorktrees(hub, 'shop', 'SHOP-7', [], undefined, () => ({ status: 0, out: '' })).existing, ['api', 'web']);
});

test('createWorktrees can take only some repos, and refuses tickets from another board', () => {
  const res = createWorktrees(hub, 'shop', 'SHOP-8', ['web'], undefined, () => ({ status: 0, out: '' }));
  assert.deepEqual(res.created, ['web']);
  assert.throws(() => createWorktrees(hub, 'shop', 'SHOP-9', ['mobile']), /not repos of shop: mobile/);
  assert.throws(() => createWorktrees(hub, 'shop', 'CRM-1'), /not on shop's board/);
});

test('runChecks runs approved profile checks only where there is work, and fails on unapproved profiles', () => {
  const api = listWorktrees(hub, 'shop').find((w) => w.ticket === 'SHOP-7' && w.repo === 'api')?.dir ?? '';
  const web = listWorktrees(hub, 'shop').find((w) => w.ticket === 'SHOP-7' && w.repo === 'web')?.dir ?? '';
  assert.equal(hasWork(api, 'main'), false);
  assert.match(runChecks(hub, 'shop', 'SHOP-7').report.join(), /nothing to check/);

  writeFileSync(path.join(api, 'a.ts'), 'export const a = 1;\n');
  assert.equal(hasWork(api, 'main'), true, 'uncommitted change');
  const calls: string[] = [];
  const pass = runChecks(hub, 'shop', 'SHOP-7', undefined, (cmd) => (calls.push(cmd), { status: 0, out: '' }));
  assert.equal(pass.ok, true);
  assert.deepEqual(calls, ['make test']);
  assert.match(pass.report.join('\n'), /CI must confirm: integration tests/);

  const fail = runChecks(hub, 'shop', 'SHOP-7', undefined, () => ({ status: 1, out: 'boom' }));
  assert.equal(fail.ok, false);
  assert.match(fail.report.join('\n'), /FAIL SHOP-7\/api: make test\nboom/);

  sh(api, 'add', '.');
  sh(api, 'commit', '-q', '-m', 'feat');
  assert.equal(hasWork(api, 'main'), true, 'commit ahead of origin/main');

  writeFileSync(path.join(web, 'b.ts'), 'export const b = 1;\n');
  const unapproved = runChecks(hub, 'shop', 'SHOP-7', undefined, () => ({ status: 0, out: '' }));
  assert.equal(unapproved.ok, false);
  assert.match(unapproved.report.join(), /SHOP-7\/web: profile not approved/);
});

test('removeWorktrees refuses uncommitted work unless forced, and keeps branches', () => {
  assert.throws(() => removeWorktrees(hub, 'shop', 'SHOP-7'), /uncommitted changes/);
  assert.deepEqual(removeWorktrees(hub, 'shop', 'SHOP-7', true), ['api', 'web']);
  assert.equal(listWorktrees(hub, 'shop').filter((w) => w.ticket === 'SHOP-7').length, 0);
  const clone = path.join(process.env.FACTORY_WORKSPACE ?? '', 'shop', 'api');
  assert.match(sh(clone, 'branch', '--list', 'claude/shop-7'), /claude\/shop-7/);
});

test('validateProfile', () => {
  assert.deepEqual(validateProfile({ repo: 'api', approved: false, check: ['make test'] }, 'api'), []);
  assert.match(validateProfile({ repo: 'api', approved: 'yes', check: [] }, 'api').join(), /approved.*check needs/);
  assert.match(validateProfile({ repo: 'web', approved: true, check: ['x'] }, 'api').join(), /expected 'api'/);
  assert.match(validateProfile({ repo: 'api', approved: true, check: 'make test' }, 'api').join(), /check must be a list/);
});
