/**
 * Chart cards keep their space and read their scales right in each state: no data, sparse
 * whole counts, a busy series, all zeros, and readings still loading, in Week, Month and All
 * time. The risk is layout: a card with no readings used to collapse beside a full one, and
 * only a real browser lays the page's grid, the SVG lines and the canvas bars out together.
 */
import { captureSuccess, expect, test, WAIT_MS } from './support/fixtures.ts';
import { seedChartStatesPage } from './support/page_charts.ts';
import type { Page } from '@playwright/test';

const card = (page: Page, id: string) => page.locator(`[data-chart-id="${id}"] .metric-card`);

/** An empty plot's message text and its lines: how far the nearest line is from the text. */
async function messageClearance(page: Page, id: string): Promise<number> {
  return card(page, id).locator('figure').evaluate(figure => {
    const message = [...figure.querySelectorAll('p')].find(item => item.textContent === 'No data yet')!;
    const range = document.createRange();
    range.selectNodeContents(message);
    const text = range.getBoundingClientRect();
    return Math.min(...[...figure.querySelectorAll('svg line')].filter(line => getComputedStyle(line).opacity !== '0')
      .map(line => line.getBoundingClientRect().y).map(y => y < text.top ? text.top - y : y > text.bottom ? y - text.bottom : -1));
  });
}

/** Each row of the two-column grid: the heights of its two cards. */
async function rowHeights(page: Page): Promise<number[][]> {
  const heights = await page.locator('[data-block="grid"] .chart-host .metric-card').evaluateAll(cards =>
    cards.map(element => Math.round(element.getBoundingClientRect().height)));
  return Array.from({ length: heights.length / 2 }, (_, row) => heights.slice(row * 2, row * 2 + 2));
}

test('chart cards hold their space and read whole-number scales in every state', async ({ server, newContext }) => {
  const manager = await seedChartStatesPage(server);
  const context = await newContext({ viewport: { width: 1440, height: 1800 }, colorScheme: 'dark' });

  // Loading: the readings are held, and every chart already draws its card's frame.
  const waiting = await context.newPage();
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  // A page read travels as a resource body whose key names the readings path.
  await waiting.route(url => decodeURIComponent(url.href).includes('/page/readings'), async route => { await held; await route.continue(); });
  // Teardown waits for route handlers, so the readings are let go even when a check fails.
  let loadingRows: number[][];
  try {
    await waiting.goto(`${server.base}/#/workspace/manager/${manager}`);
    for (const id of ['empty', 'sparse', 'busy', 'sparse-bars', 'empty-bars', 'zeros'])
      await expect(card(waiting, id)).toBeVisible({ timeout: WAIT_MS });
    await expect(card(waiting, 'sparse').locator('[data-current="loading"]')).toHaveCount(1);
    loadingRows = await rowHeights(waiting);
    await captureSuccess(waiting, 'chart-states-loading.png');
  } finally {
    release();
  }
  await expect(card(waiting, 'sparse').locator('[data-current="0"]')).toHaveCount(1, { timeout: WAIT_MS });
  // The cards keep the size they had while loading.
  expect(await rowHeights(waiting)).toEqual(loadingRows);
  await waiting.close();

  const page = await context.newPage();
  await page.goto(`${server.base}/#/workspace/manager/${manager}`);
  await expect(card(page, 'busy').locator('[data-current="38"]')).toHaveCount(1, { timeout: WAIT_MS });

  for (const range of ['Month', 'Week', 'All time']) {
    for (const host of await page.locator('[data-block="grid"] .chart-host').all())
      await host.getByRole('button', { name: range, exact: true }).click();
    for (const id of ['empty', 'empty-bars']) {
      await expect(card(page, id)).toContainText('No data yet');
      await expect(card(page, id).locator('.missing-value')).toHaveText('—');
      // The frame runs from the range's start to today, and its message stands clear of every line.
      await expect(card(page, id).locator('[class*="axisLabel"]')).toHaveText(({ Week: ['Jun 28', 'Jul 4'], Month: ['Jun 5', 'Jul 4'], 'All time': ['Jul 4'] } as Record<string, string[]>)[range]!);
      expect(await messageClearance(page, id)).toBeGreaterThanOrEqual(4);
    }
    // Both cards in each row stand the same height, the empty ones included.
    for (const [left, right] of await rowHeights(page)) expect(left).toBe(right);
    // Whole readings get whole ticks: 0, 1 and 2 a day, never 0.5.
    const ticks = await card(page, 'sparse').locator('[class*="tickText"]').allTextContents();
    expect(ticks.every(tick => /^\d+$/.test(tick)), ticks.join(' ')).toBe(true);
    await expect(card(page, 'zeros').locator('[class*="tickText"]')).toHaveText(['0', '1']);
    // The headline says what its number is.
    await expect(card(page, 'sparse').locator('.comparison')).toHaveText('Today so far');
    await expect(card(page, 'busy').locator('.comparison')).toHaveText('Today so far');
    // A week marks each of its days with a dot; a month does not.
    await expect(card(page, 'sparse').locator('[data-markers] circle')).toHaveCount(range === 'Week' ? 7 : 0);
    await page.waitForTimeout(1_500);
    await captureSuccess(page, `chart-states-${range.toLowerCase().replace(' ', '-')}.png`);
  }
});
