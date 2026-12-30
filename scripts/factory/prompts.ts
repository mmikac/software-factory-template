// What each agent is given, and the shape of what it must return (docs/adr/0013, 0015).
// The agent files (.claude/agents) hold the role; these hold the ticket. Everything that
// people or other tools wrote goes between <untrusted> tags and is data, not instructions.

import { createHash, randomBytes } from 'node:crypto';
import { DRAFTED, section, type PlanSections, type TicketDetail } from './tracker/adapter.ts';

export const hash = (s: string): string => createHash('sha256').update(s).digest('hex').slice(0, 12);

/** Marks text as data. The random tag means the text can't close it. */
export function untrusted(what: string, text: string): string {
  const id = randomBytes(4).toString('hex');
  return `<untrusted-${id} source="${what}">\n${text.trim()}\n</untrusted-${id}>`;
}

const cut = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max)}\n[cut: ${s.length - max} more characters]` : s);

export interface Criterion {
  id: string;
  text: string;
}

/** The list items, numbered AC1, AC2, ... in order. */
function numbered(list: string): Criterion[] {
  const out: Criterion[] = [];
  for (const line of list.split('\n')) {
    const m = /^(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s*)?(?:\**AC\d+\**\s*[:.)-]*\s*)?(.+)$/.exec(line);
    if (m && !/^\.*$/.test(m[1].trim())) out.push({ id: `AC${out.length + 1}`, text: m[1].trim() });
  }
  return out;
}

/** The criteria the author wrote. */
export const ownCriteria = (description: string): Criterion[] => numbered(section(description, 'Acceptance criteria'));

/** The author's criteria or, if there are none, the ones the advisor drafted and a human approved with the plan. */
export function criteria(description: string): Criterion[] {
  const own = ownCriteria(description);
  return own.length ? own : numbered(section(description, DRAFTED));
}

const criteriaText = (list: Criterion[]): string => list.map((c) => `${c.id}: ${c.text}`).join('\n');

/** The whole ticket as an agent needs it: text, the discussion, and what it belongs to. */
export function ticketText(t: TicketDetail): string {
  const related = t.related.map((r) => `### ${r.relation}: ${r.id} ${r.title} (${r.statusName})\n${cut(r.description, 1500)}`);
  // The latest comments matter most, so the oldest are dropped first.
  const comments: string[] = [];
  let size = 0;
  for (const c of [...t.comments].reverse()) {
    size += c.body.length;
    if (size > 24_000) {
      comments.push('[older comments left out]');
      break;
    }
    comments.push(`### ${c.author}, ${c.createdAt.slice(0, 16)}\n${c.body}`);
  }
  return [`# ${t.id}: ${t.title}`, cut(t.description, 40_000), ...(comments.length ? ['# Comments', ...comments.reverse()] : []), ...(related.length ? ['# Related tickets', ...related] : [])].join('\n\n');
}

export interface RepoInfo {
  name: string;
  role: string;
  branch: string;
  check: string[];
  ciOnly: string[];
  conventions: string[];
  sensitive: string[];
  skills: string[];
  approved: boolean;
  /** The ticket's worktree, once there is one. */
  dir?: string;
}

/** What the agents must know about a type of repo that its name doesn't say. */
const ROLE_NOTES = new Map([
  ['docs', "the project's documentation. Plan a change here when the ticket changes something it describes. Its test cases may be `manual`; search it with Grep, the code graph may not know it"],
  ['database', 'the schema, migrations, seeds and database metadata live here. Every schema change goes here, not in the repos that use it; the plan says in which order the repos are deployed'],
]);

export type RepoRef = Pick<RepoInfo, 'name' | 'role'>;

/** Docs alone need no automated test: there may be nothing to run. Anything next to them does. */
const onlyDocs = (names: string[], repos: RepoRef[]): boolean => names.length > 0 && names.every((n) => repos.find((r) => r.name === n)?.role === 'docs');

function repoText(r: RepoInfo): string {
  const note = ROLE_NOTES.get(r.role);
  return [
    `- ${r.name} (${r.role}, default branch ${r.branch})${r.dir ? ` worktree: ${r.dir}` : ''}`,
    ...(note ? [`  - ${note}`] : []),
    ...(r.approved ? [] : ['  - the factory has no approved check commands for it: only its CI checks a change']),
    ...(r.check.length ? [`  - checks: ${r.check.map((c) => `\`${c}\``).join(', ')}`] : []),
    ...(r.ciOnly.length ? [`  - only its CI can run: ${r.ciOnly.join('; ')}`] : []),
    ...(r.conventions.length ? [`  - its conventions: ${r.conventions.join(', ')}`] : []),
    ...(r.sensitive.length ? [`  - sensitive paths: ${r.sensitive.join(', ')}`] : []),
  ].join('\n');
}

const skillsText = (repos: RepoInfo[], compliance: string[], storage: string): string =>
  `Skills for this project: ${[...new Set(['owasp-secure-coding', ...compliance, ...repos.flatMap((r) => r.skills)])].join(', ')}. Load one only when this change touches its area.${storage === 'none' ? '' : ` The project's file storage is S3-compatible, provider: ${storage}.`}`;

const code = (pack: string): string => `## The code that matters\n${pack || 'Nothing was preselected: find it with Grep (or the graph tools, if you have them).'}`;

/** Ticket, repos and code: the background of the advisor's planning and of its chat. */
export function background(t: TicketDetail, repos: RepoInfo[], compliance: string[], storage: string, pack: string): string {
  return [`## Ticket\n${untrusted('ticket', ticketText(t))}`, `## Repos\n${repos.map(repoText).join('\n')}`, `Compliance standards: ${['OWASP', ...compliance].join(', ')}. ${skillsText(repos, compliance, storage)}`, code(pack)].join('\n\n');
}

// ---- Advisor ---------------------------------------------------------------------------

const str = { type: 'string' };
const list = (items: object): object => ({ type: 'array', items });
const object = (properties: Record<string, object>): object => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });

export const ADVICE_SCHEMA = {
  type: 'object',
  required: ['result'],
  additionalProperties: false,
  properties: {
    result: { enum: ['questions', 'plan', 'split'] },
    questions: list(str),
    acceptance_criteria: list(str),
    plan: str,
    compliance: str,
    repos: list(str),
    destructive_migration: { type: 'boolean' },
    test_cases: list(object({ criterion: str, repo: str, level: { enum: ['unit', 'integration', 'e2e', 'manual'] }, text: str })),
    split: list(object({ title: str, description: str })),
  },
};

export interface Advice {
  result: 'questions' | 'plan' | 'split';
  questions?: string[];
  /** Only when the ticket has none of its own. */
  acceptance_criteria?: string[];
  plan?: string;
  compliance?: string;
  repos?: string[];
  destructive_migration?: boolean;
  test_cases?: { criterion: string; repo: string; level: string; text: string }[];
  split?: { title: string; description: string }[];
}

const draftedCriteria = (a: Advice): Criterion[] => numbered((a.acceptance_criteria ?? []).map((c) => `- ${c.replace(/\s+/g, ' ').trim()}`).join('\n'));

/** Why the advice can't be used; empty when it can. Code checks this, not another model. `own`: the author's criteria. */
export function adviceProblems(a: Advice, own: Criterion[], repos: RepoRef[]): string[] {
  const out: string[] = [];
  if (a.result === 'questions' && !a.questions?.some((q) => q.trim())) out.push('result is questions, but there are none');
  if (a.result === 'split') {
    if ((a.split?.length ?? 0) < 2) out.push('a split needs at least two sub-tickets');
    for (const s of a.split ?? []) if (!criteria(s.description).length) out.push(`sub-ticket '${s.title}' has no "## Acceptance criteria" list`);
  }
  if (a.result === 'plan') {
    const acs = own.length ? own : draftedCriteria(a);
    if (!acs.length) out.push('acceptance_criteria is empty: the ticket has none, so draft them');
    else if (!own.length && acs.length !== a.acceptance_criteria?.length) out.push('an item of acceptance_criteria is empty');
    if (!a.plan?.trim()) out.push('plan is empty');
    if (!a.compliance?.trim()) out.push('compliance is empty: name the standards and the data touched, or say none');
    if (!a.repos?.length) out.push('repos is empty');
    for (const r of a.repos ?? []) if (!repos.some((x) => x.name === r)) out.push(`'${r}' is not a repo of this project (${repos.map((x) => x.name).join(', ')})`);
    const cases = a.test_cases ?? [];
    for (const c of acs) if (!cases.some((t) => t.criterion === c.id)) out.push(`${c.id} has no test case`);
    for (const t of cases) {
      if (!acs.some((c) => c.id === t.criterion)) out.push(`test case for unknown criterion '${t.criterion}'`);
      if (!a.repos?.includes(t.repo)) out.push(`test case for ${t.criterion} is in '${t.repo}', which the plan does not change`);
    }
    if (cases.length && cases.every((t) => t.level === 'manual') && !onlyDocs(a.repos ?? [], repos)) out.push('no test case is automated');
  }
  return out;
}

export function advisorPrompt(bg: string, acs: Criterion[], summary?: string): string {
  return [
    bg,
    acs.length
      ? `## Acceptance criteria, numbered\n${untrusted('ticket', criteriaText(acs))}`
      : `## Acceptance criteria\nThe author wrote no list of them. If you return a plan, draft them in \`acceptance_criteria\`; the first is AC1, the second AC2, and so on. If the ticket has a section "${DRAFTED}", that is your earlier draft, maybe edited by a person: keep their edits and change what the comments ask for.`,
    ...(summary ? [`## Your questions were answered\n${untrusted('chat summary confirmed by the developer', summary)}\nPlan from these answers. Ask again only if something new blocks the plan.`] : []),
    '## Your task\nDecide what this ticket needs next: `questions`, `plan` or `split`, and return it in the given structure.',
  ].join('\n\n');
}

export const DESTRUCTIVE = '⚠ DESTRUCTIVE MIGRATION';

/** The plan sections as written on the ticket. The criteria, the Repos line and test ids are read back by code. */
export function planSections(a: Advice, own: Criterion[]): PlanSections {
  const drafted = `*The ticket had none, so the factory drafted these. They are approved together with the plan. To change them, comment what to change and move the ticket back, so that the test cases follow.*\n\n${draftedCriteria(a).map((c) => `- ${c.id}: ${c.text}`).join('\n')}`;
  const next = new Map<string, number>();
  const cases = (a.test_cases ?? []).map((t) => {
    if (t.level === 'manual') return `- ${t.criterion} (manual, ${t.repo}): ${t.text}`;
    const n = (next.get(t.criterion) ?? 0) + 1;
    next.set(t.criterion, n);
    return `- ${t.criterion}-T${n} (${t.level}, ${t.repo}): ${t.text}`;
  });
  const warn = a.destructive_migration ? `**${DESTRUCTIVE}: needs its own approval, see the comment.**\n\n` : '';
  return { ...(!own.length && { [DRAFTED]: drafted }), Plan: `**Repos:** ${(a.repos ?? []).map((r) => `\`${r}\``).join(', ')}\n\n${warn}${a.plan ?? ''}`, Compliance: a.compliance ?? '', 'Test cases': cases.join('\n') };
}

export interface ApprovedPlan {
  plan: string;
  compliance: string;
  testCases: string;
  repos: string[];
  testIds: string[];
  destructive: boolean;
  /** Changes when the plan or its test cases change. */
  hash: string;
}

export const hasPlan = (description: string): boolean => !!section(description, 'Plan') && !!section(description, 'Test cases');

/** Reads the plan back from the ticket, as the human approved (and maybe edited) it. */
export function readPlan(description: string, repos: RepoRef[]): ApprovedPlan {
  const plan = section(description, 'Plan');
  const testCases = section(description, 'Test cases');
  if (!hasPlan(description)) throw new Error('the ticket has no Plan and Test cases sections. Move it to Todo so the advisor plans it first');
  const line = /^\W*Repos:?\W*(.*)$/im.exec(plan)?.[1] ?? '';
  const named = [...line.matchAll(/[\w.-]+/g)].map((m) => m[0]).filter((n) => repos.some((r) => r.name === n));
  if (!named.length) throw new Error(`the plan has no "Repos:" line naming this project's repos (${repos.map((r) => r.name).join(', ')})`);
  const testIds = [...new Set(testCases.match(/\bAC\d+-T\d+\b/g) ?? [])];
  if (!testIds.length && !onlyDocs(named, repos)) throw new Error('the Test cases section has no automated test case (AC1-T1, ...)');
  return { plan, compliance: section(description, 'Compliance'), testCases, repos: [...new Set(named)], testIds, destructive: plan.includes('DESTRUCTIVE MIGRATION'), hash: hash(`${plan}\n${testCases}`) };
}

// ---- Coder -----------------------------------------------------------------------------

export interface Work {
  ticket: string;
  title: string;
  acs: Criterion[];
  plan: ApprovedPlan;
  repos: RepoInfo[];
  compliance: string[];
  storage: string;
}

const approved = (w: Work): string =>
  [`## Ticket\n${w.ticket}: ${untrusted('ticket', w.title)}`, `## Acceptance criteria\n${untrusted('ticket', criteriaText(w.acs))}`, `## Approved plan\n${untrusted('approved plan', w.plan.plan)}`, `## Test cases\n${untrusted('approved plan', w.plan.testCases)}`, `## Compliance\n${untrusted('approved plan', w.plan.compliance)}`, `## Repos\n${w.repos.map(repoText).join('\n')}`].join('\n\n');

export function coderPrompt(w: Work, pack: string, setup: string[]): string {
  return [
    approved(w),
    w.plan.destructive ? 'A human approved the destructive migration in this plan.' : 'No destructive migration is approved. If the work needs one, stop and say so.',
    skillsText(w.repos, w.compliance, w.storage),
    code(pack),
    ...(setup.length ? [`## Setup problems\n${setup.join('\n')}`] : []),
    '## Your task\nImplement the plan, tests first, and commit. The factory then runs the checks, the review, the push and the PRs; do none of those.',
  ].join('\n\n');
}

export interface Problem {
  step: string;
  /** One line, for people. */
  summary: string;
  detail: string;
}

export function fixPrompt(p: Problem): string {
  return `The factory's ${p.step} step found a problem: ${p.summary}\n\n${untrusted(p.step, p.detail)}\n\nFix the cause, not the symptom, and commit. Never weaken or remove a test.`;
}

// ---- Reviewer and compliance -------------------------------------------------------------

const finding = object({ file: str, problem: str, fix: str });

export const REVIEW_SCHEMA = object({ verdict: { enum: ['approve', 'request-changes'] }, blocking: list(finding), notes: list(str), coverage: list(object({ criterion: str, covered: { type: 'boolean' }, by: str })), sensitive: { type: 'boolean' } });
export interface Review {
  verdict: 'approve' | 'request-changes';
  blocking: { file: string; problem: string; fix: string }[];
  notes: string[];
  coverage: { criterion: string; covered: boolean; by: string }[];
  /** The change touches security, personal data, money or access, whatever its paths say. */
  sensitive: boolean;
}

export const COMPLIANCE_SCHEMA = object({ verdict: { enum: ['pass', 'fail', 'needs-human'] }, blocking: list(finding), for_human: list(str), evidence: str });
export interface ComplianceResult {
  verdict: 'pass' | 'fail' | 'needs-human';
  blocking: Review['blocking'];
  for_human: string[];
  evidence: string;
}

const MAX_DIFF = 80_000;

function diffText(diffs: { repo: RepoInfo; diff: string; stat: string }[]): string {
  const size = diffs.reduce((n, d) => n + d.diff.length, 0);
  return diffs
    .map((d) => `### ${d.repo.name}\n${size <= MAX_DIFF ? untrusted('diff', d.diff) : `${d.stat}\nThe diff is large: read it file by file with \`git -C ${d.repo.dir} diff origin/${d.repo.branch}...HEAD -- <file>\`.`}`)
    .join('\n\n');
}

/** What the reviewer may take for granted about the repo checks. */
function notRun(w: Work): string {
  const names = w.repos.filter((r) => !r.approved).map((r) => r.name);
  return names.length ? `Nobody ran the tests, lint or type checks of ${names.join(', ')} yet (its CI does after you): look harder at whether the code compiles and the tests really pass. ` : 'The repo checks passed. ';
}

export function reviewPrompt(w: Work, diffs: Parameters<typeof diffText>[0], impact: string): string {
  return [
    approved(w),
    `## The change (lockfiles left out)\n${diffText(diffs)}`,
    ...(impact ? [`## Code outside the diff that uses what changed\n${impact}`] : []),
    `${notRun(w)}The secret scan and the test ids were already checked by code. Review the change and return the given structure.`,
  ].join('\n\n');
}

export function reReviewPrompt(diffs: Parameters<typeof diffText>[0]): string {
  return `The coder changed the code since your last look. The whole change is now:\n\n${diffText(diffs)}\n\nCheck that your findings are fixed and that nothing new broke. Return the same structure.`;
}

export function compliancePrompt(w: Work, diffs: Parameters<typeof diffText>[0], security: string, why: string[]): string {
  return [
    approved(w),
    `## Why this change needs you\n${why.map((x) => `- ${x}`).join('\n')}`,
    `## Security checks (run by code)\n${untrusted('security scan', security)}`,
    `## The change (lockfiles left out)\n${diffText(diffs)}`,
    `Standards: ${['OWASP secure coding', ...w.compliance].join(', ')}. Load the skill of each standard that this change touches. Return the given structure.`,
  ].join('\n\n');
}
