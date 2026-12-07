import { require_usable_model } from '../conversation/backend_state.ts';
/** Ticket and Chief conversation routes. Runtime helpers own associations and execution. */
import { apply } from './core/apply.ts';
import type { FastifyPluginAsync } from 'fastify';
import { setTimeout as sleep } from 'node:timers/promises';
import type { AreaServices } from '../core/authority/register.ts';
import { CHIEF, PlannerError } from '../core/contracts.ts';
import { requireAbove } from '../core/authority/service.ts';
import { dictionaryBody } from '../list_reads/http.ts';
import { require_conversation_backend_key } from '../conversation/contracts.ts';
import type { ConversationSystem } from '../conversation/contracts.ts';
import {
  named_choice,
  parse_owner_send_body,
  conversation_message_content,
  delivery_fate_json,
} from '../conversation/http.ts';
import { video_send_admission } from '../conversation/video_send_admission.ts';
import { ConversationMessageFiles as FileConversationMessageFiles } from '../conversation/record/message_files.ts';
import * as conversation_start from '../runtime/conversation_start.ts';
import type { ConversationStartValues } from '../runtime/logic/conversation_start_resolution.ts';
import { CHIEF_SETTINGS_KEY } from '../worker_settings/service.ts';
import { send_message } from '../message_delivery/service.ts';
import { run_owner_send, type OwnerSendTarget } from '../message_delivery/owner_sends.ts';
import * as data from './data/index.ts';
import { live_command_run } from '../command_runs/home.ts';
import * as locale_configuration from './locale_configuration.ts';
import { now_ms } from '../executor/clock.ts';
import { ticket_detail, ticket_json } from './views.ts';
import { body_str, body_opt_str } from './routes.ts';
import { restart_worker } from './worker_restart.ts';
import type { EmployeeLaunchConfiguration } from './contracts.ts';
function conversations(services: AreaServices): ConversationSystem {
  if (!services.conversationSystem) throw new Error('conversation system is unavailable');
  return services.conversationSystem;
}
function start_values_json(values: ConversationStartValues): Record<string, unknown> {
  return {
    backend_key: values.backend_key,
    model: values.model,
    reasoning_effort: values.reasoning_effort,
    workspace_folder:
      values.workspace_path_policy === 'executor_default' ? null : values.workspace_folder,
    workspace_path_policy: values.workspace_path_policy,
  };
}
function resolve_configuration(
  services: AreaServices,
  ticket_id: string,
  backend: string,
  model: string,
  effort: string | null,
): EmployeeLaunchConfiguration {
  const employee_backend = require_conversation_backend_key(backend);
  services.database.read((sql) => {
    const machine_id = data.read_ticket(sql, ticket_id).machine_id;
    require_usable_model(sql, employee_backend, model, machine_id);
  });
  return {
    employee_backend,
    employee_launch_model: model,
    employee_launch_reasoning_effort: effort,
  };
}
/** How long a delete waits for a stopped command to report its end. The CLI waits 30 seconds. */
const DELETE_STOP_WAIT_MS = 20_000;
/**
 * A delete that goes ahead during a command run stops the run first, as a send back does, and
 * waits for the run to report its end. Nothing then runs for a Ticket that is gone. A machine
 * that is away cannot take the stop or report the end, so the delete does not wait for it.
 */
async function stop_command_run_before_delete(
  services: AreaServices,
  ticket_id: string,
  machine_id: string,
): Promise<void> {
  const live = () => services.database.read((sql) => live_command_run(sql, ticket_id)) !== null;
  if (!live()) return;
  if (
    !services.database.read((sql) =>
      locale_configuration.machine_is_present(sql, now_ms(), machine_id),
    )
  )
    return;
  services.database.write((tx) =>
    apply(tx, 'step_closed_for_delete', ticket_id, { now: services.clock.nowUnix() }),
  );
  const deadline = Date.now() + DELETE_STOP_WAIT_MS;
  while (live()) {
    if (Date.now() >= deadline)
      throw new PlannerError(
        'already_running',
        'the command on this Ticket is still stopping. Try the delete again.',
        { ticket_id },
      );
    await sleep(200);
  }
}
export const conversation_routes: FastifyPluginAsync<AreaServices> = async (app, services) => {
  const files = new FileConversationMessageFiles(services.config.db_path);
  app.post<{ Params: { ticket_id: string } }>(
    '/tickets/:ticket_id/recheck-worker-cleanup',
    async (request) => {
      const ticket_id = request.params.ticket_id;
      const principal = services.identity(request).principal;
      services.database.read((sql) => {
        data.read_ticket(sql, ticket_id);
        requireAbove(sql, principal, { kind: 'ticket', id: ticket_id });
      });
      const result = await conversations(services).recheck_worker_cleanup!(ticket_id);
      return { complete: result.complete, reason: result.reason, scope: result.scope };
    },
  );
  app.put<{
    Params: {
      ticket_id: string;
    };
  }>('/tickets/:ticket_id/employee-configuration', async (request, reply) => {
    if (!dictionaryBody(request.body, reply)) return;
    const raw = request.body;
    const keys = ['employee_backend', 'employee_launch_model', 'employee_launch_reasoning_effort'];
    if (Object.keys(raw).sort().join(',') !== keys.sort().join(',')) {
      throw new PlannerError(
        'validation',
        'Employee configuration update requires the exact complete body',
      );
    }
    const resolved = resolve_configuration(
      services,
      request.params.ticket_id,
      body_str(raw, 'employee_backend'),
      body_str(raw, 'employee_launch_model'),
      body_opt_str(raw, 'employee_launch_reasoning_effort'),
    );
    const now = services.clock.nowUnix();
    const ticket = services.database.write((tx) =>
      apply(tx, 'employee_configuration', request.params.ticket_id, { ...resolved, now }),
    );
    return services.database.read((sql) => ticket_detail(sql, ticket.id, now));
  });
  app.post<{
    Params: {
      ticket_id: string;
    };
  }>('/tickets/:ticket_id/restart-worker', async (request, reply) => {
    if (!dictionaryBody(request.body, reply)) return;
    const backend = body_opt_str(request.body, 'employee_backend');
    const model = body_opt_str(request.body, 'employee_launch_model');
    if ((backend === null) !== (model === null)) {
      throw new PlannerError(
        'validation',
        'a launch configuration needs both a backend and a model',
      );
    }
    const effort = body_opt_str(request.body, 'employee_launch_reasoning_effort');
    const resolved =
      backend !== null && model !== null
        ? resolve_configuration(services, request.params.ticket_id, backend, model, effort)
        : null;
    return restart_worker(
      conversations(services),
      services.database,
      services.identity(request).principal,
      request.params.ticket_id,
      {
        now: () => services.clock.nowUnix(),
        write_employee_configuration:
          resolved === null
            ? null
            : (tx, now) => {
                apply(tx, 'employee_configuration', request.params.ticket_id, {
                  ...resolved,
                  now,
                });
              },
      },
    );
  });
  app.delete<{
    Params: {
      ticket_id: string;
    };
  }>('/tickets/:ticket_id', async (request, reply) => {
    const query = new URL(request.url, 'http://panels.invalid').searchParams;
    const raw_force = query.getAll('force').at(-1);
    let force = false;
    if (raw_force !== undefined) {
      if (['true', 't', 'yes', 'y', 'on', '1'].includes(raw_force.toLowerCase())) force = true;
      else if (!['false', 'f', 'no', 'n', 'off', '0'].includes(raw_force.toLowerCase())) {
        reply.code(422).send({
          detail: [
            {
              type: 'bool_parsing',
              loc: ['query', 'force'],
              msg: 'Input should be a valid boolean, unable to interpret input',
              input: raw_force,
            },
          ],
        });
        return;
      }
    }
    const principal = services.identity(request).principal;
    const even_while_running = force || principal.kind === 'manager';
    const ticket = services.database.read((sql) => data.read_ticket(sql, request.params.ticket_id));
    if (even_while_running)
      await stop_command_run_before_delete(services, ticket.id, ticket.machine_id);
    if (ticket.conversation_id !== null) {
      if (even_while_running) await conversations(services).kill(ticket.conversation_id);
      else if (await conversations(services).is_running(ticket.conversation_id)) {
        throw new PlannerError('already_running', 'ticket conversation is still running', {
          ticket_id: ticket.id,
        });
      }
    }
    if (
      !even_while_running &&
      services.database.read((sql) => live_command_run(sql, ticket.id)) !== null
    )
      throw new PlannerError('already_running', 'a command is still running on this Ticket', {
        ticket_id: ticket.id,
      });
    const deleted = services.database.write((tx) =>
      apply(tx, 'delete', ticket.id, {
        principal,
        now: services.clock.nowUnix(),
        even_while_running,
      }),
    );
    return { ok: true, ...deleted };
  });
  app.get('/chief/conversation', async () => ({
    conversation_id: conversation_start.read_agent_conversation(
      services.database,
      CHIEF_SETTINGS_KEY,
    ),
  }));
  app.get('/chief/conversation/start-values', async () =>
    start_values_json(conversation_start.agent_resolve(services.database)),
  );
  app.post('/chief/conversation/reset', async () => {
    await conversation_start.reset_agent_conversation(
      conversations(services),
      services.database,
      CHIEF_SETTINGS_KEY,
    );
    return { conversation_id: null };
  });
  app.get<{
    Params: {
      ticket_id: string;
    };
  }>('/tickets/:ticket_id/conversation/start-values', async (request) => {
    const ticket = services.database.read((sql) => data.read_ticket(sql, request.params.ticket_id));
    return start_values_json(conversation_start.worker_resolve(services.database, ticket));
  });
  app.post<{
    Params: {
      ticket_id: string;
    };
  }>('/tickets/:ticket_id/conversation/reset', async (request) => {
    const now = services.clock.nowUnix();
    await conversation_start.reset_ticket_conversation(
      conversations(services),
      services.database,
      request.params.ticket_id,
      { now },
    );
    return services.database.read((sql) =>
      ticket_json(data.read_ticket(sql, request.params.ticket_id), now),
    );
  });
  for (const kind of ['chief', 'ticket'] as const) {
    const path =
      kind === 'chief' ? '/chief/conversation/send' : '/tickets/:ticket_id/conversation/send';
    app.post<{
      Params: {
        ticket_id?: string;
      };
    }>(path, async (request, reply) => {
      const parsed = parse_owner_send_body(request.body, reply);
      if (parsed === null) return;
      const identity = services.identity(request);
      const target: OwnerSendTarget = {
        kind,
        id: kind === 'chief' ? CHIEF.id : request.params.ticket_id!,
      };
      const system = conversations(services);
      return run_owner_send(
        services.database,
        system,
        identity.principal,
        target,
        parsed,
        async (body, remember_destination, recording_receipt) => {
          const created_conversation_id = conversation_start.new_conversation_id();
          const admission = video_send_admission(
            services.database,
            services.config.db_path,
            files,
            body.content,
            body.sender_message_id,
            { kind, id: target.id, expected_conversation_id: body.conversation_id },
            target,
            identity.principal,
          );
          const delivered = await send_message(
            system,
            services.database,
            services.clock,
            identity,
            target,
            remember_destination(
              admission !== null
                ? (id) => admission.content(id)
                : (id) =>
                    conversation_message_content(files, id, body.content, {
                      sender_message_id: body.sender_message_id,
                    }),
            ),
            body.mode,
            {
              admission,
              conversation_id: body.conversation_id,
              created_conversation_id,
              named_choice: named_choice(body),
              owner_read_through_sequence: body.owner_read_through_sequence,
              sender_message_id: body.sender_message_id,
              sent_at_unix_milliseconds: body.sent_at_unix_milliseconds,
              reconciles_sequence: body.reconciles_sequence,
              recording_receipt,
            },
          );
          return {
            conversation_id: delivered.conversation_id,
            ...delivery_fate_json(delivered.fate),
          };
        },
      );
    });
  }
};
