#!/usr/bin/env node
// make factory-update [TEMPLATE=<git url>]: merge the template's latest changes into
// this factory (docs/adr/0012).
//
//   node scripts/factory/update.ts [--template <url>] [--branch main] [--no-check]
//
// 1. Needs a clean working tree. Adds the `template` remote the first time (TEMPLATE=).
// 2. Fetches template/<branch>; stops if this factory already has it.
// 3. Merges it on a new local branch chore/template-update-<stamp>, never on
//    main. A factory made with GitHub's "Use this template" shares no history with
//    the template: the first update merges with --allow-unrelated-histories and lets
//    the template win where the same file differs (-X theirs), so the review is the PR.
// 4. The factory's own files (project.yaml, .mcp.json, profiles/) always keep this
//    factory's version: the template doesn't ship them, and they are restored if it does.
// 5. Installs dependencies if the lockfile changed, runs make check, and says how to
//    open the PR. It never pushes: a human reviews and merges the update like any PR.

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { commandEnv } from './git-env.ts';
import { watchExec, withProgress } from './progress.ts';
import { branchPrefix } from './workspace.ts';

export type Exec = (cmd: string, args: string[], cwd: string) => { status: number | null; out: string };

const realExec: Exec = (cmd, args, cwd) => {
  const r = spawnSync(cmd, args, { cwd, env: commandEnv(cmd), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return { status: r.error ? null : r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() };
};

/** Paths that belong to this factory, never to the template. */
export const FACTORY_OWNED = ['project.yaml', '.mcp.json', 'profiles'];

export interface UpdateOptions {
  template?: string;
  branch?: string;
  check?: boolean;
  now?: Date;
  exec?: Exec;
}

export interface UpdateResult {
  status: 'up-to-date' | 'merged' | 'conflicts' | 'check-failed';
  branch?: string;
  unrelated?: boolean;
  conflicts?: string[];
  kept?: string[];
  message: string;
}

function gitOf(exec: Exec, cwd: string) {
  const git = (...args: string[]) => exec('git', args, cwd);
  const must = (...args: string[]): string => {
    const r = git(...args);
    if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.out}`);
    return r.out;
  };
  return { git, must };
}

export function factoryUpdate(factory: string, opts: UpdateOptions = {}): UpdateResult {
  const exec = opts.exec ?? realExec;
  const { git, must } = gitOf(exec, factory);
  const ref = opts.branch ?? 'main';
  if (!/^[A-Za-z0-9._/-]+$/.test(ref)) throw new Error(`not a branch name: ${ref}`);

  if (git('rev-parse', '--is-inside-work-tree').status !== 0) throw new Error('not a git repository: clone the factory with git first');
  const dirty = must('status', '--porcelain');
  if (dirty) throw new Error(`commit or stash your changes first:\n${dirty}`);

  const remote = git('remote', 'get-url', 'template');
  if (remote.status !== 0) {
    if (!opts.template) {
      throw new Error('no template remote yet. Run once with the template\'s URL: make factory-update TEMPLATE=https://github.com/<owner>/software-factory-template.git');
    }
    if (!/^(https:\/\/|git@|ssh:\/\/|file:\/\/|\/)/.test(opts.template)) throw new Error(`not a git URL: ${opts.template}`);
    must('remote', 'add', 'template', opts.template);
  } else if (opts.template && remote.out !== opts.template) {
    throw new Error(`the template remote is ${remote.out}; change it with git remote set-url template <url> if you mean to`);
  }
  must('fetch', '--quiet', '--no-tags', 'template', ref);
  const theirs = `template/${ref}`;
  if (git('merge-base', '--is-ancestor', theirs, 'HEAD').status === 0) {
    return { status: 'up-to-date', message: `already up to date with ${theirs}` };
  }

  const before = must('rev-parse', 'HEAD');
  const unrelated = git('merge-base', 'HEAD', theirs).status !== 0;
  const stamp = (opts.now ?? new Date()).toISOString().replace(/[-:]/g, '').replace(/\..*/, '').toLowerCase();
  const branch = `${branchPrefix(factory, 'chore')}template-update-${stamp}`;
  must('switch', '--quiet', '-c', branch);

  const msg = `chore(factory): merge template ${ref} (${must('rev-parse', '--short', theirs)})`;
  const merge = git('merge', '--no-ff', '--no-edit', '-m', msg, ...(unrelated ? ['--allow-unrelated-histories', '-X', 'theirs'] : []), theirs);

  // The factory's own files keep this factory's version, conflict or not.
  const kept: string[] = [];
  const keepOurs = (): void => {
    for (const p of FACTORY_OWNED) {
      const changed = git('diff', '--name-only', before, '--', p).out || git('diff', '--name-only', '--cached', before, '--', p).out;
      if (!changed) continue;
      // Replace the whole path with this factory's version: drop what the merge brought, then restore.
      must('rm', '-r', '-q', '-f', '--ignore-unmatch', '--', p);
      if (git('cat-file', '-e', `${before}:${p}`).status === 0) must('checkout', before, '--', p);
      kept.push(p);
    }
  };

  if (merge.status !== 0) {
    const conflicted = git('diff', '--name-only', '--diff-filter=U').out.split('\n').filter(Boolean);
    if (!conflicted.length) {
      git('merge', '--abort');
      git('switch', '--quiet', '-');
      git('branch', '-D', branch);
      throw new Error(`git merge failed: ${merge.out}`);
    }
    keepOurs();
    const left = git('diff', '--name-only', '--diff-filter=U').out.split('\n').filter(Boolean);
    if (left.length) {
      return {
        status: 'conflicts',
        branch,
        unrelated,
        conflicts: left,
        kept,
        message: `merge conflicts on branch ${branch} in: ${left.join(', ')}. Resolve them, git commit, then make check and open a PR. To give up: git merge --abort && git switch - && git branch -D ${branch}`,
      };
    }
    must('commit', '--quiet', '--no-edit');
  } else {
    keepOurs();
    if (kept.length) must('commit', '--quiet', '-m', `chore(factory): keep this factory's ${kept.join(', ')} after the template merge`);
  }

  if (git('diff', '--quiet', before, 'HEAD', '--', 'pnpm-lock.yaml').status !== 0) {
    const i = exec('pnpm', ['install', '--frozen-lockfile'], factory);
    if (i.status !== 0) return { status: 'check-failed', branch, unrelated, kept, message: `merged on ${branch}, but pnpm install failed:\n${i.out.slice(-3000)}` };
  }
  if (opts.check !== false) {
    const c = exec('make', ['check'], factory);
    if (c.status !== 0) {
      return { status: 'check-failed', branch, unrelated, kept, message: `merged on ${branch}, but make check fails. Fix it on that branch before opening the PR:\n${c.out.split('\n').slice(-40).join('\n')}` };
    }
  }
  return {
    status: 'merged',
    branch,
    unrelated,
    kept,
    message: `merged ${theirs} on ${branch}; make check passes. Review it, then: git push -u origin ${branch} and open a PR (gh pr create --fill).`,
  };
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const factory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const args = process.argv.slice(2);
  try {
    const r = await withProgress((p) => {
      p.step('updating from the template');
      return factoryUpdate(factory, { template: flag(args, '--template'), branch: flag(args, '--branch'), check: !args.includes('--no-check'), exec: watchExec(realExec, p) });
    });
    if (r.unrelated) console.log('note: first update of a factory made from "Use this template": the template won where a file differed; review the PR diff.');
    if (r.kept?.length) console.log(`kept this factory's: ${r.kept.join(', ')}`);
    console.log(r.message);
    process.exit(r.status === 'merged' || r.status === 'up-to-date' ? 0 : 1);
  } catch (e) {
    process.stderr.write(`factory-update: ${(e as Error).message}\n`);
    process.exit(1);
  }
}
