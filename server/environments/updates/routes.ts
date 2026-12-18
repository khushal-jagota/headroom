/** Owner update actions use the same truthful principal as the other areas. */
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { AreaServices } from '../../core/authority/register.ts';
import { HttpError } from '../../core/http/errors.ts';
import { list_client_versions } from '../../client_versions/data.ts';
import { client_supported_now } from '../../client_versions/policy.ts';
import { parse_client_identity } from '../../client_versions/identity.ts';
import type { ClientIdentity } from '../../client_versions/contracts.ts';
import { UpdateConflict } from './attempts.ts';
import { is_object } from './codec.ts';
import type {
  ServerUpdateStep,
  UpdateAttempt,
  UpdateConfirmation,
  UpdateAttemptView,
  UpdateInterruption,
} from './contracts.ts';
import type { UpdateService } from './service.ts';
import { update_card } from './logic/card.ts';

export function attempt_body(attempt: UpdateAttempt): UpdateAttemptView {
  return {
    confirmation: confirmation(attempt.extra.confirmation),
    interruption: (attempt.extra.interruption as UpdateInterruption | undefined) ?? null,
    attempt_id: attempt.attempt_id,
    from_sha: attempt.from_sha,
    to_sha: attempt.to_sha,
    state: attempt.state,
    ...(attempt.state === 'done' && { completed_at: attempt.steps.done ?? null }),
    ...(attempt.steps.rollback_failed !== undefined && { rollback_failed: true }),
    detail: attempt.detail,
    deadline_at: attempt.deadline_at,
    started_at: attempt.created_at,
    step: server_update_step(attempt),
  };
}

/** A historical attempt has no confirmation, so no Mac app acts on it. */
function confirmation(value: unknown): UpdateConfirmation | null {
  if (!is_object(value) || value.mac !== true || typeof value.expires_at !== 'string') return null;
  return value as unknown as UpdateConfirmation;
}
/** The header was checked before the route. It names the device and grants nothing. */
function pressing_client(request: FastifyRequest): ClientIdentity | null {
  const header = request.headers['x-panels-client'];
  return header === undefined ? null : parse_client_identity([header].flat());
}
/**
 * The step comes from the record the attempt already keeps. Preparing checks the release and
 * copies the database. Installing freezes writes, so agents pause, until the installer stops
 * the service. A status read during the restart comes from the new server.
 */
function server_update_step(attempt: UpdateAttempt): ServerUpdateStep | null {
  if (attempt.state === 'preparing') return 'backup';
  if (attempt.state !== 'installing') return null;
  return attempt.steps.service_stopped === undefined ? 'pausing' : 'restarting';
}
function body(raw: unknown): Record<string, unknown> {
  if (is_object(raw)) return raw;
  throw new HttpError(422, [
    {
      type: raw == null ? 'missing' : 'model_attributes_type',
      loc: ['body'],
      msg:
        raw == null
          ? 'Field required'
          : 'Input should be a valid dictionary or object to extract fields from',
      input: raw ?? null,
    },
  ]);
}
/** Only the release is read. Other fields in the body are ignored. */
function install_body(value: unknown): { app_sha: string } {
  const raw = body(value);
  if (!('app_sha' in raw))
    throw new HttpError(422, [
      { type: 'missing', loc: ['body', 'app_sha'], msg: 'Field required', input: raw },
    ]);
  if (typeof raw.app_sha !== 'string')
    throw new HttpError(422, [
      {
        type: 'string_type',
        loc: ['body', 'app_sha'],
        msg: 'Input should be a valid string',
        input: raw.app_sha,
      },
    ]);
  return { app_sha: raw.app_sha };
}
export function create_update_routes(service: UpdateService): FastifyPluginAsync<AreaServices> {
  return async (app, services) => {
    app.get('/updates', async (request) => {
      const result = service.status();
      const facts = {
        ...result,
        client_versions: services.database.read(list_client_versions).filter(client_supported_now),
        allowed_actions: [...result.allowed_actions],
        available:
          result.available === null
            ? null
            : { app_sha: result.available.manifest.app_sha, ...result.available },
        attempt: result.attempt === null ? null : attempt_body(result.attempt),
        app_sha: result.app_sha ?? '',
      };
      return { ...facts, card: update_card(facts) };
    });
    const act = (action: () => UpdateAttempt | void) => {
      try {
        const attempt = action();
        return { attempt: attempt === undefined ? null : attempt_body(attempt) };
      } catch (error) {
        if (error instanceof UpdateConflict) {
          // The browser is not the only reader of a refusal.
          console.warn(`Update action refused: ${error.message}`);
          throw new HttpError(409, error.message);
        }
        throw error;
      }
    };
    app.post('/updates/install', async (request) => {
      const value = install_body(request.body);
      return act(() => service.install(value.app_sha, pressing_client(request)));
    });
    app.post<{ Params: { attempt_id: string } }>(
      '/updates/attempts/:attempt_id/retry',
      async (request) => {
        return act(() => service.retry(request.params.attempt_id, pressing_client(request)));
      },
    );
    app.post<{ Params: { attempt_id: string; machine_id: string } }>(
      '/updates/attempts/:attempt_id/machines/:machine_id/retry',
      async (request) => {
        try {
          const result = service.retry_machine(
            request.params.machine_id,
            request.params.attempt_id,
          );
          return { attempt: attempt_body(result.attempt), machine: result.machine };
        } catch (error) {
          if (error instanceof UpdateConflict) throw new HttpError(409, error.message);
          throw error;
        }
      },
    );
    app.post<{ Params: { attempt_id: string } }>(
      '/updates/attempts/:attempt_id/retry-mac',
      async (request) => {
        return act(() => service.retry_mac(request.params.attempt_id));
      },
    );
  };
}
