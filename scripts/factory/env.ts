// The tracker's API key: read by the factory's own code only, never handed to an agent.
//
// Keys come from the environment, else from the factory's gitignored .env. Every Claude
// Code process the factory starts gets `agentEnv()`: the environment without these keys.

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';

export const TRACKER_KEYS = ['LINEAR_API_KEY', 'JIRA_EMAIL', 'JIRA_API_TOKEN'] as const;
export type TrackerKeys = Partial<Record<(typeof TRACKER_KEYS)[number], string>>;

export function trackerKeys(factory: string, env: NodeJS.ProcessEnv = process.env): TrackerKeys {
  const file = path.join(factory, '.env');
  const saved = existsSync(file) ? parseEnv(readFileSync(file, 'utf8')) : {};
  const out: TrackerKeys = {};
  for (const k of TRACKER_KEYS) {
    const v = (env[k] || saved[k] || '').trim();
    if (v) out[k] = v;
  }
  return out;
}

/** The environment for an agent: everything except the tracker's keys. */
export function agentEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out = { ...env };
  for (const k of TRACKER_KEYS) delete out[k];
  return out;
}
