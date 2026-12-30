// The Factory UI client: one page. Compiled by tsc (make ui-build) and served by server.ts.
// Every string from the server can come from ticket text or the advisor: it is only ever
// set as text (h() uses textContent) and links are only made for http(s) URLs.

type StageId = 'intake' | 'planning' | 'approve' | 'build' | 'quality' | 'ship' | 'merge' | 'shipped';
type TicketState = 'working' | 'waiting' | 'queued' | 'blocked' | 'failed' | 'done' | 'stopped';

interface FactoryEvent {
  at: string;
  ticket: string;
  step: string;
  title?: string;
  note?: string;
}
interface Stage {
  id: StageId;
  label: string;
  kind: 'stage' | 'booth' | 'end';
  who: string;
  steps: string[];
  count: number;
  active: boolean;
  failed: boolean;
}
interface Ticket {
  id: string;
  title: string | null;
  url: string | null;
  step: string | null;
  stage: StageId | null;
  state: TicketState;
  boardStatus: string | null;
  updatedAt: string | null;
  stale: boolean;
  repos: { name: string; branch: string | null; pr: string | null; prState: string | null; checks: string | null }[];
  budget: { tokens: number; maxTokens: number; fixRounds: number; maxFixRounds: number; blocked: boolean; reason: string | null; costUsd: number };
  events: FactoryEvent[];
  evidence: { security: string | null; compliance: string | null };
}
interface State {
  generatedAt: string;
  sync: { at: string | null; error: string | null };
  project: { name: string; tracker: string; board: string; repos: { name: string; url: string; role: string }[] } | null;
  stages: Stage[];
  tickets: Ticket[];
  attention: { waiting: string[]; failed: string[]; stale: string[] };
  usage: { totals: { runs: number; input: number; output: number; cacheRead: number; cacheWrite: number; costUsd: number; firstPassRate: number | null }; byStep: { step: string; runs: number; minutes: number; tokens: number; costUsd: number }[] };
  feed: FactoryEvent[];
}
interface ChatMessage {
  role: 'human' | 'advisor';
  text: string;
  at: string;
}
interface Thread {
  ticket: string;
  title?: string;
  url?: string;
  status: 'open' | 'resolved' | 'done';
  questions: string[];
  messages: ChatMessage[];
  summary?: string;
  resolvedAt?: string;
}

type SettingValue = boolean | number | string | string[];
interface Setting {
  id: string;
  group: string;
  label: string;
  help: string;
  kind: 'boolean' | 'number' | 'text' | 'choice' | 'choices';
  options?: { value: string; label: string }[];
  min?: number;
  max?: number;
  value: SettingValue;
  default: SettingValue;
}
interface Settings {
  revision: string;
  settings: Setting[];
}

type Child = Node | string | number | null | undefined | false;

function h(tag: string, attrs: Record<string, string | boolean | ((e: Event) => void)> = {}, ...children: Child[]): HTMLElement {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (typeof v === 'function') el.addEventListener(k.replace(/^on/, ''), v);
    else if (v === true) el.setAttribute(k, '');
    else if (v !== false) el.setAttribute(k, v);
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

function link(url: string | null | undefined, text: string): Node {
  return url && /^https?:\/\//.test(url) ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, text) : document.createTextNode(text);
}

const fmt = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
const ago = (iso: string | null | undefined): string => {
  if (!iso) return '-';
  const m = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  return m < 1 ? 'now' : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};
const STATE_LABEL: Record<TicketState, string> = { working: 'working', waiting: 'needs you', queued: 'queued', blocked: 'blocked', failed: 'failed', done: 'shipped', stopped: 'stopped' };
const pill = (t: Ticket) => h('span', { class: `pill ${t.state}` }, STATE_LABEL[t.state]);

const TOKEN = document.querySelector<HTMLMetaElement>('meta[name="factory-token"]')?.content ?? '';
let state: State | null = null;
let chats: Thread[] = [];
let selectedStage: StageId | null = null;
/** What the drawer shows: a ticket's details, its chat, or the settings. */
let drawerView: { kind: 'ticket' | 'chat'; id: string } | { kind: 'settings' } | null = null;
let busy = false;
let chatError = '';
let draft: string | null = null;
let settings: Settings | null = null;
/** Changed in the form and not saved yet, by setting id. */
let edits = new Map<string, SettingValue>();
let settingsNote: { error: boolean; text: string } | null = null;
const main = document.getElementById('main')!;
const drawer = document.getElementById('drawer')!;

async function api<T>(p: string, body?: unknown): Promise<T> {
  const res = await fetch(p, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json', 'x-factory-token': TOKEN }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `${res.status} ${res.statusText}`);
  return data;
}

// ---- Factory floor ---------------------------------------------------------------

function building(s: Stage, tickets: Ticket[]): HTMLElement {
  const here = tickets.filter((t) => t.stage === s.id);
  let art: HTMLElement;
  if (s.kind === 'stage') {
    art = h('div', { class: `bldg${s.active ? ' active' : ''}${s.failed ? ' failed' : ''}`, 'aria-hidden': 'true' }, h('div', { class: 'chimney' }), h('div', { class: 'roof' }), h('div', { class: 'body' }, h('div', { class: 'win' }), h('div', { class: 'win' }), h('div', { class: 'win' })));
  } else if (s.kind === 'booth') {
    art = h('div', { class: `booth${s.count ? ' waiting' : ''}`, 'aria-hidden': 'true' }, s.count ? String(s.count) : '✓');
  } else {
    art = h('div', { class: 'end', 'aria-hidden': 'true' }, '⚑');
  }
  const dots = h('div', { class: 'dots' }, ...here.slice(0, 24).map((t) => h('span', { class: `dot ${t.state}`, title: `${t.id}: ${STATE_LABEL[t.state]}` })));
  return h(
    'button',
    {
      class: 'unit',
      'aria-pressed': String(selectedStage === s.id),
      'aria-label': `${s.label}: ${s.count} tickets`,
      onclick: () => {
        selectedStage = selectedStage === s.id ? null : s.id;
        render();
      },
    },
    h('div', { class: 'art' }, art),
    h('div', { class: 'label' }, s.label, s.kind === 'stage' ? h('span', { class: 'count' }, ` · ${s.count}`) : null),
    h('div', { class: 'who' }, s.who),
    dots,
  );
}

function ticketTable(tickets: Ticket[], empty: string): HTMLElement {
  if (!tickets.length) return h('p', { class: 'empty' }, empty);
  const open = (id: string) => openDrawer('ticket', id);
  return h(
    'div',
    { class: 'panel' },
    h(
      'table',
      {},
      h('thead', {}, h('tr', {}, h('th', {}, 'Ticket'), h('th', {}, 'Title'), h('th', {}, 'Step'), h('th', {}, 'State'), h('th', {}, 'Repos'), h('th', {}, 'Updated'))),
      h(
        'tbody',
        {},
        ...tickets.map((t) =>
          h(
            'tr',
            { class: 'row', tabindex: '0', onclick: () => open(t.id), onkeydown: (e: Event) => (e as KeyboardEvent).key === 'Enter' && open(t.id) },
            h('td', {}, h('code', {}, t.id)),
            h('td', {}, t.title ?? '-'),
            h('td', {}, t.step ?? t.boardStatus ?? '-'),
            h('td', {}, pill(t)),
            h('td', {}, t.repos.map((r) => r.name).join(', ') || '-'),
            h('td', {}, ago(t.updatedAt)),
          ),
        ),
      ),
    ),
  );
}

// ---- Needs you -----------------------------------------------------------------------

function needsYou(s: State): HTMLElement {
  const open = chats.filter((c) => c.status === 'open');
  const byId = (id: string) => s.tickets.find((t) => t.id === id);
  const WAIT: Record<string, [string, string]> = { 'plan-review': ['approve the plan', 'in the tracker'], 'in-review': ['review and merge the PRs', 'on GitHub'] };
  const rows: HTMLElement[] = [
    ...open.map((c) =>
      h(
        'li',
        { class: 'need' },
        h('span', { class: 'pill waiting' }, 'questions'),
        h('code', {}, c.ticket),
        h('span', { class: 'what' }, c.title ?? byId(c.ticket)?.title ?? '', h('span', { class: 'muted' }, ` · ${c.questions.length} open question${c.questions.length === 1 ? '' : 's'}`)),
        h('button', { class: 'primary', onclick: () => openDrawer('chat', c.ticket) }, c.messages.length ? 'Continue chat' : 'Answer in chat'),
      ),
    ),
    ...s.attention.waiting
      .map(byId)
      .filter((t): t is Ticket => !!t && !!WAIT[t.step ?? ''])
      .map((t) => {
        const [what, where] = WAIT[t.step ?? ''];
        const target = t.step === 'in-review' ? t.repos.find((r) => r.pr)?.pr ?? t.url : t.url;
        return h('li', { class: 'need' }, h('span', { class: 'pill waiting' }, 'you'), h('code', {}, t.id), h('span', { class: 'what' }, t.title ?? '', h('span', { class: 'muted' }, ` · ${what} ${where}`)), link(target, 'Open ↗'));
      }),
    ...s.attention.failed
      .map(byId)
      .filter((t): t is Ticket => !!t)
      .map((t) =>
        h('li', { class: 'need' }, h('span', { class: `pill ${t.state}` }, STATE_LABEL[t.state]), h('code', {}, t.id), h('span', { class: 'what' }, t.title ?? '', h('span', { class: 'muted' }, ` · ${t.budget.reason ?? t.events.at(-1)?.note ?? t.step ?? ''}`)), h('button', { onclick: () => openDrawer('ticket', t.id) }, 'Details')),
      ),
  ];
  return rows.length ? h('ul', { class: 'panel needs' }, ...rows) : h('p', { class: 'empty' }, 'Nothing needs you right now.');
}

// ---- Page ------------------------------------------------------------------------------

function page(s: State): HTMLElement {
  const stage = s.stages.find((x) => x.id === selectedStage);
  const list = stage ? s.tickets.filter((t) => t.stage === stage.id) : s.tickets.filter((t) => t.state !== 'done').slice(0, 20);
  const needCount = chats.filter((c) => c.status === 'open').length + s.attention.waiting.filter((id) => !chats.some((c) => c.ticket === id && c.status === 'open')).length + s.attention.failed.length;
  return h(
    'div',
    {},
    h('h2', {}, `Needs you${needCount ? ` (${needCount})` : ''}`),
    needsYou(s),
    h('h2', {}, 'Factory floor'),
    h('div', { class: 'floor' }, ...s.stages.map((x) => building(x, s.tickets))),
    h('div', { class: 'belt', 'aria-hidden': 'true' }),
    h('div', { class: 'legend' }, ...(['working', 'queued', 'waiting', 'stopped', 'blocked'] as TicketState[]).map((st) => h('span', {}, h('span', { class: `dot ${st}` }), STATE_LABEL[st]))),
    h('h2', {}, stage ? `${stage.label}${stage.steps.length > 1 ? ` (${stage.steps.join(', ')})` : ''}` : 'Tickets in the factory'),
    ticketTable(list, stage ? `Nothing in ${stage.label} right now.` : 'No tickets yet. Give one the claude label on the board, assign it to yourself, then run make pick.'),
    usageTable(s),
  );
}

function usageLine(s: State): string {
  const u = s.usage.totals;
  if (!u.runs) return 'no runs yet';
  return `${u.runs} runs · ${fmt.format(u.input + u.cacheWrite)} in / ${fmt.format(u.output)} out · $${u.costUsd.toFixed(2)}${u.firstPassRate === null ? '' : ` · ${u.firstPassRate}% passed checks first time`}`;
}

// ---- Drawer: ticket details or chat ------------------------------------------------------

function openDrawer(kind: 'ticket' | 'chat', id: string): void {
  if (!mayLeave()) return;
  drawerView = { kind, id };
  chatError = '';
  draft = null;
  renderDrawer();
}

function closeDrawer(): void {
  if (!mayLeave()) return;
  drawerView = null;
  renderDrawer();
}

// ---- Drawer: settings ----------------------------------------------------------------------

/** False when there are unsaved settings and the human wants to keep them. */
function mayLeave(): boolean {
  if (edits.size && !confirm('Discard the settings you have not saved?')) return false;
  edits = new Map();
  return true;
}

async function openSettings(): Promise<void> {
  if (busy || !mayLeave()) return;
  drawerView = { kind: 'settings' };
  settings = null;
  settingsNote = null;
  try {
    settings = await api<Settings>('/api/settings');
  } catch (e) {
    settingsNote = { error: true, text: (e as Error).message };
  }
  renderDrawer();
}

const sameValue = (a: SettingValue, b: SettingValue): boolean => JSON.stringify(a) === JSON.stringify(b);

function edit(s: Setting, v: SettingValue): void {
  if (sameValue(v, s.value)) edits.delete(s.id);
  else edits.set(s.id, v);
  settingsNote = null;
  drawer.querySelector('.save')?.replaceWith(saveBar());
}

const show = (s: Setting, v: SettingValue): string => {
  const name = (x: SettingValue): string => s.options?.find((o) => o.value === x)?.label ?? String(x);
  if (Array.isArray(v)) return v.map(name).join(', ') || 'none';
  return typeof v === 'boolean' ? (v ? 'on' : 'off') : typeof v === 'number' && s.id !== 'uiPort' ? v.toLocaleString('en') : name(v);
};

function control(s: Setting, value: SettingValue): HTMLElement {
  const common = { id: `set-${s.id}`, 'aria-describedby': `help-${s.id}` };
  const tick = (attrs: Record<string, string>, checked: boolean, changed: (on: boolean) => void): HTMLElement => {
    const box = h('input', { type: 'checkbox', ...attrs }) as HTMLInputElement;
    box.checked = checked;
    box.addEventListener('change', () => changed(box.checked));
    return box;
  };
  if (s.kind === 'boolean') return tick(common, value === true, (on) => edit(s, on));
  if (s.kind === 'choices') {
    const chosen = new Set(value as string[]);
    const order = (s.options ?? []).map((o) => o.value);
    const boxes = (s.options ?? []).map((o) =>
      h('label', { class: 'option' }, tick({}, chosen.has(o.value), (on) => {
        if (on) chosen.add(o.value);
        else chosen.delete(o.value);
        edit(s, order.filter((x) => chosen.has(x)));
      }), o.label),
    );
    return h('div', { class: 'control wide', role: 'group', 'aria-label': s.label, 'aria-describedby': `help-${s.id}` }, ...boxes);
  }
  if (s.kind === 'choice') {
    const select = h('select', common, ...(s.options ?? []).map((o) => h('option', { value: o.value }, o.label))) as HTMLSelectElement;
    select.value = String(value);
    select.addEventListener('change', () => edit(s, select.value));
    return select;
  }
  const number = s.kind === 'number';
  const input = h('input', { ...common, type: number ? 'number' : 'text', ...(number ? { min: String(s.min), max: String(s.max), step: '1' } : { maxlength: '40', autocapitalize: 'off', spellcheck: 'false' }) }) as HTMLInputElement;
  input.value = String(value);
  // An empty or partial number is sent as null, which the server refuses with the allowed range.
  input.addEventListener('input', () => edit(s, number ? input.valueAsNumber : input.value.trim()));
  return input;
}

function settingRow(s: Setting): HTMLElement {
  const value = edits.get(s.id) ?? s.value;
  const c = control(s, value);
  const reset = sameValue(value, s.default)
    ? null
    : h('button', { class: 'linkish reset', type: 'button', onclick: () => (edit(s, s.default), renderDrawer()) }, `Use default (${show(s, s.default)})`);
  if (reset && s.kind === 'choices') c.append(reset);
  return h(
    'div',
    { class: 'setting' },
    s.kind === 'choices' ? h('span', { class: 'name' }, s.label) : h('label', { for: `set-${s.id}` }, s.label),
    h('span', { class: 'help', id: `help-${s.id}` }, s.help),
    s.kind === 'choices' ? c : h('div', { class: 'control' }, c, reset),
  );
}

function saveBar(): HTMLElement {
  return h(
    'div',
    { class: 'save actions' },
    h('button', { class: 'primary', type: 'button', disabled: busy || !edits.size, onclick: () => void saveSettings() }, edits.size ? `Save ${edits.size} change${edits.size === 1 ? '' : 's'}` : 'Save'),
    settingsNote ? h('span', { class: settingsNote.error ? 'error' : 'ok', role: settingsNote.error ? 'alert' : 'status' }, settingsNote.text) : null,
  );
}

function settingsDrawer(): Child[] {
  const all = settings?.settings ?? [];
  return [
    h('h3', {}, 'Settings'),
    h('p', { class: 'muted' }, 'Saved in this factory\'s project.yaml, for you and, once you commit it, your team. They apply from the next make pick.'),
    ...[...new Set(all.map((s) => s.group))].flatMap((g) => [h('h2', {}, g), h('div', { class: 'panel' }, ...all.filter((s) => s.group === g).map(settingRow))]),
    settings ? saveBar() : h('p', { class: settingsNote ? 'error' : 'muted' }, settingsNote?.text ?? 'Loading…'),
  ];
}

async function saveSettings(): Promise<void> {
  if (busy || !settings || !edits.size) return;
  busy = true;
  renderDrawer();
  try {
    settings = await api<Settings>('/api/settings', { revision: settings.revision, values: Object.fromEntries(edits) });
    edits = new Map();
    settingsNote = { error: false, text: 'Saved. Commit project.yaml to share it with your team.' };
  } catch (e) {
    settingsNote = { error: true, text: (e as Error).message };
  } finally {
    busy = false;
    renderDrawer();
  }
}

const FLOW = ['triage', 'questions', 'needs-input', 'plan', 'plan-review', 'code', 'checks', 'review', 'compliance', 'pr', 'ci', 'in-review', 'merged'];

/** Where the tokens go, by step: what to look at first when a ticket costs too much. */
function usageTable(s: State): Node {
  const rows = s.usage.byStep;
  if (!rows.length) return document.createTextNode('');
  const cells = (tag: string, ...v: string[]) => h('tr', {}, ...v.map((x) => h(tag, {}, x)));
  return h('details', {}, h('summary', {}, 'Tokens by step'), h('div', { class: 'panel' }, h('table', {}, h('thead', {}, cells('th', 'Step', 'Runs', 'Tokens', 'Minutes', 'Cost')), h('tbody', {}, ...rows.map((r) => cells('td', r.step, String(r.runs), fmt.format(r.tokens), String(r.minutes), `$${r.costUsd.toFixed(2)}`))))));
}

function ticketDrawer(t: Ticket): Child[] {
  const seen = new Set(t.events.map((e) => e.step));
  const chat = chats.find((c) => c.ticket === t.id);
  return [
    h('div', {}, h('code', {}, t.id), ' ', pill(t)),
    h('h3', {}, t.title ?? 'Untitled'),
    h('div', {}, link(t.url, 'Open the ticket ↗'), chat ? h('button', { class: 'linkish', onclick: () => openDrawer('chat', t.id) }, chat.status === 'open' ? ' · Answer the questions' : ' · The questions chat') : null),
    h('div', { class: 'steps' }, ...FLOW.map((st) => h('span', { class: st === t.step ? 'now' : seen.has(st) ? 'done' : '' }, st))),
    h('h2', {}, 'Repos and pull requests'),
    t.repos.length
      ? h('div', { class: 'panel' }, h('table', {}, h('tbody', {}, ...t.repos.map((r) => h('tr', {}, h('td', {}, r.name), h('td', {}, h('code', {}, r.branch ?? '-')), h('td', {}, r.pr ? link(r.pr, 'PR ↗') : '-', r.prState ? h('span', { class: 'muted' }, ` ${r.prState}${r.prState === 'open' && r.checks ? ` · CI ${r.checks}` : ''}`) : null))))))
      : h('p', { class: 'empty' }, 'No worktrees or PRs yet.'),
    h('h2', {}, 'Budget'),
    h('p', {}, `${fmt.format(t.budget.tokens)} of ${fmt.format(t.budget.maxTokens)} tokens · fix rounds ${t.budget.fixRounds} of ${t.budget.maxFixRounds} · $${t.budget.costUsd.toFixed(2)}${t.budget.blocked ? ` · blocked: ${t.budget.reason ?? 'yes'}` : ''}`),
    h('h2', {}, 'Timeline'),
    t.events.length
      ? h('div', { class: 'panel' }, h('ul', { class: 'feed' }, ...[...t.events].reverse().map((e) => h('li', {}, h('time', {}, ago(e.at)), h('span', {}, e.step), e.note ? h('span', { class: 'muted' }, e.note) : null))))
      : h('p', { class: 'empty' }, 'No events yet.'),
    t.evidence.compliance || t.evidence.security ? h('h2', {}, 'Compliance evidence') : null,
    t.evidence.compliance || t.evidence.security ? h('pre', { class: 'evidence' }, [t.evidence.compliance, t.evidence.security].filter(Boolean).join('\n\n')) : null,
  ];
}

function chatDrawer(c: Thread): Child[] {
  const log = h(
    'div',
    { class: 'chatlog', 'aria-live': 'polite' },
    ...c.messages.map((m) => h('div', { class: `msg ${m.role}` }, h('div', { class: 'who' }, m.role === 'human' ? 'You' : 'Advisor', ' · ', ago(m.at)), h('div', { class: 'text' }, m.text))),
    busy ? h('div', { class: 'msg advisor pending' }, 'The advisor is thinking…') : null,
  );
  const intro = [
    h('div', {}, h('code', {}, c.ticket), ' ', h('span', { class: `pill ${c.status === 'open' ? 'waiting' : 'done'}` }, c.status === 'open' ? 'open questions' : 'resolved')),
    h('h3', {}, c.title ?? 'Questions before planning'),
    h('div', {}, link(c.url, 'Open the ticket ↗')),
    h('h2', {}, 'The advisor asks'),
    h('ol', { class: 'questions' }, ...c.questions.map((q) => h('li', {}, q))),
    h('p', { class: 'muted' }, 'This chat stays in the factory. Only the summary you confirm is posted on the ticket.'),
    h('h2', {}, 'Chat'),
    c.messages.length || busy ? log : h('p', { class: 'empty' }, 'Answer the questions, or ask the advisor what the code does today.'),
    chatError ? h('p', { class: 'error', role: 'alert' }, chatError) : null,
  ];
  if (c.status !== 'open') return [...intro, h('h2', {}, 'Summary posted on the ticket'), h('pre', { class: 'evidence' }, c.summary ?? '')];

  if (draft !== null) {
    const area = h('textarea', { rows: '14', 'aria-label': 'Summary to post on the ticket', maxlength: '8000' }) as HTMLTextAreaElement;
    area.value = draft;
    area.addEventListener('input', () => (draft = area.value));
    return [
      ...intro,
      h('h2', {}, 'Summary for the ticket'),
      h('p', { class: 'muted' }, 'Edit it if needed. Posting adds it as one comment on the ticket and lets the factory write the plan (make pick).'),
      area,
      h(
        'div',
        { class: 'actions' },
        h('button', { class: 'primary', disabled: busy, onclick: () => void act(c.ticket, 'resolve', { summary: area.value }) }, 'Post summary on the ticket'),
        h('button', { disabled: busy, onclick: () => ((draft = null), renderDrawer()) }, 'Back to the chat'),
      ),
    ];
  }

  const input = h('textarea', { rows: '3', placeholder: 'Your answer or question…', 'aria-label': 'Message to the advisor', maxlength: '4000' }) as HTMLTextAreaElement;
  const sendIt = () => {
    if (input.value.trim()) void act(c.ticket, 'message', { text: input.value });
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) sendIt();
  });
  return [
    ...intro,
    input,
    h(
      'div',
      { class: 'actions' },
      h('button', { class: 'primary', disabled: busy, onclick: sendIt }, 'Send'),
      h('button', { disabled: busy || !c.messages.length, title: 'The advisor drafts a summary for you to check', onclick: () => void act(c.ticket, 'summary', {}) }, 'Resolve…'),
      h('span', { class: 'muted' }, 'Ctrl/⌘ + Enter sends'),
    ),
  ];
}

async function act(ticket: string, action: 'message' | 'summary' | 'resolve', body: Record<string, string>): Promise<void> {
  if (busy) return;
  busy = true;
  chatError = '';
  renderDrawer();
  try {
    if (action === 'summary') {
      draft = (await api<{ draft: string }>(`/api/chat/${ticket}/summary`, body)).draft;
    } else {
      const t = await api<Thread>(`/api/chat/${ticket}/${action}`, body);
      chats = [t, ...chats.filter((c) => c.ticket !== t.ticket)];
      if (action === 'resolve') draft = null;
    }
  } catch (e) {
    chatError = (e as Error).message;
  } finally {
    busy = false;
    renderDrawer();
    render();
  }
}

function renderDrawer(): void {
  const v = drawerView;
  const chat = v?.kind === 'chat' ? chats.find((c) => c.ticket === v.id) : undefined;
  const ticket = v?.kind === 'ticket' ? state?.tickets.find((t) => t.id === v.id) : undefined;
  if (v?.kind === 'settings') {
    const at = drawer.hidden ? 0 : drawer.scrollTop;
    drawer.replaceChildren(h('button', { class: 'close', 'aria-label': 'Close', onclick: closeDrawer }, '×'), ...settingsDrawer().filter((c): c is Node => c instanceof Node));
    drawer.setAttribute('aria-label', 'Settings');
    drawer.hidden = false;
    drawer.scrollTop = at;
    return;
  }
  if (!chat && !ticket) {
    drawer.hidden = true;
    return;
  }
  // Don't wipe what the human is typing on a background refresh.
  const typing = drawer.contains(document.activeElement) && document.activeElement instanceof HTMLTextAreaElement;
  if (typing && !busy) return;
  drawer.replaceChildren(h('button', { class: 'close', 'aria-label': 'Close', onclick: closeDrawer }, '×'), ...(chat ? chatDrawer(chat) : ticketDrawer(ticket!)).filter((c): c is Node | string => c instanceof Node || typeof c === 'string'));
  drawer.setAttribute('aria-label', chat ? `Questions for ${chat.ticket}` : 'Ticket details');
  drawer.hidden = false;
  drawer.querySelector('.chatlog')?.scrollTo({ top: 1e9 });
}

function render(): void {
  if (!state) return;
  const s = state;
  document.getElementById('project')!.textContent = s.project ? `${s.project.name} · ${s.project.board}` : '';
  document.getElementById('usage')!.textContent = usageLine(s);
  document.getElementById('updated')!.textContent = s.sync.error ? `board not synced: ${s.sync.error}` : s.sync.at ? `board synced ${ago(s.sync.at)}` : 'board not synced yet';
  if (!s.project) {
    main.replaceChildren(h('p', { class: 'empty' }, 'This factory has no project yet. Run make init, then make scan and make graph.'));
    return;
  }
  main.replaceChildren(page(s));
  // The settings form is the human's: a refresh leaves it alone.
  if (drawerView && drawerView.kind !== 'settings') renderDrawer();
}

async function load(): Promise<void> {
  try {
    [state, chats] = await Promise.all([api<State>('/api/state'), api<Thread[]>('/api/chats')]);
    render();
  } catch (e) {
    console.error(e);
    document.getElementById('updated')!.textContent = `offline (${(e as Error).message})`;
  }
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && drawerView && !busy) closeDrawer();
});
document.getElementById('settings')!.addEventListener('click', () => void openSettings());
void load();
setInterval(() => void load(), 10_000);
