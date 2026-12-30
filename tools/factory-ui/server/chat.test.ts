// Tests for the clarification chat service (chat.ts) and its routes in server.ts.
// The advisor and the tracker are faked.
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { openThread, readThread } from '../../../scripts/factory/chat.ts';
import { AgentError, BudgetError, type AgentRequest } from '../../../scripts/factory/claude.ts';
import type { TrackerAdapter } from '../../../scripts/factory/tracker/adapter.ts';
import { ChatService, type ChatDeps } from './chat.ts';
import { handler } from './server.ts';

function factory(): string {
  const f = mkdtempSync(path.join(tmpdir(), 'chat-ui-'));
  writeFileSync(path.join(f, 'factory.config.yaml'), 'budgets:\n  max_turns_per_step: 20\n');
  writeFileSync(path.join(f, 'project.yaml'), 'name: shop\ntracker: linear\nboard: { team: SHOP }\nkeys: [SHOP]\nrepos: []\n');
  return f;
}

/** A fake advisor and tracker. `lose` makes the first comment land while its answer is lost. */
function fakes(reply: (req: AgentRequest) => string = () => 'ok', opts: { lose?: boolean } = {}): ChatDeps & { runs: AgentRequest[]; comments: string[] } {
  const runs: AgentRequest[] = [];
  const comments: string[] = [];
  const tracker = {
    getTicket: async (id: string) => ({ id, title: 'Notes', description: 'Delete notes softly', comments: comments.map((body) => ({ author: 'me', body, createdAt: '' })), related: [], statusName: 'Needs input' }),
    comment: async (_id: string, body: string) => {
      comments.push(body);
      if (opts.lose && comments.length === 1) throw new Error('timed out');
    },
  } as unknown as TrackerAdapter;
  return { runs, comments, tracker: () => tracker, agent: async (req) => (runs.push(req), { text: reply(req), data: undefined, sessionId: req.resume ?? req.sessionId, tokens: 0 }) };
}
const refused = (status: number, why: RegExp) => (e: Error & { status: number }) => e.status === status && why.test(e.message);

test('the first message carries the ticket; later ones continue the same session', async () => {
  const f = factory();
  const t = openThread(f, 'SHOP-12', ['Keep deleted notes?']);
  const d = fakes(() => 'Today notes are hard-deleted. I recommend 30 days.');
  const chat = new ChatService(f, d);
  await chat.send('SHOP-12', 'What happens today?');
  const second = await chat.send('shop-12', 'Then 30 days.');
  const [first, next] = d.runs;
  assert.deepEqual([first.agent, first.step, first.sessionId, first.resume], ['advisor', 'chat', t.sessionId, undefined]);
  assert.match(first.prompt, /Delete notes softly[\s\S]*What happens today\?/);
  assert.match(first.systemPrompt ?? '', /1\. Keep deleted notes\?/);
  assert.equal(next.resume, t.sessionId);
  assert.doesNotMatch(next.prompt, /Delete notes softly/, 'the ticket is not paid for twice');
  assert.deepEqual(second.messages.map((m) => m.role), ['human', 'advisor', 'human', 'advisor']);
});

test('the budget stops the chat; bad input is refused; a failed first run keeps its session', async () => {
  const f = factory();
  openThread(f, 'SHOP-13', ['q']);
  const fail = (e: Error): ChatService => new ChatService(f, { ...fakes(), agent: () => Promise.reject(e) });
  await assert.rejects(fail(new BudgetError('2.1M of 2M tokens')).send('SHOP-13', 'hi'), refused(409, /budget/));
  assert.equal(readThread(f, 'SHOP-13')?.started, false);
  await assert.rejects(fail(new AgentError('overloaded', 's')).send('SHOP-13', 'hi'), refused(502, /overloaded/));
  assert.equal(readThread(f, 'SHOP-13')?.started, true);
  const chat = new ChatService(f, fakes());
  await assert.rejects(chat.send('SHOP-13', ''), refused(400, /empty/));
  await assert.rejects(chat.send('SHOP-99', 'hi'), refused(404, /no open questions/));
});

test('resolve posts the confirmed summary as one comment, without a model', async () => {
  const f = factory();
  const t = openThread(f, 'SHOP-14', ['Keep deleted notes?']);
  const d = fakes();
  const chat = new ChatService(f, d);
  await chat.send('SHOP-14', '30 days');
  const done = await chat.resolve('SHOP-14', '1. Keep → 30 days');
  assert.equal(done.status, 'resolved');
  assert.equal(d.runs.length, 1);
  assert.equal(d.comments.length, 1);
  assert.ok(d.comments[0].startsWith('1. Keep → 30 days') && d.comments[0].includes(t.marker));
  assert.equal(readThread(f, 'SHOP-14')?.summary, '1. Keep → 30 days');
  await assert.rejects(chat.resolve('SHOP-14', 'again'), /already resolved/);
});

test('a retry after a lost answer finds the comment and never posts twice', async () => {
  const f = factory();
  openThread(f, 'SHOP-15', ['q']);
  const d = fakes(undefined, { lose: true });
  const chat = new ChatService(f, d);
  await assert.rejects(chat.resolve('SHOP-15', 'summary'), refused(502, /timed out/));
  assert.equal((await chat.resolve('SHOP-15', 'summary')).status, 'resolved');
  assert.equal(d.comments.length, 1);
});

test('the summary draft comes from the advisor and posts nothing', async () => {
  const f = factory();
  openThread(f, 'SHOP-16', ['q']);
  const d = fakes((r) => (r.prompt.startsWith('The developer wants to resolve') ? ' **Factory: questions resolved** ' : 'ok'));
  const chat = new ChatService(f, d);
  await assert.rejects(chat.draftSummary('SHOP-16'), /answer the questions/);
  await chat.send('SHOP-16', 'answer');
  assert.equal(await chat.draftSummary('SHOP-16'), '**Factory: questions resolved**');
  assert.deepEqual([d.comments.length, readThread(f, 'SHOP-16')?.status], [0, 'open']);
});

// ---- the routes -----------------------------------------------------------------------
let server: Server;
let port = 0;
let hub = '';
before(async () => {
  hub = factory();
  openThread(hub, 'SHOP-20', ['Keep deleted notes?']);
  const chat = new ChatService(hub, fakes(() => 'advisor reply'));
  server = createServer((req, res) => void handler(hub, port, { chat, token: 'tok', clientFile: path.join(hub, 'none.js') })(req, res));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  port = (server.address() as AddressInfo).port;
});
after(() => server.close());

const post = (p: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`http://127.0.0.1:${port}${p}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}`, 'x-factory-token': 'tok', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

test('chat routes need the same origin, the page token and JSON', async () => {
  assert.equal((await post('/api/chat/SHOP-20/message', { text: 'hi' }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await post('/api/chat/SHOP-20/message', { text: 'hi' }, { 'x-factory-token': 'wrong' })).status, 403);
  assert.equal((await post('/api/chat/SHOP-20/message', 'text=hi', { 'content-type': 'application/x-www-form-urlencoded' })).status, 415);
  assert.equal((await post('/api/chat/SHOP-20/message', '{not json')).status, 400);
  assert.equal((await post('/api/chat/SHOP-20/message', [1])).status, 400);
  assert.equal((await post('/api/chat/SHOP-20/message', { text: 'x'.repeat(40_000) })).status, 413);
  assert.equal((await post('/api/chat/SHOP-20', { text: 'hi' })).status, 405, 'only the action routes accept POST');
  assert.equal((await post('/api/chat/..%2Fetc/message', { text: 'hi' })).status, 405);
});

test('chat routes: list, read, send', async () => {
  const sent = await post('/api/chat/shop-20/message', { text: 'What happens today?' });
  assert.equal(sent.status, 200);
  assert.equal(((await sent.json()) as { messages: unknown[] }).messages.length, 2);
  const list = (await (await fetch(`http://127.0.0.1:${port}/api/chats`)).json()) as { ticket: string }[];
  assert.deepEqual(list.map((t) => t.ticket), ['SHOP-20']);
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/chat/SHOP-21`)).status, 404);
});
