#!/usr/bin/env node
// Budget + circuit breaker for factory tickets (spec sections 4.2 and 13).
// Runs with Node's built-in TypeScript support (erasable syntax only).
//
// State lives in the MAIN checkout's .factory/budget/<ID>.json, so every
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
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPath, loadConfig } from './config.ts';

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
  write(id: string, state: TicketBudget): void;
  remove(id: string): void;
  list(): string[];
  metrics(line: Record<string, unknown>): void;
}

export interface RunContext {
  store: Store;
  limits: Limits;
  now?: () => string;
}

export interface RunResult {
  code: number;
  out: string;
}

/** Shape of `claude -p --output-format json` that we read. */
interface ClaudeResult {
  subtype?: string;
  is_error?: boolean;
  num_turns?: number;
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

export function createStore(stateRoot: string): Store {
  const dir = path.join(stateRoot, '.factory', 'budget');
  const file = (id: string): string => path.join(dir, `${id}.json`);
  return {
    read(id) {
      return existsSync(file(id))
        ? (JSON.parse(readFileSync(file(id), 'utf8')) as TicketBudget)
        : { ticket: id, fixRounds: 0, tokens: 0, turns: 0, runs: [], blocked: false, blockedReason: null };
    },
    write(id, state) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(file(id), JSON.stringify(state, null, 2) + '\n');
    },
    remove(id) {
      rmSync(file(id), { force: true });
    },
    list() {
      return existsSync(dir)
        ? readdirSync(dir)
            .filter((f) => f.endsWith('.json'))
            .map((f) => f.slice(0, -5))
        : [];
    },
    metrics(line) {
      mkdirSync(path.join(stateRoot, '.factory'), { recursive: true });
      appendFileSync(path.join(stateRoot, '.factory', 'metrics.jsonl'), JSON.stringify(line) + '\n');
    },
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
    'Stop now. On the ticket: add the blocked label, move it to "Needs input", remove the working',
    'label, and post a summary of what failed and what you tried. Do not continue the work.',
  ].join('\n');
}

/** Pure core, exported for tests. */
export function run(argv: string[], { store, limits, now = () => new Date().toISOString() }: RunContext): RunResult {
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
      s.runs.push({ at: now(), step: 'fix-round', reason });
      if (s.fixRounds >= limits.maxFixRounds) trip(s, `${s.fixRounds} failed fix rounds${reason ? ` (last: ${reason})` : ''}`);
      store.write(id, s);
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
      let models: Record<string, ModelUsage> | undefined;
      if (cmd === 'record-json') {
        const src = rest[1];
        if (!src) throw new UsageError('record-json needs the path of a `claude -p --output-format json` result');
        const j = JSON.parse(readFileSync(src === '-' ? 0 : src, 'utf8')) as ClaudeResult;
        const u = j.usage ?? {};
        // Cache reads are cheap and re-read every turn, so they don't count against the budget.
        tokens = (u.input_tokens ?? 0) + (u.output_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
        turns = j.num_turns ?? 0;
        result = j.subtype ?? (j.is_error ? 'error' : 'success');
        costUsd = j.total_cost_usd ?? null;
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
      const entry: RunEntry = { at: now(), step: str(flags.step) ?? 'unknown', tokens, turns, result, costUsd, ...(models && { models }) };
      s.runs.push(entry);
      if (s.tokens > limits.maxTokensPerTicket) trip(s, `token budget exceeded (${s.tokens} > ${limits.maxTokensPerTicket})`);
      if (result === 'error_max_turns') trip(s, `step '${entry.step}' hit max turns (${limits.maxTurnsPerStep})`);
      store.write(id, s);
      store.metrics({ ticket: id, ...entry, fixRounds: s.fixRounds });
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
