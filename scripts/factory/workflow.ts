#!/usr/bin/env node
// Takes one ticket through its next step (spec section 10, docs/adr/0013). make pick [T=<ID>]
//
// Code does everything that has one right answer: reading and updating the ticket, locks,
// worktrees, checks, scans, pushing, PRs, waiting for CI. Models do what needs judgement:
//   advisor     understands the ticket and the code; asks, plans or splits
//   coder       writes the tests and the code
//   reviewer    checks the change against the plan
//   compliance  checks sensitive changes against the project's standards
//
//   Todo / answered questions   -> plan it         -> Plan review (a human approves)
//   Ready for dev / In progress -> build and check -> In review   (a human merges)
//   In review                   -> address requested changes, or note that it was merged
//
// Every finished step is a checkpoint, so running it again continues where it stopped.

import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BREAKER_EXIT, createStore, loadBudgets, run as budget } from './budget.ts';
import { openNote, openThread, readThread, writeThread } from './chat.ts';
import { AgentError, BudgetError, createAgent, type Agent } from './claude.ts';
import { getPath, isOn, loadConfig } from './config.ts';
import { contextPack, impact } from './context.ts';
import { readEvents, recordEvent, type FactoryEvent } from './events.ts';
import { createPr, failureLog, findPr, prStatus, reviewFeedback, updatePr } from './github.ts';
import { buildGraph, buildTicketGraph, graphFor, readGraph, ticketGraphFile, type Exec } from './graph.ts';
import { workspaceRoot } from './paths.ts';
import { readProfile } from './profile.ts';
import { createProgress, reportTo, silent, watchExec, watchShell, withProgress, type Progress } from './progress.ts';
import { checkTicket, readProject, type Project } from './project.ts';
import * as prompt from './prompts.ts';
import { saveEvidence, securityCheck, toMarkdown } from './security.ts';
import { clearCheckpoints, getCheckpoint, lock, openStore, setCheckpoint, unlock } from './store.ts';
import type { FactoryStatus, Ticket, TicketDetail, TrackerAdapter } from './tracker/adapter.ts';
import { openTracker } from './tracker/index.ts';
import { branchFor, createWorktrees, realExec, realShell, removeWorktrees, runChecks, updateClone, type Shell } from './workspace.ts';

export interface Deps {
  tracker: TrackerAdapter;
  agent: Agent;
  exec: Exec;
  shell: Shell;
  progress: Progress;
  sleep: (ms: number) => Promise<void>;
}

export interface Outcome {
  ticket: string;
  /** waiting: a human is next. done: merged. blocked: the circuit breaker. nothing: no eligible ticket. */
  state: 'waiting' | 'done' | 'blocked' | 'nothing';
  message: string;
}

/** Ends every factory comment, so the factory never takes its own words for a human's. */
export const SIGNATURE = '_Posted by the factory._';
const LOCKFILES = ['pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'bun.lock', 'go.sum', 'Cargo.lock', 'poetry.lock', 'uv.lock', 'composer.lock', 'Gemfile.lock'];
const SENSITIVE = /(^|[/_.-])(auth|authn|authz|oauth|login|session|password|permission|role|guard|policy|policies|token|secret|crypto|payment|billing|invoice|webhook|upload|migration|migrations|metadata|personal|profile|user|users|patient)s?([/_.-]|$)|\.sql$|^\.github\/workflows\/|(^|\/)(Dockerfile|package\.json|go\.mod|Cargo\.toml|pyproject\.toml|requirements[^/]*\.txt)$/i;
const POLL_MS = 30_000;
/** The steps people wait for, in words; building a ticket has six of them. */
const BUILD_STEPS = 6;
const WAITING_FOR: Partial<Record<FactoryEvent['step'], { label: string; n?: number }>> = {
  triage: { label: 'reading the ticket' },
  plan: { label: 'planning (advisor)' },
  code: { label: 'writing tests and code (coder)', n: 1 },
  checks: { label: 'running the checks', n: 2 },
  review: { label: 'reviewing (reviewer)', n: 3 },
  compliance: { label: 'checking compliance', n: 4 },
  pr: { label: 'opening the PRs', n: 5 },
  ci: { label: 'waiting for CI', n: 6 },
};

const STATUS_HINT = 'If your board has other names for these statuses, map them in project.yaml, e.g. settings: { statuses: { todo: To Do } } (SETUP.md section 3)';

/** A reason to end the run that is not a failure: something a human does or decides. */
class Stop extends Error {}

function repoInfos(factory: string, project: Project, names = project.repos.map((r) => r.name), dir?: string): prompt.RepoInfo[] {
  return project.repos
    .filter((r) => names.includes(r.name))
    .map((r) => {
      const { profile: p } = readProfile(factory, r.name);
      return { name: r.name, role: r.role, branch: r.default_branch ?? 'main', check: p?.approved ? p.check : [], ciOnly: p?.ci_only ?? [], conventions: p?.conventions ?? [], sensitive: p?.sensitive_paths ?? [], skills: p?.skills ?? [], approved: !!p?.approved, ...(dir && { dir: path.join(dir, r.name) }) };
    });
}

/** Ticket, repos and the code that matters, for the advisor (planning and the UI's chat). */
export function ticketBackground(factory: string, t: TicketDetail): string {
  const project = readProject(factory);
  const file = graphFor(factory, t.id);
  return prompt.background(t, repoInfos(factory, project), project.compliance, project.storage, file ? contextPack(readGraph(file), prompt.ticketText(t)) : '');
}

interface Diff {
  repo: prompt.RepoInfo & { dir: string };
  diff: string;
  stat: string;
  files: string[];
}

export class Workflow {
  private readonly factory: string;
  private readonly d: Deps;
  private readonly project: Project;
  private readonly config: Record<string, unknown>;

  constructor(factory: string, deps: Deps) {
    this.factory = factory;
    this.d = deps;
    this.project = readProject(factory);
    this.config = loadConfig(factory) as Record<string, unknown>;
  }

  private setting<T>(key: string, fallback: T): T {
    return (getPath(this.config, key) as T | undefined) ?? fallback;
  }

  // ---- Which ticket ----------------------------------------------------------------------

  /** The tickets the factory can move on its own: started work first, then by priority. */
  candidates(tickets: Ticket[]): Ticket[] {
    const free = tickets.filter((t) => !t.labels.includes(this.setting('lock_label', 'claude-working')) && !t.labels.includes(this.setting('blocked_label', 'claude-blocked')));
    return [
      ...free.filter((t) => t.status === 'ready_for_dev' && this.mayCode(t)),
      ...free.filter((t) => t.status === 'needs_input' && readThread(this.factory, t.id)?.status === 'resolved'),
      ...free.filter((t) => t.status === 'todo' && t.scope === 'active'),
      ...free.filter((t) => t.status === 'todo' && t.scope !== 'active'),
    ];
  }

  /** The next ticket. People use Ready for dev for their own work too, so there it must have a plan. */
  private async next(tickets: Ticket[]): Promise<TicketDetail | undefined> {
    for (const c of this.candidates(tickets)) {
      const t = await this.d.tracker.getTicket(c.id);
      if (c.status !== 'ready_for_dev' || prompt.hasPlan(t.description)) return t;
      this.d.progress.log(`${t.id}: skipped, it is in ${t.statusName} without a plan. Move it to ${this.status('todo')} to have it planned`);
    }
    return undefined;
  }

  /** Why nothing was picked: usually a board whose statuses have other names. */
  private nothing(tickets: Ticket[]): string {
    const label = this.setting('label', '');
    const which = `assigned to you on this board${label && ` with the label '${label}'`}`;
    if (!tickets.length) return `no open ticket is ${which}`;
    const shown = tickets.slice(0, 10).map((t) => `${t.id} (${t.statusName})`).join(', ');
    const unknown = tickets.some((t) => !t.status);
    return `none of the ${tickets.length} open tickets ${which} can move now: ${shown}${tickets.length > 10 ? ', ...' : ''}. New work starts in ${this.status('todo')}, approved plans in ${this.status('ready_for_dev')}${unknown ? `. ${STATUS_HINT}` : ''}`;
  }

  private mayCode(t: Ticket): boolean {
    return t.scope === 'active' || !this.setting('scope.code_only_in_active_sprint', true);
  }

  async pick(wanted?: string): Promise<Outcome> {
    if (wanted) checkTicket(this.project, wanted.toUpperCase());
    const listed = wanted ? [] : await this.d.tracker.listTickets();
    const t = wanted ? await this.d.tracker.getTicket(wanted.toUpperCase()) : await this.next(listed);
    if (!t) return { ticket: '', state: 'nothing', message: this.nothing(listed) };
    const { id } = t;
    const [label, lockLabel, blockedLabel] = [this.setting('label', ''), this.setting('lock_label', 'claude-working'), this.setting('blocked_label', 'claude-blocked')];
    // Work in progress may be handed to a reviewer; only new work must be yours.
    if (!t.mine && !readEvents(this.factory).some((e) => e.ticket === id)) throw new Stop(`${id} is not assigned to you. Assign it to yourself on the board first`);
    if (label && !t.labels.includes(label)) throw new Stop(`${id} does not have the '${label}' label`);
    if (t.labels.includes(blockedLabel)) throw new Stop(`${id} is blocked. Decide what to do, then: make budget-reset T=${id}, remove the '${blockedLabel}' label, and move it to Todo (new plan) or Ready for dev (same plan)`);
    const taken = lock(this.factory, id);
    if (taken === 'busy') throw new Stop(`${id} is already being worked on in this factory`);
    try {
      if (taken === 'taken' && t.labels.includes(lockLabel)) throw new Stop(`${id} has the '${lockLabel}' label: another factory is working on it. If none is, remove the label`);
      const open = budget(['check', id], this.budgetCtx());
      if (open.code === BREAKER_EXIT) throw new BudgetError(open.out);
      await this.d.tracker.addLabel(id, lockLabel);
      try {
        return await this.step(t);
      } catch (e) {
        if (e instanceof BudgetError) return await this.block(t, e.message);
        if (!(e instanceof Stop)) this.event(t, 'error', { note: (e as Error).message });
        throw e;
      } finally {
        await this.d.tracker.removeLabel(id, lockLabel);
      }
    } finally {
      unlock(this.factory, id);
    }
  }

  private step(t: TicketDetail): Promise<Outcome> {
    switch (t.status) {
      case 'todo':
        return this.refine(t);
      case 'needs_input': {
        if (readThread(this.factory, t.id)?.status === 'open') throw new Stop(`${t.id} has open questions: answer them in the Factory UI (make ui)`);
        return this.refine(t);
      }
      case 'plan_review':
        throw new Stop(`${t.id}'s plan waits for you: move it to ${this.status('ready_for_dev')} to approve it, or comment what to change and move it to ${this.status('todo')}`);
      case 'ready_for_dev':
      case 'in_progress':
        return this.execute(t);
      case 'in_review':
        return this.afterReview(t);
      default:
        throw new Stop(`${t.id} is '${t.statusName}': nothing for the factory to do${t.status ? '' : `. ${STATUS_HINT}`}`);
    }
  }

  // ---- Plan it -----------------------------------------------------------------------------

  private async refine(t: TicketDetail): Promise<Outcome> {
    this.event(t, 'triage');
    // None written: the advisor drafts them, and they are approved with the plan.
    const acs = prompt.ownCriteria(t.description);
    this.event(t, 'plan');
    this.refreshCode();
    const bg = ticketBackground(this.factory, t);
    const thread = readThread(this.factory, t.id);
    const ask = prompt.advisorPrompt(bg, acs, thread?.status === 'resolved' ? thread.summary : undefined);
    const { repos } = this.project;
    const first = await this.d.agent({ ticket: t.id, step: 'plan', agent: 'advisor', prompt: ask, schema: prompt.ADVICE_SCHEMA });
    let a = first.data as prompt.Advice;
    let problems = prompt.adviceProblems(a, acs, repos);
    if (problems.length) {
      const again = await this.d.agent({ ticket: t.id, step: 'plan', agent: 'advisor', resume: first.sessionId, schema: prompt.ADVICE_SCHEMA, prompt: `Your answer can't be used:\n${problems.map((p) => `- ${p}`).join('\n')}\nReturn the whole corrected answer.${first.sessionId ? '' : `\n\n${ask}`}` });
      a = again.data as prompt.Advice;
      problems = prompt.adviceProblems(a, acs, repos);
      if (problems.length) throw new Error(`the advisor's answer can't be used: ${problems.join('; ')}`);
    }

    if (a.result === 'questions') {
      const opened = openThread(this.factory, t.id, a.questions ?? [], { title: t.title, url: t.url });
      this.event(t, 'questions');
      await this.comment(t, openNote(opened));
      return this.wait(t, 'needs_input', 'needs-input', `${opened.questions.length} open questions: answer them in the Factory UI (make ui)`);
    }

    if (a.result === 'split') {
      // Each created sub-ticket is a checkpoint: a retry never creates it twice.
      const ids: string[] = [];
      for (const s of a.split ?? []) {
        const key = `split:${prompt.hash(s.title)}`;
        const id = getCheckpoint(this.factory, t.id, key) ?? (await this.d.tracker.createSubTicket(t.id, s));
        setCheckpoint(this.factory, t.id, key, id);
        ids.push(id);
      }
      await this.comment(t, `**Factory: too big for one reviewable PR, so I split it**\n\n${ids.map((id, i) => `- ${id}: ${a.split?.[i].title}`).join('\n')}\n\nCheck the sub-tickets; each one is planned on its own.`);
      return this.wait(t, 'needs_input', 'needs-input', `split into ${ids.join(', ')}: check them`);
    }

    const sections = prompt.planSections(a, acs);
    await this.d.tracker.writePlan(t.id, sections);
    // Read it back: the approval is for the plan as the tracker stores it.
    const plan = prompt.readPlan((await this.d.tracker.getTicket(t.id)).description, repos);
    if (plan.destructive) {
      await this.comment(t, `**Factory: this plan has a destructive migration**\n\nIt can lose data, so moving the ticket to ${this.status('ready_for_dev')} is not enough. If you agree with it, also comment exactly:\n\n\`${this.approval(plan)}\`\n\nA changed plan needs a new approval.`);
    }
    if (thread?.status === 'resolved') writeThread(this.factory, { ...thread, status: 'done' });
    clearCheckpoints(this.factory, t.id);
    return this.wait(t, 'plan_review', 'plan-review', `the plan is on the ticket${acs.length ? '' : ', with acceptance criteria the factory drafted'}: move it to ${this.status('ready_for_dev')} to approve ${acs.length ? 'it' : 'both'}`);
  }

  private approval(plan: prompt.ApprovedPlan): string {
    return `approve destructive migration ${plan.hash}`;
  }

  /** The advisor plans on the newest code. Building the graph brings the clones up to date too. */
  private refreshCode(): void {
    if (isOn(this.factory, 'graph')) return this.refreshGraph();
    for (const r of this.project.repos) {
      const dir = path.join(workspaceRoot(this.factory), r.name);
      const problem = existsSync(path.join(dir, '.git')) ? updateClone(dir, r.default_branch ?? 'main', this.d.exec).problem : 'no clone: run make init-clone';
      if (problem) this.d.progress.log(`${r.name}: ${problem}`);
    }
  }

  /** The graph saves tokens but nothing depends on it: a problem with it is a warning. */
  private refreshGraph(ticket?: string): void {
    if (!isOn(this.factory, 'graph')) return;
    try {
      if (ticket) buildTicketGraph(this.factory, ticket, this.d.exec);
      else for (const s of buildGraph(this.factory, { exec: this.d.exec }).skipped) this.d.progress.log(`graph: ${s}`);
    } catch (e) {
      this.d.progress.log(`graph: ${(e as Error).message} (agents search the code instead)`);
    }
  }

  // ---- Build it ----------------------------------------------------------------------------

  private async execute(t: TicketDetail, feedback?: prompt.Problem): Promise<Outcome> {
    if (!this.mayCode(t)) throw new Stop(`${t.id} is not in the active sprint/cycle, and this factory only codes tickets that are (scope.code_only_in_active_sprint)`);
    const plan = prompt.readPlan(t.description, this.project.repos);
    if (plan.destructive && !t.comments.some((c) => !c.body.includes(SIGNATURE) && c.body.replace(/[`*]/g, '').trim().toLowerCase() === this.approval(plan))) {
      await this.d.tracker.setStatus(t.id, 'plan_review');
      throw new Stop(`${t.id} has a destructive migration that nobody approved. Comment on the ticket: ${this.approval(plan)}  then move it to ${this.status('ready_for_dev')} again`);
    }
    const unapproved = repoInfos(this.factory, this.project, plan.repos).filter((r) => !r.approved).map((r) => r.name);
    if (unapproved.length && isOn(this.factory, 'scan')) throw new Stop(`no approved profile for ${unapproved.join(', ')}: run make scan R=${unapproved.join(',')}, then review and merge the profiles PR`);

    // Another plan means other work: forget what was done for the old one.
    if (getCheckpoint(this.factory, t.id, 'plan') !== plan.hash) {
      clearCheckpoints(this.factory, t.id);
      setCheckpoint(this.factory, t.id, 'plan', plan.hash);
    }
    await this.d.tracker.setStatus(t.id, 'in_progress');
    this.event(t, 'code');
    const trees = createWorktrees(this.factory, t.id, plan.repos, this.d.exec, this.d.shell, t);
    for (const w of trees.setupWarnings) this.d.progress.log(w);
    const work: prompt.Work = { ticket: t.id, title: t.title, acs: prompt.criteria(t.description), plan, repos: repoInfos(this.factory, this.project, plan.repos, trees.dir), compliance: this.project.compliance, storage: this.project.storage };

    if (!getCheckpoint(this.factory, t.id, 'coded')) {
      if (!graphFor(this.factory, t.id)) this.refreshGraph();
      const file = graphFor(this.factory, t.id);
      const pack = file ? contextPack(readGraph(file), `${plan.plan}\n${plan.testCases}`) : '';
      await this.code(t, prompt.coderPrompt(work, pack, trees.setupWarnings), work);
      setCheckpoint(this.factory, t.id, 'coded', 'yes');
    }
    if (feedback) await this.code(t, prompt.fixPrompt(feedback), work);
    for (;;) {
      const problem = (await this.verify(t, work)) ?? (await this.ship(t, work));
      if (!problem) break;
      if ('state' in problem) return problem;
      this.d.progress.log(`${problem.step}: ${problem.summary}`);
      const round = budget(['fix-round', t.id, '--reason', `${problem.step}: ${problem.summary}`.slice(0, 200)], this.budgetCtx());
      if (round.code === BREAKER_EXIT) return this.block(t, round.out, problem);
      this.event(t, 'code', { note: `fixing: ${problem.summary}` });
      await this.code(t, prompt.fixPrompt(problem), work);
    }
    const prs = this.prs(t.id);
    await this.comment(t, `**Factory: ready for your review**\n\n${work.repos.map((r) => `- ${r.name}: ${prs[r.name]} (${this.verified(t.id, r)})`).join('\n')}\n\nThe factory's review passed. Merge them when you agree.`);
    this.event(t, 'in-review', { prs });
    await this.d.tracker.setStatus(t.id, 'in_review');
    return { ticket: t.id, state: 'waiting', message: `ready for review: ${Object.values(prs).join(' ')}` };
  }

  /** One coder run in the ticket's session: it keeps what it already read, so fixes are cheap. */
  private async code(t: TicketDetail, text: string, work: prompt.Work): Promise<void> {
    // The approved profiles' own commands, so the coder can run the tests it writes.
    const allow = [...new Set(work.repos.flatMap((r) => r.check))].filter((c) => !/[,()]/.test(c)).map((c) => `Bash(${c}:*)`);
    const base = { ticket: t.id, step: 'code', agent: 'coder' as const, allow };
    const known = getCheckpoint(this.factory, t.id, 'coder');
    if (known) {
      try {
        await this.d.agent({ ...base, prompt: getCheckpoint(this.factory, t.id, 'coded') ? text : 'You were interrupted. Look at the worktrees and their commits, then finish the task.', resume: known });
        return;
      } catch (e) {
        if (!(e instanceof AgentError) || e.sessionId) throw e;
        this.d.progress.log('the coder\'s session is gone; starting a new one');
      }
      if (getCheckpoint(this.factory, t.id, 'coded')) text = `${prompt.coderPrompt(work, '', [])}\n\nThe plan is already implemented in the worktrees. ${text}`;
    }
    const sessionId = randomUUID();
    setCheckpoint(this.factory, t.id, 'coder', sessionId);
    await this.d.agent({ ...base, prompt: text, sessionId });
  }

  private git(dir: string, ...args: string[]): string {
    const r = this.d.exec('git', args, dir);
    if (r.status !== 0) throw new Error(`git ${args[0]} in ${path.basename(dir)} failed: ${r.out.slice(-500)}`);
    return r.out;
  }

  /** Everything that must hold before a PR, cheapest first. The first problem goes to the coder. */
  private async verify(t: TicketDetail, w: prompt.Work): Promise<prompt.Problem | Outcome | undefined> {
    const repos = w.repos as Diff['repo'][];
    const branch = branchFor(this.factory, t.id, t);
    this.event(t, 'checks');
    for (const r of repos) {
      const on = this.git(r.dir, 'rev-parse', '--abbrev-ref', 'HEAD');
      if (on !== branch) throw new Error(`${r.dir} is on ${on}, expected ${branch}`);
      const dirty = this.git(r.dir, 'status', '--porcelain');
      if (dirty) return { step: 'checks', summary: `uncommitted changes in ${r.name}`, detail: `Commit what belongs to the ticket and remove the rest:\n${dirty.slice(0, 3000)}` };
      const conflict = this.updateFromBase(r, branch);
      if (conflict) return conflict;
      if (this.git(r.dir, 'rev-list', '--count', `origin/${r.branch}..HEAD`) === '0') return { step: 'checks', summary: `nothing was changed in ${r.name}`, detail: `The plan changes ${r.name}, but its branch has no commits.` };
    }

    const diffs = repos.map((r) => this.diff(r));
    const added = diffs.map((d) => d.diff.split('\n').filter((l) => l.startsWith('+')).join('\n')).join('\n');
    const missing = w.plan.testIds.filter((id) => !new RegExp(`\\b${id}\\b`).test(added));
    if (missing.length) return { step: 'checks', summary: `no test for ${missing.join(', ')}`, detail: `These approved test cases have no test with their id in its name: ${missing.join(', ')}.` };

    const state = prompt.hash(repos.map((r) => this.git(r.dir, 'rev-parse', 'HEAD^{tree}')).join() + w.plan.hash);
    if (getCheckpoint(this.factory, t.id, 'checked') !== state) {
      const c = runChecks(this.factory, t.id, this.d.exec, this.d.shell);
      if (!c.ok) return { step: 'checks', summary: 'the repo checks fail', detail: c.report.filter((l) => l.startsWith('FAIL')).join('\n').slice(-12_000) };
      setCheckpoint(this.factory, t.id, 'checked', state);
    }
    const scan = securityCheck(this.factory, t.id, this.d.exec);
    const evidence = saveEvidence(this.factory, scan);
    if (scan.blocked) return { step: 'security', summary: 'the security checks block it', detail: toMarkdown(scan) };

    // Models only look at a change once: the same change is never reviewed twice.
    const change = prompt.hash(diffs.map((d) => d.diff.replace(/^index .*$/gm, '').replace(/^@@.*$/gm, '@@')).join('\n') + w.plan.hash);
    if (getCheckpoint(this.factory, t.id, 'reviewed') === change) return undefined;
    this.refreshGraph(t.id);
    const review = await this.review(t, w, diffs);
    const uncovered = review.coverage.filter((c) => !c.covered).map((c) => `${c.criterion} is not covered: ${c.by}`);
    if (review.verdict !== 'approve' || review.blocking.length || uncovered.length) {
      return { step: 'review', summary: `the reviewer asks for changes (${review.blocking.length + uncovered.length})`, detail: [...review.blocking.map((b) => `- ${b.file}: ${b.problem} Fix: ${b.fix}`), ...uncovered.map((u) => `- ${u}`), ...(review.blocking.length + uncovered.length ? [] : review.notes)].join('\n') };
    }

    const why = this.needsCompliance(w, diffs, review, scan.repos.some((r) => r.findings.length > 0));
    let text: string;
    if (why.length) {
      this.event(t, 'compliance');
      const asked = `compliance-asked:${change}`;
      const wasAsked = !!getCheckpoint(this.factory, t.id, asked);
      if (wasAsked) why.push(`a person decided the open points; their latest comments:\n${prompt.untrusted('ticket', t.comments.filter((x) => !x.body.includes(SIGNATURE)).slice(-3).map((x) => `${x.author}: ${x.body}`).join('\n\n'))}`);
      const c = (await this.d.agent({ ticket: t.id, step: 'compliance', agent: 'compliance', prompt: prompt.compliancePrompt(w, diffs, toMarkdown(scan), why), schema: prompt.COMPLIANCE_SCHEMA })).data as prompt.ComplianceResult;
      if (c.verdict === 'fail' || c.blocking.length) return { step: 'compliance', summary: `compliance findings (${c.blocking.length})`, detail: c.blocking.map((b) => `- ${b.file}: ${b.problem} Fix: ${b.fix}`).join('\n') || c.evidence };
      if (c.verdict === 'needs-human') {
        if (!wasAsked) {
          await this.comment(t, `**Factory: a person must decide this before the PR**\n\n${c.for_human.map((q) => `- ${q}`).join('\n')}\n\nWhen it is decided, write the decision here and move the ticket to ${this.status('ready_for_dev')}.`);
          setCheckpoint(this.factory, t.id, asked, 'yes');
          return this.wait(t, 'needs_input', 'needs-input', `a compliance decision is needed: ${c.for_human.join('; ')}`);
        }
        // Back in Ready for dev after being asked: the human decided. It stays in the evidence.
        c.evidence += `\n\n**Decided by a human on the ticket:** ${c.for_human.join('; ')}`;
      }
      text = c.evidence;
    } else {
      text = `**Standards:** ${['OWASP secure coding', ...w.compliance].join(', ')}\n\nThe change touches no sensitive path, dependency, migration or access rule, the security checks found nothing and the reviewer saw nothing sensitive, so no separate compliance review was run.`;
    }
    writeFileSync(path.join(evidence, 'compliance.md'), `${text.trim()}\n`);
    writeFileSync(path.join(evidence, 'review.json'), `${JSON.stringify(review, null, 2)}\n`);
    setCheckpoint(this.factory, t.id, 'review', JSON.stringify(review));
    setCheckpoint(this.factory, t.id, 'reviewed', change);
    return undefined;
  }

  /** Brings the ticket branch up to date: rebase, or merge once it was pushed (never a force-push). */
  private updateFromBase(r: Diff['repo'], branch: string): prompt.Problem | undefined {
    this.git(r.dir, 'fetch', '--quiet', 'origin', r.branch);
    if (this.git(r.dir, 'rev-list', '--count', `HEAD..origin/${r.branch}`) === '0') return undefined;
    const pushed = this.d.exec('git', ['ls-remote', '--exit-code', '--heads', 'origin', branch], r.dir).status === 0;
    const how = pushed ? ['merge', '--no-edit', `origin/${r.branch}`] : ['rebase', `origin/${r.branch}`];
    const u = this.d.exec('git', how, r.dir);
    if (u.status === 0) return undefined;
    this.d.exec('git', [how[0], '--abort'], r.dir);
    return { step: 'checks', summary: `conflicts with ${r.branch} in ${r.name}`, detail: `In ${r.dir}, run \`git ${how.join(' ')}\`, resolve the conflicts within the plan and finish it.\n${u.out.slice(-3000)}` };
  }

  private diff(r: Diff['repo']): Diff {
    const range = `origin/${r.branch}...HEAD`;
    const skip = LOCKFILES.map((f) => `:(exclude,glob)**/${f}`);
    return { repo: r, diff: this.git(r.dir, 'diff', '--no-color', range, '--', '.', ...skip), stat: this.git(r.dir, 'diff', '--stat', range), files: this.git(r.dir, 'diff', '--name-only', range).split('\n').filter(Boolean) };
  }

  private async review(t: TicketDetail, w: prompt.Work, diffs: Diff[]): Promise<prompt.Review> {
    this.event(t, 'review');
    const base = { ticket: t.id, step: 'review', agent: 'reviewer' as const, schema: prompt.REVIEW_SCHEMA };
    const known = getCheckpoint(this.factory, t.id, 'reviewer');
    if (known) {
      try {
        return (await this.d.agent({ ...base, resume: known, prompt: prompt.reReviewPrompt(diffs) })).data as prompt.Review;
      } catch (e) {
        if (!(e instanceof AgentError) || e.sessionId) throw e;
      }
    }
    const own = ticketGraphFile(this.factory, t.id);
    const affected = isOn(this.factory, 'graph') && existsSync(own) ? impact(readGraph(own), diffs.flatMap((d) => d.files.map((f) => `${d.repo.name}/${f}`))) : '';
    const sessionId = randomUUID();
    const a = await this.d.agent({ ...base, sessionId, prompt: prompt.reviewPrompt(w, diffs, affected) });
    setCheckpoint(this.factory, t.id, 'reviewer', sessionId);
    return a.data as prompt.Review;
  }

  /** Why the compliance agent must look at this change; empty when code can say it needn't. */
  private needsCompliance(w: prompt.Work, diffs: Diff[], review: prompt.Review, findings: boolean): string[] {
    const why: string[] = [];
    for (const d of diffs) {
      const page = (f: string): boolean => /\.(mdx?|rst|adoc)$/i.test(f);
      if (d.repo.role === 'database' && !d.files.every(page)) why.push(`${d.repo.name} is a database repo`);
      // A page about sign-in is not sign-in code; the profile's own paths always count.
      const hits = d.files.filter((f) => (SENSITIVE.test(f) && !(d.repo.role === 'docs' && page(f))) || d.repo.sensitive.some((g) => path.matchesGlob(f, g) || f.startsWith(`${g.replace(/\/$/, '')}/`)));
      if (hits.length) why.push(`${d.repo.name}: sensitive files ${hits.slice(0, 10).join(', ')}`);
    }
    if (findings) why.push('the security checks have findings');
    if (review.sensitive) why.push('the reviewer marked the change as sensitive');
    if (w.plan.destructive) why.push('the plan has a destructive migration');
    return why;
  }

  // ---- Ship it -----------------------------------------------------------------------------

  private prs(id: string): Record<string, string> {
    const rows = openStore(this.factory).prepare('SELECT repo, url FROM prs WHERE ticket = ? ORDER BY repo').all(id) as { repo: string; url: string }[];
    return Object.fromEntries(rows.map((r) => [r.repo, r.url]));
  }

  private async ship(t: TicketDetail, w: prompt.Work): Promise<prompt.Problem | undefined> {
    this.event(t, 'pr');
    const branch = branchFor(this.factory, t.id, t);
    const slug = (name: string): string => {
      const r = this.project.repos.find((x) => x.name === name);
      return `${r?.owner}/${r?.repo}`;
    };
    const bodies = path.join(this.factory, '.factory', 'runs');
    mkdirSync(bodies, { recursive: true });
    const save = openStore(this.factory).prepare('INSERT INTO prs (ticket, repo, url, state, checks, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (ticket, repo) DO UPDATE SET url = excluded.url, state = excluded.state, checks = excluded.checks, updated_at = excluded.updated_at');
    const repos = w.repos as Diff['repo'][];
    for (const r of repos) {
      if (branch === r.branch || ['main', 'master'].includes(branch)) throw new Error(`refusing to push to ${branch}`);
      this.git(r.dir, 'push', '--quiet', '-u', 'origin', `HEAD:refs/heads/${branch}`);
    }
    // Every PR must exist before the bodies can link them.
    for (const write of ['create', 'link']) {
      for (const r of repos) {
        const file = path.join(bodies, `pr-${t.id}-${r.name}.md`);
        writeFileSync(file, this.prBody(t, w, r));
        if (write === 'link') updatePr(this.d.exec, this.prs(t.id)[r.name], file, r.dir);
        else {
          const url = findPr(this.d.exec, slug(r.name), branch, r.dir) ?? createPr(this.d.exec, slug(r.name), { base: r.branch, branch, title: `${t.id}: ${t.title}`, bodyFile: file }, r.dir);
          save.run(t.id, r.name, url, 'open', 'pending', new Date().toISOString());
        }
      }
    }

    this.event(t, 'ci', { prs: this.prs(t.id) });
    const deadline = Math.ceil((this.setting('budgets.ci_timeout_minutes', 60) * 60_000) / POLL_MS);
    for (const r of repos) {
      const url = this.prs(t.id)[r.name];
      const head = this.git(r.dir, 'rev-parse', 'HEAD');
      for (let i = 0; ; i++) {
        const s = prStatus(this.d.exec, url, r.dir);
        const current = s.headSha === head;
        save.run(t.id, r.name, url, s.state, s.checks, new Date().toISOString());
        if (s.state !== 'open') throw new Stop(`${url} was ${s.state} before its CI finished`);
        if (current && s.checks === 'failed') return { step: 'CI', summary: `CI fails in ${r.name}: ${s.failed.map((f) => f.name).join(', ')}`, detail: failureLog(this.d.exec, slug(r.name), s.failed, r.dir) };
        if (current && s.checks === 'passed') break;
        if (current && s.checks === 'none' && i >= 4) {
          this.d.progress.log(`${r.name}: no CI ran on ${url}; check it yourself before merging`);
          break;
        }
        if (i >= deadline) throw new Stop(`CI of ${url} is still running. Run ${t.id} again when it is done`);
        this.d.progress.detail(`${r.name}: ${s.checks === 'none' ? 'no checks yet' : s.checks}, looking again every ${POLL_MS / 1000}s`);
        await this.d.sleep(POLL_MS);
      }
    }
    return undefined;
  }

  /** What ran on this repo's change, for the person who merges it. */
  private verified(id: string, r: prompt.RepoInfo): string {
    const row = openStore(this.factory).prepare('SELECT checks FROM prs WHERE ticket = ? AND repo = ?').get(id, r.name) as { checks: string } | undefined;
    const ci = row?.checks === 'passed';
    if (r.check.length) return ci ? 'its checks and CI passed' : 'its checks passed; it has no CI';
    if (ci) return 'CI passed; the factory ran no checks of its own';
    return r.role === 'docs' ? 'nothing to run' : '**nothing ran its tests**: no check commands and no CI. Run them yourself before you merge';
  }

  private prBody(t: TicketDetail, w: prompt.Work, r: Diff['repo']): string {
    const review = JSON.parse(getCheckpoint(this.factory, t.id, 'review') ?? '{"coverage":[],"notes":[]}') as prompt.Review;
    const evidence = path.join(this.factory, '.factory', 'evidence', t.id);
    const file = (name: string): string => (existsSync(path.join(evidence, name)) ? readFileSync(path.join(evidence, name), 'utf8') : '');
    const related = Object.entries(this.prs(t.id)).filter(([name]) => name !== r.name);
    const b = createStore(this.factory).read(t.id);
    return [
      `## Ticket\n${t.id}: ${t.url}`,
      ...(related.length ? [`## Related PRs\n${related.map(([name, url]) => `- ${name}: ${url}`).join('\n')}`] : []),
      `## Plan\n${w.plan.plan}`,
      `## Test cases\n${w.plan.testCases}\n\n${review.coverage.map((c) => `- ${c.criterion}: ${c.by}`).join('\n')}`,
      `## Checks\n${r.check.map((c) => `- \`${c}\`: passed`).join('\n') || (r.approved ? `- none: a ${r.role} repo without check commands` : '- none by the factory: it has no approved check commands for this repo, so CI must confirm the change')}\n- fix rounds used: ${b.fixRounds}${r.ciOnly.length ? `\n- only CI can verify: ${r.ciOnly.join('; ')}` : ''}`,
      `## Review\nApproved by the factory's reviewer against the plan.${review.notes.length ? `\n${review.notes.map((n) => `- ${n}`).join('\n')}` : ''}`,
      `## Compliance\n${file('compliance.md')}\n${file('security.md')}\n**Change control:** the plan was approved on ${t.id} by moving it to ${this.status('ready_for_dev')}; a human reviews and merges this PR.`,
    ].join('\n\n');
  }

  private async afterReview(t: TicketDetail): Promise<Outcome> {
    const urls = this.prs(t.id);
    if (!Object.keys(urls).length) throw new Stop(`${t.id} is in review, but this factory opened no PRs for it`);
    const all = Object.entries(urls).map(([repo, url]) => ({ repo, ...prStatus(this.d.exec, url, this.factory) }));
    if (all.every((p) => p.state === 'merged')) {
      this.event(t, 'merged', { prs: urls });
      try {
        removeWorktrees(this.factory, t.id, false, this.d.exec);
      } catch (e) {
        this.d.progress.log((e as Error).message);
      }
      return { ticket: t.id, state: 'done', message: `merged. Move it to ${this.status('done')} if your tracker didn't` };
    }
    const asked = all.filter((p) => p.state === 'open' && p.changesRequested);
    const text = asked.map((p) => `# ${p.repo}\n${reviewFeedback(this.d.exec, p.url, this.factory)}`).join('\n\n');
    if (asked.length && getCheckpoint(this.factory, t.id, 'feedback') !== prompt.hash(text)) {
      const o = await this.execute(t, { step: 'human review', summary: `changes requested on ${asked.map((p) => p.repo).join(', ')}`, detail: text });
      setCheckpoint(this.factory, t.id, 'feedback', prompt.hash(text));
      return o;
    }
    throw new Stop(`${t.id} waits for your review: ${Object.values(urls).join(' ')}`);
  }

  // ---- Ticket updates ----------------------------------------------------------------------

  private status(s: FactoryStatus): string {
    return this.setting(`statuses.${s}`, s);
  }

  private budgetCtx(): Parameters<typeof budget>[1] {
    return { store: createStore(this.factory), limits: loadBudgets(this.factory) };
  }

  private event(t: Ticket, step: FactoryEvent['step'], more: Pick<FactoryEvent, 'note' | 'prs'> = {}): void {
    const w = WAITING_FOR[step];
    if (w) this.d.progress.step(`${t.id}: ${w.label}`, w.n ? { n: w.n, of: BUILD_STEPS } : undefined);
    recordEvent(this.factory, { ticket: t.id, step, title: t.title, url: t.url, ...more });
  }

  private comment(t: Ticket, body: string): Promise<void> {
    return this.d.tracker.comment(t.id, `${body}\n\n${SIGNATURE}`);
  }

  private async wait(t: Ticket, status: FactoryStatus, step: FactoryEvent['step'], message: string): Promise<Outcome> {
    await this.d.tracker.setStatus(t.id, status);
    this.event(t, step, { note: message });
    return { ticket: t.id, state: 'waiting', message };
  }

  private async block(t: TicketDetail, reason: string, last?: prompt.Problem): Promise<Outcome> {
    const rounds = createStore(this.factory).read(t.id).runs.filter((r) => r.step === 'fix-round' && r.reason);
    const why = reason.split('\n')[0];
    await this.d.tracker.addLabel(t.id, this.setting('blocked_label', 'claude-blocked'));
    await this.comment(
      t,
      [`**Factory stopped: ${why}**`, ...(rounds.length ? [`What it tried to fix:\n${rounds.map((r, i) => `${i + 1}. ${r.reason}`).join('\n')}`] : []), ...(last ? [`The last problem was in ${last.step}: ${last.summary}. The details are in the Factory UI.`] : []), `The work is kept. Decide how to go on, run \`make budget-reset T=${t.id}\`, remove the blocked label, and move the ticket to ${this.status('todo')} (new plan) or ${this.status('ready_for_dev')} (same plan).`].join('\n\n'),
    );
    await this.d.tracker.setStatus(t.id, 'needs_input');
    this.event(t, 'blocked', { note: last ? `${why}. ${last.summary}: ${last.detail}` : why });
    return { ticket: t.id, state: 'blocked', message: why };
  }
}

export function realDeps(factory: string, progress: Progress = silent): Deps {
  const run = createAgent(factory, undefined, (what) => progress.activity(what));
  const agent: Agent = async (req) => {
    progress.activity('starting');
    try {
      return await run(req);
    } finally {
      progress.detail('');
    }
  };
  return { tracker: openTracker(factory), agent, exec: watchExec(realExec, progress), shell: watchShell(realShell, progress), progress, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const factory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  // --report: the Factory UI started this and reads JSON lines.
  const report = process.argv[3] === '--report' ? reportTo(process.stdout.fd) : undefined;
  try {
    const o = await withProgress((p) => {
      p.step('reading the board');
      return new Workflow(factory, realDeps(factory, p)).pick(process.argv[2] || undefined);
    }, report?.progress ?? createProgress());
    if (report) report.outcome({ state: o.state === 'nothing' ? 'refused' : o.state, message: o.message });
    else console.log(`${o.ticket ? `${o.ticket}: ` : ''}${o.message}`);
    process.exit(o.state === 'blocked' ? BREAKER_EXIT : 0);
  } catch (e) {
    if (report) report.outcome({ state: e instanceof Stop ? 'refused' : 'failed', message: (e as Error).message });
    else process.stderr.write(`pick: ${(e as Error).message}\n`);
    process.exit(1);
  }
}
