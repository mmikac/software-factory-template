// What the Factory UI shows, built from the factory's own files (read-only).
// Never reads .env or keys; ticket text in the result is untrusted: the client escapes it.
//
//   .factory/events.jsonl      /pick's progress log (scripts/factory/events.ts): the floor
//   .factory/metrics.jsonl     tokens, turns, cost and per-model usage per run (budget.ts)
//   .factory/agents.jsonl      subagent start/stop (agent-log hook): agent utilisation
//   .factory/budget/<ID>.json  fix rounds, tokens, circuit breaker per ticket
//   .factory/evidence/<ID>/    security.md, compliance.md
//   workspace/.worktrees       ticket worktrees (repos, branch)
//   project.yaml               the project: board, repos, keys

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { getPath, loadConfig } from '../../../scripts/factory/config.ts';
import { readEvents, type FactoryEvent, type Step } from '../../../scripts/factory/events.ts';
import { hasProject, readProject, ticketKey, type Project } from '../../../scripts/factory/project.ts';
import { listWorktrees } from '../../../scripts/factory/workspace.ts';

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
  { id: 'intake', label: 'Intake', kind: 'stage', who: 'triage · haiku', steps: ['triage'] },
  { id: 'planning', label: 'Planning', kind: 'stage', who: 'advisor · opus', steps: ['questions', 'plan'] },
  { id: 'approve', label: 'You approve', kind: 'booth', who: 'you · chat + tracker', steps: ['needs-input', 'plan-review'] },
  { id: 'build', label: 'Build', kind: 'stage', who: 'coder · sonnet', steps: ['tests', 'code', 'checks'] },
  { id: 'quality', label: 'Quality', kind: 'stage', who: 'reviewer + compliance · opus', steps: ['review', 'compliance'] },
  { id: 'ship', label: 'Ship', kind: 'stage', who: 'coder · sonnet', steps: ['pr', 'ci'] },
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
  state: 'working' | 'waiting' | 'blocked' | 'failed' | 'done' | 'idle';
  updatedAt: string | null;
  stale: boolean;
  repos: { name: string; branch: string | null; pr: string | null }[];
  budget: { tokens: number; maxTokens: number; fixRounds: number; maxFixRounds: number; blocked: boolean; reason: string | null; costUsd: number };
  events: FactoryEvent[];
  evidence: { security: string | null; compliance: string | null };
}

export interface UsageView {
  totals: { runs: number; input: number; output: number; cacheRead: number; cacheWrite: number; costUsd: number; firstPassRate: number | null };
  byDay: { day: string; input: number; output: number; costUsd: number }[];
  byModel: { model: string; input: number; output: number; costUsd: number }[];
  byAgent: { agent: string; runs: number; minutes: number }[];
}

export interface State {
  generatedAt: string;
  project: { name: string; tracker: string; board: string; repos: { name: string; url: string; role: string }[] } | null;
  stages: (Stage & { count: number; active: boolean; failed: boolean })[];
  tickets: TicketView[];
  attention: { waiting: string[]; failed: string[]; stale: string[] };
  usage: UsageView;
  feed: FactoryEvent[];
}

function jsonl<T>(file: string): T[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .flatMap((l) => {
      try {
        return [JSON.parse(l) as T];
      } catch {
        return [];
      }
    });
}

function readText(file: string): string | null {
  return existsSync(file) ? readFileSync(file, 'utf8').slice(0, 20_000) : null;
}

const HTTP = /^https?:\/\//;
const safeUrl = (u: string | undefined | null): string | null => (u && HTTP.test(u) ? u : null);

interface MetricsLine {
  ticket: string;
  at: string;
  step?: string;
  tokens?: number;
  result?: string;
  costUsd?: number | null;
  fixRounds?: number;
  models?: Record<string, { input: number; output: number; cacheWrite: number; cacheRead: number; costUsd: number | null }>;
}

interface AgentLine {
  at: string;
  event: string;
  agent_type: string | null;
  agent_id: string | null;
  ticket: string | null;
}

interface BudgetFile {
  fixRounds: number;
  tokens: number;
  blocked: boolean;
  blockedReason: string | null;
}

function stageOf(step: Step | null): StageId | null {
  return STAGES.find((s) => step && s.steps.includes(step))?.id ?? null;
}

function stateOf(step: Step | null, blocked: boolean, stale: boolean): TicketView['state'] {
  if (blocked || step === 'blocked') return 'blocked';
  if (step === 'error') return 'failed';
  if (step === 'merged') return 'done';
  if (step === 'needs-input' || step === 'plan-review' || step === 'in-review') return 'waiting';
  return stale || !step ? 'idle' : 'working';
}

export function collect(hub: string, now = new Date()): State {
  const p: Project | undefined = hasProject(hub) ? readProject(hub) : undefined;
  const cfg = loadConfig(hub);
  const maxTokens = Number(getPath(cfg, 'budgets.max_tokens_per_ticket') ?? 2_000_000);
  const maxFixRounds = Number(getPath(cfg, 'budgets.max_fix_rounds') ?? 3);
  const factory = path.join(hub, '.factory');
  // Only this board's tickets: the logs may hold others (e.g. a ticket typed by mistake).
  const inProject = (ticket: string | null | undefined): boolean => !!p && !!ticket && (!p.keys.length || p.keys.includes(ticketKey(ticket) ?? ''));

  const events = readEvents(hub)
    .filter((e) => inProject(e.ticket))
    .sort((a, b) => a.at.localeCompare(b.at));
  const metrics = jsonl<MetricsLine>(path.join(factory, 'metrics.jsonl')).filter((m) => inProject(m.ticket));
  const agents = jsonl<AgentLine>(path.join(factory, 'agents.jsonl')).filter((a) => inProject(a.ticket));
  const trees = p ? listWorktrees(hub) : [];
  const budgetDir = path.join(factory, 'budget');
  const budgetIds = existsSync(budgetDir) ? readdirSync(budgetDir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)) : [];

  const ids = new Set<string>([...events.map((e) => e.ticket), ...trees.map((t) => t.ticket), ...budgetIds.filter((b) => inProject(b)), ...metrics.map((m) => m.ticket)]);
  const tickets: TicketView[] = [...ids].map((id) => {
    const evs = events.filter((e) => e.ticket === id);
    const last = evs[evs.length - 1];
    const title = [...evs].reverse().find((e) => e.title)?.title ?? null;
    const url = safeUrl([...evs].reverse().find((e) => e.url)?.url);
    const prs: Record<string, string> = Object.assign({}, ...evs.map((e) => e.prs ?? {}));
    const ticketFile = trees.find((t) => t.ticket === id) ? path.join(path.dirname(trees.find((t) => t.ticket === id)!.dir), 'ticket.json') : null;
    const branch = ticketFile && existsSync(ticketFile) ? ((JSON.parse(readFileSync(ticketFile, 'utf8')) as { branch?: string }).branch ?? null) : null;
    const repoNames = new Set([...trees.filter((t) => t.ticket === id).map((t) => t.repo), ...Object.keys(prs)]);
    const b: BudgetFile | null = existsSync(path.join(budgetDir, `${id}.json`)) ? (JSON.parse(readFileSync(path.join(budgetDir, `${id}.json`), 'utf8')) as BudgetFile) : null;
    const runs = metrics.filter((m) => m.ticket === id);
    const cost = runs.reduce((s, m) => s + (m.costUsd ?? 0), 0);
    const updatedAt = [last?.at, ...metrics.filter((m) => m.ticket === id).map((m) => m.at)].filter(Boolean).sort().pop() ?? null;
    const step = last?.step ?? null;
    const stale = !!updatedAt && step !== 'merged' && now.getTime() - Date.parse(updatedAt) > STALE_HOURS * 3_600_000;
    return {
      id,
      title,
      url,
      step,
      stage: stageOf(step),
      state: stateOf(step, b?.blocked ?? false, stale),
      updatedAt,
      stale,
      repos: [...repoNames].sort().map((name) => ({ name, branch, pr: safeUrl(prs[name]) })),
      budget: { tokens: b?.tokens ?? runs.reduce((s, m) => s + (m.tokens ?? 0), 0), maxTokens, fixRounds: b?.fixRounds ?? 0, maxFixRounds, blocked: b?.blocked ?? false, reason: b?.blockedReason ?? null, costUsd: Math.round(cost * 100) / 100 },
      events: evs.slice(-30),
      evidence: { security: readText(path.join(factory, 'evidence', id, 'security.md')), compliance: readText(path.join(factory, 'evidence', id, 'compliance.md')) },
    };
  });
  tickets.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));

  const stages = STAGES.map((s) => {
    const here = tickets.filter((t) => t.stage === s.id && t.state !== 'blocked' && t.state !== 'failed');
    return { ...s, count: here.length, active: here.some((t) => t.state === 'working'), failed: tickets.some((t) => t.stage === s.id && (t.state === 'blocked' || t.state === 'failed')) };
  });

  // Usage
  const day = (iso: string) => iso.slice(0, 10);
  const byDay = new Map<string, { day: string; input: number; output: number; costUsd: number }>();
  const byModel = new Map<string, { model: string; input: number; output: number; costUsd: number }>();
  const totals = { runs: metrics.length, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0, firstPassRate: null as number | null };
  for (const m of metrics) {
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
  }
  const reachedChecks = tickets.filter((t) => t.events.some((e) => e.step === 'review'));
  if (reachedChecks.length) totals.firstPassRate = Math.round((100 * reachedChecks.filter((t) => t.budget.fixRounds === 0).length) / reachedChecks.length);
  totals.costUsd = Math.round(totals.costUsd * 100) / 100;

  const started = new Map<string, number>();
  const byAgent = new Map<string, { agent: string; runs: number; minutes: number }>();
  for (const a of agents) {
    const name = a.agent_type ?? 'unknown';
    const x = byAgent.get(name) ?? { agent: name, runs: 0, minutes: 0 };
    if (a.event === 'SubagentStart') {
      x.runs++;
      if (a.agent_id) started.set(a.agent_id, Date.parse(a.at));
    } else if (a.event === 'SubagentStop' && a.agent_id && started.has(a.agent_id)) {
      x.minutes += (Date.parse(a.at) - started.get(a.agent_id)!) / 60_000;
      started.delete(a.agent_id);
    }
    byAgent.set(name, x);
  }

  return {
    generatedAt: now.toISOString(),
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
    attention: {
      waiting: tickets.filter((t) => t.state === 'waiting').map((t) => t.id),
      failed: tickets.filter((t) => t.state === 'blocked' || t.state === 'failed').map((t) => t.id),
      stale: tickets.filter((t) => t.stale && t.state !== 'blocked' && t.state !== 'failed').map((t) => t.id),
    },
    usage: {
      totals,
      byDay: Array.from({ length: USAGE_DAYS }, (_, i) => day(new Date(now.getTime() - (USAGE_DAYS - 1 - i) * 86_400_000).toISOString())).map((d) => {
        const x = byDay.get(d) ?? { day: d, input: 0, output: 0, costUsd: 0 };
        return { ...x, costUsd: Math.round(x.costUsd * 100) / 100 };
      }),
      byModel: [...byModel.values()].map((m) => ({ ...m, costUsd: Math.round(m.costUsd * 100) / 100 })).sort((a, b) => b.input + b.output - (a.input + a.output)),
      byAgent: [...byAgent.values()].map((a) => ({ ...a, minutes: Math.round(a.minutes) })).sort((a, b) => b.runs - a.runs),
    },
    feed: events.slice(-40).reverse(),
  };
}
