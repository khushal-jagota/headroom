/**
 * Prove the Settle button on a sidebar card, and the Manager page menu that holds Settle,
 * have the required visibility. Prove too that sidebar rows are links whose right-click menu
 * holds their page menu's actions.
 *
 * A hover-only style hid it while it stayed clickable, so a phone never showed it. Only a
 * real browser computes the page's styles, so jsdom tests cannot see this. A row's link
 * behaviour (a modifier click opens a new tab) and its contextmenu event are also the
 * browser's own. Set PANELS_UI_PROOF_DIR to save screenshots of rest, hover, keyboard focus,
 * the right-click menus and the new tab.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { api, expect, openPage, test, WAIT_MS } from './support/fixtures.ts';

const INPUTS = [
  { name: 'desktop', viewport: { width: 1280, height: 800 }, hasTouch: false },
  // Keep the rail in view while Chromium also exposes a coarse touch pointer.
  { name: 'touch', viewport: { width: 1280, height: 800 }, hasTouch: true },
];

for (const { name, viewport, hasTouch } of INPUTS) {
  test(`sidebar_manager_row_${name}`, async ({ server, newContext }) => {
    const project = await api.post(server, '/api/projects', { name: 'Settle proof' });
    const item = await api.post(server, '/api/managers', { title: 'Settle visibility', project_id: project.id });
    const context = await newContext({ viewport, hasTouch });
    const page = await openPage(context, server, `#/workspace/item/${item.id}`, '[data-manager-view]');
    page.setDefaultTimeout(WAIT_MS);
    const card = page.locator(`.manager-card[data-manager="${item.id}"]`);
    const railSettle = card.getByRole('button', { name: 'Settle Settle visibility' });
    const pageActions = page.locator('[data-page-actions]').first();
    const recap = page.getByRole('button', { name: 'Ask for a recap' }).first();
    // Park the pointer off the page, as on a touch screen, so nothing hovers.
    await page.mouse.move(-5, -5);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const shots = process.env.PANELS_UI_PROOF_DIR;
    const shoot = async (state: string, shown: Page = page) => {
      if (!shots) return;
      mkdirSync(shots, { recursive: true });
      await shown.screenshot({ path: join(shots, `web-manager-settle-${name}-${state}.png`) });
    };
    await expect(recap).toBeVisible();
    await expect(pageActions).toBeVisible();
    await expect(railSettle).toBeAttached();
    // The resting opacity is read once any transition from the pointer leaving has ended.
    if (name === 'touch') {
      await expect(railSettle).toHaveCSS('opacity', '1');
      await expect(railSettle).toBeVisible();
      await shoot('touch-rest');
    } else {
      await expect(railSettle).toHaveCSS('opacity', '0');
      await shoot('rest');
      await card.locator('.identity').hover();
      await expect(railSettle).toBeVisible();
      await shoot('hover');
    }
    if (name === 'desktop') {
      await page.mouse.move(-5, -5);
      // Wait until the hover has gone, so keyboard focus alone must show the button.
      await expect(railSettle).toHaveCSS('opacity', '0');
    }
    await card.locator('.item-head').focus();
    await page.keyboard.press('Shift+Tab');
    await expect(railSettle).toBeVisible();
    await expect(railSettle).toBeFocused();
    await shoot(name === 'touch' ? 'touch-focus' : 'focus');
    const rowMenu = page.locator('[data-row-menu]');
    const menuRows = (menu = rowMenu) => menu.locator('[data-page-action]').evaluateAll((rows) => rows.map((row) => (row as HTMLElement).dataset.pageAction));
    const head = card.locator('a.item-head');
    await expect(head).toHaveAttribute('href', `#/workspace/manager/${item.id}`);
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
      // Its right-click menu runs the Ticket page menu's Backlog.
      await row.click({ button: 'right' });
      await expect(rowMenu.locator('[data-page-action="backlog"]')).toBeVisible();
      expect(await menuRows()).toEqual(['open-new-tab', 'copy-link', 'backlog', 'move', 'starting-branch', 'cleanup']);
      await shoot('row-menu-ticket');
      await rowMenu.locator('[data-page-action="backlog"]').click();
      await expect.poll(async () => (await api.get(server, `/api/tickets?detail=full&id=${ticket.id}`)).is_backlogged).toBe(true);
      // A plain click still opens the page in place.
      await row.click();
      await expect(page.locator(`section[data-screen="ticket"][data-ticket-id="${ticket.id}"]`)).toBeVisible();
      expect(context.pages()).toHaveLength(1);
    }
    if (name === 'touch') {
      const bounds = await railSettle.boundingBox();
      expect(bounds).not.toBeNull();
      await page.touchscreen.tap(bounds!.x + bounds!.width / 2, bounds!.y + bounds!.height / 2);
      await expect(card).toHaveCount(0);
    }
  });
}
