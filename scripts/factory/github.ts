// GitHub through your own `gh` login: PRs, their CI and review feedback. No tokens spent.

import type { Exec } from './graph.ts';

export type Checks = 'pending' | 'passed' | 'failed' | 'none';
export interface PrStatus {
  url: string;
  state: 'open' | 'merged' | 'closed';
  checks: Checks;
  /** Names and links of the failed checks. */
  failed: { name: string; url: string }[];
  changesRequested: boolean;
  headSha: string;
}

interface Rollup {
  name?: string;
  context?: string;
  status?: string;
  conclusion?: string;
  state?: string;
  detailsUrl?: string;
  targetUrl?: string;
}

const BAD = new Set(['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE']);

export function readRollup(rollup: Rollup[]): { checks: Checks; failed: PrStatus['failed'] } {
  if (!rollup.length) return { checks: 'none', failed: [] };
  const result = (r: Rollup): string => (r.state ?? r.conclusion ?? '').toUpperCase();
  const failed = rollup.filter((r) => BAD.has(result(r))).map((r) => ({ name: r.name ?? r.context ?? 'check', url: r.detailsUrl ?? r.targetUrl ?? '' }));
  const running = rollup.some((r) => (r.state ? ['PENDING', 'EXPECTED'].includes(result(r)) : r.status !== 'COMPLETED'));
  return { checks: failed.length ? 'failed' : running ? 'pending' : 'passed', failed };
}

function gh(exec: Exec, args: string[], cwd: string): string {
  const r = exec('gh', args, cwd);
  if (r.status !== 0) throw new Error(`gh ${args.slice(0, 2).join(' ')} failed: ${r.out.slice(0, 400)}`);
  return r.out;
}

export function prStatus(exec: Exec, url: string, cwd: string): PrStatus {
  const j = JSON.parse(gh(exec, ['pr', 'view', url, '--json', 'url,state,statusCheckRollup,reviewDecision,headRefOid'], cwd)) as { url: string; state: string; statusCheckRollup?: Rollup[] | null; reviewDecision?: string | null; headRefOid: string };
  return { url: j.url, state: j.state.toLowerCase() as PrStatus['state'], ...readRollup(j.statusCheckRollup ?? []), changesRequested: j.reviewDecision === 'CHANGES_REQUESTED', headSha: j.headRefOid };
}

/** The open PR of a branch, or undefined. */
export function findPr(exec: Exec, slug: string, branch: string, cwd: string): string | undefined {
  const list = JSON.parse(gh(exec, ['pr', 'list', '-R', slug, '--head', branch, '--state', 'open', '--json', 'url'], cwd)) as { url: string }[];
  return list[0]?.url;
}

export function createPr(exec: Exec, slug: string, pr: { base: string; branch: string; title: string; bodyFile: string }, cwd: string): string {
  const out = gh(exec, ['pr', 'create', '-R', slug, '--base', pr.base, '--head', pr.branch, '--title', pr.title, '--body-file', pr.bodyFile], cwd);
  const url = /https:\/\/\S+\/pull\/\d+/.exec(out)?.[0];
  if (!url) throw new Error(`gh pr create gave no URL: ${out.slice(0, 200)}`);
  return url;
}

export function updatePr(exec: Exec, url: string, bodyFile: string, cwd: string): void {
  gh(exec, ['pr', 'edit', url, '--body-file', bodyFile], cwd);
}

/** The end of the failed steps' logs, for the coder. */
export function failureLog(exec: Exec, slug: string, failed: PrStatus['failed'], cwd: string, max = 8000): string {
  const runs = [...new Set(failed.map((f) => /\/actions\/runs\/(\d+)/.exec(f.url)?.[1]).filter((x) => x !== undefined))];
  const logs = runs.slice(0, 3).map((id) => exec('gh', ['run', 'view', id, '-R', slug, '--log-failed'], cwd).out.split('\n').map((l) => l.replace(/^[^\t]*\t[^\t]*\t\S+Z /, '')).join('\n').slice(-Math.floor(max / Math.min(runs.length, 3))));
  return [`Failed checks: ${failed.map((f) => f.name).join(', ')}`, ...logs].join('\n\n');
}

/** Review comments written by people, newest review of each last. */
export function reviewFeedback(exec: Exec, url: string, cwd: string, max = 12_000): string {
  const m = /github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(url);
  if (!m) return '';
  const read = <T>(route: string): T[] => JSON.parse(gh(exec, ['api', `repos/${m[1]}/pulls/${m[2]}/${route}?per_page=100`], cwd)) as T[];
  const reviews = read<{ state: string; body: string; user: { login: string } }>('reviews').filter((r) => r.body.trim() && r.state !== 'DISMISSED');
  const inline = read<{ path: string; line: number | null; body: string; user: { login: string } }>('comments');
  return [...reviews.map((r) => `- ${r.user.login}: ${r.body.trim()}`), ...inline.map((c) => `- ${c.path}${c.line ? `:${c.line}` : ''} ${c.user.login}: ${c.body.trim()}`)].join('\n').slice(0, max);
}
