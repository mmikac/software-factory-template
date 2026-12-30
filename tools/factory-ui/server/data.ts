// What the Factory UI shows, built from the factory's own files (read-only).
// Never reads .env or keys; ticket text in the result is untrusted: the client escapes it.
//
//   .factory/factory.db        progress, runs and tokens, budgets, chats, and the synced copy of
//                              the board and the PRs (scripts/factory/store.ts, sync.ts)
//   .factory/evidence/<ID>/    security.md, compliance.md
//   workspace/.worktrees       ticket worktrees (repos, branch)
//   project.yaml               the project: board, repos, keys

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createStore, readRuns } from '../../../scripts/factory/budget.ts';
import { readThread } from '../../../scripts/factory/chat.ts';
import { getPath, loadConfig } from '../../../scripts/factory/config.ts';
import { readEvents, type FactoryEvent, type Step } from '../../../scripts/factory/events.ts';
import { hasProject, readProject, ticketKey, type Project } from '../../../scripts/factory/project.ts';
import { openStore, runningTickets } from '../../../scripts/factory/store.ts';
import type { FactoryStatus, TicketLink } from '../../../scripts/factory/tracker/adapter.ts';
import { listWorktrees } from '../../../scripts/factory/workspace.ts';
import { ticketTree, type TreeRow } from './tree.ts';

export type StageId = 'intake' | 'planning' | 'approve' | 'build' | 'quality' | 'ship' | 'merge' | 'shipped';

export interface Stage {
  id: StageId;
  label: string;
  kind: 'stage' | 'booth' | 'end';
  who: string;
  steps: Step[];
}

/** The Factory floor: five stages, your two booths, and Shipped. */
export const STAGES: Stage[] = [
  { id: 'intake', label: 'Intake', kind: 'stage', who: 'factory code', steps: ['triage'] },
  { id: 'planning', label: 'Planning', kind: 'stage', who: 'advisor · opus', steps: ['questions', 'plan'] },
  { id: 'approve', label: 'You approve', kind: 'booth', who: 'you · chat + tracker', steps: ['needs-input', 'plan-review'] },
  { id: 'build', label: 'Build', kind: 'stage', who: 'coder · sonnet', steps: ['tests', 'code', 'checks'] },
  { id: 'quality', label: 'Quality', kind: 'stage', who: 'reviewer + compliance · opus', steps: ['review', 'compliance'] },
  { id: 'ship', label: 'Ship', kind: 'stage', who: 'factory code', steps: ['pr', 'ci'] },
  { id: 'merge', label: 'You merge', kind: 'booth', who: 'you · GitHub', steps: ['in-review'] },
  { id: 'shipped', label: 'Shipped', kind: 'end', who: '', steps: ['merged'] },
];

export const STALE_HOURS = 48;
/** Days in the usage chart, ending today. */
export const USAGE_DAYS = 14;

export interface TicketView {
  id: string;
  title: string | null;
  url: string | null;
  step: Step | null;
  stage: StageId | null;
  /** queued: the factory's next run can take it. stopped: a run ended halfway; running it again continues. idle: yours on the board, not started by the factory. */
  state: 'working' | 'waiting' | 'queued' | 'blocked' | 'failed' | 'done' | 'stopped' | 'idle';
  /** What a run would do now (null: nothing, `hint` says what a person does first). */
  next: { run: string | null; hint: string };
  /** The ticket's status on the board, as last synced. */
  boardStatus: string | null;
  updatedAt: string | null;
  stale: boolean;
  /** Its parent, sub-tickets, blockers and other linked tickets. */
  links: TicketLink[];
  repos: { name: string; branch: string | null; pr: string | null; prState: string | null; checks: string | null }[];
  budget: { tokens: number; maxTokens: number; fixRounds: number; maxFixRounds: number; blocked: boolean; reason: string | null; costUsd: number };
  events: FactoryEvent[];
  evidence: { security: string | null; compliance: string | null };
}

export interface UsageView {
  totals: { runs: number; input: number; output: number; cacheRead: number; cacheWrite: number; costUsd: number; firstPassRate: number | null };
  byDay: { day: string; input: number; output: number; costUsd: number }[];
  byModel: { model: string; input: number; output: number; costUsd: number }[];
  byStep: { step: string; runs: number; minutes: number; tokens: number; costUsd: number }[];
}

export interface State {
  generatedAt: string;
  /** When the board and PRs were last copied from the tracker and GitHub, and why not since. */
  sync: { at: string | null; error: string | null };
  project: { name: string; tracker: string; board: string; repos: { name: string; url: string; role: string }[] } | null;
  stages: (Stage & { count: number; active: boolean; failed: boolean })[];
  tickets: TicketView[];
  /** The open tickets as a list to show: sub-tickets under their parent, blockers first. */
  tree: TreeRow[];
  attention: { waiting: string[]; failed: string[]; stale: string[] };
  usage: UsageView;
  feed: FactoryEvent[];
}

function readText(file: string): string | null {
  return existsSync(file) ? readFileSync(file, 'utf8').slice(0, 20_000) : null;
}

const HTTP = /^https?:\/\//;
const safeUrl = (u: string | undefined | null): string | null => (u && HTTP.test(u) ? u : null);

interface BoardRow {
  id: string;
  title: string;
  url: string;
  status: FactoryStatus | null;
  status_name: string;
  updated_at: string;
  links: string;
}
interface PrRow {
  ticket: string;
  repo: string;
  url: string;
  state: string;
  checks: string;
}

const WAITING: readonly (Step | null)[] = ['needs-input', 'plan-review', 'in-review'];

/**
 * Where a ticket is. The factory's log says what it did last; the board says what people did
 * since (approved the plan, moved it back, closed it), so the board wins where they differ.
 */
function place(step: Step | null, board: FactoryStatus | null, f: { running: boolean; blocked: boolean; answered: boolean }): Pick<TicketView, 'stage' | 'state'> {
  const stage = STAGES.find((s) => step && s.steps.includes(step))?.id ?? null;
  if (f.running) return { stage: stage ?? 'intake', state: 'working' };
  if (step === 'merged' || board === 'done' || board === 'released') return { stage: 'shipped', state: 'done' };
  // Moving a blocked ticket back is how a person lets it go on.
  const letGo = board === 'todo' || board === 'ready_for_dev';
  if (f.blocked || (step === 'blocked' && !letGo)) return { stage, state: 'blocked' };
  if (board === 'todo') return { stage: 'intake', state: step === 'error' ? 'failed' : 'queued' };
  if (!step) return { stage: null, state: 'idle' };
  if (step === 'error') return { stage, state: 'failed' };
  if (step === 'needs-input' && f.answered) return { stage: 'planning', state: 'queued' };
  if (board === 'ready_for_dev' && (WAITING.includes(step) || step === 'blocked')) return { stage: 'build', state: 'queued' };
  if (WAITING.includes(step)) return { stage, state: 'waiting' };
  return { stage, state: 'stopped' };
}

/**
 * What starting this ticket would do, from the last copy of the board. Only a guide for the page:
 * the run reads the ticket again and decides itself (scripts/factory/workflow.ts, step()).
 */
function nextRun(b: BoardRow | undefined, f: { state: TicketView['state']; known: boolean; chat: string | undefined }, name: (s: FactoryStatus) => string): TicketView['next'] {
  const no = (hint: string) => ({ run: null, hint });
  if (f.state === 'working') return no('The factory is working on it.');
  if (f.state === 'done') return no('');
  if (f.state === 'blocked') return no('The factory stopped after too many tries. Its comment on the ticket says how to go on.');
  if (!b) return no('It is not among your open tickets on the board.');
  switch (b.status) {
    case 'todo':
      return { run: 'Plan it', hint: 'The advisor reads the ticket and the code, then asks you questions or writes a plan. Nothing is coded yet.' };
    case 'needs_input':
      if (f.chat === 'resolved') return { run: 'Write the plan', hint: 'The advisor writes the plan from your answers.' };
      return no(f.chat === 'open' ? 'Answer the open questions first.' : `The factory's comment on the ticket says what it needs. Then move the ticket to '${name('todo')}'.`);
    case 'plan_review':
      return no(`Read the plan on the ticket. To approve it, move the ticket to '${name('ready_for_dev')}'. To change it, comment what to change and move it to '${name('todo')}'.`);
    case 'ready_for_dev':
      if (f.known) return { run: 'Build it', hint: 'Writes the tests and the code, runs the checks and the review, and opens the PRs. You merge them.' };
      break;
    case 'in_progress':
      if (f.known) return { run: 'Continue', hint: 'Goes on where the last run stopped.' };
      break;
    case 'in_review':
      if (f.known) return { run: 'Check the PRs', hint: 'Works on the changes you requested on GitHub, or notes that the PRs are merged.' };
      break;
    case null:
      return no(`The factory does not know the status '${b.status_name}'. New work starts in '${name('todo')}'; if your board has another name for it, map it in project.yaml (SETUP.md section 3).`);
  }
  return no(`This factory has no plan for it. Move it to '${name('todo')}' to have it planned.`);
}

const cents = (n: number): number => Math.round(n * 100) / 100;

export function collect(hub: string, now = new Date()): State {
  const p: Project | undefined = hasProject(hub) ? readProject(hub) : undefined;
  const cfg = loadConfig(hub);
  const maxTokens = Number(getPath(cfg, 'budgets.max_tokens_per_ticket') ?? 2_000_000);
  const maxFixRounds = Number(getPath(cfg, 'budgets.max_fix_rounds') ?? 3);
  const factory = path.join(hub, '.factory');
  // Only this board's tickets: the logs may hold others (e.g. a ticket typed by mistake).
  const inProject = (ticket: string | null | undefined): boolean => !!p && !!ticket && (!p.keys.length || p.keys.includes(ticketKey(ticket) ?? ''));

  const db = openStore(hub);
  const events = readEvents(hub).filter((e) => inProject(e.ticket));
  const runs = readRuns(hub).filter((r) => inProject(r.ticket));
  const board = (db.prepare('SELECT id, title, url, status, status_name, updated_at, links FROM tickets').all() as unknown as BoardRow[]).filter((t) => inProject(t.id));
  const prs = db.prepare('SELECT ticket, repo, url, state, checks FROM prs').all() as unknown as PrRow[];
  const meta = Object.fromEntries((db.prepare('SELECT key, value FROM meta').all() as { key: string; value: string }[]).map((r) => [r.key, r.value]));
  const running = runningTickets(hub);
  const budgets = createStore(hub);
  const trees = p ? listWorktrees(hub) : [];

  const group = <T,>(rows: T[], key: (r: T) => string): Map<string, T[]> => Map.groupBy(rows, key);
  const eventsOf = group(events, (e) => e.ticket);
  const runsOf = group(runs, (r) => r.ticket);
  const prsOf = group(prs, (r) => r.ticket);
  const treesOf = group(trees, (t) => t.ticket);

  // Your open tickets on the board, and every ticket the factory worked on.
  const ids = new Set<string>([...eventsOf.keys(), ...treesOf.keys(), ...runsOf.keys(), ...board.filter((b) => b.status !== 'done' && b.status !== 'released').map((b) => b.id)]);
  const tickets: TicketView[] = [...ids].map((id) => {
    const evs = eventsOf.get(id) ?? [];
    const last = evs.at(-1);
    const b = board.find((x) => x.id === id);
    const mine = runsOf.get(id) ?? [];
    const own = treesOf.get(id) ?? [];
    const file = own.length ? path.join(path.dirname(own[0].dir), 'ticket.json') : null;
    const branch = file && existsSync(file) ? ((JSON.parse(readFileSync(file, 'utf8')) as { branch?: string }).branch ?? null) : null;
    const pr = new Map((prsOf.get(id) ?? []).map((x) => [x.repo, x]));
    const money = budgets.read(id);
    const updatedAt = [last?.at, mine.at(-1)?.at, b?.updated_at].filter((x) => x !== undefined).sort().at(-1) ?? null;
    const step = last?.step ?? null;
    const chat = readThread(hub, id)?.status;
    const at = place(step, b?.status ?? null, { running: running.has(id), blocked: money.blocked, answered: chat === 'resolved' });
    return {
      id,
      title: b?.title ?? evs.findLast((e) => e.title)?.title ?? null,
      url: safeUrl(b?.url ?? evs.findLast((e) => e.url)?.url),
      step,
      ...at,
      next: nextRun(b, { state: at.state, known: !!step, chat }, (s) => String(getPath(cfg, `statuses.${s}`) ?? s)),
      boardStatus: b?.status_name ?? null,
      updatedAt,
      stale: !!step && !!updatedAt && at.state !== 'done' && now.getTime() - Date.parse(updatedAt) > STALE_HOURS * 3_600_000,
      links: b ? (JSON.parse(b.links) as TicketLink[]).map((l) => ({ ...l, url: safeUrl(l.url) ?? '' })) : [],
      repos: [...new Set([...own.map((t) => t.repo), ...pr.keys()])].sort().map((name) => ({ name, branch, pr: safeUrl(pr.get(name)?.url), prState: pr.get(name)?.state ?? null, checks: pr.get(name)?.checks ?? null })),
      budget: { tokens: money.tokens, maxTokens, fixRounds: money.fixRounds, maxFixRounds, blocked: money.blocked, reason: money.blockedReason, costUsd: cents(mine.reduce((n, m) => n + (m.costUsd ?? 0), 0)) },
      events: evs.slice(-30),
      evidence: { security: readText(path.join(factory, 'evidence', id, 'security.md')), compliance: readText(path.join(factory, 'evidence', id, 'compliance.md')) },
    };
  });
  tickets.sort((a, b) => Number(a.state === 'idle') - Number(b.state === 'idle') || (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));

  const stages = STAGES.map((s) => {
    const here = tickets.filter((t) => t.stage === s.id && t.state !== 'blocked' && t.state !== 'failed');
    return { ...s, count: here.length, active: here.some((t) => t.state === 'working'), failed: tickets.some((t) => t.stage === s.id && (t.state === 'blocked' || t.state === 'failed')) };
  });

  // Usage
  const day = (iso: string) => iso.slice(0, 10);
  const byDay = new Map<string, { day: string; input: number; output: number; costUsd: number }>();
  const byModel = new Map<string, { model: string; input: number; output: number; costUsd: number }>();
  const agentRuns = runs.filter((r) => r.step !== 'fix-round');
  const byStep = new Map<string, UsageView['byStep'][number]>();
  const totals = { runs: agentRuns.length, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0, firstPassRate: null as number | null };
  for (const m of agentRuns) {
    const d = byDay.get(day(m.at)) ?? { day: day(m.at), input: 0, output: 0, costUsd: 0 };
    for (const [model, u] of Object.entries(m.models ?? {})) {
      const x = byModel.get(model) ?? { model, input: 0, output: 0, costUsd: 0 };
      x.input += u.input;
      x.output += u.output;
      x.costUsd += u.costUsd ?? 0;
      byModel.set(model, x);
      d.input += u.input;
      d.output += u.output;
      totals.input += u.input;
      totals.output += u.output;
      totals.cacheRead += u.cacheRead;
      totals.cacheWrite += u.cacheWrite;
    }
    d.costUsd += m.costUsd ?? 0;
    totals.costUsd += m.costUsd ?? 0;
    byDay.set(d.day, d);
    const x = byStep.get(m.step) ?? { step: m.step, runs: 0, minutes: 0, tokens: 0, costUsd: 0 };
    byStep.set(m.step, { ...x, runs: x.runs + 1, minutes: x.minutes + (m.durationMs ?? 0) / 60_000, tokens: x.tokens + (m.tokens ?? 0), costUsd: x.costUsd + (m.costUsd ?? 0) });
  }
  const reachedChecks = tickets.filter((t) => eventsOf.get(t.id)?.some((e) => e.step === 'in-review'));
  if (reachedChecks.length) totals.firstPassRate = Math.round((100 * reachedChecks.filter((t) => t.budget.fixRounds === 0).length) / reachedChecks.length);
  totals.costUsd = cents(totals.costUsd);

  return {
    generatedAt: now.toISOString(),
    sync: { at: meta.synced_at ?? null, error: meta.sync_error || null },
    project: p
      ? {
          name: p.name,
          tracker: p.tracker,
          board: p.tracker === 'linear' ? `Linear ${p.board.team ?? ''}` : `Jira ${p.board.site ?? ''} ${p.board.project ?? ''}`,
          repos: p.repos.map((r) => ({ name: r.name, url: r.url.replace(/\.git$/, ''), role: r.role })),
        }
      : null,
    stages,
    tickets,
    tree: ticketTree(tickets.filter((t) => t.state !== 'done')),
    attention: {
      waiting: tickets.filter((t) => t.state === 'waiting').map((t) => t.id),
      failed: tickets.filter((t) => t.state === 'blocked' || t.state === 'failed').map((t) => t.id),
      stale: tickets.filter((t) => t.stale && t.state !== 'blocked' && t.state !== 'failed').map((t) => t.id),
    },
    usage: {
      totals,
      byDay: Array.from({ length: USAGE_DAYS }, (_, i) => day(new Date(now.getTime() - (USAGE_DAYS - 1 - i) * 86_400_000).toISOString())).map((d) => {
        const x = byDay.get(d) ?? { day: d, input: 0, output: 0, costUsd: 0 };
        return { ...x, costUsd: cents(x.costUsd) };
      }),
      byModel: [...byModel.values()].map((m) => ({ ...m, costUsd: cents(m.costUsd) })).sort((a, b) => b.input + b.output - (a.input + a.output)),
      byStep: [...byStep.values()].map((x) => ({ ...x, minutes: Math.round(x.minutes), costUsd: cents(x.costUsd) })).sort((a, b) => b.tokens - a.tokens),
    },
    feed: events.slice(-40).reverse(),
  };
}
