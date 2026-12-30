// One headless Claude Code run (docs/adr/0013): the only place the factory starts a model.
//
// The caller passes everything the agent needs in the prompt and gets structured data back.
// Every run for a ticket is checked against its budget first and recorded in it after, by agent
// and step, so usage and savings can be measured. The child gets no tracker key.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { createStore, loadBudgets, run as budget, tokensOf, BREAKER_EXIT, type ClaudeResult } from './budget.ts';
import { getPath, loadConfig } from './config.ts';
import { agentEnv } from './env.ts';
import { graphFor } from './graph.ts';
import { mcpFile, workspaceRoot } from './paths.ts';
import { activityOf, parseEvent } from './stream.ts';

export interface RunResult {
  status: number | null;
  stderr: string;
}
export type Runner = (cmd: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number; input: string; onLine: (line: string) => void }) => Promise<RunResult>;

const realRunner: Runner = (cmd, args, { cwd, env, timeoutMs, input, onLine }) =>
  new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stderr = '';
    const lines = createInterface({ input: child.stdout }).on('line', onLine);
    const read = new Promise((r) => lines.on('close', r));
    child.stderr.setEncoding('utf8').on('data', (c: string) => (stderr += c));
    child.stdin.on('error', () => {}); // the child may exit before reading it all; its exit code says why
    child.stdin.end(input);
    const timer = setTimeout(() => {
      stderr += `\ntimed out after ${Math.round(timeoutMs / 60_000)} min`;
      child.kill('SIGTERM');
    }, timeoutMs);
    const done = (status: number | null, error = ''): void => {
      clearTimeout(timer);
      resolve({ status, stderr: stderr + error });
    };
    child.on('error', (e) => done(null, e.message));
    child.on('close', (status) => void read.then(() => done(status)));
  });

export type AgentName = 'advisor' | 'coder' | 'reviewer' | 'compliance' | 'scout';

export interface AgentRequest {
  /** The ticket whose budget the run counts against. A scan has none: it reads each repo once. */
  ticket?: string;
  /** What this run is for; usage is recorded under it. */
  step: string;
  agent: AgentName;
  prompt: string;
  /** JSON Schema of the answer. Without it the answer is text. */
  schema?: object;
  /** Continue this session (keeps what the agent already read). */
  resume?: string;
  /** Create the session under this id. */
  sessionId?: string;
  systemPrompt?: string;
  /** Rules like `Bash(pnpm test:*)` this run may use without asking. */
  allow?: string[];
  timeoutMs?: number;
}
export interface AgentAnswer {
  text: string;
  data: unknown;
  sessionId?: string;
  /** Input, output and cache writes, as in the budgets. */
  tokens: number;
}
export type Agent = (req: AgentRequest) => Promise<AgentAnswer>;

/** The budget or the circuit breaker stopped the ticket: a human decides what happens next. */
export class BudgetError extends Error {}
/** The run failed. `sessionId` is set when it can be resumed. */
export class AgentError extends Error {
  readonly sessionId?: string;
  constructor(message: string, sessionId?: string) {
    super(message);
    this.sessionId = sessionId;
  }
}

const TIMEOUT_MS = 60 * 60_000;
/** Largest answer one MCP call may put into a conversation, in tokens. */
const MAX_MCP_TOKENS = '6000';

type Output = ClaudeResult & { result?: string; is_error?: boolean; session_id?: string; structured_output?: unknown; subtype?: string };

/** The structured answer: Claude Code's own field, else the JSON in the text. */
export function answerData(out: { structured_output?: unknown; result?: string }): unknown {
  if (out.structured_output !== undefined && out.structured_output !== null) return out.structured_output;
  const text = out.result ?? '';
  const from = text.indexOf('{');
  const to = text.lastIndexOf('}');
  if (from < 0 || to < from) return undefined;
  try {
    return JSON.parse(text.slice(from, to + 1));
  } catch {
    return undefined;
  }
}

/** `onActivity` hears what the agent is doing while it works. */
export function createAgent(factory: string, runner: Runner = realRunner, onActivity: (what: string) => void = () => {}): Agent {
  return async (req) => {
    const ctx = { store: createStore(factory), limits: loadBudgets(factory) };
    if (req.ticket) {
      const open = budget(['check', req.ticket], ctx);
      if (open.code === BREAKER_EXIT) throw new BudgetError(open.out);
      if (open.code !== 0) throw new Error(open.out);
    }

    const config = loadConfig(factory);
    const model = getPath(config, `models.${req.agent}`);
    const args = [
      '-p',
      '--agent', req.agent,
      ...(model ? ['--model', String(model)] : []),
      '--output-format', 'stream-json', '--verbose',
      '--max-turns', String(getPath(config, 'budgets.max_turns_per_step') ?? 60),
      ...(req.agent === 'coder' ? ['--permission-mode', 'acceptEdits'] : ['--disallowedTools', 'Edit,Write,MultiEdit,NotebookEdit']),
      ...(req.resume ? ['--resume', req.resume] : req.sessionId ? ['--session-id', req.sessionId] : []),
      ...(req.schema ? ['--json-schema', JSON.stringify(req.schema)] : []),
      ...(req.systemPrompt ? ['--append-system-prompt', req.systemPrompt] : []),
      ...(req.allow?.length ? ['--allowedTools', req.allow.join(',')] : []),
      ...(existsSync(mcpFile(factory)) ? ['--mcp-config', mcpFile(factory), '--strict-mcp-config'] : []),
    ];
    mkdirSync(workspaceRoot(factory), { recursive: true });
    const env: NodeJS.ProcessEnv = {
      ...agentEnv(),
      FACTORY_RUN: '1', // the workflow runs the checks itself, so the Stop hook doesn't repeat them
      FACTORY_TICKET: req.ticket ?? '',
      FACTORY_GRAPH: (req.ticket && graphFor(factory, req.ticket)) || path.join(workspaceRoot(factory), '.graph', 'graph.json'),
      MAX_MCP_OUTPUT_TOKENS: MAX_MCP_TOKENS,
    };
    let out: Output | undefined;
    const onLine = (line: string): void => {
      const e = parseEvent(line);
      if (e?.type === 'result') out = e as Output;
      const doing = e && activityOf(e, factory);
      if (doing) onActivity(doing);
    };
    const r = await runner('claude', args, { cwd: factory, env, timeoutMs: req.timeoutMs ?? TIMEOUT_MS, input: req.prompt, onLine });
    if (!out) {
      throw new AgentError(`Claude Code did not answer (exit ${r.status}): ${r.stderr.trim().split('\n').slice(-3).join(' ').slice(0, 400) || 'no output'}`);
    }
    if (req.ticket) budget(['record-json', req.ticket, '-', '--step', req.step], { ...ctx, input: out });
    if (r.status !== 0 || out.is_error) throw new AgentError(`the ${req.agent} run failed: ${String(out.result || r.stderr || out.subtype || `exit ${r.status}`).slice(0, 400)}`, out.session_id);
    const data = req.schema ? answerData(out) : undefined;
    if (req.schema && data === undefined) throw new AgentError(`the ${req.agent} did not return the data it was asked for`, out.session_id);
    return { text: String(out.result ?? ''), data, sessionId: out.session_id, tokens: tokensOf(out) };
  };
}
