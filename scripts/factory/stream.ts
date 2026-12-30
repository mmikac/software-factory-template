// Reads the live output of a headless Claude Code run (`--output-format stream-json`): one
// JSON message per line, the last one (`type: result`) holding the answer and the usage.

import path from 'node:path';

export interface StreamEvent {
  type?: string;
  message?: { content?: unknown };
}
interface Block {
  type?: string;
  name?: string;
  input?: Record<string, unknown>;
}

export function parseEvent(line: string): StreamEvent | undefined {
  try {
    const e = JSON.parse(line) as unknown;
    return e && typeof e === 'object' && !Array.isArray(e) ? (e as StreamEvent) : undefined;
  } catch {
    return undefined; // not a message: a warning some tool printed
  }
}

/** The tools this message starts, with their input. */
export function toolUses(e: StreamEvent): { name: string; input: Record<string, unknown> }[] {
  return blocks(e).flatMap((b) => (b.type === 'tool_use' && b.name ? [{ name: b.name, input: b.input ?? {} }] : []));
}

function blocks(e: StreamEvent): Block[] {
  const content = e.type === 'assistant' ? e.message?.content : undefined;
  return Array.isArray(content) ? content.filter((b): b is Block => !!b && typeof b === 'object') : [];
}

/** What the agent is doing, in a few words; undefined when the message doesn't say. */
export function activityOf(e: StreamEvent, cwd: string): string | undefined {
  const use = toolUses(e).at(-1);
  if (!use) {
    const last = blocks(e).at(-1)?.type;
    return last === 'thinking' ? 'thinking' : last === 'text' ? 'writing' : undefined;
  }
  const text = (key: string): string => (typeof use.input[key] === 'string' ? use.input[key].split('\n')[0] : '');
  const mcp = /^mcp__(.+?)__(.+)$/.exec(use.name);
  if (mcp) return `${mcp[1]}: ${mcp[2]}`;
  if (use.name === 'Bash') return text('description') || text('command') || 'Bash';
  if (use.name === 'Agent' || use.name === 'Task') return `${text('subagent_type') || 'agent'}: ${text('description')}`;
  const file = text('file_path');
  return [use.name, file ? path.relative(cwd, path.resolve(cwd, file)) : text('pattern')].filter(Boolean).join(' ');
}
