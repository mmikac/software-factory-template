// Linear through its GraphQL API. Queries checked against Linear's published schema
// (github.com/linear/linear, packages/sdk/src/schema.graphql).

import { replacePlan, statusOf, STATUSES, type BoardConfig, type FactoryStatus, type PlanSections, type RelatedTicket, type SubTicket, type Ticket, type TicketDetail, type TicketLink, type TrackerAdapter } from './adapter.ts';
import { callJson, TrackerError, type HttpOptions } from './http.ts';

const URL = 'https://api.linear.app/graphql';

// Linear limits a query by its size: page lengths multiplied together. The list runs every
// minute, so its pages are short and it leaves the descriptions out.
const ticket = (labels: number): string => `id identifier title url createdAt updatedAt priority
  state { name type } labels(first: ${labels}) { nodes { id name } } cycle { id }`;
const links = (n: number, more = ''): string => {
  const other = `identifier title url state { name type } ${more}`;
  return `parent { ${other} } children(first: ${n}) { nodes { ${other} } }
      relations(first: ${n}) { nodes { type relatedIssue { ${other} } } } inverseRelations(first: ${n}) { nodes { type issue { ${other} } } }`;
};

/** Every document the adapter sends; the test pins them, so a change is deliberate. */
export const DOCUMENTS = {
  setup: `query Setup($team: String!, $label: String!) {
    viewer { id name }
    teams(filter: { key: { eq: $team } }) { nodes { id key activeCycle { id } states(first: 100) { nodes { id name type } } } }
    issueLabels(filter: { name: { eqIgnoreCase: $label } }, first: 20) { nodes { id name team { key } } }
  }`,
  label: `query Label($name: String!) {
    issueLabels(filter: { name: { eqIgnoreCase: $name } }, first: 20) { nodes { id name team { key } } }
  }`,
  list: `query List($filter: IssueFilter!, $after: String) {
    issues(first: 25, after: $after, orderBy: createdAt, filter: $filter) { nodes { ${ticket(20)} ${links(10)} } pageInfo { hasNextPage endCursor } }
  }`,
  get: `query Get($id: String!, $after: String) {
    issue(id: $id) { ${ticket(50)} description assignee { isMe }
      ${links(20, 'description')}
      comments(first: 100, after: $after) { nodes { body createdAt user { name } botActor { name } } pageInfo { hasNextPage endCursor } }
    }
  }`,
  comment: `mutation Comment($input: CommentCreateInput!) { commentCreate(input: $input) { success } }`,
  update: `mutation Update($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }`,
  create: `mutation Create($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { identifier } } }`,
  addLabel: `mutation AddLabel($id: String!, $labelId: String!) { issueAddLabel(id: $id, labelId: $labelId) { success } }`,
  removeLabel: `mutation RemoveLabel($id: String!, $labelId: String!) { issueRemoveLabel(id: $id, labelId: $labelId) { success } }`,
} as const;

interface Page<T> {
  nodes: T[];
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
}
interface Label {
  id: string;
  name: string;
  team?: { key: string } | null;
}
interface Related {
  identifier: string;
  title: string;
  url: string;
  description?: string | null;
  state: { name: string; type: string };
}
interface Issue {
  id: string;
  identifier: string;
  title: string;
  url: string;
  createdAt: string;
  updatedAt: string;
  state: { name: string; type: string };
  labels: { nodes: Label[] };
  cycle: { id: string } | null;
  /** 1 urgent to 4 low; 0 none. */
  priority: number;
  parent?: Related | null;
  children?: { nodes: Related[] };
  relations?: { nodes: { type: string; relatedIssue: Related }[] };
  inverseRelations?: { nodes: { type: string; issue: Related }[] };
  description?: string | null;
  assignee?: { isMe: boolean } | null;
  comments?: Page<{ body: string; createdAt: string; user?: { name: string } | null; botActor?: { name?: string | null } | null }>;
}
interface Setup {
  viewer: { id: string; name: string };
  team: { id: string; activeCycle: { id: string } | null; states: { nodes: { id: string; name: string }[] } };
  label: Label | undefined;
}
interface GraphQLErrors {
  errors?: { message: string; extensions?: { code?: string; userPresentableMessage?: string } }[];
}

/** Every ticket this one is linked to, parent first. */
function linked(i: Issue): { kind: TicketLink['kind']; label: string; to: Related }[] {
  return [
    ...(i.parent ? [{ kind: 'parent' as const, label: 'parent', to: i.parent }] : []),
    ...(i.children?.nodes ?? []).map((to) => ({ kind: 'child' as const, label: 'sub-ticket', to })),
    ...(i.relations?.nodes ?? []).map((r) => ({ kind: r.type === 'blocks' ? ('blocks' as const) : ('related' as const), label: r.type, to: r.relatedIssue })),
    ...(i.inverseRelations?.nodes ?? []).map((r) => (r.type === 'blocks' ? { kind: 'blocked_by' as const, label: 'is blocked by', to: r.issue } : { kind: 'related' as const, label: `${r.type} (from the other ticket)`, to: r.issue })),
  ];
}
const related = (i: Issue): RelatedTicket[] => linked(i).map(({ label, to }) => ({ id: to.identifier, relation: label, title: to.title, statusName: to.state.name, description: to.description ?? '' }));

export class LinearAdapter implements TrackerAdapter {
  private readonly key: string;
  private readonly cfg: BoardConfig;
  private readonly http: HttpOptions;
  private setupOnce?: Promise<Setup>;

  constructor(key: string, cfg: BoardConfig, http: HttpOptions = {}) {
    this.key = key;
    this.cfg = cfg;
    this.http = http;
  }

  private async send<T>(name: keyof typeof DOCUMENTS, variables: Record<string, unknown>): Promise<T> {
    const query = DOCUMENTS[name];
    const r = await callJson<{ data?: T } & GraphQLErrors>(`Linear ${name}`, URL, { method: 'POST', headers: { authorization: this.key }, body: { query, variables } }, {
      ...this.http,
      readOnly: query.startsWith('query'),
      limited: (_status, body) => !!(body as GraphQLErrors | undefined)?.errors?.some((e) => e.extensions?.code === 'RATELIMITED'),
    });
    if (r?.errors?.length || !r?.data) {
      throw new TrackerError(400, `Linear ${name}: ${r?.errors?.map((e) => e.extensions?.userPresentableMessage ?? e.message).join('; ') || 'empty answer'}`);
    }
    return r.data;
  }

  /** Runs a mutation and fails when Linear says it did nothing. */
  private async mutate(name: 'comment' | 'update' | 'addLabel' | 'removeLabel', variables: Record<string, unknown>): Promise<void> {
    const [result] = Object.values(await this.send<Record<string, { success: boolean }>>(name, variables));
    if (!result?.success) throw new TrackerError(400, `Linear ${name}: not carried out`);
  }

  private mine(labels: Label[]): Label | undefined {
    return labels.find((l) => l.team?.key === this.cfg.board.team) ?? labels.find((l) => !l.team);
  }

  private setup(): Promise<Setup> {
    this.setupOnce ??= this.send<{ viewer: Setup['viewer']; teams: { nodes: Setup['team'][] }; issueLabels: { nodes: Label[] } }>('setup', { team: this.cfg.board.team, label: this.cfg.label }).then((d) => {
      const [team] = d.teams.nodes;
      if (!team) throw new TrackerError(404, `Linear has no team with key ${this.cfg.board.team} that this API key can see`);
      return { viewer: d.viewer, team, label: this.mine(d.issueLabels.nodes) };
    });
    return this.setupOnce;
  }

  private ticket(i: Issue, activeCycle: string | undefined): Ticket {
    return {
      id: i.identifier,
      title: i.title,
      url: i.url,
      status: statusOf(i.state.name, this.cfg.statuses),
      statusName: i.state.name,
      labels: i.labels.nodes.map((l) => l.name),
      scope: !i.cycle ? 'backlog' : i.cycle.id === activeCycle ? 'active' : 'other',
      links: linked(i).map(({ kind, label, to }) => ({ kind, label, id: to.identifier, title: to.title, url: to.url, statusName: to.state.name, done: ['completed', 'canceled'].includes(to.state.type) })),
      createdAt: i.createdAt,
      updatedAt: i.updatedAt,
    };
  }

  async check(): Promise<{ user: string; missingStatuses: string[] }> {
    const s = await this.setup();
    const names = s.team.states.nodes.map((n) => n.name.toLowerCase());
    return { user: s.viewer.name, missingStatuses: STATUSES.map((k) => this.cfg.statuses[k]).filter((n) => !names.includes(n.toLowerCase())) };
  }

  async listTickets(): Promise<Ticket[]> {
    const { team } = await this.setup();
    const filter = {
      team: { key: { eq: this.cfg.board.team } },
      assignee: { isMe: { eq: true } },
      state: { type: { nin: ['completed', 'canceled'] } },
      ...(this.cfg.label && { labels: { name: { eqIgnoreCase: this.cfg.label } } }),
    };
    const out: Issue[] = [];
    let after: string | null = null;
    do {
      const d: { issues: Page<Issue> } = await this.send('list', { filter, after });
      out.push(...d.issues.nodes);
      after = d.issues.pageInfo.hasNextPage ? d.issues.pageInfo.endCursor : null;
    } while (after);
    const rank = (i: Issue): number => i.priority || 5;
    return out.sort((a, b) => rank(a) - rank(b) || a.createdAt.localeCompare(b.createdAt)).map((i) => this.ticket(i, team.activeCycle?.id));
  }

  async getTicket(id: string): Promise<TicketDetail> {
    const { team } = await this.setup();
    const comments: TicketDetail['comments'] = [];
    let after: string | null = null;
    let issue: Issue;
    do {
      ({ issue } = await this.send<{ issue: Issue }>('get', { id, after }));
      const page = issue.comments;
      for (const c of page?.nodes ?? []) comments.push({ author: c.user?.name ?? c.botActor?.name ?? 'unknown', body: c.body, createdAt: c.createdAt });
      after = page?.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
    } while (after);
    comments.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return { ...this.ticket(issue, team.activeCycle?.id), mine: !!issue.assignee?.isMe, description: issue.description ?? '', comments, related: related(issue) };
  }

  async comment(id: string, body: string): Promise<void> {
    await this.mutate('comment', { input: { issueId: id, body } });
  }

  async setStatus(id: string, status: FactoryStatus): Promise<void> {
    const name = this.cfg.statuses[status];
    const state = (await this.setup()).team.states.nodes.find((s) => s.name.toLowerCase() === name.toLowerCase());
    if (!state) throw new TrackerError(404, `Linear team ${this.cfg.board.team} has no status '${name}' (SETUP.md section 3)`);
    await this.mutate('update', { id, input: { stateId: state.id } });
  }

  async writePlan(id: string, sections: PlanSections): Promise<void> {
    const { description } = await this.getTicket(id);
    await this.mutate('update', { id, input: { description: replacePlan(description, sections) } });
  }

  private async labelId(name: string): Promise<string> {
    const d = await this.send<{ issueLabels: { nodes: Label[] } }>('label', { name });
    const l = this.mine(d.issueLabels.nodes);
    if (!l) throw new TrackerError(404, `Linear has no label '${name}' (SETUP.md section 3)`);
    return l.id;
  }

  async addLabel(id: string, label: string): Promise<void> {
    await this.mutate('addLabel', { id, labelId: await this.labelId(label) });
  }

  async removeLabel(id: string, label: string): Promise<void> {
    await this.mutate('removeLabel', { id, labelId: await this.labelId(label) });
  }

  async createSubTicket(parentId: string, input: SubTicket): Promise<string> {
    const { team, viewer, label } = await this.setup();
    const todo = team.states.nodes.find((s) => s.name.toLowerCase() === this.cfg.statuses.todo.toLowerCase());
    const d = await this.send<{ issueCreate: { success: boolean; issue: { identifier: string } | null } }>('create', {
      input: { teamId: team.id, parentId, assigneeId: viewer.id, ...(todo && { stateId: todo.id }), ...(label && { labelIds: [label.id] }), ...input },
    });
    if (!d.issueCreate.issue) throw new TrackerError(400, 'Linear create: not carried out');
    return d.issueCreate.issue.identifier;
  }
}
