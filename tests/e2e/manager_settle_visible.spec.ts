/**
 * Prove the Settle button on a sidebar card, and the Manager page menu that holds Settle,
 * have the required visibility.
 *
 * A hover-only style hid it while it stayed clickable, so a phone never showed it. Only a
 * real browser computes the page's styles, so jsdom tests cannot see this. Set
 * PANELS_UI_PROOF_DIR to save screenshots of rest, hover and keyboard focus.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { api, expect, openPage, test, WAIT_MS } from './support/fixtures.ts';

const INPUTS = [
  { name: 'desktop', viewport: { width: 1280, height: 800 }, hasTouch: false },
  // Keep the rail in view while Chromium also exposes a coarse touch pointer.
  { name: 'touch', viewport: { width: 1280, height: 800 }, hasTouch: true },
];

for (const { name, viewport, hasTouch } of INPUTS) {
  test(`manager_settle_button_visibility_${name}`, async ({ server, newContext }) => {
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
    const shoot = async (state: string) => {
      if (!shots) return;
      mkdirSync(shots, { recursive: true });
      await page.screenshot({ path: join(shots, `web-manager-settle-${name}-${state}.png`) });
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
    if (name === 'touch') {
      const bounds = await railSettle.boundingBox();
      expect(bounds).not.toBeNull();
      await page.touchscreen.tap(bounds!.x + bounds!.width / 2, bounds!.y + bounds!.height / 2);
      await expect(card).toHaveCount(0);
    }
  });
}
