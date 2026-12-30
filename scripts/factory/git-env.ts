// How the factory's own git commands sign in to GitHub: with the gh login the factory
// already needs, over HTTPS or SSH, whichever gh is set to (gh config get git_protocol).
//
// It is passed in the environment of each command, so nothing is written to the laptop's
// or the repos' git config, and agents (which don't get this environment) gain no access.
// git never asks for a password: it fails with a message instead of waiting for one.

import { spawnSync } from 'node:child_process';

export type GitProtocol = 'https' | 'ssh';

export function ghProtocol(env: NodeJS.ProcessEnv = process.env): GitProtocol {
  const r = spawnSync('gh', ['config', 'get', 'git_protocol', '--host', 'github.com'], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  return r.stdout?.trim() === 'ssh' ? 'ssh' : 'https';
}

export function gitEnv(env: NodeJS.ProcessEnv, protocol: GitProtocol): NodeJS.ProcessEnv {
  const helper = 'credential.https://github.com.helper';
  const config: [string, string][] =
    protocol === 'ssh'
      ? [['url.git@github.com:.insteadOf', 'https://github.com/']]
      : [
          [helper, ''], // forget the laptop's other helpers for github.com: they may hold an old password
          [helper, '!gh auth git-credential'],
        ];
  const out: NodeJS.ProcessEnv = { ...env, GIT_TERMINAL_PROMPT: '0' };
  let n = Number(env.GIT_CONFIG_COUNT) || 0;
  for (const [key, value] of config) {
    out[`GIT_CONFIG_KEY_${n}`] = key;
    out[`GIT_CONFIG_VALUE_${n}`] = value;
    n++;
  }
  out.GIT_CONFIG_COUNT = String(n);
  return out;
}

let protocol: GitProtocol | undefined;

/** The environment for a command the factory runs itself; only git's is different. */
export function commandEnv(cmd: string): NodeJS.ProcessEnv {
  if (cmd !== 'git') return process.env;
  protocol ??= ghProtocol();
  return gitEnv(process.env, protocol);
}
