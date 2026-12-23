// Links between repos that a code graph can't see: a web app calling an API over HTTP or
// GraphQL shares no import with it. This finds both sides in the source and adds an edge from
// the calling code to the handler, so "what does this endpoint affect?" crosses repos.
//
// It reads text, not types, so every edge is marked INFERRED: a lead for the agent to check.
//   servers  NestJS controllers and resolvers, app.get('/x') routers, GraphQL SDL, Hasura tables
//   clients  fetch, axios and other `client.get('/x')` calls, GraphQL documents

import { spawnSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type { Graph, GraphLink, GraphNode } from './graph.ts';

export interface Endpoint {
  repo: string;
  file: string;
  line: number;
  kind: 'http' | 'graphql';
  /** HTTP: `GET /orders/:`. GraphQL: the root field. */
  name: string;
}

const CODE = /\.(ts|tsx|js|jsx|mts|cts|vue|svelte)$/;
const GQL = /\.(graphql|gql)$/;
const TEST = /(^|\/)(__tests__|__mocks__|test|tests|e2e)\/|\.(test|spec|e2e-spec|int-spec|d)\.[a-z]+$/;
const MAX_FILE = 300_000;
const VERBS = 'get|post|put|patch|delete';

const lineAt = (text: string, index: number): number => text.slice(0, index).split('\n').length;

/** `/orders/:id?x=1`, `${API}/orders/${id}` and `orders/{id}` all become segments with ':' for parameters. */
export function segments(route: string): string[] {
  return route
    .replace(/^https?:\/\/[^/$]+/, '')
    .replace(/^\$\{[^}]*\}(?=\/|$)/, '')
    .replace(/\$\{[^}]*\}/g, ':')
    .replace(/[?#].*$/, '')
    .split('/')
    .filter(Boolean)
    .map((s) => (/^[:{*]|:/.test(s) ? ':' : s.toLowerCase()));
}

const http = (method: string, segs: string[]): string => `${method.toUpperCase()} /${segs.join('/')}`;

/** Names of the root fields of the GraphQL operations in `doc`. */
export function rootFields(doc: string): string[] {
  const text = doc.replace(/#[^\n]*/g, '').replace(/\$\{[^}]*\}/g, '');
  const out: string[] = [];
  for (const op of text.matchAll(/\b(?:query|mutation|subscription)\b[^{]*\{/g)) {
    let depth = 1;
    let parens = 0;
    let word = '';
    for (let i = op.index + op[0].length; i < text.length && depth > 0; i++) {
      const c = text[i];
      if (/\w/.test(c)) {
        word += c;
        continue;
      }
      // `alias: field` names the field second; a fragment spread is not a field.
      if (word && depth === 1 && !parens && c !== ':' && text[i - word.length - 1] !== '.' && !(word === 'on')) {
        if (!/^\s*:/.test(text.slice(i))) out.push(word);
      }
      word = '';
      if (c === '(') parens++;
      else if (c === ')') parens--;
      else if (!parens && c === '{') depth++;
      else if (!parens && c === '}') depth--;
      else if (depth === 1 && !parens && c === '@') while (/\w/.test(text[i + 1] ?? '')) i++;
    }
  }
  return [...new Set(out)];
}

export function serverEndpoints(repo: string, file: string, text: string): Endpoint[] {
  const out: Endpoint[] = [];
  const add = (kind: Endpoint['kind'], name: string, index: number): void => void out.push({ repo, file, line: lineAt(text, index), kind, name });
  if (GQL.test(file)) {
    for (const m of text.matchAll(/\b(?:extend\s+)?type\s+(?:Query|Mutation|Subscription)\b[^{]*\{([^}]*)\}/g)) {
      for (const f of m[1].matchAll(/^\s*(\w+)\s*(?:\([^)]*\))?\s*:/gm)) add('graphql', f[1], m.index + m[0].indexOf(m[1]) + f.index + f[0].search(/\w/));
    }
    return out;
  }
  const hasura = /(?:^|\/)tables\/[\w]+\.ya?ml$/.test(file) && /^table:\s*\n(?:\s+\w+:.*\n)*?\s+name:\s*["']?(\w+)/m.exec(text);
  if (hasura) {
    const schema = /^\s+schema:\s*["']?(\w+)/m.exec(text)?.[1] ?? 'public';
    const table = schema === 'public' ? hasura[1] : `${schema}_${hasura[1]}`;
    for (const f of [table, `${table}_by_pk`, `${table}_aggregate`, `insert_${table}`, `insert_${table}_one`, `update_${table}`, `update_${table}_by_pk`, `delete_${table}`, `delete_${table}_by_pk`]) add('graphql', f, hasura.index);
    return out;
  }
  if (!CODE.test(file)) return out;
  const controllers = [...text.matchAll(/@Controller\(\s*(?:['"`]([^'"`]*)['"`]|\{[^}]*?path:\s*['"`]([^'"`]*)['"`][^}]*\})?/g)];
  for (const m of text.matchAll(new RegExp(`@(${VERBS})\\(\\s*(?:['"\`]([^'"\`]*)['"\`])?`, 'gi'))) {
    const c = controllers.filter((x) => x.index < m.index).at(-1);
    if (c) add('http', http(m[1], [...segments(c[1] ?? c[2] ?? ''), ...segments(m[2] ?? '')]), m.index);
  }
  for (const m of text.matchAll(new RegExp(`\\b(?:app|router|server|fastify)\\.(${VERBS})\\(\\s*['"\`](/[^'"\`]*)['"\`]`, 'g'))) add('http', http(m[1], segments(m[2])), m.index);
  for (const m of text.matchAll(/@(?:Query|Mutation|Subscription)\(\s*(?:\(\)|_?\w*)\s*=>/g)) {
    const rest = text.slice(m.index, m.index + 600);
    const named = /name:\s*['"`](\w+)['"`]/.exec(rest.split(/\)\s*\n/)[0]);
    const method = /\)\s*(?:@\w+\([^)]*\)\s*)*\n\s*(?:public\s+)?(?:async\s+)?(\w+)\s*\(/.exec(rest);
    const name = named?.[1] ?? method?.[1];
    if (name) add('graphql', name, m.index);
  }
  return out;
}

export function clientCalls(repo: string, file: string, text: string): Endpoint[] {
  const out: Endpoint[] = [];
  const add = (kind: Endpoint['kind'], name: string, index: number): void => void out.push({ repo, file, line: lineAt(text, index), kind, name });
  if (GQL.test(file)) {
    for (const f of rootFields(text)) add('graphql', f, 0);
    return out;
  }
  if (!CODE.test(file)) return out;
  for (const m of text.matchAll(/\bfetch\(\s*(['"`])((?:(?!\1).)*)\1/g)) {
    const method = /^[^;]{0,300}?\bmethod:\s*['"`](\w+)['"`]/.exec(text.slice(m.index + m[0].length).split(/\bfetch\(/)[0])?.[1] ?? 'GET';
    add('http', http(method, segments(m[2])), m.index);
  }
  for (const m of text.matchAll(new RegExp(`\\b(?!app\\b|router\\b|server\\b|fastify\\b)\\w+\\.(${VERBS})(?:<[^>(]*>)?\\(\\s*(['"\`])((?:\\$\\{[^}]*\\})?/(?:(?!\\2).)*)\\2`, 'g'))) {
    add('http', http(m[1], segments(m[3])), m.index);
  }
  for (const m of text.matchAll(/\b(?:gql|graphql)(?:\(\s*(?:\/\*[^*]*\*\/\s*)?)?`([^`]*)`/g)) for (const f of rootFields(m[1])) add('graphql', f, m.index);
  return out;
}

/** A client path matches a route when they are equal, or the client only adds a prefix such as /api/v1. */
export function matchHttp(client: string, servers: Endpoint[]): Endpoint | undefined {
  const [method, route] = client.split(' ');
  const want = route.split('/').filter(Boolean);
  const fits = servers.filter((s) => {
    const [m, r] = s.name.split(' ');
    const have = r.split('/').filter(Boolean);
    const extra = want.length - have.length;
    if (m !== method || extra < 0 || extra > 3 || !have.some((x) => x !== ':') || want.slice(0, extra).includes(':')) return false;
    return have.every((x, i) => x === ':' || x === want[extra + i]);
  });
  // The most specific route wins: longest, then fewest parameters (`/orders/mine` over `/orders/:`).
  const score = (e: Endpoint): number => e.name.split('/').length * 10 - (e.name.match(/:/g)?.length ?? 0);
  return fits.sort((a, b) => score(b) - score(a))[0];
}

/** The graph node a source line belongs to: `before` = what encloses it, else what it decorates. */
function nodeAt(nodes: GraphNode[] | undefined, line: number, before: boolean): GraphNode | undefined {
  const at = (n: GraphNode): number => Number(n.source_location?.slice(1) ?? 1);
  const sorted = [...(nodes ?? [])].sort((a, b) => at(a) - at(b));
  if (before) return sorted.filter((n) => at(n) <= line).at(-1) ?? sorted[0];
  return sorted.find((n) => at(n) >= line && at(n) > 1) ?? sorted[0];
}

/** Edges from calling code to the handler in another repo. */
export function contractLinks(graph: Graph, servers: Endpoint[], clients: Endpoint[]): GraphLink[] {
  const byFile = new Map<string, GraphNode[]>();
  for (const n of graph.nodes) {
    if (!n.source_file || !n.repo) continue;
    const list = byFile.get(n.source_file);
    if (list) list.push(n);
    else byFile.set(n.source_file, [n]);
  }
  const out = new Map<string, GraphLink>();
  for (const c of clients) {
    const others = servers.filter((s) => s.repo !== c.repo && s.kind === c.kind);
    const hit = c.kind === 'http' ? matchHttp(c.name, others) : others.find((s) => s.name === c.name);
    if (!hit) continue;
    const from = nodeAt(byFile.get(c.file), c.line, true);
    const to = nodeAt(byFile.get(hit.file), hit.line, false);
    if (from && to) out.set(`${from.id} ${to.id}`, { source: from.id, target: to.id, relation: 'calls', context: `${hit.kind} ${hit.name}`, confidence: 'INFERRED', source_file: c.file, source_location: `L${c.line}` });
  }
  return [...out.values()];
}

/** Scans the tracked source files of each repo. Paths come back as `<repo>/<path>`. */
export function scanContracts(repos: { name: string; dir: string }[]): { servers: Endpoint[]; clients: Endpoint[] } {
  const servers: Endpoint[] = [];
  const clients: Endpoint[] = [];
  for (const r of repos) {
    const ls = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: r.dir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (ls.status !== 0) throw new Error(`git ls-files in ${r.dir} failed: ${ls.stderr}`);
    for (const f of ls.stdout.split('\0')) {
      if (!(CODE.test(f) || GQL.test(f) || /\/tables\/\w+\.ya?ml$/.test(f)) || TEST.test(f)) continue;
      const abs = path.join(r.dir, f);
      const st = statSync(abs, { throwIfNoEntry: false }); // a deleted file is still listed
      if (!st?.isFile() || st.size > MAX_FILE) continue;
      const text = readFileSync(abs, 'utf8');
      servers.push(...serverEndpoints(r.name, `${r.name}/${f}`, text));
      clients.push(...clientCalls(r.name, `${r.name}/${f}`, text));
    }
  }
  return { servers, clients };
}
