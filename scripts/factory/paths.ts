// Where the hub keeps projects and their code (spec sections 3 and 5.1).
// Dependency-free: the guard hook imports it too.
//
//   <hub>/projects/<project>/            project.yaml, .mcp.json, profiles/   (committed)
//   <hub>.workspace/<project>/<repo>/    clones of the project's repos       (outside the hub)
//
// The workspace sits next to the hub, not inside it, so project code never
// falls into the hub's lint, typecheck or test scope. FACTORY_WORKSPACE moves it.

import path from 'node:path';

export const PROJECT_NAME = /^[a-z][a-z0-9-]{0,39}$/;

export function projectsDir(hub: string): string {
  return path.join(hub, 'projects');
}

export function projectDir(hub: string, project: string): string {
  return path.join(projectsDir(hub), project);
}

export function workspaceRoot(hub: string, env: NodeJS.ProcessEnv = process.env): string {
  return path.resolve(env.FACTORY_WORKSPACE || `${path.resolve(hub)}.workspace`);
}

export function projectWorkspace(hub: string, project: string, env: NodeJS.ProcessEnv = process.env): string {
  return path.join(workspaceRoot(hub, env), project);
}

/**
 * The project a path belongs to, if it is inside <hub>/projects/<p> or the
 * workspace's <p>; undefined for any other path.
 */
export function projectOfPath(p: string, hub: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const abs = path.resolve(p);
  for (const base of [projectsDir(hub), workspaceRoot(hub, env)]) {
    const rel = path.relative(base, abs);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return rel.split(path.sep)[0];
  }
  return undefined;
}
