/** Hold the replacement systemd service before its first lease while the installed home restarts. */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { attempt_path, FileUpdateAttemptStore } from '../../updates/attempts.ts';
import { unit_value } from '../units.ts';

interface Options {
  base: string;
  home_service: string;
  machine_service: string;
  machine_id: string;
  joined_updates: string;
  retry(): Promise<string>;
}

export async function overlap_installed_linux_trial(options: Options) {
  const execute = promisify(execFile);
  const control = (...args: string[]) =>
    execute('/usr/bin/systemctl', ['--user', ...args], { timeout: 45_000 });
  const result = await control('show', options.machine_service, '-p', 'FragmentPath', '--value');
  const fragment = result.stdout.trim();
  assert.ok(fragment.startsWith('/'), 'The joined machine must have an installed systemd unit');
  const drop_ins = join(dirname(fragment), options.machine_service + '.d');
  const drop_in = join(drop_ins, '90-panels-qualification-trial.conf');
  const gate = join(options.base, 'qualification-trial-gate');
  const entered = gate + '.entered';
  const release = gate + '.release';
  await mkdir(drop_ins, { recursive: true });
  await writeFile(
    gate,
    '#!/bin/sh\nset -eu\n: > "$1"\nfor attempt in $(seq 1 800); do\n' +
      '  test ! -f "$2" || exit 0\n  sleep 0.1\ndone\nexit 1\n',
    { mode: 0o700, flag: 'wx' },
  );
  await writeFile(
    drop_in,
    '[Service]\nExecStartPre=' + [gate, entered, release].map(unit_value).join(' ') + '\n',
    { flag: 'wx' },
  );
  const started = performance.now();
  try {
    await control('daemon-reload');
    const request_id = await options.retry();
    const signal = AbortSignal.timeout(90_000);
    while (
      !(await stat(entered).then(
        () => true,
        (error) => {
          if (error.code === 'ENOENT') return false;
          throw error;
        },
      ))
    )
      await delay(100, undefined, { signal });

    const pending = JSON.parse(
      await readFile(join(options.joined_updates, 'pending.json'), 'utf8'),
    );
    assert.equal(pending.request_id, request_id);
    const data = join(options.base, 'installed/data');
    const trial = JSON.parse(
      await readFile(
        join(data, 'mac-updates/linux/machines', options.machine_id, 'trial.json'),
        'utf8',
      ),
    );
    assert.equal(trial.target.request_id, request_id);
    assert.equal(trial.target.application_revision, pending.application_revision);

    await control('stop', options.home_service);
    const attempts = new FileUpdateAttemptStore(attempt_path(data), () => {});
    const previous = attempts.read();
    assert.equal(previous?.state, 'done');
    assert.equal(previous.to_sha, pending.application_revision);
    // Keep the installed bytes fixed so a different request for identical content
    // tests the request fence even when a build identity comparison would match.
    const newer_attempt = previous.attempt_id + '-qualification-overlap';
    const newer_request = 'qualification-overlap-' + options.machine_id;
    attempts.create({
      ...previous,
      attempt_id: newer_attempt,
      mac_attempt_id: 'qualification-overlap',
    });
    await control('start', options.home_service);
    return {
      request_id,
      revision: pending.application_revision as string,
      newer_attempt,
      newer_request,
      legacy: trial.legacy as boolean,
      overlap_seconds: (performance.now() - started) / 1000,
    };
  } finally {
    await writeFile(release, '');
    await rm(drop_in);
    await control('daemon-reload');
  }
}
