#!/usr/bin/env node
// Read a value from factory.config.yaml for shell scripts.
//   node scripts/factory/config.ts get git.branch_prefix
// Prints the value (objects/arrays as JSON) and exits 0; exits 1 if missing.

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

export function getPath(config: unknown, dotted: string): unknown {
  let cur: unknown = config;
  for (const key of dotted.split('.')) {
    if (cur === null || typeof cur !== 'object' || !(key in cur)) return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

export function loadConfig(root: string): unknown {
  const file = path.join(root, 'factory.config.yaml');
  return existsSync(file) ? parse(readFileSync(file, 'utf8')) : {};
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cmd, key] = process.argv.slice(2);
  if (cmd !== 'get' || !key) {
    process.stderr.write('usage: config.ts get <dotted.key>\n');
    process.exit(2);
  }
  const value = getPath(loadConfig(process.cwd()), key);
  if (value === undefined || value === null) process.exit(1);
  process.stdout.write((typeof value === 'object' ? JSON.stringify(value) : String(value)) + '\n');
}
