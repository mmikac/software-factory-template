#!/usr/bin/env node
// The projects linked to this hub (spec sections 4.2 and 5.1).
//
//   node scripts/factory/projects.ts list
//   node scripts/factory/projects.ts resolve [--project P] [--ticket T] [--allow-none]
//
// `resolve` picks the project for `make claude` / `make pick`, with two shortcuts:
//   1. P given: that project.
//   2. T given: the project whose board key matches the ticket's prefix (SHOP-12 -> SHOP).
//   3. Otherwise, if exactly one project is linked: that one.
// With --allow-none and no project linked at all it prints nothing (hub mode).

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { projectDir, projectsDir, projectWorkspace } from './paths.ts';

export type Tracker = 'linear' | 'jira';

export interface RepoLink {
  /** Short name, unique in the project: the GitHub repo name. */
  name: string;
  owner: string;
  repo: string;
  url: string;
  role: string;
  default_branch?: string;
}

export interface Project {
  name: string;
  tracker: Tracker;
  /** Linear: { team }. Jira: { site, project }. */
  board: Record<string, string>;
  /** Ticket key prefixes on this board (Linear team keys, Jira project keys). */
  keys: string[];
  repos: RepoLink[];
  compliance: string[];
}

export function readProject(hub: string, name: string): Project {
  const file = path.join(projectDir(hub, name), 'project.yaml');
  const data = (parse(readFileSync(file, 'utf8')) ?? {}) as Partial<Project>;
  return {
    name,
    tracker: data.tracker === 'jira' ? 'jira' : 'linear',
    board: data.board ?? {},
    keys: (data.keys ?? []).map((k) => String(k).toUpperCase()),
    repos: data.repos ?? [],
    compliance: data.compliance ?? [],
  };
}

export function listProjects(hub: string): Project[] {
  const dir = projectsDir(hub);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(path.join(dir, d.name, 'project.yaml')))
    .map((d) => readProject(hub, d.name))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The key of a ticket id (SHOP-12 -> SHOP), or undefined if it isn't one. */
export function ticketKey(id: string): string | undefined {
  const m = /^([A-Za-z][A-Za-z0-9]*)-\d+$/.exec(id.trim());
  return m ? m[1].toUpperCase() : undefined;
}

export interface Wanted {
  project?: string;
  ticket?: string;
}

/** Resolves the project, or throws an Error whose message tells the human what to type. */
export function resolveProject(projects: Project[], wanted: Wanted): Project {
  const names = projects.map((p) => p.name).join(', ') || '(none)';
  if (wanted.project) {
    const p = projects.find((x) => x.name === wanted.project);
    if (!p) throw new Error(`no project '${wanted.project}'. Linked projects: ${names}`);
    const key = wanted.ticket ? ticketKey(wanted.ticket) : undefined;
    if (key && p.keys.length && !p.keys.includes(key)) {
      throw new Error(`ticket ${wanted.ticket} is not on ${p.name}'s board (keys: ${p.keys.join(', ')})`);
    }
    return p;
  }
  if (projects.length === 0) throw new Error('no project linked yet. Run: make add-project');
  if (wanted.ticket) {
    const key = ticketKey(wanted.ticket);
    if (!key) throw new Error(`'${wanted.ticket}' is not a ticket id like SHOP-12`);
    const matches = projects.filter((p) => p.keys.includes(key));
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) {
      throw new Error(`ticket key ${key} belongs to several projects (${matches.map((p) => p.name).join(', ')}); add P=<project>`);
    }
    throw new Error(`no project has the ticket key ${key}. Linked projects: ${names}; add P=<project>`);
  }
  if (projects.length === 1) return projects[0];
  throw new Error(`several projects are linked (${names}); add P=<project>`);
}

function hubRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  const v = i >= 0 ? args[i + 1] : undefined;
  return v && !v.startsWith('--') ? v : undefined;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cmd, ...args] = process.argv.slice(2);
  const hub = hubRoot();
  const projects = listProjects(hub);
  if (cmd === 'list') {
    if (!projects.length) console.log('No projects linked yet. Run: make add-project');
    for (const p of projects) {
      const board = p.tracker === 'linear' ? `Linear ${p.board.team ?? ''}` : `Jira ${p.board.site ?? ''} ${p.board.project ?? ''}`;
      console.log(`${p.name.padEnd(16)} ${board.padEnd(36)} keys ${p.keys.join(',').padEnd(10)} ${p.repos.length} repo(s)`);
    }
  } else if (cmd === 'resolve') {
    const wanted: Wanted = { project: flag(args, '--project'), ticket: flag(args, '--ticket') };
    if (args.includes('--allow-none') && projects.length === 0 && !wanted.project) process.exit(0);
    try {
      console.log(resolveProject(projects, wanted).name);
    } catch (e) {
      process.stderr.write(`${(e as Error).message}\n`);
      process.exit(2);
    }
  } else if (cmd === 'workspace' && args[0] && projects.some((p) => p.name === args[0])) {
    console.log(projectWorkspace(hub, args[0]));
  } else {
    process.stderr.write('usage: projects.ts list | resolve [--project P] [--ticket T] [--allow-none] | workspace <project>\n');
    process.exit(2);
  }
}
