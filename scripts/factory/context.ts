// The context an agent starts from (docs/adr/0015): the few files of the project that matter
// for a ticket, chosen by code from the code graph, so no agent pays to explore for them.
//
// A file scores by how well its symbols and path match the words of the ticket or plan (rare
// words count more, exact names and paths most). Each chosen file comes with the matching
// symbols and their lines, what uses it and what it uses, including across repos. The pack
// has a hard size limit; an agent that needs more queries the graph or reads the files.

import type { Graph, GraphNode } from './graph.ts';

export const MAX_PACK_CHARS = 16_000; // about 4,000 tokens
const MAX_FILES = 24;
const DEPENDS = new Set(['calls', 'indirect_call', 'imports', 'imports_from', 'references', 'inherits', 'extends', 'implements', 'uses', 're_exports', 'dynamic_import', 'mixes_in']);
const STOP = new Set(
  'the a an and or of to in on for with from by is are be as at it its this that when then given if not no can should must will want need so user users new add get set use make have has do does all any one per into after before only also which what how who we they their our your you there but than each via data file files code test tests case cases ticket context plan criteria acceptance'.split(' '),
);
const TEST_FILE = /(^|\/)(__tests__|test|tests|e2e)\/|\.(test|spec|e2e-spec|int-spec)\.[a-z]+$/;

/** `createOrderItem`, `order_items`, `order-items` -> create order item. Plurals are folded. */
export function words(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .map((w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w))
    .filter((w) => w.length > 2 && !STOP.has(w));
}

const symbol = (n: GraphNode): string => n.label.replace(/^\./, '').replace(/\(\)$/, '');
const lineOf = (n: GraphNode): number => Number(n.source_location?.slice(1) ?? 1);

interface FileInfo {
  file: string;
  repo?: string;
  nodes: GraphNode[];
  score: number;
}

/** The files that matter for `text`, best first. */
export function rankFiles(graph: Graph, text: string): FileInfo[] {
  const files = new Map<string, FileInfo>();
  const frequency = new Map<string, number>();
  const wordsOf = new Map<GraphNode, Set<string>>();
  for (const n of graph.nodes) {
    if (!n.source_file) continue;
    const f = files.get(n.source_file) ?? { file: n.source_file, repo: n.repo, nodes: [], score: 0 };
    f.nodes.push(n);
    files.set(n.source_file, f);
    const w = new Set(words(n.label));
    wordsOf.set(n, w);
    for (const x of w) frequency.set(x, (frequency.get(x) ?? 0) + 1);
  }
  const wanted = new Set(words(text));
  const mentioned = new Set(text.match(/[A-Za-z_$][\w$]{4,}/g) ?? []);
  const weight = (w: string): number => Math.log(1 + graph.nodes.length / (frequency.get(w) ?? 1));
  for (const f of files.values()) {
    const perNode = f.nodes.map((n) => {
      let s = 0;
      for (const w of wordsOf.get(n) ?? []) if (wanted.has(w)) s += weight(w);
      const name = symbol(n);
      return s + (/[A-Z_]/.test(name.slice(1)) && mentioned.has(name) ? 15 : 0);
    });
    f.score = perNode.sort((a, b) => b - a).slice(0, 4).reduce((a, b) => a + b, 0);
    for (const w of new Set(words(f.file))) if (wanted.has(w)) f.score += frequency.has(w) ? weight(w) / 2 : 1;
    const inRepo = f.repo ? f.file.slice(f.repo.length + 1) : f.file;
    if (text.includes(f.file) || (inRepo.includes('/') && text.includes(inRepo))) f.score += 100;
    if (TEST_FILE.test(f.file)) f.score *= 0.6; // found through the code they test
  }
  return [...files.values()].filter((f) => f.score > 0).sort((a, b) => b.score - a.score || a.file.localeCompare(b.file));
}

/** File -> the files that use it / that it uses. */
function fileLinks(graph: Graph): { usedBy: Map<string, Set<string>>; uses: Map<string, Set<string>> } {
  const fileOf = new Map(graph.nodes.map((n) => [n.id, n.source_file]));
  const usedBy = new Map<string, Set<string>>();
  const uses = new Map<string, Set<string>>();
  const put = (m: Map<string, Set<string>>, k: string, v: string): void => void (m.get(k) ?? m.set(k, new Set()).get(k))?.add(v);
  for (const l of graph.links) {
    const [from, to] = [fileOf.get(l.source), fileOf.get(l.target)];
    if (!from || !to || from === to || !DEPENDS.has(l.relation)) continue;
    const via = l.confidence === 'INFERRED' && /^(http|graphql) /.test(l.context ?? '') ? ` (${l.context})` : '';
    put(usedBy, to, from + via);
    put(uses, from, to + via);
  }
  return { usedBy, uses };
}

const list = (s: Set<string> | undefined, max: number): string => {
  // Calls that cross repos first: they are the easiest to miss.
  const all = [...(s ?? [])].sort((a, b) => Number(b.includes(' (')) - Number(a.includes(' (')) || a.localeCompare(b));
  return all.slice(0, max).join(', ') + (all.length > max ? `, +${all.length - max} more` : '');
};

/** Markdown for the prompt, at most `max` characters; '' when nothing in the graph matches. */
export function contextPack(graph: Graph, text: string, max = MAX_PACK_CHARS): string {
  const ranked = rankFiles(graph, text);
  const top = ranked[0]?.score ?? 0;
  const chosen = ranked.filter((f) => f.score >= Math.min(top, 60) * 0.15).slice(0, MAX_FILES);
  if (!chosen.length) return '';
  const { usedBy, uses } = fileLinks(graph);
  const wanted = new Set(words(text));
  let out = 'Chosen from the code graph; start here. Paths are `<repo>/<path>`. "used by" is what a change can break.\n';
  for (const f of chosen) {
    const symbols = f.nodes
      .filter((n) => lineOf(n) > 1 || !n.label.includes('.'))
      .map((n) => ({ n, hit: words(n.label).filter((w) => wanted.has(w)).length }))
      .sort((a, b) => b.hit - a.hit || lineOf(a.n) - lineOf(b.n))
      .slice(0, 8)
      .sort((a, b) => lineOf(a.n) - lineOf(b.n))
      .map(({ n }) => `${symbol(n)}:${lineOf(n)}`);
    const block = [`- \`${f.file}\`${symbols.length ? ` ${symbols.join(', ')}` : ''}`, ...(usedBy.has(f.file) ? [`  - used by ${list(usedBy.get(f.file), 6)}`] : []), ...(uses.has(f.file) ? [`  - uses ${list(uses.get(f.file), 6)}`] : [])].join('\n');
    if (out.length + block.length + 1 > max) break;
    out += `${block}\n`;
  }
  return out;
}

/** What uses the changed files (`<repo>/<path>`): what a review has to look at beyond the diff. */
export function impact(graph: Graph, changed: string[], max = 4000): string {
  const { usedBy } = fileLinks(graph);
  const inDiff = new Set(changed);
  let out = '';
  for (const f of changed) {
    const outside = new Set([...(usedBy.get(f) ?? [])].filter((u) => !inDiff.has(u.split(' (')[0])));
    if (!outside.size) continue;
    const line = `- \`${f}\` is used by ${list(outside, 10)}\n`;
    if (out.length + line.length > max) break;
    out += line;
  }
  return out;
}
