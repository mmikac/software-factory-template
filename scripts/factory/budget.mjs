#!/usr/bin/env node
// Budget + circuit breaker for factory tickets (spec sections 4.2 and 13).
//
// State lives in the MAIN checkout's .factory/budget/<ID>.json, so every
// worktree of the same ticket shares one budget. Limits come from
// factory.config.yaml -> budgets.
//
//   node scripts/factory/budget.mjs check <ID>            exit 0 ok, 3 breaker open / over budget
//   node scripts/factory/budget.mjs fix-round <ID> [--reason "..."]
//                                                          count a failed checks/QA/review round
//   node scripts/factory/budget.mjs record <ID> --step S --tokens N [--turns N] [--result R]
//   node scripts/factory/budget.mjs record-json <ID> --step S <claude -p JSON file>
//   node scripts/factory/budget.mjs status [<ID>]
//   node scripts/factory/budget.mjs reset <ID>             human only, after unblocking a ticket
//
// Exit codes: 0 ok, 2 usage error, 3 circuit breaker open (stop, label
// claude-blocked, move to Needs input, post a summary).

import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';

export const BREAKER_EXIT = 3;

function mainRoot(cwd) {
  if (process.env.FACTORY_STATE_ROOT) return process.env.FACTORY_STATE_ROOT;
  const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
    cwd,
    encoding: 'utf8',
  }).trim();
  return path.dirname(common);
}

export function loadBudgets(configPath) {
  const cfg = existsSync(configPath) ? parse(readFileSync(configPath, 'utf8')) ?? {} : {};
  const b = cfg.budgets ?? {};
  return {
    maxTurnsPerStep: Number(b.max_turns_per_step ?? 60),
    maxTokensPerTicket: Number(b.max_tokens_per_ticket ?? 2_000_000),
    maxFixRounds: Number(b.max_fix_rounds ?? 3),
  };
}

function validateId(id) {
  if (!/^[A-Za-z][A-Za-z0-9]*-\d+$/.test(id ?? '')) {
    throw new UsageError(`ticket id must look like ENG-123 (got '${id ?? ''}')`);
  }
  return id.toUpperCase();
}

class UsageError extends Error {}

function parseFlags(args) {
  const flags = {};
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith('--')) flags[args[i].slice(2)] = args[i + 1]?.startsWith('--') ? true : args[++i];
    else rest.push(args[i]);
  }
  return { flags, rest };
}

export function createStore(stateRoot) {
  const dir = path.join(stateRoot, '.factory', 'budget');
  const file = (id) => path.join(dir, `${id}.json`);
  return {
    read(id) {
      return existsSync(file(id))
        ? JSON.parse(readFileSync(file(id), 'utf8'))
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
      return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)) : [];
    },
    metrics(line) {
      mkdirSync(path.join(stateRoot, '.factory'), { recursive: true });
      appendFileSync(path.join(stateRoot, '.factory', 'metrics.jsonl'), JSON.stringify(line) + '\n');
    },
  };
}

function trip(state, reason) {
  state.blocked = true;
  state.blockedReason = reason;
  return state;
}

function breakerMessage(state, limits) {
  return [
    `CIRCUIT BREAKER OPEN for ${state.ticket}: ${state.blockedReason}`,
    `(fix rounds ${state.fixRounds}/${limits.maxFixRounds}, tokens ${state.tokens}/${limits.maxTokensPerTicket})`,
    'Stop now. On the ticket: add the blocked label, move it to "Needs input", remove the working',
    'label, and post a summary of what failed and what you tried. Do not continue the work.',
  ].join('\n');
}

/** Pure core, exported for tests. Returns { code, out }. */
export function run(argv, { store, limits, now = () => new Date().toISOString() }) {
  const [cmd, ...args] = argv;
  const { flags, rest } = parseFlags(args);
  const id = cmd === 'status' && rest.length === 0 ? null : validateId(rest[0]);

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
      s.fixRounds += 1;
      s.runs.push({ at: now(), step: 'fix-round', reason: flags.reason ?? null });
      if (s.fixRounds >= limits.maxFixRounds) trip(s, `${s.fixRounds} failed fix rounds${flags.reason ? ` (last: ${flags.reason})` : ''}`);
      store.write(id, s);
      return s.blocked
        ? { code: BREAKER_EXIT, out: breakerMessage(s, limits) }
        : { code: 0, out: `fix round ${s.fixRounds}/${limits.maxFixRounds} recorded for ${id}` };
    }
    case 'record':
    case 'record-json': {
      let tokens = Number(flags.tokens ?? 0);
      let turns = Number(flags.turns ?? 0);
      let result = flags.result ?? 'unknown';
      let costUsd = null;
      if (cmd === 'record-json') {
        const src = rest[1];
        if (!src) throw new UsageError('record-json needs the path of a `claude -p --output-format json` result');
        const j = JSON.parse(readFileSync(src === '-' ? 0 : src, 'utf8'));
        const u = j.usage ?? {};
        tokens = (u.input_tokens ?? 0) + (u.output_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
        turns = j.num_turns ?? 0;
        result = j.subtype ?? (j.is_error ? 'error' : 'success');
        costUsd = j.total_cost_usd ?? null;
      }
      if (!Number.isFinite(tokens) || tokens < 0) throw new UsageError('--tokens must be a non-negative number');
      const s = store.read(id);
      s.tokens += tokens;
      s.turns += turns;
      const entry = { at: now(), step: flags.step ?? 'unknown', tokens, turns, result, costUsd };
      s.runs.push(entry);
      if (s.tokens > limits.maxTokensPerTicket) trip(s, `token budget exceeded (${s.tokens} > ${limits.maxTokensPerTicket})`);
      if (result === 'error_max_turns') trip(s, `step '${entry.step}' hit max turns (${limits.maxTurnsPerStep})`);
      store.write(id, s);
      store.metrics({ ticket: id, ...entry, fixRounds: s.fixRounds });
      return s.blocked
        ? { code: BREAKER_EXIT, out: breakerMessage(s, limits) }
        : { code: 0, out: `recorded ${tokens} tokens for ${id} (total ${s.tokens}/${limits.maxTokensPerTicket})` };
    }
    case 'status': {
      const ids = id ? [id] : store.list();
      return { code: 0, out: JSON.stringify(ids.map((i) => store.read(i)), null, 2) };
    }
    case 'reset': {
      store.remove(id);
      return { code: 0, out: `budget and breaker reset for ${id}` };
    }
    default:
      throw new UsageError(`unknown command '${cmd ?? ''}' (check | fix-round | record | record-json | status | reset)`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const root = mainRoot(process.cwd());
    const limits = loadBudgets(path.join(process.env.FACTORY_CONFIG_DIR ?? root, 'factory.config.yaml'));
    const { code, out } = run(process.argv.slice(2), { store: createStore(root), limits });
    (code === 0 ? process.stdout : process.stderr).write(out + '\n');
    process.exit(code);
  } catch (e) {
    process.stderr.write(`budget: ${e.message}\n`);
    process.exit(e instanceof UsageError ? 2 : 1);
  }
}
