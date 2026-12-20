#!/usr/bin/env node
// Add another tool to one project as an MCP server (make connect P=<project> NAME=<name> URL=<https://...>).
//
// Writes it into projects/<project>/.mcp.json, so only that project's sessions see it.
// Remote (HTTP) servers only; sign in with /mcp in `make claude P=<project>` if it uses
// OAuth. Never put a key in the URL: it would be committed. A local (stdio) server goes
// into the same file by hand.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { projectDir } from './paths.ts';

const RESERVED = ['linear', 'atlassian', 'graph'];
const SECRETISH = /[?&](?:api[_-]?key|key|token|secret|password|access[_-]?token)=|\/\/[^/@\s]+:[^/@\s]+@/i;

export function connect(hub: string, project: string, name: string, url: string): string {
  const file = path.join(projectDir(hub, project), '.mcp.json');
  if (!existsSync(file)) throw new Error(`no project ${project} (make add-project)`);
  if (!/^[a-z][a-z0-9-]{1,39}$/.test(name)) throw new Error(`name: lowercase letters, digits and dashes, e.g. sentry (got '${name}')`);
  if (RESERVED.includes(name)) throw new Error(`'${name}' is managed by the factory (make add-project, make graph)`);
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error(`not a URL: ${url}`);
  }
  if (u.protocol !== 'https:') throw new Error('the URL must be https');
  if (SECRETISH.test(url)) throw new Error('the URL contains what looks like a key: it would be committed. Use the server\'s OAuth sign-in (/mcp) instead');
  const mcp = JSON.parse(readFileSync(file, 'utf8')) as { mcpServers?: Record<string, unknown> };
  mcp.mcpServers ??= {};
  const existed = name in mcp.mcpServers;
  mcp.mcpServers[name] = { type: 'http', url: u.toString() };
  writeFileSync(file, JSON.stringify(mcp, null, 2) + '\n');
  return existed ? 'updated' : 'added';
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const hub = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const [project, name, url] = process.argv.slice(2);
  if (!project || !name || !url) {
    process.stderr.write('usage: make connect P=<project> NAME=<name> URL=<https://...>\n');
    process.exit(2);
  }
  try {
    const r = connect(hub, project, name, url);
    console.log(`${r} MCP server '${name}' for ${project} (projects/${project}/.mcp.json).`);
    console.log(`Next: commit the file; in make claude P=${project}, run /mcp to sign in. Its tools ask for permission until you allow them.`);
  } catch (e) {
    process.stderr.write(`connect: ${(e as Error).message}\n`);
    process.exit(1);
  }
}
