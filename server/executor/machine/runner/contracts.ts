/** Retained native custody. Command outcomes and event retirement stay with the runner. */
import type { WorkerSetupReport } from '../../wire.generated.ts';
import type { AccountSkillHome } from '../skills/legacy_server_links.ts';
import type {
  BackendChild,
  BackendChildFactory,
  BackendEventSink,
} from '../../../conversation/backends/contracts.ts';
import type { ResolvedConversationStart } from '../../../conversation/contracts.ts';
import type { ConversationMessageFiles } from '../../../conversation/message_files.ts';
import type { StopOptions } from '../../../lifecycle/contracts.ts';
import type {
  ChildReference,
  ConversationBackendKey,
  StartRun,
  TurnToken,
} from '../../wire.generated.ts';
import type { ExecutorPaths } from '../configuration.ts';
import type { FilesService } from '../files.ts';
import type { MachineSkillsPublisher } from '../skills/index.ts';
import type { FifoLock } from '../../../conversation/runtime/state.ts';
import type { WorkspaceIdentity, WorkspaceOptions } from '../../../ticket_workspaces/contracts.ts';
import type { MachineChildOwner } from './logic/child_owner.ts';
export interface MachineRunningChild {
  readonly reference: ChildReference;
  readonly capability: string;
  readonly native: BackendChild;
  readonly owner: MachineChildOwner;
  readonly launch_input: StartRun;
  readonly localized_start: ResolvedConversationStart;
  readonly workspace: WorkspaceIdentity | null;
  readonly lock: FifoLock;
  active_turn: TurnToken | null;
  /** Turn controls join activation, except named-turn steers. Retirement cancels before source join. */
  pending_agent_turn: { promise: Promise<TurnToken | null>; cancelled: AbortController } | null;
  readonly open_tool_calls: Set<string>;
  readonly background_task_ids: Set<string>;
  /** What the child runs, so that an older home's partial change on the wire can be read. */
  model: string | null;
  reasoning_effort: string | null;
}
export class MachineChildAdmissionRefused extends Error {}
export class MachinePermissionDenied extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MachinePermissionDenied';
  }
}
export interface MachineNativeChildrenOptions {
  readonly paths: ExecutorPaths;
  readonly workspace_home: string;
  readonly workspace_lock: FifoLock;
  readonly workspace_git: NonNullable<WorkspaceOptions['git_execution']>;
  readonly register_workspace: (
    child: ChildReference,
    workspace: WorkspaceIdentity,
  ) => Promise<void>;
  /** Tell the home server which Worker setup step this child's start is in. */
  readonly report_worker_setup: (
    child: ChildReference,
    step: WorkerSetupReport['step'],
  ) => Promise<void>;
  readonly factory: (start: ResolvedConversationStart) => BackendChildFactory;
  readonly native_skill_home: (backend: ConversationBackendKey) => AccountSkillHome;
  readonly event_sink: (reference: ChildReference) => BackendEventSink;
  readonly message_files: ConversationMessageFiles;
  readonly files: Pick<FilesService, 'open_directory' | 'close_directory'>;
  /** This owner closes publication before it joins native starts during shutdown. */
  readonly skills: Pick<
    MachineSkillsPublisher,
    'install_native_skill_snapshot' | 'stop' | 'settled'
  >;
  /** Ticket starts only. */
  readonly worker_cleanup: {
    refresh(ticket_id: string): Promise<void>;
    uncertain(ticket_id: string): boolean;
  };
  readonly on_failure: (error: Error) => void;
}
export interface MachineNativeChildrenContract {
  readonly admission_stopped: boolean;
  /** Under the child lock, invoking commits admission before native.start, or before the
   * thread request if the transport starts during checkout. Withdrawal can refuse until then. */
  start(
    reference: ChildReference,
    input: StartRun,
    invoking: () => void,
  ): Promise<MachineRunningChild>;
  authenticate(child_id: string | null, capability: string | null): MachineRunningChild;
  get(child_id: string): MachineRunningChild | null;
  retained_children(): readonly MachineRunningChild[];
  healthy_sources(): readonly ChildReference[];
  is_retiring(child_id: string): boolean;
  /** Fence new native work first. The command owner joins its commands/source work separately. */
  begin_retirement(reference: ChildReference): void;
  /** Each command invokes its withdrawal callback before native.stop or a retained stop join. */
  stop_child(reference: ChildReference, invoking: () => void): Promise<void>;
  /** Maintenance stops before command locks. Failure propagates without sealing this owner. */
  stop_native(reference: ChildReference): Promise<void>;
  /** Called only after the runner's required source work and stop proof settle. */
  retire(reference: ChildReference): void;
  stop(options: StopOptions): Promise<void>;
  /** Current actual close attempt. A failed attempt retains native capabilities for a later stop. */
  settled(): Promise<void>;
}
