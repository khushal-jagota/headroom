/** Scoped wire-3 delivery over the committed navigation projection. */
import type { Database, ReadSql } from '../../core/database/contracts.ts';
import type {
  CurrentAuthority,
  CurrentViewSnapshot,
  ViewRequest,
} from '../../../web/src/lib/navigation/contracts.ts';
import type { NavigationAuthority } from '../contracts.ts';
import { compact } from '../logic/json.ts';
import { windowKey } from '../logic/view.ts';
import { coverage } from '../data/registry.ts';
import { DELIVERY } from './configuration.ts';
import { prune } from './retention.ts';
import { HttpRequestScope } from '../../core/http/lifetime.ts';
import type { LiveFrame, LiveSink } from '../../live_updates/contracts.ts';
type Coverage = CurrentViewSnapshot['coverage'];
interface Notice {
  coverage: Coverage;
  keys: Set<string>;
  sections: Set<string>;
  aggregate: boolean;
  reset: boolean;
}
const key = (kind: string, id: string): string => compact([kind, id]);
function notice(sql: ReadSql, previous: Coverage | null): Notice {
  const current = coverage(sql);
  const result: Notice = {
    coverage: current,
    keys: new Set(),
    sections: new Set(),
    aggregate: false,
    reset: false,
  };
  if (
    !previous ||
    (['scope', 'schema_version', 'semantics', 'epoch'] as const).some(
      (name) => current[name] !== previous[name],
    )
  )
    return { ...result, aggregate: true, reset: true };
  const after = Number(previous.revision),
    revision = Number(current.revision);
  if (revision < after) return { ...result, aggregate: true, reset: true };
  const changes = sql.all<{ revision: number; footprint: string }>(
    'SELECT revision,footprint FROM navigation_view_changes WHERE revision>? ORDER BY revision',
    [after],
  );
  if (
    revision !== after &&
    (!changes.length ||
      changes[0].revision !== after + 1 ||
      changes.at(-1)!.revision !== revision ||
      changes.length !== revision - after)
  )
    return { ...result, aggregate: true, reset: true };
  for (const change of changes) {
    const value = JSON.parse(change.footprint) as {
      keys: [string, string][];
      sections: string[];
      globals: boolean;
    };
    for (const [kind, id] of value.keys) result.keys.add(key(kind, id));
    for (const section of value.sections) result.sections.add(section);
    result.aggregate ||= value.globals;
  }
  return result;
}
/** A rescope answers a scope change on the same subscription: only the rows the client lacks. */
export function difference(
  previous: CurrentViewSnapshot,
  current: CurrentViewSnapshot,
  rescope = false,
): Record<string, unknown> & { event: string } {
  const { event: _event, mode: _mode, content, ...common } = current;
  if (!rescope && current.content_version === previous.content_version)
    return { ...common, event: 'checkpoint', previous_coverage: previous.coverage };
  const old = new Map(previous.content.records.map((row) => [key(row.kind, row.id), compact(row)]));
  const fresh = new Set(content.records.map((row) => key(row.kind, row.id)));
  return {
    ...common,
    event: rescope ? 'rescope' : 'patch',
    previous_coverage: previous.coverage,
    previous_content_version: previous.content_version,
    upserts: content.records.filter((row) => old.get(key(row.kind, row.id)) !== compact(row)),
    evictions: previous.content.records
      .filter((row) => !fresh.has(key(row.kind, row.id)))
      .map(({ kind, id }) => ({ kind, id })),
    ...(rescope ? changedWindows(previous, current) : { windows: content.windows }),
    counts: content.counts,
    review_context: content.review_context,
    review_summary: content.review_summary,
  };
}
/** A rescope sends only the windows the client lacks, and the order of all of them. */
function changedWindows(
  previous: CurrentViewSnapshot,
  current: CurrentViewSnapshot,
): { windows: CurrentViewSnapshot['content']['windows']; window_order?: string[] } {
  const windows = current.content.windows;
  const order = windows.map((window) => window.window_id);
  const held = new Map(
    previous.content.windows.map((window) => [window.window_id, compact(window)]),
  );
  // Identities must be unique on both sides, or the client could not rebuild the list.
  if (new Set(order).size !== order.length || held.size !== previous.content.windows.length)
    return { windows };
  return {
    windows: windows.filter((window) => held.get(window.window_id) !== compact(window)),
    window_order: order,
  };
}
function frame(value: object & { event: string }): LiveFrame {
  return { event: value.event, data: compact(value) };
}
class ScopedStream {
  private readonly lifetime: HttpRequestScope;
  private previous: CurrentViewSnapshot;
  private keys: Set<string>;
  private sections = new Set<string>();
  private reviewContext = false;
  private nextScope: { request: ViewRequest; snapshot: () => CurrentViewSnapshot } | undefined;
  private closed = false;
  private sending = true;
  private dirty = false;
  private pending: Coverage | undefined;
  private lastSend = Date.now();
  private readonly abort = new AbortController();
  private unwatch: () => void = () => {};
  private readonly sink: LiveSink;
  private readonly authority: NavigationAuthority;
  private readonly token: CurrentAuthority;
  private snapshot: () => CurrentViewSnapshot;
  private readonly forget: () => void;
  constructor(
    sink: LiveSink,
    authority: NavigationAuthority,
    token: CurrentAuthority,
    request: ViewRequest,
    initial: CurrentViewSnapshot,
    snapshot: () => CurrentViewSnapshot,
    forget: () => void,
    lifetime: HttpRequestScope,
  ) {
    this.sink = sink;
    this.lifetime = lifetime;
    this.authority = authority;
    this.token = token;
    this.snapshot = snapshot;
    this.forget = forget;
    this.previous = initial;
    this.keys = new Set(initial.content.records.map((row) => key(row.kind, row.id)));
    this.scope(request);
    this.unwatch = authority.watch(token, () => this.close());
    if (this.closed) {
      this.unwatch();
      return;
    }
    sink.on_closed(() => this.close());
    void this.send(frame(initial))
      .catch((error: unknown) => {
        console.warn('navigation stream initial send failed', error);
        this.close();
      })
      .finally(() => {
        this.sending = false;
        void this.flush();
      });
  }
  private scope(request: ViewRequest): void {
    this.sections = new Set(request.windows.map(windowKey));
    this.reviewContext = !!(
      request.review_conversation_ids.length ||
      request.review_skipped_keys.length ||
      request.review_priority_keys.length
    );
    if (request.review_skipped_keys.length || request.review_priority_keys.length)
      this.sections.add(compact(['review', null, 'all', 'all']));
  }
  /** The client changed its scope. The next send compares the new view with what this stream sent. */
  rescope(request: ViewRequest, snapshot: () => CurrentViewSnapshot): void {
    if (this.closed) return;
    this.nextScope = { request, snapshot };
    void this.flush();
  }
  private send(body: LiveFrame | null): Promise<void> {
    return this.lifetime.track(() => this.send_owned(body));
  }
  private async send_owned(body: LiveFrame | null): Promise<void> {
    if (this.closed) return;
    this.authority.validate(this.token);
    if (!this.sink.write(body)) {
      const deadline = setTimeout(() => this.abort.abort(), DELIVERY.sendTimeoutMilliseconds);
      try {
        await this.sink.drain(this.abort.signal);
      } finally {
        clearTimeout(deadline);
      }
    }
    this.authority.validate(this.token);
    this.lastSend = Date.now();
  }
  notify(value: Notice): void {
    if (this.closed) return;
    if (value.reset) {
      this.close();
      return;
    }
    this.pending = value.coverage;
    this.dirty ||=
      value.aggregate ||
      [...value.keys].some((item) => this.keys.has(item)) ||
      [...value.sections].some((item) => this.sections.has(item)) ||
      (this.reviewContext &&
        [...value.keys].some((item) => (JSON.parse(item) as string[])[0] === 'address'));
    void this.flush();
  }
  private flush(): Promise<void> {
    return this.lifetime.track(() => this.flush_owned());
  }
  private async flush_owned(): Promise<void> {
    if (this.closed || this.sending || (!this.pending && !this.nextScope)) return;
    this.sending = true;
    try {
      const scope = this.nextScope;
      if (scope) {
        this.nextScope = undefined;
        this.authority.validate(this.token);
        const current = scope.snapshot();
        if (current.coverage.epoch !== this.previous.coverage.epoch) {
          this.close();
          return;
        }
        this.snapshot = scope.snapshot;
        this.scope(scope.request);
        await this.send(frame(difference(this.previous, current, true)));
        this.previous = current;
        this.keys = new Set(current.content.records.map((row) => key(row.kind, row.id)));
        return;
      }
      if (!this.pending) return;
      const target = this.pending,
        dirty = this.dirty;
      this.pending = undefined;
      this.dirty = false;
      this.authority.validate(this.token);
      if (Number(target.revision) > Number(this.previous.coverage.revision)) {
        const current = dirty ? this.snapshot() : { ...this.previous, coverage: target };
        if (current.coverage.epoch !== this.previous.coverage.epoch) {
          this.close();
          return;
        }
        await this.send(frame(difference(this.previous, current)));
        this.previous = current;
        this.keys = new Set(current.content.records.map((row) => key(row.kind, row.id)));
      }
    } catch (error) {
      console.warn('navigation stream update failed', error);
      this.close();
    } finally {
      this.sending = false;
      if ((this.pending || this.nextScope) && !this.closed) void this.flush();
    }
  }
  heartbeat(): void {
    if (this.closed || this.sending || Date.now() - this.lastSend < DELIVERY.heartbeatMilliseconds)
      return;
    this.sending = true;
    void this.send(null)
      .catch((error: unknown) => {
        console.warn('navigation stream heartbeat failed', error);
        this.close();
      })
      .finally(() => {
        this.sending = false;
        void this.flush();
      });
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.abort.abort();
    this.unwatch();
    this.forget();
    this.sink.end();
  }
  get ended(): boolean {
    return this.closed;
  }
}
/** One notice cursor serves all subscriptions. Content reads happen only for affected views. */
export class ScopedDelivery {
  private readonly lifetime: HttpRequestScope;
  private previous: Coverage | null = null;
  private readonly streams = new Set<ScopedStream>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private retention: ReturnType<typeof setInterval> | undefined;
  private readonly database: Database;
  constructor(database: Database, lifetime = new HttpRequestScope()) {
    this.database = database;
    this.lifetime = lifetime;
  }
  start(): void {
    if (this.timer) throw new Error('scoped navigation delivery already started');
    this.database.write(prune, { changeSignal: 'silent' });
    this.previous = this.database.read((sql) => coverage(sql));
    this.timer = setInterval(() => this.poll(), DELIVERY.pollMilliseconds);
    this.retention = setInterval(() => {
      try {
        this.database.write(prune, { changeSignal: 'silent' });
      } catch (error) {
        console.error('navigation retention failed; retry next interval', error);
      }
    }, DELIVERY.retentionMilliseconds);
  }
  private poll(): void {
    try {
      const value = this.database.read((sql) => notice(sql, this.previous));
      const changed = compact(this.previous) !== compact(value.coverage);
      if (changed) {
        this.previous = value.coverage;
        for (const stream of this.streams) stream.notify(value);
      }
      for (const stream of this.streams) stream.heartbeat();
    } catch (error) {
      console.error('navigation coverage poll failed; closing streams', error);
      for (const stream of [...this.streams]) stream.close();
    }
  }
  open(
    sink: LiveSink,
    authority: NavigationAuthority,
    token: CurrentAuthority,
    request: ViewRequest,
    snapshot: () => CurrentViewSnapshot,
  ): { close(): void; rescope(request: ViewRequest, snapshot: () => CurrentViewSnapshot): void } {
    let stream: ScopedStream | undefined;
    try {
      const initial = snapshot();
      stream = new ScopedStream(
        sink,
        authority,
        token,
        request,
        initial,
        snapshot,
        () => {
          if (stream) this.streams.delete(stream);
        },
        this.lifetime,
      );
      if (!stream.ended) this.streams.add(stream);
    } catch (error) {
      console.error('navigation stream snapshot failed', error);
      sink.end();
    }
    return {
      close: () => stream?.close(),
      rescope: (request, next) => stream?.rescope(request, next),
    };
  }
  close(): void {
    clearInterval(this.timer);
    clearInterval(this.retention);
    this.timer = undefined;
    this.retention = undefined;
    for (const stream of [...this.streams]) stream.close();
  }
}
