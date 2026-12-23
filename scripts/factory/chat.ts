// The clarification chat (docs/adr/0011): when the advisor has open questions, the human
// answers them in a chat with the advisor in the Factory UI, not in ticket comments. When
// everything is clear, one summary is posted on the ticket.
//
// A thread is a row in the factory's database (local to this factory):
//   open      questions asked; the human chats with the advisor in the UI
//   resolved  the human confirmed the summary and it was posted on the ticket
//   done      the advisor used the summary to write the plan
// The ticket itself only ever gets two factory comments: a short note with the open
// questions (when the thread opens) and the summary (when it is resolved).

import { randomBytes, randomUUID } from 'node:crypto';
import { checkTicket, readProject } from './project.ts';
import { openStore } from './store.ts';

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
  /** Put in the posted comment, so a retry can see that it is already there. */
  marker: string;
  openedAt: string;
  resolvedAt?: string;
}

export const MAX_MESSAGE = 4000;
export const MAX_SUMMARY = 8000;
const TICKET = /^[A-Z][A-Z0-9]*-\d+$/;

function ticketId(ticket: string): string {
  const id = ticket.toUpperCase();
  if (!TICKET.test(id)) throw new Error(`'${ticket}' is not a ticket id like SHOP-12`);
  return id;
}

export function readThread(factory: string, ticket: string): Thread | undefined {
  const row = openStore(factory).prepare('SELECT thread FROM chats WHERE ticket = ?').get(ticketId(ticket)) as { thread: string } | undefined;
  return row && (JSON.parse(row.thread) as Thread);
}

export function writeThread(factory: string, t: Thread): void {
  openStore(factory)
    .prepare('INSERT INTO chats (ticket, status, thread) VALUES (?, ?, ?) ON CONFLICT (ticket) DO UPDATE SET status = excluded.status, thread = excluded.thread')
    .run(ticketId(t.ticket), t.status, JSON.stringify(t));
}

/** Open and resolved threads, most recently used first. */
export function listThreads(factory: string): Thread[] {
  const rows = openStore(factory).prepare("SELECT thread FROM chats WHERE status <> 'done'").all() as { thread: string }[];
  const last = (t: Thread): string => t.messages.at(-1)?.at ?? t.openedAt;
  return rows.map((r) => JSON.parse(r.thread) as Thread).sort((a, b) => last(b).localeCompare(last(a)));
}

export function openThread(factory: string, ticket: string, questions: string[], meta: { title?: string; url?: string } = {}, now = new Date()): Thread {
  checkTicket(readProject(factory), ticket);
  const asked = questions.map((q) => q.trim().slice(0, 1000)).filter(Boolean).slice(0, 30);
  if (!asked.length) throw new Error('no questions: the advisor must list at least one');
  const id = ticketId(ticket);
  const prev = readThread(factory, id);
  const t: Thread =
    prev?.status === 'open'
      ? { ...prev, questions: [...prev.questions, ...asked] }
      : {
          ticket: id,
          status: 'open',
          sessionId: randomUUID(),
          started: false,
          questions: asked,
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
    'Help the developer answer them: explain what the code does today (read only what you need), give options with their trade-offs and your recommendation, and ask a follow-up when an answer is ambiguous.',
    'Rules for this chat: change no file, do not write the plan yet. Keep answers short and concrete.',
    'When every question has a clear answer, say so and suggest pressing Resolve.',
  ].join('\n');
}

/** `background` (the ticket and its code context) is only sent with the first message. */
export function chatPrompt(t: Thread, text: string, background = ''): string {
  return `${t.started || !background ? '' : `${background}\n\n`}The developer writes:\n<<<\n${text}\n>>>`;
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

/** The note posted when a thread opens: the questions, and where they are answered. */
export function openNote(t: Thread): string {
  return [
    `**Factory: ${t.questions.length} open question${t.questions.length === 1 ? '' : 's'} before planning**`,
    '',
    ...t.questions.map((q, i) => `${i + 1}. ${q}`),
    '',
    "_Being answered in the factory's chat; a summary of the answers will follow here._",
  ].join('\n');
}
