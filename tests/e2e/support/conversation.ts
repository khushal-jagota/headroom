/**
 * Conversation helpers shared by the conversation signal, Ticket conversation and video
 * upload browser tests.
 */
import { expect, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { cli } from './api.ts';
import { bindConversation } from './agents.ts';
import { WAIT_MS, type JsonObject, type ServerHandle } from './server.ts';
import { openPage } from './fixtures.ts';

/** The same Ticket can sit under different CSS and mark rules in the sidebar and page. */
export async function expectSameTicketMark(sidebarRow: Locator, pageRow: Locator) {
  const read = (row: Locator) => row.locator('.rail-mark').evaluate((mark) => {
    const image = mark.querySelector('[role="img"]');
    if (!image) return null;
    const glyph = image.querySelector('svg') ?? image;
    const style = getComputedStyle(glyph);
    return {
      label: image.getAttribute('aria-label'),
      hover: mark.querySelector('.rail-mark-name')?.textContent,
      shape: glyph instanceof SVGElement ? glyph.innerHTML : style.borderRadius,
      color: glyph instanceof SVGElement ? style.color : style.borderColor,
      size: [style.width, style.height],
      motion: [style.animationName, style.animationDuration],
    };
  });
  const expected = await read(sidebarRow);
  expect(expected).not.toBeNull();
  await expect.poll(() => read(pageRow), { timeout: WAIT_MS }).toEqual(expected);
}

/** Where each lens's stop sits on the 66 px switch, left to right. */
const LENS_STOP_X = { focus: 10, team: 33, full: 56 } as const;

/** Press a conversation's lens switch on the stop for this lens, as a person does. A press on
 *  the stop it is already at moves it on, so that press is skipped. */
export async function chooseLens(
  scope: Page | Locator,
  lens: keyof typeof LENS_STOP_X,
  options: { timeout?: number } = {},
): Promise<void> {
  const control = scope.locator('[data-conversation-lens-switch]').first();
  if ((await control.getAttribute('data-conversation-lens-switch', options)) === lens) return;
  await control.click({ position: { x: LENS_STOP_X[lens], y: 16 }, ...options });
  await expect(control).toHaveAttribute('data-conversation-lens-switch', lens);
}

/** POST JSON (an empty object by default) and require a 2xx answer. */
export async function post(server: ServerHandle, path: string, body: unknown = {}): Promise<JsonObject> {
  const response = await fetch(server.base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
  const text = await response.text();
  expect(response.ok, text).toBe(true);
  return JSON.parse(text) as JsonObject;
}

/** GET and decode JSON without a status check, as a bare `httpx.get(...).json()` does. */
export async function getJson(server: ServerHandle, path: string): Promise<any> {
  const response = await fetch(server.base + path);
  return response.json();
}

export async function createConversationTicket(server: ServerHandle, title: string): Promise<string> {
  return (
    await cli(server, ['ticket', 'create', '--input-json', '-'], {
      stdin: JSON.stringify({
        worker_type: 'coding',
        title,
        brief: 'Agreed brief.',
        manager: { kind: 'chief', id: 'chief' },
      }),
      settleBrief: true,
    })
  ).id;
}

/** Create a Ticket with a settled Brief, start a scripted conversation and bind it. */
export async function createTicketConversation(
  server: ServerHandle,
  options: { conversationId: string; title: string },
): Promise<string> {
  const ticketId = await createConversationTicket(server, options.title);
  await post(server, `/api/test/signals/${options.conversationId}/start`);
  await bindConversation(server, 'ticket', ticketId, options.conversationId);
  return ticketId;
}

export async function openTicketConversation(
  server: ServerHandle,
  ticketId: string,
  context: BrowserContext,
  readySelector: string,
): Promise<Page> {
  const page = await openPage(
    context,
    server,
    `#/workspace/${ticketId}`,
    `[data-screen="ticket"][data-ticket-id="${ticketId}"]`,
  );
  await openConversationLayer(page);
  await page.waitForSelector(readySelector, { timeout: WAIT_MS });
  return page;
}

export async function openConversationLayer(page: Page): Promise<void> {
  await page.locator('[data-conversation-expand]').click({ timeout: WAIT_MS });
  await page.locator('[data-conversation-state="opened"]').waitFor({ timeout: WAIT_MS });
}
