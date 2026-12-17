#!/usr/bin/env node
// make init: configure the factory for a project.
//
//   make init                                  interactive
//   make init ARGS="--defaults"                accept every default (non-interactive)
//   make init ARGS="--answers answers.json"    non-interactive, from a JSON file (see Answers)
//
// Two modes:
//   new       this checkout becomes the project: writes factory.config.yaml, enables the
//             chosen graph DB in docker-compose.yml, optionally removes the example module,
//             creates .env from .env.example.
//   existing  copies the factory (agents, skills, commands, hooks, scripts, Makefile, devcontainer,
//             config, docs) into another repo, without overwriting its own files: where a file
//             already exists, the factory version is written next to it (*.factory.*) and the
//             summary says what to merge.
//
// The stack is assumed to be the spec's (Nx + pnpm, NestJS, Postgres/Hasura, Valkey, OpenSearch).

import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { parseDocument } from 'yaml';

export type Tracker = 'linear' | 'jira';
export type GraphDb = 'none' | 'neo4j' | 'memgraph';

export interface Answers {
  mode: 'new' | 'existing';
  target?: string; // existing mode: path of the repo to install into
  tracker: Tracker;
  linearTeam?: string;
  jiraSite?: string;
  jiraProject?: string;
  graphDb: GraphDb;
  codeOnlyInActiveSprint: boolean;
  maxConcurrency: number;
  maxTokensPerTicket: number;
  maxTurnsPerStep: number;
  maxFixRounds: number;
  minChangedCoverage: number;
  branchPrefix: string;
  removeExample: boolean; // new mode only
}

export const DEFAULTS: Answers = {
  mode: 'new',
  tracker: 'linear',
  linearTeam: 'ENG',
  jiraSite: 'example.atlassian.net',
  jiraProject: 'ENG',
  graphDb: 'none',
  codeOnlyInActiveSprint: true,
  maxConcurrency: 2,
  maxTokensPerTicket: 2_000_000,
  maxTurnsPerStep: 60,
  maxFixRounds: 3,
  minChangedCoverage: 80,
  branchPrefix: 'claude/',
  removeExample: false,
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
  doc.setIn(['quality', 'min_changed_coverage'], a.minChangedCoverage);
  doc.setIn(['git', 'branch_prefix'], a.branchPrefix);
  doc.setIn(['app', 'graph_db'], a.graphDb);
  return doc.toString();
}

/** Uncomments one graph DB option (and the shared volume) between its >>> / <<< markers. */
export function enableGraphDb(compose: string, db: GraphDb): string {
  if (db === 'none') return compose;
  const sections = new Set([`graphdb:${db}`, 'graphdb:volume']);
  let active = false;
  return compose
    .split('\n')
    .map((line) => {
      const open = line.match(/^\s*# >>> (graphdb:\w+)/);
      if (open) {
        active = sections.has(open[1]);
        return line;
      }
      if (/^\s*# <<< graphdb:\w+/.test(line)) {
        active = false;
        return line;
      }
      return active ? line.replace(/^(\s*)# ?/, '$1') : line;
    })
    .join('\n');
}

function deleter(root: string, removed: string[]): (rel: string) => void {
  return (rel) => {
    const abs = path.join(root, rel);
    if (existsSync(abs)) {
      rmSync(abs, { recursive: true, force: true });
      removed.push(rel);
    }
  };
}

/** The example's Hasura parts: migration, table metadata, seed. Safe on any repo's hasura/. */
export function removeExampleHasura(root: string): string[] {
  const removed: string[] = [];
  const del = deleter(root, removed);
  del('hasura/migrations/default/1700000000000_create_notes');
  del('hasura/metadata/databases/default/tables/public_notes.yaml');
  del('hasura/seeds/default/1700000000001_example_notes.sql');

  const tables = path.join(root, 'hasura/metadata/databases/default/tables/tables.yaml');
  if (existsSync(tables)) {
    const rest = readFileSync(tables, 'utf8')
      .split('\n')
      .filter((l) => l.trim() && !l.includes('public_notes.yaml'));
    writeFileSync(tables, rest.length ? rest.join('\n') + '\n' : '[]\n');
  }
  return removed;
}

/** The whole example `notes` module: API code + Hasura parts. Only for this template checkout. */
export function removeExample(root: string): string[] {
  const removed = removeExampleHasura(root);
  deleter(root, removed)('apps/api/src/app/notes');
  const appModule = path.join(root, 'apps/api/src/app/app.module.ts');
  if (existsSync(appModule)) {
    const src = readFileSync(appModule, 'utf8')
      .replace(/^import \{ NotesModule \} from '\.\/notes\/notes\.module';\n/m, '')
      .replace(/,\s*NotesModule\b/, '')
      .replace(/\bNotesModule,\s*/, '');
    writeFileSync(appModule, src);
  }
  return removed;
}

export interface InstallReport {
  copied: string[];
  sideBySide: { file: string; factoryFile: string; howToMerge: string }[];
  notes: string[];
}

/** Directories the factory owns: copied as a whole (existing files with the same name are kept). */
const FACTORY_DIRS = [
  '.claude/agents',
  '.claude/skills',
  '.claude/rules',
  '.claude/commands',
  '.claude/hooks',
  'scripts/factory',
  'scripts/worktree',
  'scripts/check',
  'scripts/metrics',
  'docs/factory',
];

/** Single files: copied when missing, otherwise written next to the existing one. */
const FACTORY_FILES: { file: string; factoryFile: string; howToMerge: string }[] = [
  { file: 'Makefile', factoryFile: 'factory.mk', howToMerge: 'add `include factory.mk` to your Makefile and rename any clashing targets (check, test, lint, up, down)' },
  { file: '.claude/settings.json', factoryFile: '.claude/settings.factory.json', howToMerge: 'merge permissions and hooks into .claude/settings.json (the hooks are the safety net)' },
  { file: 'docker-compose.yml', factoryFile: 'docker-compose.factory.yml', howToMerge: 'merge the services into your compose file; keep the ${*_PORT} variables so worktrees stay isolated' },
  { file: '.devcontainer/devcontainer.json', factoryFile: '.devcontainer/devcontainer.factory.json', howToMerge: 'compare with your devcontainer; the factory one is the hard sandbox with the firewall' },
  { file: '.devcontainer/Dockerfile', factoryFile: '.devcontainer/Dockerfile.factory', howToMerge: 'compare with your Dockerfile' },
  { file: '.devcontainer/init-firewall.sh', factoryFile: '.devcontainer/init-firewall.factory.sh', howToMerge: 'compare with your firewall script' },
  { file: '.devcontainer/firewall-extra-domains.txt', factoryFile: '.devcontainer/firewall-extra-domains.factory.txt', howToMerge: 'merge the domain lists' },
  { file: 'tsconfig.scripts.json', factoryFile: 'tsconfig.scripts.factory.json', howToMerge: 'make test-hooks expects tsconfig.scripts.json' },
  { file: '.env.test', factoryFile: '.env.factory.test', howToMerge: 'merge the throwaway service credentials' },
  { file: '.env.example', factoryFile: '.env.factory.example', howToMerge: 'add LINEAR_API_KEY (and Jira keys) to your example env' },
  { file: '.nvmrc', factoryFile: '.nvmrc.factory', howToMerge: 'the factory needs Node 24.9+' },
  { file: 'SETUP.md', factoryFile: 'docs/factory/SETUP.md', howToMerge: 'factory setup steps' },
];

/** Lines appended to these files when missing. */
const APPEND_LINES: Record<string, string[]> = {
  '.gitignore': ['.factory/', '.env', '.env.*', '!.env.example', '!.env.test', 'node_modules/', 'dist/', 'out-tsc/', 'test-output/', 'CLAUDE.local.md', '.claude/settings.local.json'],
  '.nxignore': ['.claude/hooks/', 'scripts/factory/'],
};

export function installIntoExisting(source: string, target: string, a: Answers): InstallReport {
  const report: InstallReport = { copied: [], sideBySide: [], notes: [] };
  const src = (rel: string): string => path.join(source, rel);
  const dst = (rel: string): string => path.join(target, rel);

  for (const dir of FACTORY_DIRS) {
    if (!existsSync(src(dir))) continue;
    cpSync(src(dir), dst(dir), { recursive: true, force: false, errorOnExist: false });
    report.copied.push(`${dir}/`);
  }

  for (const f of FACTORY_FILES) {
    if (!existsSync(src(f.file))) continue;
    const into = existsSync(dst(f.file)) ? f.factoryFile : f.file;
    mkdirSync(path.dirname(dst(into)), { recursive: true });
    cpSync(src(f.file), dst(into));
    if (into === f.file) report.copied.push(f.file);
    else report.sideBySide.push(f);
  }

  // hasura/: skeleton only (config + empty metadata), never the example table.
  if (!existsSync(dst('hasura'))) {
    cpSync(src('hasura'), dst('hasura'), { recursive: true });
    removeExampleHasura(target);
    report.copied.push('hasura/');
  } else {
    report.notes.push('hasura/ already exists: kept as is. make hasura-check expects hasura/config.yaml (version 3) with metadata/ and migrations/default/.');
  }

  // CLAUDE.md: the factory rules are imported, not merged by hand.
  const claudeFactory = readFileSync(src('CLAUDE.md'), 'utf8');
  if (existsSync(dst('CLAUDE.md'))) {
    writeFileSync(dst('CLAUDE.factory.md'), claudeFactory);
    const current = readFileSync(dst('CLAUDE.md'), 'utf8');
    if (!current.includes('@CLAUDE.factory.md')) {
      appendFileSync(dst('CLAUDE.md'), `\n\n## Software factory\nThe factory's rules are in CLAUDE.factory.md:\n@CLAUDE.factory.md\n`);
    }
    report.copied.push('CLAUDE.factory.md (imported from your CLAUDE.md)');
  } else {
    writeFileSync(dst('CLAUDE.md'), claudeFactory);
    report.copied.push('CLAUDE.md');
  }

  // .mcp.json: merge the tracker server into existing servers.
  const mcpSrc = JSON.parse(readFileSync(src('.mcp.json'), 'utf8')) as { mcpServers: Record<string, unknown> };
  const mcpDst = existsSync(dst('.mcp.json'))
    ? (JSON.parse(readFileSync(dst('.mcp.json'), 'utf8')) as { mcpServers?: Record<string, unknown> })
    : {};
  mcpDst.mcpServers = { ...mcpSrc.mcpServers, ...(mcpDst.mcpServers ?? {}) };
  writeFileSync(dst('.mcp.json'), JSON.stringify(mcpDst, null, 2) + '\n');
  report.copied.push('.mcp.json (merged)');

  for (const [file, lines] of Object.entries(APPEND_LINES)) {
    const current = existsSync(dst(file)) ? readFileSync(dst(file), 'utf8') : '';
    const have = new Set(current.split('\n').map((l) => l.trim()));
    const add = lines.filter((l) => !have.has(l));
    if (add.length) appendFileSync(dst(file), `${current && !current.endsWith('\n') ? '\n' : ''}# software factory\n${add.join('\n')}\n`);
  }

  const config = applyConfig(readFileSync(src('factory.config.yaml'), 'utf8'), a);
  writeFileSync(dst('factory.config.yaml'), config);
  report.copied.push('factory.config.yaml');

  const compose = report.sideBySide.find((s) => s.file === 'docker-compose.yml') ? 'docker-compose.factory.yml' : 'docker-compose.yml';
  if (existsSync(dst(compose))) writeFileSync(dst(compose), enableGraphDb(readFileSync(dst(compose), 'utf8'), a.graphDb));

  if (!existsSync(dst('nx.json'))) {
    report.notes.push('No nx.json found: the factory assumes an Nx (pnpm) workspace. make lint/typecheck/test/test-int call `nx affected`; adapt those targets in the Makefile for your build tool.');
  }
  if (!existsSync(dst('pnpm-lock.yaml'))) {
    report.notes.push('No pnpm-lock.yaml found: the factory assumes pnpm.');
  }
  report.notes.push('Add the dev dependencies the factory scripts use: pnpm add -D -w yaml typescript @types/node');
  return report;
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
  console.log('\nSoftware factory setup. Press Enter to accept the [default].\n');
  a.mode = await choose(ask, 'Set up THIS repo as a new project, or install the factory into an EXISTING repo?', ['new', 'existing'] as const, 'new');
  if (a.mode === 'existing') {
    for (;;) {
      a.target = path.resolve(await ask('Path to the existing repo', '../my-project'));
      if (existsSync(path.join(a.target, '.git'))) break;
      console.log('  that is not a git repository');
    }
  }
  a.tracker = await choose(ask, 'Tracker', ['linear', 'jira'] as const, 'linear');
  if (a.tracker === 'linear') {
    a.linearTeam = (await ask('Linear team key (the prefix of issue ids, e.g. ENG)', DEFAULTS.linearTeam ?? 'ENG')).toUpperCase();
  } else {
    console.log('  Note: Jira support (adapter, Atlassian MCP, /pick) is Phase 3. The config is written now; /pick stops until then.');
    a.jiraSite = await ask('Jira site', DEFAULTS.jiraSite ?? '');
    a.jiraProject = (await ask('Jira project key', DEFAULTS.jiraProject ?? 'ENG')).toUpperCase();
  }
  a.graphDb = await choose(ask, 'App graph database', ['none', 'neo4j', 'memgraph'] as const, 'none');
  a.codeOnlyInActiveSprint = await yesNo(ask, 'Backlog tickets: refine only, write code only for tickets in the active sprint/cycle?', true);
  a.maxConcurrency = await number(ask, 'Tickets the dispatcher may run in parallel (Phase 2)', DEFAULTS.maxConcurrency);
  a.maxTokensPerTicket = await number(ask, 'Token budget per ticket (input + output + cache writes)', DEFAULTS.maxTokensPerTicket);
  a.maxTurnsPerStep = await number(ask, 'Max turns per step', DEFAULTS.maxTurnsPerStep);
  a.maxFixRounds = await number(ask, 'Failed fix rounds before the circuit breaker stops a ticket', DEFAULTS.maxFixRounds);
  a.minChangedCoverage = await number(ask, 'Minimum test coverage on changed code, % (Phase 3)', DEFAULTS.minChangedCoverage);
  a.branchPrefix = await ask('Branch prefix for ticket branches', DEFAULTS.branchPrefix);
  if (a.mode === 'new') a.removeExample = await yesNo(ask, 'Remove the example `notes` module (code, migration, Hasura metadata, seed)?', false);
  return a;
}

function applyNew(root: string, a: Answers): string[] {
  const done: string[] = [];
  writeFileSync(path.join(root, 'factory.config.yaml'), applyConfig(readFileSync(path.join(root, 'factory.config.yaml'), 'utf8'), a));
  done.push('factory.config.yaml updated');
  if (a.graphDb !== 'none') {
    const file = path.join(root, 'docker-compose.yml');
    writeFileSync(file, enableGraphDb(readFileSync(file, 'utf8'), a.graphDb));
    done.push(`docker-compose.yml: ${a.graphDb} enabled`);
  }
  if (a.removeExample) done.push(`example removed: ${removeExample(root).join(', ')}`);
  if (!existsSync(path.join(root, '.env')) && existsSync(path.join(root, '.env.example'))) {
    cpSync(path.join(root, '.env.example'), path.join(root, '.env'));
    done.push('.env created from .env.example: fill in your tracker API key');
  }
  return done;
}

async function main(): Promise<void> {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const args = process.argv.slice(2);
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

  if (answers.mode === 'existing') {
    if (!answers.target) throw new Error('existing mode needs a target path');
    const r = installIntoExisting(root, path.resolve(answers.target), answers);
    console.log(`\nInstalled the factory into ${answers.target}`);
    console.log(`  copied: ${r.copied.join(', ')}`);
    if (r.sideBySide.length) {
      console.log('  already existed, factory version written next to it - merge by hand:');
      for (const s of r.sideBySide) console.log(`    ${s.file} -> ${s.factoryFile}: ${s.howToMerge}`);
    }
    for (const n of r.notes) console.log(`  note: ${n}`);
  } else {
    for (const line of applyNew(root, answers)) console.log(`  ${line}`);
  }
  console.log('\nNext: see SETUP.md (tracker statuses, labels, ticket template, API key, branch protection).');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e: unknown) => {
    process.stderr.write(`init: ${(e as Error).message}\n`);
    process.exit(1);
  });
}
