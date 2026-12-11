/**
 * Prove that a Markdown table never breaks a word between its letters.
 *
 * A table in a conversation once broke its short columns letter by letter ("Sta / ge",
 * "Worke / r"), because its cells let the browser break a word anywhere. Only a real browser
 * lays out a table's columns, so only a real browser can show where each word lands. The fix
 * is the one Markdown table rule in assets/app.css, so this test serves that stylesheet and
 * the app's fonts to a page and needs no Panels server.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const ASSETS = join(import.meta.dirname, '..', '..', 'assets');
const ORIGIN = 'http://panels.test';

// The table from the owner's screenshot: short label columns beside long sentences.
const STAGES_TABLE = `
<table><thead><tr><th>Stage</th><th>Who does it</th><th>What comes out</th><th>Who decides</th></tr></thead>
<tbody>
<tr><td>1. Brief</td><td>I</td><td>The concept, your words on it, why we want it, what we want to be able to decide</td><td>I</td></tr>
<tr><td>2. Study plan</td><td>Worker</td><td>What we want to know, where the hard part is, how and where it finds out</td><td>I judge it. If I am unsure, I bring you in before any work starts</td></tr>
<tr><td>3. Study</td><td>Worker</td><td>One page: what the marked companies really did, who else did the same thing and how it went for them, what separates the ones that worked from the ones that failed, how it is done well, how we do it, and what is still unknown. Real posts are visible on the page</td><td>I check one thing only: does it answer your question from real evidence. If not, it goes back</td></tr>
<tr><td>4. Your read</td><td>You, with the Worker</td><td>You read the page and say what you think. The Worker saves your words exactly and answers your questions</td><td>You. The Ticket stays open until you are done</td></tr>
<tr><td>5. Done</td><td>I</td><td>I add the study and your words to the wiki</td><td>—</td></tr>
</tbody></table>`;

// More columns of long words than any phone or desktop pane holds.
const WIDE_TABLE = `
<table><thead><tr>${Array.from({ length: 9 }, (_, i) => `<th>Measurement${i + 1}</th>`).join('')}</tr></thead>
<tbody><tr>${Array.from({ length: 9 }, (_, i) => `<td>Characteristically <a href="/x">internationalization${i}</a> <code>worker_step_readiness</code></td>`).join('')}</tr></tbody></table>`;

/** The same tables, as a conversation shows them and as a Ticket page shows them. */
const PAGE = `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="/assets/tokens.css"><link rel="stylesheet" href="/assets/app.css">
<style>body { height:auto; overflow:visible; padding:16px; } html { overflow:visible; }</style>
</head><body>
<div class="chat-thread"><div class="markdown" data-surface="conversation">${STAGES_TABLE}${WIDE_TABLE}</div></div>
<div class="ticket-doc"><div class="markdown" data-surface="ticket">${STAGES_TABLE}${WIDE_TABLE}</div></div>
</body></html>`;

async function openTablePage(page: Page, stylesheet = readFileSync(join(ASSETS, 'app.css'))): Promise<void> {
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: PAGE });
    if (path === '/assets/app.css') return route.fulfill({ contentType: 'text/css', body: stylesheet });
    if (path.startsWith('/assets/')) return route.fulfill({ path: join(ASSETS, path.slice('/assets/'.length)) });
    return route.fulfill({ status: 404, body: '' });
  });
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(() => document.fonts.ready);
}

/** Every word in every table cell that the layout split across lines. */
function brokenWords(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const broken: string[] = [];
    for (const cell of document.querySelectorAll('.markdown :is(th, td)')) {
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        for (const match of (node.textContent ?? '').matchAll(/\S+/g)) {
          const range = document.createRange();
          range.setStart(node, match.index);
          range.setEnd(node, match.index + match[0].length);
          const lines = new Set([...range.getClientRects()].map((rect) => Math.round(rect.top)));
          if (lines.size > 1) broken.push(match[0]);
        }
      }
    }
    return broken;
  });
}

for (const viewport of [
  { name: 'desktop', width: 1280, height: 900 },
  { name: 'phone', width: 390, height: 844 },
]) {
  test(`test_markdown_table_keeps_words_whole ${viewport.name}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await openTablePage(page);

    expect(await brokenWords(page)).toEqual([]);

    const layout = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('.markdown')].map((surface) => ({
        surface: surface.dataset.surface,
        surfaceFits: surface.scrollWidth <= surface.clientWidth,
        tables: [...surface.querySelectorAll('table')].map((table) => ({
          scrolls: table.scrollWidth > table.clientWidth,
          fits: table.getBoundingClientRect().right <= surface.getBoundingClientRect().right + 0.5,
          longCellLines: (() => {
            const longCell = table.querySelector('tbody tr:nth-child(3) td:nth-child(3)');
            if (!longCell) return 0;
            const range = document.createRange();
            range.selectNodeContents(longCell);
            return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
          })(),
        })),
      })),
    );
    for (const { surface, surfaceFits, tables } of layout) {
      const [stages, wide] = tables;
      // The page never grows sideways: a too-wide table scrolls inside its own box.
      expect(surfaceFits, `${surface} surface fits`).toBe(true);
      expect(stages.fits && wide.fits, `${surface} tables fit the surface`).toBe(true);
      expect(wide.scrolls, `${surface} wide table scrolls`).toBe(true);
      // Long text wraps between words instead of making the table wider.
      expect(stages.longCellLines, `${surface} long cell wraps`).toBeGreaterThan(1);
    }
  });
}
