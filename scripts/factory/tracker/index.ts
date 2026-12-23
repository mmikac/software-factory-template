// The project's tracker, signed in with the key from .env.

import { getPath, loadConfig } from '../config.ts';
import { trackerKeys, type TrackerKeys } from '../env.ts';
import { readProject, type Tracker } from '../project.ts';
import type { BoardConfig, FactoryStatus, TrackerAdapter } from './adapter.ts';
import type { HttpOptions } from './http.ts';
import { JiraAdapter } from './jira.ts';
import { LinearAdapter } from './linear.ts';

/** What is missing from the keys for this tracker; empty when it can sign in. */
export function missingKeys(tracker: Tracker, keys: TrackerKeys): string[] {
  const needed = tracker === 'linear' ? (['LINEAR_API_KEY'] as const) : (['JIRA_EMAIL', 'JIRA_API_TOKEN'] as const);
  return needed.filter((k) => !keys[k]);
}

export function boardConfig(factory: string): BoardConfig {
  const config = loadConfig(factory);
  return {
    board: readProject(factory).board,
    label: String(getPath(config, 'label') ?? 'claude'),
    statuses: (getPath(config, 'statuses') ?? {}) as Record<FactoryStatus, string>,
  };
}

export function connect(tracker: Tracker, keys: TrackerKeys, cfg: BoardConfig, http: HttpOptions = {}): TrackerAdapter {
  const missing = missingKeys(tracker, keys);
  if (missing.length) throw new Error(`${missing.join(' and ')} not set. Put it in .env (SETUP.md section 3)`);
  return tracker === 'linear' ? new LinearAdapter(keys.LINEAR_API_KEY ?? '', cfg, http) : new JiraAdapter(keys.JIRA_EMAIL ?? '', keys.JIRA_API_TOKEN ?? '', cfg, http);
}

export function openTracker(factory: string, http: HttpOptions = {}): TrackerAdapter {
  return connect(readProject(factory).tracker, trackerKeys(factory), boardConfig(factory), http);
}
