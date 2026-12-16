// Tests for the budget / circuit-breaker helper and for agent<->config model drift.
// Run with `make test-hooks` (part of `make check`).
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { BREAKER_EXIT, createStore, loadBudgets, run, type Limits, type RunContext, type TicketBudget } from './budget.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const limits: Limits = { maxTurnsPerStep: 10, maxTokensPerTicket: 1000, maxFixRounds: 3 };
const fresh = (): RunContext => ({ store: createStore(mkdtempSync(path.join(tmpdir(), 'budget-'))), limits });

test('a new ticket is within budget', () => {
  const ctx = fresh();
  assert.equal(run(['check', 'ENG-1'], ctx).code, 0);
});

test('the breaker opens on the third failed fix round and stays open', () => {
  const ctx = fresh();
  assert.equal(run(['fix-round', 'ENG-1', '--reason', 'lint'], ctx).code, 0);
  assert.equal(run(['fix-round', 'ENG-1'], ctx).code, 0);
  const third = run(['fix-round', 'ENG-1', '--reason', 'tests'], ctx);
  assert.equal(third.code, BREAKER_EXIT);
  assert.match(third.out, /CIRCUIT BREAKER OPEN/);
  assert.equal(run(['check', 'ENG-1'], ctx).code, BREAKER_EXIT);
  assert.equal(run(['check', 'ENG-2'], ctx).code, 0, 'other tickets are unaffected');
  assert.equal(run(['reset', 'ENG-1'], ctx).code, 0);
  assert.equal(run(['check', 'ENG-1'], ctx).code, 0);
});

test('the breaker opens when the token budget is exceeded', () => {
  const ctx = fresh();
  assert.equal(run(['record', 'ENG-1', '--step', 'plan', '--tokens', '600'], ctx).code, 0);
  assert.equal(run(['record', 'ENG-1', '--step', 'execute', '--tokens', '600'], ctx).code, BREAKER_EXIT);
  assert.equal(run(['check', 'ENG-1'], ctx).code, BREAKER_EXIT);
});

test('record-json reads claude -p output and trips on max turns', () => {
  const ctx = fresh();
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'budget-json-')), 'run.json');
  writeFileSync(
    file,
    JSON.stringify({
      subtype: 'error_max_turns',
      num_turns: 10,
      total_cost_usd: 0.5,
      usage: { input_tokens: 10, output_tokens: 20, cache_creation_input_tokens: 30, cache_read_input_tokens: 9999 },
      modelUsage: {
        'claude-sonnet-x': { inputTokens: 8, outputTokens: 15, cacheCreationInputTokens: 20, cacheReadInputTokens: 9000, costUSD: 0.4 },
        'claude-haiku-x': { inputTokens: 2, outputTokens: 5, cacheCreationInputTokens: 10, cacheReadInputTokens: 999, costUSD: 0.1 },
      },
    }),
  );
  const res = run(['record-json', 'ENG-1', file, '--step', 'execute'], ctx);
  assert.equal(res.code, BREAKER_EXIT);
  const [state] = JSON.parse(run(['status', 'ENG-1'], ctx).out) as TicketBudget[];
  assert.equal(state.tokens, 60, 'cache reads are not counted');
  assert.equal(state.turns, 10);
  const lastRun = state.runs.at(-1);
  assert.deepEqual(Object.keys(lastRun?.models ?? {}).sort(), ['claude-haiku-x', 'claude-sonnet-x'], 'per-model usage kept for the dashboard');
  assert.equal(lastRun?.models?.['claude-sonnet-x'].output, 15);
});

test('rejects malformed ticket ids', () => {
  assert.throws(() => run(['check', '../../etc'], fresh()), /ENG-123/);
});

test('factory.config.yaml budgets load', () => {
  const b = loadBudgets(path.join(root, 'factory.config.yaml'));
  assert.ok(b.maxFixRounds > 0 && b.maxTokensPerTicket > 0 && b.maxTurnsPerStep > 0);
});

test('agent models match factory.config.yaml', () => {
  const config = parse(readFileSync(path.join(root, 'factory.config.yaml'), 'utf8')) as { models: Record<string, string> };
  const { models } = config;
  const dir = path.join(root, '.claude', 'agents');
  const files = readdirSync(dir).filter((f) => f.endsWith('.md'));
  assert.ok(files.length >= 4);
  for (const f of files) {
    const fm = readFileSync(path.join(dir, f), 'utf8').match(/^---\n([\s\S]*?)\n---/);
    assert.ok(fm, `${f} has frontmatter`);
    if (!fm) continue;
    const meta = parse(fm[1]) as { name: string; model: string };
    assert.equal(meta.name, f.replace(/\.md$/, ''), `${f} name`);
    assert.equal(meta.model, models[meta.name], `${f} model matches factory.config.yaml`);
  }
});
