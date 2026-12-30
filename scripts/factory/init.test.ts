// Tests for `make init` and `make add-repo` (scripts/factory/init.ts). Run with `make test`.
// gh and git are faked: nothing reaches GitHub.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import { getPath, loadConfig } from './config.ts';
import { readProject } from './project.ts';
import { defaultsOf } from './settings.ts';
import { addRepo, checkRepo, checkTools, init, interview, jiraSite, parseRepo, projectYaml, saveKeys, signIn, validate, type Answers, type Run } from './init.ts';
import { TrackerError } from './tracker/http.ts';

const answers = (over: Partial<Answers> = {}): Answers => ({
  name: 'shop',
  tracker: 'linear',
  linearTeam: 'SHOP',
  repos: [
    { url: 'https://github.com/acme/shop-api', role: 'api' },
    { url: 'acme/shop-web', role: 'web' },
  ],
  settings: {},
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

/** An empty factory folder with the template's factory.config.yaml, and its workspace. */
function factory(): string {
  const f = mkdtempSync(path.join(tmpdir(), 'factory-'));
  writeFileSync(path.join(f, 'factory.config.yaml'), 'budgets:\n  max_fix_rounds: 3\n  max_turns_per_step: 60\ngit:\n  branches: { feature: feature/ }\nlabel: claude\n');
  process.env.FACTORY_WORKSPACE = path.join(f, 'workspace');
  return f;
}

test('checkTools reports missing tools and gh login, without running anything real', () => {
  const ok = checkTools(() => ({ status: 0, stdout: 'v1.0' }));
  assert.deepEqual(ok.map((c) => [c.tool, c.ok]), [['git', true], ['claude', true], ['gh', true], ['gh auth', true]]);
  const noGh = checkTools((cmd) => ({ status: cmd === 'gh' ? null : 0, stdout: '' }));
  assert.deepEqual(noGh.map((c) => [c.tool, c.ok]), [['git', true], ['claude', true], ['gh', false]]);
  const loggedOut = checkTools((cmd, args) => ({ status: cmd === 'gh' && args[0] === 'auth' ? 1 : 0, stdout: '' }));
  assert.equal(loggedOut.find((c) => c.tool === 'gh auth')?.ok, false);
});

test('parseRepo accepts URLs, SSH and owner/name', () => {
  for (const s of ['https://github.com/acme/shop-api', 'https://github.com/acme/shop-api.git', 'git@github.com:acme/shop-api.git', 'acme/shop-api', ' acme/shop-api/ ']) {
    assert.deepEqual(parseRepo(s), { owner: 'acme', repo: 'shop-api', url: 'https://github.com/acme/shop-api.git' }, s);
  }
  assert.equal(parseRepo('https://gitlab.com/acme/x'), undefined);
  assert.equal(parseRepo('shop-api'), undefined);
});

test('validate catches bad names, keys, repos, roles, duplicates and settings', () => {
  assert.deepEqual(validate(answers()), []);
  assert.match(validate(answers({ name: 'Shop!' })).join(), /project name/);
  assert.match(validate(answers({ linearTeam: '' })).join(), /Linear team key/);
  assert.match(validate(answers({ tracker: 'jira', jiraSite: 'acme.com', jiraProject: 'SHOP' })).join(), /Jira site/);
  assert.match(validate(answers({ repos: [] })).join(), /at least one/);
  assert.match(validate(answers({ repos: [{ url: 'acme/a', role: 'api' }, { url: 'other/a', role: 'web' }] })).join(), /two repos are named a/);
  assert.match(validate(answers({ repos: [{ url: 'acme/a', role: 'backend' }] })).join(), /role 'backend'/);
  assert.match(validate(answers({ settings: { compliance: ['iso9001'] } })).join(), /Compliance standards: any of gdpr/);
  assert.match(validate(answers({ settings: { maxFixRounds: 0 } })).join(), /Fix rounds: a whole number/);
  assert.match(validate(answers({ settings: { nope: 1 } })).join(), /unknown setting: nope/);
});

test('checkRepo reads the default branch and warns about protection and CI', () => {
  const ok = checkRepo({ url: 'acme/shop-api', role: 'api' }, fakeGh().run);
  assert.deepEqual([ok.reachable, ok.link.default_branch, ok.warnings], [true, 'main', []]);
  const bare = checkRepo({ url: 'acme/shop-api', role: 'api' }, fakeGh({ unprotected: ['acme/shop-api'], noCi: ['acme/shop-api'] }).run);
  assert.equal(bare.warnings.length, 2);
  assert.match(bare.warnings.join(), /branch protection.*GitHub Actions/s);
  assert.equal(checkRepo({ url: 'acme/gone', role: 'api' }, fakeGh({ missing: ['acme/gone'] }).run).reachable, false);
});

test('init writes project.yaml and .mcp.json at the root, clones every repo into workspace/, and refuses a second run', () => {
  const f = factory();
  try {
    const { run, calls } = fakeGh();
    const res = init(f, answers({ settings: { maxFixRounds: 5, maxTurnsPerStep: 60, branchFeature: 'feat/', storage: 'r2' } }), { run });
    const proj = parse(readFileSync(path.join(f, 'project.yaml'), 'utf8')) as Record<string, unknown>;
    assert.deepEqual([proj.name, proj.tracker, proj.board, proj.keys], ['shop', 'linear', { team: 'SHOP' }, ['SHOP']]);
    assert.deepEqual(
      (proj.repos as { name: string; role: string; default_branch: string }[]).map((r) => [r.name, r.role, r.default_branch]),
      [['shop-api', 'api', 'main'], ['shop-web', 'web', 'main']],
    );
    assert.deepEqual(proj.storage, { s3: { provider: 'r2' } });
    assert.deepEqual(JSON.parse(readFileSync(path.join(f, '.mcp.json'), 'utf8')), {
      mcpServers: {
        graph: { type: 'stdio', command: 'graphify-mcp', args: ['${FACTORY_GRAPH}'] },
      },
    });
    assert.ok(existsSync(path.join(f, 'profiles')));
    assert.deepEqual(calls.filter((c) => c[0] === 'git').map((c) => c.at(-1)), [path.join(res.workspace, 'shop-api'), path.join(res.workspace, 'shop-web')]);
    assert.equal(res.workspace, path.join(f, 'workspace'));
    // The answers override the template's defaults without editing factory.config.yaml.
    const cfg = loadConfig(f);
    assert.deepEqual([getPath(cfg, 'budgets.max_fix_rounds'), getPath(cfg, 'git.branches.feature'), getPath(cfg, 'label')], [5, 'feat/', 'claude']);
    assert.deepEqual(proj.settings, { budgets: { max_fix_rounds: 5 }, git: { branches: { feature: 'feat/' } } }, 'only what differs from the template');
    assert.match(readFileSync(path.join(f, 'factory.config.yaml'), 'utf8'), /max_fix_rounds: 3/, 'template file untouched');
    assert.throws(() => init(f, answers(), { run }), /already set up/);
  } finally {
    delete process.env.FACTORY_WORKSPACE;
  }
});

test('a Jira factory keeps its site and project; agents get no tracker server', () => {
  const f = factory();
  try {
    init(f, answers({ tracker: 'jira', jiraSite: 'acme.atlassian.net', jiraProject: 'OPS' }), { run: fakeGh().run, clone: false });
    const p = readProject(f);
    assert.deepEqual([p.board, p.keys], [{ site: 'acme.atlassian.net', project: 'OPS' }, ['OPS']]);
    const mcp = JSON.parse(readFileSync(path.join(f, '.mcp.json'), 'utf8')) as { mcpServers: object };
    assert.deepEqual(Object.keys(mcp.mcpServers), ['graph']);
  } finally {
    delete process.env.FACTORY_WORKSPACE;
  }
});

test('init refuses unreachable repos and writes nothing', () => {
  const f = factory();
  try {
    assert.throws(() => init(f, answers(), { run: fakeGh({ missing: ['acme/shop-web'] }).run, clone: false }), /can't reach.*shop-web/);
    assert.equal(existsSync(path.join(f, 'project.yaml')), false);
  } finally {
    delete process.env.FACTORY_WORKSPACE;
  }
});

test('docs and database are repo types, also under their other names', () => {
  const linked = (role: string) => checkRepo({ url: 'acme/x', role }, fakeGh({ noCi: ['acme/x'] }).run);
  for (const [typed, role] of [['docs', 'docs'], ['documentation', 'docs'], ['Database', 'database'], ['db', 'database'], ['api', 'api']]) {
    assert.deepEqual(validate(answers({ repos: [{ url: 'acme/x', role: typed }] })), [], typed);
    assert.equal(linked(typed).link.role, role);
  }
  assert.match(validate(answers({ repos: [{ url: 'acme/x', role: 'constructor' }] })).join(), /role 'constructor'.*database, docs/);
  assert.match(linked('database').warnings.join(), /GitHub Actions/);
  assert.deepEqual(linked('docs').warnings, [], 'a docs repo has no tests that need services');
});

test('add-repo links one more repo, keeps the comments and refuses duplicates', () => {
  const f = factory();
  try {
    const { run } = fakeGh();
    init(f, answers(), { run, clone: false });
    const c = addRepo(f, { url: 'acme/shop-mobile', role: 'mobile' }, { run, clone: false });
    assert.equal(c.link.name, 'shop-mobile');
    assert.deepEqual(readProject(f).repos.map((r) => r.name), ['shop-api', 'shop-web', 'shop-mobile']);
    assert.match(readFileSync(path.join(f, 'project.yaml'), 'utf8'), /^# This factory's project/);
    assert.throws(() => addRepo(f, { url: 'other/shop-web', role: 'web' }, { run, clone: false }), /two repos are named shop-web/);
    assert.throws(() => addRepo(f, { url: 'acme/gone', role: 'api' }, { run: fakeGh({ missing: ['acme/gone'] }).run, clone: false }), /can't reach/);
  } finally {
    delete process.env.FACTORY_WORKSPACE;
  }
});

test('interview takes any number of repos, re-asks on bad input, and asks no settings', async () => {
  const replies = [
    '', // project name: default
    'linear', 'shop',
    'acme/a', 'api', 'not a repo', 'acme/gone', 'web', 'acme/b', 'web', 'acme/c', 'lib', '',
  ];
  const asked: string[] = [];
  const ask = async (q: string, fallback: string): Promise<string> => (asked.push(q), replies.shift() || fallback);
  const log = console.log;
  console.log = () => {};
  try {
    const { answers: a, checks } = await interview(ask, 'shop', fakeGh({ missing: ['acme/gone'] }).run);
    assert.deepEqual([a.name, a.linearTeam], ['shop', 'SHOP']);
    assert.deepEqual(a.repos.map((r) => r.url), ['acme/a', 'acme/b', 'acme/c']);
    assert.equal(checks.length, 3);
    assert.deepEqual(a.settings, {}, 'the defaults apply; people change them in the Factory UI');
    assert.doesNotMatch(asked.join('\n'), /compliance|storage|budget|rounds|branch|port/i);
    const proj = parse(projectYaml(a, [], defaultsOf(factory()))) as Record<string, unknown>;
    assert.deepEqual([proj.compliance, proj.storage, proj.settings], [[], { s3: { provider: 'hetzner' } }, undefined]);
    assert.deepEqual(validate(a), []);
  } finally {
    console.log = log;
  }
});

test('jiraSite reads a site as people paste it, and refuses what is not Jira Cloud', () => {
  for (const s of ['acme.atlassian.net', 'https://acme.atlassian.net', ' https://Acme.atlassian.net/jira/software/projects/SHOP/boards/1 ', 'acme.atlassian.net/', 'acme']) assert.equal(jiraSite(s), 'acme.atlassian.net', s);
  for (const s of ['', 'https://', 'jira.acme.com', 'acme.atlassian.com', 'a b', 'evil.com/acme.atlassian.net', 'me@acme.atlassian.net']) assert.equal(jiraSite(s), undefined, s);
});

test('interview checks the Jira site and project key before it signs in', async () => {
  const replies = ['', 'jira', 'jira.acme.com', 'https://acme.atlassian.net/jira', 'my board', 'shop'];
  const log = console.log;
  console.log = () => {};
  const stop = new Error('stop here');
  try {
    await assert.rejects(
      interview(async (_q, fallback) => replies.shift() || fallback, 'shop', fakeGh().run, async (a) => {
        assert.deepEqual([a.jiraSite, a.jiraProject], ['acme.atlassian.net', 'SHOP']);
        throw stop;
      }),
      stop,
    );
  } finally {
    console.log = log;
  }
});

test('signIn keeps the token and asks for the board when Jira gave no answer or has no such project', async () => {
  const f = factory();
  const saved = { email: process.env.JIRA_EMAIL, token: process.env.JIRA_API_TOKEN };
  delete process.env.JIRA_EMAIL;
  delete process.env.JIRA_API_TOKEN;
  const log = console.log;
  console.log = () => {};
  const replies = ['me@acme.dev', 'acme', 'nope', '', 'shop'];
  let secrets = 0;
  const tried: string[] = [];
  const a = answers({ tracker: 'jira', linearTeam: undefined, jiraSite: 'acmee.atlassian.net', jiraProject: 'SHOPP' });
  try {
    await signIn(
      f,
      async (_q, fallback) => replies.shift() || fallback,
      async () => `token${++secrets}`,
      async (_f, x, keys) => {
        tried.push(`${x.jiraSite} ${x.jiraProject} ${keys.JIRA_API_TOKEN}`);
        if (x.jiraSite !== 'acme.atlassian.net') throw new TrackerError(0, 'no answer');
        if (x.jiraProject !== 'SHOP') throw new TrackerError(404, 'no project');
        return [];
      },
    )(a);
    assert.deepEqual(tried, ['acmee.atlassian.net SHOPP token1', 'acme.atlassian.net NOPE token1', 'acme.atlassian.net SHOP token1']);
    assert.deepEqual([a.jiraSite, a.jiraProject], ['acme.atlassian.net', 'SHOP']);
  } finally {
    console.log = log;
    if (saved.email !== undefined) process.env.JIRA_EMAIL = saved.email;
    if (saved.token !== undefined) process.env.JIRA_API_TOKEN = saved.token;
    delete process.env.FACTORY_WORKSPACE;
  }
});

test('signIn asks until the key works, then saves it for the owner only', async () => {
  const f = factory();
  const env = path.join(f, '.env');
  writeFileSync(env, '# mine\nOTHER=1\nLINEAR_API_KEY=old\n', { mode: 0o644 });
  const typed = ['wrong', 'right'];
  const tried: (string | undefined)[] = [];
  const said: string[] = [];
  const log = console.log;
  console.log = (l: string) => void said.push(l);
  const saved = process.env.LINEAR_API_KEY;
  delete process.env.LINEAR_API_KEY;
  try {
    await signIn(f, async () => '', async () => typed.shift() ?? '', async (_f, _a, keys) => {
      tried.push(keys.LINEAR_API_KEY);
      if (keys.LINEAR_API_KEY !== 'right') throw new Error('401');
      return ['ok'];
    })(answers());
    assert.deepEqual(tried, ['old', 'wrong', 'right']);
    assert.equal(readFileSync(env, 'utf8'), '# mine\nOTHER=1\nLINEAR_API_KEY=right\n');
    assert.equal(statSync(env).mode & 0o777, 0o600);
    assert.ok(!said.join().includes('right'), 'the key is never printed');
    assert.throws(() => saveKeys(f, { LINEAR_API_KEY: 'a\nEVIL=1' }), /copy it again/);
    await assert.rejects(signIn(f, async () => '', async () => 'x', async () => Promise.reject(new Error('401')))(answers()), /could not sign in/);
  } finally {
    console.log = log;
    if (saved !== undefined) process.env.LINEAR_API_KEY = saved;
    delete process.env.FACTORY_WORKSPACE;
  }
});
