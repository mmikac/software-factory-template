// One agent run (claude.ts): what Claude Code is started with, and how its answers and failures are read.
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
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
  return { calls, run: async (_c, args, o) => (calls.push({ args, env: o.env, input: o.input }), { status, stdout: typeof out === 'string' ? out : JSON.stringify(out), stderr: 'boom' }) };
}
const flag = (c: Call, name: string): string => c.args[c.args.indexOf(name) + 1];

test('a run gets its model, limits and tools, the prompt on stdin, and no tracker key', async () => {
  const f = factory();
  const saved = process.env.LINEAR_API_KEY;
  process.env.LINEAR_API_KEY = 'secret';
  try {
    const { run, calls } = fake({ result: 'done', session_id: 's', usage: { input_tokens: 10, output_tokens: 5 } });
    const a = await createAgent(f, run)({ ticket: 'SHOP-1', step: 'code', agent: 'coder', prompt: 'the plan', sessionId: 's', allow: ['Bash(npm test:*)'] });
    assert.deepEqual(a, { text: 'done', data: undefined, sessionId: 's' });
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
