// Tests for the clarification chat's threads and texts (scripts/factory/chat.ts).
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { commentBody, chatPrompt, listThreads, openNote, openThread, readThread, validateMessage, validateSummary, writeThread } from './chat.ts';

function factory(): string {
  const f = mkdtempSync(path.join(tmpdir(), 'chat-'));
  writeFileSync(path.join(f, 'project.yaml'), 'name: shop\ntracker: linear\nboard: { team: SHOP }\nkeys: [SHOP]\nrepos: []\n');
  return f;
}

test('openThread starts a thread for a ticket on this board; a second open adds questions', () => {
  const f = factory();
  const t = openThread(f, 'shop-12', ['Keep deleted notes?'], { title: 'Notes', url: 'https://linear.app/a/SHOP-12' });
  assert.equal(t.ticket, 'SHOP-12');
  assert.equal(t.status, 'open');
  assert.match(t.marker, /^factory-chat:SHOP-12:[0-9a-f]{8}$/);
  const again = openThread(f, 'SHOP-12', ['Who may export?']);
  assert.equal(again.sessionId, t.sessionId, 'same chat');
  assert.deepEqual(readThread(f, 'SHOP-12')?.questions, ['Keep deleted notes?', 'Who may export?']);
});

test('openThread refuses tickets of other boards, bad ids and no questions; drops unsafe URLs', () => {
  const f = factory();
  assert.throws(() => openThread(f, 'OPS-1', ['q']), /not on this project's board/);
  assert.throws(() => readThread(f, '../../etc/passwd'), /not a ticket id/);
  assert.throws(() => openThread(f, 'SHOP-1', []), /at least one/);
  assert.equal(openThread(f, 'SHOP-2', ['q'], { url: 'javascript:alert(1)' }).url, undefined);
});

test('the ticket only gets a short note and the summary, never the conversation', () => {
  const f = factory();
  const t = openThread(f, 'SHOP-3', ['Keep deleted notes?', 'Who may export?']);
  const note = openNote(t);
  assert.match(note, /2 open questions/);
  assert.match(note, /answered in the factory's chat/);
  const body = commentBody(t, '**Factory: questions resolved**\n\n### Answers\n1. Keep → 30 days');
  assert.ok(body.includes(t.marker), 'the marker lets the factory find the comment again');
});

test('the ticket and code background is only sent with the first message', () => {
  const f = factory();
  const t = openThread(f, 'SHOP-4', ['q']);
  assert.match(chatPrompt(t, 'hi', 'THE TICKET'), /THE TICKET[\s\S]*hi/);
  assert.doesNotMatch(chatPrompt({ ...t, started: true }, 'hi', 'THE TICKET'), /THE TICKET/);
});

test('listThreads leaves out finished ones', () => {
  const f = factory();
  writeThread(f, { ...openThread(f, 'SHOP-5', ['q']), status: 'done' });
  openThread(f, 'SHOP-6', ['q']);
  assert.deepEqual(listThreads(f).map((t) => t.ticket), ['SHOP-6']);
});

test('messages and summaries are bounded and never empty', () => {
  assert.throws(() => validateMessage('  '), /empty/);
  assert.throws(() => validateMessage(42), /empty/);
  assert.throws(() => validateMessage('x'.repeat(4001)), /longer than/);
  assert.equal(validateMessage(' 30 days '), '30 days');
  assert.throws(() => validateSummary(''), /empty/);
  assert.throws(() => validateSummary('x'.repeat(8001)), /longer than/);
});
