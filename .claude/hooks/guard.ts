#!/usr/bin/env node
// PreToolUse guard (spec section 13). A guard rail against mistakes and the known
// dangerous commands, NOT a security boundary: it parses command text, which a shell
// can always rephrase. The boundaries are the sandbox and branch protection
// (docs/factory/SECURITY.md). Runs with Node's built-in TypeScript
// support (type stripping), so it uses erasable syntax only: no enums,
// namespaces or parameter properties.
//
// Blocks, for every agent:
//   - git push to main/master (explicit, via refspec, or a bare push from main)
//   - force pushes (--force, -f, --force-with-lease, --mirror, +refspec)
//   - merging PRs (gh pr merge, the merge API) and deploying to production
//   - destructive commands that reach outside this worktree
//     (rm -r outside the factory or on the clones); Docker, which the factory never uses
//   - Edit/Write outside the factory, and in workspace/ outside a ticket's worktree
//     (the clones are read-only), and reading .env files
// And, when Claude Code reports which subagent is calling (agent_type), keeps
// the read-only roles (advisor, reviewer, compliance, scout) to read-only shell commands.
//
// Exit 2 + stderr = block (the message goes back to Claude). Exit 0 = no opinion,
// the normal permission rules in .claude/settings.json then apply.

import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { workspaceRoot, worktreesRoot } from '../../scripts/factory/paths.ts';

/** The fields of Claude Code's PreToolUse hook input that the guard reads. */
export interface HookInput {
  cwd?: string;
  tool_name?: string;
  tool_input?: {
    command?: string;
    file_path?: string;
    notebook_path?: string;
    /** Glob and Grep. */
    path?: string;
  };
  /** Set by Claude Code when a subagent makes the call. */
  agent_type?: string;
}

interface BashContext {
  root: string;
  cwd: string;
  agentType: string;
  env: NodeJS.ProcessEnv;
}

const READ_ONLY_AGENTS: ReadonlySet<string> = new Set(['advisor', 'reviewer', 'compliance', 'scout']);
/** Set by scripts/factory/claude.ts: a run the workflow started. The workflow pushes and opens PRs itself. */
const WORKFLOW_RUN = 'FACTORY_RUN';
const STATE = /\.factory\/(factory\.db|stop-hook)/;
const PROTECTED_BRANCHES: readonly string[] = ['main', 'master'];
const BUDGET_SCRIPT = /budget\.ts$/;

function block(reason: string): never {
  process.stderr.write(`Blocked by .claude/hooks/guard.ts: ${reason}\n`);
  process.exit(2);
}

function currentBranch(cwd: string): string {
  try {
    return execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

/**
 * Split a shell command line into simple commands (on ; && || | and newlines),
 * then into words. Good enough for guarding; not a full shell parser.
 */
export function splitCommands(line: string): string[][] {
  const commands: string[][] = [];
  let words: string[] = [];
  let word = '';
  let quote: string | null = null;
  const pushWord = (): void => {
    if (word !== '') words.push(word);
    word = '';
  };
  const pushCmd = (): void => {
    pushWord();
    if (words.length) commands.push(words);
    words = [];
  };
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === quote) quote = null;
      else if (c === '\\' && quote === '"' && i + 1 < line.length) word += line[++i];
      else word += c;
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if (c === '\\' && i + 1 < line.length) word += line[++i];
    else if (c === ' ' || c === '\t') pushWord();
    else if (c === ';' || c === '\n' || c === '|' || c === '&' || c === '(' || c === ')') pushCmd();
    else word += c;
  }
  pushCmd();
  // Drop leading env assignments and wrappers (sudo, env, command, time, xargs).
  const wrappers = ['sudo', 'env', 'command', 'time', 'nohup', 'xargs'];
  return commands.map((w) => {
    let i = 0;
    while (i < w.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w[i]) || wrappers.includes(w[i]))) i++;
    return w.slice(i);
  });
}

function gitSubcommand(words: string[]): { sub: string | undefined; args: string[]; cwd: string | null } {
  // git [-C dir] [-c k=v] [--no-pager] <sub> ...
  let i = 1;
  let cwd: string | null = null;
  while (i < words.length && words[i].startsWith('-')) {
    if (words[i] === '-C') cwd = words[i + 1];
    if (words[i] === '-C' || words[i] === '-c') i += 2;
    else i += 1;
  }
  return { sub: words[i], args: words.slice(i + 1), cwd };
}

function checkGitPush(args: string[], cwd: string): void {
  const force = args.some(
    (a) =>
      a === '--force' ||
      a === '-f' ||
      a.startsWith('--force-with-lease') ||
      a === '--force-if-includes' ||
      a === '--mirror' ||
      (/^-[a-zA-Z]*f/.test(a) && !a.startsWith('--')),
  );
  const positional = args.filter((a) => !a.startsWith('-'));
  const refspecs = positional.slice(1);
  if (force || refspecs.some((r) => r.startsWith('+'))) block('force-push is not allowed. Push a new commit instead.');
  if (args.includes('--all') || args.includes('--delete') || args.includes('-d')) block('git push --all/--delete is not allowed.');
  for (const r of refspecs) {
    let dst = (r.includes(':') ? (r.split(':').pop() ?? '') : r).replace(/^refs\/heads\//, '');
    if (dst === 'HEAD' || dst === '@') dst = currentBranch(cwd);
    if (r.startsWith(':')) block('deleting remote branches is not allowed.');
    if (PROTECTED_BRANCHES.includes(dst)) block(`pushing to ${dst} is not allowed. Push your branch and open a PR.`);
  }
  if (refspecs.length === 0) {
    const branch = currentBranch(cwd);
    if (PROTECTED_BRANCHES.includes(branch) || branch === 'HEAD') {
      block(`you are on ${branch}; a bare git push would update it. Work on your ticket branch.`);
    }
  }
}

function isInside(p: string, root: string): boolean {
  const rel = path.relative(root, p);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Inside a ticket worktree's repo (worktrees/<TICKET>/<repo>/...), at least one level below the repo folder. */
function inTicketTree(abs: string, root: string, env: NodeJS.ProcessEnv): boolean {
  const trees = worktreesRoot(root, env);
  return isInside(abs, trees) && path.relative(trees, abs).split(path.sep).length >= 3;
}

/** Why an agent may not change `abs`, or undefined if it may: the factory, or a ticket worktree; never the clones. */
function notWritable(abs: string, root: string, env: NodeJS.ProcessEnv): string | undefined {
  if (inTicketTree(abs, root, env)) return undefined;
  if (isInside(abs, workspaceRoot(root, env))) {
    return `the clones in workspace/ are read-only; work in the ticket's worktree (make wt T=<ID>, then workspace/.worktrees/<ID>/<repo>): ${abs}`;
  }
  if (!isInside(abs, root) || abs === root) return `outside the factory: ${abs}`;
  return undefined;
}

/** rm -r works inside the factory and a ticket worktree's repo, never on the clones or the folders themselves. */
function checkRm(args: string[], root: string, cwd: string, env: NodeJS.ProcessEnv): void {
  const flags = args.filter((a) => a.startsWith('-')).join('');
  if (!/r|R|recursive/.test(flags)) return;
  for (const target of args.filter((a) => !a.startsWith('-'))) {
    if (/^[~$]/.test(target) || (target.includes('*') && path.isAbsolute(target))) {
      block(`rm -r on '${target}' is not allowed.`);
    }
    const abs = path.resolve(cwd, target);
    const why = notWritable(abs, root, env);
    if (why) block(`rm -r is not allowed there: ${why}`);
    if (abs === path.join(root, '.git') || abs.startsWith(path.join(root, '.git') + path.sep)) block('removing .git is not allowed.');
  }
}

function checkDocker(words: string[]): void {
  block(`${words[0]} is not allowed: the factory runs no services. Each project repo's own setup and CI run them.`);
}

function checkBash(command: string, { root, cwd, agentType, env }: BashContext): void {
  const readOnlyAgent = READ_ONLY_AGENTS.has(agentType);
  for (const words of splitCommands(command)) {
    if (!words.length) continue;
    const [cmd] = words;
    if (cmd === 'git') {
      const { sub, args, cwd: gitCwd } = gitSubcommand(words);
      if (sub === 'push' && env[WORKFLOW_RUN]) block('the factory pushes the branch itself, after the checks and the review. Just commit.');
      if (sub === 'push') checkGitPush(args, gitCwd ? path.resolve(cwd, gitCwd) : cwd);
      if (sub === 'worktree' && args[0] === 'remove') block('use make wt-clean T=<ID> to remove worktrees.');
      if (sub === 'clean' && args.some((a) => /x/.test(a) && a.startsWith('-'))) {
        block('git clean -x would delete ignored files such as node_modules and .factory state.');
      }
      const readOnlyGit = ['status', 'diff', 'log', 'show', 'blame', 'rev-parse', 'merge-base', 'ls-files', 'grep', 'branch'];
      if (readOnlyAgent && !readOnlyGit.includes(sub ?? '')) block(`the ${agentType} agent is read-only; git ${sub} is not allowed.`);
    } else if (cmd === 'gh') {
      if (words[1] === 'pr' && words[2] === 'merge') block('agents never merge PRs. A human merges.');
      if (words[1] === 'api' && words.some((w) => /\/merge(\b|$)/.test(w))) block('agents never merge PRs. A human merges.');
      if (words[1] === 'repo' && ['delete', 'archive', 'rename'].includes(words[2])) block(`gh repo ${words[2]} is not allowed.`);
      if (env[WORKFLOW_RUN] && !['view', 'list', 'diff', 'checks', 'status'].includes(words[2])) block('the factory opens and updates PRs itself. Just commit.');
      if (readOnlyAgent && !['view', 'list', 'diff', 'checks', 'status'].includes(words[2])) {
        block(`the ${agentType} agent is read-only; gh ${words.slice(1, 3).join(' ')} is not allowed.`);
      }
    } else if (cmd === 'rm') {
      checkRm(words.slice(1), root, cwd, env);
    } else if (cmd === 'docker' || cmd === 'docker-compose') {
      checkDocker(words);
    } else if (cmd === 'make') {
      const targets = words.slice(1).filter((w) => !w.startsWith('-') && !w.includes('='));
      if (targets.includes('deploy-prod')) block('production deploys need a human (production gate).');
      if (targets.includes('budget-reset')) block("only a human resets a ticket's budget / circuit breaker.");
      if (readOnlyAgent) {
        const allowed = new Set(['test', 'lint', 'typecheck', 'check', 'security', 'help']);
        const bad = targets.filter((t) => !allowed.has(t));
        if (bad.length) block(`the ${agentType} agent is read-only; make ${bad.join(' ')} is not allowed.`);
      }
    } else if (readOnlyAgent) {
      const readOnly = ['ls', 'cat', 'head', 'tail', 'wc', 'grep', 'rg', 'find', 'echo', 'pwd', 'jq', 'sort', 'uniq', 'diff', 'node', 'pnpm'];
      if (!readOnly.includes(cmd)) block(`the ${agentType} agent is read-only; '${cmd}' is not allowed.`);
      if (cmd === 'node' && !(words[1] ?? '').startsWith('scripts/factory/')) block(`the ${agentType} agent may only run node scripts/factory/*.`);
      if (cmd === 'pnpm' && !['exec', 'list', 'why'].includes(words[1])) block(`the ${agentType} agent is read-only; pnpm ${words[1]} is not allowed.`);
      if (cmd === 'find' && words.some((w) => ['-delete', '-exec', '-execdir', '-ok'].includes(w))) {
        block('find with -delete/-exec is not allowed for read-only agents.');
      }
    }
    const readsOnly = ['cat', 'grep', 'rg', 'head', 'tail', 'wc', 'ls', 'git'].includes(cmd);
    if (words.some((w) => /claude\.sh$/.test(w) || (!readsOnly && /factory\/(workflow|scan)\.ts$/.test(w))) || (cmd === 'make' && words.slice(1).some((w) => w === 'claude' || w === 'pick' || w === 'scan'))) {
      block('starting Claude (make claude / make pick / make scan and their scripts) is for humans: a session must not start sessions.');
    }
    if ((cmd === 'make' && words.slice(1).includes('reset')) || (!readsOnly && words.some((w) => /factory\/reset\.ts$/.test(w)))) {
      block('make reset deletes the project, its clones and its budgets: only a human runs it.');
    }
    const runsBudgetScript = cmd === 'node' && BUDGET_SCRIPT.test(words[1] ?? '');
    if (runsBudgetScript && words[2] === 'reset') block("only a human resets a ticket's budget / circuit breaker.");
    if (words.some((w) => STATE.test(w)) && !['cat', 'ls', 'head', 'tail', 'jq'].includes(cmd)) {
      block('budgets, the circuit breaker and the other factory state are managed only by its own scripts.');
    }
    if (/^(curl|wget)$/.test(cmd) && words.some((w) => /x-factory-token/i.test(w))) {
      block('the Factory UI is for humans: it starts runs, answers questions and changes budgets.');
    }
    if (/^(curl|wget)$/.test(cmd) && words.some((w) => /\.env\b/.test(w))) block('sending .env files anywhere is not allowed.');
    if (['cat', 'head', 'tail', 'less', 'more', 'source', '.', 'cp', 'grep'].includes(cmd) && words.slice(1).some(isSecretEnvFile)) {
      block('.env files hold real secrets and are never read by agents.');
    }
  }
}

function isSecretEnvFile(p: string): boolean {
  const base = path.basename(p);
  return base === '.env' || (base.startsWith('.env.') && base !== '.env.example');
}

/** Exits the process with code 2 when the call must be blocked; returns otherwise. */
export function evaluate(input: HookInput, env: NodeJS.ProcessEnv = process.env): void {
  const root = path.resolve(env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd());
  const cwd = path.resolve(input.cwd || root);
  const agentType = input.agent_type ?? '';
  const tool = input.tool_name ?? '';
  const ti = input.tool_input ?? {};
  if (tool === 'Bash') {
    checkBash(String(ti.command ?? ''), { root, cwd, agentType, env });
  } else if (['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(tool)) {
    if (READ_ONLY_AGENTS.has(agentType)) block(`the ${agentType} agent is read-only.`);
    const target = path.resolve(cwd, String(ti.file_path ?? ti.notebook_path ?? ''));
    const why = notWritable(target, root, env);
    if (why) block(`edit the factory or a ticket's worktree only: ${why}`);
    if (isSecretEnvFile(target)) block('.env files are never written by agents.');
    if (STATE.test(target.split(path.sep).join('/'))) {
      block('budgets, the circuit breaker and the other factory state are managed only by its own scripts.');
    }
    if (target.startsWith(path.join(root, '.git') + path.sep)) block('editing .git internals is not allowed.');
  } else if (tool === 'Read') {
    if (isSecretEnvFile(String(ti.file_path ?? ''))) block('.env files hold real secrets and are never read by agents.');
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let data = '';
  process.stdin.on('data', (c: Buffer) => (data += c.toString()));
  process.stdin.on('end', () => {
    let input: HookInput;
    try {
      input = JSON.parse(data || '{}') as HookInput;
    } catch {
      process.exit(0);
    }
    evaluate(input);
    process.exit(0);
  });
}
