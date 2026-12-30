#!/usr/bin/env node
// The Factory UI server (make ui): localhost only.
//
//   GET  /                          the page (carrying this server's request token)
//   GET  /app.js                    the client: client/app.ts compiled by tsc (make ui-build) into .factory/ui/app.js
//   GET  /api/state                 the floor, what needs you, usage
//   GET  /api/chats                 open and resolved question chats
//   GET  /api/chat/<ID>             one chat
//   POST /api/chat/<ID>/message     { text }     ask the advisor (docs/adr/0011)
//   POST /api/chat/<ID>/summary     {}           the advisor drafts the summary; nothing is posted
//   POST /api/chat/<ID>/resolve     { summary }  post the summary you confirmed on the ticket
//   GET  /api/runs                  runs started here: what each is doing, or how it ended
//   POST /api/run/<ID>/start        {}           take the ticket through its next step (docs/adr/0018)
//   POST /api/run/<ID>/stop         {}
//   GET  /api/autopilot             whether it is on, and what it is doing
//   POST /api/autopilot             { on }       let it start your tickets' next steps by itself (docs/adr/0019)
//   GET  /api/settings              the factory's settings (docs/adr/0016)
//   POST /api/settings              { revision, values }  save the changed ones in project.yaml
//
// The chat, the runs (by hand or by autopilot) and the settings are the only things that write. Approving plans and
// merging stay in the tracker and GitHub: a run stops at both, as on the command line. Defences: binds 127.0.0.1 and refuses other Host headers (no DNS
// rebinding); a POST needs this server's Origin, a JSON body under 32 KB and the
// request token from the page in x-factory-token (no cross-site requests); strict CSP.

import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPath, loadConfig } from '../../../scripts/factory/config.ts';
import { hasProject } from '../../../scripts/factory/project.ts';
import { readSettings, saveSettings, SettingsError } from '../../../scripts/factory/settings.ts';
import { Autopilot } from './autopilot.ts';
import { ChatError, ChatService } from './chat.ts';
import { collect } from './data.ts';
import { realRunDeps, RunService } from './runs.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const ui = path.resolve(here, '..');
const MAX_BODY = 32 * 1024;

const SECURITY_HEADERS = {
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
};

export interface HandlerOptions {
  /** The compiled client. `make ui` builds it; tests serve their own build. */
  clientFile?: string;
  chat?: ChatService;
  runs?: RunService;
  autopilot?: Autopilot;
  /** The request token the page carries; random per server start. */
  token?: string;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new ChatError(413, 'request too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const sameToken = (a: string, b: string): boolean => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function handler(hub: string, port: number, opts: HandlerOptions = {}) {
  const clientFile = opts.clientFile ?? path.join(hub, '.factory', 'ui', 'app.js');
  const chat = opts.chat ?? new ChatService(hub);
  const runs = opts.runs ?? new RunService(hub);
  const autopilot = opts.autopilot ?? new Autopilot(hub, runs);
  const token = opts.token ?? randomBytes(24).toString('hex');
  const origins = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const send = (status: number, type: string, body: string) => {
      if (res.headersSent) return;
      res.writeHead(status, { 'content-type': type, ...SECURITY_HEADERS });
      res.end(req.method === 'HEAD' ? undefined : body);
    };
    const json = (status: number, body: unknown) => send(status, 'application/json', JSON.stringify(body));
    const host = (req.headers.host ?? '').toLowerCase();
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return send(421, 'text/plain', 'wrong host\n');
    const url = new URL(req.url ?? '/', `http://${host}`);
    const chatRoute = /^\/api\/chat\/([A-Za-z][A-Za-z0-9]*-\d+)(?:\/(message|summary|resolve))?$/.exec(url.pathname);
    const runRoute = /^\/api\/run\/([A-Za-z][A-Za-z0-9]*-\d+)\/(start|stop)$/.exec(url.pathname);

    try {
      if (req.method === 'POST') {
        const settings = url.pathname === '/api/settings';
        const pilot = url.pathname === '/api/autopilot';
        if (!chatRoute?.[2] && !runRoute && !settings && !pilot) return send(405, 'text/plain', 'method not allowed\n');
        if (!origins.has(String(req.headers.origin ?? ''))) return send(403, 'text/plain', 'cross-origin request refused\n');
        if (!sameToken(String(req.headers['x-factory-token'] ?? ''), token)) return send(403, 'text/plain', 'missing or wrong request token: reload the page\n');
        if (!/^application\/json\b/.test(String(req.headers['content-type'] ?? ''))) return send(415, 'text/plain', 'JSON only\n');
        if (Number(req.headers['content-length'] ?? 0) > MAX_BODY) {
          res.setHeader('connection', 'close');
          return send(413, 'text/plain', 'request too large\n');
        }
        let body: Record<string, unknown>;
        try {
          const raw = JSON.parse((await readBody(req)) || '{}') as unknown;
          if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return json(400, { error: 'expected a JSON object' });
          body = raw as Record<string, unknown>;
        } catch (e) {
          if (e instanceof ChatError) throw e;
          return json(400, { error: 'not JSON' });
        }
        if (runRoute) return json(200, runs[runRoute[2] as 'start' | 'stop'](runRoute[1]));
        if (pilot) return json(200, autopilot.set(body.on));
        if (!chatRoute) return json(200, saveSettings(hub, body));
        const id = chatRoute[1].toUpperCase();
        if (chatRoute[2] === 'message') return json(200, await chat.send(id, body.text));
        if (chatRoute[2] === 'summary') return json(200, { draft: await chat.draftSummary(id) });
        return json(200, await chat.resolve(id, body.summary));
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, 'text/plain', 'method not allowed\n');
      if (url.pathname === '/') {
        const page = readFileSync(path.join(ui, 'client', 'index.html'), 'utf8').replace('__FACTORY_TOKEN__', token);
        return send(200, 'text/html; charset=utf-8', page);
      }
      if (url.pathname === '/app.js') {
        if (!existsSync(clientFile)) return send(503, 'text/plain', 'the client is not built: run make ui\n');
        return send(200, 'text/javascript; charset=utf-8', readFileSync(clientFile, 'utf8'));
      }
      if (url.pathname === '/api/state') return json(200, collect(hub));
      if (url.pathname === '/api/settings') return json(200, readSettings(hub));
      if (url.pathname === '/api/autopilot') return json(200, autopilot.view());
      if (url.pathname === '/api/runs') return json(200, runs.list());
      if (url.pathname === '/api/chats') return json(200, chat.list());
      if (chatRoute && !chatRoute[2]) return json(200, chat.get(chatRoute[1]));
      return send(404, 'text/plain', 'not found\n');
    } catch (e) {
      if (e instanceof ChatError || e instanceof SettingsError) return json(e.status, { error: e.message });
      process.stderr.write(`factory-ui: ${(e as Error).stack ?? e}\n`);
      return json(500, { error: 'error (see the server log)' });
    }
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const hub = path.resolve(ui, '../..');
  const port = Number(process.env.FACTORY_UI_PORT || getPath(loadConfig(hub), 'ui.port') || 4310);
  /** Copies the board now instead of in a minute. Set once there is a board to copy. */
  let refresh: (() => void) | undefined;
  const runs = new RunService(
    hub,
    realRunDeps(hub, (run) => {
      autopilot.ended(run);
      refresh?.();
    }),
  );
  const autopilot = new Autopilot(hub, runs, () => {
    if (!refresh) throw new ChatError(409, 'this factory was set up after the page was started: restart make ui');
    refresh();
  });
  const h = handler(hub, port, { runs, autopilot });
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.once(signal, () => {
      const cut = runs.close();
      if (cut) console.log(`\n${cut} was stopped too. Start it again to continue.`);
      process.exit(0);
    });
  }
  createServer((req, res) => void h(req, res)).listen(port, '127.0.0.1', () => {
    console.log(`Factory UI: http://localhost:${port}  (Ctrl-C to stop)`);
  });
  if (hasProject(hub)) {
    // In its own process, so a slow tracker or gh never holds up the page.
    const every = Math.max(15, Number(getPath(loadConfig(hub), 'ui.sync_seconds') ?? 60)) * 1000;
    let timer: NodeJS.Timeout | undefined;
    let syncing = false;
    let soon = false;
    const again = (copied: boolean): void => {
      syncing = false;
      if (soon) return syncOnce(); // something changed while it was copying: this copy may be old
      autopilot.tick(copied);
      timer = setTimeout(syncOnce, every);
    };
    const syncOnce = (): void => {
      clearTimeout(timer);
      syncing = true;
      soon = false;
      const child = spawn(process.execPath, [path.join(hub, 'scripts', 'factory', 'sync.ts')], { cwd: hub, stdio: 'ignore' });
      child.once('error', () => again(false));
      child.once('exit', (code) => again(code === 0));
    };
    // A run just moved its ticket: show that now, not in a minute.
    refresh = () => {
      if (syncing) soon = true;
      else syncOnce();
    };
    syncOnce();
  }
}
