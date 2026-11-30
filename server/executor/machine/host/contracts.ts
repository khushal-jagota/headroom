import type {
  StopOptions,
  OwnedChildProcesses,
  OwnedOneShotChildren,
} from '../../../lifecycle/contracts.ts';
import type { MachineAdapterHost } from '../adapters.ts';
import type { MachineCatalog } from '../catalog/index.ts';
import type { ExecutorPaths } from '../configuration.ts';
import type { FilesService } from '../files.ts';
import type { MachineRunner } from '../runner/index.ts';
import type { OutboxStore } from '../storage/outbox.ts';
import type { AsyncCommandJournal } from '../storage/journal_contracts.ts';
import type { MachineHttpClient } from '../transport/http.ts';
import type { MachineFileTransport } from '../transport/files.ts';
import type { MachinePresence } from '../transport/presence.ts';
import type { MachineHttpOptions } from '../transport/contracts.ts';
import type { ExecutorIdentity, MacUpdateCheck } from '../../wire.generated.ts';
import type { GatewayOutbox } from '../ipc/outbox.ts';
import type { machine_runtime_settings } from '../../../core/config.ts';
import type { WorkerSupervisionRuntime } from '../../../worker_supervision/runtime.ts';

export interface MachineOwnedService {
  stop(options: StopOptions): Promise<void>;
  settled(): Promise<void>;
}
export interface MachineHostLoop extends MachineOwnedService {
  start(): void;
}
export interface MachineHostUpdates extends MachineHostLoop {
  offer(update: MacUpdateCheck): void;
}
export interface MachineInvocation {
  readonly child_processes: OwnedChildProcesses;
  readonly one_shot_children: OwnedOneShotChildren;
  readonly worker_supervision: WorkerSupervisionRuntime;
}
export interface MachineHostContext extends MachineInvocation {
  readonly identity: import('../../../execution_identity.ts').ExecutorIdentity;
  readonly runtime: ReturnType<typeof machine_runtime_settings>;
  readonly paths: ExecutorPaths;
  readonly client: MachineHttpClient;
  readonly files: FilesService;
  readonly update_files: FilesService;
  readonly transfer: MachineFileTransport;
  readonly outbox: OutboxStore;
  readonly gateway_outbox: GatewayOutbox;
  readonly journal: AsyncCommandJournal;
  readonly runner: MachineRunner;
  readonly presence: MachinePresence;
  request_exit(code: number): void;
  on_failure(error: Error): void;
}
/** Constructors stay inert. The host starts the resulting loops after journal replay. */
export interface MachineHostBindings {
  adapters(invocation: MachineInvocation): MachineAdapterHost;
  catalog(
    adapters: MachineAdapterHost,
    invocation: MachineInvocation,
    on_failure: (error: Error) => void,
    client: MachineHttpClient,
  ): MachineCatalog;
  updates(context: MachineHostContext): MachineHostUpdates;
  client?(
    server_url: string,
    executor_id: string,
    identity: ExecutorIdentity,
    options: MachineHttpOptions,
  ): MachineHttpClient;
}
export interface MachineHostOptions {
  readonly paths: ExecutorPaths;
  readonly revision: string;
  readonly build_id?: string;
  readonly executor_id: string;
  readonly panels_server_url: string;
  readonly identity?: ExecutorIdentity;
  readonly http?: MachineHttpOptions;
  readonly runtime?: ReturnType<typeof machine_runtime_settings>;
}
