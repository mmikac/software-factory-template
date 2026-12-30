// Orders the tickets for the list: sub-tickets under their parent, and what blocks before what
// it blocks. Parents and sub-tickets that are not yours are shown too, so a group is complete.

import type { TicketLink } from '../../../scripts/factory/tracker/adapter.ts';

export interface TreeRow {
  id: string;
  depth: number;
  /** Set for a ticket that is not in the factory's own list: only what the tracker's link says. */
  other: TicketLink | null;
  /** Its sub-tickets, as far as the tracker names them on this ticket. */
  subs: { done: number; total: number } | null;
}

interface Node {
  id: string;
  links: TicketLink[];
}

/** `tickets` in the order they matter; a group stands where its first ticket would. */
export function ticketTree(tickets: Node[]): TreeRow[] {
  const mine = new Map(tickets.map((t, i) => [t.id, { ...t, rank: i }]));
  const others = new Map<string, TicketLink>();
  const parentOf = new Map<string, string>();
  const childrenOf = new Map<string, string[]>();
  const put = (child: string, parent: string): void => {
    if (parentOf.has(child) || child === parent) return;
    parentOf.set(child, parent);
    childrenOf.set(parent, [...(childrenOf.get(parent) ?? []), child]);
  };
  for (const t of tickets) {
    for (const l of t.links) {
      if (l.kind === 'parent') {
        if (!mine.has(l.id)) others.set(l.id, l);
        put(t.id, l.id);
      } else if (l.kind === 'child' && (mine.has(l.id) || !l.done)) {
        if (!mine.has(l.id)) others.set(l.id, l);
        put(l.id, t.id);
      }
    }
  }

  const ranks = new Map<string, number>();
  const rank = (id: string, above = new Set<string>()): number => {
    const known = ranks.get(id);
    if (known !== undefined) return known;
    if (above.has(id)) return Infinity;
    const r = Math.min(mine.get(id)?.rank ?? Infinity, ...(childrenOf.get(id) ?? []).map((c) => rank(c, new Set([...above, id]))));
    ranks.set(id, r);
    return r;
  };

  const out: TreeRow[] = [];
  const seen = new Set<string>();
  /** Siblings by rank, but each one after the siblings that block it. */
  const show = (ids: string[], depth: number): void => {
    const here = new Set(ids);
    const one = (id: string): void => {
      if (seen.has(id)) return; // also ends a circle of blockers or parents
      seen.add(id);
      const t = mine.get(id);
      for (const l of t?.links ?? []) if (l.kind === 'blocked_by' && here.has(l.id)) one(l.id);
      const subs = (t?.links ?? []).filter((l) => l.kind === 'child');
      out.push({ id, depth, other: t ? null : (others.get(id) ?? null), subs: subs.length ? { done: subs.filter((l) => l.done).length, total: subs.length } : null });
      show(childrenOf.get(id) ?? [], depth + 1);
    };
    for (const id of [...ids].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b, 'en', { numeric: true }))) one(id);
  };
  const all = [...mine.keys(), ...others.keys()];
  show(all.filter((id) => !parentOf.has(id)), 0);
  show(all.filter((id) => !seen.has(id)), 0); // parents in a circle: a broken board still shows every ticket
  return out;
}
