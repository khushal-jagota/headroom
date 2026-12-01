/**
 * The one gate that pauses writes for an owner update or a server move. Its update pause is
 * durable in a marker file, outside the database and its rollback snapshots, so the installer
 * and a restarted server keep it.
 */
import { randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { addAbortListener } from 'node:events';
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { constants } from 'node:os';
import { getSystemErrorName } from 'node:util';
import { PlannerError } from '../core/contracts.ts';
import { flock } from '../core/locks/flock.ts';
import { exclusive_existing_lock, missing } from './updates/attempts.ts';

function lock_error(errno: number): Error {
  return Object.assign(new Error('flock failed'), {
    errno: -errno,
    code: getSystemErrorName(-errno),
    syscall: 'flock',
  });
}
function sync_directory(path: string): void {
  const descriptor = openSync(path, 'r');
  try {
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

/** Each step closes more. A server move and a frozen startup seal everything. */
export type WriteAdmissionState = 'open' | 'sends_closed' | 'writes_closed' | 'sealed';
/** What holds writes paused. Only the holder reopens them. */
export type WritePauseReason = 'update' | 'move';
/**
 * `send` starts new work: an owner send or a conversation start. `write` is an ordinary HTTP
 * write. `machine` is a machine request. `save` finishes work that was already accepted.
 */
export type WriteLeaseKind = 'send' | 'write' | 'machine' | 'save';

const STEP: Record<WriteAdmissionState, number> = {
  open: 0,
  sends_closed: 1,
  writes_closed: 2,
  sealed: 3,
};
const REFUSED_FROM: Record<WriteLeaseKind, WriteAdmissionState> = {
  send: 'sends_closed',
  write: 'writes_closed',
  machine: 'writes_closed',
  save: 'sealed',
};

export interface WriteLease {
  admitted: boolean;
  release(): void;
}

export class WriteAdmission {
  /** The update marker file, or null for a conversation system that runs without a server. */
  readonly path: string | null;
  private _state: WriteAdmissionState;
  private _reason: WritePauseReason | null;
  private move_id: string | null = null;
  /** The process is stopping. Only machine requests are still admitted. */
  private stopping = false;
  /** The running home exchanged two compatible, authenticated machine leases during this freeze. */
  prepared_home_attempt: string | null = null;
  private current_generation = 0;
  private durable_generation = 0;
  /** Machine requests are counted apart: a machine long poll is not workspace work. */
  private workspace_leases = 0;
  private machine_leases = 0;
  private waiters = new Set<() => void>();
  private readonly send_scope = new AsyncLocalStorage<{ active: boolean }>();
  constructor(path: string | null) {
    this.path = path;
    // A server that starts behind an update marker is a trial or an interrupted update.
    const marked = path !== null && existsSync(path);
    this._state = marked ? 'sealed' : 'open';
    this._reason = marked ? 'update' : null;
  }
  get state(): WriteAdmissionState {
    return this._state;
  }
  /** What holds writes paused, or null while they are open. */
  get reason(): WritePauseReason | null {
    return this._reason;
  }
  /** Every write and send is admitted. */
  get writes_admitted(): boolean {
    return this._state === 'open' && !this.stopping;
  }
  get writes_closed(): boolean {
    return STEP[this._state] >= STEP.writes_closed;
  }
  get sealed(): boolean {
    return this._state === 'sealed' || this.stopping;
  }
  get generation(): number {
    return this.current_generation;
  }
  /** Admitted workspace work is running. Machine requests do not count. */
  get active(): boolean {
    return this.workspace_leases !== 0;
  }
  get drained(): boolean {
    return this.workspace_leases === 0 && this.machine_leases === 0;
  }
  refusal(): PlannerError {
    return new PlannerError(
      'update_in_progress',
      this._reason === 'move'
        ? 'Writes are paused while Panels moves to another server.'
        : 'Writes are paused for an owner update.',
    );
  }
  /** Close at least to `state`. A move takes the pause over from an update. */
  close(
    reason: WritePauseReason,
    state: Exclude<WriteAdmissionState, 'open'>,
    move_id?: string,
  ): number {
    if (this._reason === 'move' && reason !== 'move')
      throw new Error('A server move holds writes paused.');
    this.prepared_home_attempt = null;
    if (STEP[state] > STEP[this._state]) this._state = state;
    this._reason = reason;
    this.move_id = reason === 'move' ? (move_id ?? null) : null;
    return ++this.current_generation;
  }
  /** Only the holder reopens. Returns the new generation, or null for another holder. */
  reopen(reason: WritePauseReason, move_id?: string): number | null {
    if (this._reason !== reason || (reason === 'move' && this.move_id !== move_id)) return null;
    this.prepared_home_attempt = null;
    this._state = 'open';
    this._reason = null;
    this.move_id = null;
    return ++this.current_generation;
  }
  reopen_if_current(generation: number): number | null {
    return generation === this.current_generation ? this.reopen('update') : null;
  }
  /** Shutdown. Nothing reopens it. */
  stop(): void {
    this.stopping = true;
  }
  persist(attempt_id: string, generation: number): void {
    const path = this.marker_path();
    const parent = dirname(path);
    mkdirSync(parent, { recursive: true });
    const temporary = join(parent, `.update-barrier-${randomUUID()}`);
    try {
      const descriptor = openSync(temporary, 'wx', 0o600);
      try {
        writeFileSync(descriptor, attempt_id + '\n');
        fsyncSync(descriptor);
      } finally {
        closeSync(descriptor);
      }
      exclusive_existing_lock(path + '.lock', () => {
        if (generation !== this.current_generation) return;
        renameSync(temporary, path);
        this.durable_generation = generation;
      });
      sync_directory(parent);
    } finally {
      try {
        unlinkSync(temporary);
      } catch (error) {
        if (!missing(error)) throw error;
      }
    }
  }
  /** Close writes for the update and write its marker. The installer removes the marker. */
  freeze(attempt_id: string): void {
    this.persist(attempt_id, this.close('update', 'writes_closed'));
  }
  remove(generation: number): void {
    const path = this.marker_path();
    const parent = dirname(path);
    mkdirSync(parent, { recursive: true });
    exclusive_existing_lock(path + '.lock', () => {
      if (generation !== this.current_generation) return;
      try {
        unlinkSync(path);
      } catch (error) {
        if (!missing(error)) throw error;
      }
      this.durable_generation = generation;
    });
    sync_directory(parent);
  }
  /** Follow the marker that another process changed, while this process has not moved on. */
  refresh(): void {
    if (this.path === null || this.durable_generation !== this.current_generation) return;
    if (existsSync(this.path)) {
      if (this._state === 'open') {
        this._state = 'writes_closed';
        this._reason = 'update';
      }
    } else if (this._reason === 'update') {
      this._state = 'open';
      this._reason = null;
    }
  }
  private marker_path(): string {
    if (this.path === null) throw new Error('This write gate has no update marker');
    return this.path;
  }
  installer_guard<T>(_attempt_id: string, action: (active: boolean) => T): T {
    const descriptor = openSync(join(dirname(this.marker_path()), 'update-installer.lock'), 'a+');
    let owned = false;
    try {
      const errno = flock(descriptor, 'try-exclusive');
      if (errno === constants.errno.EAGAIN || errno === constants.errno.EWOULDBLOCK)
        return action(true);
      if (errno !== 0) throw lock_error(errno);
      owned = true;
      return action(false);
    } finally {
      if (owned) flock(descriptor, 'unlock');
      closeSync(descriptor);
    }
  }
  installer_active(attempt_id: string): boolean {
    return this.installer_guard(attempt_id, (active) => active);
  }
  /** Whether a lease of this kind is admitted now. */
  admits(kind: WriteLeaseKind): boolean {
    if (this.stopping && kind !== 'machine') return false;
    // A send that this send admitted keeps its admission until writes seal.
    const step =
      kind === 'send' && this.send_scope.getStore()?.active === true
        ? STEP.sealed
        : STEP[REFUSED_FROM[kind]];
    return STEP[this._state] < step;
  }
  /** Admission for one piece of work. A send holds it through its preparation and dispatch. */
  lease(kind: WriteLeaseKind): WriteLease;
  lease<T>(kind: WriteLeaseKind, action: (admitted: boolean) => T): T;
  lease<T>(kind: WriteLeaseKind, action?: (admitted: boolean) => T): T | WriteLease {
    const inherited = kind === 'send' && this.send_scope.getStore()?.active === true;
    const admitted = this.admits(kind);
    if (admitted) {
      if (kind === 'machine') this.machine_leases++;
      else this.workspace_leases++;
    }
    let released = false;
    const release = () => {
      if (released || !admitted) return;
      released = true;
      if (kind === 'machine') this.machine_leases--;
      else this.workspace_leases--;
      if (this.drained) {
        for (const resolve of this.waiters) resolve();
        this.waiters.clear();
      }
    };
    if (!action) return { admitted, release };
    const scope = admitted && kind === 'send' && !inherited ? { active: true } : null;
    const finish = () => {
      if (scope) scope.active = false;
      release();
    };
    let result: T;
    try {
      result = scope ? this.send_scope.run(scope, () => action(admitted)) : action(admitted);
    } catch (error) {
      finish();
      throw error;
    }
    if (result instanceof Promise) return result.finally(finish) as T;
    finish();
    return result;
  }
  /** Wait until every admitted lease, workspace and machine, has ended. */
  drain(signal?: AbortSignal): Promise<void> {
    if (this.drained || signal?.aborted) return Promise.resolve();
    const { promise, resolve } = Promise.withResolvers<void>();
    const finished = () => {
      this.waiters.delete(finished);
      resolve();
    };
    this.waiters.add(finished);
    const subscription = signal === undefined ? undefined : addAbortListener(signal, finished);
    return promise.finally(() => subscription?.[Symbol.dispose]());
  }
}

/** A terminal installer releases only its own marker, while retaining its lifetime lock. */
export function release_update_marker(data_directory: string, attempt_id: string): void {
  const path = join(data_directory, 'update-barrier.json');
  exclusive_existing_lock(path + '.lock', () => {
    let owner: string;
    try {
      owner = readFileSync(path, 'utf8').trim();
    } catch (error) {
      if (missing(error)) return;
      throw error;
    }
    if (owner !== attempt_id) return;
    unlinkSync(path);
    sync_directory(data_directory);
  });
}

/** Hold the installer's kernel lock, or report that a live installer holds it. */
export async function with_installer_lock<T>(
  data_directory: string,
  attempt_id: string | null,
  operation: (descriptor: number) => Promise<T>,
): Promise<{ acquired: false } | { acquired: true; result: T }> {
  const descriptor = openSync(join(data_directory, 'update-installer.lock'), 'a+');
  let owned = false;
  try {
    const errno = flock(descriptor, 'try-exclusive');
    if (errno === constants.errno.EAGAIN || errno === constants.errno.EWOULDBLOCK)
      return { acquired: false };
    if (errno !== 0) throw lock_error(errno);
    owned = true;
    if (attempt_id !== null) writeFileSync(descriptor, attempt_id + '\n');
    return { acquired: true, result: await operation(descriptor) };
  } finally {
    if (owned) flock(descriptor, 'unlock');
    closeSync(descriptor);
  }
}
