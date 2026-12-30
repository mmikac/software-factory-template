#!/usr/bin/env node
// Smoke test: is everything the factory needs in place? (make doctor)
//
// Checks the laptop (Node, git, gh and its login, claude, graphify), the factory
// (factory.config.yaml) and its project: project.yaml,
// the tracker key and board, the graph server, every repo reachable on GitHub and cloned, its
// profile approved, the code graph built. Prints ok / warn / FAIL with the fix
// for each; exits 1 if anything FAILs. It never prints a key.

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isOn } from './config.ts';
import { graphBuiltAt, graphFile } from './graph.ts';
import { mcpFile, workspaceRoot } from './paths.ts';
import { readProfile } from './profile.ts';
import { watchExec, withProgress } from './progress.ts';
import { NOT_SET_UP, hasProject, readProject } from './project.ts';
import type { TrackerAdapter } from './tracker/adapter.ts';
import { openTracker } from './tracker/index.ts';
import { realExec, type Exec } from './workspace.ts';

export type Level = 'ok' | 'warn' | 'fail';
export interface Check {
  level: Level;
  what: string;
  fix?: string;
}

/** Signs in to the tracker with the key from .env and looks for the factory's statuses. */
export async function trackerChecks(open: () => TrackerAdapter): Promise<Check[]> {
  try {
    const { user, missingStatuses } = await open().check();
    return [
      { level: 'ok', what: `tracker: signed in as ${user}` },
      ...(missingStatuses.length ? [{ level: 'fail' as const, what: `the board has no status ${missingStatuses.join(', ')}`, fix: 'add them, or map them in project.yaml settings.statuses (SETUP.md section 3)' }] : []),
    ];
  } catch (e) {
    return [{ level: 'fail', what: `tracker: ${(e as Error).message}`, fix: 'check the key in .env (SETUP.md section 3) and the board in project.yaml' }];
  }
}

export function laptopChecks(hub: string, exec: Exec = realExec, nodeVersion = process.versions.node): Check[] {
  const out: Check[] = [];
  const [maj, min] = nodeVersion.split('.').map(Number);
  out.push(maj > 24 || (maj === 24 && min >= 9) ? { level: 'ok', what: `Node ${nodeVersion}` } : { level: 'fail', what: `Node ${nodeVersion}`, fix: 'Node 24.9+ (nvm use)' });
  const tool = (cmd: string, args: string[], level: Level, fix: string, name = cmd) => {
    const r = exec(cmd, args, hub);
    out.push(r.status === 0 ? { level: 'ok', what: `${name}: ${r.out.split('\n')[0]}` } : { level, what: `${name} not found`, fix });
  };
  tool('git', ['--version'], 'fail', 'install git');
  tool('claude', ['--version'], 'fail', 'install Claude Code (SETUP.md section 1)');
  tool('gh', ['--version'], 'fail', 'install the GitHub CLI');
  const auth = exec('gh', ['api', 'user', '--jq', '.login'], hub);
  out.push(auth.status === 0 ? { level: 'ok', what: `gh signed in as ${auth.out}` } : { level: 'fail', what: 'gh is not signed in', fix: 'gh auth login' });
  const graph = isOn(hub, 'graph');
  if (graph) tool('graphify', ['--version'], 'warn', 'pipx install "graphifyy[mcp]" (the code graph; agents fall back to search without it)');
  out.push(existsSync(path.join(hub, 'factory.config.yaml')) ? { level: 'ok', what: 'factory.config.yaml' } : { level: 'fail', what: 'factory.config.yaml missing', fix: 'make init' });
  return out;
}

export function projectChecks(hub: string, exec: Exec = realExec): Check[] {
  const out: Check[] = [];
  let p;
  try {
    p = readProject(hub);
  } catch (e) {
    return [{ level: 'fail', what: `project.yaml unreadable: ${(e as Error).message}`, fix: 'make init, or fix project.yaml' }];
  }
  out.push({ level: 'ok', what: `${p.name}: ${p.tracker}, keys ${p.keys.join(', ')}, ${p.repos.length} repos` });
  const file = mcpFile(hub);
  const servers = existsSync(file) ? Object.keys((JSON.parse(readFileSync(file, 'utf8')) as { mcpServers?: object }).mcpServers ?? {}) : [];
  const graph = isOn(hub, 'graph');
  const scan = isOn(hub, 'scan');
  if (graph) out.push(servers.includes('graph') ? { level: 'ok', what: 'graph MCP server configured' } : { level: 'warn', what: 'no graph MCP server', fix: 'make graph' });
  if (!p.repos.length) out.push({ level: 'fail', what: 'no repos linked', fix: 'make add-repo REPO=owner/name ROLE=api' });
  const ws = workspaceRoot(hub);
  for (const r of p.repos) {
    const id = r.name;
    const gh = exec('gh', ['api', `repos/${r.owner}/${r.repo}`, '--jq', '.default_branch'], hub);
    out.push(gh.status === 0 ? { level: 'ok', what: `${id}: ${r.owner}/${r.repo} reachable (default branch ${gh.out})` } : { level: 'fail', what: `${id}: ${r.owner}/${r.repo} not reachable with your gh login`, fix: 'check access to the repo, or gh auth refresh' });
    out.push(existsSync(path.join(ws, r.name, '.git')) ? { level: 'ok', what: `${id}: cloned` } : { level: 'fail', what: `${id}: not cloned in ${ws}`, fix: 'make init-clone' });
    const { profile, errors } = readProfile(hub, r.name);
    if (!scan && !profile?.approved) {
      out.push({ level: 'warn', what: `${id}: ${profile ? 'profile not approved' : errors.join('; ')}: only its CI checks a change`, fix: `fine if it has CI; to run its checks here too, write profiles/${r.name}.yaml (SETUP.md section 2.2)` });
      continue;
    }
    if (!profile) out.push({ level: 'warn', what: `${id}: ${errors.join('; ')}`, fix: `make scan R=${r.name}, then review and merge the profiles PR` });
    else if (!profile.approved) out.push({ level: 'warn', what: `${id}: profile not approved: tickets can be refined but not coded`, fix: 'review the commands in the profile and set approved: true' });
    else out.push({ level: 'ok', what: `${id}: profile approved (check: ${profile.check.join('; ') || 'nothing to run'})` });
  }
  const built = graphBuiltAt(hub);
  if (!graph) out.push({ level: 'ok', what: 'code graph turned off: agents find code with search' });
  else out.push(built ? { level: 'ok', what: `code graph updated ${built.toISOString().slice(0, 16)}Z (make pick keeps it current)` } : { level: 'warn', what: `code graph not built (${graphFile(hub)})`, fix: 'make graph' });
  return out;
}

export async function doctor(hub: string, exec: Exec = realExec, tracker = () => openTracker(hub)): Promise<{ checks: Check[]; ok: boolean }> {
  const checks = laptopChecks(hub, exec);
  if (!hasProject(hub)) checks.push({ level: 'fail', what: NOT_SET_UP, fix: 'make init' });
  else checks.push(...(await trackerChecks(tracker)), ...projectChecks(hub, exec));
  return { checks, ok: !checks.some((c) => c.level === 'fail') };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const hub = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const { checks, ok } = await withProgress((p) => {
    p.step('checking the laptop, the board and the repos');
    return doctor(hub, watchExec(realExec, p));
  });
  const mark: Record<Level, string> = { ok: '  ok  ', warn: ' warn ', fail: ' FAIL ' };
  for (const c of checks) console.log(`${mark[c.level]} ${c.what}${c.fix ? `\n         -> ${c.fix}` : ''}`);
  const n = (l: Level) => checks.filter((c) => c.level === l).length;
  console.log(`\n${n('ok')} ok, ${n('warn')} warnings, ${n('fail')} failures`);
  process.exit(ok ? 0 : 1);
}
