/**
 * Prove that sidebar rows are links whose right-click menu holds their page menu's actions,
 * Settle among them for a Manager, and that a touch long-press opens no row menu. Prove too
 * the Manager row's avatar: it appears only after the avatar read and takes no
 * room without one, and it is lit with its page open but not with one of its Tickets open. The
 * hover card carries a Manager's headline status on its title line, a Ticket's carries none,
 * and the status opens the Manager's page.
 *
 * A row's link behaviour (a modifier click opens a new tab), its contextmenu event, and the
 * avatar's opacity, room and hover card are the browser's own, so jsdom tests cannot
 * see them. Set PANELS_UI_PROOF_DIR to save screenshots of the right-click menus and the new tab.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { api, expect, openPage, test, WAIT_MS } from './support/fixtures.ts';

const INPUTS = [
  { name: 'desktop', viewport: { width: 1280, height: 800 }, hasTouch: false },
  { name: 'touch', viewport: { width: 390, height: 820 }, hasTouch: true },
];

for (const { name, viewport, hasTouch } of INPUTS) {
  test(`sidebar_manager_row_${name}`, async ({ server, newContext }) => {
    const project = await api.post(server, '/api/projects', { name: 'Row proof' });
    const item = await api.post(server, '/api/managers', { title: 'Row links', project_id: project.id });
    // A checklist headline past its deadline (the test clock is 2026-07-04) is Off track.
    await api.patch(server, `/api/managers/${item.id}/page`, { page: {
      kind: 'headroom.page', version: 1, title: '', summary: '',
      blocks: [{ type: 'checklist', id: 'milestones', title: 'Milestones', items: [{ id: 'first', label: 'First', state: 'open' }] }],
      headline: { block_id: 'milestones', deadline: '2026-07-01' },
    } });
    const context = await newContext({ viewport, hasTouch });
    const page = await openPage(context, server, `#/workspace/item/${item.id}`, '[data-manager-view]');
    page.setDefaultTimeout(WAIT_MS);
    const card = page.locator(`.manager-card[data-manager="${item.id}"]`);
    const pageActions = page.locator('[data-page-actions]').first();
    const recap = page.getByRole('button', { name: 'Ask for a recap' }).first();
    // Park the pointer off the page, as on a touch screen, so nothing hovers.
    await page.mouse.move(-5, -5);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const shots = process.env.PANELS_UI_PROOF_DIR;
    const shoot = async (state: string, shown: Page = page) => {
      if (!shots) return;
      mkdirSync(shots, { recursive: true });
      await shown.screenshot({ path: join(shots, `web-sidebar-row-${name}-${state}.png`) });
    };
    await expect(recap).toBeVisible();
    await expect(pageActions).toBeVisible();
    // A phone shows the Manager page and the sidebar on separate screens.
    if (hasTouch) await page.locator('.compact-bar a[data-screen="workspace"]').tap();
    const rowMenu = page.locator('[data-row-menu]');
    const menuRows = (menu = rowMenu) => menu.locator('[data-page-action]').evaluateAll((rows) => rows.map((row) => (row as HTMLElement).dataset.pageAction));
    const head = card.locator('a.item-head');
    await expect(head).toHaveAttribute('href', `#/workspace/manager/${item.id}`);
    const panel = page.locator('[data-rail-hover-panel]');
    // The avatar rests a little dim and lights with the name (docs/managers.md).
    const avatarOpacity = () => card.locator('.item-title canvas[data-felt]').evaluate((avatar) => getComputedStyle(avatar).opacity);
    const avatar = card.locator('.item-title canvas[data-felt]');
    // The transparent margin varies by character. Check the paint as well as the box.
    await expect.poll(() => avatar.evaluate((canvas: HTMLCanvasElement) => {
      const header = canvas.closest('.identity')!.getBoundingClientRect();
      const box = canvas.getBoundingClientRect();
      const title = canvas.nextElementSibling!.getBoundingClientRect();
      const pixels = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
      let left = canvas.width;
      for (let i = 3; i < pixels.length; i += 4) {
        if (pixels[i] > 40) left = Math.min(left, Math.floor(i / 4) % canvas.width);
      }
      return [header.height, box.width, box.left - header.left, left * box.width / canvas.width, title.left - header.left];
    })).toEqual([60, 52, 12, 4, 72]);
    if (name === 'desktop') {
      // With the avatars unread, the name starts at the header's own edge.
      const unread = await newContext({ viewport });
      await unread.route((url) => decodeURIComponent(url.href).includes('/api/avatars'), (route) => route.abort());
      const uncoloured = await openPage(unread, server, `#/workspace/item/${item.id}`, '[data-manager-view]');
      const bare = uncoloured.locator(`.manager-card[data-manager="${item.id}"]`);
      await expect(bare.locator('.item-title')).toHaveText('Row links');
      await expect(bare.locator('canvas[data-felt]')).toHaveCount(0);
      const room = await bare.locator('a.item-head').evaluate((link) => {
        const text = document.createRange();
        text.selectNodeContents(link.querySelector('.item-title')!);
        return text.getClientRects()[0].left - link.getBoundingClientRect().left;
      });
      expect(room).toBe(0);
      // The fixture closes this context with the others.
      // Its own page is open, so the avatar is lit with the name.
      await expect(head).toHaveAttribute('aria-current', 'page');
      await expect.poll(avatarOpacity).toBe('1');
    }
    if (name === 'touch') {
      // A long press on a phone sends a touch contextmenu. It keeps the row's preview: the
      // browser's own link menu is stopped and no row menu opens.
      const stopped = await head.evaluate((node) => {
        const press = new PointerEvent('contextmenu', { bubbles: true, cancelable: true, pointerType: 'touch' });
        node.dispatchEvent(press);
        return press.defaultPrevented;
      });
      expect(stopped).toBe(true);
      await expect(rowMenu).toHaveCount(0);
    }
    if (name === 'desktop') {
      // A right-click on the Manager row holds the link rows, then the page menu's own rows.
      await pageActions.click();
      await expect(page.locator('[data-page-actions-menu]:not([data-row-menu])')).toBeVisible();
      const pageRows = await menuRows(page.locator('[data-page-actions-menu]:not([data-row-menu])'));
      await page.keyboard.press('Escape');
      await head.click({ button: 'right' });
      await expect(rowMenu).toBeVisible();
      expect(await menuRows()).toEqual(['open-new-tab', 'copy-link', ...pageRows]);
      expect(pageRows).toEqual(['settle', 'move']);
      await shoot('row-menu-manager');
      await page.keyboard.press('Escape');
      await expect(rowMenu).toHaveCount(0);
      // A Ticket row is a link: a modifier click opens its page in a new tab, and this page stays.
      const ticket = await api.post(server, '/api/tickets', {
        title: 'Chart the north pier', worker_type: 'coding', brief: 'Agreed brief.', manager: { kind: 'manager', id: item.id },
      });
      const address = `#/workspace/manager/${item.id}/${ticket.id}`;
      const row = card.locator(`a.worker-row[data-ticket-id="${ticket.id}"]`);
      await expect(row).toHaveAttribute('href', address);
      const [tab] = await Promise.all([context.waitForEvent('page'), row.click({ modifiers: ['ControlOrMeta'] })]);
      await tab.waitForSelector(`section[data-screen="ticket"][data-ticket-id="${ticket.id}"]`, { timeout: WAIT_MS });
      expect(new URL(tab.url()).hash).toBe(address);
      await expect(tab.locator(`.board-workspace-left a.worker-row[data-ticket-id="${ticket.id}"]`)).toHaveAttribute('aria-current', 'page', { timeout: WAIT_MS });
      await shoot('new-tab', tab);
      await tab.close();
      expect(new URL(page.url()).hash).not.toContain(String(ticket.id));
      // A Ticket's menu waits for the Ticket's data. A press elsewhere meanwhile ends it, so a
      // slow load never opens it late at the old place.
      const detail = `**/api/tickets?detail=full&id=${ticket.id}`;
      let release = () => {};
      const held = new Promise<void>((resolve) => { release = resolve; });
      await page.route(detail, async (route) => { await held; await route.continue(); });
      const loaded = page.waitForResponse(detail);
      await row.click({ button: 'right' });
      await page.mouse.click(700, 600);
      release();
      await loaded;
      await page.unroute(detail);
      await page.waitForTimeout(300);
      await expect(rowMenu).toHaveCount(0);
      // A plain click still opens the page in place.
      await row.click();
      await expect(page.locator(`section[data-screen="ticket"][data-ticket-id="${ticket.id}"]`)).toBeVisible();
      expect(context.pages()).toHaveLength(1);
      // One of its Tickets open: the Manager's avatar rests, and the Ticket's hover card has no status.
      await expect.poll(avatarOpacity).toBe('0.94');
      await page.mouse.move(-5, -5);
      // A Ticket moves its Manager's gaze without activating the header.
      const paint = () => avatar.evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL());
      await page.emulateMedia({ reducedMotion: 'reduce' });
      const rest = await paint();
      await row.hover();
      await expect(panel).toHaveClass(/visible/);
      expect(await paint()).toBe(rest);
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await row.hover({ position: { x: 30, y: 10 } });
      await expect.poll(async () => await paint() !== rest).toBe(true);
      await expect.poll(avatarOpacity).toBe('0.94');
      expect(await card.evaluate(node => node.querySelector('.worker-row')!.getBoundingClientRect().top
        - node.querySelector('.identity')!.getBoundingClientRect().bottom)).toBeCloseTo(4, 0);
      await expect(panel.locator('.title-text')).toHaveText('Chart the north pier');
      await expect(panel).toHaveClass(/visible/);
      await expect(panel.locator('.headline-tag')).toHaveCount(0);
      // The Manager's hover card has its status at the end of the title line, and the status
      // opens the Manager's page.
      await card.locator('.identity').hover();
      await expect(panel.locator('.title-text')).toHaveText('Row links');
      const tag = panel.locator('.title > .headline-tag');
      await expect(tag).toHaveText('Off track');
      await expect(tag).toHaveAttribute('data-headline-status', 'bad');
      await tag.click();
      await expect.poll(() => new URL(page.url()).hash).toBe(`#/workspace/manager/${item.id}`);
      await expect(panel).not.toHaveClass(/visible/);
      await expect(page.locator('[data-block-id="milestones"]:not([data-supplementary])')).toBeInViewport();
      await page.mouse.move(-5, -5);
      await expect.poll(avatarOpacity).toBe('1');
      // Its right-click menu runs the Ticket page menu's Backlog.
      await row.click({ button: 'right' });
      await expect(rowMenu.locator('[data-page-action="backlog"]')).toBeVisible();
      expect(await menuRows()).toEqual(['open-new-tab', 'copy-link', 'backlog', 'move', 'starting-branch', 'cleanup']);
      await shoot('row-menu-ticket');
      await rowMenu.locator('[data-page-action="backlog"]').click();
      await expect.poll(async () => (await api.get(server, `/api/tickets?detail=full&id=${ticket.id}`)).is_backlogged).toBe(true);
    }
  });
}
