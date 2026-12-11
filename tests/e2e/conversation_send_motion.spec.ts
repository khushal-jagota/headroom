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
import { writeFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { bindConversation, expect, openPage, test, WAIT_MS } from './support/fixtures.ts';
import { createTicketConversation, openConversationLayer, post } from './support/conversation.ts';

type Frame = { time: number; count: number; lastTop: number; beforeLastTop: number; composerHeight: number };

for (const [name, width, answerAfterMs] of [['desktop', 1280, 0], ['390 px, slow answer', 390, 600]] as const) {
  test(`a sent message moves the thread once (${name})`, async ({ signalServer, newContext }, testInfo) => {
    const context = await newContext({ viewport: { width, height: 800 } });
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
      await page.waitForTimeout(700);
    }
    // The last send leaves its answer room under it. The next send must start from there.
    await page.waitForTimeout(1000);
    if (answerAfterMs > 0) await page.route('**/conversation/send', async (route) => { await new Promise((done) => setTimeout(done, answerAfterMs)); await route.continue(); });
    await field.click();
    await field.fill('Okay, I will do that.');
    // Let the draft finish resizing the composer before measuring the send itself.
    await page.waitForTimeout(600);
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
      let latestFrame = 0;
      const read = (frameTime: number) => {
        latestFrame = frameTime;
        if (frameTime - start < 2500) requestAnimationFrame(read);
        void scheduler.postTask(() => {
          if (latestFrame === frameTime) capture(frameTime);
        }, { priority: 'user-blocking' });
      };
      requestAnimationFrame(read);
    }));
    await page.keyboard.press('Enter');
    await page.waitForTimeout(2800 + answerAfterMs);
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
    // The first sample with the new row can already include part of the 240 ms slide.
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
}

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
    // Earlier sends can still carry the outgoing mark, and a taller composer can show one of them.
    const earlier = new Set([...document.querySelectorAll('[data-conversation-outgoing]')].map((element) => element.getAttribute('data-conversation-outgoing')));
    // Read after the frame is painted. In the frame itself, this reader can run before the page's
    // own position write, and then it sees a layout that the page corrects before it draws.
    // A read that comes after the next frame began shows that frame, so it is dropped.
    let latestFrame = 0;
    const read = (frameTime: number) => {
      latestFrame = frameTime;
      if (frameTime - start < 3000) requestAnimationFrame(read);
      setTimeout(() => { if (latestFrame === frameTime) capture(frameTime); }, 0);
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
    await page.waitForTimeout(700);
  }
  await page.waitForTimeout(1000);
  if (pane === 'docked') {
    // Hold the conversation at rest, so that the send opens the pane.
    await page.locator('[data-conversation-collapse]').click();
    await page.locator('[data-conversation-state="rest"]').waitFor();
    await page.waitForTimeout(800);
  }
  if (steer) {
    await post(signalServer, `/api/test/signals/${id}/start`);
    await page.waitForTimeout(1200);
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
  // The composer takes a moment to grow to the draft's height before the send is read.
  if (lines > 1) await page.waitForTimeout(600);
  await startReadingFrames(page);
  if (steer) await page.locator('[data-conversation-send]').click();
  else if (lines > 1) await page.keyboard.press('Enter');
  else await send('Okay, I will do that.');
  await page.waitForTimeout(3200);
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
  // The slide is a move over 240 ms, so a slow frame moves it further. A step is judged against
  // the time it covers: at most 1.5 times the speed of the whole slide. The longer of the last two
  // frame times counts, because the page's own move and this reader can run in either order within
  // a frame. A slide that jumped in one frame would be many times that speed. (Over 16 runs, the
  // fastest step was 1.02 times the speed of the whole slide, whatever the frame times.)
  // While a just-opened thread is too short for the message, the message also goes up with the
  // thread's top edge, which starts faster than the slide. Such a step is no longer than the edge's.
  const slideSpeed = (frames[0].top - frames.at(-1)!.top) / 240;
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

for (const mode of ['idle', 'steer'] as const) {
  test(`a send from the docked composer slides up once (${mode})`, async ({ signalServer, newContext }, testInfo) => {
    expectOneSlideUp(await sendAndReadFrames({ signalServer, newContext }, testInfo, { name: `docked-${mode}`, pane: 'docked', steer: mode === 'steer', lines: 1 }));
  });
}

/**
 * An 8-line draft makes the composer shrink by about 150 px during the slide. The thread grows
 * by the same height, and the answer room that was sized when the slide started is then too
 * small. Only a draft of several lines does this, so the one-line cases above cannot show it.
 */
for (const [name, pane, steer] of [['open pane', 'open', false], ['open pane, steer', 'open', true], ['docked composer', 'docked', false]] as const) {
  test(`an 8-line send slides up once (${name})`, async ({ signalServer, newContext }, testInfo) => {
    expectOneSlideUp(await sendAndReadFrames({ signalServer, newContext }, testInfo, { name: `lines-${pane}-${steer}`, pane, steer, lines: 8 }));
  });
}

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
  await page.waitForTimeout(1500);
  await startReadingFrames(page);
  const field = page.locator('[data-conversation-input]');
  await field.click();
  await field.fill('Okay, I will do that.');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(3200);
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
 * A send in a conversation that is already open, in the Full lens, on a long thread, right after
 * the conversation was opened again from another page. The owner reported a send in an open
 * conversation that went to the top and came back down. It did not reproduce (30 probed cases,
 * listed in the Ticket's evidence), so this case guards the one open path no other case here
 * takes: a long Full thread placed by an open from another page, with the send right after it.
 */
test('a send right after opening from another page slides up once (Full)', async ({ signalServer, newContext }, testInfo) => {
  const context = await newContext({ viewport: { width: 1280, height: 800 } });
  const long = await createTicketConversation(signalServer, { conversationId: 'send-motion-full-long', title: 'Long Full thread' });
  const other = await createTicketConversation(signalServer, { conversationId: 'send-motion-full-other', title: 'Another page' });
  for (let turn = 1; turn <= 12; turn++) {
    if (turn > 1) await post(signalServer, `/api/tickets/${long}/conversation/send`, { sender_label: 'Owner', mode: 'queue', content: [{ piece: 'text', text: `Question ${turn}` }] });
    await post(signalServer, '/api/test/signals/send-motion-full-long/message', { kind: 'ticket', id: long, label: 'Long Full thread', text: `Reply number ${turn}. `.repeat(80) });
    await post(signalServer, '/api/test/signals/send-motion-full-long/finish');
  }
  await post(signalServer, '/api/test/signals/send-motion-full-other/message', { kind: 'ticket', id: other, label: 'Another page', text: 'A short reply.' });
  await post(signalServer, '/api/test/signals/send-motion-full-other/finish');
  const page = await openPage(context, signalServer, `#/workspace/${long}`, `[data-screen="ticket"][data-ticket-id="${long}"]`);
  await openConversationLayer(page);
  await page.locator('[data-conversation-lens-choice="full"]').click();
  for (const ticket of [other, long]) {
    await page.evaluate((id) => { location.hash = `#/workspace/${id}`; }, ticket);
    await page.waitForSelector(`[data-screen="ticket"][data-ticket-id="${ticket}"]`, { timeout: WAIT_MS });
    if (await page.locator('[data-conversation-state="rest"]').count()) await page.locator('[data-conversation-expand]').click({ timeout: WAIT_MS });
    const choice = ticket === other ? 'focus' : 'full';
    await expect(page.locator(`[data-conversation-lens-choice="${choice}"]`)).toHaveAttribute('aria-pressed', 'true');
    await page.waitForTimeout(1200);
  }
  await startReadingFrames(page);
  const field = page.locator('[data-conversation-input]');
  await field.click();
  await field.fill('Okay, I will do that.');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(3200);
  const all = await readFrames(page, testInfo);
  const first = all.findIndex((frame) => frame.shown);
  expect(first, 'the sent message shows').toBeGreaterThanOrEqual(0);
  expectOneSlideUp(all.slice(first));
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
  const ticket = await createTicketConversation(signalServer, { conversationId: id, title: 'Latest' });
  for (let turn = 1; turn <= 6; turn++) {
    if (turn > 1) await post(signalServer, `/api/tickets/${ticket}/conversation/send`, { sender_label: 'Owner', mode: 'queue', content: [{ piece: 'text', text: `Question ${turn}` }] });
    await post(signalServer, `/api/test/signals/${id}/message`, { kind: 'ticket', id: ticket, label: 'Latest', text: `Reply number ${turn}. `.repeat(60) });
    await post(signalServer, `/api/test/signals/${id}/finish`);
  }
  const page = await openPage(context, signalServer, `#/workspace/${ticket}`, `[data-screen="ticket"][data-ticket-id="${ticket}"]`);
  await openConversationLayer(page);
  await page.waitForTimeout(1000);
  // A send whose answer has not come leaves room under it.
  const field = page.locator('[data-conversation-input]');
  await field.click();
  await field.fill('One more thing.');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(1500);
  // The room is drawn only while it has height.
  const room = () => page.evaluate(() => document.querySelector('[data-conversation-reserved-space]')?.getBoundingClientRect().height ?? 0);
  await expect.poll(room).toBeGreaterThan(100);
  await page.locator('[data-conversation-thread]').hover();
  await page.mouse.wheel(0, -2500);
  await page.waitForTimeout(800);
  await page.locator('[data-conversation-jump]').click();
  await page.evaluate(() => {
    const frames: { scrollTop: number; max: number }[] = [];
    (window as any).__latestFrames = frames;
    const start = performance.now();
    const read = (time: number) => {
      const thread = document.querySelector('[data-conversation-thread]') as HTMLElement;
      frames.push({ scrollTop: thread.scrollTop, max: thread.scrollHeight - thread.clientHeight });
      if (time - start < 1200) requestAnimationFrame(read);
    };
    requestAnimationFrame(read);
  });
  await page.waitForTimeout(1500);
  const frames: { scrollTop: number; max: number }[] = await page.evaluate(() => (window as any).__latestFrames);
  writeFileSync(testInfo.outputPath('latest-frames.json'), JSON.stringify(frames));
  // Going down only: no frame stands higher than the one before.
  for (let index = 1; index < frames.length; index++)
    expect(frames[index].scrollTop, `frame ${index}`).toBeGreaterThanOrEqual(frames[index - 1].scrollTop - 1);
  // It arrives at the end of the thread, the room is gone, and Latest leaves.
  expect(frames.at(-1)!.max - frames.at(-1)!.scrollTop).toBeLessThanOrEqual(2);
  expect(await room()).toBeLessThanOrEqual(1);
  await expect(page.locator('[data-conversation-jump]')).toHaveCount(0);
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
  const id = 'send-motion-tall';
  const ticket = await createTicketConversation(signalServer, { conversationId: id, title: 'Tall send' });
  const page = await openPage(context, signalServer, `#/workspace/${ticket}`, `[data-screen="ticket"][data-ticket-id="${ticket}"]`);
  await openConversationLayer(page);
  const field = page.locator('[data-conversation-input]');
  for (let turn = 1; turn <= 3; turn++) {
    await field.click(); await field.fill(`History message number ${turn}`); await page.keyboard.press('Enter');
    await post(signalServer, `/api/test/signals/${id}/message`, { kind: 'ticket', id: ticket, label: 'Tall send', text: `Reply number ${turn}. `.repeat(30) });
    await post(signalServer, `/api/test/signals/${id}/finish`);
    await page.waitForTimeout(700);
  }
  const marker = 'Tall message first line';
  await field.click();
  await field.fill([marker, ...Array.from({ length: 14 }, (_, index) => `Line ${index + 2} of a long message that wraps on a narrow screen and keeps going.`)].join('\n'));
  await page.waitForTimeout(600);
  // The server takes the send 3 s late, so "Sending…" shows, then the status changes.
  await page.route('**/conversation/send', async (route) => { await new Promise((done) => setTimeout(done, 3000)); await route.continue(); });
  await page.evaluate((marker) => {
    const frames: { time: number; top: number; height: number; threadHeight: number; sending: boolean }[] = [];
    (window as any).__tallFrames = frames;
    const start = performance.now();
    let latestFrame = 0;
    const read = (frameTime: number) => {
      latestFrame = frameTime;
      if (frameTime - start < 4800) requestAnimationFrame(read);
      setTimeout(() => { if (latestFrame === frameTime) capture(frameTime); }, 0);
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
  await page.waitForTimeout(5000);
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
