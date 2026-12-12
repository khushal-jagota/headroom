/**
 * File sync. Each Ticket's `artifacts/` and `logs/` folders and each Manager's `artifacts/` folder reach the home on its own
 * path, apart from every conversation item. One pass compares the folder with the versions the
 * home confirmed, sends each new or changed file once, and removes what the folder no longer has.
 */
import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { LOGS_DIRECTORY } from '../../../agent_homes/agent_home.ts';
import { ARTIFACTS_DIRECTORY } from '../../../files/logic/ticket_folder.ts';
import { observe_shutdown } from '../../../conversation/shutdown.ts';
import type { StopOptions } from '../../../lifecycle/contracts.ts';
import {
  FILE_MODIFIED_WINDOW_NS,
  MAX_ARTIFACT_UPLOADS,
  OUTBOX_RETRY_INITIAL_SECONDS,
  OUTBOX_RETRY_MAX_SECONDS,
} from '../configuration.ts';
import { contained_path, error_code } from '../file_metadata.ts';
import type { FilesService } from '../files.ts';
import type { OutboxStore, SyncedFileScope } from '../storage/outbox.ts';
import { ArtifactUploadSlots } from './artifact_upload_slots.ts';
import { ExecutorHttpError } from './errors.ts';
import type { MachineFileTransport } from './files.ts';

/** The one folder of an owner that transfers. A worktree, notes and all other files stay local. */
const ARTIFACTS = ARTIFACTS_DIRECTORY;
/** A Ticket's `logs/` also transfers, so the home keeps the problems that its Worker wrote down. */
const SYNCED_FOLDERS: Record<SyncedFileScope, readonly string[]> = {
  ticket: [ARTIFACTS, LOGS_DIRECTORY],
  manager: [ARTIFACTS],
};

/**
 * A Ticket's file path names its `artifacts/` folder. A Manager's is relative to that folder,
 * as the home serves it.
 */
function wire_path(scope: SyncedFileScope, relative_path: string): string {
  return scope === 'ticket' ? relative_path : relative_path.slice(ARTIFACTS.length + 1);
}

export interface ArtifactSyncOptions {
  readonly scope: SyncedFileScope;
  readonly store: Pick<
    OutboxStore,
    'home_files' | 'record_home_file' | 'forget_home_file' | 'pending_events'
  >;
  readonly files: Pick<FilesService, 'file_digest'>;
  readonly transfer: Pick<MachineFileTransport, 'upload_ticket_file' | 'remove_ticket_file'>;
  /** The folder that holds one folder per Ticket or per Manager. */
  readonly owners_root: string;
  readonly former_owners_root?: string | null;
  readonly owner_for_folder?: (folder: string) => string;
  readonly home_for_owner?: (owner: string) => string;
  /** Private inventory follows the same directory across an identity handoff. */
  readonly inventory_owner?: (owner: string) => string;
  readonly now_ns: () => bigint;
  readonly warn: (message: string) => void;
}
interface FoundFile {
  readonly relative_path: string;
  readonly source: string;
  readonly byte_count: number;
  readonly modified_ns: bigint;
}
function file_version(file: FoundFile): string {
  return `${file.byte_count}:${file.modified_ns}`;
}
function describe(error: unknown): string {
  if (error instanceof ExecutorHttpError)
    return `HTTP ${error.status} ${error.code}: ${error.message}`;
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}
/**
 * The home answered that it will never take this request as sent. A home from before the
 * file sync answers 404, and 408, 409 and 429 pass with time, so those retry.
 */
function refused(error: unknown): boolean {
  return (
    error instanceof ExecutorHttpError &&
    error.status >= 400 &&
    error.status < 500 &&
    ![404, 408, 409, 429].includes(error.status)
  );
}
const absent = (error: unknown) => ['ENOENT', 'ENOTDIR'].includes(error_code(error) ?? '');
const unreadable = (error: unknown) =>
  ['EACCES', 'EPERM', 'ELOOP'].includes(error_code(error) ?? '');

export class MachineArtifactSync {
  private readonly options: ArtifactSyncOptions;
  private readonly cancellation = new AbortController();
  private readonly upload_slots = new ArtifactUploadSlots();
  /** A present owner has a running pass. True means that another pass must follow it. */
  private readonly again = new Map<string, boolean>();
  private readonly passes = new Set<Promise<void>>();
  /** File versions that the home refused. They are not hashed or sent again until they change. */
  private readonly refusals = new Map<string, string>();
  private startup: Promise<void> | undefined;
  private closed = false;
  readonly request = (owner_id: string): void => {
    if (this.closed) return;
    owner_id = this.options.owner_for_folder?.(owner_id) ?? owner_id;
    if (this.again.has(owner_id)) {
      this.again.set(owner_id, true);
      return;
    }
    this.again.set(owner_id, false);
    const pass = this.run(owner_id).finally(() => this.passes.delete(pass));
    this.passes.add(pass);
  };
  constructor(options: ArtifactSyncOptions) {
    this.options = options;
  }
  private get activity(): string {
    return `${this.options.scope}_activity`;
  }
  /** A restart can interrupt a sync, so every owner's folder gets one pass at start. */
  start(): void {
    if (this.closed || this.startup) return;
    this.options.store.pending_events.on(this.activity, this.request);
    this.startup = (async () => {
      const folders = new Set<string>();
      for (const root of [this.options.owners_root, this.options.former_owners_root]) {
        if (!root) continue;
        try {
          for (const name of await readdir(root)) folders.add(name);
        } catch (error) {
          if (!absent(error))
            this.options.warn(`${this.options.scope} file sync cannot list: ${describe(error)}`);
        }
      }
      for (const name of folders) if (/^[A-Za-z0-9_-]+$/.test(name)) this.request(name);
    })();
  }
  private async run(owner_id: string): Promise<void> {
    const signal = this.cancellation.signal;
    let delay = OUTBOX_RETRY_INITIAL_SECONDS;
    try {
      while (!this.closed) {
        const current = this.options.owner_for_folder?.(owner_id) ?? owner_id;
        if (current !== owner_id) {
          this.request(current);
          return;
        }
        this.again.set(owner_id, false);
        let complete = false;
        try {
          complete = await this.pass(owner_id, signal);
        } catch (error) {
          if (this.closed) return;
          this.options.warn(
            `${this.options.scope} file sync failed ${this.options.scope}=${owner_id} retry_in=${delay}s: ${describe(error)}`,
          );
        }
        if (complete) {
          if (!this.again.get(owner_id)) return;
          delay = OUTBOX_RETRY_INITIAL_SECONDS;
          continue;
        }
        if (this.closed) return;
        await new Promise<void>((resolve) => {
          const timer = setTimeout(done, delay * 1000);
          function done() {
            clearTimeout(timer);
            signal.removeEventListener('abort', done);
            resolve();
          }
          signal.addEventListener('abort', done, { once: true });
        });
        delay = Math.min(delay * 2, OUTBOX_RETRY_MAX_SECONDS);
      }
    } finally {
      // Leave in the same step as the decision to end, so a request cannot join a dead pass.
      this.again.delete(owner_id);
    }
  }
  /** Lists the regular files. `whole` is false when a folder was absent or unreadable. */
  private async scan(owner_id: string): Promise<{ found: FoundFile[]; whole: boolean }> {
    const root =
      this.options.home_for_owner?.(owner_id) ?? join(this.options.owners_root, owner_id);
    const found: FoundFile[] = [];
    let whole = true;
    const folders = [...SYNCED_FOLDERS[this.options.scope]];
    while (folders.length) {
      const folder = folders.pop()!;
      let names: string[];
      try {
        names = (await readdir(contained_path(root, folder))).sort();
      } catch (error) {
        if (!absent(error) && !unreadable(error) && error_code(error) !== undefined) throw error;
        whole = false;
        continue;
      }
      for (const name of names) {
        const relative_path = `${folder}/${name}`;
        try {
          const source = contained_path(root, relative_path);
          const info = await lstat(source, { bigint: true });
          if (info.isDirectory()) folders.push(relative_path);
          else if (info.isFile())
            found.push({
              relative_path,
              source,
              byte_count: Number(info.size),
              modified_ns: info.mtimeNs,
            });
        } catch (error) {
          // A symlink or an unsafe name never transfers. A vanished entry is seen next pass.
          if (!absent(error) && !unreadable(error) && error_code(error) !== undefined) throw error;
          // An entry that cannot be read is not proof that its file was deleted.
          if (unreadable(error)) whole = false;
        }
      }
    }
    return { found, whole };
  }
  /** Returns false when a file changed under the pass, so another pass must follow. */
  private async pass(owner_id: string, signal: AbortSignal): Promise<boolean> {
    const { scope, store, files, transfer, warn } = this.options;
    const inventory_owner = this.options.inventory_owner?.(owner_id) ?? owner_id;
    const checked_ns = this.options.now_ns();
    const { found, whole } = await this.scan(owner_id);
    const held = new Map(
      store
        .home_files(scope, inventory_owner)
        .map(
          (row) =>
            [
              scope === 'ticket' ? row.relative_path : `${ARTIFACTS}/${row.relative_path}`,
              row,
            ] as const,
        )
        .filter(([relative_path]) =>
          SYNCED_FOLDERS[scope].some((folder) => relative_path.startsWith(`${folder}/`)),
        ),
    );
    let settled = true;
    if (whole) {
      const present = new Set(found.map((file) => file.relative_path));
      for (const [relative_path, row] of held) {
        if (present.has(relative_path)) continue;
        signal.throwIfAborted();
        try {
          await transfer.remove_ticket_file(
            {
              scope,
              owner_id,
              relative_path: row.relative_path,
              sha256: row.sha256,
              byte_count: row.byte_count,
            },
            signal,
          );
        } catch (error) {
          if (!refused(error)) throw error;
          warn(
            `Home refused removal ${scope}=${owner_id} ${row.relative_path}: ${describe(error)}`,
          );
          continue;
        }
        store.forget_home_file(scope, inventory_owner, row.relative_path);
      }
    }
    const changed = found.filter((file) => {
      const row = held.get(file.relative_path);
      if (row?.byte_count === file.byte_count && row.modified_ns === file.modified_ns) return false;
      return this.refusals.get(`${owner_id}/${file.relative_path}`) !== file_version(file);
    });
    const pending = changed.values();
    const upload = async (file: FoundFile) => {
      signal.throwIfAborted();
      try {
        const [sha256, byte_count] = await files.file_digest(file.source);
        signal.throwIfAborted();
        const row = held.get(file.relative_path);
        const relative_path = wire_path(scope, file.relative_path);
        if (row?.sha256 !== sha256 || row.byte_count !== byte_count)
          await transfer.upload_ticket_file(
            { scope, owner_id, relative_path, sha256, byte_count },
            file.source,
            signal,
          );
        store.record_home_file(scope, {
          owner_id: inventory_owner,
          relative_path,
          sha256,
          byte_count,
          // A file written this recently can change again without a new timestamp.
          modified_ns:
            checked_ns - file.modified_ns <= BigInt(FILE_MODIFIED_WINDOW_NS)
              ? -1n
              : file.modified_ns,
        });
      } catch (error) {
        if (signal.aborted) throw error;
        warn(`File not sent ${scope}=${owner_id} ${file.relative_path}: ${describe(error)}`);
        // A refusal or an unreadable file waits for a new version. Other failures retry.
        if (refused(error) || unreadable(error))
          this.refusals.set(`${owner_id}/${file.relative_path}`, file_version(file));
        else settled = false;
      }
    };
    if (scope === 'manager') {
      for (const file of pending) await upload(file);
    } else {
      // A following pass can replace or delete these paths only after all uploads settle.
      const results = await Promise.allSettled(
        Array.from({ length: Math.min(MAX_ARTIFACT_UPLOADS, changed.length) }, async () => {
          for (const file of pending)
            await this.upload_slots.run(owner_id, signal, () => upload(file));
        }),
      );
      const failed = results.find((result) => result.status === 'rejected');
      if (failed) throw failed.reason;
    }
    return settled;
  }
  stop(options: StopOptions): Promise<void> {
    this.closed = true;
    this.options.store.pending_events.off(this.activity, this.request);
    this.cancellation.abort();
    return observe_shutdown(
      this.settled(),
      options,
      `${this.options.scope} file sync remains unfinished at the shutdown deadline.`,
    );
  }
  async settled(): Promise<void> {
    await this.startup;
    while (this.passes.size) await Promise.allSettled([...this.passes]);
  }
}
