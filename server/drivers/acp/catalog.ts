import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import {
  ndJsonStream,
  PROTOCOL_VERSION,
  type NewSessionResponse,
  type SetSessionConfigOptionResponse,
} from '@agentclientprotocol/sdk/unstable';
import { shell_quote } from '../../conversation/worker_unit/logic.ts';
import { probe_card } from '../../conversation/snapshot/probe.ts';
import { answer } from '../../conversation/snapshot/catalogs/readers.ts';
import { identity } from '../../conversation/snapshot/identity.ts';
import { MODEL_CATALOG_PROBE_TIMEOUT_SECONDS } from '../../conversation/snapshot/configuration.ts';
import type { CatalogAnswer } from '../../conversation/snapshot/contracts.ts';
import { spawn_owned_process, type OwnedProcess } from '../../lifecycle/owned_processes.ts';
import type { StopOptions } from '../../lifecycle/contracts.ts';
import { AcpClient } from './client.ts';
import { acp_child_environment } from './environment.ts';
import { CHILD_OUTPUT_LINE_LIMIT_BYTES } from './configuration.ts';
import type { ExecutorCatalogCustody, ExecutorDriverHost } from '../core/executor.ts';
import type { DriverStatus } from '../core/status.ts';
import type { AnyAgentDriver } from '../core/driver.ts';

type Host = Pick<ExecutorDriverHost, 'environment' | 'child_processes'>;
export interface AcpCatalog {
  driver: AnyAgentDriver;
  readonly launch_args: readonly string[];
  environment(
    environment: Host['environment'],
    cwd: string,
  ): Promise<readonly (readonly [string, string])[]>;
  read_models(
    session: NewSessionResponse,
    choose: (id: string, value: string) => Promise<SetSessionConfigOptionResponse>,
  ): Promise<CatalogAnswer>;
  sign_in_error?(error: unknown): string | null;
}

export function acp_command(catalog: AcpCatalog, executable: string) {
  return [executable, ...catalog.launch_args];
}

async function probe(
  catalog: AcpCatalog,
  host: Host,
  executable: string,
  signal: AbortSignal,
  stop_options: () => StopOptions | undefined,
) {
  const cwd = await mkdtemp(join(tmpdir(), 'panels-acp-'));
  let owned: OwnedProcess | undefined;
  let client: AcpClient | undefined;
  try {
    const environment = acp_child_environment(
      await catalog.environment(host.environment, cwd),
      { role_materials: null },
      host.environment,
    );
    signal.throwIfAborted();
    owned = await spawn_owned_process(acp_command(catalog, executable), {
      child_processes: host.child_processes,
      working_directory: cwd,
      environment,
      on_created: (child) => {
        owned = child;
      },
    });
    owned.child.stderr.resume();
    const connection = new AcpClient(
      ndJsonStream(
        Writable.toWeb(owned.child.stdin),
        Readable.toWeb(owned.child.stdout) as ReadableStream<Uint8Array>,
        { maxMessageBytes: CHILD_OUTPUT_LINE_LIMIT_BYTES },
      ),
    );
    client = connection;
    await connection.request(
      'initialize',
      {
        protocolVersion: PROTOCOL_VERSION,
        clientInfo: { name: 'panels', title: 'Panels', version: '2.0.0' },
      },
      { signal },
    );
    const session = await connection.request<NewSessionResponse>(
      'session/new',
      { cwd, mcpServers: [] },
      { signal },
    );
    return await catalog.read_models(session, (configId, value) =>
      connection.request(
        'session/set_config_option',
        { sessionId: session.sessionId, configId, value },
        { signal },
      ),
    );
  } finally {
    client?.close();
    try {
      await owned?.stop(stop_options());
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  }
}

export function create_catalog(
  catalog: AcpCatalog,
  host: Host | null,
  custody?: ExecutorCatalogCustody,
) {
  const closing = new AbortController();
  const reads = new Set<Promise<CatalogAnswer>>();
  let stop: StopOptions | undefined;
  async function read(executable: string, signal?: AbortSignal): Promise<CatalogAnswer> {
    if (!host) return answer();
    const signals = [
      closing.signal,
      AbortSignal.timeout(MODEL_CATALOG_PROBE_TIMEOUT_SECONDS * 1000),
    ];
    if (signal) signals.push(signal);
    const run = (cancel?: AbortSignal) =>
      probe(
        catalog,
        host,
        executable,
        AbortSignal.any(cancel ? [...signals, cancel] : signals),
        () => stop ?? custody?.stop_options(),
      );
    const pending = custody ? custody.probe(run) : run();
    reads.add(pending);
    try {
      return await pending;
    } catch (error) {
      if (catalog.sign_in_error?.(error)) return answer({ identity: identity('unauthenticated') });
      const command = acp_command(catalog, executable).map(shell_quote).join(' ');
      return answer({
        diagnoses: [
          `${catalog.driver.client.label} could not list models. Check \`${command}\`: ${error instanceof Error ? error.message : String(error)}`,
        ],
      });
    } finally {
      reads.delete(pending);
    }
  }
  const status: DriverStatus = {
    version_detects_upgrade: true,
    probe: (context) =>
      probe_card(
        {
          ...catalog.driver,
          read_identity: null,
          read_catalog: ({ executable_path }) => read(executable_path, context.signal),
        },
        context,
      ),
  };
  return {
    status,
    async shutdown(options?: StopOptions) {
      stop = options;
      closing.abort();
      await Promise.allSettled(reads);
    },
  };
}
