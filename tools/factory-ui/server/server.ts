#!/usr/bin/env node
// The Factory UI server (make ui): read-only, localhost only.
//
//   GET /              the page
//   GET /app.js        the client: client/app.ts compiled by tsc (make ui-build) into .factory/ui/app.js
//   GET /api/state     State for ?project=<name> (default: the first project)
//
// Binds 127.0.0.1 and refuses other Host headers (no DNS rebinding). GET and
// HEAD only: the UI can't approve, merge or deploy anything; it links out.

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPath, loadConfig } from '../../../scripts/factory/config.ts';
import { collect } from './data.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const ui = path.resolve(here, '..');

const SECURITY_HEADERS = {
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
};

/** The compiled client. `make ui` builds it; `clientFile` lets tests serve their own build. */
export function handler(hub: string, port: number, clientFile = path.join(hub, '.factory', 'ui', 'app.js')) {
  return (req: IncomingMessage, res: ServerResponse): void => {
    const send = (status: number, type: string, body: string) => {
      res.writeHead(status, { 'content-type': type, ...SECURITY_HEADERS });
      res.end(req.method === 'HEAD' ? undefined : body);
    };
    const host = (req.headers.host ?? '').toLowerCase();
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return send(421, 'text/plain', 'wrong host\n');
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, 'text/plain', 'read-only\n');
    const url = new URL(req.url ?? '/', `http://${host}`);
    try {
      if (url.pathname === '/') return send(200, 'text/html; charset=utf-8', readFileSync(path.join(ui, 'client', 'index.html'), 'utf8'));
      if (url.pathname === '/app.js') {
        if (!existsSync(clientFile)) return send(503, 'text/plain', 'the client is not built: run make ui\n');
        return send(200, 'text/javascript; charset=utf-8', readFileSync(clientFile, 'utf8'));
      }
      if (url.pathname === '/api/state') return send(200, 'application/json', JSON.stringify(collect(hub, url.searchParams.get('project'))));
      return send(404, 'text/plain', 'not found\n');
    } catch (e) {
      process.stderr.write(`factory-ui: ${(e as Error).stack ?? e}\n`);
      return send(500, 'text/plain', 'error (see the server log)\n');
    }
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const hub = path.resolve(ui, '../..');
  const port = Number(process.env.FACTORY_UI_PORT || getPath(loadConfig(hub), 'ui.port') || 4310);
  createServer(handler(hub, port)).listen(port, '127.0.0.1', () => {
    console.log(`Factory UI: http://localhost:${port}  (read-only; Ctrl-C to stop)`);
  });
}
