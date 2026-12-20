#!/usr/bin/env node
// SubagentStart / SubagentStop hook: appends one line per event to
// <main checkout>/.factory/agents.jsonl, for agent utilisation in the factory
// dashboard (docs/factory/SPEC.md section 14). Never blocks: always exits 0.
//
// Line: { at, event, agent_type, agent_id, session_id, project, ticket, transcript }
// `project` and `ticket` come from FACTORY_PROJECT / FACTORY_TICKET (make claude T=,
// make pick), else the ticket from a hub worktree's .factory/worktree.env (WT_ID).
// `transcript` is the subagent transcript path (on stop); the dashboard can read
// per-agent token usage from it later.

import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface AgentEventInput {
  hook_event_name?: string;
  session_id?: string;
  agent_id?: string;
  agent_type?: string;
  agent_transcript_path?: string;
  cwd?: string;
}

export interface AgentEvent {
  at: string;
  event: string;
  agent_type: string | null;
  agent_id: string | null;
  session_id: string | null;
  project: string | null;
  ticket: string | null;
  transcript: string | null;
}

function mainRoot(dir: string): string {
  try {
    const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return path.dirname(common);
  } catch {
    return dir;
  }
}

function ticketOf(projectDir: string): string | null {
  const file = path.join(projectDir, '.factory', 'worktree.env');
  if (!existsSync(file)) return null;
  const m = readFileSync(file, 'utf8').match(/^WT_ID=(.+)$/m);
  return m ? m[1].trim() : null;
}

export function toEvent(input: AgentEventInput, projectDir: string, now: Date = new Date(), env: NodeJS.ProcessEnv = process.env): AgentEvent {
  return {
    at: now.toISOString(),
    event: input.hook_event_name ?? 'unknown',
    agent_type: input.agent_type ?? null,
    agent_id: input.agent_id ?? null,
    session_id: input.session_id ?? null,
    project: env.FACTORY_PROJECT || null,
    ticket: env.FACTORY_TICKET?.toUpperCase() || ticketOf(projectDir),
    transcript: input.agent_transcript_path ?? null,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let data = '';
  process.stdin.on('data', (c: Buffer) => (data += c.toString()));
  process.stdin.on('end', () => {
    try {
      const input = JSON.parse(data || '{}') as AgentEventInput;
      const projectDir = path.resolve(process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd());
      const dir = path.join(mainRoot(projectDir), '.factory');
      mkdirSync(dir, { recursive: true });
      appendFileSync(path.join(dir, 'agents.jsonl'), JSON.stringify(toEvent(input, projectDir)) + '\n');
    } catch {
      // Logging must never get in the agent's way.
    }
    process.exit(0);
  });
}
