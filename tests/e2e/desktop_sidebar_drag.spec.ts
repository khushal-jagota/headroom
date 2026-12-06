import type { Locator } from '@playwright/test';
import { api, captureSuccess, expect, openPage, test } from './support/fixtures.ts';

function appRegionAtCenter(locator: Locator): Promise<string> {
  return locator.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    let effectiveRegion = 'none';
    // Electron applies the regions in document order. The last region at this point wins.
    for (const candidate of document.querySelectorAll('*')) {
      const style = getComputedStyle(candidate);
      const region = style.getPropertyValue('app-region');
      if ((region !== 'drag' && region !== 'no-drag') || style.visibility !== 'visible') continue;
      const bounds = candidate.getBoundingClientRect();
      if (x >= bounds.left && x < bounds.right && y >= bounds.top && y < bounds.bottom) {
        effectiveRegion = region;
      }
    }
    return effectiveRegion;
  });
}

test('the Mac sidebar button stays outside the drag region when the sidebar closes', async ({
  railServer,
  newContext,
}) => {
  const project = await api.post(railServer, '/api/projects', { name: 'Sidebar drag proof' });
  const manager = await api.post(railServer, '/api/managers', { title: 'Sidebar drag proof', project_id: project.id });
  const context = await newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  await context.addInitScript(() => {
    const mark = () => document.documentElement.toggleAttribute('data-desktop-window', true);
    if (document.documentElement) mark();
    else document.addEventListener('readystatechange', mark, { once: true });
  });

  const page = await openPage(context, railServer, `#/workspace/item/${manager.id}`, '[data-stage-top-line]');
  const button = page.locator('[data-stage-sidebar-button]');
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  expect(await appRegionAtCenter(button), 'shown sidebar button').toBe('no-drag');

  await button.click();
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  expect(await appRegionAtCenter(button), 'hidden sidebar button').toBe('no-drag');
  const topLine = page.locator('[data-stage-top-line]');
  expect(await appRegionAtCenter(topLine), 'empty part of the top line').toBe('drag');
  await captureSuccess(page, 'mac-sidebar-hidden.png');

  await button.click();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
});
