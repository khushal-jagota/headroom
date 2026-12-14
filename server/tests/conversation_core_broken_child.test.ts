/** A local child that ends its turn broken is retired before any later prompt reaches a child.
 * Core unit: the real record and the shared scripted process, through the core fixture.
 */
import { afterEach, expect, test, vi } from 'vitest';
import { performance } from 'node:perf_hooks';
import { conversation_attention } from '../notifications/attention.ts';
import { setup } from './conversation_core_fixture.ts';
import { PromptDeliveryQueued, PromptDeliveryStarted } from '../conversation/contracts.ts';
import { text_message_content } from '../conversation/message_content.ts';
import {
  SessionLoadFailed,
  VendorSessionCursorRebound,
  TurnEnded,
} from '../conversation/backends/contracts.ts';
import { Deferred } from '../core/deferred.ts';
import { SHUTDOWN_GRACE_SECONDS } from '../lifecycle/configuration.ts';

afterEach(() => {
  vi.restoreAllMocks();
});

// Risk: a send in the window between the quarantine and the end of the stop is refused, or
// reaches a second child before the first is stopped.
// Gap: nothing ended a child at turn end before rule 4.
test('a send while a broken child stops is held and starts exactly one new child', async () => {
  const f = setup();
  await f.start();
  expect(await f.send('one', 'first')).toBeInstanceOf(PromptDeliveryStarted);
  const broken = f.children[0];
  const stop_entered = new Deferred<void>();
  const stop_release = new Deferred<void>();
  const native_stop = broken.stop.bind(broken);
  const stop = vi.spyOn(broken, 'stop').mockImplementation(async () => {
    stop_entered.resolve();
    await stop_release.promise;
    await native_stop();
  });
  await broken.emit(new TurnEnded({ ending: 'failed', child_disposition: 'broken' }));
  await broken.flush_events();
  await stop_entered.promise;
  const state = f.core.conversations.get('core')!;
  expect(state.child_is_quarantined).toBe(true);
  expect(state.phase).toBe('idle');
  expect(await f.send('two', 'second')).toBeInstanceOf(PromptDeliveryQueued);
  expect(f.children).toHaveLength(1);
  stop_release.resolve();
  await f.core.wait_until_quiescent();
  expect(stop).toHaveBeenCalledOnce();
  expect(f.children).toHaveLength(2);
  expect((await f.children[1].inspect()).delivered_text).toEqual(['two']);
  expect(state.child).toBe(f.children[1]);
  expect(state.child_is_quarantined).toBe(false);
  await f.core.shutdown({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
});

// Risk: a failed stop leaves a conversation that can never be used again.
// Gap: the janitor's quarantine recovery was proven only for children it had idled out.
test('a failed stop of a broken child keeps the quarantine until the idle sweep recovers it', async () => {
  const f = setup();
  await f.start();
  await f.send('one', 'first');
  const broken = f.children[0];
  const stop = vi
    .spyOn(broken, 'stop')
    .mockRejectedValueOnce(new Error('the broken child did not stop'));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await broken.emit(new TurnEnded({ ending: 'failed', child_disposition: 'broken' }));
  await broken.flush_events();
  await f.core.wait_until_quiescent();
  const state = f.core.conversations.get('core')!;
  expect(stop).toHaveBeenCalledOnce();
  expect(state.child).toBe(broken);
  expect(state.child_is_quarantined).toBe(true);
  expect(await f.send('two', 'second')).toBeInstanceOf(PromptDeliveryQueued);
  await f.core.wait_until_quiescent();
  expect(f.children).toHaveLength(1);
  await f.core.sweep_idle_children();
  await f.core.wait_until_quiescent();
  expect(stop).toHaveBeenCalledTimes(2);
  expect(f.children).toHaveLength(2);
  expect((await f.children[1].inspect()).delivered_text).toEqual(['two']);
  expect(state.child_is_quarantined).toBe(false);
  await f.core.shutdown({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
});

// Risk: the core ended the turn itself, so a broken ending that follows was ignored and the
// next prompt went to the dead child.
// Gap: both cases above report the broken ending on a turn the child still owns.
test('a child that reports a broken ending after Stop is replaced for the next prompt', async () => {
  const f = setup();
  await f.start();
  expect(await f.send('one', 'first')).toBeInstanceOf(PromptDeliveryStarted);
  const broken = f.children[0];
  const stop = vi.spyOn(broken, 'stop');
  await f.core.interrupt('core');
  await broken.emit(new TurnEnded({ ending: 'failed', child_disposition: 'broken' }));
  await broken.flush_events();
  await f.core.wait_until_quiescent();
  const state = f.core.conversations.get('core')!;
  expect(stop).toHaveBeenCalledOnce();
  expect(state.child).toBeNull();
  expect(await f.send('two', 'second')).toBeInstanceOf(PromptDeliveryStarted);
  expect(f.children).toHaveLength(2);
  expect((await f.children[1].inspect()).delivered_text).toEqual(['two']);
  expect(state.child_is_quarantined).toBe(false);
  await f.core.shutdown({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
});

// A final report can outlive Stop. Both the drain and Send now must wait for one release.
test('Stop holds queued and immediate messages until the original report completes', async () => {
  const f = setup();
  const report = new Deferred<'published'>();
  try {
    await f.start();
    await f.send();
    const child: import('../conversation/backends/contracts.ts').BackendChild = await f.child;
    const cancel = vi
      .spyOn(child, 'cancel_running_turn')
      .mockResolvedValue({ completion: report.promise });
    await f.send('queued', 'second');
    await f.core.interrupt('core');
    expect(
      await f.core.send('core', text_message_content('immediate'), {
        sender_message_id: 'third',
        sender_label: 'Owner',
        mode: 'send_now',
      }),
    ).toBeInstanceOf(PromptDeliveryQueued);
    expect((await f.children[0].inspect()).delivered_text).toHaveLength(1);
    report.resolve('published');
    await vi.waitFor(async () =>
      expect((await f.children[0].inspect()).delivered_text).toHaveLength(2),
    );
    expect((await f.children[0].inspect()).delivered_text[1]).toMatch(/queued[\s\S]*immediate/);
    expect(cancel).toHaveBeenCalledOnce();
    expect(f.children).toHaveLength(1);
  } finally {
    report.resolve('published');
    await f.core.shutdown({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
  }
});

// A successful load proves neither process ownership nor that an external agent stopped.
// Reopen the private record to check that losing the in-memory child cannot release work.
test.each(['match', 'missing', 'mismatch', 'load refused', 'empty history'])(
  'Stop recovery with %s session evidence',
  async (evidence) => {
    const f = setup();
    const instance = f.core.options.backend_registry.require_live('codex');
    Object.assign(instance.capabilities.turns, { requiresCancellationResult: true });
    const create = instance.child_factory;
    const starts: (string | null)[] = [];
    const writes = vi.fn();
    vi.spyOn(instance, 'child_factory').mockImplementation((options) => {
      const child = create(options);
      if (evidence !== 'missing')
        Object.assign(child, {
          process_session_identity:
            starts.length && evidence === 'mismatch' ? 'different workspace' : 'original workspace',
        });
      if (evidence === 'match' || evidence === 'empty history') {
        child.check_resume = async (start, cursor) => {
          expect(start.workspace_folder).toBe('/workspace');
          expect(cursor).toBe('original');
          if (evidence === 'empty history') throw new Error('Saved history is empty.');
        };
      }
      const write = child.write_prompt.bind(child);
      child.write_prompt = (...args) => {
        writes();
        return write(...args);
      };
      const start = child.start.bind(child);
      child.start = async (resolved, options) => {
        await start(resolved, options);
        starts.push(options.vendor_session_cursor);
        if (options.vendor_session_cursor && evidence === 'load refused')
          throw new SessionLoadFailed('Unknown session');
      };
      child.cancel_running_turn = async () => 'unconfirmed' as const;
      return child;
    });
    await f.start();
    await f.send();
    const first = await f.child;
    await first.emit(new VendorSessionCursorRebound({ vendor_session_cursor: 'original' }), null);
    await first.flush_events();
    await f.send('queued', 'second');
    const retired = new Deferred<void>();
    const stop = first.stop.bind(first);
    vi.spyOn(first, 'stop').mockImplementation(async () => {
      await retired.promise;
      await stop();
    });
    try {
      expect(
        await f.core.send('core', text_message_content('immediate'), {
          sender_label: 'Owner',
          sender_message_id: 'third',
          mode: 'send_now',
        }),
      ).toBeInstanceOf(PromptDeliveryQueued);
      expect(starts).toEqual([null]);
      retired.resolve();
      await vi.waitFor(() => expect(f.children).toHaveLength(2));
      await f.core.wait_until_quiescent();
      expect(starts).toEqual(evidence === 'empty history' ? [null] : [null, 'original']);
      expect(
        f.database.read((sql) => conversation_attention(sql, 'core').get('core')?.errored),
      ).toBe(evidence === 'empty history');
      if (evidence === 'empty history')
        expect(f.store.read_events_after('core', 0).at(-1)?.payload).toMatchObject({
          kind: 'turn_ended',
          ending: 'failed',
          error_summary: expect.stringContaining('Saved history is empty.'),
        });
      if (evidence === 'match') {
        expect((await f.children[1].inspect()).delivered_text).toEqual([
          expect.stringMatching(/queued[\s\S]*immediate/),
        ]);
      } else {
        expect(writes).toHaveBeenCalledOnce();
        expect(
          f.core.conversation_state('core')?.held_prompts.map((entry) => entry.sender_message_id),
        ).toEqual(['second', 'third']);
        if (evidence !== 'missing') return;
        await f.core.shutdown({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
        const reopened = setup({ restart_of: f.database });
        try {
          expect(await reopened.send('later', 'fourth')).toMatchObject({ queue_position: 3 });
          await reopened.core.wait_until_quiescent();
          expect(reopened.children).toHaveLength(0);
        } finally {
          await reopened.core.shutdown({
            deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS,
          });
        }
      }
    } finally {
      retired.resolve();
      await f.core.shutdown({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
    }
  },
);
