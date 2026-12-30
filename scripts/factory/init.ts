#!/usr/bin/env node
// make init: set this factory up for its one project (spec section 4, docs/adr/0010).
//
//   make init                                  interactive
//   make init ARGS="--answers answers.json"    non-interactive, from a JSON file (see Answers)
//   ARGS="... --no-clone"                      skip cloning the repos
//   make add-repo REPO=owner/name ROLE=api     link one more repo later
//
// It asks once for everything the factory needs:
//   1. checks the tools (git, Claude Code, gh and its login)
//   2. the tracker (Linear or Jira), its board and your API key, tested right away; every GitHub repo (any number),
//      compliance standards, storage provider
//   3. the factory's settings: scope, budgets, branch prefix, UI port
// The key goes into .env (gitignored, mode 600); only the factory's own code reads it.
// Then it checks each repo with your gh login (reachable, default branch, branch
// protection, CI), writes project.yaml and .mcp.json at the factory's root, and
// clones the repos into workspace/ (gitignored). Nothing is written into the repos.
//
// Your answers live in project.yaml (settings: overrides factory.config.yaml), so
// `make factory-update` can merge template changes without touching them (docs/adr/0012).

import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { parseDocument, stringify } from 'yaml';
import { getPath, loadConfig } from './config.ts';
import { trackerKeys, type TrackerKeys } from './env.ts';
import { GRAPH_SERVER } from './graph.ts';
import { mcpFile, profilesDir, projectFile, workspaceRoot } from './paths.ts';
import { readProject, type RepoLink, type Tracker } from './project.ts';
import type { BoardConfig, FactoryStatus } from './tracker/adapter.ts';
import { TrackerError } from './tracker/http.ts';
import { connect, missingKeys } from './tracker/index.ts';

export const ROLES = ['api', 'web', 'mobile', 'infra', 'lib', 'other'] as const;
export const COMPLIANCE = ['gdpr', 'soc2-iso27001', 'pci-dss', 'hipaa'] as const;
export const STORAGE = ['aws', 'r2', 'spaces', 'hetzner', 'minio', 'other', 'none'] as const;
export const PROJECT_NAME = /^[a-z][a-z0-9-]{0,39}$/;

export interface RepoAnswer {
  url: string;
  role: string;
}

export interface Settings {
  codeOnlyInActiveSprint: boolean;
  maxTokensPerTicket: number;
  maxTurnsPerStep: number;
  maxFixRounds: number;
  branchPrefix: string;
  uiPort: number;
}

export interface Answers {
  name: string;
  tracker: Tracker;
  /** Linear team key, e.g. SHOP. */
  linearTeam?: string;
  /** Jira site, e.g. acme.atlassian.net, and project key, e.g. SHOP. */
  jiraSite?: string;
  jiraProject?: string;
  repos: RepoAnswer[];
  /** Beyond OWASP + secure coding, which always apply. */
  compliance: string[];
  storage: string;
  settings: Settings;
}

export const DEFAULT_SETTINGS: Settings = {
  codeOnlyInActiveSprint: true,
  maxTokensPerTicket: 2_000_000,
  maxTurnsPerStep: 60,
  maxFixRounds: 3,
  branchPrefix: 'claude/',
  uiPort: 4310,
};

export type Run = (cmd: string, args: string[]) => { status: number | null; stdout: string };

const realRun: Run = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return { status: r.error ? null : r.status, stdout: (r.stdout ?? '').trim() };
};

// ---- Pure parts (tested in init.test.ts) -----------------------------------------

export interface ToolCheck {
  tool: string;
  ok: boolean;
  detail: string;
}

/** The tools the factory needs on this laptop. Never prints tokens: only exit codes and versions. */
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

/** Accepts https://github.com/o/r(.git), git@github.com:o/r.git or o/r. */
export function parseRepo(input: string): { owner: string; repo: string; url: string } | undefined {
  const m = /^(?:https?:\/\/github\.com\/|git@github\.com:)?([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(String(input ?? '').trim());
  if (!m || m[1] === '.' || m[2] === '.') return undefined;
  return { owner: m[1], repo: m[2], url: `https://github.com/${m[1]}/${m[2]}.git` };
}

const JIRA_SITE = /^[a-z0-9-]+\.atlassian\.net$/;
const BOARD_KEY = /^[A-Z][A-Z0-9]*$/;

/** The Jira Cloud site in what a person typed or pasted (a URL, a site, or just its name); undefined when there is none. */
export function jiraSite(input: string): string | undefined {
  const host = input.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  const site = /^[a-z0-9-]+$/.test(host) ? `${host}.atlassian.net` : host;
  return JIRA_SITE.test(site) ? site : undefined;
}

function validateRepos(repos: RepoAnswer[], taken: string[] = []): string[] {
  const errors: string[] = [];
  const seen = new Set(taken);
  for (const r of repos) {
    const p = parseRepo(r.url);
    if (!p) errors.push(`not a GitHub repo: ${r.url}`);
    else if (seen.has(p.repo)) errors.push(`two repos are named ${p.repo}; the factory names repos by their GitHub name`);
    else seen.add(p.repo);
    if (!(ROLES as readonly string[]).includes(r.role)) errors.push(`role '${r.role}' for ${r.url}: one of ${ROLES.join(', ')}`);
  }
  return errors;
}

/** Returns the problems with the answers; empty when they are usable. */
export function validate(a: Answers): string[] {
  const errors: string[] = [];
  if (!PROJECT_NAME.test(a.name)) errors.push(`project name '${a.name}': use lowercase letters, digits and dashes, starting with a letter`);
  if (a.tracker !== 'linear' && a.tracker !== 'jira') errors.push(`tracker '${String(a.tracker)}': linear or jira`);
  if (a.tracker === 'linear' && !BOARD_KEY.test(a.linearTeam ?? '')) errors.push('Linear team key: letters and digits, e.g. SHOP');
  if (a.tracker === 'jira') {
    if (!JIRA_SITE.test(a.jiraSite ?? '')) errors.push('Jira site: like acme.atlassian.net');
    if (!BOARD_KEY.test(a.jiraProject ?? '')) errors.push('Jira project key: letters and digits, e.g. SHOP');
  }
  if (!a.repos.length) errors.push('link at least one GitHub repo');
  errors.push(...validateRepos(a.repos));
  for (const c of a.compliance) if (!(COMPLIANCE as readonly string[]).includes(c)) errors.push(`compliance '${c}': one of ${COMPLIANCE.join(', ')}`);
  if (!(STORAGE as readonly string[]).includes(a.storage)) errors.push(`storage '${a.storage}': one of ${STORAGE.join(', ')}`);
  const s = a.settings;
  for (const [k, v] of Object.entries({ maxTokensPerTicket: s.maxTokensPerTicket, maxTurnsPerStep: s.maxTurnsPerStep, maxFixRounds: s.maxFixRounds })) {
    if (!Number.isInteger(v) || v < 1) errors.push(`${k}: a whole number above 0`);
  }
  if (!Number.isInteger(s.uiPort) || s.uiPort < 1024 || s.uiPort > 65535) errors.push('UI port: 1024 to 65535');
  if (!/^[a-z0-9][a-z0-9._/-]*\/$/.test(s.branchPrefix)) errors.push(`branch prefix '${s.branchPrefix}': lowercase, ending in /, e.g. claude/`);
  return errors;
}

export interface RepoCheck {
  link: RepoLink;
  reachable: boolean;
  warnings: string[];
}

/** Checks one repo with the user's gh login. Never prints tokens: only API answers. */
export function checkRepo(answer: RepoAnswer, run: Run = realRun): RepoCheck {
  const p = parseRepo(answer.url);
  if (!p) return { link: { name: answer.url, owner: '', repo: '', url: answer.url, role: answer.role }, reachable: false, warnings: [] };
  const link: RepoLink = { name: p.repo, owner: p.owner, repo: p.repo, url: p.url, role: answer.role };
  const repo = run('gh', ['api', `repos/${p.owner}/${p.repo}`, '--jq', '.default_branch']);
  if (repo.status !== 0 || !repo.stdout) return { link, reachable: false, warnings: [] };
  link.default_branch = repo.stdout;
  const warnings: string[] = [];
  const protection = run('gh', ['api', `repos/${p.owner}/${p.repo}/branches/${link.default_branch}/protection`, '--silent']);
  if (protection.status !== 0) {
    warnings.push(`no branch protection on ${link.default_branch} (or you can't see it): set it up, SETUP.md section 5`);
  }
  const ci = run('gh', ['api', `repos/${p.owner}/${p.repo}/actions/workflows`, '--jq', '.total_count']);
  if (ci.status === 0 && Number(ci.stdout) === 0) {
    warnings.push('no GitHub Actions workflows: nothing will run the tests that need services on its PRs');
  }
  return { link, reachable: true, warnings };
}

export function projectYaml(a: Answers, repos: RepoLink[]): string {
  const board = a.tracker === 'linear' ? { team: a.linearTeam } : { site: a.jiraSite, project: a.jiraProject };
  const key = a.tracker === 'linear' ? a.linearTeam : a.jiraProject;
  const s = a.settings;
  const doc = {
    name: a.name,
    tracker: a.tracker,
    board,
    keys: [key],
    assignee: 'me',
    repos,
    compliance: a.compliance,
    storage: { s3: { provider: a.storage } },
    settings: {
      scope: { code_only_in_active_sprint: s.codeOnlyInActiveSprint },
      budgets: { max_tokens_per_ticket: s.maxTokensPerTicket, max_turns_per_step: s.maxTurnsPerStep, max_fix_rounds: s.maxFixRounds },
      git: { branch_prefix: s.branchPrefix },
      ui: { port: s.uiPort },
    },
  };
  return (
    `# This factory's project, written by \`make init\` (spec section 4). It belongs to this factory:\n` +
    '# `make factory-update` never changes it. Edit it by hand if you like; keys are the ticket prefixes.\n' +
    '# OWASP and secure coding always apply; compliance lists the extra standards.\n' +
    '# settings: override the template defaults in factory.config.yaml (same keys).\n' +
    "# Optional: settings.statuses maps the factory statuses to this board's names.\n" +
    stringify(doc)
  );
}

/** The agents' MCP servers. The tracker is not one of them: the factory's code talks to its API (docs/adr/0013). */
export function mcpJson(): string {
  return JSON.stringify({ mcpServers: { graph: GRAPH_SERVER } }, null, 2) + '\n';
}

/** Saves keys in the gitignored .env, readable by you only. Other lines stay as they are. */
export function saveKeys(factory: string, keys: TrackerKeys): void {
  for (const v of Object.values(keys)) if (/[\s'"#]/.test(v)) throw new Error('a key has no spaces, quotes or #: copy it again');
  const file = path.join(factory, '.env');
  const old = existsSync(file) ? readFileSync(file, 'utf8').split('\n') : [];
  const names = Object.keys(keys);
  const kept = old.filter((l) => !names.some((k) => new RegExp(`^\\s*(?:export\\s+)?${k}\\s*=`).test(l)));
  while (kept.at(-1) === '') kept.pop();
  writeFileSync(file, `${[...kept, ...Object.entries(keys).map(([k, v]) => `${k}=${v}`)].join('\n')}\n`, { mode: 0o600 });
  chmodSync(file, 0o600); // mode only applies to a new file
}

function cloneAll(factory: string, links: RepoLink[], run: Run): void {
  const ws = workspaceRoot(factory);
  mkdirSync(ws, { recursive: true });
  for (const l of links) {
    const target = path.join(ws, l.name);
    if (existsSync(target)) continue;
    const r = run('git', ['clone', '--quiet', l.url, target]);
    if (r.status !== 0) throw new Error(`git clone ${l.url} failed; project.yaml is written, run make init-clone to retry`);
  }
}

export interface Result {
  workspace: string;
  repos: RepoCheck[];
}

/** Checks, writes and clones. Throws with a readable message on any problem; writes nothing then. */
export function init(factory: string, a: Answers, opts: { run?: Run; clone?: boolean; checks?: RepoCheck[] } = {}): Result {
  const run = opts.run ?? realRun;
  if (existsSync(projectFile(factory))) {
    throw new Error('this factory is already set up (project.yaml exists). Edit project.yaml, or link another repo with: make add-repo REPO=owner/name ROLE=api');
  }
  const errors = validate(a);
  if (errors.length) throw new Error(errors.join('\n'));
  const checks = opts.checks ?? a.repos.map((r) => checkRepo(r, run));
  const unreachable = checks.filter((c) => !c.reachable).map((c) => c.link.url);
  if (unreachable.length) throw new Error(`can't reach with your gh login: ${unreachable.join(', ')}`);

  writeFileSync(projectFile(factory), projectYaml(a, checks.map((c) => c.link)));
  writeFileSync(mcpFile(factory), mcpJson());
  mkdirSync(profilesDir(factory), { recursive: true });
  writeFileSync(path.join(profilesDir(factory), '.gitkeep'), '');
  if (opts.clone !== false) cloneAll(factory, checks.map((c) => c.link), run);
  return { workspace: workspaceRoot(factory), repos: checks };
}

/** Links one more repo: checks it, adds it to project.yaml (keeping comments) and clones it. */
export function addRepo(factory: string, answer: RepoAnswer, opts: { run?: Run; clone?: boolean } = {}): RepoCheck {
  const run = opts.run ?? realRun;
  const p = readProject(factory);
  const errors = validateRepos([answer], p.repos.map((r) => r.name));
  if (errors.length) throw new Error(errors.join('\n'));
  const check = checkRepo(answer, run);
  if (!check.reachable) throw new Error(`can't reach ${answer.url} with your gh login (gh auth status; is the name right?)`);
  const doc = parseDocument(readFileSync(projectFile(factory), 'utf8'));
  doc.addIn(['repos'], doc.createNode(check.link));
  writeFileSync(projectFile(factory), doc.toString());
  if (opts.clone !== false) cloneAll(factory, [check.link], run);
  return check;
}

// ---- Interactive layer --------------------------------------------------------------

type Ask = (question: string, fallback: string) => Promise<string>;

async function choose(ask: Ask, q: string, options: readonly string[], fallback: string): Promise<string> {
  for (;;) {
    const v = (await ask(`${q} (${options.join(' / ')})`, fallback)).toLowerCase();
    if (options.includes(v)) return v;
    console.log(`  please answer one of: ${options.join(', ')}`);
  }
}

async function number(ask: Ask, q: string, fallback: number): Promise<number> {
  for (;;) {
    const v = Number((await ask(q, String(fallback))).replace(/[_,\s]/g, ''));
    if (Number.isInteger(v) && v > 0) return v;
    console.log('  please enter a whole number above 0');
  }
}

async function askJiraSite(ask: Ask, fallback = ''): Promise<string> {
  for (;;) {
    const site = jiraSite(await ask('Jira site (e.g. acme.atlassian.net)', fallback));
    if (site) return site;
    console.log('  the factory works with Jira Cloud: enter the address of your Jira up to .atlassian.net, e.g. acme.atlassian.net');
  }
}

async function askBoardKey(ask: Ask, q: string, fallback = ''): Promise<string> {
  for (;;) {
    const key = (await ask(q, fallback)).trim().toUpperCase();
    if (BOARD_KEY.test(key)) return key;
    console.log('  letters and digits only: the part before the dash in a ticket id, e.g. SHOP in SHOP-12');
  }
}

const LINEAR_TEAM = 'Linear team key (the prefix of issue ids, e.g. SHOP)';
const JIRA_PROJECT = 'Jira project key (the prefix of issue ids, e.g. SHOP)';

/** Signs in to the tracker during the interview; the key itself never comes back from it. */
export type SignIn = (a: Answers) => Promise<void>;

function board(a: Answers): BoardConfig['board'] {
  return a.tracker === 'linear' ? { team: a.linearTeam ?? '' } : { site: a.jiraSite ?? '', project: a.jiraProject ?? '' };
}

/** Signs in and reports what the board still lacks. Throws when the key or the board is wrong. */
export async function checkBoard(factory: string, a: Answers, keys: TrackerKeys): Promise<string[]> {
  const config = loadConfig(factory);
  const statuses = (getPath(config, 'statuses') ?? {}) as Record<FactoryStatus, string>;
  const { user, missingStatuses } = await connect(a.tracker, keys, { board: board(a), label: String(getPath(config, 'label') ?? 'claude'), statuses }).check();
  return [`  ok: signed in as ${user}`, ...(missingStatuses.length ? [`  warning: the board has no status ${missingStatuses.join(', ')}: add them, or map them in project.yaml (SETUP.md section 3)`] : [])];
}

const SIGN_IN_TRIES = 5;

/**
 * Uses the key already in .env or the environment; asks for it when it is missing or refused.
 * No answer, or no such project, is not the key's fault: the key is kept and the board asked
 * again (and corrected in `a`).
 */
export function signIn(factory: string, ask: Ask, askSecret: (q: string) => Promise<string>, check = checkBoard): SignIn {
  return async (a) => {
    let keys = trackerKeys(factory);
    for (let tries = 0; ; tries++) {
      if (missingKeys(a.tracker, keys).length) {
        if (a.tracker === 'linear') {
          console.log('\nLinear API key: Settings > Security & access > Personal API keys (read and write).');
          keys = { LINEAR_API_KEY: await askSecret('LINEAR_API_KEY') };
        } else {
          console.log('\nJira API token: https://id.atlassian.com/manage-profile/security/api-tokens');
          keys = { JIRA_EMAIL: await ask('The email you sign in to Jira with', ''), JIRA_API_TOKEN: await askSecret('JIRA_API_TOKEN') };
        }
      }
      try {
        for (const line of await check(factory, a, keys)) console.log(line);
        saveKeys(factory, keys);
        return;
      } catch (e) {
        console.log(`  that did not work: ${(e as Error).message}`);
        if (tries >= SIGN_IN_TRIES - 1) throw new Error('could not sign in to the tracker. Check the key and the board, then run make init again', { cause: e });
        const status = e instanceof TrackerError ? e.status : undefined;
        if (status !== 0 && status !== 404) {
          keys = {};
        } else if (a.tracker === 'jira') {
          console.log('  Your token is kept. Check the site and project; press Enter to keep a value and try again.');
          a.jiraSite = await askJiraSite(ask, a.jiraSite);
          a.jiraProject = await askBoardKey(ask, JIRA_PROJECT, a.jiraProject);
        } else {
          await ask('Your key is kept. Press Enter to try again', '');
        }
      }
    }
  };
}

export async function interview(ask: Ask, defaultName: string, run: Run = realRun, trackerSignIn?: SignIn): Promise<{ answers: Answers; checks: RepoCheck[] }> {
  console.log('\nSet up this factory for one project. Press Enter to accept the [default].\n');
  let name = '';
  while (!PROJECT_NAME.test(name)) {
    name = (await ask('Project name (lowercase, e.g. shop)', PROJECT_NAME.test(defaultName) ? defaultName : '')).toLowerCase();
    if (!PROJECT_NAME.test(name)) console.log('  lowercase letters, digits and dashes, starting with a letter');
  }
  const tracker = (await choose(ask, 'Tracker', ['linear', 'jira'], 'linear')) as Tracker;
  const a: Answers = { name, tracker, repos: [], compliance: [], storage: 'none', settings: { ...DEFAULT_SETTINGS } };
  if (tracker === 'linear') {
    a.linearTeam = await askBoardKey(ask, LINEAR_TEAM);
  } else {
    a.jiraSite = await askJiraSite(ask);
    a.jiraProject = await askBoardKey(ask, JIRA_PROJECT);
  }

  await trackerSignIn?.(a);

  console.log('\nGitHub repos: link as many as the project has, one per line. Empty line to finish.');
  const checks: RepoCheck[] = [];
  for (;;) {
    const url = await ask(`Repo ${checks.length + 1} (URL or owner/name)`, '');
    if (!url) {
      if (checks.length) break;
      console.log('  link at least one repo');
      continue;
    }
    const errs = validateRepos([{ url, role: 'api' }], checks.map((c) => c.link.name));
    if (errs.length) {
      console.log(`  ${errs.join('; ')}`);
      continue;
    }
    const role = await choose(ask, '  Role', ROLES, 'api');
    const check = checkRepo({ url, role }, run);
    if (!check.reachable) {
      console.log(`  can't reach ${url} with your gh login (gh auth status; is the name right?)`);
      continue;
    }
    console.log(`  ok: ${check.link.owner}/${check.link.repo}, default branch ${check.link.default_branch}`);
    for (const w of check.warnings) console.log(`  warning: ${w}`);
    checks.push(check);
    a.repos.push({ url, role });
  }

  const comp = await ask(`Compliance beyond OWASP, comma-separated (${COMPLIANCE.join(', ')}); empty for none`, '');
  a.compliance = comp.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  a.storage = await choose(ask, 'S3-compatible storage provider', STORAGE, 'none');

  console.log('\nFactory settings.');
  const s = a.settings;
  s.codeOnlyInActiveSprint = (await choose(ask, 'Backlog tickets: refine only, write code only in the active sprint/cycle?', ['yes', 'no'], 'yes')) === 'yes';
  s.maxTokensPerTicket = await number(ask, 'Token budget per ticket (input + output + cache writes)', s.maxTokensPerTicket);
  s.maxTurnsPerStep = await number(ask, 'Max turns per step', s.maxTurnsPerStep);
  s.maxFixRounds = await number(ask, 'Failed fix rounds before the circuit breaker stops a ticket', s.maxFixRounds);
  s.branchPrefix = await ask('Branch prefix for ticket branches', s.branchPrefix);
  s.uiPort = await number(ask, 'Port for the Factory UI', s.uiPort);
  return { answers: a, checks };
}

function readAnswers(file: string): Answers {
  const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<Answers>;
  return { repos: [], compliance: [], storage: 'none', ...raw, settings: { ...DEFAULT_SETTINGS, ...raw.settings } } as Answers;
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

async function main(): Promise<void> {
  const factory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const args = process.argv.slice(2);
  const clone = !args.includes('--no-clone');

  if (args[0] === 'add-repo') {
    const url = flag(args, '--repo') ?? '';
    const role = flag(args, '--role') ?? 'api';
    const c = addRepo(factory, { url, role }, { clone });
    console.log(`Linked ${c.link.owner}/${c.link.repo} (${role}), default branch ${c.link.default_branch}.`);
    for (const w of c.warnings) console.log(`  warning: ${w}`);
    console.log('Next: make scan R=' + c.link.name + ' (its profile), then make graph.');
    return;
  }
  if (args[0] === 'clone') {
    cloneAll(factory, readProject(factory).repos, realRun);
    console.log(`Repos cloned into ${workspaceRoot(factory)}.`);
    return;
  }

  console.log('Checking tools:');
  const tools = checkTools();
  for (const t of tools) console.log(`  ${t.ok ? 'ok     ' : 'MISSING'} ${t.tool}: ${t.detail}`);
  if (tools.some((t) => !t.ok)) throw new Error('fix the MISSING tools above, then run make init again (gh is needed to check the repos)');
  if (existsSync(projectFile(factory))) {
    throw new Error('this factory is already set up (project.yaml exists). Edit project.yaml, or link another repo with: make add-repo REPO=owner/name ROLE=api');
  }

  let answers: Answers;
  let checks: RepoCheck[] | undefined;
  const file = flag(args, '--answers');
  if (file) {
    answers = readAnswers(file);
  } else {
    // readline echoes what you type through this stream; while a key is typed it shows nothing.
    let hidden = false;
    const output = new Writable({ write: (chunk: Buffer, _enc, done) => (hidden ? done() : void process.stdout.write(chunk, () => done())) });
    const rl = createInterface({ input: process.stdin, output, terminal: process.stdin.isTTY });
    // An async line iterator buffers lines, so piped answers (echo ... | make init) aren't lost.
    const lines = rl[Symbol.asyncIterator]();
    const ask: Ask = async (q, fallback) => {
      process.stdout.write(fallback ? `${q} [${fallback}]: ` : `${q}: `);
      const next = await lines.next();
      if (next.done) throw new Error('input ended before all questions were answered');
      if (!process.stdin.isTTY && !hidden) process.stdout.write(`${next.value}\n`);
      return next.value.trim() || fallback;
    };
    const askSecret = async (q: string): Promise<string> => {
      hidden = true;
      try {
        return await ask(`${q} (not shown)`, '');
      } finally {
        hidden = false;
        process.stdout.write('\n');
      }
    };
    try {
      ({ answers, checks } = await interview(ask, path.basename(factory).toLowerCase(), realRun, signIn(factory, ask, askSecret)));
    } finally {
      rl.close();
    }
  }

  const res = init(factory, answers, { clone, checks });
  console.log(`\nFactory set up for ${answers.name}.`);
  console.log('  project.yaml and .mcp.json written (commit them: they are this factory\'s setup)');
  console.log(`  repos in ${res.workspace}${clone ? '' : ' (not cloned: --no-clone; run make init-clone)'}`);
  for (const c of res.repos) for (const w of c.warnings) console.log(`  warning: ${c.link.name}: ${w}`);
  if (file) {
    const missing = missingKeys(answers.tracker, trackerKeys(factory));
    if (missing.length) console.log(`  warning: ${missing.join(' and ')} not set: put it in .env, then make doctor`);
    else for (const line of await checkBoard(factory, answers, trackerKeys(factory))) console.log(line);
  }
  console.log('\nNext:');
  console.log('  1. on the board: the claude labels and the factory statuses (SETUP.md section 3)');
  console.log('  2. make scan     (the scout proposes repo profiles as a PR on this factory; approve them there)');
  console.log('  3. make graph    (the code graph across the repos)');
  console.log('  4. make doctor   (checks that everything is in place)');
  console.log('  5. make ui, and make pick in another terminal');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e: unknown) => {
    process.stderr.write(`init: ${(e as Error).message}\n`);
    process.exit(1);
  });
}
