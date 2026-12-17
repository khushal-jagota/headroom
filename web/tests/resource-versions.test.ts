import { QueryClient, QueryObserver } from '@tanstack/svelte-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createResourceCoordinator } from '../src/lib/resourceVersions/coordinator';
import { resourceQuery } from '../src/lib/resourceVersions/query';
import { boundInactiveQueries } from '../src/lib/resourceVersions/cache';
import { queries } from '../src/lib/queryCatalogue';
import { UsageDay } from '../src/lib/usage/contracts';

const clients: QueryClient[] = [];
function client() {
  const result = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(result); return result;
}
afterEach(() => { clients.forEach(item => item.clear()); clients.length = 0; vi.unstubAllGlobals(); vi.useRealTimers(); });

function response(body: unknown) { return new Response(JSON.stringify(body)); }
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

describe('resource version reconciliation', () => {
  it('reads only changed bodies, retains legacy fallback, and reconciles a server epoch reset', async () => {
    const qc = client();
    let epoch = 'one'; let a = '1'; let b = '1';
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      const url = new URL(input, 'http://panels'); calls.push(url.pathname + ':' + (url.searchParams.get('key') ?? ''));
      if (url.pathname === '/api/resource-versions') return response({ epoch, resources:
        JSON.parse(url.searchParams.get('keys')!).map((key: string) => ({ key, revision: key === '/api/a' ? a : b })) });
      if (url.pathname === '/api/resource-body') {
        const key = url.searchParams.get('key'); return response({ epoch, key, revision: key === '/api/a' ? a : b, body: { value: key === '/api/a' ? a : b } });
      }
      return response({ legacy: true });
    }));
    const observers = [new QueryObserver(qc, resourceQuery(['a'], '/api/a', true)),
      new QueryObserver(qc, resourceQuery(['b'], '/api/b', true)),
      new QueryObserver(qc, resourceQuery(['legacy'], '/api/legacy'))];
    const unsubscribes = observers.map(observer => observer.subscribe(() => {}));
    await Promise.all(observers.map(observer => observer.refetch())); calls.length = 0;
    const coordinator = createResourceCoordinator(qc);
    await coordinator.refresh();
    expect(calls).toEqual(['/api/resource-versions:', '/api/legacy:']);
    calls.length = 0; a = '2'; await coordinator.refresh();
    expect(calls).toEqual(['/api/resource-versions:', '/api/resource-body:/api/a', '/api/legacy:']);
    expect(observers[0].getCurrentResult().data).toEqual({ value: '2' });
    calls.length = 0; epoch = 'two'; await coordinator.refresh();
    expect(calls.filter(call => call.startsWith('/api/resource-body'))).toHaveLength(2);
    unsubscribes.forEach(stop => stop()); coordinator.stop();
  });

  // Risk: a read that failed while the connection was down kept its error after the return,
  // because the revision had not changed. Lost connection Ticket, fault 3.
  it('reads a body again after its last read failed, even when the revision is unchanged', async () => {
    const qc = client();
    let reachable = true;
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      const url = new URL(input, 'http://panels'); calls.push(url.pathname);
      if (!reachable) throw new TypeError('Failed to fetch');
      if (url.pathname === '/api/resource-versions') return response({ epoch: 'one', resources: [{ key: '/api/a', revision: '1' }] });
      return response({ epoch: 'one', key: '/api/a', revision: '1', body: { value: '1' } });
    }));
    const observer = new QueryObserver(qc, resourceQuery(['a'], '/api/a', true));
    const stop = observer.subscribe(() => {});
    await observer.refetch();
    reachable = false; await observer.refetch();
    expect(observer.getCurrentResult().isError).toBe(true);
    reachable = true; calls.length = 0;
    const coordinator = createResourceCoordinator(qc);
    await coordinator.refresh();
    await vi.waitFor(() => expect(observer.getCurrentResult().isError).toBe(false));
    expect(calls).toEqual(['/api/resource-versions', '/api/resource-body']);
    stop(); coordinator.stop();
  });

  it('leaves a recorded usage scan alone while legacy queries still follow changes', async () => {
    const qc = client(); const initial = deferred<Response>();
    let summaryReads = 0; let legacyReads = 0; let aborted = false;
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
      if (input.startsWith('/api/conversation/usage/summary')) {
        summaryReads++;
        init?.signal?.addEventListener('abort', () => { aborted = true; });
        return initial.promise;
      }
      legacyReads++; return response({ legacy: true });
    }));
    const options = queries.recordedUsage({ sinceDay: UsageDay.make('2026-11-07'),
      untilDay: UsageDay.make('2026-11-13'), timeZone: 'UTC', resolution: 'day' });
    const usage = new QueryObserver(qc, options);
    const legacy = new QueryObserver(qc, resourceQuery(['legacy'], '/api/legacy'));
    const stops = [usage.subscribe(() => {}), legacy.subscribe(() => {})];
    await legacy.refetch(); legacyReads = 0;
    const coordinator = createResourceCoordinator(qc);
    for (let i = 0; i < 3; i++) await coordinator.refresh();
    expect(summaryReads).toBe(1);
    expect(aborted).toBe(false);
    expect(legacyReads).toBe(3);
    initial.resolve(response({ buckets: [] }));
    await vi.waitFor(() => expect(usage.getCurrentResult().isSuccess).toBe(true));
    await coordinator.refresh();
    qc.getQueryCache().onFocus(); qc.getQueryCache().onOnline();
    await Promise.resolve();
    expect(summaryReads).toBe(1);
    expect(usage.getCurrentResult().data).toEqual({ buckets: [] });
    stops.forEach(stop => stop()); coordinator.stop();
  });

  it('refreshes a usage window once before its observer selects the fresh result', async () => {
    const qc = client(); let reads = 0;
    qc.setDefaultOptions({ queries: { retry: 1, retryDelay: 0 } });
    vi.stubGlobal('fetch', vi.fn(async () => response({ reads: ++reads })));
    const input = { sinceDay: UsageDay.make('2026-11-07'),
      untilDay: UsageDay.make('2026-11-13'), timeZone: 'UTC', resolution: 'day' as const };
    const observer = new QueryObserver(qc, queries.recordedUsage(input));
    const stop = observer.subscribe(() => {});
    await vi.waitFor(() => expect(observer.getCurrentResult().isSuccess).toBe(true));
    const next = queries.recordedUsage({ ...input, untilDay: UsageDay.make('2026-11-14') });
    await qc.fetchQuery({ ...next, staleTime: 0 });
    observer.setOptions(next);
    await Promise.resolve();
    expect(reads).toBe(2);
    await qc.fetchQuery({ ...next, staleTime: 0 });
    expect(reads).toBe(3);
    let failedReads = 0;
    vi.stubGlobal('fetch', vi.fn(async () => { failedReads++; throw new Error('scan failed'); }));
    await expect(qc.fetchQuery({ ...next, staleTime: 0 })).rejects.toThrow('network error');
    expect(failedReads).toBe(1);
    stop();
  });

  it('bounds bursts to one pending probe and stops obsolete callbacks', async () => {
    const qc = client(); const pending = deferred<Response>(); let probes = 0; let reads = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      const url = new URL(input, 'http://panels');
      if (url.pathname === '/api/resource-versions') {
        probes++; if (probes === 1) return pending.promise;
        return response({ epoch: 'e', resources: [{ key: '/api/a', revision: '1' }] });
      }
      reads++; return response({ epoch: 'e', key: '/api/a', revision: '1', body: 1 });
    }));
    const observer = new QueryObserver(qc, resourceQuery(['a'], '/api/a', true));
    const stop = observer.subscribe(() => {}); await observer.refetch();
    const coordinator = createResourceCoordinator(qc); const round = coordinator.refresh();
    await Promise.resolve();
    for (let i = 0; i < 100; i++) void coordinator.refresh();
    pending.resolve(response({ epoch: 'e', resources: [{ key: '/api/a', revision: '1' }] }));
    await round; expect(probes).toBe(2); expect(reads).toBe(1);
    const held = deferred<Response>();
    vi.stubGlobal('fetch', vi.fn(() => held.promise));
    const obsolete = coordinator.refresh(); await Promise.resolve(); coordinator.stop();
    held.resolve(response({ epoch: 'e', resources: [{ key: '/api/a', revision: '2' }] }));
    await obsolete; expect(reads).toBe(1); expect(observer.getCurrentResult().data).toBe(1); stop();
  });

  it('cancels an initial older read when a probe already observes a newer source', async () => {
    const qc = client(); const initial = deferred<Response>(); let reads = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      if (input.startsWith('/api/resource-versions')) {
        return response({ epoch: 'e', resources: [{ key: '/api/a', revision: '2' }] });
      }
      reads++;
      if (reads === 1) return initial.promise;
      return response({ epoch: 'e', key: '/api/a', revision: '2', body: 'new' });
    }));
    const observer = new QueryObserver(qc, resourceQuery<string>(['a'], '/api/a', true));
    const stop = observer.subscribe(() => {});
    const coordinator = createResourceCoordinator(qc);
    await coordinator.refresh();
    expect(observer.getCurrentResult().data).toBe('new');
    initial.resolve(response({ epoch: 'e', key: '/api/a', revision: '1', body: 'old' }));
    await initial.promise; await Promise.resolve();
    expect(qc.getQueryData(['a'])).toMatchObject({ body: 'new', revision: '2' });
    expect(reads).toBe(2);
    stop(); coordinator.stop();
  });

  // Risk: a round waited for each body that it read, so one body with no answer stopped
  // every later round, and live updates stopped for the whole page.
  it('keeps other bodies current while one body never answers, and reads that body once', async () => {
    const qc = client(); const stuck = deferred<Response>(); let a = '1'; let b = '1'; let readsOfA = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      const url = new URL(input, 'http://panels');
      if (url.pathname === '/api/resource-versions') return response({ epoch: 'e', resources: [
        { key: '/api/a', revision: a }, { key: '/api/b', revision: b }] });
      const key = url.searchParams.get('key');
      if (key === '/api/b') return response({ epoch: 'e', key, revision: b, body: b });
      readsOfA++;
      if (readsOfA === 2) return stuck.promise;
      return response({ epoch: 'e', key, revision: a, body: a });
    }));
    const first = new QueryObserver(qc, resourceQuery<string>(['a'], '/api/a', true));
    const second = new QueryObserver(qc, resourceQuery<string>(['b'], '/api/b', true));
    const stops = [first.subscribe(() => {}), second.subscribe(() => {})];
    await Promise.all([first.refetch(), second.refetch()]);
    const coordinator = createResourceCoordinator(qc);
    a = '2'; void coordinator.refresh();
    await vi.waitFor(() => expect(readsOfA).toBe(2));
    a = '3'; b = '2'; void coordinator.refresh();
    await vi.waitFor(() => expect(second.getCurrentResult().data).toBe('2'));
    // The later round left the read in flight alone.
    expect(readsOfA).toBe(2);
    // That read lands with a body older than the later round saw, so one more read follows.
    stuck.resolve(response({ epoch: 'e', key: '/api/a', revision: '2', body: '2' }));
    await vi.waitFor(() => expect(first.getCurrentResult().data).toBe('3'));
    expect(readsOfA).toBe(3);
    stops.forEach(stop => stop()); coordinator.stop();
  });

  // Risk: a read that a round left in flight is read once more when it lands. If that
  // follow-up could start a round, three bodies with no revision would read without end.
  it('reads each body at most once more after a round found it in flight', async () => {
    // A loop of reads fails here rather than running on.
    vi.useFakeTimers({ loopLimit: 100 });
    const qc = client(); let reads = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      reads++;
      await new Promise(done => setTimeout(done, 5 + 5 * Number(input.at(-1))));
      return response({ legacy: true });
    }));
    const observers = [1, 2, 3].map(n => new QueryObserver(qc, resourceQuery(['legacy', n], `/api/legacy/${n}`)));
    const stops = observers.map(observer => observer.subscribe(() => {}));
    const first = Promise.all(observers.map(observer => observer.refetch()));
    await vi.runAllTimersAsync(); await first;
    const coordinator = createResourceCoordinator(qc);
    void coordinator.refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(reads).toBe(6);
    // A second round arrives while all three reads are in flight.
    const second = coordinator.refresh();
    await vi.runAllTimersAsync(); await second;
    expect(reads).toBe(9);
    // Every timer a further read could wait on has run: there is none, and no tenth read.
    await vi.runAllTimersAsync();
    expect(vi.getTimerCount()).toBe(0);
    expect(reads).toBe(9);
    stops.forEach(stop => stop()); coordinator.stop();
  });

  it('never promotes a probe version onto an older body admitted during the request', async () => {
    const qc = client(); const probe = deferred<Response>(); let revision = '1';
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      if (input.startsWith('/api/resource-versions')) return probe.promise;
      return response({ epoch: 'e', key: '/api/a', revision, body: revision });
    }));
    const observer = new QueryObserver(qc, resourceQuery<string>(['a'], '/api/a', true));
    const stop = observer.subscribe(() => {}); await observer.refetch();
    const coordinator = createResourceCoordinator(qc); const round = coordinator.refresh();
    await Promise.resolve(); revision = '2';
    probe.resolve(response({ epoch: 'e', resources: [{ key: '/api/a', revision: '2' }] }));
    await round;
    expect(observer.getCurrentResult().data).toBe('2');
    expect(qc.getQueryData(['a'])).toMatchObject({ body: '2', revision: '2' });
    stop(); coordinator.stop();
  });
});

it('evicts inactive decoded bodies by both count and bytes without evicting active data or drafts', async () => {
  const qc = client(); const unsubscribe = boundInactiveQueries(qc, { entries: 2, bytes: 10 });
  const add = async (key: string, size: number) => {
    const observer = new QueryObserver(qc, { queryKey: [key], meta: { resourceBody: true },
      queryFn: async () => ({ body: key, decodedBytes: size }) });
    const stop = observer.subscribe(() => {}); await observer.refetch(); return stop;
  };
  qc.setQueryData(['draft'], 'unsent');
  const active = await add('active', 100);
  (await add('old', 4))(); (await add('new', 4))(); (await add('newest', 4))();
  expect(qc.getQueryData(['old'])).toBeUndefined();
  expect(qc.getQueryData(['new'])).toBeDefined();
  expect(qc.getQueryData(['active'])).toBeDefined();
  (await add('oversized', 11))();
  expect(qc.getQueryData(['oversized'])).toBeUndefined();
  active(); expect(qc.getQueryData(['active'])).toBeUndefined();
  expect(qc.getQueryData(['draft'])).toBe('unsent'); unsubscribe();
});

describe('one read per click', () => {
  // Distinct risk: the shared mount rule either sends a read again for each part of a screen
  // that shows it, or stops a screen that opens from reading at all.
  it('reads on the first mount and not again when a second part of the screen mounts it', async () => {
    const { queryClient } = await import('../src/lib/queryClient');
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string) => { calls.push(new URL(input, 'http://panels').pathname); return response({ n: calls.length }); }));
    const first = new QueryObserver(queryClient, resourceQuery(['mount-rule'], '/api/mount-rule'));
    const stopFirst = first.subscribe(() => {});
    await vi.waitFor(() => expect(first.getCurrentResult().data).toEqual({ n: 1 }));
    const second = new QueryObserver(queryClient, resourceQuery(['mount-rule'], '/api/mount-rule'));
    const stopSecond = second.subscribe(() => {});
    await Promise.resolve();
    expect(calls).toEqual(['/api/mount-rule']);
    stopFirst(); stopSecond();
    // Nothing shows it now, so the next screen that opens it reads it again.
    const third = new QueryObserver(queryClient, resourceQuery(['mount-rule'], '/api/mount-rule'));
    const stopThird = third.subscribe(() => {});
    await vi.waitFor(() => expect(third.getCurrentResult().data).toEqual({ n: 2 }));
    expect(calls).toEqual(['/api/mount-rule', '/api/mount-rule']);
    stopThird(); queryClient.clear();
  });
});
