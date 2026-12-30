// The PR that proposes the scouted profiles (make scan) on this factory's repo.
//
// It puts .factory/scan/<repo>.yaml into profiles/ without touching the working copy: it
// commits them on a new branch in a temporary worktree of the factory, pushes the branch,
// opens the PR with gh and removes the worktree. Never pushes to the default branch.

import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { roleIn, scanDir, validateProfile } from './profile.ts';
import { branchPrefix, realExec, type Exec } from './workspace.ts';

function must(exec: Exec, cmd: string, args: string[], cwd: string): string {
  const r = exec(cmd, args, cwd);
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed: ${r.out}`);
  return r.out;
}

export function defaultBranch(hub: string, exec: Exec): string {
  const r = exec('git', ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], hub);
  return r.status === 0 && r.out ? r.out.replace(/^origin\//, '') : 'main';
}

/** Proposes the scanned profiles of these repos, and only those. Undefined when the default branch already has them. */
export function openProfilesPr(hub: string, repos: string[], exec: Exec = realExec, now = new Date()): { branch: string; files: string[]; pr: string } | undefined {
  const src = scanDir(hub);
  const files = repos.map((r) => `${r}.yaml`);
  for (const [i, f] of files.entries()) {
    const repo = repos[i];
    if (!existsSync(path.join(src, f))) throw new Error(`no scanned profile of ${repo} (make scan R=${repo})`);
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
    if (exec('git', ['diff', '--cached', '--quiet'], tmp).status === 0) return undefined;
    must(exec, 'git', ['commit', '--quiet', '-m', `chore(profiles): repo profiles from the scout\n\nReview each profile's setup and check commands, then set approved: true.`], tmp);
    must(exec, 'git', ['push', '--quiet', '-u', 'origin', branch], tmp);
    const body = path.join(hub, '.factory', 'tmp', `profiles-${stamp}.md`);
    writeFileSync(
      body,
      [
        'Repo profiles written by the scout (`make scan`).',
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
