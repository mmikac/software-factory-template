// The factory's local state: one SQLite file, .factory/factory.db (docs/adr/0014).
//
// The tracker and GitHub stay the source of truth for tickets and PRs. This holds what
// only the factory knows (progress, budgets, runs, chats, checkpoints) and a synced copy
// of the board for the UI. Deleting it loses history and budgets, never work.
//
// node:sqlite is built into Node: no dependency, no service. WAL lets the UI read while a
// run writes; every read-then-write goes through transaction().

import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** Schema changes, applied in order and only once. Never edit one that was released: add another. */
export const MIGRATIONS: readonly string[] = [
  `CREATE TABLE tickets (
     id TEXT PRIMARY KEY, title TEXT NOT NULL, url TEXT NOT NULL, status TEXT, status_name TEXT NOT NULL,
     scope TEXT NOT NULL, labels TEXT NOT NULL, updated_at TEXT NOT NULL, synced_at TEXT NOT NULL
   ) STRICT;
   CREATE TABLE prs (
     ticket TEXT NOT NULL, repo TEXT NOT NULL, url TEXT NOT NULL, state TEXT NOT NULL, checks TEXT NOT NULL, updated_at TEXT NOT NULL,
     PRIMARY KEY (ticket, repo)
   ) STRICT;
   CREATE TABLE events (
     id INTEGER PRIMARY KEY, at TEXT NOT NULL, ticket TEXT NOT NULL, step TEXT NOT NULL, title TEXT, url TEXT, prs TEXT, note TEXT
   ) STRICT;
   CREATE INDEX events_ticket ON events (ticket, id);
   CREATE TABLE budgets (
     ticket TEXT PRIMARY KEY, fix_rounds INTEGER NOT NULL, tokens INTEGER NOT NULL, turns INTEGER NOT NULL, blocked INTEGER NOT NULL, reason TEXT
   ) STRICT;
   CREATE TABLE runs (
     id INTEGER PRIMARY KEY, at TEXT NOT NULL, ticket TEXT NOT NULL, step TEXT NOT NULL, tokens INTEGER NOT NULL, turns INTEGER NOT NULL,
     result TEXT, cost_usd REAL, reason TEXT, models TEXT, duration_ms INTEGER
   ) STRICT;
   CREATE INDEX runs_ticket ON runs (ticket, id);
   CREATE TABLE chats (ticket TEXT PRIMARY KEY, status TEXT NOT NULL, thread TEXT NOT NULL) STRICT;
   CREATE TABLE checkpoints (ticket TEXT NOT NULL, name TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (ticket, name)) STRICT;
   CREATE TABLE locks (ticket TEXT PRIMARY KEY, pid INTEGER NOT NULL, at TEXT NOT NULL) STRICT;
   CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;`,
  // A ticket keeps its first branch, whatever happens to its type or the settings.
  'CREATE TABLE branches (ticket TEXT PRIMARY KEY, branch TEXT NOT NULL) STRICT;',
  // Parent, sub-tickets and blockers of the board's tickets, as JSON (TicketLink[]).
  "ALTER TABLE tickets ADD COLUMN links TEXT NOT NULL DEFAULT '[]';",
];

const open = new Map<string, DatabaseSync>();

export function storeFile(factory: string): string {
  return path.join(path.resolve(factory), '.factory', 'factory.db');
}

/** Opens (once per process) and migrates the factory's database. */
export function openStore(factory: string): DatabaseSync {
  const file = storeFile(factory);
  const known = open.get(file);
  if (known) return known;
  mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
  transaction(db, () => {
    const { user_version: at } = db.prepare('PRAGMA user_version').get() as { user_version: number };
    if (at > MIGRATIONS.length) throw new Error(`${file} was written by a newer factory (schema ${at}). Run make factory-update.`);
    for (const sql of MIGRATIONS.slice(at)) db.exec(sql);
    db.exec(`PRAGMA user_version = ${MIGRATIONS.length}`);
  });
  open.set(file, db);
  return db;
}

/** Runs `f` holding the write lock, so what it read can't change under it. */
export function transaction<T>(db: DatabaseSync, f: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = f();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

// ---- Checkpoints: what a ticket's run already did, so a restart doesn't pay for it again -----

export function getCheckpoint(factory: string, ticket: string, name: string): string | undefined {
  return (openStore(factory).prepare('SELECT value FROM checkpoints WHERE ticket = ? AND name = ?').get(ticket, name) as { value: string } | undefined)?.value;
}

export function setCheckpoint(factory: string, ticket: string, name: string, value: string): void {
  openStore(factory).prepare('INSERT INTO checkpoints (ticket, name, value) VALUES (?, ?, ?) ON CONFLICT (ticket, name) DO UPDATE SET value = excluded.value').run(ticket, name, value);
}

export function clearCheckpoints(factory: string, ticket: string): void {
  openStore(factory).prepare('DELETE FROM checkpoints WHERE ticket = ?').run(ticket);
}

// ---- Locks: one run per ticket on this laptop (the tracker's label tells everyone else) ------

export type Lock = 'taken' | 'recovered' | 'busy';

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** 'recovered': the last run on this ticket died without letting go, so its label is stale. */
export function lock(factory: string, ticket: string, pid = process.pid, isAlive = alive): Lock {
  const db = openStore(factory);
  return transaction(db, () => {
    const held = db.prepare('SELECT pid FROM locks WHERE ticket = ?').get(ticket) as { pid: number } | undefined;
    if (held && isAlive(held.pid)) return 'busy';
    db.prepare('INSERT INTO locks (ticket, pid, at) VALUES (?, ?, ?) ON CONFLICT (ticket) DO UPDATE SET pid = excluded.pid, at = excluded.at').run(ticket, pid, new Date().toISOString());
    return held ? 'recovered' : 'taken';
  });
}

/** The tickets a live run is working on right now. */
export function runningTickets(factory: string, isAlive = alive): Set<string> {
  const rows = openStore(factory).prepare('SELECT ticket, pid FROM locks').all() as { ticket: string; pid: number }[];
  return new Set(rows.filter((r) => isAlive(r.pid)).map((r) => r.ticket));
}

/** The tickets whose run ended here without letting go: the lock label they still have is this factory's. */
export function staleLocks(factory: string, isAlive = alive): Set<string> {
  const rows = openStore(factory).prepare('SELECT ticket, pid FROM locks').all() as { ticket: string; pid: number }[];
  return new Set(rows.filter((r) => !isAlive(r.pid)).map((r) => r.ticket));
}

export function unlock(factory: string, ticket: string): void {
  openStore(factory).prepare('DELETE FROM locks WHERE ticket = ?').run(ticket);
}
