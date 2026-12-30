#!/usr/bin/env node
// make scan [R=repo,repo] [ARGS=--all]: proposes a profile for each repo, as one PR on this factory.
//
// Code does the bookkeeping (docs/adr/0013): it updates the clones, starts one scout per repo,
// checks and saves what each returns, and opens the PR. A model only reads the repos.
//
// A profile records the commit it was scanned at, so a repo without new commits is not read
// again, and a scan that stopped halfway goes on with the profiles it already has. `--all`
// scans every chosen repo anyway.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, stringify } from 'yaml';
import { createAgent, type Agent } from './claude.ts';
import { howToTurnOn, isOn } from './config.ts';
import { workspaceRoot } from './paths.ts';
import { PROFILE_LISTS, profilePath, scanDir, validateProfile } from './profile.ts';
import { openProfilesPr } from './profiles-pr.ts';
import { createProgress, silent, watchExec, type Progress } from './progress.ts';
import { readProject, type RepoLink } from './project.ts';
import { lock, unlock } from './store.ts';
import { realExec, updateClone, type Exec } from './workspace.ts';

/** Scouts at the same time: faster, without running into Claude's rate limits. */
const PARALLEL = 3;
const LOCK = 'make scan';

const text = { type: 'string' };
export const PROFILE_SCHEMA = {
  type: 'object',
  required: [...PROFILE_LISTS, 'notes'],
  additionalProperties: false,
  properties: { language: text, package_manager: text, ...Object.fromEntries(PROFILE_LISTS.map((k) => [k, { type: 'array', items: text }])), notes: text },
};

export interface ScanDeps {
  /** An agent whose activity is heard by `onActivity`. */
  agent: (onActivity: (what: string) => void) => Agent;
  exec: Exec;
  progress: Progress;
  now: () => Date;
}
export interface ScanResult {
  /** The new PR and the repos in it. */
  pr?: { url: string; repos: string[] };
  /** Repos read by a scout this time. */
  scouted: string[];
  /** Why a repo was left as it is. */
  skipped: string[];
  failed: string[];
  tokens: number;
}

interface Repo extends RepoLink {
  dir: string;
  head: string;
}

function readYaml(file: string): Record<string, unknown> | undefined {
  try {
    const d = parse(readFileSync(file, 'utf8')) as unknown;
    return d && typeof d === 'object' ? (d as Record<string, unknown>) : undefined;
  } catch {
    return undefined; // not there, or not YAML: the repo is scanned again
  }
}

const scanned = (factory: string, repo: string): string => path.join(scanDir(factory), `${repo}.yaml`);
/** Which PR a scanned profile went into, so running it again doesn't open a second one. */
const openedFile = (factory: string): string => path.join(scanDir(factory), 'opened.json');
function readOpened(factory: string): Record<string, string> {
  return existsSync(openedFile(factory)) ? (JSON.parse(readFileSync(openedFile(factory), 'utf8')) as Record<string, string>) : {};
}

function choose(factory: string, only: string[]): RepoLink[] {
  const { repos } = readProject(factory);
  const unknown = only.filter((n) => !repos.some((r) => r.name === n));
  if (unknown.length) throw new Error(`not linked to this factory: ${unknown.join(', ')} (linked: ${repos.map((r) => r.name).join(', ')})`);
  const chosen = only.length ? repos.filter((r) => only.includes(r.name)) : repos;
  const missing = chosen.filter((r) => !existsSync(path.join(workspaceRoot(factory), r.name, '.git')));
  if (missing.length) throw new Error(`no clone of ${missing.map((r) => r.name).join(', ')}: run make init-clone`);
  return chosen;
}

/** Why `r` needs no new profile, or undefined when the one in .factory/scan can go into a PR. */
function settled(factory: string, r: Repo, exec: Exec): string | undefined {
  const url = readOpened(factory)[r.name];
  if (!url) return undefined;
  const pr = exec('gh', ['pr', 'view', url, '--json', 'state', '--jq', '.state'], factory);
  if (pr.status !== 0) throw new Error(`could not look up ${url}: ${pr.out}`);
  if (pr.out === 'OPEN') return `its profile is waiting for your review: ${url}`;
  if (pr.out === 'MERGED') return 'its profile is merged: run git pull';
  return undefined; // closed without merging: propose it again
}

function promptFor(r: Repo, all: RepoLink[]): string {
  const others = all.filter((o) => o.name !== r.name).map((o) => `${o.name} (${o.role})`);
  return [`Profile this repo.`, `- Name: ${r.name}`, `- Role: ${r.role}`, `- Clone: ${r.dir}`, `- The project's other repos: ${others.join(', ') || 'none'}`].join('\n');
}

/** Asks the scout, once more with the problems if its profile is not usable, and saves the profile. */
async function scout(factory: string, r: Repo, all: RepoLink[], agent: Agent): Promise<number> {
  const profile = (data: unknown): Record<string, unknown> => ({ repo: r.name, approved: false, scanned: r.head, ...pick(data) });
  const ask = { step: 'scan', agent: 'scout' as const, schema: PROFILE_SCHEMA };
  let a = await agent({ ...ask, prompt: promptFor(r, all) });
  let { tokens } = a;
  let errors = validateProfile(profile(a.data), r.name, r.role);
  if (errors.length) {
    a = await agent({ ...ask, prompt: `That profile can't be used:\n${errors.map((e) => `- ${e}`).join('\n')}\nCorrect it and return the whole profile again.`, resume: a.sessionId });
    tokens += a.tokens;
    errors = validateProfile(profile(a.data), r.name, r.role);
    if (errors.length) throw new Error(`the scout's profile can't be used: ${errors.join('; ')}`);
  }
  mkdirSync(scanDir(factory), { recursive: true });
  writeFileSync(scanned(factory, r.name), `# Review setup and check (they run on your machine), then set approved: true.\n${stringify(profile(a.data), { lineWidth: 0 })}`);
  const { [r.name]: _old, ...opened } = readOpened(factory);
  writeFileSync(openedFile(factory), JSON.stringify(opened, null, 2));
  return tokens;
}

/** Only the fields a scout may fill in: never the approval, the name or the commit. */
function pick(data: unknown): Record<string, unknown> {
  const d = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
  return Object.fromEntries(Object.keys(PROFILE_SCHEMA.properties).flatMap((k) => (d[k] === undefined || d[k] === '' ? [] : [[k, d[k]]])));
}

/** Runs `work` over the items, at most `PARALLEL` at a time. */
async function inParallel<T>(items: T[], work: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  await Promise.all(Array.from({ length: PARALLEL }, async () => {
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) await work(next);
  }));
}

export async function scan(factory: string, opts: { only?: string[]; all?: boolean }, deps: ScanDeps): Promise<ScanResult> {
  if (!isOn(factory, 'scan')) throw new Error(`make scan is turned off in this factory, and make pick doesn't need it. To have a repo's checks run on your machine, write profiles/<repo>.yaml yourself (SETUP.md section 2.2). ${howToTurnOn('scan')}`);
  const { progress } = deps;
  const chosen = choose(factory, opts.only ?? []);
  if (lock(factory, LOCK) === 'busy') throw new Error('make scan is already running in this factory');
  try {
    const exec = watchExec(deps.exec, progress);
    const res: ScanResult = { scouted: [], skipped: [], failed: [], tokens: 0 };
    const todo: Repo[] = [];
    const ready: string[] = [];
    progress.step(`looking for new commits in ${chosen.length} repo${chosen.length === 1 ? '' : 's'}`);
    for (const l of chosen) {
      const dir = path.join(workspaceRoot(factory), l.name);
      const { head, problem } = updateClone(dir, l.default_branch ?? 'main', exec);
      if (problem) progress.log(`warning: ${l.name}: ${problem}`);
      const r: Repo = { ...l, dir, head };
      const current = readYaml(profilePath(factory, l.name));
      const saved = readYaml(scanned(factory, l.name));
      if (opts.all) todo.push(r);
      else if (current?.scanned === head) res.skipped.push(`${l.name}: no new commits since its profile was made${current.approved === true ? '' : '. It is not approved yet: set approved: true in its profile'}`);
      else if (saved?.scanned === head && !validateProfile(saved, l.name, l.role).length) {
        const why = settled(factory, r, exec);
        if (why) res.skipped.push(`${l.name}: ${why}`);
        else ready.push(l.name);
      } else todo.push(r);
    }

    if (todo.length) {
      const label = `reading ${todo.length} repo${todo.length === 1 ? '' : 's'} (scout)`;
      const of = todo.length + 1; // the repos, then the PR
      const { repos } = readProject(factory);
      const doing = new Map<string, string>();
      let done = 0;
      progress.step(label, { n: 1, of });
      await inParallel(todo, async (r) => {
        const show = (what: string): void => {
          doing.set(r.name, what.length > 40 ? `${what.slice(0, 39)}…` : what);
          progress.activity([...doing].map(([name, w]) => `${name}: ${w}`).join(' | '));
        };
        show('starting');
        try {
          const tokens = await scout(factory, r, repos, deps.agent(show));
          res.tokens += tokens; // not `+= await`: that would lose what the others added meanwhile
          res.scouted.push(r.name);
          progress.log(`${r.name}: profile ready`);
        } catch (e) {
          res.failed.push(`${r.name}: ${(e as Error).message}`);
          progress.log(`${r.name}: failed`);
        }
        doing.delete(r.name);
        done += 1;
        if (done < todo.length) progress.step(label, { n: done + 1, of });
      });
    }

    const names = [...ready, ...res.scouted].sort();
    if (names.length) {
      progress.step('opening the profiles PR', { n: todo.length + 1, of: todo.length + 1 });
      const url = openProfilesPr(factory, names, exec, deps.now())?.pr;
      if (url) {
        writeFileSync(openedFile(factory), JSON.stringify({ ...readOpened(factory), ...Object.fromEntries(names.map((n) => [n, url])) }, null, 2));
        res.pr = { url, repos: names };
      } else res.skipped.push(`${names.join(', ')}: this profile is already in the factory's repo; run git pull if you don't have it`);
    }
    return res;
  } finally {
    unlock(factory, LOCK);
  }
}

export function realScanDeps(factory: string, progress: Progress = silent): ScanDeps {
  return { agent: (onActivity) => createAgent(factory, undefined, onActivity), exec: realExec, progress, now: () => new Date() };
}

function report(r: ScanResult): string[] {
  return [
    ...r.skipped.map((s) => `- ${s}`),
    ...(r.scouted.length ? [`Read ${r.scouted.length} repo${r.scouted.length === 1 ? '' : 's'} with ${Math.round(r.tokens / 1000)}k tokens.`] : []),
    ...(r.pr
      ? [`Opened ${r.pr.url} with the profiles of ${r.pr.repos.join(', ')}.`, 'Next: review the setup and check commands in it (they run on your machine), set approved: true in each file you accept, merge it, then git pull.']
      : r.failed.length ? [] : ['Nothing new to scan. To read the repos again anyway: make scan ARGS=--all']),
  ];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const factory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const args = process.argv.slice(2).filter(Boolean);
  const unknown = args.filter((a) => a.startsWith('--') && a !== '--all');
  const only = args.filter((a) => !a.startsWith('--')).flatMap((a) => a.split(',')).map((a) => a.trim()).filter(Boolean);
  const progress = createProgress();
  try {
    if (unknown.length) throw new Error(`unknown option ${unknown.join(', ')} (known: --all)`);
    const r = await scan(factory, { only, all: args.includes('--all') }, realScanDeps(factory, progress));
    progress.stop(!r.failed.length);
    console.log(report(r).join('\n'));
    for (const f of r.failed) process.stderr.write(`scan: ${f}\n`);
    if (r.failed.length) process.stderr.write(`scan: run make scan again: it reads only what is missing\n`);
    process.exit(r.failed.length ? 1 : 0);
  } catch (e) {
    progress.stop(false);
    process.stderr.write(`scan: ${(e as Error).message}\n`);
    process.exit(1);
  }
}
