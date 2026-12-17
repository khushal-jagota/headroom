import { is_record } from '../core/records.ts';
import { readFileSync, readdirSync } from 'node:fs';
import { CLIENT_IDENTITY_HEADER } from '../client_versions/contracts.ts';
import { cli_client_identity } from './client_identity.ts';
import { spawnSync } from 'node:child_process';
import { delimiter, join } from 'node:path';
import { checkServerIdentity } from 'node:tls';
import { isIP, type Socket } from 'node:net';
import { request as http_request, type ClientRequest } from 'node:http';
import { request as https_request, type RequestOptions } from 'node:https';
import { gunzipSync, inflateSync, brotliDecompressSync } from 'node:zlib';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { rates_proxy_for } from '../conversation/usage/proxy.ts';
import { parse_numeric_json, stringify_numeric_json } from '../core/http/numeric_json.ts';
import {
  LAUNCH_TOKEN_ENVIRONMENT_NAME,
  UNIDENTIFIED_LAUNCH_TOKEN,
} from '../agent_identity/contracts.ts';
import type { CommandResult, Invocation } from './contracts.ts';
import { CliFailure, human_error } from './errors.ts';
import { ExecutorValidationError } from '../executor/protocol_errors.ts';
import { executor_client_settings } from '../core/environment.ts';
import type { IpcResponse } from '../executor/wire.generated.ts';

/** Role variables remain context. Only the launch credential authenticates transport. */
export function authentication_headers(env: NodeJS.ProcessEnv): Record<string, string> {
  const token = env[LAUNCH_TOKEN_ENVIRONMENT_NAME]?.trim();
  if (LAUNCH_TOKEN_ENVIRONMENT_NAME in env)
    return { Authorization: `Bearer ${token || UNIDENTIFIED_LAUNCH_TOKEN}` };
  return env.PLAN_ACTOR?.trim() ? { Authorization: `Bearer ${UNIDENTIFIED_LAUNCH_TOKEN}` } : {};
}

export interface TransportLimits {
  connect_ms: number;
  write_ms: number;
  read_ms: number;
}
export const CLI_TRANSPORT_LIMITS: Readonly<TransportLimits> = Object.freeze({
  connect_ms: 30000,
  write_ms: 30000,
  read_ms: 30000,
});

export const json = (
  value: unknown,
  options: { ensure_ascii?: boolean; compact?: boolean; indent?: 2 } = {},
): string =>
  JSON.stringify(
    value,
    (_key, item) =>
      typeof item === 'bigint'
        ? (JSON as unknown as { rawJSON(text: string): unknown }).rawJSON(String(item))
        : item,
    options.indent,
  );
export function emit(data: unknown, as_json: boolean, human: string): CommandResult {
  return { exit_code: 0, stdout: (as_json ? json(data) : human) + '\n', stderr: '' };
}
export function fail_validation(
  invocation: Invocation,
  message: string,
  options: { recovery?: string; no_route?: string; detail?: unknown; cause?: unknown } = {},
): never {
  const payload = { error: { code: 'validation', message, detail: options.detail ?? {} } };
  throw new CliFailure(
    invocation.values.as_json
      ? { exit_code: 1, stdout: '', stderr: json(payload) + '\n' }
      : human_error(invocation.command, message, 1, options),
    { cause: options.cause },
  );
}
// A move result also has an error field, containing text or null.
export function is_failure_response(data: unknown): boolean {
  return is_record(data) && is_record(data.error);
}
/** The error payload of a failed route response. The executor relay returns the same payload. */
export function failure_payload(status: number, data: any, text: string): any {
  return is_failure_response(data)
    ? data
    : { error: { code: 'http_error', message: `HTTP ${status}`, detail: data ?? text } };
}
function fail_response(inv: Invocation, status: number, data: any, text: string): never {
  const payload = failure_payload(status, data, text);
  if (inv.values.as_json)
    throw new CliFailure({ exit_code: 1, stdout: '', stderr: json(payload) + '\n' });
  const error = payload.error;
  if (error.code === 'agent_forbidden')
    throw new CliFailure(
      human_error(inv.command, 'This actor cannot perform this operation.', 1, {
        no_route: 'No panels call can perform it as this actor.',
      }),
    );
  const no_route =
    error.code === 'gateway_offline'
      ? 'No panels call can work until the gateway is available.'
      : error.code === 'http_error'
        ? 'No panels call can recover from this server response.'
        : undefined;
  const detail =
    error.detail && Object.keys(error.detail).length ? `\nDetails: ${json(error.detail)}` : '';
  throw new CliFailure(human_error(inv.command, String(error.message) + detail, 1, { no_route }));
}
/** Keep the native cause so a connection failure describes the actual runtime. */
export async function connection_message(error: unknown): Promise<string> {
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  return cause instanceof Error ? cause.message : String(cause);
}

function no_proxy(url: URL, env: NodeJS.ProcessEnv): boolean {
  for (const entry of (env.no_proxy ?? env.NO_PROXY ?? '')
    .split(',')
    .map((value) => value.trim())) {
    if (entry === '*') return true;
    if (!entry) continue;
    const scheme = entry.includes('://') ? entry.slice(0, entry.indexOf('://') + 1) : 'all:';
    if (scheme !== 'all:' && scheme !== url.protocol) continue;
    let authority = (entry.includes('://') ? entry.slice(entry.indexOf('://') + 3) : entry).split(
      '/',
    )[0];
    let port = '';
    const match = authority.match(/^(.*):([0-9]+)$/);
    if (match && (authority.startsWith('[') || authority.split(':').length === 2)) {
      authority = match[1];
      port = match[2];
    }
    if (port && port !== (url.port || (url.protocol === 'https:' ? '443' : '80'))) continue;
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const name = authority.toLowerCase().replace(/^\[|\]$/g, '');
    if (entry.includes('://')) {
      if (
        name === host ||
        (name.startsWith('*.') && host.endsWith(name.slice(1))) ||
        (name.startsWith('*') && (host === name.slice(1) || host.endsWith('.' + name.slice(1))))
      )
        return true;
    } else if (isIP(name) || name === 'localhost') {
      if (host === name) return true;
    } else if (name.startsWith('.')) {
      if (host.endsWith(name) && host !== name.slice(1)) return true;
    } else if (host === name || host.endsWith('.' + name)) return true;
  }
  return false;
}

/** Reuse the shared environment selector, with HTTPX's all:// fallback and bypass. */
export function cli_proxy_for(url: URL, env: NodeJS.ProcessEnv): string | null {
  if (no_proxy(url, env)) return null;
  const effective = { ...env, no_proxy: '' };
  return (
    rates_proxy_for(url.href, effective) ??
    rates_proxy_for('all:' + url.href.slice(url.protocol.length), effective)
  );
}

class ClientConfigurationError extends Error {}
class ReadTimeoutError extends Error {
  readonly code = 'ETIMEDOUT';
  constructor() {
    super('The Panels server timed out waiting for a response; the request may still be running.');
  }
}
function is_read_timeout(error: unknown): boolean {
  return (
    error instanceof ReadTimeoutError ||
    (error instanceof Error && error.cause instanceof ReadTimeoutError)
  );
}
/** The error code when there is one, otherwise the message, for user-facing CLI text. */
export function error_reason(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (typeof code === 'string') return code;
  return error instanceof Error ? error.message : String(error);
}
function certificate_options(env: NodeJS.ProcessEnv): Pick<RequestOptions, 'ca'> {
  if (env.SSL_CERT_FILE) {
    try {
      return { ca: readFileSync(env.SSL_CERT_FILE) };
    } catch (error) {
      throw new ClientConfigurationError(
        `Cannot read SSL_CERT_FILE: ${env.SSL_CERT_FILE} (${error_reason(error)})`,
        { cause: error },
      );
    }
  }
  if (!env.SSL_CERT_DIR) return {};
  const ca: Buffer[] = [];
  for (const directory of env.SSL_CERT_DIR.split(delimiter)) {
    let entries: string[];
    try {
      entries = readdirSync(directory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    // OpenSSL looks up lowercase subject hashes and stops at the first absent
    // collision suffix. Merely looking like a hash must not grant a CA trust.
    const names = new Set(entries);
    for (const hash of new Set(
      entries.filter((name) => /^[0-9a-f]{8}\.0$/.test(name)).map((name) => name.slice(0, 8)),
    )) {
      for (let index = 0; names.has(`${hash}.${index}`); index++) {
        const certificate = readFileSync(join(directory, `${hash}.${index}`));
        const result = spawnSync('openssl', ['x509', '-subject_hash', '-noout'], {
          input: certificate,
          env,
          encoding: 'utf8',
        });
        if (result.error) throw result.error;
        if (result.status === 0 && result.stdout.trim() === hash) ca.push(certificate);
      }
    }
  }
  return { ca };
}

async function read_request(
  url: URL,
  method: string,
  headers: Record<string, string>,
  body: string | AsyncIterable<Uint8Array> | undefined,
  env: NodeJS.ProcessEnv,
  limits: Readonly<TransportLimits>,
): Promise<{ response: { status: number; ok: boolean }; text: string }> {
  const selected = cli_proxy_for(url, env);
  const proxy =
    selected === null ? null : new URL(selected.includes('://') ? selected : 'http://' + selected);
  const tls = certificate_options(env);
  const tunnel =
    proxy !== null && url.protocol === 'https:' ? new HttpsProxyAgent(proxy, tls) : null;
  const endpoint = proxy !== null && tunnel === null ? new URL(proxy.href) : new URL(url.href);
  const outgoing: Record<string, string> = {
    Accept: '*/*',
    'Accept-Encoding': 'gzip, deflate',
    ...headers,
  };
  if (typeof body === 'string') outgoing['Content-Length'] = String(Buffer.byteLength(body));
  const target_host = url.hostname.replace(/^\[|\]$/g, '');
  const options: RequestOptions = {
    method,
    headers: outgoing,
    ...tls,
    agent: tunnel ?? false,
    // A CONNECT agent removes host before TLS upgrades. Bind verification to the
    // actual destination even for IP targets, whose SNI must remain empty.
    servername: isIP(target_host) ? '' : target_host,
    checkServerIdentity: (_hostname, certificate) => checkServerIdentity(target_host, certificate),
  };
  if (proxy !== null && tunnel === null) {
    endpoint.username = '';
    endpoint.password = '';
    options.path = url.protocol + '//' + url.host + url.pathname + url.search;
    outgoing['Host'] = url.host;
    if (proxy.username || proxy.password)
      outgoing['Proxy-Authorization'] =
        'Basic ' +
        Buffer.from(
          decodeURIComponent(proxy.username) + ':' + decodeURIComponent(proxy.password),
        ).toString('base64');
    if (url.username || url.password)
      outgoing['Authorization'] =
        'Basic ' +
        Buffer.from(
          decodeURIComponent(url.username) + ':' + decodeURIComponent(url.password),
        ).toString('base64');
  }
  try {
    return await new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let request: ClientRequest;
      let settled = false;
      let header_socket: Socket | undefined;
      const header_progress = () => wait_for_phase();
      const stop_header_progress = () => header_socket?.off('data', header_progress);
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        stop_header_progress();
        reject(error);
      };
      const wait_for_phase = (
        milliseconds = limits.read_ms,
        phase: 'connect' | 'write' | 'read' = 'read',
      ) => {
        if (settled) return;
        clearTimeout(timer);
        timer = setTimeout(() => {
          const error =
            phase === 'read'
              ? new ReadTimeoutError()
              : Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' });
          request.destroy(error);
          fail(error);
        }, milliseconds);
      };
      request = (endpoint.protocol === 'https:' ? https_request : http_request)(
        endpoint,
        options,
        (response) => {
          stop_header_progress();
          const chunks: Buffer[] = [];
          let received = 0;
          const expected = Number(response.headers['content-length']);
          response.on('aborted', () => {
            if (Number.isSafeInteger(expected) && received < expected)
              fail(
                new Error(
                  `peer closed connection without sending complete message body (received ${received} bytes, expected ${expected})`,
                ),
              );
          });
          wait_for_phase();
          response.on('data', (chunk: Buffer) => {
            chunks.push(Buffer.from(chunk));
            received += chunk.length;
            wait_for_phase();
          });
          response.on('error', fail);
          response.on('end', () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            try {
              let bytes: Buffer = Buffer.concat(chunks);
              for (const encoding of String(response.headers['content-encoding'] ?? '')
                .split(',')
                .reverse()) {
                if (encoding.trim() === 'gzip') bytes = gunzipSync(bytes);
                else if (encoding.trim() === 'deflate') bytes = inflateSync(bytes);
                else if (encoding.trim() === 'br') bytes = brotliDecompressSync(bytes);
              }
              resolve({
                response: {
                  status: response.statusCode ?? 0,
                  ok: (response.statusCode ?? 0) >= 200 && (response.statusCode ?? 0) < 300,
                },
                text: new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes),
              });
            } catch (error) {
              reject(error);
            }
          });
        },
      );
      request.on('error', fail);
      request.on('socket', (socket) => {
        // HTTPX times each socket read, including incomplete response headers.
        // Native HTTP emits response only after all headers have arrived.
        header_socket = socket;
        socket.on('data', header_progress);
        socket.once('connect', () =>
          wait_for_phase(
            endpoint.protocol === 'https:' ? limits.connect_ms : limits.write_ms,
            endpoint.protocol === 'https:' ? 'connect' : 'write',
          ),
        );
        socket.once('secureConnect', () => wait_for_phase(limits.write_ms, 'write'));
      });
      wait_for_phase(limits.connect_ms, 'connect');
      const end = (bytes?: string) =>
        request.end(bytes, () => wait_for_phase(limits.read_ms, 'read'));
      if (body === undefined || typeof body === 'string') end(body);
      else {
        const stream = async () => {
          for await (const chunk of body) {
            if (request.destroyed) throw new Error('The attachment upload closed.');
            wait_for_phase(limits.write_ms, 'write');
            await new Promise<void>((resolve, reject) =>
              request.write(chunk, (error) => (error ? reject(error) : resolve())),
            );
          }
          end();
        };
        void stream().catch((error: Error) => {
          request.destroy(error);
          fail(error);
        });
      }
    });
  } finally {
    tunnel?.destroy();
  }
}

function add_params(url: URL, params: Record<string, any> | undefined): void {
  for (const [key, value] of Object.entries(params ?? {})) {
    if (Array.isArray(value)) for (const item of value) url.searchParams.append(key, String(item));
    else
      url.searchParams.set(
        key,
        value == null
          ? ''
          : typeof value === 'boolean'
            ? String(value).toLowerCase()
            : String(value),
      );
  }
}
async function request(
  inv: Invocation,
  method: string,
  path: string,
  options: {
    json_body?: unknown;
    upload?: { byte_count: number; chunks: AsyncIterable<Uint8Array> };
    params?: Record<string, any>;
    transport_limits?: Readonly<TransportLimits>;
  },
): Promise<{ response: { status: number; ok: boolean }; text: string }> {
  const env = inv.environment;
  try {
    const base = env.PLAN_SERVER_URL?.trim() || 'http://127.0.0.1:8767';
    if (!base.includes('://'))
      throw new Error("Request URL is missing an 'http://' or 'https://' protocol.");
    let url: URL;
    let server_origin: string;
    try {
      server_origin = new URL(base).origin;
      url = new URL(base.replace(/\/+$/, '') + path);
    } catch (error) {
      throw new ClientConfigurationError(`Invalid Panels server URL: ${base}`, { cause: error });
    }
    if (url.origin !== server_origin)
      throw new ClientConfigurationError('API request must stay on the configured Panels server');
    if (!['http:', 'https:'].includes(url.protocol))
      throw new Error(`Request URL has an unsupported protocol '${url.protocol.slice(0, -1)}://'.`);
    add_params(url, options.params);
    const headers = authentication_headers(env);
    headers[CLIENT_IDENTITY_HEADER] = JSON.stringify(cli_client_identity(env));
    if (options.json_body !== undefined) headers['Content-Type'] = 'application/json';
    if (options.upload) {
      headers['Content-Type'] = 'application/octet-stream';
      headers['Content-Length'] = String(options.upload.byte_count);
    }
    return await read_request(
      url,
      method,
      headers,
      options.json_body === undefined
        ? options.upload?.chunks
        : json(options.json_body, { compact: true, ensure_ascii: false }),
      env,
      options.transport_limits ?? CLI_TRANSPORT_LIMITS,
    );
  } catch (error) {
    if (error instanceof ClientConfigurationError)
      fail_validation(inv, error.message, { cause: error });
    return fail_connection(inv, error);
  }
}
export async function fail_connection(inv: Invocation, error: unknown): Promise<never> {
  if (inv.values.as_json)
    throw new CliFailure({
      exit_code: 2,
      stdout: '',
      stderr:
        json({
          error: { code: 'connection', message: await connection_message(error), detail: {} },
        }) + '\n',
    });
  if (is_read_timeout(error))
    throw new CliFailure(
      human_error(inv.command, 'The request to the Panels server timed out.', 2, {
        no_route: 'The request may still be running on the server.',
      }),
    );
  throw new CliFailure(
    human_error(inv.command, 'The Panels server is unavailable.', 2, {
      no_route: 'No panels call can work until the server is available.',
    }),
  );
}
export function executor_response(inv: Invocation, response: IpcResponse): any {
  if (response.unconfirmed != null) {
    const outcome = response.unconfirmed;
    // Defaults are included by Python's dataclass output, including locally minted uncertainty.
    const value = {
      request_id: outcome.request_id,
      submission_id: outcome.submission_id,
      publication: outcome.publication,
      acceptance: outcome.acceptance ?? 'unconfirmed',
    };
    throw new CliFailure({
      exit_code: 3,
      stderr: '',
      stdout:
        (inv.values.as_json
          ? json(value)
          : `Submission ${outcome.submission_id}: ${outcome.publication}; VPS acceptance is unconfirmed. ` +
            `Inspect with panels executor retry ${outcome.submission_id}. Do not repeat the original write.`) +
        '\n',
    });
  }
  if (response.error !== null) fail_response(inv, 400, { error: response.error }, '');
  if (is_failure_response(response.result)) fail_response(inv, 400, response.result, '');
  return response.result;
}
export async function executor_request(
  inv: Invocation,
  operation: 'read' | 'write' | 'retry',
  payload: Record<string, any>,
  request_id?: string,
): Promise<any> {
  const { request } = await import('../executor/machine/ipc_client.ts');
  let response: IpcResponse;
  try {
    response = await request(operation, payload, inv.environment, undefined, request_id);
  } catch (error) {
    if (error instanceof ExecutorValidationError) fail_validation(inv, error.message);
    return fail_connection(inv, error);
  }
  if (payload.operation === 'simulator.clone' && response.unconfirmed != null)
    fail_validation(
      inv,
      'The Mac did not confirm the clone. Check the simulator inventory before you retry.',
    );
  if (payload.operation === 'message.attach' && response.unconfirmed != null)
    fail_validation(inv, 'Home did not confirm the attachment upload. The message was not sent.');
  return executor_response(inv, response);
}
async function executor_send(
  inv: Invocation,
  method: string,
  path: string,
  options: { json_body?: unknown; params?: Record<string, any>; request_id?: string },
): Promise<any> {
  if (method.toUpperCase() === 'GET')
    return executor_request(inv, 'read', { path, params: options.params ?? {} });
  const { cli_mutation } = await import('../executor/machine/ipc_client.ts');
  // A write carries its query in the path, as the local request would send it.
  const target = new URL(path, 'http://executor');
  add_params(target, options.params);
  let translated: ReturnType<typeof cli_mutation>;
  try {
    translated = cli_mutation(
      method.toUpperCase(),
      target.pathname + target.search,
      // Match direct HTTP serialization before the IPC schema sees native numeric markers.
      (
        JSON.parse as (
          text: string,
          reviver: (key: string, value: unknown, context: { source?: string }) => unknown,
        ) => unknown
      )(stringify_numeric_json(options.json_body ?? null), (_key, value, context) => {
        if (
          typeof value === 'number' &&
          context.source !== undefined &&
          /^-?\d+$/.test(context.source) &&
          !Number.isSafeInteger(value)
        )
          throw new ExecutorValidationError(
            'Machine code cannot relay JSON integers outside the safe integer range without precision loss.',
          );
        return value;
      }),
    );
  } catch (error) {
    if (error instanceof ExecutorValidationError) fail_validation(inv, error.message);
    throw error;
  }
  return executor_request(
    inv,
    'write',
    { operation: translated[0], arguments: translated[1] },
    options.request_id,
  );
}
export async function send(
  inv: Invocation,
  method: string,
  path: string,
  options: {
    json_body?: unknown;
    params?: Record<string, any>;
    transport_limits?: Readonly<TransportLimits>;
    /** The machine path names its write with this ID. Plain HTTP sends it in the body. */
    request_id?: string;
  } = {},
): Promise<any> {
  if (executor_client_settings(inv.environment).root)
    return executor_send(inv, method, path, options);
  return json_response(inv, await request(inv, method, path, options));
}
function json_response(
  inv: Invocation,
  { response, text }: Awaited<ReturnType<typeof request>>,
): any {
  let data: any = null;
  try {
    data = parse_numeric_json(text.startsWith('\uFEFF') ? text.slice(1) : text);
  } catch {
    /* A non-JSON response has no decoded data. */
  }
  if (response.ok && !is_failure_response(data)) return data;
  return fail_response(inv, response.status, data, text);
}
export async function upload_attachment(
  inv: Invocation,
  path: string,
  byte_count: number,
  chunks: AsyncIterable<Uint8Array>,
): Promise<unknown> {
  return json_response(inv, await request(inv, 'PUT', path, { upload: { byte_count, chunks } }));
}
export async function send_text(
  inv: Invocation,
  method: string,
  path: string,
  options: { params?: Record<string, any>; transport_limits?: Readonly<TransportLimits> } = {},
): Promise<string> {
  if (executor_client_settings(inv.environment).root) {
    const result = await executor_send(inv, method, path, options);
    if (result && typeof result === 'object' && typeof result.text === 'string') return result.text;
    fail_validation(inv, 'executor read did not return text');
  }
  const { response, text } = await request(inv, method, path, options);
  if (response.ok) return text;
  let data: any = null;
  try {
    data = parse_numeric_json(text.startsWith('\uFEFF') ? text.slice(1) : text);
  } catch {
    /* Preserve text envelope fallback. */
  }
  return fail_response(inv, response.status, data, text);
}
