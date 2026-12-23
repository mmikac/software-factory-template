// The factory's progress log (spec section 14): which step each ticket entered, and when.
// The workflow records it; the Factory UI places each ticket on the floor by its latest step.

import { checkTicket, readProject } from './project.ts';
import { openStore } from './store.ts';

/** Steps in the order a ticket moves through them; the UI maps them to stages. */
export const STEPS = [
  'triage',
  'questions',
  'needs-input',
  'plan',
  'plan-review',
  'tests',
  'code',
  'checks',
  'review',
  'compliance',
  'pr',
  'ci',
  'in-review',
  'merged',
  'blocked',
  'error',
] as const;
export type Step = (typeof STEPS)[number];

export interface FactoryEvent {
  at: string;
  ticket: string;
  step: Step;
  title?: string;
  url?: string;
  prs?: Record<string, string>;
  note?: string;
}

const HTTP = /^https?:\/\/[^\s]+$/;

/** Records that a ticket of this board entered a step. Links must be http(s): the UI renders them. */
export function recordEvent(factory: string, ev: Omit<FactoryEvent, 'at'>, now = new Date()): FactoryEvent {
  const ticket = ev.ticket.toUpperCase();
  checkTicket(readProject(factory), ticket);
  if (!STEPS.includes(ev.step)) throw new Error(`unknown step '${ev.step}'; one of: ${STEPS.join(', ')}`);
  for (const u of [ev.url, ...Object.values(ev.prs ?? {})]) if (u !== undefined && !HTTP.test(u)) throw new Error(`not an http(s) URL: ${u}`);
  const e: FactoryEvent = {
    at: now.toISOString(),
    ticket,
    step: ev.step,
    ...(ev.title && { title: ev.title.slice(0, 200) }),
    ...(ev.url && { url: ev.url }),
    ...(ev.prs && { prs: ev.prs }),
    ...(ev.note && { note: ev.note.slice(0, 500) }),
  };
  openStore(factory)
    .prepare('INSERT INTO events (at, ticket, step, title, url, prs, note) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(e.at, e.ticket, e.step, e.title ?? null, e.url ?? null, e.prs ? JSON.stringify(e.prs) : null, e.note ?? null);
  return e;
}

type EventRow = Record<'title' | 'url' | 'prs' | 'note', string | null> & { at: string; ticket: string; step: Step };

/** Every event, oldest first. */
export function readEvents(factory: string): FactoryEvent[] {
  const rows = openStore(factory).prepare('SELECT at, ticket, step, title, url, prs, note FROM events ORDER BY id').all() as unknown as EventRow[];
  return rows.map((r) => ({
    at: r.at,
    ticket: r.ticket,
    step: r.step,
    ...(r.title && { title: r.title }),
    ...(r.url && { url: r.url }),
    ...(r.prs && { prs: JSON.parse(r.prs) as Record<string, string> }),
    ...(r.note && { note: r.note }),
  }));
}
