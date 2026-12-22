// Tests for the clarification chat service (chat.ts) and its routes in server.ts.
// Claude Code is faked: the runner records every command and answers like `claude -p --output-format json`.
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { openThread, readThread } from '../../../scripts/factory/chat.ts';
import { ChatService, type RunResult, type Runner } from './chat.ts';
import { handler } from './server.ts';

interface Call {
  cmd: string;
  args: string[];
}

function factory(tracker = 'linear'): string {
  const f = mkdtempSync(path.join(tmpdir(), 'chat-ui-'));
  writeFileSync(path.join(f, 'factory.config.yaml'), 'budgets:\n  max_turns_per_step: 20\n');
  const board = tracker === 'jira' ? '{ site: acme.atlassian.net, project: SHOP }' : '{ team: SHOP }';
  writeFileSync(path.join(f, 'project.yaml'), `name: shop\ntracker: ${tracker}\nboard: ${board}\nkeys: [SHOP]\nrepos: []\n`);
  return f;
}

/** A fake Claude Code: `reply(prompt)` gives the result text; budget checks pass unless `budgetExit`. */
function fakeClaude(reply: (prompt: string, args: string[]) => string, budgetExit = 0): { run: Runner; calls: Call[] } {
  const calls: Call[] = [];
  const run: Runner = async (cmd, args) => {
    calls.push({ cmd, args });
    const ok = (stdout: string, status = 0): RunResult => ({ status, stdout, stderr: '' });
    if (args[0] === 'scripts/factory/budget.ts') return args[1] === 'check' ? ok(budgetExit ? 'budget: 2.1M of 2M tokens' : 'ok', budgetExit) : ok('');
    const prompt = args[args.indexOf('-p') + 1];
    return ok(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, session_id: 's', result: reply(prompt, args), usage: { input_tokens: 10, output_tokens: 5 } }));
  };
  return { run, calls };
}

const claudeCalls = (calls: Call[]) => calls.filter((c) => c.args[0] === 'claude');
const flagOf = (c: Call, f: string) => c.args[c.args.indexOf(f) + 1];

test('a message runs the advisor in its own session, read-only, and is kept in the thread', async () => {
  const f = factory();
  const t = openThread(f, 'SHOP-12', ['Keep deleted notes?']);
  const { run, calls } = fakeClaude(() => 'Today notes are hard-deleted. I recommend 30 days.');
  const chat = new ChatService(f, run);
  await chat.send('SHOP-12', 'What happens today?');
  const second = await chat.send('shop-12', 'Then 30 days.');
  const [first, next] = claudeCalls(calls);
  assert.equal(first.cmd, path.join('scripts', 'factory', 'with-env.sh'));
  assert.equal(flagOf(first, '--agent'), 'advisor');
  assert.equal(flagOf(first, '--session-id'), t.sessionId, 'the first message creates the session');
  assert.equal(flagOf(next, '--resume'), t.sessionId, 'later ones resume it');
  assert.match(flagOf(first, '-p'), /Read ticket SHOP-12/);
  assert.match(flagOf(first, '--append-system-prompt'), /do not post anything on the ticket/);
  const denied = flagOf(first, '--disallowedTools').split(',');
  for (const tool of ['mcp__linear__create_comment', 'mcp__linear__update_issue', 'Edit', 'Write', 'Bash']) assert.ok(denied.includes(tool), `${tool} denied in the chat`);
  assert.ok(!denied.includes('mcp__linear__get_issue'), 'reading the ticket is allowed');
  assert.equal(flagOf(first, '--max-turns'), '20');
  assert.deepEqual(second.messages.map((m) => m.role), ['human', 'advisor', 'human', 'advisor']);
  assert.equal(calls.filter((c) => c.args[1] === 'record-json').length, 2, 'every run is recorded in the budget');
});

test('the budget stops the chat before Claude runs; bad input is refused', async () => {
  const f = factory();
  openThread(f, 'SHOP-13', ['q']);
  const { run, calls } = fakeClaude(() => 'x', 3);
  const chat = new ChatService(f, run);
  await assert.rejects(chat.send('SHOP-13', 'hi'), (e: Error & { status: number }) => e.status === 409 && /budget/.test(e.message));
  assert.equal(claudeCalls(calls).length, 0);
  await assert.rejects(chat.send('SHOP-13', ''), (e: Error & { status: number }) => e.status === 400);
  await assert.rejects(chat.send('SHOP-99', 'hi'), (e: Error & { status: number }) => e.status === 404);
});

test('resolve posts the confirmed summary once, with only the comment tool, then verifies it', async () => {
  const f = factory();
  const t = openThread(f, 'SHOP-14', ['Keep deleted notes?']);
  const { run, calls } = fakeClaude((prompt) => (prompt.startsWith('Post one comment') ? 'posted' : prompt.startsWith('List the comments') ? 'found' : 'ok'));
  const chat = new ChatService(f, run);
  await chat.send('SHOP-14', '30 days');
  const done = await chat.resolve('SHOP-14', '**Factory: questions resolved**\n\n1. Keep → 30 days');
  assert.equal(done.status, 'resolved');
  const [post, verify] = claudeCalls(calls).slice(1);
  assert.equal(flagOf(post, '--tools'), '', 'no built-in tools when posting');
  assert.equal(flagOf(post, '--allowedTools'), 'mcp__linear__create_comment');
  assert.ok(flagOf(post, '--disallowedTools').split(',').includes('mcp__linear__update_issue'));
  assert.ok(!post.args.includes('--agent'), 'posting is not the advisor');
  assert.ok(flagOf(post, '-p').includes('1. Keep → 30 days') && flagOf(post, '-p').includes(t.marker));
  assert.equal(flagOf(verify, '--allowedTools'), 'mcp__linear__list_comments');
  assert.equal(readThread(f, 'SHOP-14')?.summary, '**Factory: questions resolved**\n\n1. Keep → 30 days');
  await assert.rejects(chat.resolve('SHOP-14', 'again'), /already resolved/);
});

test('a retry after a lost answer checks the ticket first and never posts twice', async () => {
  const f = factory('jira');
  openThread(f, 'SHOP-15', ['q']);
  let posts = 0;
  let verifyAnswer = 'missing';
  const { run } = fakeClaude((prompt) => {
    if (prompt.startsWith('Post one comment')) {
      posts++;
      return 'posted';
    }
    return prompt.startsWith('List the comments') ? verifyAnswer : 'ok';
  });
  const chat = new ChatService(f, run);
  await chat.send('SHOP-15', 'answer');
  await assert.rejects(chat.resolve('SHOP-15', 'summary'), /could not be found/);
  assert.equal(posts, 1);
  verifyAnswer = 'found'; // the comment did land
  assert.equal((await chat.resolve('SHOP-15', 'summary')).status, 'resolved');
  assert.equal(posts, 1, 'not posted a second time');
});

test('the summary draft comes from the advisor and posts nothing', async () => {
  const f = factory();
  openThread(f, 'SHOP-16', ['q']);
  const { run, calls } = fakeClaude((prompt) => (prompt.startsWith('The developer wants to resolve') ? '**Factory: questions resolved**' : 'ok'));
  const chat = new ChatService(f, run);
  await assert.rejects(chat.draftSummary('SHOP-16'), /answer the questions/);
  await chat.send('SHOP-16', 'answer');
  assert.equal(await chat.draftSummary('SHOP-16'), '**Factory: questions resolved**');
  assert.equal(claudeCalls(calls).filter((c) => (c.args.includes('--allowedTools'))).length, 0);
  assert.equal(readThread(f, 'SHOP-16')?.status, 'open');
});

// ---- the routes -----------------------------------------------------------------------
let server: Server;
let port = 0;
let hub = '';
before(async () => {
  hub = factory();
  openThread(hub, 'SHOP-20', ['Keep deleted notes?']);
  const { run } = fakeClaude(() => 'advisor reply');
  const chat = new ChatService(hub, run);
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
