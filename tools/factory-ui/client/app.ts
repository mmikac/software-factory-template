// The Factory UI client. Compiled by tsc (make ui-build) and served by server.ts.
// Every string from the server can come from ticket text: it is only ever set as
// text (h() uses textContent) and links are only made for http(s) URLs.

type StageId = 'intake' | 'planning' | 'approve' | 'build' | 'quality' | 'ship' | 'merge' | 'shipped';
type TicketState = 'working' | 'waiting' | 'blocked' | 'failed' | 'done' | 'idle';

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
  updatedAt: string | null;
  stale: boolean;
  repos: { name: string; branch: string | null; pr: string | null }[];
  budget: { tokens: number; maxTokens: number; fixRounds: number; maxFixRounds: number; blocked: boolean; reason: string | null; costUsd: number };
  events: FactoryEvent[];
  evidence: { security: string | null; compliance: string | null };
}
interface State {
  generatedAt: string;
  projects: { name: string; tracker: string; repos: { name: string; url: string; role: string }[] }[];
  project: string | null;
  stages: Stage[];
  tickets: Ticket[];
  attention: { waiting: string[]; failed: string[]; stale: string[] };
  usage: {
    totals: { runs: number; input: number; output: number; cacheRead: number; cacheWrite: number; costUsd: number; firstPassRate: number | null };
    byDay: { day: string; input: number; output: number; costUsd: number }[];
    byModel: { model: string; input: number; output: number; costUsd: number }[];
    byAgent: { agent: string; runs: number; minutes: number }[];
  };
  feed: FactoryEvent[];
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

function link(url: string | null, text: string): Node {
  return url && /^https?:\/\//.test(url) ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, text) : document.createTextNode(text);
}

const fmt = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
const ago = (iso: string | null): string => {
  if (!iso) return '-';
  const m = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  return m < 1 ? 'now' : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};
const STATE_LABEL: Record<TicketState, string> = { working: 'working', waiting: 'needs you', blocked: 'blocked', failed: 'failed', done: 'shipped', idle: 'stale' };
const pill = (t: Ticket) => h('span', { class: `pill ${t.state}` }, STATE_LABEL[t.state]);

let state: State | null = null;
let tab = 'floor';
let selectedStage: StageId | null = null;
let openTicket: string | null = null;
const main = document.getElementById('main')!;
const drawer = document.getElementById('drawer')!;
const select = document.getElementById('project') as HTMLSelectElement;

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
            { class: 'row', tabindex: '0', onclick: () => openDrawer(t.id), onkeydown: (e: Event) => (e as KeyboardEvent).key === 'Enter' && openDrawer(t.id) },
            h('td', {}, h('code', {}, t.id)),
            h('td', {}, t.title ?? '-'),
            h('td', {}, t.step ?? '-'),
            h('td', {}, pill(t)),
            h('td', {}, t.repos.map((r) => r.name).join(', ') || '-'),
            h('td', {}, ago(t.updatedAt)),
          ),
        ),
      ),
    ),
  );
}

function floorView(s: State): HTMLElement {
  const stage = s.stages.find((x) => x.id === selectedStage);
  const list = stage ? s.tickets.filter((t) => t.stage === stage.id) : s.tickets.filter((t) => t.state !== 'done').slice(0, 20);
  return h(
    'div',
    {},
    h('div', { class: 'floor' }, ...s.stages.map((x) => building(x, s.tickets))),
    h('div', { class: 'belt', 'aria-hidden': 'true' }),
    h(
      'div',
      { class: 'legend' },
      ...(['working', 'waiting', 'blocked', 'idle'] as TicketState[]).map((st) => h('span', {}, h('span', { class: `dot ${st}` }), STATE_LABEL[st])),
    ),
    h('h2', {}, stage ? `${stage.label}${stage.steps.length > 1 ? ` (${stage.steps.join(', ')})` : ''}` : 'Tickets in the factory'),
    ticketTable(list, stage ? `Nothing in ${stage.label} right now.` : 'No tickets yet. Start one with make claude, then /pick <ID>.'),
    h('h2', {}, 'Recent activity'),
    s.feed.length
      ? h(
          'div',
          { class: 'panel' },
          h('ul', { class: 'feed' }, ...s.feed.slice(0, 15).map((e) => h('li', {}, h('time', {}, ago(e.at)), h('button', { onclick: () => openDrawer(e.ticket) }, h('code', {}, e.ticket)), h('span', {}, e.step), e.note ? h('span', { style: 'color:var(--muted)' }, e.note) : null))),
        )
      : h('p', { class: 'empty' }, 'No activity yet.'),
  );
}

// ---- Needs attention -----------------------------------------------------------------

function attentionView(s: State): HTMLElement {
  const by = (ids: string[]) => s.tickets.filter((t) => ids.includes(t.id));
  const block = (title: string, ids: string[], empty: string, why: (t: Ticket) => string) =>
    h(
      'section',
      {},
      h('h2', {}, `${title} (${ids.length})`),
      ids.length
        ? h(
            'div',
            { class: 'panel' },
            h(
              'table',
              {},
              h(
                'tbody',
                {},
                ...by(ids).map((t) =>
                  h('tr', { class: 'row', onclick: () => openDrawer(t.id) }, h('td', {}, h('code', {}, t.id), h('div', {}, t.title ?? '')), h('td', {}, why(t)), h('td', {}, t.url ? link(t.url, 'ticket ↗') : '', ...t.repos.filter((r) => r.pr).map((r) => h('div', {}, link(r.pr, `${r.name} PR ↗`))))),
                ),
              ),
            ),
          )
        : h('p', { class: 'empty' }, empty),
    );
  const WAIT: Record<string, string> = { 'needs-input': 'answer the questions', 'plan-review': 'approve the plan', 'in-review': 'review and merge the PRs' };
  return h(
    'div',
    { class: 'grid3' },
    block('Waiting for you', s.attention.waiting, 'Nothing waits for you.', (t) => WAIT[t.step ?? ''] ?? t.step ?? ''),
    block('Failed or blocked', s.attention.failed, 'Nothing failed.', (t) => t.budget.reason ?? t.events[t.events.length - 1]?.note ?? t.step ?? ''),
    block('Stale (no activity for 48 h)', s.attention.stale, 'Nothing is stale.', (t) => `${t.step ?? '-'} · ${ago(t.updatedAt)}`),
  );
}

// ---- Usage & projects ----------------------------------------------------------------

function usageView(s: State): HTMLElement {
  const u = s.usage;
  const tile = (k: string, v: string) => h('div', { class: 'tile' }, h('div', { class: 'k' }, k), h('div', { class: 'v' }, v));
  const maxDay = Math.max(1, ...u.byDay.map((d) => d.input + d.output));
  const proj = s.projects.find((p) => p.name === s.project);
  return h(
    'div',
    {},
    h(
      'div',
      { class: 'tiles' },
      tile('Runs', String(u.totals.runs)),
      tile('Tokens in', fmt.format(u.totals.input + u.totals.cacheWrite)),
      tile('Tokens out', fmt.format(u.totals.output)),
      tile('Cache reads', fmt.format(u.totals.cacheRead)),
      tile('Cost', `$${u.totals.costUsd.toFixed(2)}`),
      tile('Passed checks first time', u.totals.firstPassRate === null ? '-' : `${u.totals.firstPassRate}%`),
    ),
    h('h2', {}, `Tokens per day, last ${u.byDay.length} days (in + out)`),
    u.totals.runs
      ? h(
          'div',
          { class: 'panel' },
          h('div', { class: 'chart', role: 'img', 'aria-label': 'Tokens per day; the table below has the values' }, ...u.byDay.map((d) => {
            const bar = h('div', { class: 'bar', title: `${d.day}: ${fmt.format(d.input)} in, ${fmt.format(d.output)} out, $${d.costUsd.toFixed(2)}` });
            bar.style.height = `${Math.max(2, ((d.input + d.output) / maxDay) * 100)}%`;
            return bar;
          })),
          h('div', { class: 'axis' }, h('span', {}, u.byDay[0].day), h('span', {}, `max ${fmt.format(maxDay)}`), h('span', {}, u.byDay[u.byDay.length - 1].day)),
        )
      : h('p', { class: 'empty' }, 'No runs recorded yet. Usage comes from make pick runs.'),
    h(
      'div',
      { class: 'grid3' },
      h('section', {}, h('h2', {}, 'By model'), table(['Model', 'In', 'Out', 'Cost'], u.byModel.map((m) => [m.model, fmt.format(m.input), fmt.format(m.output), `$${m.costUsd.toFixed(2)}`]))),
      h('section', {}, h('h2', {}, 'By agent'), table(['Agent', 'Runs', 'Minutes'], u.byAgent.map((a) => [a.agent, String(a.runs), String(a.minutes)]))),
      h(
        'section',
        {},
        h('h2', {}, `Repos of ${s.project ?? '-'}`),
        table(['Repo', 'Role'], (proj?.repos ?? []).map((r) => [link(r.url, r.name), r.role])),
      ),
    ),
    h('h2', {}, 'Budgets per ticket'),
    table(
      ['Ticket', 'Tokens', 'Fix rounds', 'Cost', 'State'],
      s.tickets.filter((t) => t.budget.tokens || t.budget.fixRounds).map((t) => {
        const share = Math.min(1, t.budget.tokens / t.budget.maxTokens);
        const meter = h('div', { class: `meter${share > 0.8 ? ' hot' : ''}`, title: `${fmt.format(t.budget.tokens)} of ${fmt.format(t.budget.maxTokens)}` }, h('div', {}));
        (meter.firstChild as HTMLElement).style.width = `${share * 100}%`;
        return [h('code', {}, t.id), h('div', {}, meter, `${fmt.format(t.budget.tokens)} / ${fmt.format(t.budget.maxTokens)}`), `${t.budget.fixRounds} / ${t.budget.maxFixRounds}`, `$${t.budget.costUsd.toFixed(2)}`, pill(t)];
      }),
    ),
  );
}

function table(head: string[], rows: (Node | string)[][]): HTMLElement {
  if (!rows.length) return h('p', { class: 'empty' }, 'No data yet.');
  return h('div', { class: 'panel' }, h('table', {}, h('thead', {}, h('tr', {}, ...head.map((x) => h('th', {}, x)))), h('tbody', {}, ...rows.map((r) => h('tr', {}, ...r.map((c) => h('td', {}, c)))))));
}

// ---- Ticket drawer -----------------------------------------------------------------

const FLOW = ['triage', 'questions', 'plan', 'plan-review', 'tests', 'code', 'checks', 'review', 'compliance', 'pr', 'ci', 'in-review', 'merged'];

function openDrawer(id: string): void {
  openTicket = id;
  renderDrawer();
}

function renderDrawer(): void {
  const t = state?.tickets.find((x) => x.id === openTicket);
  if (!t) {
    drawer.hidden = true;
    return;
  }
  const seen = new Set(t.events.map((e) => e.step));
  drawer.replaceChildren(
    h('button', { class: 'close', 'aria-label': 'Close', onclick: () => ((openTicket = null), renderDrawer()) }, '×'),
    h('div', {}, h('code', {}, t.id), ' ', pill(t)),
    h('h3', {}, t.title ?? 'Untitled'),
    h('div', {}, link(t.url, 'Open the ticket ↗')),
    h('div', { class: 'steps' }, ...FLOW.map((st) => h('span', { class: st === t.step ? 'now' : seen.has(st) ? 'done' : '' }, st))),
    h('h2', {}, 'Repos and pull requests'),
    t.repos.length ? table(['Repo', 'Branch', 'PR'], t.repos.map((r) => [r.name, r.branch ?? '-', r.pr ? link(r.pr, 'PR ↗') : '-'])) : h('p', { class: 'empty' }, 'No worktrees or PRs yet.'),
    h('h2', {}, 'Budget'),
    h(
      'dl',
      { class: 'kv' },
      h('dt', {}, 'Tokens'),
      h('dd', {}, `${fmt.format(t.budget.tokens)} of ${fmt.format(t.budget.maxTokens)}`),
      h('dt', {}, 'Fix rounds'),
      h('dd', {}, `${t.budget.fixRounds} of ${t.budget.maxFixRounds}`),
      h('dt', {}, 'Cost'),
      h('dd', {}, `$${t.budget.costUsd.toFixed(2)}`),
      t.budget.blocked ? h('dt', {}, 'Blocked') : null,
      t.budget.blocked ? h('dd', {}, t.budget.reason ?? 'yes') : null,
    ),
    h('h2', {}, 'Timeline'),
    t.events.length
      ? h('div', { class: 'panel' }, h('ul', { class: 'feed' }, ...[...t.events].reverse().map((e) => h('li', {}, h('time', {}, ago(e.at)), h('span', {}, e.step), e.note ? h('span', { style: 'color:var(--muted)' }, e.note) : null))))
      : h('p', { class: 'empty' }, 'No events yet.'),
    h('h2', {}, 'Compliance evidence'),
    t.evidence.compliance || t.evidence.security
      ? h('pre', { class: 'evidence' }, [t.evidence.compliance, t.evidence.security].filter(Boolean).join('\n\n'))
      : h('p', { class: 'empty' }, 'Written when the ticket reaches Quality.'),
  );
  drawer.hidden = false;
}

// ---- Shell ----------------------------------------------------------------------------

function render(): void {
  if (!state) return;
  const s = state;
  select.replaceChildren(...s.projects.map((p) => h('option', { value: p.name, selected: p.name === s.project }, `${p.name} (${p.tracker})`)));
  select.hidden = s.projects.length === 0;
  const att = s.attention.waiting.length + s.attention.failed.length;
  const badge = document.getElementById('att-count')!;
  badge.hidden = att === 0;
  badge.textContent = String(att);
  document.getElementById('updated')!.textContent = `updated ${new Date(s.generatedAt).toLocaleTimeString()}`;
  for (const b of document.querySelectorAll<HTMLButtonElement>('nav button')) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
  if (!s.projects.length) {
    main.replaceChildren(h('p', { class: 'empty' }, 'No project linked yet. Run make add-project, then make scan and make graph.'));
    return;
  }
  main.replaceChildren(tab === 'floor' ? floorView(s) : tab === 'attention' ? attentionView(s) : usageView(s));
  if (openTicket) renderDrawer();
}

async function load(): Promise<void> {
  const q = select.value || new URLSearchParams(location.search).get('project') || '';
  try {
    const res = await fetch(`/api/state${q ? `?project=${encodeURIComponent(q)}` : ''}`);
    if (!res.ok) throw new Error(`${res.status}`);
    state = (await res.json()) as State;
    render();
  } catch (e) {
    document.getElementById('updated')!.textContent = `offline (${(e as Error).message})`;
  }
}

for (const b of document.querySelectorAll<HTMLButtonElement>('nav button')) {
  b.addEventListener('click', () => {
    tab = b.dataset.tab ?? 'floor';
    render();
  });
}
select.addEventListener('change', () => {
  selectedStage = null;
  openTicket = null;
  drawer.hidden = true;
  void load();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && openTicket) {
    openTicket = null;
    renderDrawer();
  }
});
void load();
setInterval(() => void load(), 10_000);
