// Tests for how the factory's git commands sign in to GitHub (scripts/factory/git-env.ts).
// Real git, a fake gh on the PATH; nothing reaches GitHub.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ghProtocol, gitEnv } from './git-env.ts';

/** An environment whose gh prefers `protocol` and hands out a token, and where git has no config of its own. */
function machine(protocol: string): NodeJS.ProcessEnv {
  const dir = mkdtempSync(path.join(tmpdir(), 'gh-'));
  const gh = path.join(dir, 'gh');
  writeFileSync(gh, `#!/bin/sh\ncase "$*" in\n  "config get git_protocol --host github.com") echo "${protocol}";;\n  "auth git-credential get") printf 'username=me\\npassword=gh-token\\n';;\n  *) exit 1;;\nesac\n`);
  chmodSync(gh, 0o755);
  return { PATH: `${dir}:${process.env.PATH}`, HOME: dir, GIT_CONFIG_NOSYSTEM: '1' };
}
const git = (env: NodeJS.ProcessEnv, args: string[], input = '') => spawnSync('git', args, { env, input, encoding: 'utf8', cwd: env.HOME });
const URL = 'https://github.com/acme/api.git';
const FILL = 'protocol=https\nhost=github.com\n\n';

test('over HTTPS git gets the gh login, ahead of any helper the laptop has', () => {
  const m = machine('https');
  writeFileSync(path.join(m.HOME ?? '', '.gitconfig'), '[credential]\n\thelper = "!f() { echo username=old; echo password=stale; }; f"\n');
  const env = gitEnv(m, ghProtocol(m));
  assert.match(git(env, ['credential', 'fill'], FILL).stdout, /username=me\npassword=gh-token/);
  assert.equal(git(env, ['ls-remote', '--get-url', URL]).stdout.trim(), URL);
});

test('when gh is set to SSH, the same URLs go over SSH with the keys of the laptop', () => {
  const m = machine('ssh');
  const env = gitEnv(m, ghProtocol(m));
  assert.equal(git(env, ['ls-remote', '--get-url', URL]).stdout.trim(), 'git@github.com:acme/api.git');
});

test('git never asks for a password, and other hosts get no GitHub login', () => {
  const m = machine('https');
  const r = git(gitEnv(m, 'https'), ['credential', 'fill'], 'protocol=https\nhost=example.com\n\n');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /terminal prompts disabled/);
  assert.doesNotMatch(r.stdout, /gh-token/);
});

test('git settings already in the environment stay', () => {
  const m = { ...machine('ssh'), GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'user.name', GIT_CONFIG_VALUE_0: 'Kept' };
  assert.equal(git(gitEnv(m, 'ssh'), ['config', 'user.name']).stdout.trim(), 'Kept');
  assert.equal(git(gitEnv(m, 'ssh'), ['ls-remote', '--get-url', URL]).stdout.trim(), 'git@github.com:acme/api.git');
});

test('without gh, or with an unknown answer, HTTPS is used', () => {
  assert.equal(ghProtocol({ PATH: '/nonexistent' }), 'https');
  assert.equal(ghProtocol(machine('')), 'https');
});
