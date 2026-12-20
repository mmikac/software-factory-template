#!/usr/bin/env node
// make init: set up the factory hub on this laptop (spec section 4.1).
//
//   make init                                  interactive
//   make init ARGS="--defaults"                accept every default (non-interactive)
//   make init ARGS="--answers answers.json"    non-interactive, from a JSON file (see Answers)
//
// It checks the tools the hub needs (Claude Code, gh, git), then writes the hub's
// settings into factory.config.yaml. Projects (tracker MCP, board, every GitHub repo,
// compliance, scan) are linked with `make add-project` (spec section 4.2, being built);
// until then the first project's tracker is set here.

import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { parseDocument } from 'yaml';

export type Tracker = 'linear' | 'jira';

export interface Answers {
  tracker: Tracker;
  linearTeam?: string;
  jiraSite?: string;
  jiraProject?: string;
  codeOnlyInActiveSprint: boolean;
  maxConcurrency: number;
  maxTokensPerTicket: number;
  maxTurnsPerStep: number;
  maxFixRounds: number;
  branchPrefix: string;
  uiPort: number;
}

export const DEFAULTS: Answers = {
  tracker: 'linear',
  linearTeam: 'ENG',
  jiraSite: 'example.atlassian.net',
  jiraProject: 'ENG',
  codeOnlyInActiveSprint: true,
  maxConcurrency: 2,
  maxTokensPerTicket: 2_000_000,
  maxTurnsPerStep: 60,
  maxFixRounds: 3,
  branchPrefix: 'claude/',
  uiPort: 4310,
};

// ---- Pure transformations (tested in init.test.ts) ----------------------------

/** Applies the answers to factory.config.yaml text, keeping its comments. */
export function applyConfig(text: string, a: Answers): string {
  const doc = parseDocument(text);
  doc.set('tracker', a.tracker);
  if (a.tracker === 'linear') doc.setIn(['linear', 'team'], a.linearTeam);
  if (a.tracker === 'jira') {
    doc.setIn(['jira', 'site'], a.jiraSite);
    doc.setIn(['jira', 'project'], a.jiraProject);
  }
  doc.setIn(['scope', 'code_only_in_active_sprint'], a.codeOnlyInActiveSprint);
  doc.setIn(['dispatcher', 'max_concurrency'], a.maxConcurrency);
  doc.setIn(['budgets', 'max_tokens_per_ticket'], a.maxTokensPerTicket);
  doc.setIn(['budgets', 'max_turns_per_step'], a.maxTurnsPerStep);
  doc.setIn(['budgets', 'max_fix_rounds'], a.maxFixRounds);
  doc.setIn(['git', 'branch_prefix'], a.branchPrefix);
  doc.setIn(['ui', 'port'], a.uiPort);
  return doc.toString();
}

export interface ToolCheck {
  tool: string;
  ok: boolean;
  detail: string;
}

type Run = (cmd: string, args: string[]) => { status: number | null; stdout: string };

const realRun: Run = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8' });
  return { status: r.error ? null : r.status, stdout: (r.stdout ?? '').trim() };
};

/** The tools the hub needs on this laptop. Never prints tokens: only exit codes and versions. */
export function checkTools(run: Run = realRun): ToolCheck[] {
  const version = (cmd: string, args: string[], how: string): ToolCheck => {
    const r = run(cmd, args);
    return r.status === 0 ? { tool: cmd, ok: true, detail: r.stdout.split('\n')[0] } : { tool: cmd, ok: false, detail: how };
  };
  const checks = [
    version('git', ['--version'], 'install git'),
    version('claude', ['--version'], 'install Claude Code: https://code.claude.com/docs'),
    version('gh', ['--version'], 'install the GitHub CLI: https://cli.github.com'),
  ];
  if (checks[2].ok) {
    const auth = run('gh', ['auth', 'status']);
    checks.push(auth.status === 0 ? { tool: 'gh auth', ok: true, detail: 'logged in' } : { tool: 'gh auth', ok: false, detail: 'run: gh auth login' });
  }
  return checks;
}

// ---- Interactive layer ----------------------------------------------------------

type Ask = (question: string, fallback: string) => Promise<string>;

async function choose<T extends string>(ask: Ask, q: string, options: readonly T[], fallback: T): Promise<T> {
  for (;;) {
    const v = (await ask(`${q} (${options.join(' / ')})`, fallback)).toLowerCase();
    if ((options as readonly string[]).includes(v)) return v as T;
    console.log(`  please answer one of: ${options.join(', ')}`);
  }
}

async function number(ask: Ask, q: string, fallback: number): Promise<number> {
  for (;;) {
    const v = Number((await ask(q, String(fallback))).replace(/[_,\s]/g, ''));
    if (Number.isFinite(v) && v >= 0) return v;
    console.log('  please enter a number');
  }
}

async function yesNo(ask: Ask, q: string, fallback: boolean): Promise<boolean> {
  return (await choose(ask, q, ['yes', 'no'] as const, fallback ? 'yes' : 'no')) === 'yes';
}

export async function interview(ask: Ask): Promise<Answers> {
  const a: Answers = { ...DEFAULTS };
  console.log('\nFactory hub setup. Press Enter to accept the [default].\n');
  a.tracker = await choose(ask, 'Tracker of your first project', ['linear', 'jira'] as const, 'linear');
  if (a.tracker === 'linear') {
    a.linearTeam = (await ask('Linear team key (the prefix of issue ids, e.g. ENG)', DEFAULTS.linearTeam ?? 'ENG')).toUpperCase();
  } else {
    a.jiraSite = await ask('Jira site', DEFAULTS.jiraSite ?? '');
    a.jiraProject = (await ask('Jira project key', DEFAULTS.jiraProject ?? 'ENG')).toUpperCase();
  }
  a.codeOnlyInActiveSprint = await yesNo(ask, 'Backlog tickets: refine only, write code only for tickets in the active sprint/cycle?', true);
  a.maxConcurrency = await number(ask, 'Tickets the dispatcher may run in parallel (Phase 2)', DEFAULTS.maxConcurrency);
  a.maxTokensPerTicket = await number(ask, 'Token budget per ticket (input + output + cache writes)', DEFAULTS.maxTokensPerTicket);
  a.maxTurnsPerStep = await number(ask, 'Max turns per step', DEFAULTS.maxTurnsPerStep);
  a.maxFixRounds = await number(ask, 'Failed fix rounds before the circuit breaker stops a ticket', DEFAULTS.maxFixRounds);
  a.branchPrefix = await ask('Branch prefix for ticket branches', DEFAULTS.branchPrefix);
  a.uiPort = await number(ask, 'Port for the Factory UI', DEFAULTS.uiPort);
  return a;
}

async function main(): Promise<void> {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const args = process.argv.slice(2);

  console.log('Checking tools:');
  const checks = checkTools();
  for (const c of checks) console.log(`  ${c.ok ? 'ok  ' : 'MISSING'} ${c.tool}: ${c.detail}`);

  let answers: Answers;
  if (args.includes('--defaults')) {
    answers = { ...DEFAULTS };
  } else if (args.includes('--answers')) {
    const file = args[args.indexOf('--answers') + 1];
    answers = { ...DEFAULTS, ...(JSON.parse(readFileSync(file, 'utf8')) as Partial<Answers>) };
  } else {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
    // An async line iterator buffers lines, so piped answers (echo ... | make init) aren't lost.
    const lines = rl[Symbol.asyncIterator]();
    const ask: Ask = async (q, fallback) => {
      process.stdout.write(`${q} [${fallback}]: `);
      const next = await lines.next();
      if (next.done) throw new Error('input ended before all questions were answered');
      if (!process.stdin.isTTY) process.stdout.write(`${next.value}\n`);
      return next.value.trim() || fallback;
    };
    try {
      answers = await interview(ask);
    } finally {
      rl.close();
    }
  }

  const config = path.join(root, 'factory.config.yaml');
  writeFileSync(config, applyConfig(readFileSync(config, 'utf8'), answers));
  console.log('\n  factory.config.yaml updated');
  if (checks.some((c) => !c.ok)) console.log('  Fix the MISSING tools above, then run make init again.');
  console.log('\nNext: see SETUP.md (connect the tracker MCP, statuses and labels, branch protection).');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e: unknown) => {
    process.stderr.write(`init: ${(e as Error).message}\n`);
    process.exit(1);
  });
}
