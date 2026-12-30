#!/usr/bin/env node
// The project this factory serves (spec section 4, docs/adr/0010): one factory, one project.
//
//   node scripts/factory/project.ts show          print the project (tracker, board, repos)
//   node scripts/factory/project.ts check-ticket <ID>   exit 2 unless <ID> is on this project's board
//
// project.yaml sits at the factory's root; `make init` writes it.

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { projectFile } from './paths.ts';

export type Tracker = 'linear' | 'jira';

/** What a linked repo is. `docs` and `database` also change the workflow: docs may have nothing to run, a database is always sensitive. */
export const ROLES = ['api', 'web', 'mobile', 'database', 'docs', 'infra', 'lib', 'other'] as const;
const ROLE_NAMES = new Map([['documentation', 'docs'], ['doc', 'docs'], ['db', 'database']]);

/** The role a person typed, under its usual name. Unknown ones come back as they are, for the caller to refuse. */
export function roleOf(input: string): string {
  const role = input.trim().toLowerCase();
  return ROLE_NAMES.get(role) ?? role;
}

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
  /** Standards beyond OWASP secure coding, which always applies. */
  compliance: string[];
  /** The S3-compatible provider, or none. */
  storage: string;
}

export const DEFAULT_STORAGE = 'hetzner';

export const NOT_SET_UP = 'this factory has no project yet. Run: make init';

export function hasProject(factory: string): boolean {
  return existsSync(projectFile(factory));
}

/** Reads project.yaml; throws with what to do when it is missing or unusable. */
export function readProject(factory: string): Project {
  const file = projectFile(factory);
  if (!existsSync(file)) throw new Error(NOT_SET_UP);
  const data = (parse(readFileSync(file, 'utf8')) ?? {}) as Partial<Omit<Project, 'storage'>> & { storage?: { s3?: { provider?: string } } };
  if (data.tracker !== 'linear' && data.tracker !== 'jira') throw new Error(`${file}: tracker must be linear or jira`);
  if (!Array.isArray(data.repos)) throw new Error(`${file}: repos must be a list`);
  return {
    name: String(data.name ?? path.basename(path.resolve(factory))),
    tracker: data.tracker,
    board: data.board ?? {},
    keys: (data.keys ?? []).map((k) => String(k).toUpperCase()),
    repos: data.repos.map((r) => ({ ...r, role: roleOf(String(r.role ?? 'other')) })),
    compliance: data.compliance ?? [],
    storage: String(data.storage?.s3?.provider ?? DEFAULT_STORAGE),
  };
}

/** The key of a ticket id (SHOP-12 -> SHOP), or undefined if it isn't one. */
export function ticketKey(id: string): string | undefined {
  const m = /^([A-Za-z][A-Za-z0-9]*)-\d+$/.exec(id.trim());
  return m ? m[1].toUpperCase() : undefined;
}

/** Throws unless `ticket` is a ticket id on this project's board. */
export function checkTicket(p: Project, ticket: string): void {
  const key = ticketKey(ticket);
  if (!key) throw new Error(`'${ticket}' is not a ticket id like SHOP-12`);
  if (p.keys.length && !p.keys.includes(key)) throw new Error(`${ticket} is not on this project's board (keys: ${p.keys.join(', ')})`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const factory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const [cmd, arg] = process.argv.slice(2);
  try {
    const p = readProject(factory);
    if (cmd === 'show') {
      const board = p.tracker === 'linear' ? `Linear team ${p.board.team ?? ''}` : `Jira ${p.board.site ?? ''} ${p.board.project ?? ''}`;
      console.log(`${p.name}: ${board}, keys ${p.keys.join(',')}`);
      for (const r of p.repos) console.log(`  ${r.name.padEnd(24)} ${r.role.padEnd(8)} ${r.url}`);
    } else if (cmd === 'check-ticket' && arg) {
      checkTicket(p, arg);
    } else {
      throw new Error('usage: project.ts show | check-ticket <ID>');
    }
  } catch (e) {
    process.stderr.write(`project: ${(e as Error).message}\n`);
    process.exit(2);
  }
}
