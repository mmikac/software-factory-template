// Tests for `make add-project` (scripts/factory/add-project.ts). Run with `make test`.
// gh and git are faked: nothing reaches GitHub.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import { addProject, checkRepo, interview, parseRepo, validate, type Answers, type Run } from './add-project.ts';
import { listProjects } from './projects.ts';

const answers = (over: Partial<Answers> = {}): Answers => ({
  name: 'shop',
  tracker: 'linear',
  linearTeam: 'SHOP',
  repos: [
    { url: 'https://github.com/acme/shop-api', role: 'api' },
    { url: 'acme/shop-web', role: 'web' },
  ],
  compliance: ['gdpr'],
  storage: 'r2',
  ...over,
});

/** A fake gh: every repo exists on main, is protected and has CI, unless listed. */
function fakeGh(opts: { missing?: string[]; unprotected?: string[]; noCi?: string[] } = {}): { run: Run; calls: string[][] } {
  const calls: string[][] = [];
  const run: Run = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === 'git') return { status: 0, stdout: '' };
    const repo = (args[1] ?? '').split('/').slice(1, 3).join('/');
    if (opts.missing?.includes(repo)) return { status: 1, stdout: '' };
    if (args[1]?.endsWith('/protection')) return { status: opts.unprotected?.includes(repo) ? 1 : 0, stdout: '' };
    if (args[1]?.endsWith('/actions/workflows')) return { status: 0, stdout: opts.noCi?.includes(repo) ? '0' : '2' };
    return { status: 0, stdout: 'main' };
  };
  return { run, calls };
}

test('parseRepo accepts URLs, SSH and owner/name', () => {
  for (const s of ['https://github.com/acme/shop-api', 'https://github.com/acme/shop-api.git', 'git@github.com:acme/shop-api.git', 'acme/shop-api', ' acme/shop-api/ ']) {
    assert.deepEqual(parseRepo(s), { owner: 'acme', repo: 'shop-api', url: 'https://github.com/acme/shop-api.git' }, s);
  }
  assert.equal(parseRepo('https://gitlab.com/acme/x'), undefined);
  assert.equal(parseRepo('shop-api'), undefined);
});

test('validate catches bad names, keys, repos, roles and duplicates', () => {
  assert.deepEqual(validate(answers(), []), []);
  assert.match(validate(answers({ name: 'Shop!' }), []).join(), /project name/);
  assert.match(validate(answers(), ['shop']).join(), /already exists/);
  assert.match(validate(answers({ linearTeam: '' }), []).join(), /Linear team key/);
  assert.match(validate(answers({ tracker: 'jira', jiraSite: 'acme.com', jiraProject: 'SHOP' }), []).join(), /Jira site/);
  assert.match(validate(answers({ repos: [] }), []).join(), /at least one/);
  assert.match(validate(answers({ repos: [{ url: 'acme/a', role: 'api' }, { url: 'other/a', role: 'web' }] }), []).join(), /two repos are named a/);
  assert.match(validate(answers({ repos: [{ url: 'acme/a', role: 'backend' }] }), []).join(), /role 'backend'/);
  assert.match(validate(answers({ compliance: ['iso9001'] }), []).join(), /compliance 'iso9001'/);
});

test('checkRepo reads the default branch and warns about protection and CI', () => {
  const ok = checkRepo({ url: 'acme/shop-api', role: 'api' }, fakeGh().run);
  assert.deepEqual([ok.reachable, ok.link.default_branch, ok.warnings], [true, 'main', []]);
  const bare = checkRepo({ url: 'acme/shop-api', role: 'api' }, fakeGh({ unprotected: ['acme/shop-api'], noCi: ['acme/shop-api'] }).run);
  assert.equal(bare.warnings.length, 2);
  assert.match(bare.warnings.join(), /branch protection.*GitHub Actions/s);
  assert.equal(checkRepo({ url: 'acme/gone', role: 'api' }, fakeGh({ missing: ['acme/gone'] }).run).reachable, false);
});

test('addProject writes project.yaml and .mcp.json, and clones every repo into the workspace', () => {
  const hub = mkdtempSync(path.join(tmpdir(), 'add-hub-'));
  process.env.FACTORY_WORKSPACE = path.join(hub, '..', `${path.basename(hub)}-ws`);
  try {
    const { run, calls } = fakeGh();
    const res = addProject(hub, answers(), { run });
    const proj = parse(readFileSync(path.join(res.dir, 'project.yaml'), 'utf8')) as Record<string, unknown>;
    assert.equal(proj.tracker, 'linear');
    assert.deepEqual(proj.board, { team: 'SHOP' });
    assert.deepEqual(proj.keys, ['SHOP']);
    assert.deepEqual(
      (proj.repos as { name: string; role: string; default_branch: string }[]).map((r) => [r.name, r.role, r.default_branch]),
      [['shop-api', 'api', 'main'], ['shop-web', 'web', 'main']],
    );
    assert.deepEqual(proj.storage, { s3: { provider: 'r2' } });
    assert.deepEqual(JSON.parse(readFileSync(path.join(res.dir, '.mcp.json'), 'utf8')), {
      mcpServers: {
        linear: { type: 'http', url: 'https://mcp.linear.app/mcp' },
        graph: { type: 'stdio', command: 'graphify-mcp', args: ['${FACTORY_GRAPH}'] },
      },
    });
    assert.ok(existsSync(path.join(res.dir, 'profiles')));
    const clones = calls.filter((c) => c[0] === 'git').map((c) => c.at(-1));
    assert.deepEqual(clones, [path.join(res.workspace, 'shop-api'), path.join(res.workspace, 'shop-web')]);
    assert.equal(res.workspace, path.join(process.env.FACTORY_WORKSPACE, 'shop'));
    assert.deepEqual(listProjects(hub).map((p) => p.name), ['shop']);
    assert.throws(() => addProject(hub, answers(), { run }), /already exists/);
  } finally {
    delete process.env.FACTORY_WORKSPACE;
  }
});

test('a Jira project gets the Atlassian MCP server', () => {
  const hub = mkdtempSync(path.join(tmpdir(), 'add-hub-'));
  process.env.FACTORY_WORKSPACE = path.join(hub, 'ws');
  try {
    const res = addProject(hub, answers({ tracker: 'jira', jiraSite: 'acme.atlassian.net', jiraProject: 'OPS' }), { run: fakeGh().run, clone: false });
    const proj = parse(readFileSync(path.join(res.dir, 'project.yaml'), 'utf8')) as Record<string, unknown>;
    assert.deepEqual(proj.board, { site: 'acme.atlassian.net', project: 'OPS' });
    assert.deepEqual(proj.keys, ['OPS']);
    const mcp = JSON.parse(readFileSync(path.join(res.dir, '.mcp.json'), 'utf8')) as { mcpServers: Record<string, { url: string }> };
    assert.equal(mcp.mcpServers.atlassian.url, 'https://mcp.atlassian.com/v2/mcp?tools=all');
  } finally {
    delete process.env.FACTORY_WORKSPACE;
  }
});

test('addProject refuses unreachable repos and writes nothing', () => {
  const hub = mkdtempSync(path.join(tmpdir(), 'add-hub-'));
  assert.throws(() => addProject(hub, answers(), { run: fakeGh({ missing: ['acme/shop-web'] }).run, clone: false }), /can't reach.*shop-web/);
  assert.equal(existsSync(path.join(hub, 'projects', 'shop')), false);
});

test('interview takes any number of repos and re-asks on bad input', async () => {
  const replies = ['shop', 'linear', 'shop', 'acme/a', 'api', 'not a repo', 'acme/gone', 'web', 'acme/b', 'web', 'acme/c', 'lib', '', 'gdpr, hipaa', 'aws'];
  const ask = async (): Promise<string> => replies.shift() ?? '';
  const log = console.log;
  console.log = () => {};
  try {
    const { answers: a, checks } = await interview(ask, fakeGh({ missing: ['acme/gone'] }).run);
    assert.equal(a.linearTeam, 'SHOP');
    assert.deepEqual(a.repos.map((r) => r.url), ['acme/a', 'acme/b', 'acme/c']);
    assert.equal(checks.length, 3);
    assert.deepEqual(a.compliance, ['gdpr', 'hipaa']);
    assert.equal(a.storage, 'aws');
  } finally {
    console.log = log;
  }
});
