import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import { applySource, hashDir, LOCK, readLock, verify } from './skills.ts';

const HUB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function fixture(): { hub: string; clone: string } {
  const hub = mkdtempSync(path.join(tmpdir(), 'skills-hub-'));
  const clone = mkdtempSync(path.join(tmpdir(), 'skills-up-'));
  mkdirSync(path.join(hub, '.claude', 'skills'), { recursive: true });
  writeFileSync(path.join(clone, 'LICENSE'), 'MIT License\n');
  mkdirSync(path.join(clone, 'skills', 'review', 'references'), { recursive: true });
  writeFileSync(path.join(clone, 'skills', 'review', 'SKILL.md'), '---\nname: review\ndescription: d\n---\n# Review\n');
  writeFileSync(path.join(clone, 'skills', 'review', 'references', 'a.md'), 'a\n');
  writeFileSync(
    path.join(hub, LOCK),
    JSON.stringify({
      sources: { up: { repo: 'acme/skills', commit: '', license: 'MIT', licenseFile: 'LICENSE' } },
      skills: [{ name: 'acme-review', source: 'up', path: 'skills/review', sha256: '' }],
    }),
  );
  return { hub, clone };
}

describe('vendored skills', () => {
  it('every vendored skill in this hub matches the lock and has a license', () => {
    assert.deepEqual(verify(HUB), []);
    const lock = readLock(HUB);
    for (const s of Object.values(lock.sources)) assert.match(s.commit, /^[0-9a-f]{40}$/);
  });

  it('vendors a skill under its local name, adds the license and pins the commit', () => {
    const { hub, clone } = fixture();
    assert.deepEqual(applySource(hub, 'up', clone, 'a'.repeat(40)), ['acme-review']);
    const dir = path.join(hub, '.claude', 'skills', 'acme-review');
    assert.match(readFileSync(path.join(dir, 'SKILL.md'), 'utf8'), /^---\nname: acme-review\n/);
    assert.equal(readFileSync(path.join(dir, 'LICENSE'), 'utf8'), 'MIT License\n');
    const lock = readLock(hub);
    assert.equal(lock.sources.up.commit, 'a'.repeat(40));
    assert.equal(lock.skills[0].sha256, hashDir(dir));
    assert.deepEqual(verify(hub), []);
  });

  it('fails when a vendored file is edited, added or the skill is missing', () => {
    const { hub, clone } = fixture();
    applySource(hub, 'up', clone, 'a'.repeat(40));
    const dir = path.join(hub, '.claude', 'skills', 'acme-review');
    appendFileSync(path.join(dir, 'references', 'a.md'), 'local tweak\n');
    assert.match(verify(hub).join(), /changed since it was vendored/);
    applySource(hub, 'up', clone, 'a'.repeat(40));
    writeFileSync(path.join(dir, 'extra.md'), 'x');
    assert.match(verify(hub).join(), /changed since it was vendored/);
    const lock = readLock(hub);
    lock.skills.push({ name: 'gone', source: 'up', path: 'skills/gone', sha256: '' });
    writeFileSync(path.join(hub, LOCK), JSON.stringify(lock));
    assert.match(verify(hub).join(), /gone: missing/);
  });

  it('refuses an unknown source or a path without SKILL.md', () => {
    const { hub, clone } = fixture();
    assert.throws(() => applySource(hub, 'nope', clone, 'x'), /unknown source/);
    const lock = readLock(hub);
    lock.skills[0].path = 'skills/none';
    writeFileSync(path.join(hub, LOCK), JSON.stringify(lock));
    assert.throws(() => applySource(hub, 'up', clone, 'x'), /no SKILL.md/);
  });
});
