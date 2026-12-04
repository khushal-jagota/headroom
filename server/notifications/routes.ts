import { Readable } from 'node:stream';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { requireOwner } from '../core/authority/identity.ts';
import { PlannerError } from '../core/contracts.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import {
  NOTIFICATION_SUBJECTS,
  NOTIFICATION_TYPE_BY_ID,
  notification_preference_is_valid,
} from './contracts.ts';
import type { APNsDevice, LiveActivityReport } from './contracts.ts';
import { canonical_server_origin } from './apns.ts';
import * as data from './data.ts';
import * as apns_data from './apns_data.ts';
import * as live_activity_data from './live_activity_data.ts';
import { desktop_notification_streams } from './desktop_streams.ts';
import { LIVE_HEARTBEAT_MS } from '../live_updates/contracts.ts';
import { STREAM_RETRY_FRAME } from '../core/http/live_streams/configuration.ts';
function settings(sql: ReadSql) {
  const preferences = data.resolved_preferences(sql);
  const identity = data.read_web_push_identity(sql);
  return {
    subjects: NOTIFICATION_SUBJECTS.map((subject) => ({
      key: subject.key,
      label: subject.label,
      types: subject.notification_type_ids.map((id) => {
        const type = NOTIFICATION_TYPE_BY_ID.get(id)!;
        return {
          id,
          label: type.label,
          description: type.description,
          enabled: preferences.get(data.preference_key(subject.key, id))!,
        };
      }),
    })),
    vapid_public_key: identity.public_key,
  };
}
function authenticated_owner(request: FastifyRequest, services: AreaServices): void {
  requireOwner(services.identity(request));
  if ((request as FastifyRequest & { authenticatedOwner?: boolean }).authenticatedOwner !== true)
    throw new PlannerError('agent_forbidden', 'authenticated owner access is required');
}
const deviceBody = {
  type: 'object',
  required: ['device_token', 'bundle_id', 'environment'],
  properties: {
    device_token: { type: 'string', minLength: 2, maxLength: 512, pattern: '^(?:[0-9a-f]{2})+$' },
    bundle_id: { type: 'string', minLength: 1, maxLength: 255, pattern: '^[A-Za-z0-9.-]+$' },
    environment: { type: 'string', enum: ['development', 'production'] },
  },
};
const tokenField = {
  type: ['string', 'null'],
  minLength: 2,
  maxLength: 512,
  pattern: '^(?:[0-9a-f]{2})+$',
};
export const routes: FastifyPluginAsync<AreaServices> = async (app, services) => {
  app.get('/notifications/settings', async () => services.database.read(settings));
  // The desktop app's live stream. Each event is one notification the policy allowed.
  const desktop_streams = new Set<Readable>();
  app.addHook('preClose', async () => {
    for (const stream of desktop_streams) stream.destroy();
  });
  app.get('/notifications/desktop', { config: { uncompressed: true } }, async (request, reply) => {
    requireOwner(services.identity(request));
    const stream = new Readable({ read() {} });
    stream.push(STREAM_RETRY_FRAME);
    const stop_listening = desktop_notification_streams(services.database).listen(
      (notification) => {
        if (!stream.destroyed) stream.push(`data: ${JSON.stringify(notification)}\n\n`);
      },
    );
    const timer = setInterval(() => {
      if (!stream.destroyed) stream.push(': keep-alive\n\n');
    }, LIVE_HEARTBEAT_MS);
    timer.unref();
    desktop_streams.add(stream);
    stream.once('close', () => {
      clearInterval(timer);
      stop_listening();
      desktop_streams.delete(stream);
    });
    reply.raw.once('close', () => stream.destroy());
    reply.header('content-type', 'text/event-stream; charset=utf-8');
    reply.raw.setHeader('content-type', 'text/event-stream; charset=utf-8');
    reply.raw.flushHeaders();
    return reply.send(stream);
  });
  app.put<{
    Params: { subject_key: string; notification_type: string };
    Body: { enabled: boolean };
  }>(
    '/notifications/preferences/:subject_key/:notification_type',
    {
      schema: {
        body: {
          type: 'object',
          required: ['enabled'],
          properties: { enabled: { type: 'boolean' } },
        },
      },
    },
    async (request) => {
      const { subject_key, notification_type } = request.params;
      if (!notification_preference_is_valid(subject_key, notification_type))
        throw new PlannerError(
          'not_found',
          `notification preference not found: ${subject_key}/${notification_type}`,
        );
      return services.database.write((sql) => {
        data.set_preference(
          sql,
          subject_key,
          notification_type,
          request.body.enabled,
          services.clock.nowUnix(),
        );
        return settings(sql);
      });
    },
  );
  app.post<{ Body: { endpoint: string; keys: { p256dh: string; auth: string } } }>(
    '/notifications/subscriptions',
    {
      schema: {
        body: {
          type: 'object',
          required: ['endpoint', 'keys'],
          properties: {
            endpoint: { type: 'string', minLength: 12, maxLength: 4096 },
            keys: {
              type: 'object',
              required: ['p256dh', 'auth'],
              properties: {
                p256dh: { type: 'string', minLength: 8, maxLength: 512 },
                auth: { type: 'string', minLength: 8, maxLength: 256 },
              },
            },
          },
        },
      },
    },
    async (request) => {
      const body = request.body;
      let valid = false;
      try {
        const authority = /^https:\/\/([^/?#]+)/i.exec(body.endpoint)?.[1];
        const url = new URL(body.endpoint);
        valid =
          authority !== undefined &&
          !authority.includes('@') &&
          url.protocol === 'https:' &&
          !!url.host;
      } catch {
        /* invalid endpoint reports the product error below */
      }
      if (!valid)
        throw new PlannerError('validation', 'push subscription endpoint must be an HTTPS URL');
      return services.database.write((sql) => ({
        subscription_id: data.register_subscription(sql, {
          endpoint: body.endpoint,
          p256dh: body.keys.p256dh,
          auth: body.keys.auth,
          now: services.clock.nowUnix(),
        }).subscription_id,
      }));
    },
  );
  app.delete<{ Params: { subscription_id: string } }>(
    '/notifications/subscriptions/:subscription_id',
    async (request) =>
      services.database.write((sql) => ({
        removed: data.remove_subscription(sql, request.params.subscription_id),
      })),
  );
  app.put<{
    Body: { device_token: string; bundle_id: string; environment: APNsDevice['environment'] };
  }>('/notifications/apns/devices', { schema: { body: deviceBody } }, async (request) => {
    authenticated_owner(request, services);
    const config = services.config.apns ?? null;
    if (!config || !canonical_server_origin(services.config.trusted_ingress_canonical_origin))
      throw new PlannerError('gateway_offline', 'native push delivery is not configured');
    if (!config.bundle_ids.includes(request.body.bundle_id))
      throw new PlannerError('validation', 'native push bundle ID is not allowed');
    const registration_version = services.database.write((sql) =>
      apns_data.register_device(sql, { ...request.body, now: services.clock.nowUnix() }),
    );
    return { registered: true, registration_version };
  });
  app.delete<{
    Body: { device_token: string; bundle_id: string; environment: APNsDevice['environment'] };
  }>('/notifications/apns/devices', { schema: { body: deviceBody } }, async (request) => {
    authenticated_owner(request, services);
    return services.database.write((sql) => ({
      removed: apns_data.remove_device(sql, request.body),
    }));
  });
  app.get('/notifications/apns/live-activity/history', async (request) => {
    authenticated_owner(request, services);
    return { events: services.database.read(live_activity_data.live_activity_history) };
  });
  // Legacy token-only reports never authorize starts. Modern reports are registration-scoped.
  app.put<{
    Body: {
      device_token: string;
      bundle_id: string;
      environment: APNsDevice['environment'];
    } & LiveActivityReport;
  }>(
    '/notifications/apns/live-activity',
    {
      schema: {
        body: {
          ...deviceBody,
          properties: {
            ...deviceBody.properties,
            push_to_start_token: tokenField,
            update_token: tokenField,
            registration_version: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
            revision: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
            observed_generation: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
            selected_activity_id: { type: ['string', 'null'], maxLength: 200 },
            activities: {
              type: 'array',
              maxItems: 100,
              items: {
                type: 'object',
                required: ['id', 'generation', 'state'],
                additionalProperties: false,
                properties: {
                  id: { type: 'string', minLength: 1, maxLength: 200 },
                  generation: {
                    type: ['integer', 'null'],
                    minimum: 0,
                    maximum: Number.MAX_SAFE_INTEGER,
                  },
                  state: {
                    type: 'string',
                    enum: ['active', 'stale', 'pending', 'ended', 'dismissed'],
                  },
                },
              },
            },
          },
          dependencies: {
            activities: [
              'registration_version',
              'revision',
              'observed_generation',
              'selected_activity_id',
            ],
            registration_version: [
              'activities',
              'revision',
              'observed_generation',
              'selected_activity_id',
            ],
          },
        },
      },
    },
    async (request) => {
      authenticated_owner(request, services);
      const { device_token, bundle_id, environment, ...report } = request.body;
      const result = services.database.write((sql) =>
        live_activity_data.register_live_activity(
          sql,
          { device_token, bundle_id, environment },
          report,
          services.clock.nowUnix(),
        ),
      );
      if (!result.registered)
        throw new PlannerError('not_found', 'register this device for native push first');
      return result;
    },
  );
};
