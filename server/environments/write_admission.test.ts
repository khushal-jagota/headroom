import { expect, test } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WriteAdmission, with_installer_lock, release_update_marker } from './write_admission.ts';

test('retains admitted saves and rejects a stale durable cut after cancellation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'panels-update-cut-'));
  try {
    const barrier = new WriteAdmission(join(root, 'update-barrier.json'));
    const save = barrier.lease('machine');
    const cut = barrier.close('update', 'writes_closed');
    barrier.persist('first', cut);
    expect(new WriteAdmission(barrier.path).writes_closed).toBe(true);
    expect(barrier.lease('machine').admitted).toBe(false);
    let drained = false;
    const drain = barrier.drain().then(() => {
      drained = true;
    });
    await Promise.resolve();
    expect(drained).toBe(false);
    save.release();
    await drain;
    const canceled = barrier.reopen('update')!;
    barrier.refresh();
    expect(barrier.writes_closed).toBe(false);
    barrier.remove(canceled);
    barrier.freeze('second');
    barrier.persist('first', cut);
    barrier.remove(canceled);
    expect(readFileSync(barrier.path!, 'utf8')).toBe('second\n');
    expect(barrier.reopen_if_current(cut)).toBeNull();
    barrier.remove(barrier.reopen('update')!);
    expect(new WriteAdmission(barrier.path).writes_closed).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('uses the actual installer lock and preserves a successor marker on terminal cleanup', async () => {
  const root = mkdtempSync(join(tmpdir(), 'panels-update-owner-'));
  try {
    const barrier = new WriteAdmission(join(root, 'update-barrier.json'));
    barrier.freeze('old');
    let finish!: () => void;
    const held = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const installer = with_installer_lock(root, 'old', async () => {
      await held;
      release_update_marker(root, 'old');
      return 0;
    });
    expect(barrier.installer_active('unrelated-record-text')).toBe(true);
    expect(await with_installer_lock(root, 'new', async () => 1)).toEqual({ acquired: false });
    barrier.freeze('new');
    finish();
    expect(await installer).toEqual({ acquired: true, result: 0 });
    expect(barrier.installer_active('old')).toBe(false);
    expect(readFileSync(barrier.path!, 'utf8')).toBe('new\n');
    await with_installer_lock(root, 'new', async () => release_update_marker(root, 'new'));
    barrier.refresh();
    expect(barrier.writes_closed).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Distinct risk: the two former gates are one state now. Each step must refuse exactly the
// work it refused before, and only the holder of a pause may reopen it.
test('closes work by step and reopens only for the holder of the pause', async () => {
  const gate = new WriteAdmission(null);
  const admitted = () =>
    (['send', 'write', 'machine', 'save'] as const).filter((kind) => gate.admits(kind));
  expect(admitted()).toEqual(['send', 'write', 'machine', 'save']);
  gate.close('update', 'sends_closed');
  expect(admitted()).toEqual(['write', 'machine', 'save']);
  gate.close('update', 'writes_closed');
  expect(admitted()).toEqual(['save']);
  // A move takes the pause over, and an update can neither reopen it nor take it back.
  gate.close('move', 'sealed', 'move-1');
  expect(admitted()).toEqual([]);
  expect(gate.reopen('update')).toBeNull();
  expect(gate.reopen('move', 'move-2')).toBeNull();
  expect(() => gate.close('update', 'sends_closed')).toThrow();
  expect(gate.reason).toBe('move');
  expect(gate.reopen('move', 'move-1')).not.toBeNull();
  expect(gate.writes_admitted).toBe(true);
  // A send that was admitted keeps its later starts until writes seal.
  await gate.lease('send', async () => {
    gate.close('update', 'sends_closed');
    expect(gate.admits('send')).toBe(true);
    expect(gate.lease('send', (admitted) => admitted)).toBe(true);
  });
  expect(gate.admits('send')).toBe(false);
  gate.reopen('update');
  // A machine long poll is not workspace work, and shutdown refuses everything else.
  const poll = gate.lease('machine');
  expect(gate.active).toBe(false);
  expect(gate.drained).toBe(false);
  gate.stop();
  expect(admitted()).toEqual(['machine']);
  poll.release();
  expect(gate.drained).toBe(true);
});
