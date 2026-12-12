import { pipeline, Readable } from 'node:stream';
import { createGzip, gzipSync } from 'node:zlib';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { http_route_label, type HttpRequestScope } from './lifetime.ts';

const MIN_GZIP_BYTES = 1024;
const MAX_INLINE_GZIP_BYTES = 64 * 1024;
const GZIP_LEVEL = 4;

// File routes select the representation before they consider cache validators.
const file_gzip = new WeakMap<FastifyReply, boolean>();

function accepts_gzip(header: string | undefined): boolean {
  const weights = new Map<string, number>();
  for (const entry of header?.split(',') ?? []) {
    const [coding, parameter = 'q=1', ...extra] = entry
      .toLowerCase()
      .split(';')
      .map((part) => part.trim());
    const name = coding === 'x-gzip' ? 'gzip' : coding;
    if (name !== 'gzip' && name !== '*') continue;
    const quality = parameter.match(/^q=(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/)?.[1];
    const weight = extra.length ? 0 : Number(quality ?? 0);
    weights.set(name, Math.min(weights.get(name) ?? 1, weight));
  }
  return (weights.get('gzip') ?? weights.get('*') ?? 0) > 0;
}

function can_vary_encoding(request: FastifyRequest, reply: FastifyReply): boolean {
  const media_type = String(reply.getHeader('content-type') ?? '')
    .split(';', 1)[0]!
    .trim()
    .toLowerCase();
  return (
    !(request.routeOptions.config as { uncompressed?: boolean }).uncompressed &&
    !reply.hasHeader('content-encoding') &&
    media_type !== 'text/event-stream' &&
    (media_type.startsWith('text/') ||
      media_type === 'application/javascript' ||
      media_type === 'application/json' ||
      media_type === 'application/x-ndjson' ||
      media_type.endsWith('+json'))
  );
}

function vary_encoding(reply: FastifyReply): void {
  const vary = String(reply.getHeader('vary') ?? '');
  if (!vary.split(',').some((name) => ['*', 'accept-encoding'].includes(name.trim().toLowerCase())))
    reply.header('vary', vary ? `${vary}, Accept-Encoding` : 'Accept-Encoding');
}

/** Select the file representation before a HEAD or conditional GET can end without a body. */
export function file_response_etag(
  request: FastifyRequest,
  reply: FastifyReply,
  size: number,
  etag: string,
  precompressed = false,
): string {
  const eligible = size >= MIN_GZIP_BYTES && !precompressed && can_vary_encoding(request, reply);
  if (eligible) vary_encoding(reply);
  const gzip =
    eligible &&
    request.headers.range === undefined &&
    accepts_gzip(request.headers['accept-encoding']);
  file_gzip.set(reply, gzip);
  // Keep the original strong tag for byte ranges. Gzip output can vary with zlib.
  return gzip ? `W/${etag.slice(0, -1)}-gzip"` : etag;
}

export function gzip_response(
  request: FastifyRequest,
  reply: FastifyReply,
  payload: unknown,
  lifetime?: HttpRequestScope,
): unknown {
  if (
    reply.statusCode < 200 ||
    reply.statusCode === 204 ||
    reply.statusCode === 206 ||
    reply.statusCode === 304 ||
    request.headers.range !== undefined ||
    reply.hasHeader('content-range') ||
    reply.hasHeader('content-encoding')
  )
    return payload;

  const selected = file_gzip.get(reply);
  if (selected === false) return payload;
  const buffered = typeof payload === 'string' || Buffer.isBuffer(payload);
  const length = buffered ? Buffer.byteLength(payload) : undefined;
  if (selected === undefined) {
    const enough_data =
      length === undefined ? payload instanceof Readable : length >= MIN_GZIP_BYTES;
    if (!enough_data || !can_vary_encoding(request, reply)) return payload;
    vary_encoding(reply);
    if (!accepts_gzip(request.headers['accept-encoding'])) return payload;
  }

  if (selected && request.method === 'HEAD') {
    reply
      .header('content-encoding', 'gzip')
      .removeHeader('content-length')
      .removeHeader('accept-ranges');
    return null;
  }
  if (buffered && length !== undefined && length <= MAX_INLINE_GZIP_BYTES) {
    const compressed = gzipSync(payload, { level: GZIP_LEVEL });
    reply
      .header('content-encoding', 'gzip')
      .header('content-length', compressed.length)
      .removeHeader('accept-ranges');
    return compressed;
  }
  if (!buffered && !(payload instanceof Readable)) return payload;

  reply
    .header('content-encoding', 'gzip')
    .removeHeader('content-length')
    .removeHeader('accept-ranges');
  const gzip = createGzip({ level: GZIP_LEVEL });
  const source = buffered ? Readable.from([payload]) : payload;
  const response = reply.raw;
  const cancel = () => {
    if (!gzip.readableEnded) gzip.destroy();
  };
  response.once('close', cancel);
  gzip.once('close', () => response.off('close', cancel));
  // The pipeline cancels upstream and joins the source's cleanup even after
  // Fastify can no longer write the compressed output.
  const compress = () =>
    new Promise<void>((resolve) => {
      pipeline(source, gzip, () => resolve());
      if (response.destroyed) cancel();
    });
  if (lifetime) void lifetime.track(http_route_label(request), 'gzip pipeline', compress);
  else void compress();
  return gzip;
}
