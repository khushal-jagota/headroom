/** Numeric intake is scoped to the durable Review command contract. */
import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { install_numeric_json_parser } from '../core/http/numeric_intake.ts';
import { dictionaryBody } from '../list_reads/http.ts';
import { VideoUploadService } from '../conversation/video_uploads/service.ts';
import * as operations from './core/decide.ts';
import { apply } from './core/apply.ts';
import type { TransactionSql } from '../core/database/contracts.ts';
import { read_ticket } from './data/index.ts';
import { proposal_decided_event } from './logic/proposal_events.ts';
import { write_with_chat_rows } from '../conversation/courtesy_rows.ts';

export const decision_routes: FastifyPluginAsync<AreaServices> = async (app, services) => {
  install_numeric_json_parser(app);
  const path = '/tickets/:ticket_id/decision-operations/:operation_id';
  app.get<{ Params: { ticket_id: string; operation_id: string } }>(path, async (request) => {
    const principal = services.identity(request).principal;
    return services.database.read((sql) =>
      operations.lookup(sql, request.params.ticket_id, request.params.operation_id, principal),
    );
  });
  app.post<{ Params: { ticket_id: string; operation_id: string } }>(
    path,
    async (request, reply) => {
      if (!dictionaryBody(request.body, reply)) return;
      const { principal, conversationId } = services.identity(request);
      const ticket_id = request.params.ticket_id;
      const decide = (tx: TransactionSql) =>
        apply(
          tx,
          'decide',
          ticket_id,
          request.params.operation_id,
          request.body as Record<string, unknown>,
          principal,
          services.clock.nowUnix(),
          new VideoUploadService(services.database, services.config.db_path),
        );
      // The chat of the agent that decided keeps an "Approved" or "Sent back" row. A replayed
      // or refused decision made nothing new, so it adds no row.
      return write_with_chat_rows(
        services.conversationSystem,
        conversationId,
        (tx) => {
          const result = decide(tx);
          const decided =
            result.receipt?.outcome === 'applied' && operations.decided_in_this_call(result);
          return {
            value: result,
            payloads: decided
              ? [
                  proposal_decided_event(
                    read_ticket(tx, ticket_id),
                    decided.field,
                    decided.decision,
                  ),
                ]
              : [],
          };
        },
        () => services.database.write(decide),
      );
    },
  );
};
