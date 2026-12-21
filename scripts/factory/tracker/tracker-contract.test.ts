// Contract test: every tracker MCP tool the factory names (agents, /pick, settings, SETUP) must be in the
// recorded tool list of that tracker's server (tools.json), must not be a renamed (old) name, and must be
// pre-allowed in .claude/settings.json so /pick runs without prompts. A tracker renaming a tool fails here,
// not in the middle of a ticket.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { MCP_SERVERS } from '../add-project.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (p: string) => readFileSync(path.join(root, p), 'utf8');

interface Recorded {
  server: string;
  endpoint: string;
  tools: string[];
  unconfirmed: string[];
  renamed: Record<string, string>;
}
const recorded = JSON.parse(read('scripts/factory/tracker/tools.json')) as Record<'linear' | 'jira', Recorded>;
const trackers = ['linear', 'jira'] as const;

const files = [
  '.claude/settings.json',
  'SETUP.md',
  ...readdirSync(path.join(root, '.claude/agents')).map((f) => `.claude/agents/${f}`),
  ...readdirSync(path.join(root, '.claude/commands')).map((f) => `.claude/commands/${f}`),
];

/** Every `mcp__<server>__<tool>` named in the factory's files, with where it was found. */
function named(server: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const f of files) for (const m of read(f).matchAll(new RegExp(`mcp__${server}__([A-Za-z_]+)`, 'g'))) found.set(m[1], f);
  return found;
}

/** Tool names in one column of /pick's "Tracker operations" table (1 = Linear, 2 = Jira). */
function pickTable(col: 1 | 2): string[] {
  const md = read('.claude/commands/pick.md');
  const table = md.slice(md.indexOf('## Tracker operations'), md.indexOf('Status names come from'));
  const rows = table.split('\n').filter((l) => l.startsWith('| ') && !l.startsWith('| Operation') && !l.startsWith('|---'));
  const looksLikeTool = col === 1 ? /^[a-z]+(_[a-z]+)+$/ : /^[a-z][A-Za-z]*(Jira|Atlassian)[A-Za-z]*$|^atlassian[A-Z][A-Za-z]*$/;
  return rows.flatMap((r) => [...(r.split('|')[col + 1] ?? '').matchAll(/`([^`]+)`/g)].map((m) => m[1]).filter((t) => looksLikeTool.test(t)));
}

const allowed = new Set<string>(
  (JSON.parse(read('.claude/settings.json')) as { permissions: { allow: string[] } }).permissions.allow,
);

for (const t of trackers) {
  const r = recorded[t];
  const known = new Set([...r.tools, ...r.unconfirmed]);

  test(`${t}: the endpoint add-project writes is the recorded one`, () => {
    assert.equal(MCP_SERVERS[t].name, r.server);
    assert.equal(MCP_SERVERS[t].url, r.endpoint);
  });

  test(`${t}: every tool the factory names is in the server's recorded tool list`, () => {
    const names = named(r.server);
    assert.ok(names.size > 0, `no mcp__${r.server}__ tools found`);
    for (const [tool, where] of names) {
      assert.ok(!(tool in r.renamed), `${where}: ${tool} was renamed to ${r.renamed[tool]}`);
      assert.ok(known.has(tool), `${where}: ${tool} is not in scripts/factory/tracker/tools.json (${t})`);
    }
  });

  test(`${t}: every tool in /pick's tracker table is recorded and pre-allowed`, () => {
    const tools = pickTable(t === 'linear' ? 1 : 2);
    assert.ok(tools.length >= 5, `found only ${tools.length} tools in the ${t} column`);
    for (const tool of tools) {
      assert.ok(known.has(tool), `/pick names ${tool}, which is not in tools.json (${t})`);
      assert.ok(allowed.has(`mcp__${r.server}__${tool}`), `/pick names ${tool}, which settings.json does not allow`);
    }
  });

  test(`${t}: every tool an agent may use is pre-allowed`, () => {
    for (const f of readdirSync(path.join(root, '.claude/agents'))) {
      const line = read(`.claude/agents/${f}`).match(/^tools: (.*)$/m)?.[1] ?? '';
      for (const tool of line.split(',').map((s) => s.trim()).filter((s) => s.startsWith(`mcp__${r.server}__`)))
        assert.ok(allowed.has(tool), `${f}: ${tool} is not in settings.json allow`);
    }
  });
}

test('the recorded lists are well-formed: sources dated, no overlaps', () => {
  for (const t of trackers) {
    const r = recorded[t] as Recorded & { sources: { commit: string; date: string }[] };
    assert.ok(r.sources.length > 0 && r.sources.every((s) => /^[0-9a-f]{40}$/.test(s.commit) && /^\d{4}-\d{2}-\d{2}$/.test(s.date)));
    for (const u of r.unconfirmed) assert.ok(!r.tools.includes(u), `${u} is both confirmed and unconfirmed`);
    for (const old of Object.keys(r.renamed)) assert.ok(!r.tools.includes(old) && r.tools.includes(r.renamed[old]));
  }
});
