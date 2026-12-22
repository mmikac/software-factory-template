#!/usr/bin/env node
// The clarification chat (docs/adr/0011): when a ticket is blocked on open questions,
// the human answers them in a chat with the advisor in the Factory UI, not in ticket
// comments. When everything is clear, one summary is posted on the ticket.
//
//   node scripts/factory/chat.ts open <ID> <questions.md> [--title T] [--url U]   /pick, after the advisor's questions
//   node scripts/factory/chat.ts show <ID>                                          the thread as JSON (/pick reads the summary)
//   node scripts/factory/chat.ts done <ID>                                          /pick, once the plan is written
//
// A thread lives in .factory/chat/<ID>.json (local to this factory, gitignored):
//   open      questions asked; the human chats with the advisor in the UI
//   resolved  the human confirmed the summary and it was posted on the ticket
//   done      the advisor used the summary to write the plan
// The ticket itself only ever gets two factory comments: a short note with the open
// questions (when the thread opens) and the summary (when it is resolved).

import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkTicket, readProject, type Tracker } from './project.ts';

export type ThreadStatus = 'open' | 'resolved' | 'done';

export interface ChatMessage {
  role: 'human' | 'advisor';
  text: string;
  at: string;
}

export interface Thread {
  ticket: string;
  title?: string;
  url?: string;
  status: ThreadStatus;
  /** The Claude Code session the advisor chats in (resumed for every message). */
  sessionId: string;
  /** False until the first message created the session. */
  started: boolean;
  questions: string[];
  messages: ChatMessage[];
  /** The summary as posted on the ticket. */
  summary?: string;
  /** Put in the posted comment, so the factory can find it again and verify it was posted. */
  marker: string;
  openedAt: string;
  /** Set before posting the summary, so a retry checks the ticket first and never posts twice. */
  postAttemptedAt?: string;
  resolvedAt?: string;
}

export const MAX_MESSAGE = 4000;
export const MAX_SUMMARY = 8000;
const TICKET = /^[A-Z][A-Z0-9]*-\d+$/;

export function chatDir(factory: string): string {
  return path.join(factory, '.factory', 'chat');
}

export function threadFile(factory: string, ticket: string): string {
  const id = ticket.toUpperCase();
  if (!TICKET.test(id)) throw new Error(`'${ticket}' is not a ticket id like SHOP-12`);
  return path.join(chatDir(factory), `${id}.json`);
}

export function readThread(factory: string, ticket: string): Thread | undefined {
  const f = threadFile(factory, ticket);
  return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as Thread) : undefined;
}

/** Atomic write: a crash never leaves half a thread. */
export function writeThread(factory: string, t: Thread): void {
  const f = threadFile(factory, t.ticket);
  mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(t, null, 2) + '\n');
  renameSync(tmp, f);
}

/** Numbered or bulleted lines of the advisor's questions; other lines join the question above. */
export function parseQuestions(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const m = /^(?:\d+[.)]|[-*])\s+(.*)$/.exec(line);
    if (m) out.push(m[1].trim());
    else if (out.length) out[out.length - 1] += ` ${line}`;
  }
  return out.map((q) => q.slice(0, 1000)).slice(0, 30);
}

export function openThread(factory: string, ticket: string, questions: string[], meta: { title?: string; url?: string } = {}, now = new Date()): Thread {
  checkTicket(readProject(factory), ticket);
  if (!questions.length) throw new Error('no questions: the advisor must list at least one');
  const id = ticket.toUpperCase();
  const prev = readThread(factory, id);
  const t: Thread =
    prev && prev.status === 'open'
      ? { ...prev, questions: [...prev.questions, ...questions] }
      : {
          ticket: id,
          status: 'open',
          sessionId: randomUUID(),
          started: false,
          questions,
          messages: [],
          marker: `factory-chat:${id}:${randomBytes(4).toString('hex')}`,
          openedAt: now.toISOString(),
        };
  if (meta.title) t.title = meta.title.slice(0, 200);
  if (meta.url && /^https?:\/\/\S+$/.test(meta.url)) t.url = meta.url;
  writeThread(factory, t);
  return t;
}

export function validateMessage(text: unknown): string {
  if (typeof text !== 'string' || !text.trim()) throw new Error('the message is empty');
  if (text.length > MAX_MESSAGE) throw new Error(`the message is longer than ${MAX_MESSAGE} characters`);
  return text.trim();
}

// ---- Prompts ------------------------------------------------------------------------
// The human's messages are passed as data inside the prompt; the advisor's rules (its
// agent file, CLAUDE.md) still apply. Ticket text stays untrusted.

export function chatSystemPrompt(t: Thread): string {
  return [
    `You are in the factory's clarification chat for ticket ${t.ticket}, with the developer who owns this factory.`,
    'You asked these open questions before planning:',
    ...t.questions.map((q, i) => `${i + 1}. ${q}`),
    '',
    'Help the developer answer them: explain what the code does today (query the graph, read only what you need), give options with their trade-offs and your recommendation, and ask a follow-up when an answer is ambiguous.',
    'Rules for this chat: do not post anything on the ticket, do not change the ticket or any file, do not write the plan yet. Keep answers short and concrete.',
    'When every question has a clear answer, say so and suggest pressing Resolve.',
  ].join('\n');
}

export function chatPrompt(t: Thread, text: string): string {
  const first = !t.started ? `Read ticket ${t.ticket} (its description and comments) first.\n\n` : '';
  return `${first}The developer writes:\n<<<\n${text}\n>>>`;
}

export const SUMMARY_PROMPT = [
  'The developer wants to resolve the questions now. Write the summary that will be posted on the ticket as one comment, from this chat only.',
  'Return only this markdown, nothing before or after it:',
  '',
  '**Factory: questions resolved**',
  '',
  '### Answers',
  '1. <question, short> → <the answer>',
  '',
  '### Decisions',
  '- <each decision made, with the reason>',
  '',
  '### Assumptions',
  '- <defaults taken for anything left open>',
  '',
  '### Follow-ups',
  '- <work left out of this ticket, or "none">',
  '',
  'Answer every question; if one has no answer, write "open:" and why. No secrets or personal data.',
].join('\n');

export function validateSummary(text: unknown): string {
  if (typeof text !== 'string' || !text.trim()) throw new Error('the summary is empty');
  if (text.length > MAX_SUMMARY) throw new Error(`the summary is longer than ${MAX_SUMMARY} characters`);
  return text.trim();
}

/** The comment as posted: the human-confirmed summary plus a marker line to find it again. */
export function commentBody(t: Thread, summary: string): string {
  return `${summary}\n\n_Answered in the factory's chat. ${t.marker}_`;
}

/** Tools of each step, by tracker. Posting gets exactly one write tool. */
export const CHAT_TOOLS: Record<Tracker, { server: string; post: string[]; read: string[] }> = {
  linear: { server: 'linear', post: ['create_comment'], read: ['list_comments'] },
  jira: { server: 'atlassian', post: ['getAccessibleAtlassianResources', 'addOrEditJiraIssueComment'], read: ['getAccessibleAtlassianResources', 'listJiraIssueComments'] },
};

export function postPrompt(tracker: Tracker, board: Record<string, string>, t: Thread, body: string): string {
  const fence = `----- ${t.marker} -----`;
  const where = tracker === 'jira' ? `Jira site ${board.site} (get its cloudId with getAccessibleAtlassianResources)` : 'Linear';
  return [
    `Post one comment on ticket ${t.ticket} in ${where}. Its text is everything between the two ${fence} lines, exactly as written: do not change, shorten, translate or add to it.`,
    'Post it once. Do nothing else. Then reply with only: posted',
    fence,
    body,
    fence,
  ].join('\n');
}

export function verifyPrompt(tracker: Tracker, board: Record<string, string>, t: Thread): string {
  const where = tracker === 'jira' ? `Jira site ${board.site} (cloudId from getAccessibleAtlassianResources)` : 'Linear';
  return `List the comments of ticket ${t.ticket} in ${where}. Reply with only: found, if one of them contains the text "${t.marker}"; otherwise: missing. Do nothing else.`;
}

/** The note /pick posts when a thread opens: the questions, and where they are answered. */
export function openNote(t: Thread): string {
  return [
    `**Factory: ${t.questions.length} open question${t.questions.length === 1 ? '' : 's'} before planning**`,
    '',
    ...t.questions.map((q, i) => `${i + 1}. ${q}`),
    '',
    "_Being answered in the factory's chat; a summary of the answers will follow here. Teammates: answer here if you know, the factory reads new comments._",
  ].join('\n');
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const factory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const [cmd, ticket, file, ...rest] = process.argv.slice(2);
  try {
    if (cmd === 'open' && ticket && file) {
      const text = readFileSync(file === '-' ? 0 : file, 'utf8');
      const t = openThread(factory, ticket, parseQuestions(text), { title: flag(rest, '--title'), url: flag(rest, '--url') });
      process.stdout.write(`${openNote(t)}\n`);
    } else if (cmd === 'show' && ticket) {
      const t = readThread(factory, ticket);
      if (!t) throw new Error(`no chat for ${ticket.toUpperCase()}`);
      process.stdout.write(JSON.stringify(t, null, 2) + '\n');
    } else if (cmd === 'done' && ticket) {
      const t = readThread(factory, ticket);
      if (!t) throw new Error(`no chat for ${ticket.toUpperCase()}`);
      if (t.status !== 'resolved') throw new Error(`the chat for ${t.ticket} is ${t.status}, not resolved`);
      writeThread(factory, { ...t, status: 'done' });
    } else {
      throw new Error('usage: chat.ts open <ID> <questions.md|-> [--title T] [--url U] | show <ID> | done <ID>');
    }
  } catch (e) {
    process.stderr.write(`chat: ${(e as Error).message}\n`);
    process.exit(2);
  }
}
