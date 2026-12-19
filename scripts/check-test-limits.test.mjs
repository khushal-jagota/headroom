import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

test('only an unchanged staging release inherits test limit approval', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'test-limits-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  mkdirSync(join(cwd, 'scripts'));
  function tree(limit) {
    const suites = ['iphone', 'chromium', 'electron', 'server', 'web'];
    const inventory = Object.fromEntries(suites.map(name => [name, { limit }]));
    writeFileSync(join(cwd, 'scripts/test-inventory.json'), JSON.stringify(inventory));
    git('add', 'scripts');
    return git('write-tree');
  }
  const commit = (contents, ...parents) =>
    git('commit-tree', contents, ...parents.flatMap(parent => ['-p', parent]), '-m', 'fixture');
  const original = tree(1);
  const start = commit(original);
  const base = commit(original, start);
  const raised = tree(2);
  const topic = commit(raised, start);
  const pin = commit(raised, start, topic);
  git('update-ref', 'refs/remotes/origin/staging', commit(raised, pin));

  function check(head, contents, target, approval = '') {
    git('update-ref', 'HEAD', commit(contents, base, head));
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('./check-test-limits.mjs', import.meta.url))], {
      cwd, encoding: 'utf8',
      env: { ...process.env, GITHUB_BASE_REF: target, PANELS_HEAD_SHA: head,
        PANELS_BASE_SHA: base, PANELS_TEST_CEILING_APPROVED_HEAD: approval },
    });
    if (result.status !== 0) assert.match(result.stderr, /need separate Chief approval/);
    return result.status;
  }

  const release = commit(raised, pin, base);
  assert.equal(check(release, raised, 'main', topic), 0);
  assert.equal(check(commit(raised, topic, base), raised, 'main'), 1);
  assert.equal(check(release, raised, 'staging', topic), 1);
  assert.equal(check(release, raised, 'staging', release), 0);
  const changed = tree(3);
  assert.equal(check(commit(changed, pin, base), changed, 'main'), 1);
});
