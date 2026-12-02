import { spawnSync } from 'node:child_process';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ChildProcesses } from '../lifecycle/owned_processes.ts';
import { WorkerScratch } from '../conversation/worker_scratch.ts';
import { clean_npm_dependency_cache, npm_dependency_cache_root } from './npm_dependency_cache.ts';

let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'npm-dependency-cache-')));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

// Gap: nothing proves that a Worker's `npm ci` reaches the wrapper, that a second checkout with the
// same npm inputs gets the first checkout's files by hard link, or that other npm commands and
// changed inputs still reach the real npm. A stand-in npm records its calls, so no network is used.
test.skipIf(!['linux', 'darwin'].includes(process.platform))(
  'the Worker npm wrapper shares one node_modules between checkouts and leaves other commands alone',
  async () => {
    const fake = join(root, 'fake-npm'),
      calls = join(root, 'calls.txt');
    mkdirSync(fake);
    writeFileSync(
      join(fake, 'npm'),
      '#!/bin/sh\n' +
        `echo "$*" >> ${calls}\n` +
        '[ "$1" = --version ] && { echo 10.0.0; exit 0; }\n' +
        'dir=$PWD; [ "$1" = --prefix ] && dir=$2\n' +
        // Like the real `npm ci`, replace the whole tree.
        'rm -rf "$dir/node_modules"\n' +
        'mkdir -p "$dir/node_modules/pkg" "$dir/node_modules/.bin"\n' +
        'echo "module.exports = 1" > "$dir/node_modules/pkg/index.js"\n' +
        'ln -s ../pkg/index.js "$dir/node_modules/.bin/tool"\n',
      { mode: 0o755 },
    );
    vi.stubEnv('PLAN_EXECUTOR_ROOT', join(root, 'executor'));
    const processes = new ChildProcesses();
    const scratch = await WorkerScratch.create(
      { PLAN_TICKET_ID: 't_test', PATH: `${fake}:${process.env.PATH}` },
      { home: root, processes },
    );
    const npm = (cwd: string, ...args: string[]) =>
      spawnSync('npm', args, { cwd, env: scratch.environment, encoding: 'utf8' });
    const real_calls = () => readFileSync(calls, 'utf8').trim().split('\n');
    try {
      expect(npm(root, 'run', 'lint').status).toBe(0);
      expect(real_calls()).toEqual(['run lint']);

      for (const name of ['a', 'b']) {
        mkdirSync(join(root, name));
        writeFileSync(join(root, name, 'package.json'), '{"name":"proof"}');
        writeFileSync(join(root, name, 'package-lock.json'), '{"lockfileVersion":3}');
      }
      expect(npm(join(root, 'a'), 'ci', '--no-audit').status).toBe(0);
      expect(real_calls().at(-1)).toBe('ci --no-audit');
      const first = lstatSync(join(root, 'a/node_modules/pkg/index.js'));
      expect(first.mode & 0o222).toBe(0);

      const hit = npm(root, '--prefix', join(root, 'b'), 'ci');
      expect(hit.status).toBe(0);
      expect(hit.stderr).toContain('shared npm dependency cache');
      expect(real_calls().filter((line) => line.includes('ci'))).toHaveLength(1);
      expect(lstatSync(join(root, 'b/node_modules/pkg/index.js')).ino).toBe(first.ino);
      expect(readlinkSync(join(root, 'b/node_modules/.bin/tool'))).toBe('../pkg/index.js');

      writeFileSync(join(root, 'b', 'package-lock.json'), '{"lockfileVersion":3,"changed":1}');
      expect(npm(root, '--prefix', join(root, 'b'), 'ci').status).toBe(0);
      expect(real_calls().filter((line) => line.includes('ci'))).toHaveLength(2);
    } finally {
      await scratch.close();
    }
  },
);

// Gap: nothing proves that cleanup removes stale entries and orphaned partials but keeps a fresh one.
test('npm dependency cache cleanup removes entries unused for 30 days and orphaned partials', async () => {
  const cache = npm_dependency_cache_root(root),
    now = Date.now() / 1000,
    day = 24 * 60 * 60;
  for (const [name, age_days] of [
    ['fresh', 29],
    ['stale', 31],
    ['live.tmp', 0.5],
    ['orphan.tmp', 2],
  ] as const) {
    mkdirSync(join(cache, name, 'node_modules'), { recursive: true });
    utimesSync(join(cache, name), now - age_days * day, now - age_days * day);
  }
  expect((await clean_npm_dependency_cache(cache, now)).sort()).toEqual([
    join(cache, 'orphan.tmp'),
    join(cache, 'stale'),
  ]);
  expect(readdirSync(cache).sort()).toEqual(['fresh', 'live.tmp']);
});
