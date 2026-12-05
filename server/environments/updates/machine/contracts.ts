/** Existing VPS/Mac update wire channel. */
import type { OwnedChildProcesses } from '../../../lifecycle/contracts.ts';
import type { MachineUpdateOperations } from '../contracts.ts';
import type { PresenceJudgement, PresenceRecord } from '../../../executor/contracts.ts';
import type { FileUpdateAttemptStore } from '../attempts.ts';
import type {
  PublishedUpdate,
  UpdateProvider,
  MachineUpdateMachine,
  MachineUpdateState,
} from '../contracts.ts';

import type {
  MacUpdateAuthorization,
  MacUpdateCheck,
  MacUpdateReport,
  MacUpdateStatus,
} from '../../../executor/wire.generated.ts';
export type {
  MacRuntimeManifest,
  MacUpdateAuthorization,
  MacUpdateCheck,
  MacUpdatePhase,
  MacUpdatePrefetch,
  MacUpdateReport,
  MacUpdateStatus,
  MacUpdateTarget,
} from '../../../executor/wire.generated.ts';

export interface MachineUpdateHealthRead {
  readonly presence: PresenceJudgement['presence'];
  readonly identity: PresenceRecord['identity'];
}
export interface MachineUpdateCompositionContext {
  readonly root: string;
  readonly machine_id?: string;
  readonly archive_root?: string;
  readonly platform?: string;
  readonly platform_for?: (machine_id: string) => string;
  readonly machines: () => readonly MachineUpdateMachine[];
  readonly attempts: FileUpdateAttemptStore;
  readonly provider: UpdateProvider | null;
  readonly current_app_sha: string | null;
  readonly child_processes: OwnedChildProcesses;
  readonly signal: AbortSignal;
  ready_release(): PublishedUpdate | null;
  emit_change(): void;
}
export interface MachineUpdateServiceContract {
  for_machine(machine_id: string): MachineUpdateServiceContract;
  settled(): Promise<void>;
  machine_states(release?: PublishedUpdate | null): MachineUpdateState[];
  retry_machine(machine_id: string, attempt_id: string): void;
  prepare(release: PublishedUpdate): Promise<void>;
  check(): MacUpdateCheck;
  status(): MacUpdateStatus | null;
  authorize(request: MacUpdateAuthorization, health: MachineUpdateHealthRead): number;
  report(report: MacUpdateReport, health: MachineUpdateHealthRead | null): MacUpdateStatus;
  archive(request_id: string): string;
  prefetch_archive(archive_sha256: string): string;
}

export interface MachineUpdateComposition {
  readonly service: MachineUpdateServiceContract;
  operations: MachineUpdateOperations;
}
