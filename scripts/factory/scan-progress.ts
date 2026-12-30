#!/usr/bin/env node
// Follows the scan's Claude Code run for scan.sh: shows which repos are done and what the
// scout is doing, saves the run's result and prints its answer. Exits 1 when it failed.
//
//   claude -p "/scan" --output-format stream-json --verbose | node scan-progress.ts <result.json> [repo,repo]

import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createProgress } from './progress.ts';
import { readProject } from './project.ts';
import { activityOf, parseEvent, toolUses } from './stream.ts';

const factory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const [out, only = ''] = process.argv.slice(2);
const total = only.split(',').filter(Boolean).length || readProject(factory).repos.length;
const of = total + 1; // the repos, then the PR
const label = `scouting ${total} repo${total === 1 ? '' : 's'}`;

const p = createProgress();
const written = new Set<string>();
let result: { is_error?: boolean; subtype?: string; result?: string } | undefined;
p.step(label, { n: 1, of });
for await (const line of createInterface({ input: process.stdin })) {
  const e = parseEvent(line);
  if (!e) continue;
  if (e.type === 'result') result = e as typeof result;
  const doing = activityOf(e, factory);
  if (doing) p.activity(doing);
  for (const { name, input } of toolUses(e)) {
    if (name !== 'Write' && name !== 'Bash') continue;
    const target = String(input.file_path ?? input.command ?? '');
    for (const [, repo] of target.matchAll(/\.factory\/scan\/([\w.-]+)\.yaml/g)) {
      if (written.has(repo)) continue;
      written.add(repo);
      p.log(`${repo}: profile written (${written.size} of ${total})`);
      p.step(label, { n: Math.min(written.size + 1, total), of });
    }
    if (target.includes('profiles-pr.ts')) p.step('opening the profiles PR', { n: of, of });
  }
}
const ok = !!result && !result.is_error;
p.stop(ok);
if (result) writeFileSync(out, `${JSON.stringify(result)}\n`);
if (!result) process.stderr.write('scan: Claude Code stopped without an answer. Is it signed in? Run claude once, then try again\n');
else if (!ok) process.stderr.write(`scan: it failed: ${result.result || result.subtype || 'no reason given'}\n`);
else console.log(result.result ?? '');
process.exit(ok ? 0 : 1);
