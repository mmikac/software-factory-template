// The adapters against a fake API: what they send, how they map answers, how they fail.
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { agentEnv, trackerKeys } from '../env.ts';
import { DRAFTED, replacePlan, section, type BoardConfig, type PlanSections } from './adapter.ts';
import { replacePlanAdf, toAdf, toMarkdown, type AdfDoc } from './adf.ts';
import type { Fetch } from './http.ts';
import { connect } from './index.ts';
import { JiraAdapter } from './jira.ts';
import { LinearAdapter } from './linear.ts';

const statuses = { todo: 'Todo', needs_input: 'Needs input', plan_review: 'Plan review', ready_for_dev: 'Ready for dev', in_progress: 'In progress', in_review: 'In review', done: 'Done', released: 'Released' };
const linearCfg: BoardConfig = { board: { team: 'SHOP' }, label: 'claude', statuses };
const jiraCfg: BoardConfig = { board: { site: 'acme.atlassian.net', project: 'SHOP' }, label: 'claude', statuses };
const plan: PlanSections = { Plan: 'Do it.\n\n# Data\nnone', Compliance: 'OWASP', 'Test cases': '- AC1-T1' };

interface Sent {
  method: string;
  url: string;
  body: Record<string, unknown>;
  headers: Record<string, string>;
}
type Answer = { status?: number; body?: unknown; headers?: Record<string, string> };

function api(answer: (s: Sent, n: number) => Answer | Error): { fetch: Fetch; sleep: () => Promise<void>; sent: Sent[] } {
  const sent: Sent[] = [];
  return {
    sent,
    sleep: async () => {},
    fetch: async (url, init) => {
      const s: Sent = { method: String(init.method), url, body: init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}, headers: init.headers as Record<string, string> };
      sent.push(s);
      const a = answer(s, sent.length);
      if (a instanceof Error) throw a;
      return new Response(a.body === undefined ? null : JSON.stringify(a.body), { status: a.status ?? 200, headers: a.headers });
    },
  };
}

// ---- Linear ----------------------------------------------------------------------------
const setup = {
  viewer: { id: 'u1', name: 'Dev' },
  teams: { nodes: [{ id: 't1', activeCycle: { id: 'c1' }, states: { nodes: [{ id: 's1', name: 'Todo' }, { id: 's2', name: 'needs input' }] } }] },
  issueLabels: { nodes: [{ id: 'other', name: 'claude', team: { key: 'OPS' } }, { id: 'l1', name: 'claude', team: { key: 'SHOP' } }] },
};
const issue = (n: number, cycle: string | null, state = 'Todo', priority = 0) => ({ priority, id: `i${n}`, identifier: `SHOP-${n}`, title: `T${n}`, url: `https://linear.app/a/SHOP-${n}`, createdAt: `2026-01-0${n}T00:00:00Z`, updatedAt: '2026-01-09T00:00:00Z', state: { name: state, type: 'unstarted' }, labels: { nodes: [{ id: 'l1', name: 'claude' }] }, cycle: cycle ? { id: cycle } : null });
const op = (s: Sent): string => /(?:query|mutation) (\w+)/.exec(String(s.body.query))?.[1] ?? '';

test('Linear: lists every page, maps status and cycle, most urgent first then oldest', async () => {
  const f = api((s) => {
    if (op(s) === 'Setup') return { body: { data: setup } };
    const second = (s.body.variables as { after: string | null }).after === 'p2';
    return { body: { data: { issues: second ? { nodes: [issue(1, null, 'NEEDS INPUT')], pageInfo: { hasNextPage: false, endCursor: null } } : { nodes: [issue(3, 'c9', 'Todo', 1), issue(2, 'c1')], pageInfo: { hasNextPage: true, endCursor: 'p2' } } } } };
  });
  const list = await new LinearAdapter('lin_key', linearCfg, f).listTickets();
  assert.deepEqual(list.map((t) => [t.id, t.status, t.scope]), [['SHOP-3', 'todo', 'other'], ['SHOP-1', 'needs_input', 'backlog'], ['SHOP-2', 'todo', 'active']]);
  assert.ok(f.sent.every((s) => s.headers.authorization === 'lin_key'));
  const { filter } = f.sent.at(-1)?.body.variables as { filter: Record<string, unknown> };
  assert.deepEqual([filter.assignee, filter.labels], [{ isMe: { eq: true } }, { name: { eqIgnoreCase: 'claude' } }]);
  await new LinearAdapter('k', { ...linearCfg, label: '' }, f).listTickets();
  const all = (f.sent.at(-1)?.body.variables as typeof f.sent[0]['body'])['filter'] as Record<string, unknown>;
  assert.deepEqual(Object.keys(all), ['team', 'assignee', 'state'], 'no label set: all tickets assigned to you');
});

test('Linear: writes the plan without touching the author\'s text, and uses this team\'s label', async () => {
  const f = api((s) => {
    if (op(s) === 'Setup') return { body: { data: setup } };
    if (op(s) === 'Get') return { body: { data: { issue: { ...issue(2, 'c1'), description: '## Context\nWhy\n\n## Plan\nold', comments: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } } } };
    if (op(s) === 'Create') return { body: { data: { issueCreate: { success: true, issue: { identifier: 'SHOP-9' } } } } };
    return { body: { data: { issueUpdate: { success: true } } } };
  });
  const t = new LinearAdapter('k', linearCfg, f);
  await t.writePlan('SHOP-2', plan);
  const { input } = f.sent.at(-1)?.body.variables as { input: { description: string } };
  assert.equal(section(input.description, 'Context'), 'Why');
  assert.equal(section(input.description, 'Plan'), 'Do it.\n\n### Data\nnone', 'headings inside the plan cannot end its section');
  assert.equal(await t.createSubTicket('SHOP-2', { title: 'Part 1', description: 'x' }), 'SHOP-9');
  assert.deepEqual(f.sent.at(-1)?.body.variables, { input: { teamId: 't1', parentId: 'SHOP-2', assigneeId: 'u1', stateId: 's1', labelIds: ['l1'], title: 'Part 1', description: 'x' } });
});

test('Linear: check reports statuses missing on the board; GraphQL errors and refused writes fail', async () => {
  const f = api((s) => (op(s) === 'Setup' ? { body: { data: setup } } : op(s) === 'Comment' ? { body: { data: { commentCreate: { success: false } } } } : { body: { errors: [{ message: 'nope' }] } }));
  const t = new LinearAdapter('k', linearCfg, f);
  const r = await t.check();
  assert.equal(r.user, 'Dev');
  assert.deepEqual(r.missingStatuses, ['Plan review', 'Ready for dev', 'In progress', 'In review', 'Done', 'Released']);
  await assert.rejects(t.comment('SHOP-1', 'x'), /not carried out/);
  await assert.rejects(t.getTicket('SHOP-1'), /Linear get: nope/);
  await assert.rejects(t.setStatus('SHOP-1', 'done'), /no status 'Done'/);
});

test('links: what blocks what, in both trackers', async () => {
  const other = (n: number, type = 'started') => ({ identifier: `SHOP-${n}`, title: `T${n}`, url: `https://linear.app/a/SHOP-${n}`, state: { name: 'X', type } });
  const node = { ...issue(1, null), parent: other(2), children: { nodes: [other(3, 'completed')] }, relations: { nodes: [{ type: 'blocks', relatedIssue: other(4) }, { type: 'related', relatedIssue: other(5) }] }, inverseRelations: { nodes: [{ type: 'blocks', issue: other(6) }] } };
  const lin = api((s) => ({ body: { data: op(s) === 'Setup' ? setup : { issues: { nodes: [node], pageInfo: { hasNextPage: false, endCursor: null } } } } }));
  const [l] = await new LinearAdapter('k', linearCfg, lin).listTickets();
  assert.deepEqual(l.links.map((x) => [x.kind, x.id, x.done]), [['parent', 'SHOP-2', false], ['child', 'SHOP-3', true], ['blocks', 'SHOP-4', false], ['related', 'SHOP-5', false], ['blocked_by', 'SHOP-6', false]]);

  const to = (n: number) => ({ key: `SHOP-${n}`, fields: { summary: `T${n}`, status: { name: 'X', statusCategory: { key: 'new' } } } });
  const german = { name: 'Blocks', inward: 'wird blockiert von', outward: 'blockiert' };
  const issuelinks = [{ type: german, inwardIssue: to(2) }, { type: german, outwardIssue: to(3) }, { type: { name: 'Dependency', inward: 'is depended on by', outward: 'depends on' }, outwardIssue: to(4) }, { type: { name: 'Dependency', inward: 'is depended on by', outward: 'depends on' }, inwardIssue: to(5) }, { type: { name: 'Relates', inward: 'relates to', outward: 'relates to' }, outwardIssue: to(6) }];
  const fields = { summary: 'T1', status: { name: 'Todo' }, labels: [], created: '2026-01-01T00:00:00Z', updated: '2026-01-01T00:00:00Z', subtasks: [to(7)], issuelinks };
  const jira = api((s) => ({ body: { issues: String(s.body.jql).includes('sprint') ? [] : [{ key: 'SHOP-1', fields }] } }));
  const [j] = await new JiraAdapter('e', 't', jiraCfg, jira).listTickets();
  assert.deepEqual(j.links.map((x) => [x.kind, x.id]), [['child', 'SHOP-7'], ['blocked_by', 'SHOP-2'], ['blocks', 'SHOP-3'], ['blocked_by', 'SHOP-4'], ['blocks', 'SHOP-5'], ['related', 'SHOP-6']]);
});

test('retries: a rate limit always, a server error or lost connection only for reads', async () => {
  const limited = api((_s, n) => (n === 1 ? { status: 400, body: { errors: [{ message: 'slow down', extensions: { code: 'RATELIMITED' } }] } } : { body: { data: { commentCreate: { success: true } } } }));
  await new LinearAdapter('k', linearCfg, limited).comment('SHOP-1', 'x');
  assert.equal(limited.sent.length, 2);
  for (const failure of [{ status: 502 }, new Error('socket hang up')]) {
    const broken = api(() => failure);
    await assert.rejects(new LinearAdapter('secret-key', linearCfg, broken).comment('SHOP-1', 'x'), (e: Error) => !e.message.includes('secret-key'));
    assert.equal(broken.sent.length, 1, 'a write that may have gone through is not repeated');
  }
  const flaky = api((_s, n) => (n < 3 ? { status: 503 } : { body: { data: setup } }));
  assert.equal((await new LinearAdapter('k', linearCfg, flaky).check()).user, 'Dev');
  await assert.rejects(new LinearAdapter('k', linearCfg, api(() => ({ status: 401 }))).check(), /key was refused/);
});

/** What Node's fetch throws: always "fetch failed", with the reason in `cause`. */
const fetchFailed = (code: string | undefined, message: string): Error => new TypeError('fetch failed', { cause: Object.assign(new Error(message), code && { code }) });

test('no answer: the error says why, and what cannot get better is not retried', async () => {
  const check = (e: Error) => {
    const f = api(() => e);
    return { f, done: new JiraAdapter('me@acme.dev', 'secret-token', jiraCfg, f).check() };
  };
  const cases: [Error, RegExp, number][] = [
    [fetchFailed('ENOTFOUND', 'getaddrinfo ENOTFOUND acme.atlassian.net'), /acme\.atlassian\.net was not found/, 4],
    [fetchFailed(undefined, 'unexpected redirect'), /redirects somewhere else/, 1],
    [fetchFailed('SELF_SIGNED_CERT_IN_CHAIN', 'self-signed certificate in certificate chain'), /NODE_USE_SYSTEM_CA=1/, 1],
    [fetchFailed('ECONNRESET', 'read ECONNRESET'), /read ECONNRESET/, 4],
    [new DOMException('The operation was aborted due to timeout', 'TimeoutError'), /timed out/, 4],
    [new TypeError('fetch failed', { cause: new AggregateError([Object.assign(new Error('connect ETIMEDOUT 1.2.3.4:443'), { code: 'ETIMEDOUT' })]) }), /connect ETIMEDOUT/, 4],
  ];
  for (const [error, says, calls] of cases) {
    const { f, done } = check(error);
    await assert.rejects(done, (e: Error) => says.test(e.message) && !e.message.includes('secret-token'), String(says));
    assert.equal(f.sent.length, calls, String(says));
  }
});

// ---- Jira ------------------------------------------------------------------------------
const jiraIssue = (n: number, status = 'Todo') => ({ key: `SHOP-${n}`, fields: { summary: `T${n}`, status: { name: status }, issuetype: { name: 'Bug', subtask: false }, labels: ['claude'], created: `2026-01-0${n}T00:00:00.000+0100`, updated: '2026-01-09T00:00:00.000+0100' } });

test('Jira: lists with sprint scope and follows nextPageToken', async () => {
  const f = api((s) => {
    const { jql, nextPageToken } = s.body as { jql: string; nextPageToken?: string };
    if (/openSprints/.test(jql)) return { body: { issues: [jiraIssue(1)] } };
    if (/sprint is EMPTY/.test(jql)) return { body: { issues: [jiraIssue(2)] } };
    return { body: nextPageToken ? { issues: [jiraIssue(1)] } : { issues: [jiraIssue(3), jiraIssue(2)], nextPageToken: 'n' } };
  });
  const list = await new JiraAdapter('me@x.io', 'tok', jiraCfg, f).listTickets();
  assert.ok(f.sent.every((s) => /AND labels = "claude" AND assignee = currentUser\(\)/.test(String(s.body.jql))));
  assert.deepEqual(list.map((t) => [t.id, t.scope]), [['SHOP-3', 'other'], ['SHOP-2', 'backlog'], ['SHOP-1', 'active']], 'in the order Jira ranks them');
  assert.equal(list[2].url, 'https://acme.atlassian.net/browse/SHOP-1');
  assert.equal(list[2].type, 'Bug');
  assert.ok(f.sent.every((s) => s.url === 'https://acme.atlassian.net/rest/api/3/search/jql' && s.headers.authorization === `Basic ${Buffer.from('me@x.io:tok').toString('base64')}`));
});

test('Jira: without a label it takes all open tickets assigned to you, and creates sub-tickets without one', async () => {
  const f = api((s) => {
    if (s.url.includes('createmeta')) return { body: { issueTypes: [{ id: '5', subtask: true }] } };
    return { body: { issues: [], accountId: 'me', key: 'SHOP-9' } };
  });
  const t = new JiraAdapter('e', 't', { ...jiraCfg, label: '' }, f);
  await t.listTickets();
  assert.equal(f.sent[0].body.jql, 'project = "SHOP" AND assignee = currentUser() AND statusCategory != Done ORDER BY priority DESC, created ASC');
  await t.createSubTicket('SHOP-1', { title: 'x', description: 'y' });
  assert.equal('labels' in (f.sent.at(-1)?.body.fields as object), false);
});

test('Jira: a sub-task has the type of its parent, which says more than Sub-task', async () => {
  const sub = jiraIssue(4);
  const fields = { ...sub.fields, issuetype: { name: 'Sub-task', subtask: true }, parent: { key: 'SHOP-1', fields: { summary: 'P', status: { name: 'Todo' }, issuetype: { name: 'Story', subtask: false } } } };
  const f = api((s) => ({ body: /sprint/.test(String(s.body.jql)) ? { issues: [] } : { issues: [{ ...sub, fields }, { ...sub, fields: { ...fields, parent: undefined } }] } }));
  const list = await new JiraAdapter('e', 't', jiraCfg, f).listTickets();
  assert.deepEqual(list.map((t) => t.type), ['Story', 'Sub-task']);
  assert.ok((f.sent[0].body.fields as string[]).includes('issuetype'));
});

test('Jira: a board without sprints counts as active; other search errors are not hidden', async () => {
  const noSprint = api((s) => (/sprint/.test(String(s.body.jql)) ? { status: 400, body: { errorMessages: ["Field 'sprint' does not exist"] } } : { body: { issues: [jiraIssue(1)] } }));
  assert.equal((await new JiraAdapter('e', 't', jiraCfg, noSprint).listTickets())[0].scope, 'active');
  const forbidden = api((s) => (/sprint/.test(String(s.body.jql)) ? { status: 403, body: {} } : { body: { issues: [] } }));
  await assert.rejects(new JiraAdapter('e', 't', jiraCfg, forbidden).listTickets(), /HTTP 403/);
});

test('Jira: status changes go through the workflow, and a missing transition says so', async () => {
  const f = api((s) => {
    if (s.method === 'POST') return { status: 204 };
    return s.url.endsWith('/transitions') ? { body: { transitions: [{ id: '31', to: { name: 'Plan Review' } }] } } : { body: jiraIssue(1) };
  });
  const t = new JiraAdapter('e', 't', jiraCfg, f);
  await t.setStatus('SHOP-1', 'plan_review');
  assert.deepEqual(f.sent.at(-1)?.body, { transition: { id: '31' } });
  await assert.rejects(t.setStatus('SHOP-1', 'done'), /no transition from 'Todo' to 'Done'/);
  const before = f.sent.length;
  await t.setStatus('SHOP-1', 'todo');
  assert.equal(f.sent.length, before + 1, 'already there: nothing is sent but the read');
});

test('Jira: a scoped token goes through the gateway', async () => {
  const f = api(() => ({ status: 204 }));
  await new JiraAdapter('e', 't', { ...jiraCfg, board: { ...jiraCfg.board, cloud_id: 'abc' } }, f).addLabel('SHOP-1', 'claude-working');
  assert.equal(f.sent[0].url, 'https://api.atlassian.com/ex/jira/abc/rest/api/3/issue/SHOP-1');
  assert.deepEqual(f.sent[0].body, { update: { labels: [{ add: 'claude-working' }] } });
});

test('Jira: the parent and linked tickets come with their text', async () => {
  let assigned = true;
  const linked = (n: number) => ({ key: `SHOP-${n}`, fields: { summary: `T${n}`, status: { name: 'Done', statusCategory: { key: 'done' } } } });
  const f = api((s) => {
    if (s.url.includes('/comment')) return { body: { comments: [{ author: { displayName: 'Ann' }, body: toAdf('Hi **you**'), created: '2026-01-02T00:00:00.000+0000' }], total: 1 } };
    const jql = String(s.body.jql ?? '');
    if (jql.startsWith('key in')) return { body: { issues: [{ key: 'SHOP-8', fields: { description: toAdf('The epic') } }] } };
    if (jql.includes('assignee')) return { body: { issues: assigned ? [jiraIssue(1)] : [] } };
    if (jql) return { body: { issues: [] } };
    const i = jiraIssue(1);
    return { body: { ...i, fields: { ...i.fields, description: null, parent: linked(8), issuelinks: [{ type: { inward: 'is blocked by', outward: 'blocks' }, inwardIssue: linked(7) }] } } };
  });
  const t = await new JiraAdapter('e', 't', jiraCfg, f).getTicket('SHOP-1');
  assert.deepEqual(t.comments.map((c) => [c.author, c.body]), [['Ann', 'Hi **you**']]);
  assert.deepEqual(t.related.map((r) => [r.id, r.relation, r.description]), [['SHOP-8', 'parent', 'The epic'], ['SHOP-7', 'is blocked by', '']]);
  assert.deepEqual(t.links.map((l) => [l.kind, l.id, l.url, l.done]), [['parent', 'SHOP-8', 'https://acme.atlassian.net/browse/SHOP-8', true], ['blocked_by', 'SHOP-7', 'https://acme.atlassian.net/browse/SHOP-7', true]]);
  assert.equal(t.mine, true);
  assigned = false;
  assert.equal((await new JiraAdapter('e', 't', jiraCfg, f).getTicket('SHOP-1')).mine, false);
});

// ---- Text ------------------------------------------------------------------------------
test('ADF: markdown survives the round trip', () => {
  const md = ['## Plan', 'Use **one** `flag`, see [docs](https://x.io/a).', '- a\n   - nested\n- b', '1. first\n2. second', '```ts\nconst a = 1;\n```'].join('\n\n');
  assert.equal(toMarkdown(toAdf(md)), md);
});

test('replacing the plan keeps every node the author wrote', () => {
  const image = { type: 'mediaSingle', content: [{ type: 'media', attrs: { id: 'm1' } }] };
  const doc: AdfDoc = { type: 'doc', version: 1, content: [...toAdf('## Context\n\nWhy').content, image, ...toAdf('## Plan\n\nold\n\n### Data\n\nold').content, ...toAdf('## Notes\n\nmine').content] };
  const out = replacePlanAdf(doc, plan);
  assert.ok(out.content.includes(image));
  const md = toMarkdown(out);
  assert.ok(!md.includes('old'));
  assert.equal(section(md, 'Notes'), 'mine');
  assert.match(section(md, 'Plan'), /^Do it\./);
});

test('drafted criteria are written as their own section, and removed when there are none', () => {
  const author = toAdf('## Acceptance criteria\n\nsome prose');
  const with1 = replacePlanAdf(author, { ...plan, [DRAFTED]: '- AC1: x' });
  assert.equal(section(toMarkdown(with1), DRAFTED), '- AC1: x');
  assert.equal(section(toMarkdown(with1), 'Acceptance criteria'), 'some prose');
  assert.equal(toMarkdown(replacePlanAdf(with1, plan)), toMarkdown(replacePlanAdf(author, plan)));
});

test('sections: headings in code fences do not count; replacing twice changes nothing more', () => {
  const md = '# Plan\n```\n## Compliance\n```\nx\n\n## Context\nc';
  assert.equal(section(md, 'plan'), '```\n## Compliance\n```\nx');
  const once = replacePlan(md, plan);
  assert.equal(replacePlan(once, plan), once);
  assert.equal(section(once, 'Context'), 'c');
});

test('keys: read from .env, the environment wins, and agents never get them', () => {
  const f = mkdtempSync(path.join(tmpdir(), 'keys-'));
  writeFileSync(path.join(f, '.env'), 'LINEAR_API_KEY="from-file"\nJIRA_EMAIL=\nOTHER=x\n');
  assert.deepEqual(trackerKeys(f, {}), { LINEAR_API_KEY: 'from-file' });
  assert.deepEqual(trackerKeys(f, { LINEAR_API_KEY: 'from-env' }), { LINEAR_API_KEY: 'from-env' });
  assert.deepEqual(agentEnv({ LINEAR_API_KEY: 'k', JIRA_API_TOKEN: 't', JIRA_EMAIL: 'e', PATH: '/bin' }), { PATH: '/bin' });
  assert.throws(() => connect('jira', { JIRA_EMAIL: 'e' }, jiraCfg), /JIRA_API_TOKEN not set/);
});
