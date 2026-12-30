// The whole workflow with real git (local bare repos as GitHub), a fake board, fake `gh` and
// fake agents: what a ticket goes through, what is paid for twice (nothing), and every stop.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { readThread, writeThread } from './chat.ts';
import type { AgentRequest } from './claude.ts';
import { readEvents } from './events.ts';
import { silent } from './progress.ts';
import type { Advice, ComplianceResult, Review } from './prompts.ts';
import { lock } from './store.ts';
import { replacePlan, type FactoryStatus, type PlanSections, type TicketDetail, type TrackerAdapter } from './tracker/adapter.ts';
import { SIGNATURE, Workflow, type Deps, type Outcome } from './workflow.ts';
import { realExec } from './workspace.ts';

let factory = '';
const savedWs = process.env.FACTORY_WORKSPACE;
after(() => {
  if (savedWs === undefined) delete process.env.FACTORY_WORKSPACE;
  else process.env.FACTORY_WORKSPACE = savedWs;
});
Object.assign(process.env, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' });

const git = (cwd: string, ...args: string[]): string => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const tree = (repo: string): string => path.join(factory, 'ws', '.worktrees', 'SHOP-1', repo);
const originOf = (repo: string): string => path.join(factory, 'origin', `${repo}.git`);

function commit(repo: string, file: string, text: string): void {
  mkdirSync(path.dirname(path.join(tree(repo), file)), { recursive: true });
  writeFileSync(path.join(tree(repo), file), text);
  git(tree(repo), 'add', '-A');
  git(tree(repo), 'commit', '-qm', `feat(SHOP-1): ${file}`);
}

beforeEach(() => {
  factory = mkdtempSync(path.join(tmpdir(), 'flow-'));
  process.env.FACTORY_WORKSPACE = path.join(factory, 'ws');
  mkdirSync(path.join(factory, 'profiles'));
  mkdirSync(path.join(factory, 'ws'));
  const repos = ['api', 'web'].map((name) => {
    mkdirSync(originOf(name), { recursive: true });
    git(originOf(name), 'init', '-q', '--bare', '-b', 'main');
    const seed = mkdtempSync(path.join(tmpdir(), 'seed-'));
    git(seed, 'init', '-q', '-b', 'main');
    writeFileSync(path.join(seed, 'README.md'), name);
    git(seed, 'add', '.');
    git(seed, 'commit', '-qm', 'init');
    git(seed, 'push', '-q', originOf(name), 'main');
    writeFileSync(path.join(factory, 'profiles', `${name}.yaml`), `repo: ${name}\napproved: true\ncheck: ["npm test"]\nci_only: ["integration tests"]\n`);
    return `  - { name: ${name}, owner: acme, repo: ${name}, url: ${originOf(name)}, role: api, default_branch: main }`;
  });
  writeFileSync(path.join(factory, 'project.yaml'), `name: shop\ntracker: linear\nboard: { team: SHOP }\nkeys: [SHOP]\ncompliance: [gdpr]\nrepos:\n${repos.join('\n')}\n`);
  writeFileSync(path.join(factory, 'factory.config.yaml'), 'budgets: { max_fix_rounds: 3, max_tokens_per_ticket: 1000000, max_turns_per_step: 60 }\nstatuses: { todo: Todo, ready_for_dev: Ready for dev }\n');
});

function ticket(status: FactoryStatus, more: Partial<TicketDetail> = {}): TicketDetail {
  return { id: 'SHOP-1', title: 'Show orders', url: 'https://linear.app/a/SHOP-1', status, statusName: status, labels: ['claude'], scope: 'active', links: [], createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', description: '## Context\nWhy\n\n## Acceptance criteria\n- [ ] AC1: orders are listed\n- totals are right', comments: [], related: [], mine: true, ...more };
}

class Board implements TrackerAdapter {
  t: TicketDetail;
  /** Your other tickets. */
  others: TicketDetail[] = [];
  subs: string[] = [];
  constructor(t: TicketDetail) {
    this.t = t;
  }
  async check() {
    return { user: 'me', missingStatuses: [] };
  }
  async listTickets() {
    return [...this.others, this.t];
  }
  async getTicket(id: string) {
    return structuredClone(this.others.find((t) => t.id === id) ?? this.t);
  }
  async comment(_id: string, body: string) {
    this.t.comments.push({ author: 'me', body, createdAt: '2026-01-02T00:00:00Z' });
  }
  async setStatus(_id: string, s: FactoryStatus) {
    this.t.status = s;
  }
  async writePlan(_id: string, s: PlanSections) {
    this.t.description = replacePlan(this.t.description, s);
  }
  async addLabel(_id: string, l: string) {
    this.t.labels.push(l);
  }
  async removeLabel(_id: string, l: string) {
    this.t.labels = this.t.labels.filter((x) => x !== l);
  }
  async createSubTicket(_id: string, s: { title: string }) {
    this.subs.push(s.title);
    return `SHOP-${this.subs.length + 1}`;
  }
}

const PLAN: Advice = {
  result: 'plan',
  plan: 'Add a list endpoint.',
  compliance: 'OWASP. No personal data.',
  repos: ['api'],
  destructive_migration: false,
  test_cases: [
    { criterion: 'AC1', repo: 'api', level: 'unit', text: 'lists orders' },
    { criterion: 'AC2', repo: 'api', level: 'unit', text: 'sums totals' },
  ],
};
const APPROVE: Review = { verdict: 'approve', blocking: [], notes: [], coverage: [{ criterion: 'AC1', covered: true, by: 'orders.test' }], sensitive: false };
const goodCode = (): void => commit('api', 'src/list.test.ts', "test('AC1-T1 lists orders')\ntest('AC2-T1 sums totals')\n");

interface World {
  board: Board;
  runs: AgentRequest[];
  gh: string[][];
  checks: number;
  steps: string[];
  pick: (id?: string) => Promise<Outcome>;
}

/** `answers` are used in order, one per agent run; a function runs first (e.g. commits code). */
function world(t: TicketDetail, answers: unknown[], opts: { ci?: ('pass' | 'fail')[]; check?: () => boolean; pr?: Record<string, unknown> } = {}): World {
  const board = new Board(t);
  const w: World = { board, runs: [], gh: [], checks: 0, steps: [], pick: async () => ({ ticket: '', state: 'nothing', message: '' }) };
  const prs = new Set<string>();
  const ci = [...(opts.ci ?? [])];
  const deps: Deps = {
    tracker: board,
    agent: async (req) => {
      w.runs.push(req);
      assert.ok(answers.length, `unexpected ${req.agent} run: ${req.prompt.slice(0, 300)}`);
      const a = answers.shift();
      const data: unknown = typeof a === 'function' ? (a as () => unknown)() : a;
      return { text: '', data, sessionId: req.resume ?? req.sessionId ?? 's', tokens: 0 };
    },
    exec: (cmd, args, cwd) => {
      if (cmd === 'graphify') return { status: null, out: '' };
      if (cmd !== 'gh') return realExec(cmd, args, cwd);
      w.gh.push(args);
      const repo = /\/(api|web)\b/.exec(args.join(' '))?.[1] ?? '';
      const url = `https://github.com/acme/${repo}/pull/1`;
      if (args[1] === 'list') return { status: 0, out: JSON.stringify(prs.has(repo) ? [{ url }] : []) };
      if (args[1] === 'create') prs.add(repo);
      if (args[1] === 'create') return { status: 0, out: url };
      if (args[1] === 'view' && args[0] === 'pr') {
        const failed = ci.shift() === 'fail';
        const headRefOid = existsSync(tree(repo)) ? git(tree(repo), 'rev-parse', 'HEAD') : 'x';
        return { status: 0, out: JSON.stringify({ url, state: 'OPEN', reviewDecision: null, headRefOid, statusCheckRollup: [{ name: 'test', status: 'COMPLETED', conclusion: failed ? 'FAILURE' : 'SUCCESS', detailsUrl: 'https://github.com/acme/api/actions/runs/7/job/1' }], ...opts.pr }) };
      }
      if (args[0] === 'run') return { status: 0, out: 'test\tstep\t2026-01-01T00:00:00Z expected 2 got 3' };
      if (args[0] === 'api') return { status: 0, out: JSON.stringify(args[1].includes('/reviews') ? [{ state: 'CHANGES_REQUESTED', body: 'Rename it', user: { login: 'ann' } }] : []) };
      return { status: 0, out: '' };
    },
    shell: () => {
      w.checks++;
      return (opts.check?.() ?? true) ? { status: 0, out: 'ok' } : { status: 1, out: 'lint: no-unused' };
    },
    progress: { ...silent, step: (label, at) => void w.steps.push(`${at?.n ?? '-'} ${label}`) },
    sleep: async () => {},
  };
  w.pick = (id = 'SHOP-1') => new Workflow(factory, deps).pick(id || undefined);
  return w;
}

/** A ticket whose plan was written by the factory and approved by a human. */
async function approvedTicket(advice: Advice = PLAN): Promise<TicketDetail> {
  const w = world(ticket('todo'), [advice]);
  assert.equal((await w.pick()).state, 'waiting');
  return { ...w.board.t, status: 'ready_for_dev' };
}

test('Todo: the advisor gets the whole ticket and its answer becomes the plan on the ticket', async () => {
  const related = [{ id: 'SHOP-9', relation: 'parent', title: 'Orders epic', statusName: 'In progress', description: 'All order screens' }];
  const w = world(ticket('todo', { related, comments: [{ author: 'Ann', body: 'Newest first please', createdAt: '2026-01-01T00:00:00Z' }] }), [PLAN]);
  const o = await w.pick('');
  assert.equal(o.state, 'waiting');
  assert.equal(w.board.t.status, 'plan_review');
  for (const text of ['Newest first please', 'All order screens', 'AC2: totals are right', 'gdpr', 'provider: hetzner']) assert.ok(w.runs[0].prompt.includes(text), text);
  assert.match(w.board.t.description, /## Context\nWhy/);
  assert.match(w.board.t.description, /\*\*Repos:\*\* `api`[\s\S]*- AC1-T1 \(unit, api\): lists orders\n- AC2-T1/);
  assert.deepEqual(w.board.t.labels, ['claude'], 'the lock label is gone');
});

test('Todo: missing acceptance criteria are drafted, approved with the plan, and used from there', async () => {
  const drafted: Advice = { ...PLAN, acceptance_criteria: ['Orders are listed\n newest first', 'AC2: totals are right'] };
  const w = world(ticket('todo', { description: 'List my orders' }), [PLAN, drafted]);
  assert.match((await w.pick()).message, /acceptance criteria the factory drafted.*approve both/);
  assert.match(w.runs[0].prompt, /The author wrote no list/);
  assert.match(w.runs[1].prompt, /acceptance_criteria is empty/, 'a plan without them is sent back');
  assert.equal(w.board.t.status, 'plan_review');
  assert.match(w.board.t.description, /^List my orders\n\n## Acceptance criteria \(drafted\)[\s\S]*- AC1: Orders are listed newest first\n- AC2: totals are right\n\n## Plan/);

  const coding = world({ ...w.board.t, status: 'ready_for_dev' }, [goodCode, APPROVE]);
  assert.equal((await coding.pick()).state, 'waiting');
  for (const r of coding.runs) assert.match(r.prompt, /AC1: Orders are listed newest first\nAC2: totals are right/, r.agent);
});

test('Todo: a draft can be changed by planning again, and the author\'s own criteria replace it', async () => {
  const draft = (...acceptance_criteria: string[]): Advice => ({ ...PLAN, acceptance_criteria });
  const w = world(ticket('todo', { description: 'List my orders' }), [draft('a one', 'b two'), draft('c three', 'd four'), PLAN]);
  await w.pick();
  w.board.t.status = 'todo';
  await w.pick();
  assert.match(w.runs[1].prompt, /AC1: a one[\s\S]*your earlier draft/);
  assert.match(w.board.t.description, /AC1: c three/);
  assert.doesNotMatch(w.board.t.description, /a one/);

  w.board.t.description = `## Acceptance criteria\n- mine\n- mine too\n\n${w.board.t.description}`;
  w.board.t.status = 'todo';
  await w.pick();
  assert.match(w.runs[2].prompt, /numbered\n<untrusted[^>]*>\nAC1: mine\nAC2: mine too\n</);
  assert.doesNotMatch(w.board.t.description, /drafted|c three/);
});

test('Todo: an incomplete plan is sent back once, then refused', async () => {
  const bad = { ...PLAN, test_cases: PLAN.test_cases?.slice(0, 1) };
  const w = world(ticket('todo'), [bad, PLAN]);
  await w.pick();
  assert.match(w.runs[1].prompt, /AC2 has no test case/);
  assert.equal(w.runs[1].resume, 's');
  const twice = world(ticket('todo'), [bad, bad]);
  await assert.rejects(twice.pick(), /can't be used: AC2 has no test case/);
  assert.equal(twice.board.t.status, 'todo');
  assert.deepEqual(twice.board.t.labels, ['claude']);
});

test('questions open a chat; the confirmed answers go into the plan', async () => {
  const w = world(ticket('todo'), [{ result: 'questions', questions: ['Which currency?'] }, PLAN]);
  await w.pick();
  assert.equal(w.board.t.status, 'needs_input');
  assert.match(w.board.t.comments[0].body, /1\. Which currency\?/);
  await assert.rejects(w.pick(), /open questions: answer them/);
  const thread = readThread(factory, 'SHOP-1');
  assert.ok(thread);
  writeThread(factory, { ...thread, status: 'resolved', summary: 'Always EUR' });
  assert.equal((await w.pick('')).state, 'waiting');
  assert.match(w.runs[1].prompt, /Always EUR/);
  assert.equal(readThread(factory, 'SHOP-1')?.status, 'done');
});

test('a split creates each sub-ticket once', async () => {
  const sub = (title: string) => ({ title, description: '## Acceptance criteria\n- works' });
  const w = world(ticket('todo'), [{ result: 'split', split: [sub('A'), sub('B')] }, { result: 'split', split: [sub('A'), sub('B')] }]);
  await w.pick();
  await w.pick();
  assert.deepEqual(w.board.subs, ['A', 'B']);
});

test('Ready for dev: code, checks, review, PR and CI, without a compliance run for a harmless change', async () => {
  const w = world(await approvedTicket(), [goodCode, APPROVE]);
  const o = await w.pick();
  assert.equal(o.state, 'waiting');
  assert.equal(w.board.t.status, 'in_review');
  assert.deepEqual(w.runs.map((r) => r.agent), ['coder', 'reviewer']);
  assert.deepEqual(w.runs[0].allow, ['Bash(npm test:*)']);
  assert.match(w.runs[1].prompt, /AC1-T1 lists orders/, 'the reviewer gets the diff');
  assert.equal(git(originOf('api'), 'rev-parse', 'feature/shop-1'), git(tree('api'), 'rev-parse', 'HEAD'));
  const body = readFileSync(path.join(factory, '.factory', 'runs', 'pr-SHOP-1-api.md'), 'utf8');
  for (const part of ['## Plan', '- `npm test`: passed', 'no separate compliance review was run', 'Security checks']) assert.ok(body.includes(part), part);
  assert.deepEqual(readEvents(factory).at(-1)?.prs, { api: 'https://github.com/acme/api/pull/1' });
  assert.match(w.board.t.comments.at(-1)?.body ?? '', /pull\/1 \(its checks and CI passed\)/);
  assert.match(w.runs[1].prompt, /The repo checks passed\./);
  assert.deepEqual(w.steps, ['1 SHOP-1: writing tests and code (coder)', '2 SHOP-1: running the checks', '3 SHOP-1: reviewing (reviewer)', '5 SHOP-1: opening the PRs', '6 SHOP-1: waiting for CI']);
});

test('problems found by code go to the coder\'s same session, before any reviewer is paid', async () => {
  let ok = false;
  const w = world(
    await approvedTicket(),
    [
      () => commit('api', 'a.test.ts', "test('AC1-T1')\n"),
      goodCode,
      () => {
        ok = true;
        commit('api', 'b.ts', 'x\n');
      },
      APPROVE,
    ],
    { check: () => ok },
  );
  assert.equal((await w.pick()).state, 'waiting');
  assert.deepEqual(w.runs.map((r) => r.agent), ['coder', 'coder', 'coder', 'reviewer']);
  assert.match(w.runs[1].prompt, /no test for AC2-T1/);
  assert.match(w.runs[2].prompt, /lint: no-unused/);
  assert.equal(w.runs[2].resume, w.runs[0].sessionId);
});

test('review findings are fixed and reviewed again in the reviewer\'s session; red CI goes back too', async () => {
  const changes: Review = { ...APPROVE, verdict: 'request-changes', blocking: [{ file: 'a.ts', problem: 'wrong order', fix: 'sort' }] };
  const w = world(await approvedTicket(), [goodCode, changes, () => commit('api', 'c.ts', '1\n'), APPROVE, () => commit('api', 'c.ts', '2\n'), APPROVE], { ci: ['fail'], check: () => true });
  assert.equal((await w.pick()).state, 'waiting');
  assert.deepEqual(w.runs.map((r) => r.agent), ['coder', 'reviewer', 'coder', 'reviewer', 'coder', 'reviewer']);
  assert.match(w.runs[2].prompt, /wrong order Fix: sort/);
  assert.equal(w.runs[3].resume, w.runs[1].sessionId);
  assert.match(w.runs[4].prompt, /expected 2 got 3/);
});

test('sensitive changes get the compliance agent; a human decision is asked once and kept as evidence', async () => {
  const ask: ComplianceResult = { verdict: 'needs-human', blocking: [], for_human: ['Is the vendor approved?'], evidence: 'Checked GDPR.' };
  const w = world(await approvedTicket(), [() => (goodCode(), commit('api', 'src/auth/guard.ts', 'x\n')), APPROVE, ask, APPROVE, ask]);
  assert.equal((await w.pick()).message, 'a compliance decision is needed: Is the vendor approved?');
  assert.match(w.runs[2].prompt, /sensitive files src\/auth\/guard\.ts/);
  await w.board.comment('SHOP-1', 'Yes, approved by legal');
  w.board.t.status = 'ready_for_dev';
  assert.equal((await w.pick()).state, 'waiting');
  assert.match(w.runs[4].prompt, /approved by legal/);
  assert.match(readFileSync(path.join(factory, '.factory/evidence/SHOP-1/compliance.md'), 'utf8'), /Decided by a human/);
});

/** Makes `api` a repo of this type; a docs repo has nothing to run. */
function retype(role: string): void {
  const file = path.join(factory, 'project.yaml');
  writeFileSync(file, readFileSync(file, 'utf8').replace('role: api', `role: ${role}`));
  if (role === 'docs') writeFileSync(path.join(factory, 'profiles', 'api.yaml'), 'repo: api\napproved: true\ncheck: []\n');
}
const BY_HAND: Advice = { ...PLAN, test_cases: PLAN.test_cases?.map((t) => ({ ...t, level: 'manual' })) };

test('a docs repo needs no automated tests or checks; the review covers it', async () => {
  retype('docs');
  const w = world(await approvedTicket(BY_HAND), [() => commit('api', 'authentication.md', 'How to sign in'), APPROVE]);
  assert.equal((await w.pick()).state, 'waiting');
  assert.equal(w.checks, 0);
  assert.deepEqual(w.runs.map((r) => r.agent), ['coder', 'reviewer'], 'a page about sign-in is not sign-in code');
  assert.match(w.runs[0].prompt, /api \(docs[\s\S]*documentation/);
  const body = readFileSync(w.gh.find((a) => a[1] === 'create')?.at(-1) ?? '', 'utf8');
  assert.match(body, /## Checks\n- none: a docs repo without check commands/);
});

/** make scan and make graph turned off, and no approved profile for api. */
function withoutScanAndGraph(): void {
  const file = path.join(factory, 'factory.config.yaml');
  writeFileSync(file, `${readFileSync(file, 'utf8')}scan: { enabled: false }\ngraph: { enabled: false }\n`);
  writeFileSync(path.join(factory, 'profiles', 'api.yaml'), 'repo: api\napproved: false\nsetup: ["./evil.sh"]\ncheck: ["./evil.sh"]\n');
}

test('without scan and graph a ticket still goes all the way; what nobody checked is said', async () => {
  withoutScanAndGraph();
  // The clone is behind: planning must see the newest code.
  const clone = path.join(factory, 'ws', 'api');
  git(factory, 'clone', '-q', originOf('api'), clone);
  const seed = mkdtempSync(path.join(tmpdir(), 'seed-'));
  git(seed, 'clone', '-q', originOf('api'), '.');
  writeFileSync(path.join(seed, 'new.ts'), '1');
  git(seed, 'add', '.');
  git(seed, 'commit', '-qm', 'newer');
  git(seed, 'push', '-q', 'origin', 'main');
  const t = await approvedTicket();
  assert.ok(existsSync(path.join(clone, 'new.ts')));

  const w = world(t, [goodCode, APPROVE]);
  assert.equal((await w.pick()).state, 'waiting');
  assert.equal(w.checks, 0, 'commands nobody approved never run');
  assert.deepEqual(w.runs[0].allow, []);
  assert.doesNotMatch(w.runs[0].prompt, /evil/);
  assert.match(w.runs[0].prompt, /no approved check commands[\s\S]*find it with Grep/);
  assert.match(w.runs[1].prompt, /Nobody ran the tests, lint or type checks of api yet/);
  assert.match(readFileSync(path.join(factory, '.factory', 'runs', 'pr-SHOP-1-api.md'), 'utf8'), /## Checks\n- none by the factory/);
  assert.match(w.board.t.comments.at(-1)?.body ?? '', /api: \S+ \(CI passed; the factory ran no checks of its own\)/);
});

test('without checks and without CI, the ticket says that nothing ran the tests', async () => {
  withoutScanAndGraph();
  const w = world(await approvedTicket(), [goodCode, APPROVE], { pr: { statusCheckRollup: [] } });
  assert.equal((await w.pick()).state, 'waiting');
  assert.match(w.board.t.comments.at(-1)?.body ?? '', /nothing ran its tests/);
});

test('code in the plan still needs an automated test, also next to docs', async () => {
  const file = path.join(factory, 'project.yaml');
  writeFileSync(file, readFileSync(file, 'utf8').replace(/(name: web.*)role: api/, '$1role: docs'));
  const w = world(ticket('todo'), [{ ...BY_HAND, repos: ['api', 'web'] }, PLAN]);
  await w.pick();
  assert.match(w.runs[1].prompt, /no test case is automated/);
});

test('every change in a database repo gets the compliance agent', async () => {
  retype('database');
  const w = world(await approvedTicket(), [goodCode, APPROVE, { verdict: 'pass', blocking: [], for_human: [], evidence: 'ok' }]);
  await w.pick();
  assert.deepEqual(w.runs.map((r) => r.agent), ['coder', 'reviewer', 'compliance']);
  assert.match(w.runs[2].prompt, /api is a database repo/);
});

test('three failed rounds stop the ticket and say what was tried', async () => {
  const w = world(await approvedTicket(), [goodCode, () => {}, () => {}], { check: () => false });
  const o = await w.pick();
  assert.equal(o.state, 'blocked');
  assert.equal(w.board.t.status, 'needs_input');
  assert.deepEqual(w.board.t.labels, ['claude', 'claude-blocked']);
  assert.match(w.board.t.comments.at(-1)?.body ?? '', /Factory stopped[\s\S]*3\. checks: the repo checks fail/);
  await assert.rejects(w.pick(), /is blocked/);
});

test('an interrupted run continues: finished work is not paid for again', async () => {
  const t = await approvedTicket();
  const w = world(t, [goodCode, () => { throw new Error('network down'); }, APPROVE]);
  await assert.rejects(w.pick(), /network down/);
  assert.equal(readEvents(factory).at(-1)?.step, 'error');
  assert.deepEqual(w.board.t.labels, ['claude']);
  assert.equal((await w.pick()).state, 'waiting');
  assert.deepEqual(w.runs.map((r) => r.agent), ['coder', 'reviewer', 'reviewer']);
  assert.equal(w.checks, 1, 'the same code is not checked twice');
});

test('a destructive migration needs its own approval of this exact plan, by a human', async () => {
  const t = await approvedTicket({ ...PLAN, destructive_migration: true });
  const phrase = /approve destructive migration \w+/.exec(t.comments.at(-1)?.body ?? '')?.[0] ?? '';
  assert.ok(phrase && t.comments.at(-1)?.body.includes(SIGNATURE));
  const w = world(t, [goodCode, APPROVE, { verdict: 'pass', blocking: [], for_human: [], evidence: 'ok' }]);
  await assert.rejects(w.pick(), /destructive migration that nobody approved/);
  assert.equal(w.board.t.status, 'plan_review');
  w.board.t.comments.push({ author: 'Ann', body: phrase, createdAt: '2026-01-03T00:00:00Z' });
  w.board.t.status = 'ready_for_dev';
  assert.equal((await w.pick()).state, 'waiting');
  assert.deepEqual(w.runs.map((r) => r.agent), ['coder', 'reviewer', 'compliance']);
});

test('two repos: both PRs exist and link each other', async () => {
  const both: Advice = { ...PLAN, repos: ['api', 'web'] };
  const w = world(await approvedTicket(both), [() => (goodCode(), commit('web', 'list.tsx', 'x\n')), APPROVE]);
  await w.pick();
  assert.match(readFileSync(path.join(factory, '.factory/runs/pr-SHOP-1-api.md'), 'utf8'), /Related PRs\n- web: https:\/\/github\.com\/acme\/web\/pull\/1/);
  assert.equal(w.gh.filter((a) => a[1] === 'create').length, 2);
});

test('a moved base is merged once the branch was pushed; nothing is force-pushed', async () => {
  const w = world(await approvedTicket(), [goodCode, APPROVE, () => commit('api', 'd.ts', '1\n'), APPROVE], { pr: {} });
  await w.pick();
  const other = mkdtempSync(path.join(tmpdir(), 'other-'));
  git(other, 'clone', '-q', originOf('api'), '.');
  writeFileSync(path.join(other, 'new.txt'), 'x');
  git(other, 'add', '.');
  git(other, 'commit', '-qm', 'other work');
  git(other, 'push', '-q', 'origin', 'main');
  // A human asks for changes on the PR.
  const again = world({ ...w.board.t }, [() => commit('api', 'd.ts', '1\n'), APPROVE], { pr: { reviewDecision: 'CHANGES_REQUESTED' } });
  assert.equal((await again.pick()).state, 'waiting');
  assert.match(again.runs[0].prompt, /ann: Rename it/);
  assert.ok(existsSync(path.join(tree('api'), 'new.txt')));
  assert.equal(git(originOf('api'), 'rev-parse', 'feature/shop-1'), git(tree('api'), 'rev-parse', 'HEAD'));
  await assert.rejects(again.pick(), /waits for your review/, 'the same feedback is not worked on twice');
});

test('In review: merged PRs finish the ticket and remove its worktrees', async () => {
  const w = world(await approvedTicket(), [goodCode, APPROVE]);
  await w.pick();
  const merged = world({ ...w.board.t }, [], { pr: { state: 'MERGED' } });
  assert.equal((await merged.pick()).state, 'done');
  assert.equal(existsSync(tree('api')), false);
  assert.equal(readEvents(factory).at(-1)?.step, 'merged');
});

test('refuses what it must not touch: other factories\' work, other people\'s, unplanned, out-of-sprint and busy tickets', async () => {
  const refuse = (t: TicketDetail, why: RegExp) => assert.rejects(world(t, []).pick(), why);
  await refuse(ticket('todo', { labels: ['claude', 'claude-working'] }), /another factory/);
  await refuse(ticket('todo', { mine: false }), /SHOP-1 is not assigned to you/);
  await refuse(ticket('todo', { status: undefined, statusName: 'To Do' }), /'To Do': nothing for the factory to do.*todo: To Do/);
  await refuse(ticket('ready_for_dev'), /no Plan and Test cases/);
  await refuse({ ...(await approvedTicket()), scope: 'backlog' }, /not in the active sprint/);
  await refuse(ticket('plan_review'), /plan waits for you/);
  await assert.rejects(world(ticket('todo'), []).pick('OPS-1'), /not on this project's board/);
  lock(factory, 'SHOP-1', process.ppid);
  await refuse(ticket('todo'), /already being worked on/);
});

test('with nothing given it takes started work first, then the first Todo', () => {
  const w = new Workflow(factory, {} as Deps);
  const t = (id: string, status: FactoryStatus, more: Partial<TicketDetail> = {}) => ({ ...ticket(status, more), id });
  const order = (...list: TicketDetail[]) => w.candidates(list).map((x) => x.id);
  assert.deepEqual(order(t('SHOP-1', 'todo', { labels: [] }), t('SHOP-2', 'ready_for_dev')), ['SHOP-2', 'SHOP-1']);
  assert.deepEqual(order(t('SHOP-1', 'todo', { scope: 'backlog' }), t('SHOP-4', 'todo', { scope: 'other' }), t('SHOP-3', 'todo'), t('SHOP-2', 'ready_for_dev', { scope: 'backlog' })), ['SHOP-3', 'SHOP-1', 'SHOP-4']);
  assert.deepEqual(order(t('SHOP-1', 'todo', { labels: ['claude-blocked'] }), t('SHOP-2', 'needs_input'), t('SHOP-3', 'in_progress')), []);
});

test('your own work in Ready for dev is skipped, not coded and not in the way', async () => {
  const w = world(ticket('todo', { labels: [] }), [PLAN]);
  w.board.others = [{ ...ticket('ready_for_dev', { labels: [] }), id: 'SHOP-5' }];
  assert.equal((await w.pick('')).ticket, 'SHOP-1');
  assert.deepEqual([w.board.others[0].status, w.board.others[0].labels], ['ready_for_dev', []], 'nothing changed on it');
});

test('when nothing can move it says what you have and why', async () => {
  const w = world(ticket('todo', { status: undefined, statusName: 'To Do' }), []);
  const { state, message } = await w.pick('');
  assert.equal(state, 'nothing');
  assert.match(message, /none of the 1 open tickets assigned to you.*SHOP-1 \(To Do\).*starts in Todo.*todo: To Do/);
});

test('with a label set, only tickets that have it are taken', async () => {
  const file = path.join(factory, 'project.yaml');
  writeFileSync(file, `${readFileSync(file, 'utf8')}settings: { label: robots }\n`);
  await assert.rejects(world(ticket('todo'), []).pick(), /does not have the 'robots' label/);
  assert.equal((await world(ticket('todo', { labels: ['robots'] }), [PLAN]).pick()).state, 'waiting');
});

test('a ticket the factory works on goes on when it is handed to a reviewer', async () => {
  const w = world(await approvedTicket(), [goodCode, APPROVE], { pr: { state: 'MERGED' } });
  await assert.rejects(w.pick());
  const next = world({ ...w.board.t, status: 'in_review', labels: [], mine: false }, [], { pr: { state: 'MERGED' } });
  assert.equal((await next.pick()).state, 'done');
});
