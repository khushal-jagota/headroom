/**
 * A message that goes into a conversation moves the thread once.
 *
 * The risk is a frame in which the page gets shorter and the history slides down before the
 * new message gets its own room at the top. Only real layout in a browser shows it, and the
 * server must answer the send for the message to change from sending to sent. The test
 * samples the thread after layout across one send, with the server's answer held
 * back and not held back, and reuses the Ticket conversation of the signal host.
 *
 * A send from the docked composer also opens the pane, which grows from the dock to the full
 * height in about 250 ms. The placement of the message must wait for that open, or its
 * target comes from a thread that is still small, and the message rides down with the pane
 * and then jumps up. Only real layout and the real dock animation show this.
 */
import { keepHttpRequests } from './support/live_socket.ts';
import { writeFileSync } from 'node:fs';
import type { Locator, Page } from '@playwright/test';
import { bindConversation, captureSuccess, expect, openPage, settleAnimations, test, WAIT_MS } from './support/fixtures.ts';
import { chooseLens, createTicketConversation, openConversationLayer, post } from './support/conversation.ts';

/** How far the thread stands above its end. */
function belowTheView(page: Page): Promise<number> {
  return page.evaluate(() => {
    const thread = document.querySelector('[data-conversation-thread]') as HTMLElement;
    return thread.scrollHeight - thread.clientHeight - thread.scrollTop;
  });
}

/**
 * Wait until the thread holds `replies` answers, no turn runs, and the thread has come to its
 * end. A send starts from there, as one after a finished turn does.
 */
async function settledHistory(page: Page, replies: number): Promise<void> {
  await expect(page.locator('[data-conversation-row="agent_message"]')).toHaveCount(replies, { timeout: WAIT_MS });
  await expect(page.locator('[data-conversation-stop]')).toHaveCount(0, { timeout: WAIT_MS });
  await expect.poll(() => belowTheView(page), { timeout: WAIT_MS }).toBeLessThanOrEqual(1);
  await settleAnimations(page);
}

/** Wait for the frame reader started on the page to reach the end of its window. */
async function framesRead(page: Page): Promise<void> {
  await page.evaluate(() => (window as any).__framesDone);
}

type Frame = { time: number; count: number; lastTop: number; beforeLastTop: number; composerHeight: number };

test('a sent message moves the thread once (390 px, slow answer)', async ({ signalServer, newContext }, testInfo) => {
  const width = 390;
  const answerAfterMs = 600;
  const context = await newContext({ viewport: { width, height: 800 } });
  await keepHttpRequests(context);
  const id = `send-motion-${width}`;
  const ticket = await createTicketConversation(signalServer, { conversationId: id, title: 'Send motion' });
  const page = await openPage(context, signalServer, `#/workspace/${ticket}`, `[data-screen="ticket"][data-ticket-id="${ticket}"]`);
  await openConversationLayer(page);
  const field = page.locator('[data-conversation-input]');
  const send = async (text: string) => { await field.click(); await field.fill(text); await page.keyboard.press('Enter'); };
  for (let turn = 1; turn <= 5; turn++) {
    await send(`History message number ${turn}`);
    await post(signalServer, `/api/test/signals/${id}/message`, { kind: 'ticket', id: ticket, label: 'Send motion', text: `Reply number ${turn}. `.repeat(8) });
    await post(signalServer, `/api/test/signals/${id}/finish`);
    // The last send leaves its answer room under it. The next send must start from there.
    await settledHistory(page, turn);
  }
  await page.route('**/conversation/send', async (route) => { await new Promise((done) => setTimeout(done, answerAfterMs)); await route.continue(); });
  await field.click();
  await field.fill('Okay, I will do that.');
  // Let the draft finish resizing the composer before measuring the send itself.
  await settleAnimations(page);
  await page.evaluate(() => new Promise<void>((ready) => {
    const thread = document.querySelector('[data-conversation-thread]') as HTMLElement;
    const composer = document.querySelector('[data-conversation-composer]') as HTMLElement;
    const frames: Frame[] = [];
    (window as any).__frames = frames;
    const start = performance.now();
    const top = (element: Element | undefined) => (element ? element.getBoundingClientRect().top - thread.getBoundingClientRect().top : NaN);
    const capture = (time: number) => {
      const prompts = [...thread.querySelectorAll('[data-conversation-row="prompt"], [data-conversation-outgoing]')];
      frames.push({ time, count: prompts.length, lastTop: top(prompts.at(-1)), beforeLastTop: top(prompts.at(-2)), composerHeight: composer.getBoundingClientRect().height });
      if (frames.length === 1) ready();
    };
    // The viewport restores the scroll position after resize, before the frame appears.
    // Give the read priority so a busy frame does not delay it past the start of the slide.
    const { scheduler } = window as typeof window & {
      scheduler: { postTask: (callback: () => void, options: { priority: 'user-blocking' }) => Promise<void> };
    };
    let finished = () => {};
    (window as any).__framesDone = new Promise<void>((done) => { finished = done; });
    let latestFrame = 0;
    const read = (frameTime: number) => {
      latestFrame = frameTime;
      const last = frameTime - start >= 2500;
      if (!last) requestAnimationFrame(read);
      void scheduler.postTask(() => {
        if (latestFrame === frameTime) capture(frameTime);
        if (last) finished();
      }, { priority: 'user-blocking' });
    };
    requestAnimationFrame(read);
  }));
  await page.keyboard.press('Enter');
  await framesRead(page);
  const { frames: all, responseEnd } = await page.evaluate(() => {
    const send = performance.getEntriesByType('resource')
      .filter((entry) => entry.name.endsWith('/conversation/send')).at(-1) as PerformanceResourceTiming | undefined;
    return { frames: (window as any).__frames as Frame[], responseEnd: send?.responseEnd };
  });
  const trace = testInfo.outputPath('frames.json');
  writeFileSync(trace, JSON.stringify({ responseEnd, frames: all }));
  await testInfo.attach('frames.json', { path: trace, contentType: 'application/json' });
  // From the last frame before the new message was drawn, follow the message that was last then.
  const drawn = all.findIndex((frame) => frame.count > all[0].count);
  expect(drawn).toBeGreaterThan(0);
  const frames = all.slice(drawn - 1).map((frame) => ({
    time: frame.time,
    previousTop: frame.count > all[0].count ? frame.beforeLastTop : frame.lastTop,
    sentTop: frame.count > all[0].count ? frame.lastTop : NaN,
  }));
  expect(frames.length).toBeGreaterThan(10);
  // The first sample with the new row can already include part of the slide.
  // Cap the allowance at a quarter of the slide so a long gap cannot hide a jump.
  const [beforeSend, firstSent] = frames;
  const slideDistance = beforeSend.previousTop - frames.at(-1)!.previousTop;
  const elapsed = firstSent.time - beforeSend.time;
  const onsetAllowance = 5 + Math.max(0, slideDistance) * Math.min(elapsed / 240, 0.25);
  expect(Math.abs(firstSent.previousTop - beforeSend.previousTop), 'history movement at send onset').toBeLessThan(onsetAllowance);
  // No frame puts the history, or the sent message, lower than the frame before.
  for (let index = 1; index < frames.length; index++) {
    expect(frames[index].previousTop, `history at frame ${index}`).toBeLessThanOrEqual(frames[index - 1].previousTop + 1);
    if (index > 1) expect(frames[index].sentTop, `sent message at frame ${index}`).toBeLessThanOrEqual(frames[index - 1].sentTop + 1);
  }
  // It ends with the sent message near the top, as the thread has always placed it.
  expect(frames.at(-1)!.sentTop).toBeLessThanOrEqual(40);
});

type DockedFrame = { time: number; visible: boolean; shown: boolean; top: number; textTop: number; textBottom: number; fromThreadTop: number; paneHeight: number; threadTop: number; threadBottom: number; scrollTop: number };

/**
 * Reads the newest sent message on every frame from now on. `visible` says whether the thread
 * itself is drawn: its pane is not at rest, its transcript is not hidden, and it has height.
 */
async function startReadingFrames(page: Page): Promise<void> {
  await page.evaluate(() => {
    const frames: DockedFrame[] = [];
    (window as any).__dockedFrames = frames;
    const start = performance.now();
    let finished = () => {};
    (window as any).__framesDone = new Promise<void>((done) => { finished = done; });
    // Earlier sends can still carry the outgoing mark, and a taller composer can show one of them.
    const earlier = new Set([...document.querySelectorAll('[data-conversation-outgoing]')].map((element) => element.getAttribute('data-conversation-outgoing')));
    // Read after the frame is painted. In the frame itself, this reader can run before the page's
    // own position write, and then it sees a layout that the page corrects before it draws.
    // A read that comes after the next frame began shows that frame, so it is dropped.
    let latestFrame = 0;
    const read = (frameTime: number) => {
      latestFrame = frameTime;
      const last = frameTime - start >= 3000;
      if (!last) requestAnimationFrame(read);
      setTimeout(() => {
        if (latestFrame === frameTime) capture(frameTime);
        if (last) finished();
      }, 0);
    };
    const capture = (time: number) => {
      const thread = document.querySelector('[data-conversation-thread]') as HTMLElement | null;
      const pane = document.querySelector('[data-conversation-pane]') as HTMLElement | null;
      const region = thread?.closest('.conversation-transcript-region') as HTMLElement | null;
      const sent = [...(thread?.querySelectorAll('[data-conversation-outgoing]') ?? [])].filter((element) => !earlier.has(element.getAttribute('data-conversation-outgoing'))).at(-1);
      const box = sent?.getBoundingClientRect();
      const threadTop = thread?.getBoundingClientRect().top ?? 0;
      const text = sent?.querySelector('.c2-bubble p')?.getBoundingClientRect();
      frames.push({
        time,
        visible: !!thread && !!region && getComputedStyle(region).visibility !== 'hidden' && thread.getClientRects().length > 0 && thread.clientHeight > 0,
        shown: !!box && !!thread && box.top >= thread.getBoundingClientRect().top && box.top < thread.getBoundingClientRect().bottom,
        top: box ? box.top : NaN,
        textTop: text ? text.top : NaN,
        textBottom: text ? text.bottom : NaN,
        fromThreadTop: box ? box.top - threadTop : NaN,
        paneHeight: pane?.getBoundingClientRect().height ?? NaN,
        threadTop, threadBottom: thread?.getBoundingClientRect().bottom ?? NaN, scrollTop: thread?.scrollTop ?? NaN,
      });
    };
    requestAnimationFrame(read);
  });
}

async function readFrames(page: Page, testInfo: any): Promise<DockedFrame[]> {
  await framesRead(page);
  const all: DockedFrame[] = await page.evaluate(() => (window as any).__dockedFrames);
  // Written beside the test's other output, so a run keeps the trace whether it passes or fails.
  writeFileSync(testInfo.outputPath('frames.json'), JSON.stringify(all));
  await testInfo.attach('frames.json', { path: testInfo.outputPath('frames.json'), contentType: 'application/json' });
  return all;
}

/**
 * Sets up a conversation with history, optionally at rest (docked) and with a running turn (steer),
 * reads the sent message on every frame across one send, and returns the frames from the first
 * one that shows it.
 */
async function sendAndReadFrames(
  { signalServer, newContext }: { signalServer: any; newContext: any },
  testInfo: any,
  { name, pane, steer, lines }: { name: string; pane: 'open' | 'docked'; steer: boolean; lines: number }
): Promise<DockedFrame[]> {
  const context = await newContext({ viewport: { width: 1280, height: 800 } });
  const id = `send-motion-${name}`;
  const ticket = await createTicketConversation(signalServer, { conversationId: id, title: 'Send motion docked' });
  const page = await openPage(context, signalServer, `#/workspace/${ticket}`, `[data-screen="ticket"][data-ticket-id="${ticket}"]`);
  await openConversationLayer(page);
  const field = page.locator('[data-conversation-input]');
  const send = async (text: string) => { await field.click(); await field.fill(text); await page.keyboard.press('Enter'); };
  for (let turn = 1; turn <= 4; turn++) {
    await send(`History message number ${turn}`);
    await post(signalServer, `/api/test/signals/${id}/message`, { kind: 'ticket', id: ticket, label: 'Send motion docked', text: `Reply number ${turn}. `.repeat(8) });
    await post(signalServer, `/api/test/signals/${id}/finish`);
    await settledHistory(page, turn);
  }
  if (pane === 'docked') {
    // Hold the conversation at rest, so that the send opens the pane.
    await page.locator('[data-conversation-collapse]').click();
    await page.locator('[data-conversation-state="rest"]').waitFor();
    await expect(page.locator('[data-conversation-dock-transition]')).toHaveCount(0, { timeout: WAIT_MS });
    await settleAnimations(page);
  }
  if (steer) {
    await post(signalServer, `/api/test/signals/${id}/start`);
    // The page knows the turn runs once it offers Stop.
    await expect(page.locator('[data-conversation-stop]').first()).toBeAttached({ timeout: WAIT_MS });
    await settleAnimations(page);
  }
  // A draft of several lines is cleared by the send, and the composer shrinks to one line
  // while the message slides. The thread grows by the same height.
  const draft = Array.from({ length: lines }, (_, index) => `Line ${index + 1} of the message I am sending now.`).join('\n');
  if (steer || lines > 1) {
    await field.click();
    await field.fill(steer && lines === 1 ? 'Add this to the running turn.' : draft);
  }
  if (steer) {
    await page.locator('[data-conversation-send-mode-trigger]').click();
    await page.locator('[data-conversation-send-mode-choice="steer"]').click();
    if (pane === 'docked') await expect(page.locator('[data-conversation-state="rest"]')).toBeVisible();
  }
  // The composer grows to the draft's height before the send is read.
  await settleAnimations(page);
  await startReadingFrames(page);
  if (steer) await page.locator('[data-conversation-send]').click();
  else if (lines > 1) await page.keyboard.press('Enter');
  else await send('Okay, I will do that.');
  const all = await readFrames(page, testInfo);
  const first = all.findIndex((frame) => frame.shown);
  expect(first, 'the sent message shows').toBeGreaterThanOrEqual(0);
  const frames = all.slice(first);
  expect(frames.length).toBeGreaterThan(10);
  return frames;
}

function expectOneSlideUp(frames: DockedFrame[]): void {
  // On screen, the message holds near the bottom while the pane opens, then slides up. It never
  // moves down after it first shows, except for the few pixels that the sent message's own top
  // inset adds in the first frame of the slide (4 px measured).
  // The slide runs on the move spring (0.32 s, no bounce), so a slow frame moves it further. A
  // step is judged against the time it covers: at most 1.5 times the spring's top speed, which is
  // the whole distance times ω/e per second, ω = 2π/0.32 s. The longer of the last two frame times
  // counts, because the page's own move and this reader can run in either order within a frame.
  // A slide that jumped in one frame would be many times that speed.
  // While a just-opened thread is too short for the message, the message also goes up with the
  // thread's top edge, which starts faster than the slide. Such a step is no longer than the edge's.
  const slideSpeed = ((frames[0].top - frames.at(-1)!.top) * (2 * Math.PI / 0.32)) / Math.E / 1000;
  for (let index = 1; index < frames.length; index++) {
    expect(frames[index].top, `sent message at frame ${index}`).toBeLessThanOrEqual(frames[index - 1].top + 6);
    if (index < 2) continue;
    const elapsed = Math.max(frames[index].time - frames[index - 1].time, frames[index - 1].time - frames[index - 2].time);
    const edge = frames[index - 1].threadTop - frames[index].threadTop;
    expect(Math.abs(frames[index].top - frames[index - 1].top), `step at frame ${index}`).toBeLessThanOrEqual(Math.max(1.5 * slideSpeed * elapsed, edge + 2));
  }
  // No creep either: the message never ends a frame more than 8 px below where it first showed.
  expect(Math.max(...frames.map((frame) => frame.top)) - frames[0].top, 'lowest point after first showing').toBeLessThanOrEqual(8);
  // The pane opened, and the message ends near the top of the thread.
  expect(Math.max(...frames.map((frame) => frame.paneHeight))).toBeGreaterThan(400);
  expect(frames.at(-1)!.fromThreadTop).toBeLessThanOrEqual(40);
}

test('a send from the docked composer slides up once (steer)', async ({ signalServer, newContext }, testInfo) => {
  expectOneSlideUp(await sendAndReadFrames({ signalServer, newContext }, testInfo, { name: 'docked-steer', pane: 'docked', steer: true, lines: 1 }));
});

/**
 * The Chief page always loads with its conversation at rest, so its thread was never placed.
 * A send from the dock then opens it. The thread must first show at its newest line, with the
 * sent message in view, and nothing may move down after that. Before the fix, the first frame
 * showed the top of the thread and the view slid thousands of pixels down. Only a pane that
 * mounted at rest shows this, which the Ticket cases above never do.
 */
test('a send from a dock that was never opened starts at the newest line', async ({ signalServer, newContext }, testInfo) => {
  const context = await newContext({ viewport: { width: 1280, height: 800 } });
  const conversation = 'send-motion-chief-never-opened';
  await post(signalServer, `/api/test/signals/${conversation}/start`);
  await bindConversation(signalServer, 'agent', 'chief_of_staff', conversation);
  for (let turn = 1; turn <= 10; turn++) {
    if (turn > 1) await post(signalServer, '/api/chief/conversation/send', { sender_label: 'Owner', mode: 'queue', content: [{ piece: 'text', text: `Question ${turn}` }] });
    await post(signalServer, `/api/test/signals/${conversation}/message`, { kind: 'chief', id: 'chief', label: 'Chief of Staff', text: `Reply number ${turn}. `.repeat(120) });
    await post(signalServer, `/api/test/signals/${conversation}/finish`);
  }
  const page = await openPage(context, signalServer, '#/workspace/chief-of-staff', '[data-conversation-state="rest"]');
  // The resting dock has read the conversation: it previews the newest reply.
  await expect(page.locator('[data-conversation-unread-preview]')).toContainText('Reply number 10.', { timeout: WAIT_MS });
  await settleAnimations(page);
  await startReadingFrames(page);
  const field = page.locator('[data-conversation-input]');
  await field.click();
  await field.fill('Okay, I will do that.');
  await page.keyboard.press('Enter');
  const all = await readFrames(page, testInfo);
  const firstVisible = all.findIndex((frame) => frame.visible);
  expect(firstVisible, 'the thread shows').toBeGreaterThanOrEqual(0);
  // The opening thread can be shorter than the message, and then the message's top says nothing
  // about its words. The words must be inside the thread, which clips them, from the first frame on.
  const clipped = all.slice(firstVisible).filter((frame) => !(frame.textTop >= frame.threadTop - 0.5 && frame.textBottom <= frame.threadBottom + 0.5));
  expect(clipped, 'frames that clip the sent words').toEqual([]);
  expectOneSlideUp(all.slice(firstVisible));
});

/**
 * Latest goes to the newest line in one move. Under a send that is still being answered, the
 * thread keeps room for the answer, and Latest drains that room as it arrives. The move reads
 * its destination on every frame, so the room it gives back can neither stop it short nor
 * throw it back. No other browser case clicks Latest.
 */
test('Latest goes down to the newest line in one move, draining the answer room', async ({ signalServer, newContext }, testInfo) => {
  const context = await newContext({ viewport: { width: 1280, height: 800 } });
  const id = 'send-motion-latest';
  await context.addInitScript(id => localStorage.setItem(`panels.conversation.lens.${id}`, 'full'), id);
  const ticket = await createTicketConversation(signalServer, { conversationId: id, title: 'Latest' });
  for (let turn = 1; turn <= 6; turn++) {
    if (turn > 1) await post(signalServer, `/api/tickets/${ticket}/conversation/send`, { sender_label: 'Owner', mode: 'queue', content: [{ piece: 'text', text: `Question ${turn}` }] });
    await post(signalServer, `/api/test/signals/${id}/message`, { kind: 'ticket', id: ticket, label: 'Latest', text: `Reply number ${turn}. `.repeat(60) });
    await post(signalServer, `/api/test/signals/${id}/finish`);
  }
  const page = await openPage(context, signalServer, `#/workspace/${ticket}`, `[data-screen="ticket"][data-ticket-id="${ticket}"]`);
  await openConversationLayer(page);
  await settledHistory(page, 6);
  // A send whose answer has not come leaves room under it.
  const field = page.locator('[data-conversation-input]');
  await field.click();
  await field.fill('One more thing.');
  await page.keyboard.press('Enter');
  // The room is drawn only while it has height.
  const room = () => page.evaluate(() => document.querySelector('[data-conversation-reserved-space]')?.getBoundingClientRect().height ?? 0);
  await expect.poll(room, { timeout: WAIT_MS }).toBeGreaterThan(100);
  // The send has slid into place once it stands at the thread's end, above its room.
  await expect.poll(() => belowTheView(page), { timeout: WAIT_MS }).toBeLessThanOrEqual(1);
  const thread = page.locator('[data-conversation-thread]');
  // A wheel at the limit has no scrollend. Wait for the wheel itself in that case.
  async function navigate(input: number | 'PageUp' | 'Home', event: 'scrollend' | 'wheel' = 'scrollend') {
    if (typeof input === 'number') await thread.hover();
    else await thread.focus();
    await thread.evaluate((element, event) => {
      (window as any).__navigationDone = new Promise<void>(done => element.addEventListener(event, () => done(), { once: true }));
    }, event);
    if (typeof input === 'number') await page.mouse.wheel(0, input);
    else await page.keyboard.press(input);
    await page.evaluate(() => Promise.race([
      (window as any).__navigationDone,
      new Promise((_, fail) => setTimeout(() => fail(new Error('The thread did not settle.')), 5_000)),
    ]));
  }
  const offsetInThread = (row: Locator) => row.evaluate(node =>
    node.getBoundingClientRect().top - node.closest('[data-conversation-thread]')!.getBoundingClientRect().top);

  // The reader can move up while the sent message still has space below it.
  // A shorter window removes more of that space without moving the message.
  await navigate(-120);
  const sent = thread.getByText('One more thing.', { exact: true });
  const held = await offsetInThread(sent);
  const remaining = await room();
  expect(remaining).toBeGreaterThan(80);
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect.poll(room).toBeLessThan(remaining - 60);
  expect(Math.abs(await offsetInThread(sent) - held)).toBeLessThanOrEqual(2);
  await navigate(-2500);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.locator('[data-conversation-jump]').click();
  await page.evaluate(() => {
    const frames: { scrollTop: number; max: number }[] = [];
    (window as any).__latestFrames = frames;
    let finished = () => {};
    (window as any).__framesDone = new Promise<void>((done) => { finished = done; });
    const start = performance.now();
    const read = (time: number) => {
      const thread = document.querySelector('[data-conversation-thread]') as HTMLElement;
      frames.push({ scrollTop: thread.scrollTop, max: thread.scrollHeight - thread.clientHeight });
      if (time - start < 1200) requestAnimationFrame(read);
      else finished();
    };
    requestAnimationFrame(read);
  });
  await framesRead(page);
  const frames: { scrollTop: number; max: number }[] = await page.evaluate(() => (window as any).__latestFrames);
  writeFileSync(testInfo.outputPath('latest-frames.json'), JSON.stringify(frames));
  // Going down only: no frame stands higher than the one before.
  for (let index = 1; index < frames.length; index++)
    expect(frames[index].scrollTop, `frame ${index}`).toBeGreaterThanOrEqual(frames[index - 1].scrollTop - 1);
  // It arrives at the end of the thread, the room is gone, and Latest leaves.
  expect(frames.at(-1)!.max - frames.at(-1)!.scrollTop).toBeLessThanOrEqual(2);
  expect(await room()).toBeLessThanOrEqual(1);
  await expect(page.locator('[data-conversation-jump]')).toHaveCount(0);

  // Latest and a manual return must both follow subsequent output. Only a browser
  // can deliver the extra wheel or End at the limit without a corresponding scroll.
  const atBottom = () => expect.poll(() => belowTheView(page), { timeout: WAIT_MS }).toBeLessThanOrEqual(2);
  const news = (...events: object[]) => post(signalServer, `/api/test/signals/${id}/backend-news`, { events });
  const reply = async (text: string) => {
    await post(signalServer, `/api/test/signals/${id}/message`, { kind: 'ticket', id: ticket, label: 'Latest', text });
    await expect(thread.locator('[data-conversation-to-owner]').last()).toContainText(text, { timeout: WAIT_MS });
    await atBottom();
  };
  await expect(page.locator('[data-conversation-lens-switch]').first()).toHaveAttribute('data-conversation-lens-switch', 'full');
  const live = thread.locator('[data-conversation-row="streaming"]');
  const start = 'I will check the trail map first.';
  await news({ kind: 'AgentMessageDelta', text_delta: start });
  await expect(live).toContainText(start, { timeout: WAIT_MS });
  await atBottom();

  // Hold back only the height of a real live update. Release it as the wheel
  // bubbles past the thread, after input but before Chromium delivers scroll.
  await live.evaluate(row => {
    row.style.maxHeight = `${row.clientHeight}px`;
    row.style.overflow = 'clip';
  });
  const growth = ' The north trail runs past the lake. It continues along the ridge and through the forest to the east.';
  await news({ kind: 'AgentMessageDelta', text_delta: growth });
  await expect(live).toContainText(growth.trim(), { timeout: WAIT_MS });
  await live.evaluate(row => {
    const thread = row.closest<HTMLElement>('[data-conversation-thread]')!;
    const height = thread.scrollHeight;
    const top = thread.scrollTop;
    window.addEventListener('wheel', () => {
      row.style.removeProperty('max-height');
      row.style.removeProperty('overflow');
      const grewBeforeScroll = thread.scrollHeight > height && thread.scrollTop === top;
      thread.addEventListener('scroll', () => {
        thread.dataset.grewBeforeScroll = String(grewBeforeScroll && thread.scrollHeight > height);
      }, { once: true });
    }, { once: true, passive: false });
  });

  let middle = growth;
  for (const [input, text] of [
    ['wheel', ' The first mile follows a narrow path through the pines.'],
    ['PageUp', ' A sign points to the lake at the next turn.'],
    ['Home', ' The ridge offers a clear view of the valley.'],
  ] as const) {
    if (input === 'wheel') {
      await navigate(-650);
      await expect(thread).toHaveAttribute('data-grew-before-scroll', 'true');
    } else {
      await navigate(input);
    }
    await expect(page.locator('[data-conversation-jump]'), input).toBeVisible();
    await expect.poll(() => belowTheView(page), { message: input }).toBeGreaterThan(300);
    if (input === 'Home') await expect.poll(() => thread.evaluate(node => node.scrollTop)).toBe(0);
    const older = await thread.evaluate(element => {
      const top = element.getBoundingClientRect().top;
      const row = [...element.querySelectorAll<HTMLElement>('[data-conversation-view-key]')]
        .find(node => node.getBoundingClientRect().bottom > top + 32)!;
      return { key: row.dataset.conversationViewKey, offset: row.getBoundingClientRect().top - top };
    });
    middle += text;
    await news({ kind: 'AgentMessageDelta', text_delta: text });
    await expect(live).toContainText(text.trim(), { timeout: WAIT_MS });
    await settleAnimations(page);
    const offset = await offsetInThread(thread.locator(`[data-conversation-view-key="${older.key}"]`));
    expect(Math.abs(offset - older.offset), input).toBeLessThanOrEqual(2);
    if (input === 'wheel') await captureSuccess(page, 'latest-older.png');
    await navigate(10000);
    await atBottom();
  }
  await navigate(120, 'wheel');
  const end = ' The trail passes a small pond before the first turn. A wooden sign points north at the fork. '
    + 'Beyond the sign, the path follows a stone wall up the hill. The lookout offers a view across the valley. '
    + 'From the lookout, the path drops to a stream and crosses a wooden bridge. The trail ends here.';
  await news({ kind: 'AgentMessageDelta', text_delta: end });
  await expect(live).toContainText('The trail ends here.', { timeout: WAIT_MS });
  await atBottom();
  await captureSuccess(page, 'latest-wheel.png');

  await thread.press('End');
  await news(
    { kind: 'AgentMessageCompleted', text: start + middle + end },
    { kind: 'tool_call_started', tool_call_id: 'trail-map', title: 'Read trail map', tool_kind: 'read', detail: 'map.txt' },
    { kind: 'tool_call_finished', tool_call_id: 'trail-map', tool_call_status: 'completed', detail: 'Trail map checked.' },
  );
  await expect(thread.locator('[data-conversation-tool="trail-map"]')).toBeVisible({ timeout: WAIT_MS });
  await atBottom();
  await reply('The north trail is open. The bridge is the last crossing.');
  await captureSuccess(page, 'latest-full.png');

  await chooseLens(page, 'focus');
  await expect(thread.locator('[data-conversation-tool="trail-map"]')).toHaveCount(0);
  await atBottom();
  await navigate(-650);
  await navigate(2500);
  await atBottom();
  await thread.press('End');
  await reply('The south trail is shorter. It starts at the same bridge.');
  await captureSuccess(page, 'latest-focus.png');
});

/**
 * A message taller than the thread has no answer room under it from the start. On a phone the
 * thread slid to the message's top and then snapped back to the newest line in one frame, and it
 * jumped again when the message changed from sending to sent. The message must settle once, with
 * its top at the top, and stay there until its answer shows. Only a message taller than the
 * thread has no room, so the shorter sends above cannot show this.
 */
test('a message taller than the thread settles once at its top (390 px)', async ({ signalServer, newContext }, testInfo) => {
  const context = await newContext({ viewport: { width: 390, height: 844 } });
  await keepHttpRequests(context);
  const id = 'send-motion-tall';
  const ticket = await createTicketConversation(signalServer, { conversationId: id, title: 'Tall send' });
  const page = await openPage(context, signalServer, `#/workspace/${ticket}`, `[data-screen="ticket"][data-ticket-id="${ticket}"]`);
  await openConversationLayer(page);
  const field = page.locator('[data-conversation-input]');
  for (let turn = 1; turn <= 3; turn++) {
    await field.click(); await field.fill(`History message number ${turn}`); await page.keyboard.press('Enter');
    await post(signalServer, `/api/test/signals/${id}/message`, { kind: 'ticket', id: ticket, label: 'Tall send', text: `Reply number ${turn}. `.repeat(30) });
    await post(signalServer, `/api/test/signals/${id}/finish`);
    await settledHistory(page, turn);
  }
  const marker = 'Tall message first line';
  await field.click();
  await field.fill([marker, ...Array.from({ length: 14 }, (_, index) => `Line ${index + 2} of a long message that wraps on a narrow screen and keeps going.`)].join('\n'));
  // The composer grows to the draft's height before the send is read.
  await settleAnimations(page);
  // The server takes the send 3 s late, so "Sending…" shows, then the status changes.
  await page.route('**/conversation/send', async (route) => { await new Promise((done) => setTimeout(done, 3000)); await route.continue(); });
  await page.evaluate((marker) => {
    const frames: { time: number; top: number; height: number; threadHeight: number; sending: boolean }[] = [];
    (window as any).__tallFrames = frames;
    let finished = () => {};
    (window as any).__framesDone = new Promise<void>((done) => { finished = done; });
    const start = performance.now();
    let latestFrame = 0;
    const read = (frameTime: number) => {
      latestFrame = frameTime;
      const last = frameTime - start >= 4800;
      if (!last) requestAnimationFrame(read);
      setTimeout(() => {
        if (latestFrame === frameTime) capture(frameTime);
        if (last) finished();
      }, 0);
    };
    // The message is found by its words, so it is followed from the local bubble to the transcript row.
    const capture = (time: number) => {
      const thread = document.querySelector('[data-conversation-thread]') as HTMLElement;
      const message = [...thread.querySelectorAll('[data-conversation-outgoing], [data-conversation-row="prompt"]')].filter((element) => (element.textContent ?? '').includes(marker)).at(-1);
      if (!message) return;
      const box = message.getBoundingClientRect();
      frames.push({ time: time - start, top: box.top - thread.getBoundingClientRect().top, height: box.height, threadHeight: thread.clientHeight, sending: message.getAttribute('data-conversation-sending') === 'true' });
    };
    requestAnimationFrame(read);
  }, marker);
  await page.keyboard.press('Enter');
  await framesRead(page);
  const frames: { time: number; top: number; height: number; threadHeight: number; sending: boolean }[] = await page.evaluate(() => (window as any).__tallFrames);
  writeFileSync(testInfo.outputPath('frames.json'), JSON.stringify(frames));
  await testInfo.attach('frames.json', { path: testInfo.outputPath('frames.json'), contentType: 'application/json' });
  expect(frames.length).toBeGreaterThan(10);
  expect(frames[0].height, 'the message is taller than the thread').toBeGreaterThan(frames[0].threadHeight);
  expect(frames.some((frame) => frame.sending) && !frames.at(-1)!.sending, 'the status changed while it was read').toBe(true);
  // Once its top reaches the top of the thread, it stays there: no frame snaps it back.
  const arrived = frames.findIndex((frame) => frame.top >= 0 && frame.top <= 40);
  expect(arrived, 'the message top reaches the top of the thread').toBeGreaterThan(0);
  for (let index = arrived + 1; index < frames.length; index++) {
    expect(frames[index].top, `message top at ${Math.round(frames[index].time)} ms`).toBeGreaterThanOrEqual(0);
    expect(frames[index].top, `message top at ${Math.round(frames[index].time)} ms`).toBeLessThanOrEqual(40);
  }
  // The slide has long ended when the status changes 3 s later, and the change does not move it.
  const changed = frames.findIndex((frame, index) => index > 0 && frames[index - 1].sending && !frame.sending);
  expect(changed, 'the status changes after the message settled').toBeGreaterThan(arrived);
  for (let index = changed; index < frames.length; index++) {
    expect(Math.abs(frames[index].top - frames[changed - 1].top), `message top at ${Math.round(frames[index].time)} ms`).toBeLessThanOrEqual(2);
  }
  // The answer, once it shows under the message, takes the thread to the newest line.
  await post(signalServer, `/api/test/signals/${id}/message`, { kind: 'ticket', id: ticket, label: 'Tall send', text: 'The answer to the tall message. '.repeat(30) });
  await post(signalServer, `/api/test/signals/${id}/finish`);
  await expect.poll(() => page.evaluate(() => {
    const thread = document.querySelector('[data-conversation-thread]') as HTMLElement;
    return thread.scrollHeight - thread.clientHeight - thread.scrollTop;
  }), { timeout: WAIT_MS }).toBeLessThanOrEqual(2);
});
