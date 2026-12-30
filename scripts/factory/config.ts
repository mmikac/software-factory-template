#!/usr/bin/env node
// The factory's settings: the template's defaults in factory.config.yaml, with this
// factory's own choices from project.yaml `settings:` merged over them (docs/adr/0012).
// factory.config.yaml belongs to the template (make factory-update merges it);
// project.yaml belongs to this factory, so updates never touch your answers.
//
//   node scripts/factory/config.ts get git.branches.feature
// Prints the value (objects/arrays as JSON) and exits 0; exits 1 if missing.

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

type Tree = Record<string, unknown>;

const isTree = (v: unknown): v is Tree => v !== null && typeof v === 'object' && !Array.isArray(v);

export function getPath(config: unknown, dotted: string): unknown {
  let cur: unknown = config;
  for (const key of dotted.split('.')) {
    if (!isTree(cur) || !(key in cur)) return undefined;
    cur = cur[key];
  }
  return cur;
}

/** Deep merge of maps; lists and scalars in `over` replace those in `base`. */
export function merge(base: unknown, over: unknown): unknown {
  if (!isTree(base) || !isTree(over)) return over === undefined ? base : over;
  const out: Tree = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = merge(base[k], v);
  return out;
}

/** Parts of the factory that can be turned off (docs/adr/0017). */
export function isOn(factory: string, part: 'scan' | 'graph'): boolean {
  return getPath(loadConfig(factory), `${part}.enabled`) !== false;
}
export const howToTurnOn = (part: 'scan' | 'graph'): string => `To turn it on, add to project.yaml under settings: ${part}: { enabled: true }`;

function readYaml(file: string): unknown {
  if (!existsSync(file)) return {};
  try {
    return parse(readFileSync(file, 'utf8')) ?? {};
  } catch (e) {
    throw new Error(`${path.basename(file)} is not valid YAML: ${(e as Error).message}`, { cause: e });
  }
}

export function loadConfig(root: string): unknown {
  const defaults = readYaml(path.join(root, 'factory.config.yaml'));
  const project = readYaml(path.join(root, 'project.yaml'));
  return merge(defaults, isTree(project) ? project.settings : undefined);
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
