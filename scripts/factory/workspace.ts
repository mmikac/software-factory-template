#!/usr/bin/env node
// Ticket worktrees in a project's linked repos, and their checks (spec sections 5 and 10.2).
//
//   node scripts/factory/workspace.ts wt <project> <ticket> [repo,repo]   (make wt T=<ID> [R=...])
//   node scripts/factory/workspace.ts wt-clean <project> <ticket> [--force]
//   node scripts/factory/workspace.ts check <project> [ticket]           (make check T=<ID>; the Stop hook)
//   node scripts/factory/workspace.ts list <project>
//
// Layout:  <hub>.workspace/<project>/<repo>/                       clone (read-only reference)
//          <hub>.workspace/<project>/.worktrees/<TICKET>/<repo>/   one worktree per repo the ticket touches
//          <hub>.workspace/<project>/.worktrees/<TICKET>/ticket.json
// Each worktree is on <branch_prefix><ticket>, from origin/<default branch>.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPath, loadConfig } from './config.ts';
import { projectWorkspace } from './paths.ts';
import { readProfile } from './profile.ts';
import { readProject, ticketKey, type Project, type RepoLink } from './projects.ts';

export type Exec = (cmd: string, args: string[], cwd: string) => { status: number | null; out: string };

const realExec: Exec = (cmd, args, cwd) => {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return { status: r.error ? null : r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() };
};

/** Runs a profile command through the shell, streaming nothing; returns its output. */
const realShell = (command: string, cwd: string): { status: number | null; out: string } => {
  const r = spawnSync('bash', ['-lc', command], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return { status: r.error ? null : r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
};

export function ticketDir(hub: string, project: string, ticket: string): string {
  return path.join(projectWorkspace(hub, project), '.worktrees', ticket.toUpperCase());
}

export function branchFor(hub: string, ticket: string): string {
  const prefix = String(getPath(loadConfig(hub), 'git.branch_prefix') ?? 'claude/');
  return `${prefix}${ticket.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
}

function pickRepos(p: Project, wanted: string[]): RepoLink[] {
  if (!wanted.length) return p.repos;
  const unknown = wanted.filter((w) => !p.repos.some((r) => r.name === w));
  if (unknown.length) throw new Error(`not repos of ${p.name}: ${unknown.join(', ')} (repos: ${p.repos.map((r) => r.name).join(', ')})`);
  return p.repos.filter((r) => wanted.includes(r.name));
}

export interface WtResult {
  dir: string;
  branch: string;
  created: string[];
  existing: string[];
  setupWarnings: string[];
}

export function createWorktrees(hub: string, projectName: string, ticket: string, wanted: string[] = [], exec: Exec = realExec, shell = realShell): WtResult {
  const p = readProject(hub, projectName);
  if (!ticketKey(ticket)) throw new Error(`'${ticket}' is not a ticket id like SHOP-12`);
  if (p.keys.length && !p.keys.includes(ticketKey(ticket) ?? '')) throw new Error(`${ticket} is not on ${p.name}'s board (keys: ${p.keys.join(', ')})`);
  const repos = pickRepos(p, wanted);
  const ws = projectWorkspace(hub, projectName);
  const dir = ticketDir(hub, projectName, ticket);
  const branch = branchFor(hub, ticket);
  const res: WtResult = { dir, branch, created: [], existing: [], setupWarnings: [] };
  mkdirSync(dir, { recursive: true });
  for (const r of repos) {
    const clone = path.join(ws, r.name);
    const target = path.join(dir, r.name);
    if (existsSync(target)) {
      res.existing.push(r.name);
      continue;
    }
    if (!existsSync(clone)) {
      const c = exec('git', ['clone', '--quiet', r.url, clone], ws);
      if (c.status !== 0) throw new Error(`clone of ${r.name} missing and git clone failed: ${c.out}`);
    }
    const base = r.default_branch ?? 'main';
    exec('git', ['fetch', '--quiet', 'origin', base], clone);
    const hasBranch = exec('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], clone).status === 0;
    const add = hasBranch
      ? exec('git', ['worktree', 'add', '--quiet', target, branch], clone)
      : exec('git', ['worktree', 'add', '--quiet', '-b', branch, target, `origin/${base}`], clone);
    if (add.status !== 0) throw new Error(`git worktree add for ${r.name} failed: ${add.out}`);
    res.created.push(r.name);
    const { profile, errors } = readProfile(hub, projectName, r.name);
    if (!profile) res.setupWarnings.push(`${r.name}: ${errors.join('; ')}; no setup run`);
    else if (!profile.approved) res.setupWarnings.push(`${r.name}: profile not approved yet; no setup run`);
    else {
      for (const cmd of profile.setup) {
        const s = shell(cmd, target);
        if (s.status !== 0) res.setupWarnings.push(`${r.name}: setup '${cmd}' failed:\n${s.out.slice(-2000)}`);
      }
    }
  }
  const all = [...new Set([...readTicket(dir).repos, ...res.created, ...res.existing])];
  writeFileSync(path.join(dir, 'ticket.json'), JSON.stringify({ project: projectName, ticket: ticket.toUpperCase(), branch, repos: all }, null, 2) + '\n');
  return res;
}

function readTicket(dir: string): { repos: string[] } {
  const f = path.join(dir, 'ticket.json');
  return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as { repos: string[] }) : { repos: [] };
}

export function removeWorktrees(hub: string, projectName: string, ticket: string, force = false, exec: Exec = realExec): string[] {
  const p = readProject(hub, projectName);
  const dir = ticketDir(hub, projectName, ticket);
  if (!existsSync(dir)) return [];
  const removed: string[] = [];
  const present = p.repos.filter((r) => existsSync(path.join(dir, r.name)));
  // Check every worktree first, so a refusal leaves the ticket's worktrees as they were.
  if (!force) {
    const dirty = present.filter((r) => exec('git', ['status', '--porcelain'], path.join(dir, r.name)).out);
    if (dirty.length) throw new Error(`uncommitted changes in ${dirty.map((r) => r.name).join(', ')}. Commit and push them, or use FORCE=1.`);
  }
  for (const r of present) {
    const target = path.join(dir, r.name);
    const rm = exec('git', ['worktree', 'remove', ...(force ? ['--force'] : []), target], path.join(projectWorkspace(hub, projectName), r.name));
    if (rm.status !== 0) throw new Error(`git worktree remove ${target} failed: ${rm.out}`);
    removed.push(r.name);
  }
  return removed;
}

/** Ticket worktrees of a project: { ticket, repo, dir }. */
export function listWorktrees(hub: string, projectName: string): { ticket: string; repo: string; dir: string }[] {
  const root = path.join(projectWorkspace(hub, projectName), '.worktrees');
  if (!existsSync(root)) return [];
  const out: { ticket: string; repo: string; dir: string }[] = [];
  for (const t of readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory())) {
    for (const r of readdirSync(path.join(root, t.name), { withFileTypes: true }).filter((d) => d.isDirectory())) {
      out.push({ ticket: t.name, repo: r.name, dir: path.join(root, t.name, r.name) });
    }
  }
  return out;
}

/** A worktree has work to check when it has uncommitted changes or commits not on its base. */
export function hasWork(dir: string, base: string, exec: Exec = realExec): boolean {
  if (exec('git', ['status', '--porcelain'], dir).out) return true;
  const ahead = exec('git', ['rev-list', '--count', `origin/${base}..HEAD`], dir);
  return ahead.status === 0 && Number(ahead.out) > 0;
}

export interface CheckResult {
  ok: boolean;
  report: string[];
}

/**
 * Runs each approved profile's `check` in every worktree with work (of one
 * ticket, or of all the project's tickets). A worktree with work but no
 * approved profile fails: its gate is unknown.
 */
export function runChecks(hub: string, projectName: string, ticket?: string, exec: Exec = realExec, shell = realShell): CheckResult {
  const p = readProject(hub, projectName);
  const report: string[] = [];
  let ok = true;
  const trees = listWorktrees(hub, projectName).filter((w) => !ticket || w.ticket === ticket.toUpperCase());
  for (const w of trees) {
    const link = p.repos.find((r) => r.name === w.repo);
    if (!link || !hasWork(w.dir, link.default_branch ?? 'main', exec)) continue;
    const { profile, errors } = readProfile(hub, projectName, w.repo);
    if (!profile || !profile.approved) {
      ok = false;
      report.push(`FAIL ${w.ticket}/${w.repo}: ${profile ? 'profile not approved yet (review it and set approved: true)' : errors.join('; ')}`);
      continue;
    }
    for (const cmd of profile.check) {
      const r = shell(cmd, w.dir);
      if (r.status === 0) report.push(`ok   ${w.ticket}/${w.repo}: ${cmd}`);
      else {
        ok = false;
        report.push(`FAIL ${w.ticket}/${w.repo}: ${cmd}\n${r.out.split('\n').slice(-60).join('\n')}`);
        break;
      }
    }
    if (profile.ci_only.length) report.push(`     ${w.ticket}/${w.repo}: CI must confirm: ${profile.ci_only.join('; ')}`);
  }
  if (!report.length) report.push('nothing to check: no ticket worktree has changes');
  return { ok, report };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const hub = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const [cmd, project, ticket, ...rest] = process.argv.slice(2);
  try {
    if (cmd === 'wt' && project && ticket) {
      const r = createWorktrees(hub, project, ticket, (rest[0] ?? '').split(',').filter(Boolean));
      console.log(`Ticket ${ticket.toUpperCase()} (${project}), branch ${r.branch}`);
      for (const n of r.created) console.log(`  created  ${path.join(r.dir, n)}`);
      for (const n of r.existing) console.log(`  exists   ${path.join(r.dir, n)}`);
      for (const w of r.setupWarnings) console.log(`  warning: ${w}`);
    } else if (cmd === 'wt-clean' && project && ticket) {
      const removed = removeWorktrees(hub, project, ticket, rest.includes('--force'));
      console.log(removed.length ? `Removed worktrees: ${removed.join(', ')} (branches kept)` : 'No worktrees to remove.');
    } else if (cmd === 'check' && project) {
      const r = runChecks(hub, project, ticket);
      console.log(r.report.join('\n'));
      process.exit(r.ok ? 0 : 1);
    } else if (cmd === 'list' && project) {
      for (const w of listWorktrees(hub, project)) console.log(`${w.ticket}\t${w.repo}\t${w.dir}`);
    } else {
      process.stderr.write('usage: workspace.ts wt|wt-clean|check|list <project> [ticket] ...\n');
      process.exit(2);
    }
  } catch (e) {
    process.stderr.write(`workspace: ${(e as Error).message}\n`);
    process.exit(1);
  }
}
