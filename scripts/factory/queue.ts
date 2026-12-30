// Which tickets the factory can move without being told, and in what order. Shared by
// `make pick` and the Factory UI's autopilot, so both follow the same rules.

import { readThread } from './chat.ts';
import { getPath } from './config.ts';
import { staleLocks } from './store.ts';
import type { Ticket } from './tracker/adapter.ts';

export type Queued = Pick<Ticket, 'id' | 'status' | 'scope' | 'labels'>;

/** Backlog tickets are planned but not coded, unless the factory's settings say otherwise. */
export function mayCode(config: unknown, t: Pick<Queued, 'scope'>): boolean {
  return t.scope === 'active' || !(getPath(config, 'scope.code_only_in_active_sprint') ?? true);
}

/** Not blocked, and nobody is working on it. The lock label of a run that died here is our own. */
export function freeTickets<T extends Queued>(factory: string, config: unknown, tickets: T[]): T[] {
  const lock = String(getPath(config, 'lock_label') ?? 'claude-working');
  const blocked = String(getPath(config, 'blocked_label') ?? 'claude-blocked');
  const ours = staleLocks(factory);
  return tickets.filter((t) => !t.labels.includes(blocked) && (!t.labels.includes(lock) || ours.has(t.id)));
}

/** Approved plans first, then answered questions, then new tickets; each in the board's order. */
export function queue<T extends Queued>(factory: string, config: unknown, tickets: T[]): T[] {
  const free = freeTickets(factory, config, tickets);
  return [
    ...free.filter((t) => t.status === 'ready_for_dev' && mayCode(config, t)),
    ...free.filter((t) => t.status === 'needs_input' && readThread(factory, t.id)?.status === 'resolved'),
    ...free.filter((t) => t.status === 'todo' && t.scope === 'active'),
    ...free.filter((t) => t.status === 'todo' && t.scope !== 'active'),
  ];
}
