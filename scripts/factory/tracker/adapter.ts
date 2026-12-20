// TODO(Phase 2): tracker adapter used by the dispatcher (docs/factory/SPEC.md section 5.1).
// Agents don't use this: they talk to the tracker through its MCP server.
// Linear and Jira adapters: Phase 2 (agents use either tracker's MCP server from Phase 1).

export type FactoryStatus =
  | 'todo'
  | 'needs_input'
  | 'plan_review'
  | 'ready_for_dev'
  | 'in_progress'
  | 'in_review'
  | 'done'
  | 'released';

export interface Ticket {
  id: string;
  title: string;
  status: FactoryStatus;
  labels: string[];
  inActiveSprint: boolean;
}

export interface TicketComment {
  author: string;
  isAgent: boolean;
  body: string;
  createdAt: string;
}

export interface TicketDetail extends Ticket {
  description: string;
  comments: TicketComment[];
  subTickets: Ticket[];
}

export interface NewTicket {
  title: string;
  description: string;
  parentId?: string;
  labels?: string[];
}

export interface TrackerAdapter {
  listEligible(): Promise<Ticket[]>; // label + scope + actionable status
  getTicket(id: string): Promise<TicketDetail>; // description, comments, sub-tasks
  comment(id: string, body: string): Promise<void>;
  setStatus(id: string, status: FactoryStatus): Promise<void>;
  writePlan(id: string, plan: string): Promise<void>; // plan section of the description
  addLabel(id: string, label: string): Promise<void>;
  removeLabel(id: string, label: string): Promise<void>;
  createTicket(input: NewTicket): Promise<string>; // sub-tickets, failures
}
