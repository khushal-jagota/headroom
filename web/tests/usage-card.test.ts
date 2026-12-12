/** What the sidebar's Usage card says for each limit.
 *
 * The risk is the card showing the wrong text in its right column, or a screen reader losing the
 * percent now that the card no longer prints it. A server render of the card with a fixed reading
 * and a fixed clock proves the time, the dash for a limit with no reset, and the spoken text.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "svelte/server";

import UsageCardWithQueryClient from "./fixtures/UsageCardWithQueryClient.svelte";
import type { UsageAccounts, UsageAccountWindow } from "../src/lib/usage/usageAccounts";

const NOW = Date.parse("2026-12-11T12:00:00Z");

function window(id: string, remaining: number, resets_at: string | null): UsageAccountWindow {
  return { id, kind: "five_hour", label: "5 hours", used_percent: 100 - remaining, remaining_percent: remaining, resets_at, model_scope: null };
}

function draw(windows: UsageAccountWindow[]): string {
  const reading: UsageAccounts = {
    refresh: { running: false, accounts_checking: 0, accounts_in_run: 0 },
    observed_at: "2026-12-11T11:59:00Z",
    accounts: [{ account_key: "a", backend_key: "claude", account_label: null, plan: null, observed_at: "2026-12-11T11:59:00Z", windows, checking: false, failure: null }]
  };
  return render(UsageCardWithQueryClient, { props: { reading } }).body;
}

describe("Usage card limit rows", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
  afterEach(() => { vi.useRealTimers(); });

  it("shows the time until reset in place of the percent, and speaks both", () => {
    const body = draw([window("w", 38, "2026-12-11T12:44:00Z")]);
    expect(body).toMatch(/data-usage-card-reset[^>]*>44m<\/b>/);
    expect(body).toContain('aria-valuetext="38% left, resets in 44m"');
    expect(body).not.toContain("% left</b>");
  });

  it("shows a faint dash and speaks only the percent when the reading has no reset", () => {
    const body = draw([window("w", 100, null)]);
    expect(body).toMatch(/<b[^>]*data-usage-card-reset[^>]*class="[^"]*is-none[^"]*">—<\/b>/);
    expect(body).toContain('aria-valuetext="100% left"');
  });
});
