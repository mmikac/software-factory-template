// Repo profiles (spec section 6): what the scout learns about one linked repo,
// stored as profiles/<repo>.yaml in the factory and approved by a human.
//
// The profile's `check` commands are that repo's local quality gate: the Stop
// hook and `make check T=<ID>` run them in the ticket's worktree. So a profile is
// only used once a human has reviewed it and set `approved: true` (the scout
// always writes `approved: false`).

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { profilesDir } from './paths.ts';
import { hasProject, readProject } from './project.ts';

export interface Profile {
  repo: string;
  approved: boolean;
  language?: string;
  package_manager?: string;
  /** Run once in a new worktree (install dependencies). */
  setup: string[];
  /** Local checks that need no services: lint, types, unit tests, scans. */
  check: string[];
  /** What only the repo's CI can verify (tests that need services). */
  ci_only: string[];
  services: string[];
  /** The repo's own convention files (CLAUDE.md, AGENTS.md, lint config). */
  conventions: string[];
  /** Auth, migrations, personal data, payments, infra: drives review and compliance. */
  sensitive_paths: string[];
  /** Skills in .claude/skills/ that apply. */
  skills: string[];
  /** Links to the project's other repos (API clients, shared types, events). */
  links: string[];
}

const LISTS = ['setup', 'check', 'ci_only', 'services', 'conventions', 'sensitive_paths', 'skills', 'links'] as const;

export function profilePath(factory: string, repo: string): string {
  return path.join(profilesDir(factory), `${repo}.yaml`);
}

/** Returns the problems with a parsed profile; empty when it is usable. */
export function validateProfile(data: unknown, repo: string, role = 'other'): string[] {
  if (!data || typeof data !== 'object') return [`profile for ${repo} is empty or not a YAML map`];
  const d = data as Record<string, unknown>;
  const errors: string[] = [];
  if (d.repo !== repo) errors.push(`profile repo is '${String(d.repo)}', expected '${repo}'`);
  if (typeof d.approved !== 'boolean') errors.push('approved must be true or false');
  for (const key of LISTS) {
    const v = d[key];
    if (v !== undefined && !(Array.isArray(v) && v.every((x) => typeof x === 'string'))) errors.push(`${key} must be a list of strings`);
  }
  if (role === 'docs') {
    if (d.check === undefined) errors.push('check must be there; check: [] says that this docs repo has nothing to run');
  } else if (!Array.isArray(d.check) || d.check.length === 0) errors.push('check needs at least one command');
  return errors;
}

/** The repo's role in project.yaml; undefined when it is not linked. */
export function roleIn(factory: string, repo: string): string | undefined {
  return hasProject(factory) ? readProject(factory).repos.find((r) => r.name === repo)?.role : undefined;
}

export function readProfile(factory: string, repo: string): { profile?: Profile; errors: string[] } {
  const file = profilePath(factory, repo);
  if (!existsSync(file)) return { errors: [`no profile for ${repo} (make scan)`] };
  const data = parse(readFileSync(file, 'utf8')) as unknown;
  const errors = validateProfile(data, repo, roleIn(factory, repo));
  if (errors.length) return { errors: errors.map((e) => `${path.basename(file)}: ${e}`) };
  const d = data as Record<string, unknown>;
  const list = (k: string): string[] => (d[k] as string[] | undefined) ?? [];
  return {
    errors: [],
    profile: {
      repo,
      approved: d.approved === true,
      language: d.language as string | undefined,
      package_manager: d.package_manager as string | undefined,
      setup: list('setup'),
      check: list('check'),
      ci_only: list('ci_only'),
      services: list('services'),
      conventions: list('conventions'),
      sensitive_paths: list('sensitive_paths'),
      skills: list('skills'),
      links: list('links'),
    },
  };
}

// CLI: node scripts/factory/profile.ts validate <file> <repo>
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const factory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const [cmd, file, repo] = process.argv.slice(2);
  if (cmd !== 'validate' || !file || !repo) {
    process.stderr.write('usage: profile.ts validate <file> <repo>\n');
    process.exit(2);
  }
  const errors = existsSync(file) ? validateProfile(parse(readFileSync(file, 'utf8')) as unknown, repo, roleIn(factory, repo)) : [`no such file: ${file}`];
  if (errors.length) {
    process.stderr.write(errors.map((e) => `invalid: ${e}`).join('\n') + '\n');
    process.exit(1);
  }
  console.log(`ok: ${file}`);
}
