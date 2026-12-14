import {
  RequestError,
  type NewSessionResponse,
  type SessionConfigOption,
  type SetSessionConfigOptionResponse,
} from '@agentclientprotocol/sdk/unstable';
import { answer, model } from '../../conversation/snapshot/catalogs/readers.ts';
import type { CatalogAnswer } from '../../conversation/snapshot/contracts.ts';
import type { AcpCatalog } from '../acp/catalog.ts';
import { configuration, sign_in_error } from './configuration.ts';
import { opencode_driver } from './driver.ts';

export const catalog: AcpCatalog = {
  driver: opencode_driver,
  launch_args: ['acp'],
  read_models,
  sign_in_error,
  // Keep the probe out of the user's session list. OpenCode 1.19.6 lacks session/delete.
  async environment(env) {
    return [...configuration(env), ['OPENCODE_DB', ':memory:'] as const];
  },
};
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
