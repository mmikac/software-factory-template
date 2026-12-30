// Jira Cloud through its REST API v3 (basic auth: account email + API token).
// A scoped token only works through Atlassian's gateway: set board.cloud_id in project.yaml.

import { statusOf, STATUSES, type BoardConfig, type FactoryStatus, type PlanSections, type RelatedTicket, type SubTicket, type Ticket, type TicketDetail, type TicketLink, type TrackerAdapter } from './adapter.ts';
import { replacePlanAdf, toAdf, toMarkdown, type AdfDoc } from './adf.ts';
import { callJson, TrackerError, type HttpOptions } from './http.ts';

const FIELDS = ['summary', 'status', 'issuetype', 'parent', 'subtasks', 'issuelinks', 'labels', 'created', 'updated'];

interface IssueType {
  name: string;
  subtask?: boolean;
}
/** What Jira embeds for a linked issue: no description, so it is fetched. */
interface Linked {
  key: string;
  fields: { summary: string; status: { name: string; statusCategory?: { key: string } }; issuetype?: IssueType };
}
interface IssueLink {
  type: { name?: string; inward: string; outward: string };
  inwardIssue?: Linked;
  outwardIssue?: Linked;
}
interface Issue {
  key: string;
  fields: { summary: string; status: { name: string }; issuetype?: IssueType; labels: string[]; created: string; updated: string; description?: AdfDoc | null; parent?: Linked; subtasks?: Linked[]; issuelinks?: IssueLink[] };
}
interface Comment {
  author?: { displayName?: string };
  body: AdfDoc;
  created: string;
}
interface Transition {
  id: string;
  to: { name: string };
}

const quote = (s: string): string => `"${s.replace(/[\\"]/g, '\\$&')}"`;
/** The type's name, so that it also works where the relation's words are translated. */
function linkKind(l: IssueLink): TicketLink['kind'] {
  const words = l.outwardIssue ? l.type.outward : l.type.inward;
  if (/blocked by|depends on/i.test(words)) return 'blocked_by';
  if (/^blocks\b|depended on by/i.test(words)) return 'blocks';
  if (l.type.name?.toLowerCase() === 'blocks') return l.outwardIssue ? 'blocks' : 'blocked_by';
  return 'related';
}

/** Every ticket this one is linked to, parent first. */
function linked({ fields: f }: Issue): { kind: TicketLink['kind']; label: string; to: Linked }[] {
  return [
    ...(f.parent ? [{ kind: 'parent' as const, label: 'parent', to: f.parent }] : []),
    ...(f.subtasks ?? []).map((to) => ({ kind: 'child' as const, label: 'sub-ticket', to })),
    ...(f.issuelinks ?? []).flatMap((l) => {
      const to = l.outwardIssue ?? l.inwardIssue;
      return to ? [{ kind: linkKind(l), label: l.outwardIssue ? l.type.outward : l.type.inward, to }] : [];
    }),
  ];
}

const iso = (s: string): string => new Date(s).toISOString();

export class JiraAdapter implements TrackerAdapter {
  private readonly auth: string;
  private readonly cfg: BoardConfig;
  private readonly http: HttpOptions;
  private readonly api: string;

  constructor(email: string, token: string, cfg: BoardConfig, http: HttpOptions = {}) {
    this.auth = `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}`;
    this.cfg = cfg;
    this.http = http;
    this.api = cfg.board.cloud_id ? `https://api.atlassian.com/ex/jira/${encodeURIComponent(cfg.board.cloud_id)}/rest/api/3` : `https://${cfg.board.site}/rest/api/3`;
  }

  /** `read` marks a POST that changes nothing (search), so it may be retried. */
  private call<T>(method: string, route: string, body?: unknown, read = method === 'GET'): Promise<T> {
    return callJson<T>(`Jira ${method} ${route.split('?')[0]}`, this.api + route, { method, headers: { authorization: this.auth }, body }, { ...this.http, readOnly: read });
  }

  private issue(id: string, rest = ''): string {
    return `/issue/${encodeURIComponent(id)}${rest}`;
  }

  private async search(jql: string, fields: string[]): Promise<Issue[]> {
    const out: Issue[] = [];
    let nextPageToken: string | undefined;
    do {
      const r = await this.call<{ issues: Issue[]; nextPageToken?: string }>('POST', '/search/jql', { jql, fields, maxResults: 100, ...(nextPageToken && { nextPageToken }) }, true);
      out.push(...r.issues);
      nextPageToken = r.nextPageToken;
    } while (nextPageToken);
    return out;
  }

  /** Which of `jql`'s tickets are in an open sprint, and which in none. A board without sprints: all active. */
  private async scopes(jql: string): Promise<(id: string) => Ticket['scope']> {
    try {
      const [open, none] = await Promise.all([this.search(`${jql} AND sprint in openSprints()`, ['status']), this.search(`${jql} AND sprint is EMPTY`, ['status'])]);
      const [active, backlog] = [new Set(open.map((i) => i.key)), new Set(none.map((i) => i.key))];
      return (id) => (active.has(id) ? 'active' : backlog.has(id) ? 'backlog' : 'other');
    } catch (e) {
      if (e instanceof TrackerError && e.status === 400 && /sprint/i.test(e.message)) return () => 'active';
      throw e;
    }
  }

  private ticket(i: Issue, scope: Ticket['scope']): Ticket {
    const f = i.fields;
    const type = (f.issuetype?.subtask && f.parent?.fields.issuetype) || f.issuetype;
    return {
      id: i.key,
      title: f.summary,
      url: `https://${this.cfg.board.site}/browse/${i.key}`,
      status: statusOf(f.status.name, this.cfg.statuses),
      statusName: f.status.name,
      type: type?.name,
      labels: f.labels,
      scope,
      links: linked(i).map(({ kind, label, to }) => ({ kind, label, id: to.key, title: to.fields.summary, url: `https://${this.cfg.board.site}/browse/${to.key}`, statusName: to.fields.status.name, done: to.fields.status.statusCategory?.key === 'done' })),
      createdAt: iso(f.created),
      updatedAt: iso(f.updated),
    };
  }

  async check(): Promise<{ user: string; missingStatuses: string[] }> {
    // One after the other: a wrong token must be reported as that, not as a missing project.
    const me = await this.call<{ displayName: string }>('GET', '/myself');
    const types = await this.call<{ statuses: { name: string }[] }[]>('GET', `/project/${encodeURIComponent(this.cfg.board.project)}/statuses`);
    const names = new Set(types.flatMap((t) => t.statuses.map((s) => s.name.toLowerCase())));
    return { user: me.displayName, missingStatuses: STATUSES.map((k) => this.cfg.statuses[k]).filter((n) => !names.has(n.toLowerCase())) };
  }

  async listTickets(): Promise<Ticket[]> {
    const jql = `project = ${quote(this.cfg.board.project)} ${this.cfg.label && `AND labels = ${quote(this.cfg.label)} `}AND assignee = currentUser() AND statusCategory != Done`;
    const [issues, scope] = await Promise.all([this.search(`${jql} ORDER BY priority DESC, created ASC`, FIELDS), this.scopes(jql)]);
    return issues.map((i) => this.ticket(i, scope(i.key)));
  }

  async getTicket(id: string): Promise<TicketDetail> {
    const [issue, scope, mine] = await Promise.all([
      this.call<Issue>('GET', this.issue(id, `?fields=${[...FIELDS, 'description'].join(',')}`)),
      this.scopes(`key = ${quote(id)}`),
      this.search(`key = ${quote(id)} AND assignee = currentUser()`, ['status']),
    ]);
    const comments: TicketDetail['comments'] = [];
    for (let startAt = 0; ; ) {
      const page = await this.call<{ comments: Comment[]; total: number }>('GET', this.issue(id, `/comment?orderBy=created&maxResults=100&startAt=${startAt}`));
      for (const c of page.comments) comments.push({ author: c.author?.displayName ?? 'unknown', body: toMarkdown(c.body), createdAt: iso(c.created) });
      startAt += page.comments.length;
      if (!page.comments.length || startAt >= page.total) break;
    }
    return { ...this.ticket(issue, scope(issue.key)), mine: mine.length > 0, description: toMarkdown(issue.fields.description), comments, related: await this.related(issue) };
  }

  private async related(i: Issue): Promise<RelatedTicket[]> {
    const links = linked(i).slice(0, 20);
    if (!links.length) return [];
    const found = await this.search(`key in (${links.map((l) => quote(l.to.key)).join(', ')})`, ['description']);
    const text = new Map(found.map((i) => [i.key, toMarkdown(i.fields.description)]));
    return links.map(({ label, to }) => ({ id: to.key, relation: label, title: to.fields.summary, statusName: to.fields.status.name, description: text.get(to.key) ?? '' }));
  }

  async comment(id: string, body: string): Promise<void> {
    await this.call('POST', this.issue(id, '/comment'), { body: toAdf(body) });
  }

  async setStatus(id: string, status: FactoryStatus): Promise<void> {
    const name = this.cfg.statuses[status];
    const now = await this.call<Issue>('GET', this.issue(id, '?fields=status'));
    if (now.fields.status.name.toLowerCase() === name.toLowerCase()) return;
    const { transitions } = await this.call<{ transitions: Transition[] }>('GET', this.issue(id, '/transitions'));
    const t = transitions.find((x) => x.to.name.toLowerCase() === name.toLowerCase());
    if (!t) throw new TrackerError(409, `Jira's workflow has no transition from '${now.fields.status.name}' to '${name}' for ${id}. Add it to the workflow (SETUP.md section 3)`);
    await this.call('POST', this.issue(id, '/transitions'), { transition: { id: t.id } });
  }

  async writePlan(id: string, sections: PlanSections): Promise<void> {
    const i = await this.call<Issue>('GET', this.issue(id, '?fields=description'));
    await this.call('PUT', this.issue(id), { fields: { description: replacePlanAdf(i.fields.description ?? null, sections) } });
  }

  async addLabel(id: string, label: string): Promise<void> {
    await this.call('PUT', this.issue(id), { update: { labels: [{ add: label }] } });
  }

  async removeLabel(id: string, label: string): Promise<void> {
    await this.call('PUT', this.issue(id), { update: { labels: [{ remove: label }] } });
  }

  async createSubTicket(parentId: string, input: SubTicket): Promise<string> {
    const project = this.cfg.board.project;
    const [me, meta] = await Promise.all([
      this.call<{ accountId: string }>('GET', '/myself'),
      this.call<{ issueTypes: { id: string; subtask: boolean }[] }>('GET', `/issue/createmeta/${encodeURIComponent(project)}/issuetypes`),
    ]);
    const type = meta.issueTypes.find((t) => t.subtask);
    if (!type) throw new TrackerError(409, `Jira project ${project} has no sub-task type; split ${parentId} by hand`);
    const r = await this.call<{ key: string }>('POST', '/issue', {
      fields: { project: { key: project }, parent: { key: parentId }, issuetype: { id: type.id }, summary: input.title, description: toAdf(input.description), ...(this.cfg.label && { labels: [this.cfg.label] }), assignee: { accountId: me.accountId } },
    });
    return r.key;
  }
}
