// Where the factory keeps its project and the project's code (spec section 3).
// One factory serves one project (docs/adr/0010). Dependency-free: the guard hook imports it too.
//
//   <factory>/project.yaml                   the project: tracker, board, repos, compliance   (committed)
//   <factory>/.mcp.json                      its MCP servers: tracker, graph, extra tools     (committed)
//   <factory>/profiles/<repo>.yaml           approved repo profiles                           (committed)
//   <factory>/workspace/<repo>/              clones of the project's repos                    (gitignored)
//   <factory>/workspace/.worktrees/<ID>/<repo>/  a ticket's worktrees                          (gitignored)
//
// FACTORY_WORKSPACE moves the workspace (tests use it).

import path from 'node:path';

export function projectFile(factory: string): string {
  return path.join(factory, 'project.yaml');
}

export function mcpFile(factory: string): string {
  return path.join(factory, '.mcp.json');
}

export function profilesDir(factory: string): string {
  return path.join(factory, 'profiles');
}

export function workspaceRoot(factory: string, env: NodeJS.ProcessEnv = process.env): string {
  return path.resolve(env.FACTORY_WORKSPACE || path.join(factory, 'workspace'));
}

export function worktreesRoot(factory: string, env: NodeJS.ProcessEnv = process.env): string {
  return path.join(workspaceRoot(factory, env), '.worktrees');
}

/** True if p is inside dir (not dir itself). */
export function isInside(p: string, dir: string): boolean {
  const rel = path.relative(path.resolve(dir), path.resolve(p));
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}
