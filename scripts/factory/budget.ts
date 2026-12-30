#!/usr/bin/env node
// Budget + circuit breaker for factory tickets (spec sections 4.2 and 13).
// Runs with Node's built-in TypeScript support (erasable syntax only).
//
// State lives in the MAIN checkout's factory database (store.ts), so every
// worktree of the same ticket shares one budget. Limits come from
// factory.config.yaml -> budgets, overridden by project.yaml -> settings.budgets.
//
//   node scripts/factory/budget.ts check <ID>            exit 0 ok, 3 breaker open / over budget
//   node scripts/factory/budget.ts fix-round <ID> [--reason "..."]
//                                                         count a failed checks/QA/review round
//   node scripts/factory/budget.ts record <ID> --step S --tokens N [--turns N] [--result R]
//   node scripts/factory/budget.ts record-json <ID> --step S <claude -p JSON file>
//   node scripts/factory/budget.ts status [<ID>]
//   node scripts/factory/budget.ts reset <ID>             human only, after unblocking a ticket
//
// Exit codes: 0 ok, 2 usage error, 3 circuit breaker open (stop, label
// claude-blocked, move to Needs input, post a summary).

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPath, loadConfig } from './config.ts';
import { openStore, transaction } from './store.ts';

export const BREAKER_EXIT = 3;

export interface Limits {
  maxTurnsPerStep: number;
  maxTokensPerTicket: number;
  maxFixRounds: number;
}

export interface RunEntry {
  at: string;
  step: string;
  tokens?: number;
  turns?: number;
  result?: string;
  costUsd?: number | null;
  reason?: string | null;
  durationMs?: number | null;
  /** Per-model usage for the dashboard: model id -> tokens and cost. */
  models?: Record<string, ModelUsage>;
}

export interface ModelUsage {
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
  costUsd: number | null;
}

export interface TicketBudget {
  ticket: string;
  fixRounds: number;
  tokens: number;
  turns: number;
  runs: RunEntry[];
  blocked: boolean;
  blockedReason: string | null;
}

export interface Store {
  read(id: string): TicketBudget;
  /** Saves the totals and the run that changed them. */
  write(id: string, state: TicketBudget, entry: RunEntry): void;
  /** Clears the totals and the breaker; the runs stay, they are the usage history. */
  remove(id: string): void;
  list(): string[];
  /** Runs `f` as one unit: another process can't change the budget in between. */
  atomic<T>(f: () => T): T;
}

export interface RunContext {
  store: Store;
  limits: Limits;
  now?: () => string;
  /** The result to record when record-json is given '-' by code instead of a file. */
  input?: ClaudeResult;
}

export interface RunResult {
  code: number;
  out: string;
}

/** Shape of a `claude -p` result (json, or the last line of stream-json) that we read. */
export interface ClaudeResult {
  subtype?: string;
  is_error?: boolean;
  num_turns?: number;
  duration_ms?: number;
  total_cost_usd?: number;
  /** Per-model breakdown, keyed by model id (also covers subagents on other models). */
  modelUsage?: Record<
    string,
    { inputTokens?: number; outputTokens?: number; cacheReadInputTokens?: number; cacheCreationInputTokens?: number; costUSD?: number }
  >;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    cache_creation_input_tokens?: number;
    cache_read_input_tokens?: number;
  };
}

/** What a run counts for. Cache reads are cheap and re-read every turn, so they are left out. */
export function tokensOf({ usage: u = {} }: ClaudeResult): number {
  return (u.input_tokens ?? 0) + (u.output_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
}

export class UsageError extends Error {}

function mainRoot(cwd: string): string {
  if (process.env.FACTORY_STATE_ROOT) return process.env.FACTORY_STATE_ROOT;
  const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
    cwd,
    encoding: 'utf8',
  }).trim();
  return path.dirname(common);
}

/** Budgets from the factory's settings: factory.config.yaml, overridden by project.yaml settings. */
export function loadBudgets(factoryRoot: string): Limits {
  const b = (getPath(loadConfig(factoryRoot), 'budgets') ?? {}) as Record<string, unknown>;
  return {
    maxTurnsPerStep: Number(b.max_turns_per_step ?? 60),
    maxTokensPerTicket: Number(b.max_tokens_per_ticket ?? 2_000_000),
    maxFixRounds: Number(b.max_fix_rounds ?? 3),
  };
}

function validateId(id: string | undefined): string {
  if (!id || !/^[A-Za-z][A-Za-z0-9]*-\d+$/.test(id)) {
    throw new UsageError(`ticket id must look like ENG-123 (got '${id ?? ''}')`);
  }
  return id.toUpperCase();
}

function parseFlags(args: string[]): { flags: Record<string, string | true>; rest: string[] } {
  const flags: Record<string, string | true> = {};
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith('--')) {
      const next = args[i + 1];
      flags[args[i].slice(2)] = next === undefined || next.startsWith('--') ? true : args[++i];
    } else {
      rest.push(args[i]);
    }
  }
  return { flags, rest };
}

const str = (v: string | true | undefined): string | undefined => (typeof v === 'string' ? v : undefined);

interface BudgetRow {
  fix_rounds: number;
  tokens: number;
  turns: number;
  blocked: number;
  reason: string | null;
}
interface RunRow {
  at: string;
  ticket: string;
  step: string;
  tokens: number;
  turns: number;
  result: string | null;
  cost_usd: number | null;
  reason: string | null;
  models: string | null;
  duration_ms: number | null;
}

function toEntry(r: RunRow): RunEntry {
  return {
    at: r.at,
    step: r.step,
    tokens: r.tokens,
    turns: r.turns,
    costUsd: r.cost_usd,
    durationMs: r.duration_ms,
    ...(r.result && { result: r.result }),
    ...(r.reason && { reason: r.reason }),
    ...(r.models && { models: JSON.parse(r.models) as Record<string, ModelUsage> }),
  };
}

/** Every run of every ticket, oldest first: the usage history. */
export function readRuns(stateRoot: string): (RunEntry & { ticket: string })[] {
  return (openStore(stateRoot).prepare('SELECT * FROM runs ORDER BY id').all() as unknown as RunRow[]).map((r) => ({ ticket: r.ticket, ...toEntry(r) }));
}

export function createStore(stateRoot: string): Store {
  const db = openStore(stateRoot);
  return {
    read(id) {
      const b = db.prepare('SELECT * FROM budgets WHERE ticket = ?').get(id) as BudgetRow | undefined;
      const runs = db.prepare('SELECT * FROM runs WHERE ticket = ? ORDER BY id').all(id) as unknown as RunRow[];
      return {
        ticket: id,
        fixRounds: b?.fix_rounds ?? 0,
        tokens: b?.tokens ?? 0,
        turns: b?.turns ?? 0,
        runs: runs.map(toEntry),
        blocked: !!b?.blocked,
        blockedReason: b?.reason ?? null,
      };
    },
    write(id, s, e) {
      db.prepare(
        `INSERT INTO budgets (ticket, fix_rounds, tokens, turns, blocked, reason) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (ticket) DO UPDATE SET fix_rounds = excluded.fix_rounds, tokens = excluded.tokens, turns = excluded.turns, blocked = excluded.blocked, reason = excluded.reason`,
      ).run(id, s.fixRounds, s.tokens, s.turns, s.blocked ? 1 : 0, s.blockedReason);
      db.prepare('INSERT INTO runs (at, ticket, step, tokens, turns, result, cost_usd, reason, models, duration_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
        e.at, id, e.step, e.tokens ?? 0, e.turns ?? 0, e.result ?? null, e.costUsd ?? null, e.reason ?? null, e.models ? JSON.stringify(e.models) : null, e.durationMs ?? null,
      );
    },
    remove(id) {
      db.prepare('DELETE FROM budgets WHERE ticket = ?').run(id);
    },
    list() {
      return (db.prepare('SELECT ticket FROM budgets ORDER BY ticket').all() as { ticket: string }[]).map((r) => r.ticket);
    },
    atomic: (f) => transaction(db, f),
  };
}

function trip(state: TicketBudget, reason: string): void {
  state.blocked = true;
  state.blockedReason = reason;
}

function breakerMessage(state: TicketBudget, limits: Limits): string {
  return [
    `CIRCUIT BREAKER OPEN for ${state.ticket}: ${state.blockedReason}`,
    `(fix rounds ${state.fixRounds}/${limits.maxFixRounds}, tokens ${state.tokens}/${limits.maxTokensPerTicket})`,
    'Stop now: a human decides what happens next (make budget-reset T=<ID> after that).',
  ].join('\n');
}

/** One command, as one unit of work on the store. */
export function run(argv: string[], ctx: RunContext): RunResult {
  return ctx.store.atomic(() => command(argv, ctx));
}

function command(argv: string[], { store, limits, input, now = () => new Date().toISOString() }: RunContext): RunResult {
  const [cmd, ...args] = argv;
  const { flags, rest } = parseFlags(args);

  if (cmd === 'status') {
    const ids = rest.length ? [validateId(rest[0])] : store.list();
    return { code: 0, out: JSON.stringify(ids.map((i) => store.read(i)), null, 2) };
  }

  const id = validateId(rest[0]);
  switch (cmd) {
    case 'check': {
      const s = store.read(id);
      if (s.blocked) return { code: BREAKER_EXIT, out: breakerMessage(s, limits) };
      return {
        code: 0,
        out: `ok ${id}: fix rounds ${s.fixRounds}/${limits.maxFixRounds}, tokens ${s.tokens}/${limits.maxTokensPerTicket}, max turns per step ${limits.maxTurnsPerStep}`,
      };
    }
    case 'fix-round': {
      const s = store.read(id);
      const reason = str(flags.reason) ?? null;
      s.fixRounds += 1;
      if (s.fixRounds >= limits.maxFixRounds) trip(s, `${s.fixRounds} failed fix rounds${reason ? ` (last: ${reason})` : ''}`);
      store.write(id, s, { at: now(), step: 'fix-round', reason });
      return s.blocked
        ? { code: BREAKER_EXIT, out: breakerMessage(s, limits) }
        : { code: 0, out: `fix round ${s.fixRounds}/${limits.maxFixRounds} recorded for ${id}` };
    }
    case 'record':
    case 'record-json': {
      let tokens = Number(str(flags.tokens) ?? 0);
      let turns = Number(str(flags.turns) ?? 0);
      let result = str(flags.result) ?? 'unknown';
      let costUsd: number | null = null;
      let durationMs: number | null = null;
      let models: Record<string, ModelUsage> | undefined;
      if (cmd === 'record-json') {
        const src = rest[1];
        if (!src) throw new UsageError('record-json needs the path of a `claude -p --output-format json` result');
        const j = input && src === '-' ? input : (JSON.parse(readFileSync(src === '-' ? 0 : src, 'utf8')) as ClaudeResult);
        tokens = tokensOf(j);
        turns = j.num_turns ?? 0;
        result = j.subtype ?? (j.is_error ? 'error' : 'success');
        costUsd = j.total_cost_usd ?? null;
        durationMs = j.duration_ms ?? null;
        if (j.modelUsage) {
          models = Object.fromEntries(
            Object.entries(j.modelUsage).map(([model, m]) => [
              model,
              {
                input: m.inputTokens ?? 0,
                output: m.outputTokens ?? 0,
                cacheWrite: m.cacheCreationInputTokens ?? 0,
                cacheRead: m.cacheReadInputTokens ?? 0,
                costUsd: m.costUSD ?? null,
              },
            ]),
          );
        }
      }
      if (!Number.isFinite(tokens) || tokens < 0) throw new UsageError('--tokens must be a non-negative number');
      const s = store.read(id);
      s.tokens += tokens;
      s.turns += turns;
      const entry: RunEntry = { at: now(), step: str(flags.step) ?? 'unknown', tokens, turns, result, costUsd, durationMs, ...(models && { models }) };
      if (s.tokens > limits.maxTokensPerTicket) trip(s, `token budget exceeded (${s.tokens} > ${limits.maxTokensPerTicket})`);
      if (result === 'error_max_turns') trip(s, `step '${entry.step}' hit max turns (${limits.maxTurnsPerStep})`);
      store.write(id, s, entry);
      return s.blocked
        ? { code: BREAKER_EXIT, out: breakerMessage(s, limits) }
        : { code: 0, out: `recorded ${tokens} tokens for ${id} (total ${s.tokens}/${limits.maxTokensPerTicket})` };
    }
    case 'reset': {
      store.remove(id);
      return { code: 0, out: `budget and breaker reset for ${id}` };
    }
    default:
      throw new UsageError(`unknown command '${cmd ?? ''}' (check | fix-round | record | record-json | status | reset)`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const root = mainRoot(process.cwd());
    const limits = loadBudgets(process.env.FACTORY_CONFIG_DIR ?? root);
    const { code, out } = run(process.argv.slice(2), { store: createStore(root), limits });
    (code === 0 ? process.stdout : process.stderr).write(out + '\n');
    process.exit(code);
  } catch (e) {
    process.stderr.write(`budget: ${(e as Error).message}\n`);
    process.exit(e instanceof UsageError ? 2 : 1);
  }
}
