#!/usr/bin/env node
// node scripts/factory/profiles-pr.ts   (step 6 of /scan)
//
// Opens the scanned profiles (.factory/scan/*.yaml) as a PR on this factory's repo,
// into profiles/, without touching the working copy: it commits them on a new branch in a
// temporary worktree of the factory, pushes the branch, opens the PR with gh and
// removes the temporary worktree. Never pushes to the default branch.

import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { commandEnv } from './git-env.ts';
import { roleIn, validateProfile } from './profile.ts';
import { branchPrefix } from './workspace.ts';

export type Exec = (cmd: string, args: string[], cwd: string) => { status: number | null; out: string };

const realExec: Exec = (cmd, args, cwd) => {
  const r = spawnSync(cmd, args, { cwd, env: commandEnv(cmd), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return { status: r.error ? null : r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() };
};

function must(exec: Exec, cmd: string, args: string[], cwd: string): string {
  const r = exec(cmd, args, cwd);
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed: ${r.out}`);
  return r.out;
}

export function defaultBranch(hub: string, exec: Exec): string {
  const r = exec('git', ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], hub);
  return r.status === 0 && r.out ? r.out.replace(/^origin\//, '') : 'main';
}

export function openProfilesPr(hub: string, exec: Exec = realExec, now = new Date()): { branch: string; files: string[]; pr: string } {
  const src = path.join(hub, '.factory', 'scan');
  const files = existsSync(src) ? readdirSync(src).filter((f) => f.endsWith('.yaml')).sort() : [];
  if (!files.length) throw new Error(`no scanned profiles in ${src}`);
  for (const f of files) {
    const repo = f.replace(/\.yaml$/, '');
    const errors = validateProfile(parse(readFileSync(path.join(src, f), 'utf8')) as unknown, repo, roleIn(hub, repo));
    if (errors.length) throw new Error(`${f}: ${errors.join('; ')}`);
  }
  const base = defaultBranch(hub, exec);
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\..*/, '').toLowerCase();
  const branch = `${branchPrefix(hub, 'chore')}profiles-${stamp}`;
  const tmp = path.join(hub, '.factory', 'tmp', `profiles-${stamp}`);
  mkdirSync(path.dirname(tmp), { recursive: true });
  exec('git', ['fetch', '--quiet', 'origin', base], hub);
  must(exec, 'git', ['worktree', 'add', '--quiet', '-b', branch, tmp, `origin/${base}`], hub);
  try {
    const dest = path.join(tmp, 'profiles');
    mkdirSync(dest, { recursive: true });
    for (const f of files) copyFileSync(path.join(src, f), path.join(dest, f));
    must(exec, 'git', ['add', 'profiles'], tmp);
    must(exec, 'git', ['commit', '--quiet', '-m', `chore(profiles): repo profiles from the scout\n\nReview each profile's setup and check commands, then set approved: true.`], tmp);
    must(exec, 'git', ['push', '--quiet', '-u', 'origin', branch], tmp);
    const body = path.join(hub, '.factory', 'tmp', `profiles-${stamp}.md`);
    writeFileSync(
      body,
      [
        'Repo profiles written by the scout (`/scan`).',
        '',
        '**Review before merging.** Each profile\'s `setup` and `check` commands will run on the machines of everyone using this factory (the Stop hook runs `check`). For each file:',
        '- [ ] the commands are the repo\'s own and need no secrets or services',
        '- [ ] `ci_only` lists what only CI can verify',
        '- [ ] set `approved: true` (the factory ignores unapproved profiles)',
        '',
        `Files: ${files.map((f) => `\`${f}\``).join(', ')}`,
      ].join('\n') + '\n',
    );
    const pr = must(exec, 'gh', ['pr', 'create', '--base', base, '--head', branch, '--title', 'profiles: repo profiles from the scout', '--body-file', body], tmp);
    return { branch, files, pr: pr.split('\n').pop() ?? pr };
  } finally {
    exec('git', ['worktree', 'remove', '--force', tmp], hub);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const hub = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  try {
    const r = openProfilesPr(hub);
    console.log(`Opened ${r.pr} (branch ${r.branch}) with ${r.files.join(', ')}`);
  } catch (e) {
    process.stderr.write(`profiles-pr: ${(e as Error).message}\n`);
    process.exit(1);
  }
}
