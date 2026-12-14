/** Process observations and cleanup evidence never grant authority from a PID alone. */
import type { LocalHostBootIdentity } from '../conversation/local_child_contracts.ts';

export interface WorkerProcess {
  readonly pid: number;
  readonly birth: string;
  readonly parent: number;
  readonly group: number;
  readonly session: number;
  readonly zombie: boolean;
}
export interface WorkerProcessPrimitives {
  readonly owns_isolated_session_members: boolean;
  readonly requires_containment: boolean;
  host_boot(deadline: number): Promise<LocalHostBootIdentity>;
  /** A known launch PID needs only its own entry. Discovery still requires the whole table. */
  read_process?(pid: number, deadline: number): Promise<WorkerProcess | null>;
  snapshot(deadline: number): Promise<ReadonlyMap<number, WorkerProcess>>;
  is_absent(process: WorkerProcess, deadline: number): Promise<boolean>;
  signal(process: WorkerProcess, signum: number, deadline: number): Promise<boolean>;
  /**
   * Runs only in the isolated bootstrap, before backend execution. `lower_priority` raises the
   * nice value and, on Linux, the OOM score: a Worker's settings, never another conversation's.
   */
  prepare_launch(options: { lower_priority: boolean }): void;
}
export interface CgroupIdentity {
  readonly path: string;
  readonly inode: bigint;
  readonly root_device: bigint;
  readonly root_inode: bigint;
}
export interface WorkerCgroupPrimitives {
  create(token: string): Promise<CgroupIdentity>;
  join(identity: CgroupIdentity): Promise<void>;
  kill(identity: CgroupIdentity): Promise<void>;
  empty(identity: CgroupIdentity): Promise<boolean>;
  remove(identity: CgroupIdentity): Promise<void>;
}
/** One launch attempt in the executor user's launchd domain. Never a PID authority. */
export interface WorkerJobIdentity {
  readonly domain: string;
  readonly label: string;
}
export interface WorkerJobPrimitives {
  identity(root: string, token: string): WorkerJobIdentity;
  status(job: WorkerJobIdentity, deadline: number): Promise<'absent' | 'loaded' | 'running'>;
  stop(job: WorkerJobIdentity, deadline: number): Promise<void>;
  /** Best effort only, after the caller proves that the job is absent. */
  sweep(job: WorkerJobIdentity, deadline: number): Promise<void>;
}
export interface CleanupResult {
  readonly complete: boolean;
  readonly reason: string;
  readonly scope: string;
}
export interface CleanupUncertainty {
  readonly ticket_id: string | null;
  readonly conversation_id: string | null;
  readonly record_path: string;
  readonly reason: string;
}
export interface ReconciliationRecord {
  readonly record_path: string;
  readonly ticket_id: string | null;
  readonly conversation_id: string | null;
  readonly result: CleanupResult;
}
export interface ReconciliationResult extends CleanupResult {
  readonly records: readonly ReconciliationRecord[];
}
export interface InspectionContext {
  readonly primitives: WorkerProcessPrimitives;
  readonly host: LocalHostBootIdentity;
}
export interface ProcessObservation {
  readonly stable: ReadonlyMap<number, WorkerProcess>;
  readonly children: ReadonlyMap<number, readonly WorkerProcess[]>;
  readonly sessions: ReadonlyMap<number, readonly WorkerProcess[]>;
  readonly latest_sessions: ReadonlyMap<number, readonly WorkerProcess[]>;
}
/** Steps cross processes with separate monotonic clocks, so their times are wall clock. */
export interface LaunchStep {
  readonly step: string;
  readonly at: number;
}
/** Optional fields retain readable historical v1 journals. Inspectors validate authority. */
export interface WorkerProcessRecord {
  readonly version: 1;
  readonly ticket_id: string;
  processes: WorkerProcess[];
  host?: string;
  boot?: string;
  owner?: WorkerProcess | null;
  root?: WorkerProcess | null;
  isolated?: boolean;
  state?:
    | 'pending'
    | 'spawned'
    | 'registered'
    | 'running'
    | 'bootstrap_failed'
    | 'not_proven'
    | 'complete';
  launch_phase?: 'pending' | 'registered' | 'running';
  conversation_id?: string | null;
  source_child_id?: string | null;
  source_incarnation?: string | null;
  reason?: string;
  launch_revoked?: boolean;
  boot_ended?: boolean;
  launch_failed?: boolean;
  cgroup?: CgroupIdentity;
  cgroup_joined?: boolean;
  cgroup_error?: string;
  observation_error?: string;
  unattributed_session_members?: WorkerProcess[];
  launchd?: WorkerJobIdentity;
  launchd_socket_directory?: string;
  /** App-launcher launch steps in order, each with its wall-clock time in milliseconds. */
  launch_steps?: LaunchStep[];
  /** The app-launcher launch step that was under way when the launch failed. */
  launch_failed_step?: string;
  /** Absent means true: every record older than this field is a Worker's. */
  readonly worker_priority?: boolean;
}
