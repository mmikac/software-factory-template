#!/usr/bin/env node
// Smoke test: is everything the factory needs in place? (make doctor)
//
// Checks the laptop (Node, git, gh and its login, claude, graphify), the factory
// (factory.config.yaml) and its project: project.yaml,
// .mcp.json (tracker + graph), every repo reachable on GitHub and cloned, its
// profile approved, the code graph built. Prints ok / warn / FAIL with the fix
// for each; exits 1 if anything FAILs. It can't see your tracker sign-in: that
// lives in Claude Code (/mcp).

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { graphAgeHours, graphFile } from './graph.ts';
import { mcpFile, workspaceRoot } from './paths.ts';
import { readProfile } from './profile.ts';
import { NOT_SET_UP, hasProject, readProject } from './project.ts';
import type { Exec } from './workspace.ts';

const realExec: Exec = (cmd, args, cwd) => {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return { status: r.error ? null : r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() };
};

export type Level = 'ok' | 'warn' | 'fail';
export interface Check {
  level: Level;
  what: string;
  fix?: string;
}

const TRACKER_SERVER: Record<string, string> = { linear: 'linear', jira: 'atlassian' };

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
  tool('graphify', ['--version'], 'warn', 'pipx install "graphifyy[mcp]" (the code graph; agents fall back to search without it)');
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
  const tracker = TRACKER_SERVER[p.tracker];
  out.push(servers.includes(tracker) ? { level: 'ok', what: `${tracker} MCP server configured (sign in with /mcp in make claude)` } : { level: 'fail', what: `no ${tracker} MCP server in .mcp.json`, fix: `add it back: ${tracker === 'linear' ? 'https://mcp.linear.app/mcp' : 'https://mcp.atlassian.com/v2/mcp?tools=all'}` });
  out.push(servers.includes('graph') ? { level: 'ok', what: 'graph MCP server configured' } : { level: 'warn', what: 'no graph MCP server', fix: 'make graph' });
  if (!p.repos.length) out.push({ level: 'fail', what: 'no repos linked', fix: 'make add-repo REPO=owner/name ROLE=api' });
  const ws = workspaceRoot(hub);
  for (const r of p.repos) {
    const id = r.name;
    const gh = exec('gh', ['api', `repos/${r.owner}/${r.repo}`, '--jq', '.default_branch'], hub);
    out.push(gh.status === 0 ? { level: 'ok', what: `${id}: ${r.owner}/${r.repo} reachable (default branch ${gh.out})` } : { level: 'fail', what: `${id}: ${r.owner}/${r.repo} not reachable with your gh login`, fix: 'check access to the repo, or gh auth refresh' });
    out.push(existsSync(path.join(ws, r.name, '.git')) ? { level: 'ok', what: `${id}: cloned` } : { level: 'fail', what: `${id}: not cloned in ${ws}`, fix: 'make init-clone' });
    const { profile, errors } = readProfile(hub, r.name);
    if (!profile) out.push({ level: 'warn', what: `${id}: ${errors.join('; ')}`, fix: `make scan R=${r.name}, then review and merge the profiles PR` });
    else if (!profile.approved) out.push({ level: 'warn', what: `${id}: profile not approved: tickets can be refined but not coded`, fix: 'review the commands in the profile and set approved: true' });
    else out.push({ level: 'ok', what: `${id}: profile approved (check: ${profile.check.join('; ')})` });
  }
  const age = graphAgeHours(hub);
  out.push(age === Infinity ? { level: 'warn', what: `code graph not built (${graphFile(hub)})`, fix: 'make graph' } : { level: age > 24 ? 'warn' : 'ok', what: `code graph ${age.toFixed(1)} h old`, ...(age > 24 && { fix: 'make graph (or let /pick refresh it)' }) });
  return out;
}

export function doctor(hub: string, exec: Exec = realExec): { checks: Check[]; ok: boolean } {
  const checks = laptopChecks(hub, exec);
  if (!hasProject(hub)) checks.push({ level: 'fail', what: NOT_SET_UP, fix: 'make init' });
  else checks.push(...projectChecks(hub, exec));
  return { checks, ok: !checks.some((c) => c.level === 'fail') };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const hub = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const { checks, ok } = doctor(hub);
  const mark: Record<Level, string> = { ok: '  ok  ', warn: ' warn ', fail: ' FAIL ' };
  for (const c of checks) console.log(`${mark[c.level]} ${c.what}${c.fix ? `\n         -> ${c.fix}` : ''}`);
  const n = (l: Level) => checks.filter((c) => c.level === l).length;
  console.log(`\n${n('ok')} ok, ${n('warn')} warnings, ${n('fail')} failures`);
  process.exit(ok ? 0 : 1);
}
