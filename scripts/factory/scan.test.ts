// Tests for make scan (scripts/factory/scan.ts): real git repos in temporary folders, a fake
// scout and a fake gh. The last two run the whole command with a fake `claude`.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import type { AgentRequest } from './claude.ts';
import { silent } from './progress.ts';
import { scan, type ScanDeps } from './scan.ts';
import { lock } from './store.ts';
import type { Exec } from './workspace.ts';

const GIT = ['-c', 'user.email=t@example.com', '-c', 'user.name=t'];
const git = (cwd: string, ...args: string[]): string => {
  const r = spawnSync('git', [...GIT, ...args], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const commit = (dir: string, file: string, text = 'x'): void => {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), text);
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', file);
};
const GOOD = { language: 'typescript', setup: ['pnpm install'], check: ['pnpm test'], ci_only: [], services: [], conventions: [], sensitive_paths: [], skills: [], links: [], notes: '' };

/** A factory with `repos` linked and cloned, each with an origin that can move on. */
function setup(repos = ['api', 'web']) {
  const base = mkdtempSync(path.join(tmpdir(), 'scan-'));
  const factory = path.join(base, 'factory');
  const make = (name: string): string => {
    const seed = path.join(base, `${name}-origin`);
    mkdirSync(seed);
    git(seed, 'init', '-q', '-b', 'main');
    commit(seed, 'README.md');
    return seed;
  };
  const origin = make('factory');
  git(origin, 'config', 'receive.denyCurrentBranch', 'ignore');
  commit(origin, 'factory.config.yaml', 'git: { branches: { chore: chore/ } }\nbudgets: { max_turns_per_step: 9 }\n');
  commit(origin, '.gitignore', 'workspace/\n.factory/\nnode_modules\nbin/\n');
  commit(origin, 'project.yaml', `name: shop\ntracker: linear\nkeys: [SHOP]\nrepos:\n${repos.map((r) => `  - { name: ${r}, owner: a, repo: ${r}, url: x, role: ${r === 'docs' ? 'docs' : 'api'}, default_branch: main }\n`).join('')}`);
  git(base, 'clone', '-q', origin, 'factory');
  const origins = Object.fromEntries(repos.map((r) => [r, make(r)]));
  mkdirSync(path.join(factory, 'workspace'));
  for (const r of repos) git(path.join(factory, 'workspace'), 'clone', '-q', origins[r], r);

  const asked: AgentRequest[] = [];
  const logs: string[] = [];
  const w = { prs: [] as string[], prState: 'OPEN', answer: (_r: AgentRequest): unknown => GOOD, running: 0, most: 0 };
  const exec: Exec = (cmd, args, cwd) => {
    if (cmd === 'gh') {
      if (args[1] === 'view') return { status: 0, out: w.prState };
      w.prs.push(args[args.indexOf('--head') + 1]);
      return { status: 0, out: `https://github.com/a/factory/pull/${w.prs.length}` };
    }
    const r = spawnSync(cmd, [...GIT, ...args], { cwd, encoding: 'utf8' });
    return { status: r.status, out: `${r.stdout}${r.stderr}`.trim() };
  };
  let clock = 0;
  const deps: ScanDeps = {
    agent: (hear) => async (req) => {
      asked.push(req);
      w.most = Math.max(w.most, ++w.running);
      hear('Read package.json');
      await new Promise((r) => setTimeout(r, 5));
      w.running -= 1;
      return { text: '', data: w.answer(req), sessionId: 's1', tokens: 1000 };
    },
    exec,
    now: () => new Date(Date.UTC(2026, 0, 1) + 1000 * ++clock), // each PR's branch is named after its second
    progress: { ...silent, log: (l) => void logs.push(l) },
  };
  const repoOf = (r: AgentRequest): string | undefined => /Name: (\S+)/.exec(r.prompt)?.[1];
  const inPr = (repo: string): Record<string, unknown> => parse(git(origin, 'show', `${w.prs.at(-1)}:profiles/${repo}.yaml`)) as Record<string, unknown>;
  const filesInPr = (): string[] => git(origin, 'diff', '--name-only', `main...${w.prs.at(-1)}`).split('\n');
  return { factory, origin, origins, w, asked, logs, repoOf, inPr, filesInPr, run: (opts: Parameters<typeof scan>[1] = {}) => scan(factory, opts, deps) };
}

test('each repo is read once by its own scout, and the profiles go into one PR', async () => {
  const s = setup();
  commit(s.origins.api, 'new.ts');
  // A scout can't approve its own profile or say it is another repo's.
  s.w.answer = () => ({ ...GOOD, approved: true, repo: 'other' });
  const r = await s.run();
  assert.deepEqual(s.asked.map(s.repoOf).sort(), ['api', 'web']);
  assert.deepEqual(r.pr, { url: 'https://github.com/a/factory/pull/1', repos: ['api', 'web'] });
  assert.deepEqual([r.tokens, r.failed, r.skipped], [2000, [], []]);
  const { api } = s.origins;
  const { notes: _empty, ...found } = GOOD;
  assert.deepEqual(s.inPr('api'), { repo: 'api', approved: false, scanned: git(api, 'rev-parse', 'HEAD'), ...found });
  assert.match(s.asked[0].prompt, /Role: api[\s\S]*other repos: web \(api\)/);
  assert.equal(existsSync(path.join(s.factory, 'profiles')), false, 'the working copy is left alone');
});

test('a repo without new commits is not read again', async () => {
  const s = setup();
  await s.run();
  const again = await s.run();
  assert.equal(s.asked.length, 2, 'no scout ran');
  assert.equal(s.w.prs.length, 1, 'and no second PR');
  assert.match(again.skipped[0], /api: its profile is waiting for your review: .*pull\/1/);

  git(s.origin, 'merge', '-q', '--ff-only', s.w.prs[0]);
  s.w.prState = 'MERGED';
  assert.match((await s.run()).skipped[0], /git pull/);
  git(s.factory, 'pull', '-q');
  assert.match((await s.run()).skipped[0], /no new commits.*not approved yet/);

  commit(s.origins.web, 'new.ts');
  const r = await s.run();
  assert.deepEqual([r.scouted, r.pr?.repos], [['web'], ['web']]);
  assert.deepEqual(s.filesInPr(), ['profiles/web.yaml'], 'the profile of api stays as it is');
  const forced = await s.run({ all: true, only: ['api'] });
  assert.deepEqual([forced.scouted, forced.pr], [['api'], undefined]);
  assert.match(forced.skipped[0], /api: this profile is already in/);
});

test('one repo failing does not lose the others; the next run reads only that one', async () => {
  const s = setup();
  s.w.answer = (req) => {
    if (s.repoOf(req) === 'api') throw new Error('rate limited');
    return GOOD;
  };
  const r = await s.run();
  assert.deepEqual([r.failed, r.pr?.repos], [['api: rate limited'], ['web']]);
  s.w.answer = () => GOOD;
  s.asked.length = 0;
  const next = await s.run();
  assert.deepEqual([s.asked.map(s.repoOf), next.pr?.repos], [['api'], ['api']]);
});

test('a profile that was scanned but never got its PR, or whose PR was closed, is proposed without a new scan', async () => {
  const s = setup(['api']);
  const branch = git(s.factory, 'remote', 'get-url', 'origin');
  git(s.factory, 'remote', 'set-url', '--push', 'origin', '/nowhere');
  await assert.rejects(s.run(), /git push/);
  git(s.factory, 'remote', 'set-url', '--push', 'origin', branch);
  assert.equal((await s.run()).pr?.repos[0], 'api');
  s.w.prState = 'CLOSED';
  assert.equal((await s.run()).pr?.url, 'https://github.com/a/factory/pull/2');
  assert.equal(s.asked.length, 1);
});

test('an unusable profile is corrected once in the same session, then given up', async () => {
  const s = setup(['api']);
  s.w.answer = (req) => (req.resume ? GOOD : { ...GOOD, check: [] });
  assert.equal((await s.run()).tokens, 2000);
  assert.deepEqual([s.asked[1].resume, /check needs at least one command/.test(s.asked[1].prompt)], ['s1', true]);
  s.w.answer = () => ({ ...GOOD, check: [] });
  const r = await s.run({ all: true });
  assert.match(r.failed[0], /api: .*check needs at least one command/);
  assert.equal(r.pr, undefined, 'the old profile is not proposed in its place');
});

test('a docs repo may have no checks', async () => {
  const s = setup(['docs']);
  s.w.answer = () => ({ ...GOOD, check: [] });
  assert.deepEqual((await s.run()).pr?.repos, ['docs']);
});

test('at most three scouts at the same time', async () => {
  const s = setup(['a', 'b', 'c', 'd', 'e']);
  assert.equal((await s.run()).scouted.length, 5);
  assert.equal(s.w.most, 3);
});

test('offline it uses the clone as it is, and says so', async () => {
  const s = setup(['api']);
  git(path.join(s.factory, 'workspace/api'), 'remote', 'set-url', 'origin', '/nowhere');
  assert.deepEqual((await s.run()).scouted, ['api']);
  assert.match(s.logs[0], /warning: api: fetch failed/);
});

test('turned off, it reads nothing and says what to do instead', async () => {
  const s = setup(['api']);
  writeFileSync(path.join(s.factory, 'factory.config.yaml'), 'scan: { enabled: false }\n');
  await assert.rejects(s.run(), /turned off.*write profiles\/<repo>\.yaml yourself/);
  assert.equal(s.asked.length, 0);
});

test('mistakes stop it before a model runs', async () => {
  const s = setup();
  await assert.rejects(s.run({ only: ['nope'] }), /not linked to this factory: nope \(linked: api, web\)/);
  spawnSync('mv', ['web', 'gone'], { cwd: path.join(s.factory, 'workspace') });
  await assert.rejects(s.run(), /no clone of web: run make init-clone/);
  lock(s.factory, 'make scan', process.pid);
  await assert.rejects(s.run({ only: ['api'] }), /already running/);
  assert.equal(s.asked.length, 0);
});

/** The whole command, with the factory's real scripts and fake `claude` and `gh` programs. */
function command(answer: object, exit = 0) {
  const s = setup(['api']);
  cpSync(import.meta.dirname, path.join(s.factory, 'scripts/factory'), { recursive: true });
  symlinkSync(path.resolve(import.meta.dirname, '../../node_modules'), path.join(s.factory, 'node_modules'));
  const bin = path.join(s.factory, 'bin');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'answer'), `${JSON.stringify({ type: 'assistant', message: { content: [] } })}\n${JSON.stringify({ type: 'result', ...answer })}\n`);
  writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nprintf '%s\\n' "$@" > "${bin}/args"\nenv > "${bin}/env"\ncat > /dev/null\ncat "${bin}/answer"\nexit ${exit}\n`);
  writeFileSync(path.join(bin, 'gh'), '#!/bin/sh\necho https://github.com/a/factory/pull/9\n');
  for (const f of ['claude', 'gh']) chmodSync(path.join(bin, f), 0o755);
  const who = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };
  const r = spawnSync('node', ['scripts/factory/scan.ts', '', 'api'], { cwd: s.factory, encoding: 'utf8', env: { ...process.env, ...who, JIRA_API_TOKEN: 'secret', PATH: `${bin}:${process.env.PATH}` } });
  return { ...r, args: readFileSync(path.join(bin, 'args'), 'utf8').split('\n'), env: readFileSync(path.join(bin, 'env'), 'utf8') };
}

test('the command shows its steps, the PR and what to do next', () => {
  const r = command({ result: '', structured_output: GOOD, usage: { input_tokens: 41_000, output_tokens: 1000 } });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stderr.trim().split('\n'), ['looking for new commits in 1 repo', '[1/2] reading 1 repo (scout)', 'api: profile ready', '[2/2] opening the profiles PR']);
  assert.match(r.stdout, /Read 1 repo with 42k tokens\.\nOpened https:\/\/github\.com\/a\/factory\/pull\/9 with the profiles of api\.\nNext: review/);
  assert.equal(r.args[r.args.indexOf('--agent') + 1], 'scout');
  assert.ok(r.args.includes('Edit,Write,MultiEdit,NotebookEdit'), 'the scout can\'t write');
  assert.doesNotMatch(r.env, /JIRA_API_TOKEN/);
});

test('the command fails when a scout does, with its reason', () => {
  const r = command({ is_error: true, subtype: 'error_max_turns' }, 1);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /scan: api: the scout run failed: .*\nscan: run make scan again/);
  assert.doesNotMatch(r.stdout, /Nothing new/);
});
