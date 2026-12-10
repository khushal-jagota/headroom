import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Readable } from 'node:stream';
import type { Socket } from 'node:net';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { HttpError } from './errors.ts';
import { MAX_PENDING_HTTP_WORK_LOG_ENTRIES } from './configuration.ts';

/** Only an admitted in-process relay can attach this exact invocation's scope. */
export const ADMITTED_REQUEST_SCOPE = Symbol('admitted request scope');

declare module 'fastify' {
  interface FastifyInstance {
    request_lifetime?: HttpRequestScope;
  }
  interface FastifyRequest {
    request_lifetime?: HttpRequestScope | null;
  }
}

export function http_route_label(request: FastifyRequest): string {
  return request.routeOptions.url ?? 'unmatched route';
}

/** Socket/response completion never substitutes for actual handler/iterator work. */
export class HttpRequestScope {
  readonly #pending = new Map<
    Promise<void>,
    { name: string; operation: string; started_at: number }
  >();
  readonly #connections = new Map<Socket, number>();
  #sealed = false;
  own_connection(socket: Socket): void {
    this.#connections.set(socket, 0);
    socket.once('close', () => this.#connections.delete(socket));
  }
  /** Include raw Fastify refusals and pipelined replies, before any handler runs. */
  own_response(socket: Socket, response: ServerResponse): void {
    const count = this.#connections.get(socket);
    if (count === undefined) return;
    this.#connections.set(socket, count + 1);
    let completed = false;
    const finish = () => {
      if (completed) return;
      completed = true;
      const remaining = this.#connections.get(socket);
      if (remaining === undefined) return;
      this.#connections.set(socket, remaining - 1);
      if (this.#sealed) this.close_idle_connections();
    };
    response.once('finish', finish);
    response.once('close', finish);
  }
  /** Flush then close both directions; active and queued responses retain their socket. */
  close_idle_connections(): void {
    for (const [socket, unfinished] of this.#connections)
      if (unfinished === 0 && !socket.destroyed) socket.destroySoon();
  }
  /** Only sockets accepted by this invocation, including upgraded connections. */
  force_close_connections(): void {
    for (const socket of this.#connections.keys()) socket.destroy();
  }
  get sealed(): boolean {
    return this.#sealed;
  }
  seal(): void {
    this.#sealed = true;
  }
  run<T>(name: string, operation_type: string, operation: () => T | PromiseLike<T>): Promise<T> {
    if (this.#sealed) return Promise.reject(new HttpError(503, 'the server is shutting down'));
    return this.track(name, operation_type, operation);
  }
  /** An already-owned callback can resume after seal. Retain it until it actually returns. */
  track<T>(name: string, operation_type: string, operation: () => T | PromiseLike<T>): Promise<T> {
    const { promise: actual, resolve: release } = Promise.withResolvers<void>();
    this.#pending.set(actual, { name, operation: operation_type, started_at: performance.now() });
    const finish = () => {
      this.#pending.delete(actual);
      release();
    };
    try {
      const result = Promise.resolve(operation());
      void result.then(finish, finish);
      return result;
    } catch (error) {
      finish();
      return Promise.reject(error);
    }
  }
  iterator<T>(name: string, source: AsyncIterable<T>): AsyncIterable<T> {
    const scope = this;
    return {
      [Symbol.asyncIterator]() {
        const iterator = source[Symbol.asyncIterator]();
        const close = () =>
          iterator.return?.() ?? Promise.resolve({ done: true as const, value: undefined });
        return {
          next: (...args: [] | [undefined]) =>
            scope.sealed
              ? scope.track(name, 'iterator return', close)
              : scope.track(name, 'iterator next', () => iterator.next(...args)),
          return: () => scope.track(name, 'iterator return', close),
          throw: (error: unknown) =>
            scope.track(name, 'iterator throw', () =>
              iterator.throw ? iterator.throw(error) : Promise.reject(error),
            ),
        };
      },
    };
  }
  pending_summary() {
    const now = performance.now();
    const oldest: { name: string; operation: string; age_ms: number }[] = [];
    for (const { name, operation, started_at } of this.#pending.values()) {
      if (oldest.length === MAX_PENDING_HTTP_WORK_LOG_ENTRIES) break;
      oldest.push({ name, operation, age_ms: Math.floor(now - started_at) });
    }
    return { total: this.#pending.size, oldest };
  }
  async settled(): Promise<void> {
    while (this.#pending.size) await Promise.all([...this.#pending.keys()]);
  }
}

export function install_request_lifetime(
  app: FastifyInstance,
  supplied?: HttpRequestScope,
): HttpRequestScope {
  if (app.request_lifetime) return app.request_lifetime;
  const scope = supplied ?? new HttpRequestScope();
  app.server.on('connection', (socket) => scope.own_connection(socket));
  app.server.prependListener('request', (request, response) =>
    scope.own_response(request.socket, response),
  );
  // Node's parser-idle list can include buffered response output. Both its
  // standard close() and Fastify must use completed owned responses instead.
  app.server.closeIdleConnections = () => scope.close_idle_connections();
  app.decorate('request_lifetime', scope);
  app.decorateRequest('request_lifetime', null);
  app.addHook('onRequest', async (request, reply) => {
    const continuation =
      (
        request.raw as IncomingMessage & {
          readonly [ADMITTED_REQUEST_SCOPE]?: HttpRequestScope;
        }
      )[ADMITTED_REQUEST_SCOPE] === scope;
    if (scope.sealed && !continuation) {
      reply.code(503).send({ detail: 'the server is shutting down' });
      return;
    }
    request.request_lifetime = scope;
    void scope.track(
      http_route_label(request),
      'response',
      () =>
        new Promise<void>((resolve) => {
          reply.raw.once('finish', resolve);
          reply.raw.once('close', resolve);
        }),
    );
  });
  app.addHook('onRoute', (route) => {
    const handler = route.handler;
    route.handler = function (request, reply) {
      const operation = () => handler.call(this, request, reply);
      const name = http_route_label(request);
      return request.request_lifetime === scope
        ? scope.track(name, 'handler', operation)
        : scope.run(name, 'handler', operation);
    };
  });
  app.addHook('onSend', async (request, _reply, payload) => {
    if (payload instanceof Readable) {
      void scope.track(
        http_route_label(request),
        'readable response',
        () =>
          new Promise<void>((resolve) => {
            if (payload.closed) resolve();
            else {
              payload.once('end', resolve);
              payload.once('close', resolve);
            }
          }),
      );
    }
    return payload;
  });
  app.addHook('preClose', async () => {
    scope.seal();
  });
  return scope;
}
