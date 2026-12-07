/**
 * Credential commands work with names. The one exception is `read`, which prints a value only to
 * a running command, through its machine's gateway.
 */
import type { CommandResult, Invocation } from '../../cli/contracts.ts';
import { send, emit as emit_text, executor_request, fail_validation } from '../../cli/http.ts';
import { executor_client_settings } from '../../core/config.ts';
import { COMMAND_RUN_CREDENTIAL_READ_PATH } from '../../command_runs/contracts.ts';
import { emit } from '../../cli/measure_io.ts';
import { scalar_text } from '../../cli/text.ts';
import { response_field } from '../../cli/response_field.ts';
const quote = (value: string) =>
  encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase(),
  );
export async function run_credential_command(inv: Invocation): Promise<CommandResult> {
  const v = inv.values;
  const command = inv.command.path[1];
  if (command === 'list')
    return emit(
      await send(inv, 'GET', '/api/credentials', { params: { limit: v.limit, offset: v.offset } }),
      inv,
    );
  if (command === 'read') {
    // Only machine code knows a running command, so a terminal without it is never one.
    if (!executor_client_settings(inv.environment).root)
      fail_validation(inv, 'Only a running command can read a credential value.');
    const result = await executor_request(inv, 'read', {
      path: COMMAND_RUN_CREDENTIAL_READ_PATH,
      params: { name: v.name, field: v.field },
    });
    // The bare value, with no newline, so `$(panels credential read NAME)` is exact.
    return { exit_code: 0, stdout: String(result.value), stderr: '' };
  }
  if (command === 'rename')
    return emit(
      await send(inv, 'PATCH', '/api/credentials/' + quote(v.credential_id), {
        json_body: { name: v.name, expected_revision: v.expected_revision },
      }),
      inv,
    );
  const field_count = (v.field_names as string[]).length + (v.file_field_names as string[]).length;
  if ((v.auth_kind === 'fields') !== field_count > 0)
    fail_validation(
      inv,
      '--auth-kind fields requires --field or --file-field, and only it takes them',
    );
  if ((v.replace_id === null) !== (v.expected_revision === null))
    fail_validation(inv, 'replacement requires --replace-id and --expected-revision');
  const body = {
    request_id: v.request_id,
    name: v.name,
    provider: v.provider,
    use: v.use_context,
    auth_kind: v.auth_kind,
    header_name: v.header_name,
    // An older server refuses an unknown key, so only a fields request sends one.
    ...(v.auth_kind === 'fields'
      ? {
          fields: [
            ...(v.field_names as string[]).map((name) => ({ name, file: false })),
            ...(v.file_field_names as string[]).map((name) => ({ name, file: true })),
          ],
        }
      : {}),
    help: v.help_hint,
    help_url: v.help_url,
    replacement:
      v.replace_id === null
        ? null
        : { credential_id: v.replace_id, name: v.name, revision: v.expected_revision },
  };
  const result = await send(inv, 'POST', '/api/credentials/requests', { json_body: body });
  return v.as_json
    ? emit(result, inv)
    : emit_text(
        result,
        false,
        `API key request ${scalar_text(response_field(inv, result, 'state'))}: ${scalar_text(response_field(inv, result, 'name'))}`,
      );
}
