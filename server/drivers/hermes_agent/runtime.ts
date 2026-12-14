import { existsSync } from 'node:fs';
import { mkdir, symlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { SessionLoadFailed } from '../../conversation/backends/contracts.ts';
import { answer, model } from '../../conversation/snapshot/catalogs/readers.ts';
import { is_record } from '../../core/records.ts';
import { acp_runtime } from '../acp/runtime.ts';
import { hermes_agent_driver } from './driver.ts';

function home(env: Readonly<NodeJS.ProcessEnv>) {
  return resolve(env.HERMES_HOME || join(env.HOME || homedir(), '.hermes'));
}

// Hermes 0.18 returns {} for an unknown session. Only its provenance proves a load.
export function session_models(response: unknown, session_id: string) {
  const meta = is_record(response) && response._meta;
  const agent = is_record(meta) && meta.hermes;
  const provenance = is_record(agent) && agent.sessionProvenance;
  if (
    !is_record(provenance) ||
    provenance.acpSessionId !== session_id ||
    provenance.currentHermesSessionId !== session_id
  )
    throw new SessionLoadFailed(
      'Hermes Agent could not confirm the requested session. No message was sent.',
    );
  const models = is_record(response) && response.models;
  if (
    !is_record(models) ||
    typeof models.currentModelId !== 'string' ||
    !Array.isArray(models.availableModels)
  )
    throw new SessionLoadFailed(
      'Hermes Agent did not report its models. Check the provider with `hermes setup`.',
    );
  const entries = models.availableModels.flatMap((entry: unknown) =>
    is_record(entry) && typeof entry.modelId === 'string' && typeof entry.name === 'string'
      ? [
          model({
            model_id: entry.modelId,
            display_name: entry.name,
            reasoning_effort_options: null,
          }),
        ]
      : [],
  );
  return { current: models.currentModelId, ids: entries.map((entry) => entry.model_id), entries };
}

export const { executor, create_instance } = acp_runtime(
  {
    driver: hermes_agent_driver,
    launch_args: ['acp'],
    async environment(env, cwd) {
      // session/new writes state.db. Share the machine's provider setup, never its session database.
      const scratch = join(cwd, '.hermes');
      await mkdir(scratch);
      for (const file of ['config.yaml', '.env', 'auth.json']) {
        const source = join(home(env), file);
        if (existsSync(source)) await symlink(source, join(scratch, file));
      }
      return [['HERMES_HOME', scratch]];
    },
    async read_models(session) {
      const { entries, current } = session_models(session, session.sessionId);
      return answer({ models: entries, default_model_id: current, complete: true });
    },
  },
  { label: hermes_agent_driver.client.label, session_models },
  (env) => [['HERMES_HOME', home(env)]],
);
