#!/usr/bin/env node
// Vendored skills (spec section 7): official skills copied into .claude/skills/,
// pinned in .claude/skills/vendor.lock.json, never edited in place.
//
//   node scripts/factory/skills.ts verify                 every vendored skill matches its pinned hash (make check)
//   node scripts/factory/skills.ts update [source]        clone upstream, show what changed (make skills-update)
//   node scripts/factory/skills.ts update [source] --apply   ... and copy it in, re-pin the lock
//   node scripts/factory/skills.ts apply <source> <clone>    vendor from a local clone (first import)
//
// A vendored skill is code that runs with the agent's permissions: an update is a
// reviewed PR like any other. Nothing from an upstream clone is ever executed.
// Our changes to how a skill applies here go in .claude/rules/skills.md, not into
// the vendored files; the only rewrite allowed is the frontmatter `name:` when the
// local name differs (to avoid a clash), and it is part of the pinned hash.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withProgress, type Progress } from './progress.ts';

export interface Source {
  /** GitHub owner/name. */
  repo: string;
  commit: string;
  license: string;
  /** The upstream license file, copied into every skill that has none. */
  licenseFile: string;
}

export interface VendoredSkill {
  /** Directory under .claude/skills/ and the frontmatter name. */
  name: string;
  source: string;
  /** Path of the skill directory in the upstream repo. */
  path: string;
  sha256: string;
}

export interface Lock {
  sources: Record<string, Source>;
  skills: VendoredSkill[];
}

export const LOCK = '.claude/skills/vendor.lock.json';

export function readLock(hub: string): Lock {
  return JSON.parse(readFileSync(path.join(hub, LOCK), 'utf8')) as Lock;
}

function writeLock(hub: string, lock: Lock): void {
  lock.skills.sort((a, b) => a.name.localeCompare(b.name));
  writeFileSync(path.join(hub, LOCK), JSON.stringify(lock, null, 2) + '\n');
}

function files(dir: string, base = dir): string[] {
  return readdirSync(dir)
    .flatMap((f) => {
      const p = path.join(dir, f);
      return statSync(p).isDirectory() ? files(p, base) : [path.relative(base, p)];
    })
    .sort();
}

/** sha256 over the sorted relative paths and contents of every file in the skill. */
export function hashDir(dir: string): string {
  const h = createHash('sha256');
  for (const f of files(dir)) {
    h.update(f.split(path.sep).join('/') + '\0');
    h.update(readFileSync(path.join(dir, f)));
    h.update('\0');
  }
  return h.digest('hex');
}

/** Problems with the vendored skills; empty when all match the lock. */
export function verify(hub: string): string[] {
  const lock = readLock(hub);
  const problems: string[] = [];
  for (const s of lock.skills) {
    const dir = path.join(hub, '.claude', 'skills', s.name);
    if (!lock.sources[s.source]) problems.push(`${s.name}: unknown source ${s.source}`);
    if (!existsSync(path.join(dir, 'SKILL.md'))) {
      problems.push(`${s.name}: missing (.claude/skills/${s.name}/SKILL.md)`);
      continue;
    }
    if (!files(dir).some((f) => /^(LICEN[CS]E|COPYING)/i.test(f))) problems.push(`${s.name}: no license file`);
    if (hashDir(dir) !== s.sha256) {
      problems.push(`${s.name}: changed since it was vendored. Don't edit vendored skills: put local guidance in .claude/rules/skills.md, or run make skills-update`);
    }
  }
  return problems;
}

/** Copies one skill from an upstream clone into .claude/skills/<name>. */
export function vendorSkill(hub: string, lock: Lock, skill: Omit<VendoredSkill, 'sha256'>, clone: string): VendoredSkill {
  const src = path.join(clone, skill.path);
  if (!existsSync(path.join(src, 'SKILL.md'))) throw new Error(`${skill.source}: no SKILL.md at ${skill.path}`);
  const dir = path.join(hub, '.claude', 'skills', skill.name);
  rmSync(dir, { recursive: true, force: true });
  cpSync(src, dir, { recursive: true, filter: (p) => path.basename(p) !== '.git' });
  const licenseFile = lock.sources[skill.source].licenseFile;
  if (!files(dir).some((f) => /^(LICEN[CS]E|COPYING)/i.test(f))) copyFileSync(path.join(clone, licenseFile), path.join(dir, path.basename(licenseFile)));
  const md = path.join(dir, 'SKILL.md');
  const text = readFileSync(md, 'utf8');
  const renamed = text.replace(/^(---\r?\n(?:.*\r?\n)*?name:\s*)(.+)$/m, (_m, pre: string, n: string) => (n.trim() === skill.name ? `${pre}${n}` : `${pre}${skill.name}`));
  if (renamed !== text) writeFileSync(md, renamed);
  return { ...skill, sha256: hashDir(dir) };
}

/** Vendors every skill of a source from a local clone and pins the commit. */
export function applySource(hub: string, source: string, clone: string, commit: string): string[] {
  const lock = readLock(hub);
  if (!lock.sources[source]) throw new Error(`unknown source ${source}; add it to ${LOCK} first`);
  lock.sources[source].commit = commit;
  const names: string[] = [];
  lock.skills = lock.skills.map((s) => {
    if (s.source !== source) return s;
    names.push(s.name);
    return vendorSkill(hub, lock, s, clone);
  });
  writeLock(hub, lock);
  return names;
}

function git(args: string[], cwd: string): string {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr.trim()}`);
  return r.stdout.trim();
}

function update(hub: string, only: string | undefined, apply: boolean, p: Progress): void {
  const lock = readLock(hub);
  const sources = Object.keys(lock.sources).filter((s) => !only || s === only);
  if (!sources.length) throw new Error(`unknown source ${only}; sources: ${Object.keys(lock.sources).join(', ')}`);
  const tmp = path.join(hub, '.factory', 'tmp', 'skills');
  const say = (text: string): void => text.split('\n').forEach((l) => p.log(l));
  for (const [i, source] of sources.entries()) {
    p.step(`${source}: comparing with upstream`, { n: i + 1, of: sources.length });
    const s = lock.sources[source];
    const clone = path.join(tmp, source);
    rmSync(clone, { recursive: true, force: true });
    mkdirSync(tmp, { recursive: true });
    git(['clone', '-q', '--depth', '1', `https://github.com/${s.repo}.git`, clone], hub);
    const head = git(['rev-parse', 'HEAD'], clone);
    if (head === s.commit) {
      say(`${source}: up to date (${head.slice(0, 7)})`);
      continue;
    }
    say(`${source}: ${s.commit.slice(0, 7)} -> ${head.slice(0, 7)} (https://github.com/${s.repo}/compare/${s.commit}...${head})`);
    for (const k of lock.skills.filter((x) => x.source === source)) {
      const d = spawnSync('git', ['diff', '--no-index', '--stat', path.join(hub, '.claude', 'skills', k.name), path.join(clone, k.path)], { encoding: 'utf8' });
      say(d.stdout.trim() ? `  ${k.name}:\n${d.stdout.trimEnd()}` : `  ${k.name}: no change`);
    }
    if (apply) say(`  applied: ${applySource(hub, source, clone, head).join(', ')}. Read the diff, then commit it as a reviewed PR.`);
  }
  if (!apply) say('\nTo take the changes: make skills-update ARGS="--apply" (then review the diff in a PR).');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const hub = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const [cmd, ...rest] = process.argv.slice(2);
  const args = rest.filter((a) => !a.startsWith('--'));
  try {
    if (cmd === 'verify') {
      const problems = verify(hub);
      for (const p of problems) console.error(`skills: ${p}`);
      if (problems.length) process.exit(1);
      console.log(`skills: ${readLock(hub).skills.length} vendored skills match ${LOCK}`);
    } else if (cmd === 'update') {
      await withProgress((p) => update(hub, args[0], rest.includes('--apply'), p));
    } else if (cmd === 'apply' && args.length === 2) {
      const commit = git(['rev-parse', 'HEAD'], args[1]);
      console.log(`vendored ${applySource(hub, args[0], path.resolve(args[1]), commit).join(', ')} at ${commit.slice(0, 7)}`);
    } else {
      process.stderr.write('usage: skills.ts verify | update [source] [--apply] | apply <source> <clone>\n');
      process.exit(2);
    }
  } catch (e) {
    process.stderr.write(`skills: ${(e as Error).message}\n`);
    process.exit(1);
  }
}
