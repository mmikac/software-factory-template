// The settings people change in the Factory UI (docs/adr/0016). This list is the one place
// that says which they are, what values are allowed and where they live in project.yaml;
// `make init` checks its answers with it too. Defaults come from the template's
// factory.config.yaml, and only what differs from them is written.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isMap, parse, parseDocument, type Document } from 'yaml';
import { getPath } from './config.ts';
import { projectFile } from './paths.ts';
import { DEFAULT_STORAGE, NOT_SET_UP } from './project.ts';

export type SettingValue = boolean | number | string | string[];

interface Option {
  value: string;
  label: string;
}

export interface Setting {
  id: string;
  group: string;
  label: string;
  help: string;
  /** Where it lives in project.yaml. Under `settings`, the rest is the key in factory.config.yaml. */
  path: string[];
  kind: 'boolean' | 'number' | 'text' | 'choice' | 'choices';
  options?: Option[];
  min?: number;
  max?: number;
  pattern?: RegExp;
  /** What `pattern` allows, for people. */
  expected?: string;
  /** For the settings that are not in factory.config.yaml. */
  default?: SettingValue;
}

const branch = (id: string, kind: string, label: string, help: string): Setting => ({
  id,
  group: 'Branches',
  label,
  help,
  path: ['settings', 'git', 'branches', kind],
  kind: 'text',
  pattern: /^(?=.{2,40}$)(?:[a-z0-9][a-z0-9_-]*\/)+$/,
  expected: 'lowercase letters, digits, - and _, ending in /, e.g. feature/',
});

/** Which ticket is which kind: git.ticket_types in factory.config.yaml (branchFor in workspace.ts). */
const BRANCHES = [
  branch('branchFeature', 'feature', 'Features', 'Stories, tasks and everything that is not one of the others. The ticket id is added: feature/shop-12.'),
  branch('branchBugfix', 'bugfix', 'Bugs', 'Tickets of type Bug, or with a bug label.'),
  branch('branchHotfix', 'hotfix', 'Hotfixes', 'Type or label hotfix or incident.'),
  branch('branchChore', 'chore', 'Chores', 'Type or label chore, maintenance, tech debt or refactoring. Also the factory\'s own PRs.'),
];

export const SETTINGS: readonly Setting[] = [
  {
    id: 'compliance',
    group: 'Project',
    label: 'Compliance standards',
    help: 'Checked on sensitive changes, on top of OWASP secure coding, which always applies.',
    path: ['compliance'],
    kind: 'choices',
    options: [
      { value: 'gdpr', label: 'GDPR' },
      { value: 'soc2-iso27001', label: 'SOC 2 / ISO 27001' },
      { value: 'pci-dss', label: 'PCI DSS' },
      { value: 'hipaa', label: 'HIPAA' },
    ],
    default: [],
  },
  {
    id: 'storage',
    group: 'Project',
    label: 'S3-compatible storage',
    help: 'What the agents plan and write code for when a ticket stores files.',
    path: ['storage', 's3', 'provider'],
    kind: 'choice',
    options: [
      { value: 'hetzner', label: 'Hetzner' },
      { value: 'aws', label: 'AWS S3' },
      { value: 'r2', label: 'Cloudflare R2' },
      { value: 'spaces', label: 'DigitalOcean Spaces' },
      { value: 'minio', label: 'MinIO' },
      { value: 'other', label: 'Other' },
      { value: 'none', label: 'None' },
    ],
    default: DEFAULT_STORAGE,
  },
  {
    id: 'label',
    group: 'Workflow',
    label: 'Only tickets with this label',
    help: 'Empty: the factory takes every ticket assigned to you.',
    path: ['settings', 'label'],
    kind: 'text',
    pattern: /^(?:[\w-](?:[\w .:/-]{0,38}[\w-])?)?$/,
    expected: 'one label of up to 40 letters, digits, spaces and - _ . : /, or empty for all your tickets',
  },
  {
    id: 'codeOnlyInActiveSprint',
    group: 'Workflow',
    label: 'Write code only in the active sprint or cycle',
    help: 'Backlog tickets are then refined and planned, but not coded.',
    path: ['settings', 'scope', 'code_only_in_active_sprint'],
    kind: 'boolean',
  },
  {
    id: 'autopilotMaxWaiting',
    group: 'Workflow',
    label: 'Autopilot: tickets waiting for you',
    help: 'With this many plans to approve or questions to answer, autopilot plans no more tickets. It still builds approved plans.',
    path: ['settings', 'autopilot', 'max_waiting'],
    kind: 'number',
    min: 1,
    max: 50,
  },
  ...BRANCHES,
  {
    id: 'maxTokensPerTicket',
    group: 'Budgets',
    label: 'Tokens per ticket',
    help: 'Input, output and cache writes, over all runs. A ticket that reaches it stops and waits for you.',
    path: ['settings', 'budgets', 'max_tokens_per_ticket'],
    kind: 'number',
    min: 10_000,
    max: 100_000_000,
  },
  {
    id: 'maxTurnsPerStep',
    group: 'Budgets',
    label: 'Turns per step',
    help: 'How long one agent run may go on.',
    path: ['settings', 'budgets', 'max_turns_per_step'],
    kind: 'number',
    min: 1,
    max: 500,
  },
  {
    id: 'maxFixRounds',
    group: 'Budgets',
    label: 'Fix rounds',
    help: 'Failed checks or reviews before a ticket stops and waits for you.',
    path: ['settings', 'budgets', 'max_fix_rounds'],
    kind: 'number',
    min: 1,
    max: 10,
  },
  {
    id: 'uiPort',
    group: 'Factory UI',
    label: 'Port',
    help: 'Used the next time you start make ui.',
    path: ['settings', 'ui', 'port'],
    kind: 'number',
    min: 1024,
    max: 65_535,
  },
];

/** `status` is the HTTP status the UI answers with. */
export class SettingsError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The value as it is stored; throws with what is wrong with it. */
function check(s: Setting, v: unknown): SettingValue {
  const wrong = (expected: string): never => {
    throw new SettingsError(400, `${s.label}: ${expected}`);
  };
  const allowed = (s.options ?? []).map((o) => o.value);
  switch (s.kind) {
    case 'boolean':
      return typeof v === 'boolean' ? v : wrong('yes or no');
    case 'number':
      return Number.isInteger(v) && (v as number) >= (s.min ?? 1) && (v as number) <= (s.max ?? Infinity) ? (v as number) : wrong(`a whole number from ${s.min} to ${s.max}`);
    case 'text':
      return typeof v === 'string' && s.pattern?.test(v) ? v : wrong(s.expected ?? 'another text');
    case 'choice':
      return typeof v === 'string' && allowed.includes(v) ? v : wrong(`one of ${allowed.join(', ')}`);
    case 'choices':
      return Array.isArray(v) && v.every((x) => allowed.includes(x as string)) ? allowed.filter((x) => v.includes(x)) : wrong(`any of ${allowed.join(', ')}`);
  }
}

/** Checks settings by id and returns them as stored. Throws on the first unknown or wrong one. */
export function checkSettings(values: unknown): Map<Setting, SettingValue> {
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw new SettingsError(400, 'expected the settings to change');
  const out = new Map<Setting, SettingValue>();
  for (const [id, v] of Object.entries(values)) {
    const s = SETTINGS.find((x) => x.id === id);
    if (!s) throw new SettingsError(400, `unknown setting: ${id}`);
    out.set(s, check(s, v));
  }
  return out;
}

/** The template's default for each setting. */
export function defaultsOf(factory: string): (s: Setting) => SettingValue {
  const file = path.join(factory, 'factory.config.yaml');
  const config: unknown = existsSync(file) ? parse(readFileSync(file, 'utf8')) : {};
  return (s) => {
    const v = s.default ?? getPath(config, s.path.slice(1).join('.'));
    if (v === undefined) throw new Error(`factory.config.yaml has no ${s.path.slice(1).join('.')}`);
    return v as SettingValue;
  };
}

/** Writes checked settings into a project.yaml document; a default is left out where the template already says it. */
export function applySettings(doc: Document, values: Map<Setting, SettingValue>, defaultOf: (s: Setting) => SettingValue): void {
  for (const [s, v] of values) {
    if (s.path[0] === 'settings' && same(v, defaultOf(s))) {
      if (!doc.hasIn(s.path)) continue;
      doc.deleteIn(s.path);
      // Leave no empty blocks behind.
      for (let p = s.path.slice(0, -1); p.length; p = p.slice(0, -1)) {
        const parent = doc.getIn(p);
        if (isMap(parent) && !parent.items.length) doc.deleteIn(p);
      }
      continue;
    }
    // `settings:` without anything under it is null, which nothing can be set in.
    for (let i = 1; i < s.path.length; i++) {
      const p = s.path.slice(0, i);
      if (doc.hasIn(p) && !isMap(doc.getIn(p))) doc.deleteIn(p);
    }
    doc.setIn(s.path, Array.isArray(v) ? doc.createNode(v) : v);
  }
}

function open(factory: string): { file: string; doc: Document; revision: string } {
  const file = projectFile(factory);
  if (!existsSync(file)) throw new SettingsError(409, NOT_SET_UP);
  const text = readFileSync(file, 'utf8');
  const doc = parseDocument(text);
  if (doc.errors.length) throw new SettingsError(409, `project.yaml is not valid YAML: ${doc.errors[0].message}. Fix it by hand first`);
  return { file, doc, revision: createHash('sha256').update(text).digest('hex').slice(0, 16) };
}

export interface SettingState extends Omit<Setting, 'path' | 'pattern' | 'expected' | 'default'> {
  value: SettingValue;
  default: SettingValue;
  isDefault: boolean;
}

export interface SettingsState {
  /** Which version of project.yaml this is; saving needs it. */
  revision: string;
  settings: SettingState[];
}

export function readSettings(factory: string): SettingsState {
  const { doc, revision } = open(factory);
  const data = doc.toJS() as unknown;
  const defaultOf = defaultsOf(factory);
  return {
    revision,
    settings: SETTINGS.map((s) => {
      const value = (getPath(data, s.path.join('.')) as SettingValue | null | undefined) ?? defaultOf(s);
      return { id: s.id, group: s.group, label: s.label, help: s.help, kind: s.kind, options: s.options, min: s.min, max: s.max, value, default: defaultOf(s), isDefault: same(value, defaultOf(s)) };
    }),
  };
}

/** Checks everything first, then replaces project.yaml in one step. Comments and other keys stay. */
export function saveSettings(factory: string, request: { revision?: unknown; values?: unknown }): SettingsState {
  const values = checkSettings(request.values);
  const { file, doc, revision } = open(factory);
  if (request.revision !== revision) throw new SettingsError(409, 'project.yaml has changed since you opened the settings. Open them again and repeat your change');
  applySettings(doc, values, defaultsOf(factory));
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, doc.toString({ lineWidth: 0 }));
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
  return readSettings(factory);
}
