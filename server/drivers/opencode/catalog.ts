import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import {
  ndJsonStream,
  PROTOCOL_VERSION,
  RequestError,
  type NewSessionResponse,
  type SessionConfigOption,
  type SetSessionConfigOptionResponse,
} from '@agentclientprotocol/sdk/unstable';
import { probe_card } from '../../conversation/snapshot/probe.ts';
import { answer, model } from '../../conversation/snapshot/catalogs/readers.ts';
import { identity } from '../../conversation/snapshot/identity.ts';
import { MODEL_CATALOG_PROBE_TIMEOUT_SECONDS } from '../../conversation/snapshot/configuration.ts';
import type { CatalogAnswer } from '../../conversation/snapshot/contracts.ts';
import { spawn_owned_process, type OwnedProcess } from '../../lifecycle/owned_processes.ts';
import type { StopOptions } from '../../lifecycle/contracts.ts';
import { AcpClient } from '../acp/client.ts';
import { acp_child_environment } from '../acp/environment.ts';
import { CHILD_OUTPUT_LINE_LIMIT_BYTES } from '../acp/configuration.ts';
import type { ExecutorCatalogCustody, ExecutorDriverHost } from '../core/executor.ts';
import type { DriverStatus } from '../core/status.ts';
import { opencode_driver } from './driver.ts';
import { configuration, sign_in_error } from './configuration.ts';

type Host = Pick<ExecutorDriverHost, 'environment' | 'child_processes'>;
function select(options: readonly SessionConfigOption[], category: string) {
  const option = options.find((o) => o.category === category);
  if (option?.type === 'select')
    return {
      id: option.id,
      current: option.currentValue,
      values: option.options.flatMap((o) => ('value' in o ? [o] : o.options)),
    };
}

// OpenCode only returns effort choices for the selected provider/model.
async function read_models(
  session: NewSessionResponse,
  choose: (id: string, value: string) => Promise<SetSessionConfigOptionResponse>,
): Promise<CatalogAnswer> {
  const initial = session.configOptions ?? [];
  const models = select(initial, 'model');
  if (!models?.values.length)
    return answer({
      diagnoses: ['OpenCode offered no models. Check your provider setup with `opencode models`.'],
    });
  const entries = [];
  const efforts = new Set<string>();
  const diagnoses: string[] = [];
  for (const { value, name } of models.values) {
    let options = initial;
    if (value !== models.current) {
      try {
        options = (await choose(models.id, value)).configOptions;
      } catch (error) {
        if (!(error instanceof RequestError) || sign_in_error(error)) throw error;
        diagnoses.push(`OpenCode refused ${value}: ${error.message}`);
        continue;
      }
    }
    const levels = select(options, 'thought_level')?.values.map((o) => o.value) ?? [];
    for (const level of levels) efforts.add(level);
    entries.push(
      model({
        model_id: value,
        // The picker already names OpenCode. Keep other provider names visible.
        display_name: value.startsWith('opencode/') ? name.replace(/^OpenCode\s*\/\s*/, '') : name,
        reasoning_effort_options: levels.length ? levels : null,
      }),
    );
  }
  return answer({
    models: entries,
    default_model_id: models.current,
    default_reasoning_effort: select(initial, 'thought_level')?.current ?? null,
    reasoning_effort_options: [...efforts],
    complete: !diagnoses.length,
    diagnoses,
  });
}

async function probe(
  host: Host,
  executable: string,
  signal: AbortSignal,
  stop_options: () => StopOptions | undefined,
) {
  const cwd = await mkdtemp(join(tmpdir(), 'panels-opencode-'));
  let owned: OwnedProcess | undefined;
  let client: AcpClient | undefined;
  try {
    // Keep the probe out of the user's session list. OpenCode 1.19.6 lacks session/delete.
    const environment = acp_child_environment(
      [...configuration(host.environment), ['OPENCODE_DB', ':memory:']],
      { role_materials: null },
      host.environment,
    );
    signal.throwIfAborted();
    owned = await spawn_owned_process([executable, 'acp'], {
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
    return await read_models(session, (configId, value) =>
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

export function create_catalog(host: Host | null, custody?: ExecutorCatalogCustody) {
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
      if (sign_in_error(error)) return answer({ identity: identity('unauthenticated') });
      return answer({
        diagnoses: [
          `OpenCode could not list models. Check \`opencode acp\`: ${error instanceof Error ? error.message : String(error)}`,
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
          ...opencode_driver,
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
