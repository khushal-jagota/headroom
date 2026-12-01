/**
 * Prove the Settle button on a Manager page is visible at rest.
 *
 * A hover-only style hid it while it stayed clickable, so a phone never showed it. Only a
 * real browser computes the page's styles, so jsdom tests cannot see this. Set
 * SETTLE_SHOTS_DIR to save screenshots of rest, hover and keyboard focus.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { api, expect, openPage, test, WAIT_MS } from './support/fixtures.ts';

const SIZES = { desktop: { width: 1280, height: 800 }, phone: { width: 390, height: 780 } };

for (const [name, viewport] of Object.entries(SIZES)) {
  test(`manager_settle_button_visible_at_rest_${name}`, async ({ server, newContext }) => {
    const project = await api.post(server, '/api/projects', { name: 'Settle proof' });
    const item = await api.post(server, '/api/managers', { title: 'Settle visibility', project_id: project.id });
    const context = await newContext({ viewport, hasTouch: name === 'phone', isMobile: name === 'phone' });
    const page = await openPage(context, server, `#/workspace/item/${item.id}`, '[data-manager-view]');
    page.setDefaultTimeout(WAIT_MS);
    const settle = page.locator('.page-settle').first();
    const recap = page.getByRole('button', { name: 'Ask for a recap' }).first();
    // Park the pointer off the page, as on a touch screen, so nothing hovers.
    await page.mouse.move(-5, -5);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const shots = process.env.SETTLE_SHOTS_DIR;
    const shoot = async (state: string) => {
      if (!shots) return;
      mkdirSync(shots, { recursive: true });
      await page.screenshot({ path: join(shots, `${name}-${state}.png`) });
    };
    // Let the hover fade-out from the parked pointer finish.
    await page.waitForTimeout(600);
    // At rest it shows like the recap button beside it. Capture every state, then assert.
    await expect(recap).toBeVisible();
    await shoot('rest');
    const opacity = await settle.evaluate((element) => getComputedStyle(element).opacity);
    if (name === 'desktop') {
      await settle.hover();
      await shoot('hover');
    }
    await settle.focus();
    await shoot('focus');
    expect(opacity).toBe('1');
    await expect(settle).toBeFocused();
  });
}
