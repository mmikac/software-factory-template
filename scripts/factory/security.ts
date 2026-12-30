#!/usr/bin/env node
// Security checks on a ticket's changes, per repo (spec section 12).
//
//   node scripts/factory/security.ts <ticket>      (make security T=<ID>)
//
// For every ticket worktree with work, compared with origin/<default>:
//   secrets       the diff's added lines and new untracked files, against built-in
//                 patterns; also gitleaks on the ticket's commits when installed
//   dependencies  when a manifest or lockfile changed: pnpm/npm audit of the base and
//                 of the change; only advisories the change ADDS count
//   licenses      every dependency the change adds to a package.json, via `npm view`,
//                 against security.licenses in factory.config.yaml
// Exit 1 if anything blocks. Evidence: .factory/evidence/<TICKET>/security.{json,md};
// workflow.ts puts the markdown in each PR's Compliance section.
// Nothing here runs the repo's code; audits read the lockfile only.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPath, loadConfig } from './config.ts';
import { watchExec, withProgress } from './progress.ts';
import { readProject } from './project.ts';
import { hasWork, listWorktrees, type Exec } from './workspace.ts';

const realExec: Exec = (cmd, args, cwd) => {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
  return { status: r.error ? null : r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() };
};

export type Severity = 'block' | 'warn' | 'info';
export interface Finding {
  check: 'secrets' | 'dependencies' | 'licenses';
  severity: Severity;
  message: string;
}
export interface RepoReport {
  repo: string;
  base: string;
  ran: string[];
  findings: Finding[];
}
export interface SecurityReport {
  ticket: string;
  at: string;
  blocked: boolean;
  repos: RepoReport[];
}

// ---- Secrets --------------------------------------------------------------------

const SECRET_PATTERNS: { name: string; re: RegExp; severity: Severity }[] = [
  { name: 'private key', re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY( BLOCK)?-----/, severity: 'block' },
  { name: 'AWS access key id', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/, severity: 'block' },
  { name: 'GitHub token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})\b/, severity: 'block' },
  { name: 'GitLab token', re: /\bglpat-[A-Za-z0-9_-]{20,}\b/, severity: 'block' },
  { name: 'Slack token', re: /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/, severity: 'block' },
  { name: 'Stripe live key', re: /\b(?:sk|rk)_live_[A-Za-z0-9]{20,}\b/, severity: 'block' },
  { name: 'Google API key', re: /\bAIza[0-9A-Za-z_-]{35}\b/, severity: 'block' },
  { name: 'Anthropic API key', re: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/, severity: 'block' },
  { name: 'OpenAI API key', re: /\bsk-(?:proj-)?[A-Za-z0-9_-]{40,}\b/, severity: 'block' },
  { name: 'Linear API key', re: /\blin_api_[A-Za-z0-9]{30,}\b/, severity: 'block' },
  { name: 'Atlassian API token', re: /\bATATT[A-Za-z0-9_=-]{40,}\b/, severity: 'block' },
  { name: 'connection string with password', re: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|rediss|valkey|amqps?):\/\/[^\s:/@'"]+:([^\s@'"]{6,})@/i, severity: 'block' },
  { name: 'JSON Web Token', re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, severity: 'warn' },
  {
    name: 'hard-coded credential',
    re: /\b(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?key|auth[_-]?token|client[_-]?secret|private[_-]?key)\b["']?\s*[:=]\s*["']([^"'\s]{12,})["']/i,
    severity: 'warn',
  },
];

/** Values that are obviously not real secrets. */
const PLACEHOLDER = /^(?:x+|\*+|\.+|changeme|change-me|example|sample|dummy|placeholder|your[-_].*|<.*>|\$\{.*\}|\{\{.*\}\}|process\.env.*|test.*|fake.*|redacted)$/i;

const ENV_FILE = /(^|\/)\.env(\.[\w-]+)?$/;
const ENV_EXAMPLE = /\.(example|sample|template|dist|defaults?)$/;

function redact(s: string): string {
  return s.length <= 8 ? '****' : `${s.slice(0, 4)}…(${s.length} chars)`;
}

/** Secret findings in a unified diff's added lines, and in whole new files. */
export function scanSecrets(diff: string, untracked: { file: string; text: string }[] = []): Finding[] {
  const findings: Finding[] = [];
  const seen = new Set<string>();
  const add = (file: string, line: number, text: string) => {
    for (const p of SECRET_PATTERNS) {
      const m = p.re.exec(text);
      if (!m) continue;
      const value = m[1] ?? m[0];
      if (p.severity === 'warn' && PLACEHOLDER.test(value)) continue;
      const key = `${file}:${line}:${p.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      findings.push({ check: 'secrets', severity: p.severity, message: `${p.name} in ${file}:${line} (${redact(value)})` });
    }
  };
  const files = new Set<string>();
  let file = '';
  let line = 0;
  for (const l of diff.split('\n')) {
    if (l.startsWith('+++ ')) {
      file = l.slice(4).replace(/^b\//, '');
      if (file !== '/dev/null') files.add(file);
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(l);
    if (hunk) {
      line = Number(hunk[1]);
      continue;
    }
    if (l.startsWith('+')) {
      add(file, line, l.slice(1));
      line++;
    } else if (!l.startsWith('-') && !l.startsWith('\\')) line++;
  }
  for (const u of untracked) {
    files.add(u.file);
    u.text.split('\n').forEach((t, i) => add(u.file, i + 1, t));
  }
  for (const f of files) {
    if (ENV_FILE.test(f) && !ENV_EXAMPLE.test(f)) {
      findings.push({ check: 'secrets', severity: 'block', message: `${f}: an env file is part of the change; keep it out of git (.gitignore)` });
    }
  }
  return findings;
}

// ---- Dependency audit --------------------------------------------------------------

export interface Advisory {
  key: string;
  severity: string;
  text: string;
}

/** Advisories from `pnpm audit --json` or `npm audit --json`. */
export function parseAudit(json: string): Advisory[] {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    throw new Error(`audit output is not JSON: ${json.slice(0, 200)}`);
  }
  const out: Advisory[] = [];
  const d = data as {
    advisories?: Record<string, { module_name: string; severity: string; title: string; url?: string; github_advisory_id?: string }>;
    vulnerabilities?: Record<string, { name: string; severity: string; via: (string | { title?: string; url?: string; severity?: string })[] }>;
  };
  for (const a of Object.values(d.advisories ?? {})) {
    out.push({ key: `${a.module_name}:${a.github_advisory_id ?? a.url ?? a.title}`, severity: a.severity, text: `${a.module_name}: ${a.title}${a.url ? ` (${a.url})` : ''}` });
  }
  for (const v of Object.values(d.vulnerabilities ?? {})) {
    for (const via of v.via) {
      if (typeof via === 'string') continue; // reached through another package, reported there
      out.push({ key: `${v.name}:${via.url ?? via.title}`, severity: via.severity ?? v.severity, text: `${v.name}: ${via.title ?? 'advisory'}${via.url ? ` (${via.url})` : ''}` });
    }
  }
  return out;
}

const LOCKFILES = [
  { file: 'pnpm-lock.yaml', tool: 'pnpm', args: ['audit', '--json'] },
  { file: 'package-lock.json', tool: 'npm', args: ['audit', '--json', '--package-lock-only'] },
];
const MANIFEST = /(^|\/)(package\.json|pnpm-lock\.yaml|package-lock\.json|yarn\.lock|requirements[^/]*\.txt|poetry\.lock|go\.(mod|sum)|Cargo\.(toml|lock)|Gemfile(\.lock)?|composer\.(json|lock))$/;

// ---- Licenses -------------------------------------------------------------------------

export interface LicensePolicy {
  allow: string[];
  deny: string[];
}

const DEFAULT_POLICY: LicensePolicy = {
  allow: ['MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC', '0BSD', 'CC0-1.0', 'Unlicense', 'BlueOak-1.0.0', 'Python-2.0', 'MPL-2.0', 'CC-BY-4.0'],
  deny: ['GPL', 'AGPL', 'LGPL', 'SSPL', 'EUPL', 'CC-BY-NC', 'BUSL'],
};

/** Verdict for one package's SPDX license expression. */
export function licenseVerdict(license: string | undefined, policy: LicensePolicy): Severity | 'ok' {
  if (!license) return 'warn';
  const ids = license.replace(/[()]/g, ' ').split(/\s+(?:OR|AND|WITH)\s+|\s+/i).filter(Boolean);
  const either = /\bOR\b/i.test(license);
  const denied = (id: string) => policy.deny.some((d) => id.toUpperCase().startsWith(d.toUpperCase()));
  const allowed = (id: string) => policy.allow.some((a) => a.toUpperCase() === id.toUpperCase());
  if (either ? ids.some(allowed) : ids.every(allowed)) return 'ok';
  if (either ? ids.every(denied) : ids.some(denied)) return 'block';
  return 'warn';
}

type Deps = Record<string, string>;
function depsOf(pkgJson: string | undefined): Deps {
  if (!pkgJson) return {};
  try {
    const p = JSON.parse(pkgJson) as Record<string, Deps | undefined>;
    return { ...p.devDependencies, ...p.peerDependencies, ...p.optionalDependencies, ...p.dependencies };
  } catch {
    return {};
  }
}

/** Dependencies in head that aren't in base (name -> range). */
export function addedDeps(basePkg: string | undefined, headPkg: string): Deps {
  const base = depsOf(basePkg);
  return Object.fromEntries(Object.entries(depsOf(headPkg)).filter(([n]) => !(n in base)));
}

// ---- Per repo ----------------------------------------------------------------------------

function git(args: string[], cwd: string): { status: number | null; out: string } {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return { status: r.status, out: r.stdout ?? '' };
}

function changedFiles(dir: string, base: string): string[] {
  const tracked = git(['diff', '--name-only', `origin/${base}`], dir).out.split('\n');
  const untracked = git(['ls-files', '--others', '--exclude-standard'], dir).out.split('\n');
  return [...new Set([...tracked, ...untracked].filter(Boolean))];
}

function auditDelta(hub: string, ticket: string, repo: string, dir: string, base: string, exec: Exec): { ran: string; findings: Finding[] } {
  const lock = LOCKFILES.find((l) => existsSync(path.join(dir, l.file)));
  if (!lock) return { ran: 'dependency audit: no pnpm or npm lockfile; left to CI', findings: [] };
  const baseDir = path.join(hub, '.factory', 'tmp', 'security', ticket, `${repo}-base`);
  rmSync(baseDir, { recursive: true, force: true });
  mkdirSync(baseDir, { recursive: true });
  for (const f of ['package.json', lock.file]) {
    const r = git(['show', `origin/${base}:${f}`], dir);
    if (r.status === 0) writeFileSync(path.join(baseDir, f), r.out);
  }
  const run = (cwd: string): Advisory[] | string => {
    const r = exec(lock.tool, lock.args, cwd);
    try {
      return parseAudit(r.out.slice(r.out.indexOf('{')));
    } catch (e) {
      return (e as Error).message;
    }
  };
  const head = run(dir);
  if (typeof head === 'string') return { ran: `${lock.tool} audit`, findings: [{ check: 'dependencies', severity: 'warn', message: `${lock.tool} audit failed: ${head}` }] };
  const before = existsSync(path.join(baseDir, lock.file)) ? run(baseDir) : [];
  const known = new Set(typeof before === 'string' ? [] : before.map((a) => a.key));
  const findings = head
    .filter((a) => !known.has(a.key))
    .map<Finding>((a) => ({ check: 'dependencies', severity: /^(high|critical)$/i.test(a.severity) ? 'block' : 'warn', message: `new ${a.severity} advisory: ${a.text}` }));
  return { ran: `${lock.tool} audit (advisories new in this change: ${findings.length})`, findings };
}

function licenseCheck(dir: string, base: string, files: string[], policy: LicensePolicy, exec: Exec): { ran: string; findings: Finding[] } {
  const findings: Finding[] = [];
  let checked = 0;
  for (const f of files.filter((x) => /(^|\/)package\.json$/.test(x))) {
    if (!existsSync(path.join(dir, f))) continue;
    const before = git(['show', `origin/${base}:${f}`], dir);
    for (const [name, range] of Object.entries(addedDeps(before.status === 0 ? before.out : undefined, readFileSync(path.join(dir, f), 'utf8')))) {
      checked++;
      const spec = /^(workspace:|file:|link:)/.test(range) ? undefined : `${name}@${range}`;
      if (!spec) continue;
      const r = exec('npm', ['view', spec, 'license', '--json'], dir);
      let license: string | undefined;
      try {
        const v = JSON.parse(r.out || 'null') as string | string[] | null;
        license = Array.isArray(v) ? v[v.length - 1] : (v ?? undefined);
      } catch {
        license = undefined;
      }
      const verdict = licenseVerdict(license, policy);
      if (verdict !== 'ok') findings.push({ check: 'licenses', severity: verdict, message: `${spec} (${f}): license ${license ?? 'unknown'}${verdict === 'block' ? ' is not allowed' : ' needs a human check'}` });
    }
  }
  return { ran: `license check (${checked} new dependencies)`, findings };
}

export function securityCheck(hub: string, ticket: string, exec: Exec = realExec): SecurityReport {
  const p = readProject(hub);
  const cfg = loadConfig(hub);
  const policy: LicensePolicy = {
    allow: (getPath(cfg, 'security.licenses.allow') as string[] | undefined) ?? DEFAULT_POLICY.allow,
    deny: (getPath(cfg, 'security.licenses.deny') as string[] | undefined) ?? DEFAULT_POLICY.deny,
  };
  const T = ticket.toUpperCase();
  const repos: RepoReport[] = [];
  for (const w of listWorktrees(hub).filter((x) => x.ticket === T)) {
    const base = p.repos.find((r) => r.name === w.repo)?.default_branch ?? 'main';
    if (!hasWork(w.dir, base, exec)) continue;
    const files = changedFiles(w.dir, base);
    const untracked = git(['ls-files', '--others', '--exclude-standard'], w.dir)
      .out.split('\n')
      .filter(Boolean)
      .filter((f) => statSync(path.join(w.dir, f)).size < 1_000_000)
      .map((f) => ({ file: f, text: readFileSync(path.join(w.dir, f), 'utf8') }));
    const rep: RepoReport = { repo: w.repo, base, ran: ['secret scan (built-in patterns)'], findings: scanSecrets(git(['diff', '-U0', '--no-color', `origin/${base}`], w.dir).out, untracked) };
    if (exec('gitleaks', ['version'], w.dir).status === 0) {
      const g = exec('gitleaks', ['git', '--no-banner', '--redact', '--exit-code', '0', '--report-format', 'json', '--report-path', '-', '--log-opts', `origin/${base}..HEAD`], w.dir);
      try {
        const leaks = JSON.parse(g.out.slice(g.out.indexOf('['))) as { RuleID: string; File: string; StartLine: number }[];
        for (const l of leaks) rep.findings.push({ check: 'secrets', severity: 'block', message: `gitleaks ${l.RuleID} in ${l.File}:${l.StartLine}` });
        rep.ran.push('gitleaks (ticket commits)');
      } catch {
        rep.findings.push({ check: 'secrets', severity: 'warn', message: 'gitleaks ran but its report could not be read' });
      }
    }
    if (files.some((f) => MANIFEST.test(f))) {
      const a = auditDelta(hub, T, w.repo, w.dir, base, exec);
      rep.ran.push(a.ran);
      rep.findings.push(...a.findings);
      const l = licenseCheck(w.dir, base, files, policy, exec);
      rep.ran.push(l.ran);
      rep.findings.push(...l.findings);
    } else rep.ran.push('dependency audit and license check: no manifest or lockfile changed');
    repos.push(rep);
  }
  return { ticket: T, at: new Date().toISOString(), blocked: repos.some((r) => r.findings.some((f) => f.severity === 'block')), repos };
}

/** The markdown the workflow puts in the PR's Compliance section. */
export function toMarkdown(r: SecurityReport): string {
  const lines = [`**Security checks** (${r.at.slice(0, 16).replace('T', ' ')} UTC): ${r.blocked ? 'BLOCKED' : 'pass'}`];
  if (!r.repos.length) lines.push('', 'No repo of this ticket has changes.');
  for (const rep of r.repos) {
    lines.push('', `- **${rep.repo}** (vs ${rep.base}): ${rep.ran.join('; ')}`);
    if (!rep.findings.length) lines.push('  - no findings');
    for (const f of rep.findings) lines.push(`  - ${f.severity === 'block' ? '**block**' : f.severity}: ${f.check}: ${f.message}`);
  }
  return lines.join('\n') + '\n';
}

/** Saves the report as evidence for the PR and the audit trail. Returns its folder. */
export function saveEvidence(hub: string, r: SecurityReport): string {
  const dir = path.join(hub, '.factory', 'evidence', r.ticket);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'security.json'), JSON.stringify(r, null, 2) + '\n');
  writeFileSync(path.join(dir, 'security.md'), toMarkdown(r));
  return dir;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const hub = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const [ticket] = process.argv.slice(2);
  if (!ticket) {
    process.stderr.write('usage: security.ts <ticket>\n');
    process.exit(2);
  }
  try {
    const r = await withProgress((p) => {
      p.step(`security checks for ${ticket.toUpperCase()}`);
      return securityCheck(hub, ticket, watchExec(realExec, p));
    });
    const dir = saveEvidence(hub, r);
    process.stdout.write(toMarkdown(r));
    console.log(`\nEvidence: ${path.relative(hub, dir)}/security.{json,md}`);
    if (r.blocked) process.exit(1);
  } catch (e) {
    process.stderr.write(`security: ${(e as Error).message}\n`);
    process.exit(1);
  }
}
