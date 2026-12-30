// One agent run (claude.ts): what Claude Code is started with, and how its answers and failures are read.
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createStore } from './budget.ts';
import { AgentError, answerData, BudgetError, createAgent, type Runner } from './claude.ts';

function factory(tokens = 1000): string {
  const f = mkdtempSync(path.join(tmpdir(), 'agent-'));
  writeFileSync(path.join(f, 'factory.config.yaml'), `budgets: { max_tokens_per_ticket: ${tokens}, max_turns_per_step: 7 }\nmodels: { coder: sonnet, reviewer: opus }\n`);
  writeFileSync(path.join(f, '.mcp.json'), '{}');
  return f;
}
type Call = { args: string[]; env: NodeJS.ProcessEnv; input: string };
function fake(out: unknown, status = 0): { run: Runner; calls: Call[] } {
  const calls: Call[] = [];
  return { calls, run: async (_c, args, o) => {
    calls.push({ args, env: o.env, input: o.input });
    o.onLine('{"type":"system","subtype":"init"}');
    o.onLine('{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Grep","input":{"pattern":"orders"}}]}}');
    if (typeof out === 'string') o.onLine(out);
    else o.onLine(JSON.stringify({ type: 'result', ...(out as object) }));
    return { status, stderr: 'boom' };
  } };
}
const flag = (c: Call, name: string): string => c.args[c.args.indexOf(name) + 1];

test('a run gets its model, limits and tools, the prompt on stdin, and no tracker key', async () => {
  const f = factory();
  const saved = process.env.LINEAR_API_KEY;
  process.env.LINEAR_API_KEY = 'secret';
  try {
    const { run, calls } = fake({ result: 'done', session_id: 's', usage: { input_tokens: 10, output_tokens: 5 } });
    const a = await createAgent(f, run)({ ticket: 'SHOP-1', step: 'code', agent: 'coder', prompt: 'the plan', sessionId: 's', allow: ['Bash(npm test:*)'] });
    assert.deepEqual(a, { text: 'done', data: undefined, sessionId: 's', tokens: 15 });
    const [c] = calls;
    assert.deepEqual([flag(c, '--agent'), flag(c, '--model'), flag(c, '--max-turns'), flag(c, '--session-id'), flag(c, '--allowedTools')], ['coder', 'sonnet', '7', 's', 'Bash(npm test:*)']);
    assert.ok(c.args.includes('--strict-mcp-config'));
    assert.equal(c.input, 'the plan');
    assert.ok(!c.args.includes('the plan'), 'not in the process list');
    assert.deepEqual([c.env.LINEAR_API_KEY, c.env.FACTORY_RUN, c.env.FACTORY_TICKET], [undefined, '1', 'SHOP-1']);
    const b = createStore(f).read('SHOP-1');
    assert.deepEqual([b.tokens, b.runs[0].step], [15, 'code']);
  } finally {
    if (saved === undefined) delete process.env.LINEAR_API_KEY;
    else process.env.LINEAR_API_KEY = saved;
  }
});

test('while it runs, the agent says what it does', async () => {
  const heard: string[] = [];
  await createAgent(factory(), fake({ result: 'x' }).run, (a) => heard.push(a))({ ticket: 'SHOP-1', step: 'plan', agent: 'advisor', prompt: 'p' });
  assert.deepEqual(heard, ['Grep orders']);
});

test('the real process: its lines arrive one by one, and the whole answer is read', async () => {
  const f = factory();
  const bin = path.join(f, 'bin');
  mkdirSync(bin);
  // Text longer than one read, with characters of several bytes that a read may cut in two.
  const long = 'čšž€'.repeat(60_000);
  writeFileSync(path.join(f, 'out'), `{"type":"assistant","message":{"content":[{"type":"text","text":"x"}]}}\n${JSON.stringify({ type: 'result', result: long, session_id: 's' })}`);
  writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\ncat > "${f}/in"\ncat "${f}/out"\n`);
  chmodSync(path.join(bin, 'claude'), 0o755);
  const old = process.env.PATH;
  process.env.PATH = `${bin}:${old}`;
  try {
    const heard: string[] = [];
    const a = await createAgent(f, undefined, (x) => heard.push(x))({ ticket: 'SHOP-1', step: 'plan', agent: 'advisor', prompt: 'the plan' });
    assert.ok(a.text === long, 'nothing is lost or garbled');
    assert.deepEqual(heard, ['writing']);
    assert.equal(readFileSync(path.join(f, 'in'), 'utf8'), 'the plan');
  } finally {
    process.env.PATH = old;
  }
});

test('every agent but the coder is started without edit tools', async () => {
  const { run, calls } = fake({ result: '{"ok":true}' });
  const a = await createAgent(factory(), run)({ ticket: 'SHOP-1', step: 'review', agent: 'reviewer', prompt: 'p', schema: { type: 'object' }, resume: 'r' });
  assert.deepEqual(a.data, { ok: true });
  assert.match(flag(calls[0], '--disallowedTools'), /Edit,Write/);
  assert.equal(flag(calls[0], '--resume'), 'r');
});

test('structured output wins over text, and text around JSON is ignored', () => {
  assert.deepEqual(answerData({ structured_output: { a: 1 }, result: '{"a":2}' }), { a: 1 });
  assert.deepEqual(answerData({ result: 'Here it is:\n```json\n{"a":2}\n```' }), { a: 2 });
  assert.equal(answerData({ result: 'no' }), undefined);
});

test('failures: no answer, an error with its session, missing data, a spent budget', async () => {
  const req = { ticket: 'SHOP-1', step: 'plan', agent: 'advisor', prompt: 'p' } as const;
  await assert.rejects(createAgent(factory(), fake('', 1).run)(req), (e) => e instanceof AgentError && !e.sessionId && /boom/.test(e.message));
  await assert.rejects(createAgent(factory(), fake({ is_error: true, result: 'overloaded', session_id: 's' }).run)(req), (e) => e instanceof AgentError && e.sessionId === 's');
  await assert.rejects(createAgent(factory(), fake({ result: 'prose' }).run)({ ...req, schema: {} }), /did not return the data/);
  const f = factory(10);
  const spent = fake({ result: 'x', usage: { input_tokens: 50 } });
  await createAgent(f, spent.run)(req);
  await assert.rejects(createAgent(f, spent.run)(req), BudgetError);
  assert.equal(spent.calls.length, 1, 'nothing is started once the budget is spent');
});
