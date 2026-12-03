import { requestOrigin } from '../core/http/origin.ts';
import { mimeType } from './mime.ts';
import { open } from 'node:fs/promises';
import { dirname, join, basename } from 'node:path';
import { realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { PlannerError } from '../core/contracts.ts';
import { HttpError } from '../core/http/errors.ts';
import { sendFile } from '../core/http/static.ts';
import {
  dictionaryBody,
  integerQuery,
  scalarQueries,
  QueryIntegerError,
} from '../list_reads/http.ts';
import { body_str } from '../tickets/routes.ts';
import type { OwnerKind } from './contracts.ts';
import {
  resolveFile,
  resolveChiefFile,
  unsafeEncoded,
  safeId,
  safeRelative,
  filesRoot,
} from './logic/paths.ts';
import { ownerRoot, writeText, deleteFile } from './managed_files.ts';
import { list_folder, listed_targets } from './catalog/folder.ts';
import { linked, link_targets } from './catalog/read.ts';
import { PAGE_SIZE, PAGE_MAX_BYTES } from './catalog/config.ts';
const REUSE_MEMORY_BOUND_BYTES = 2 * 1024 * 1024;
/** Sends one resolved managed file with its validators and range support. */
async function serve(request: FastifyRequest, reply: FastifyReply, file: string): Promise<void> {
  const mime = mimeType(file);
  const filename = basename(file),
    encoded = encodeURIComponent(filename).replace(
      /[!'()*]/g,
      (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase(),
    );
  reply
    .header(
      'content-disposition',
      encoded === filename
        ? `inline; filename="${filename.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`
        : `inline; filename*=utf-8''${encoded}`,
    )
    .header('cache-control', 'private, no-cache');
  const contentType = mime.startsWith('text/') ? mime + '; charset=utf-8' : mime;
  if (!request.headers.range && !/^(audio|video)\//.test(mime)) {
    const handle = await open(file, 'r');
    try {
      const info = await handle.stat(),
        bytes = Buffer.alloc(REUSE_MEMORY_BOUND_BYTES + 1);
      // Read through EOF or one byte over the bound, even if the file grows.
      let length = 0;
      while (length < bytes.length) {
        const read = await handle.read(bytes, length, bytes.length - length, null);
        if (!read.bytesRead) break;
        length += read.bytesRead;
      }
      if (length <= REUSE_MEMORY_BOUND_BYTES) {
        const body = bytes.subarray(0, length),
          etag = '"' + createHash('sha256').update(body).digest('hex') + '"';
        reply.header('etag', etag);
        const named = request.headers['if-none-match'];
        if (
          named
            ?.split(',')
            .map((v) => v.trim().replace(/^W\//, ''))
            .some((v) => v === '*' || v === etag)
        ) {
          reply.removeHeader('content-disposition');
          reply.code(304).send();
          return;
        }
        reply
          .header('content-type', contentType)
          .header('content-length', body.length)
          .header('last-modified', info.mtime.toUTCString())
          .header('accept-ranges', 'bytes')
          .send(request.method === 'HEAD' ? Buffer.alloc(0) : body);
        return;
      }
    } finally {
      await handle.close();
    }
  }
  await sendFile(request, reply, file, {
    mime: contentType,
    rangeErrorHeaders: ['cache-control', 'content-disposition'],
  });
}
export const routes: FastifyPluginAsync<AreaServices> = async (app, services) => {
  function requireGoal(id: string): void {
    services.database.read((sql) => {
      if (!sql.get('SELECT 1 FROM goals WHERE id=?', [id]))
        throw new PlannerError('not_found', 'goal not found', {});
    });
  }
  for (const family of ['tickets', 'managers', 'sprint-items', 'goals'] as const) {
    const kind: OwnerKind =
      family === 'tickets' ? 'ticket' : family === 'goals' ? 'goal' : 'manager';
    const parameter = kind === 'ticket' ? 'ticket_id' : kind === 'goal' ? 'goal_id' : 'manager_id';
    const label = kind === 'manager' ? 'Manager' : kind;
    app.route({
      method: ['GET', 'HEAD'],
      url: `/files/${family}/:${parameter}/*`,
      handler: async (request, reply) => {
        const params = request.params as Record<string, string>,
          owner = params[parameter]!;
        const missing = () => new PlannerError('not_found', `${label} file not found`, {});
        if (unsafeEncoded.test((request.raw.url ?? '').split('?')[0]!)) throw missing();
        if (kind === 'goal') requireGoal(owner);
        let file: string;
        try {
          file = resolveFile(services.config.db_path, kind, owner, params['*']!);
        } catch {
          throw missing();
        }
        await serve(request, reply, file);
      },
    });
    if (kind === 'ticket') continue;
    for (const method of ['PUT', 'DELETE'] as const)
      app.route({
        method,
        url: `/files/${family}/:${parameter}/*`,
        handler: async (request, reply) => {
          const params = request.params as Record<string, string>,
            owner = params[parameter]!,
            path = params['*']!;
          if (unsafeEncoded.test((request.raw.url ?? '').split('?')[0]!))
            throw new PlannerError('not_found', `${label} file not found`, {});
          if (method === 'PUT' && !dictionaryBody(request.body, reply)) return;
          const content =
            method === 'PUT' ? body_str(request.body as Record<string, unknown>, 'content') : '';
          const work = () => {
            if (kind === 'goal') requireGoal(owner);
            const root = ownerRoot(services.config.db_path, kind, owner, method === 'PUT');
            if (method === 'PUT') writeText(root!, path, content, label);
            else deleteFile(root, path, label);
          };
          if (kind === 'goal') services.database.write(work);
          else work();
          if (method === 'DELETE') return { ok: true, [parameter]: owner, path };
          return {
            [parameter]: owner,
            path,
            url: `/files/${kind === 'manager' ? 'managers' : 'goals'}/${owner}/${
              kind === 'goal'
                ? path
                    .split('/')
                    .map((p) =>
                      encodeURIComponent(p).replace(
                        /[!'()*]/g,
                        (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase(),
                      ),
                    )
                    .join('/')
                : path
            }`,
          };
        },
      });
  }
  // The Chief's home has no writes and no owner ID. Only identified callers read it.
  app.route({
    method: ['GET', 'HEAD'],
    url: '/files/chief/*',
    handler: async (request, reply) => {
      const missing = () => new PlannerError('not_found', 'Chief file not found', {});
      if (services.identity(request).principal.kind === 'unidentified')
        throw new PlannerError('agent_forbidden', 'this request has no Panels identity');
      if (unsafeEncoded.test((request.raw.url ?? '').split('?')[0]!)) throw missing();
      let file: string;
      try {
        file = resolveChiefFile(services.config.db_path, (request.params as { '*': string })['*']);
      } catch {
        throw missing();
      }
      await serve(request, reply, file);
    },
  });
  app.get('/api/artifact-catalog/:kind/:owner_id', async (request) => {
    const { kind, owner_id: owner } = request.params as { kind: OwnerKind; owner_id: string };
    if (!['ticket', 'manager', 'goal'].includes(kind))
      throw new HttpError(422, [
        {
          type: 'literal_error',
          loc: ['path', 'kind'],
          msg: "Input should be 'ticket', 'manager' or 'goal'",
          input: kind,
          ctx: { expected: "'ticket', 'manager' or 'goal'" },
        },
      ]);
    const query = scalarQueries(request.query as Record<string, string>),
      directory = query.directory ?? '';
    let offset: number, limit: number;
    try {
      offset = integerQuery(query.offset, 'offset') ?? 0;
      limit = integerQuery(query.limit, 'limit') ?? PAGE_SIZE;
    } catch (error) {
      if (error instanceof QueryIntegerError) throw new HttpError(422, [error.payload()]);
      throw error;
    }
    try {
      safeId(owner);
      if (directory) safeRelative(directory);
    } catch {
      throw new PlannerError('validation', 'invalid artifact directory', {});
    }
    if (offset < 0 || limit < 1 || limit > PAGE_SIZE)
      throw new PlannerError('validation', 'invalid artifact page', {});
    if (kind === 'goal') requireGoal(owner);
    if (kind === 'ticket')
      services.database.read((sql) => {
        if (!sql.get('SELECT 1 FROM tickets WHERE id=?', [owner]))
          throw new PlannerError('not_found', 'ticket not found', {});
      });
    const configured = services.config.db_path,
      db = join(realpathSync(dirname(configured)), basename(configured));
    const root = join(filesRoot(db, kind), owner),
      prefix = `/files/${kind === 'manager' ? 'managers' : kind + 's'}/${owner}/`;
    const listing = await list_folder(root, prefix, directory),
      rows = listing.rows;
    // Only the Ticket root merges linked files, and it hides those that a folder already lists.
    const listed =
      !directory && kind === 'ticket'
        ? await listed_targets(
            root,
            prefix,
            services.database.read((sql) => link_targets(sql, owner)),
          )
        : new Set<string>();
    return services.database.read((sql) => {
      let total = rows.length,
        window = rows.slice(offset, offset + limit),
        revision = '0';
      if (!directory && kind === 'ticket') {
        const links = linked(
          sql,
          owner,
          requestOrigin(request),
          listed,
          Math.max(0, offset - rows.length),
          Math.max(0, limit - window.length),
          filesRoot(db, 'ticket'),
        );
        total += links.total;
        window = [...window, ...links.entries];
        revision = String(
          sql.get<{ revision: number }>(
            'SELECT revision FROM resource_source_versions WHERE source_kind=? AND source_id=?',
            ['ticket-artifact-links', owner],
          )?.revision ?? 0,
        );
      }
      const entries = [];
      let used = 0;
      for (const row of window) {
        const size = Buffer.byteLength(JSON.stringify(row));
        if (used + size > PAGE_MAX_BYTES) {
          if (!entries.length)
            throw new PlannerError('validation', 'artifact metadata exceeds page budget', {});
          break;
        }
        used += size;
        entries.push(row);
      }
      // The hidden links enter the revision, so a client restarts its pages when they change.
      const listed_revision = listed.size
        ? createHash('sha256')
            .update(listing.revision + JSON.stringify([...listed].sort()))
            .digest('hex')
        : listing.revision;
      return { revision: listed_revision + ':' + revision, directory, offset, total, entries };
    });
  });
};
