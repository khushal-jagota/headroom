/** Mac-owned runtime settings. Protocol types remain with the shared wire owner. */
import { isIP } from 'node:net';
import fs from 'node:fs';
import { ExecutorValidationError } from '../protocol_errors.ts';
import { local_server_address } from '../../server_link/logic.ts';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { path_is_within } from '../../core/path_containment.ts';
import { homedir } from 'node:os';
import { resolve_path_sync } from '../../core/path_resolution.ts';
import { safe_component } from './file_metadata.ts';
import { ManagerWorkspaces } from './manager_workspaces.ts';
import { STOP_SECONDS } from '../../worker_supervision/config.ts';
import {
  default_executor_root,
  executor_socket_path,
  expand_executor_path,
  python_executor_root,
} from './platform.ts';
export {
  MACHINE_AWAY_AFTER_SECONDS,
  MAX_WORKSPACE_STATES_BYTES,
  MAX_WORKSPACE_STATE_IDS,
} from '../configuration.ts';

export const MAX_ENVELOPE_BYTES = 1024 * 1024;
export const MAX_TOOL_DETAIL_CHARACTERS = 64 * 1024;
export const FILE_MODIFIED_WINDOW_NS = 2_000_000_000;
export const FILE_CHUNK_BYTES = 256 * 1024;
export const TRANSFER_CHUNK_BYTES = 64 * 1024;
// Keep a week of retries after the normal seven-day Ticket folder lifetime.
export const SIMULATOR_RETRY_SECONDS = 14 * 24 * 60 * 60;
// Five minutes offline, then two minutes for discovery, retry backoff, and the answer.
export const CLI_RESULT_TIMEOUT_SECONDS = 420;
export const CLI_READ_RETRY_SECONDS = 1;
export const CLI_TRANSPORT_RESERVE_SECONDS = 5;
export const REQUEST_TIMEOUT_SECONDS = 30;
export const HTTP_CONNECT_TIMEOUT_SECONDS = 10;
export const HTTP_CLOSE_TIMEOUT_SECONDS = 5;
export const MAX_OUTBOX_SENDERS = 4;
export const MAX_ARTIFACT_UPLOADS = 2;
export const OUTBOX_ITEM_DELIVERY_SECONDS = CLI_RESULT_TIMEOUT_SECONDS;
export const OUTBOX_RETRY_INITIAL_SECONDS = 1;
export const OUTBOX_RETRY_MAX_SECONDS = 60;
export const CONNECTION_FAILURE_LOG_INTERVAL_SECONDS = 60;
export const LAUNCH_AGENT_RESTART_THROTTLE_SECONDS = 10;
export const LEASE_INTERVAL_SECONDS = 10;
export const LEASE_TIMEOUT_SECONDS = 10;
export const LEASE_CONTINUITY_SECONDS = 25;
export const MAX_LEASE_WAITING_CONVERSATIONS = 64;
export const COMMAND_POLL_HOLD_SECONDS = 50;
export const MIRROR_WARMUP_SECONDS = 60;
export const NETWORK_MIRROR_WARMUP_SECONDS = 5;
export const COMMAND_POLL_TIMEOUT_SECONDS = 60;
export const MAX_MAILBOX_POLL_COMMANDS = 32;
export const MAX_MAILBOX_POLL_BYTES = 4 * 1024 * 1024;
export const MAX_COMMAND_OUTCOMES_PER_REPORT = 32;
export const MAX_COMMAND_OUTCOME_REPORT_BYTES = 4 * 1024 * 1024;
export const COMMAND_OUTCOME_TIMEOUT_SECONDS = 10;
export const STEER_DELIVERY_LIMIT_SECONDS = 10;
export const MODEL_LIST_LIMIT_SECONDS = 35;
export const MAX_ITEM_BATCH_ITEMS = 32;
export const MAX_ITEM_BATCH_BYTES = 4 * 1024 * 1024;
export const ITEM_BATCH_TIMEOUT_SECONDS = 30;
export const FILE_TRANSFER_STALL_SECONDS = 60;
export const INPUT_DOWNLOAD_RETRY_INITIAL_SECONDS = 1;
export const INPUT_DOWNLOAD_MAX_ATTEMPTS = 3;
export const LIVE_READ_TIMEOUT_SECONDS = 25;
export const MAX_LIVE_EVENTS_PER_BATCH = 64;
export const LIVE_EVENT_TIMEOUT_SECONDS = 5;
export const AGENT_CHILD_NICE = 10;
export const ORPHAN_AGENT_TERMINATION_GRACE_SECONDS = 10;

export interface MachineHttpConnectorSettings {
  readonly limit: number;
  readonly force_close: boolean;
  readonly keepalive_timeout: number | null;
}
function connector(limit: number, force_close = false, keepalive_timeout: number | null = null) {
  return Object.freeze({ limit, force_close, keepalive_timeout });
}
export const MACHINE_LEASE_CONNECTOR = connector(1, true);
export const MACHINE_POLL_CONNECTOR = connector(1, true);
export const MACHINE_OUTCOME_CONNECTOR = connector(2, true);
export const MACHINE_ITEMS_CONNECTOR = connector(0, false, 15);
export const MACHINE_DOWNLOADS_CONNECTOR = connector(0, false, 15);
export const MACHINE_READS_CONNECTOR = connector(4, false, 15);
export const MACHINE_LIVE_CONNECTOR = connector(4, false, 5);

export const EXECUTOR_ROOT_ENV = 'PLAN_EXECUTOR_ROOT';
export const EXECUTOR_CHILD_ID_ENV = 'PLAN_EXECUTOR_CHILD_ID';
export const EXECUTOR_CAPABILITY_ENV = 'PLAN_EXECUTOR_CAPABILITY';
export const NATIVE_SKILLS_DIR_ENV = 'PLAN_NATIVE_SKILLS_DIR';

export { MACHINE_UPDATE_SCHEMA_VERSION } from '../configuration.ts';
export const MACHINE_RUNTIME_UPDATE_EXIT_CODE = 75;
export const MACHINE_SERVICE_TRIAL_FILE = 'machine-service-trial.json';
export const MACHINE_SERVICE_TRIAL_ENV = 'PLAN_EXECUTOR_MACHINE_SERVICE_TRIAL';
export const MACHINE_WORKER_APP_ENV = 'PLAN_EXECUTOR_WORKER_LAUNCHER';
export const MACHINE_RUNTIME_CHILD_ENV = 'PLAN_EXECUTOR_RUNTIME_CHILD';
export const MACHINE_RUNTIME_READY_ENV = 'PLAN_EXECUTOR_RUNTIME_READY';
export const MACHINE_RUNTIME_HANDOFF_ENV = 'PLAN_EXECUTOR_RUNTIME_HANDOFF';
export const MACHINE_UPDATE_POLL_SECONDS = 1;
export const MACHINE_DOWNLOAD_RETRY_INITIAL_SECONDS = 5;
export const MACHINE_DOWNLOAD_RETRY_MAX_SECONDS = 300;
export const MAC_HANDOVER_CLOSE_RETRY_MAX_SECONDS = 60;
export const MACHINE_RUNTIME_READY_TIMEOUT_SECONDS = 60;
export const MACHINE_UPDATE_TERMINATE_SECONDS = 10;
export const LINUX_UPDATE_TERMINATE_SECONDS = STOP_SECONDS + 10;
export const MAX_MAC_RUNTIME_ARCHIVE_BYTES = 2 * 1024 ** 3;
export const MAX_MAC_RUNTIME_EXPANDED_BYTES = 4 * 1024 ** 3;
export const MAX_MACHINE_UPDATE_RESPONSE_BYTES = 64 * 1024;
export const MAX_MAC_RUNTIME_MANIFEST_BYTES = 16 * 1024;
export const MAX_MACHINE_UPDATE_DETAIL_CHARACTERS = 500;
export const MAC_RUNTIME_ARCHIVE_NAME = 'panels-mac-runtime.tar.gz';
export const MAC_RUNTIME_MANIFEST_NAME = 'mac-runtime.json';

/** The server's own folders, when machine code works in them over the local link. */
export interface ServerFolders {
  readonly tickets: string;
  readonly chief: string;
  readonly managers: string;
}
/** Persistent paths only. Construction opens neither a journal nor an outbox. */
export class ExecutorPaths {
  readonly root: string;
  /** Set only for the server's own machine code, on the local link with the home identity. */
  readonly server_folders: ServerFolders | null;
  readonly manager_workspaces: ManagerWorkspaces;
  constructor(root: string, server_folders: ServerFolders | null = null) {
    this.root = root;
    this.server_folders = server_folders;
    this.manager_workspaces = new ManagerWorkspaces(root);
  }
  get workspace(): string {
    return join(this.root, 'workspace');
  }
  get spool(): string {
    return join(this.root, 'spool');
  }
  /** The Tickets root: one folder per Ticket that runs on this machine. */
  get ticket_folders(): string {
    return this.server_folders?.tickets ?? join(this.root, 'artifacts', 'tickets');
  }
  get chief_home(): string {
    return this.server_folders?.chief ?? join(this.root, 'chief');
  }
  /** A former home can still have sessions tied to this private tree. */
  get former_manager_root(): string | null {
    const root = this.server_folders?.managers;
    return root && basename(root) === 'sprint-items' ? root : null;
  }
  /** New Manager homes always start under a canonical root. */
  get managers(): string {
    const former = this.former_manager_root;
    return former === null
      ? (this.server_folders?.managers ?? join(this.root, 'managers'))
      : join(dirname(former), 'managers');
  }
  manager_home(manager_id: string): string {
    const id = safe_component(manager_id);
    const folder = this.manager_workspaces.existing_folder(id) ?? id;
    const former = this.former_manager_root;
    if (former !== null) {
      const saved = join(former, folder);
      if (fs.lstatSync(saved, { throwIfNoEntry: false })) return saved;
    }
    return join(this.managers, folder);
  }
  get message_files_anchor(): string {
    return join(this.root, 'artifacts', 'message-files.db');
  }
  get skills(): string {
    return join(this.root, 'skills');
  }
  get run(): string {
    return join(this.root, 'run');
  }
  get ipc_socket(): string {
    return executor_socket_path(this.root);
  }
}
function refuse_configuration(message: string): never {
  throw new ExecutorValidationError(message);
}
function inode(path: string): readonly [bigint, bigint] | null {
  try {
    const status = fs.statSync(path, { bigint: true });
    return [status.dev, status.ino];
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return null;
    throw error;
  }
}
export function executor_paths(environment: NodeJS.ProcessEnv = process.env): ExecutorPaths {
  const home = environment.HOME ?? homedir();
  if (!home || !isAbsolute(home)) refuse_configuration('executor HOME must be an absolute path');
  const configured = (environment[EXECUTOR_ROOT_ENV] ?? '').trim();
  const root = configured
    ? expand_executor_path(configured, environment)
    : default_executor_root(home, environment.XDG_DATA_HOME);
  const resolved = resolve_path_sync(root);
  const legacy = resolve_path_sync(python_executor_root(home, environment.XDG_DATA_HOME));
  if (path_is_within(legacy, resolved))
    refuse_configuration('TypeScript executor root must be separate from the Python executor root');
  const legacy_inode = inode(legacy);
  if (legacy_inode !== null) {
    // Native case-insensitive aliases need not change spelling during symlink resolution.
    // Missing tails still descend from an existing parent, so inspect every ancestor.
    for (let path = resolved; ; path = dirname(path)) {
      const actual = inode(path);
      if (actual !== null && actual[0] === legacy_inode[0] && actual[1] === legacy_inode[1])
        refuse_configuration(
          'TypeScript executor root must be separate from the Python executor root',
        );
      if (path === dirname(path)) break;
    }
  }
  return new ExecutorPaths(resolved);
}

/** An HTTPS origin, with urlsplit's validation and no WHATWG normalization, or a link path. */
export function validate_server_url(value: string): string {
  const local = local_server_address(value);
  if (local !== null) return local;
  if (/[\u0000-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/u.test(value))
    refuse_configuration('executor server URL contains whitespace or control characters');
  const parsed =
    /^(?:([A-Za-z][A-Za-z0-9+.-]*):)?(?:\/\/([^/?#]*))?([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/u.exec(
      value,
    );
  const authority = parsed?.[2] ?? '';
  const host_port = authority.slice(authority.lastIndexOf('@') + 1);
  if (authority.includes('[') !== authority.includes(']')) refuse_configuration('Invalid IPv6 URL');
  let host: string;
  let port_text: string;
  if (authority.includes('[')) {
    if (!host_port.startsWith('[')) refuse_configuration('Invalid IPv6 URL');
    const end = host_port.indexOf(']');
    host = host_port.slice(1, end);
    const suffix = host_port.slice(end + 1);
    if (suffix && !suffix.startsWith(':')) refuse_configuration('Invalid IPv6 URL');
    if (host.startsWith('v')) {
      if (!/^v[0-9A-Fa-f]+\..+$/u.test(host)) refuse_configuration('IPvFuture address is invalid');
    } else {
      const scope = host.indexOf('%');
      const family = isIP(host.split('%', 1)[0]!);
      if (
        family === 0 ||
        (scope >= 0 &&
          (family !== 6 || !host.slice(scope + 1) || host.slice(scope + 1).includes('%')))
      )
        refuse_configuration(`'${host}' does not appear to be an IPv4 or IPv6 address`);
      if (family === 4) refuse_configuration('An IPv4 address cannot be in brackets');
    }
    port_text = suffix.slice(1);
  } else {
    const colon = host_port.indexOf(':');
    host = colon < 0 ? host_port : host_port.slice(0, colon);
    port_text = colon < 0 ? '' : host_port.slice(colon + 1);
  }
  const normalized = authority.replace(/[@:#?]/gu, '').normalize('NFKC');
  if (normalized !== authority.replace(/[@:#?]/gu, '') && /[/?#@:]/u.test(normalized))
    refuse_configuration(
      `netloc '${authority}' contains invalid characters under NFKC normalization`,
    );
  if (port_text && (!/^[0-9]+$/u.test(port_text) || Number(port_text) > 65535))
    refuse_configuration('executor server URL has invalid port');
  if (
    !parsed ||
    (parsed[1] ?? '').toLowerCase() !== 'https' ||
    !host ||
    authority.includes('@') ||
    !['', '/'].includes(parsed[3]!) ||
    parsed[4] ||
    parsed[5] ||
    (port_text && Number(port_text) < 1)
  )
    refuse_configuration('executor server URL must be an HTTPS origin or an absolute socket path');
  return value.replace(/\/+$/u, '');
}
export function validate_executor_launch(
  executor_id: string,
  application_revision: string,
  server_url: string,
): void {
  if (!/^[A-Za-z0-9_.:-]{1,128}(?![\s\S])/u.test(executor_id) || !application_revision.trim())
    refuse_configuration('invalid explicit executor HTTPS launch configuration');
  validate_server_url(server_url);
}
