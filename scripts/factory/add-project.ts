#!/usr/bin/env node
// make add-project: link one project to the hub (spec section 4.2).
//
//   make add-project                                  interactive
//   make add-project ARGS="--answers project.json"    non-interactive (see Answers)
//   ARGS="... --no-clone"                             skip cloning the repos
//
// Asks for the project's tracker and board and for every GitHub repo you want to
// link (any number). Checks each repo with your gh login (reachable, default
// branch, branch protection, CI), writes projects/<name>/project.yaml and
// projects/<name>/.mcp.json, and clones the repos into the workspace
// (<hub>.workspace/<name>/<repo>). Nothing is written into the repos.
//
// Not built yet: the scout and repo profiles (make scan), the code graph
// (make graph) and the smoke test. The script says so at the end.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';
import { PROJECT_NAME, projectDir, projectWorkspace } from './paths.ts';
import { GRAPH_SERVER } from './graph.ts';
import { listProjects, type RepoLink, type Tracker } from './projects.ts';

export const ROLES = ['api', 'web', 'mobile', 'infra', 'lib', 'other'] as const;
export const COMPLIANCE = ['gdpr', 'soc2-iso27001', 'pci-dss', 'hipaa'] as const;
export const STORAGE = ['aws', 'r2', 'spaces', 'hetzner', 'minio', 'other', 'none'] as const;

export const MCP_SERVERS: Record<Tracker, { name: string; url: string }> = {
  linear: { name: 'linear', url: 'https://mcp.linear.app/mcp' },
  // v2 is Atlassian's recommended endpoint; tools=all lists every tool by name up front
  // (instead of on-demand discovery), so the agents' fixed tool lists keep working.
  jira: { name: 'atlassian', url: 'https://mcp.atlassian.com/v2/mcp?tools=all' },
};

export interface RepoAnswer {
  url: string;
  role: string;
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
}

export type Run = (cmd: string, args: string[]) => { status: number | null; stdout: string };

const realRun: Run = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return { status: r.error ? null : r.status, stdout: (r.stdout ?? '').trim() };
};

// ---- Pure parts (tested in add-project.test.ts) --------------------------------

/** Accepts https://github.com/o/r(.git), git@github.com:o/r.git or o/r. */
export function parseRepo(input: string): { owner: string; repo: string; url: string } | undefined {
  const m = /^(?:https?:\/\/github\.com\/|git@github\.com:)?([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(String(input ?? '').trim());
  if (!m || m[1] === '.' || m[2] === '.') return undefined;
  return { owner: m[1], repo: m[2], url: `https://github.com/${m[1]}/${m[2]}.git` };
}

/** Returns the problems with the answers; empty when they are usable. */
export function validate(a: Answers, existing: string[]): string[] {
  const errors: string[] = [];
  if (!PROJECT_NAME.test(a.name)) errors.push(`project name '${a.name}': use lowercase letters, digits and dashes, starting with a letter`);
  if (existing.includes(a.name)) errors.push(`project '${a.name}' already exists (edit projects/${a.name}/project.yaml instead)`);
  if (a.tracker === 'linear' && !/^[A-Z][A-Z0-9]*$/.test(a.linearTeam ?? '')) errors.push('Linear team key: letters and digits, e.g. SHOP');
  if (a.tracker === 'jira') {
    if (!/^[a-z0-9-]+\.atlassian\.net$/.test(a.jiraSite ?? '')) errors.push('Jira site: like acme.atlassian.net');
    if (!/^[A-Z][A-Z0-9]*$/.test(a.jiraProject ?? '')) errors.push('Jira project key: letters and digits, e.g. SHOP');
  }
  if (!a.repos.length) errors.push('link at least one GitHub repo');
  const seen = new Set<string>();
  for (const r of a.repos) {
    const p = parseRepo(r.url);
    if (!p) errors.push(`not a GitHub repo: ${r.url}`);
    else if (seen.has(p.repo)) errors.push(`two repos are named ${p.repo}; rename one link`);
    else seen.add(p.repo);
    if (!(ROLES as readonly string[]).includes(r.role)) errors.push(`role '${r.role}' for ${r.url}: one of ${ROLES.join(', ')}`);
  }
  for (const c of a.compliance) if (!(COMPLIANCE as readonly string[]).includes(c)) errors.push(`compliance '${c}': one of ${COMPLIANCE.join(', ')}`);
  if (!(STORAGE as readonly string[]).includes(a.storage)) errors.push(`storage '${a.storage}': one of ${STORAGE.join(', ')}`);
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
  const doc = {
    tracker: a.tracker,
    board,
    keys: [key],
    assignee: 'me',
    repos,
    compliance: a.compliance,
    storage: { s3: { provider: a.storage } },
  };
  return (
    `# Project ${a.name}, linked to the factory hub by \`make add-project\` (spec section 4.2).\n` +
    '# Shared with the team by PR. Edit by hand if you like; keys are the ticket prefixes on the board.\n' +
    '# OWASP and secure coding always apply; compliance lists the extra standards.\n' +
    '# Optional: statuses: { todo: ..., ... } maps the factory statuses to this board\'s names\n' +
    '# (defaults in factory.config.yaml).\n' +
    stringify(doc)
  );
}

export function mcpJson(tracker: Tracker): string {
  const s = MCP_SERVERS[tracker];
  return JSON.stringify({ mcpServers: { [s.name]: { type: 'http', url: s.url }, graph: GRAPH_SERVER } }, null, 2) + '\n';
}

// ---- Interactive layer ----------------------------------------------------------

type Ask = (question: string, fallback: string) => Promise<string>;

async function choose(ask: Ask, q: string, options: readonly string[], fallback: string): Promise<string> {
  for (;;) {
    const v = (await ask(`${q} (${options.join(' / ')})`, fallback)).toLowerCase();
    if (options.includes(v)) return v;
    console.log(`  please answer one of: ${options.join(', ')}`);
  }
}

export async function interview(ask: Ask, run: Run = realRun): Promise<{ answers: Answers; checks: RepoCheck[] }> {
  console.log('\nLink a project. Press Enter to accept the [default].\n');
  const name = (await ask('Project name (lowercase, e.g. shop)', '')).toLowerCase();
  const tracker = (await choose(ask, 'Tracker', ['linear', 'jira'], 'linear')) as Tracker;
  const a: Answers = { name, tracker, repos: [], compliance: [], storage: 'none' };
  if (tracker === 'linear') {
    a.linearTeam = (await ask('Linear team key (the prefix of issue ids, e.g. SHOP)', '')).toUpperCase();
  } else {
    a.jiraSite = (await ask('Jira site (e.g. acme.atlassian.net)', '')).toLowerCase();
    a.jiraProject = (await ask('Jira project key (the prefix of issue ids, e.g. SHOP)', '')).toUpperCase();
  }
  console.log('\nGitHub repos: link as many as you like, one per line. Empty line to finish.');
  const checks: RepoCheck[] = [];
  for (;;) {
    const url = await ask(`Repo ${checks.length + 1} (URL or owner/name)`, '');
    if (!url) {
      if (checks.length) break;
      console.log('  link at least one repo');
      continue;
    }
    if (!parseRepo(url)) {
      console.log('  not a GitHub repo; try https://github.com/owner/name or owner/name');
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
  return { answers: a, checks };
}

export interface Result {
  dir: string;
  workspace: string;
  repos: RepoCheck[];
}

/** Checks, writes and clones. Throws with a readable message on any problem. */
export function addProject(hub: string, a: Answers, opts: { run?: Run; clone?: boolean; checks?: RepoCheck[] } = {}): Result {
  const run = opts.run ?? realRun;
  const errors = validate(a, listProjects(hub).map((p) => p.name));
  if (errors.length) throw new Error(errors.join('\n'));
  const checks = opts.checks ?? a.repos.map((r) => checkRepo(r, run));
  const unreachable = checks.filter((c) => !c.reachable).map((c) => c.link.url);
  if (unreachable.length) throw new Error(`can't reach with your gh login: ${unreachable.join(', ')}`);

  const dir = projectDir(hub, a.name);
  mkdirSync(path.join(dir, 'profiles'), { recursive: true });
  writeFileSync(path.join(dir, 'project.yaml'), projectYaml(a, checks.map((c) => c.link)));
  writeFileSync(path.join(dir, '.mcp.json'), mcpJson(a.tracker));
  writeFileSync(path.join(dir, 'profiles', '.gitkeep'), '');

  const workspace = projectWorkspace(hub, a.name);
  mkdirSync(workspace, { recursive: true });
  if (opts.clone !== false) {
    for (const c of checks) {
      const target = path.join(workspace, c.link.name);
      if (existsSync(target)) continue;
      const r = run('git', ['clone', '--quiet', c.link.url, target]);
      if (r.status !== 0) throw new Error(`git clone ${c.link.url} failed; the project files are written, clone it by hand into ${target}`);
    }
  }
  return { dir, workspace, repos: checks };
}

async function main(): Promise<void> {
  const hub = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const args = process.argv.slice(2);
  let answers: Answers;
  let checks: RepoCheck[] | undefined;
  if (args.includes('--answers')) {
    const file = args[args.indexOf('--answers') + 1];
    answers = { repos: [], compliance: [], storage: 'none', ...(JSON.parse(readFileSync(file, 'utf8')) as Partial<Answers>) } as Answers;
  } else {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
    const lines = rl[Symbol.asyncIterator]();
    const ask: Ask = async (q, fallback) => {
      process.stdout.write(fallback ? `${q} [${fallback}]: ` : `${q}: `);
      const next = await lines.next();
      if (next.done) throw new Error('input ended before all questions were answered');
      if (!process.stdin.isTTY) process.stdout.write(`${next.value}\n`);
      return next.value.trim() || fallback;
    };
    try {
      ({ answers, checks } = await interview(ask));
    } finally {
      rl.close();
    }
  }

  const res = addProject(hub, answers, { clone: !args.includes('--no-clone'), checks });
  const rel = path.relative(hub, res.dir);
  console.log(`\nProject ${answers.name} linked.`);
  console.log(`  ${rel}/project.yaml, ${rel}/.mcp.json (commit them so your team shares the project)`);
  console.log(`  repos in ${res.workspace}${args.includes('--no-clone') ? ' (not cloned: --no-clone)' : ''}`);
  for (const c of res.repos) for (const w of c.warnings) console.log(`  warning: ${c.link.name}: ${w}`);
  const tracker = answers.tracker === 'linear' ? 'Linear' : 'Jira';
  console.log('\nNext:');
  console.log(`  1. make claude P=${answers.name}   (P is optional while this is your only project)`);
  console.log(`  2. in Claude Code: /mcp, sign in to ${tracker}`);
  console.log(`  3. on the board: the claude labels and the factory statuses (SETUP.md section 3)`);
  console.log(`  4. make scan P=${answers.name}     (the scout proposes repo profiles as a hub PR; approve them there)`);
  console.log(`  5. make graph P=${answers.name}    (the code graph across the repos)`);
  console.log(`  6. make doctor P=${answers.name}   (checks that everything is in place)`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e: unknown) => {
    process.stderr.write(`add-project: ${(e as Error).message}\n`);
    process.exit(1);
  });
}
