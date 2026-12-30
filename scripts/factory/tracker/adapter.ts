// What the factory needs from a tracker (docs/adr/0013). Linear and Jira implement it by
// calling their APIs directly: no model, no tokens. Only the factory's code uses it;
// agents get ticket text in their prompt and have no tracker access.

export const STATUSES = ['todo', 'needs_input', 'plan_review', 'ready_for_dev', 'in_progress', 'in_review', 'done', 'released'] as const;
export type FactoryStatus = (typeof STATUSES)[number];

/** How another ticket relates to this one. blocked_by: the other one must be finished first. */
export interface TicketLink {
  kind: 'parent' | 'child' | 'blocked_by' | 'blocks' | 'related';
  /** The relation in the tracker's words, e.g. "is blocked by". */
  label: string;
  id: string;
  title: string;
  url: string;
  statusName: string;
  /** Finished or cancelled on the board. */
  done: boolean;
}

export interface Ticket {
  id: string;
  title: string;
  url: string;
  /** The factory status its board status maps to; undefined for any other board status. */
  status?: FactoryStatus;
  statusName: string;
  /** Jira's issue type (a sub-task's is its parent's). Linear has none: labels say it there. */
  type?: string;
  labels: string[];
  /** In the active cycle / open sprint, in the backlog, or planned elsewhere. */
  scope: 'active' | 'backlog' | 'other';
  links: TicketLink[];
  createdAt: string;
  updatedAt: string;
}

export interface TicketComment {
  author: string;
  body: string;
  createdAt: string;
}

/** A parent, sub-ticket or linked ticket, so agents see what this one belongs to. */
export interface RelatedTicket {
  id: string;
  relation: string;
  title: string;
  statusName: string;
  description: string;
}

export interface TicketDetail extends Ticket {
  /** Assigned to the key's owner. */
  mine: boolean;
  /** Markdown. */
  description: string;
  /** Oldest first. */
  comments: TicketComment[];
  related: RelatedTicket[];
}

export interface SubTicket {
  title: string;
  description: string;
}

/** Sections of the description that the factory owns, in the order they are written. */
export const DRAFTED = 'Acceptance criteria (drafted)';
export const PLAN_SECTIONS = [DRAFTED, 'Plan', 'Compliance', 'Test cases'] as const;
/** `DRAFTED` only when the author wrote no criteria; leaving it out removes an older draft. */
export type PlanSections = Record<Exclude<(typeof PLAN_SECTIONS)[number], typeof DRAFTED>, string> & { [DRAFTED]?: string };

export interface TrackerAdapter {
  /** Signs in and compares the board with the configured statuses. Throws when it can't sign in. */
  check(): Promise<{ user: string; missingStatuses: string[] }>;
  /** Open tickets assigned to the key's owner (only those with `label`, if one is set). Most urgent first, then oldest. */
  listTickets(): Promise<Ticket[]>;
  getTicket(id: string): Promise<TicketDetail>;
  comment(id: string, body: string): Promise<void>;
  setStatus(id: string, status: FactoryStatus): Promise<void>;
  /** Replaces the plan sections; everything the author wrote stays as it is. */
  writePlan(id: string, sections: PlanSections): Promise<void>;
  addLabel(id: string, label: string): Promise<void>;
  removeLabel(id: string, label: string): Promise<void>;
  /** Creates a sub-ticket (with `label`, if one is set), assigned to the key's owner. Returns its id. */
  createSubTicket(parentId: string, input: SubTicket): Promise<string>;
}

export interface BoardConfig {
  board: Record<string, string>;
  /** Only tickets with this label; empty: all that are assigned to the key's owner. */
  label: string;
  statuses: Record<FactoryStatus, string>;
}

export function statusOf(name: string, statuses: Record<FactoryStatus, string>): FactoryStatus | undefined {
  return STATUSES.find((s) => statuses[s]?.toLowerCase() === name.toLowerCase());
}

// ---- Markdown sections ---------------------------------------------------------------

interface Heading {
  line: number;
  level: number;
  name: string;
}

function headings(lines: string[]): Heading[] {
  const out: Heading[] = [];
  let fence = false;
  lines.forEach((l, line) => {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence;
    const m = fence ? null : /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(l);
    if (m) out.push({ line, level: m[1].length, name: m[2].replace(/[*_:]/g, '').trim().toLowerCase() });
  });
  return out;
}

function range(lines: string[], name: string): [number, number] | undefined {
  const all = headings(lines);
  const at = all.find((h) => h.level <= 2 && h.name === name.toLowerCase());
  if (!at) return undefined;
  return [at.line, all.find((h) => h.line > at.line && h.level <= 2)?.line ?? lines.length];
}

/** The body of a section (`# Name` or `## Name`), up to the next heading of level 1 or 2; '' if there is none. */
export function section(markdown: string, name: string): string {
  const lines = markdown.split('\n');
  const r = range(lines, name);
  return r ? lines.slice(r[0] + 1, r[1]).join('\n').trim() : '';
}

/** Headings inside a factory section go below level 2, so they can't end it early. */
export function nestHeadings(markdown: string): string {
  let fence = false;
  return markdown
    .split('\n')
    .map((l) => {
      if (/^\s*(```|~~~)/.test(l)) fence = !fence;
      return fence ? l : l.replace(/^#{1,2}(?=\s)/, '###');
    })
    .join('\n')
    .trim();
}

export function planMarkdown(sections: PlanSections): string {
  return PLAN_SECTIONS.flatMap((n) => (sections[n] === undefined ? [] : [`## ${n}\n\n${nestHeadings(sections[n])}`])).join('\n\n');
}

export function replacePlan(description: string, sections: PlanSections): string {
  const lines = description.split('\n');
  for (const n of PLAN_SECTIONS) {
    for (let r = range(lines, n); r; r = range(lines, n)) lines.splice(r[0], r[1] - r[0]);
  }
  const kept = lines.join('\n').trim();
  return `${kept ? `${kept}\n\n` : ''}${planMarkdown(sections)}\n`;
}
