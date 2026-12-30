#!/usr/bin/env node
// Copies the board and the PRs' status into the factory's database, for the Factory UI
// (docs/adr/0014). Read-only towards the tracker and GitHub, and spends no tokens.
// The UI server runs it about once a minute; by hand: node scripts/factory/sync.ts

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readEvents, recordEvent } from './events.ts';
import { prStatus } from './github.ts';
import type { Exec } from './graph.ts';
import { watchExec, withProgress } from './progress.ts';
import { openStore, transaction } from './store.ts';
import type { Queued } from './queue.ts';
import type { TrackerAdapter } from './tracker/adapter.ts';
import { openTracker } from './tracker/index.ts';
import { realExec } from './workspace.ts';

export async function sync(factory: string, tracker: TrackerAdapter, exec: Exec, now = new Date()): Promise<{ tickets: number; prs: number }> {
  const db = openStore(factory);
  const at = now.toISOString();
  const tickets = await tracker.listTickets();
  transaction(db, () => {
    db.exec('DELETE FROM tickets');
    const add = db.prepare('INSERT INTO tickets (id, title, url, status, status_name, scope, labels, updated_at, synced_at, links) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    for (const t of tickets) add.run(t.id, t.title, t.url, t.status ?? null, t.statusName, t.scope, JSON.stringify(t.labels), t.updatedAt, at, JSON.stringify(t.links));
  });

  const open = db.prepare("SELECT ticket, repo, url FROM prs WHERE state = 'open'").all() as { ticket: string; repo: string; url: string }[];
  const problems: string[] = [];
  for (const p of open) {
    try {
      const s = prStatus(exec, p.url, factory);
      db.prepare('UPDATE prs SET state = ?, checks = ?, updated_at = ? WHERE ticket = ? AND repo = ?').run(s.state, s.checks, at, p.ticket, p.repo);
    } catch (e) {
      problems.push((e as Error).message);
    }
  }
  for (const ticket of new Set(open.map((p) => p.ticket))) {
    const left = db.prepare("SELECT count(*) AS n FROM prs WHERE ticket = ? AND state <> 'merged'").get(ticket) as { n: number };
    if (left.n === 0 && readEvents(factory).findLast((e) => e.ticket === ticket)?.step === 'in-review') recordEvent(factory, { ticket, step: 'merged' }, now);
  }
  if (problems.length) throw new Error(problems[0]);
  return { tickets: tickets.length, prs: open.length };
}

/** Your tickets as last copied, in the board's order. */
export function readBoard(factory: string): Queued[] {
  const rows = openStore(factory).prepare('SELECT id, status, scope, labels FROM tickets ORDER BY rowid').all() as unknown as { id: string; status: Queued['status'] | null; scope: Queued['scope']; labels: string }[];
  return rows.map((r) => ({ id: r.id, status: r.status ?? undefined, scope: r.scope, labels: JSON.parse(r.labels) as string[] }));
}

/** The outcome of the last sync, so the UI can say when its copy is old. */
export function noteSync(factory: string, error = '', now = new Date()): void {
  const set = openStore(factory).prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value');
  if (!error) set.run('synced_at', now.toISOString());
  set.run('sync_error', error.slice(0, 300));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const factory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  try {
    const n = await withProgress((p) => {
      p.step('reading the board and the PRs');
      return sync(factory, openTracker(factory), watchExec(realExec, p));
    });
    noteSync(factory);
    console.log(`synced ${n.tickets} tickets, ${n.prs} open PRs`);
  } catch (e) {
    noteSync(factory, (e as Error).message);
    process.stderr.write(`sync: ${(e as Error).message}\n`);
    process.exit(1);
  }
}
