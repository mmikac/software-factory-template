#!/usr/bin/env node
// The factory's progress log, for the Factory UI (spec section 14).
//
//   node scripts/factory/events.ts <TICKET> <step> [--title T] [--url U] [--pr repo=url]... [--note N]
//
// /pick calls it at each step. One JSON line per call in <hub>/.factory/events.jsonl:
//   { at, project, ticket, step, title?, url?, prs?, note? }
// The project is FACTORY_PROJECT (set by make claude / make pick), else the ticket key's.
// The UI places each ticket on the Factory floor by its latest step.

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listProjects, ticketKey } from './projects.ts';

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
  project: string;
  ticket: string;
  step: Step;
  title?: string;
  url?: string;
  prs?: Record<string, string>;
  note?: string;
}

export function eventsFile(hub: string): string {
  return path.join(hub, '.factory', 'events.jsonl');
}

const HTTP = /^https?:\/\/[^\s]+$/;

export function makeEvent(hub: string, args: string[], env: NodeJS.ProcessEnv = process.env, now = new Date()): FactoryEvent {
  const [ticketArg, step, ...rest] = args;
  if (!ticketArg || !step) throw new Error('usage: events.ts <TICKET> <step> [--title T] [--url U] [--pr repo=url]... [--note N]');
  if (!(STEPS as readonly string[]).includes(step)) throw new Error(`unknown step '${step}'; one of: ${STEPS.join(', ')}`);
  const ticket = ticketArg.toUpperCase();
  const key = ticketKey(ticket);
  const project = env.FACTORY_PROJECT || listProjects(hub).find((p) => p.keys.includes(key ?? ''))?.name;
  if (!project) throw new Error(`no linked project has the key of ${ticket}; set FACTORY_PROJECT`);
  const ev: FactoryEvent = { at: now.toISOString(), project, ticket, step: step as Step };
  for (let i = 0; i < rest.length; i += 2) {
    const [flag, value] = [rest[i], rest[i + 1]];
    if (value === undefined) throw new Error(`${flag} needs a value`);
    if (flag === '--title') ev.title = value.slice(0, 200);
    else if (flag === '--note') ev.note = value.slice(0, 500);
    else if (flag === '--url') {
      if (!HTTP.test(value)) throw new Error(`--url must be an http(s) URL: ${value}`);
      ev.url = value;
    } else if (flag === '--pr') {
      const m = /^([\w.-]+)=(https?:\/\/\S+)$/.exec(value);
      if (!m) throw new Error(`--pr must be repo=https://...: ${value}`);
      ev.prs = { ...ev.prs, [m[1]]: m[2] };
    } else throw new Error(`unknown flag ${flag}`);
  }
  return ev;
}

export function appendEvent(hub: string, ev: FactoryEvent): void {
  mkdirSync(path.dirname(eventsFile(hub)), { recursive: true });
  appendFileSync(eventsFile(hub), JSON.stringify(ev) + '\n');
}

/** Every event, oldest first; unreadable lines are skipped. */
export function readEvents(hub: string): FactoryEvent[] {
  if (!existsSync(eventsFile(hub))) return [];
  return readFileSync(eventsFile(hub), 'utf8')
    .split('\n')
    .filter(Boolean)
    .flatMap((l) => {
      try {
        const e = JSON.parse(l) as FactoryEvent;
        return e.ticket && e.step ? [e] : [];
      } catch {
        return [];
      }
    });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const hub = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  try {
    const ev = makeEvent(hub, process.argv.slice(2));
    appendEvent(hub, ev);
    console.log(`event: ${ev.ticket} ${ev.step} (${ev.project})`);
  } catch (e) {
    process.stderr.write(`events: ${(e as Error).message}\n`);
    process.exit(2);
  }
}
