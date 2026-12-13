/** What the sidebar's Usage card says for each limit.
 *
 * The card must distinguish a saved bar after a failed refresh from a current one, and keep
 * the reset time and spoken percent for both.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "svelte/server";

import UsageCardWithQueryClient from "./fixtures/UsageCardWithQueryClient.svelte";
import type { UsageAccount, UsageAccounts, UsageAccountWindow } from "../src/lib/usage/usageAccounts";

const NOW = Date.parse("2026-12-11T12:00:00Z");

function window(id: string, remaining: number, resets_at: string | null): UsageAccountWindow {
  return { id, kind: "five_hour", label: "5 hours", used_percent: 100 - remaining, remaining_percent: remaining, resets_at, model_scope: null };
}

const current: UsageAccount = {
  account_key: "a", backend_key: "codex", account_label: null, plan: null, observed_at: "2026-12-11T11:59:00Z",
  windows: [window("w", 100, null)], checking: false, failure: null
};

function draw(...accounts: UsageAccount[]): string {
  const reading: UsageAccounts = {
    refresh: { running: false, accounts_checking: 0, accounts_in_run: 0 },
    observed_at: current.observed_at,
    accounts
  };
  return render(UsageCardWithQueryClient, { props: { reading } }).body;
}

describe("Usage card limit rows", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
  afterEach(() => { vi.useRealTimers(); });

  it("marks the saved bar with its age after a failed refresh and keeps the reset and spoken percent", () => {
    const body = draw(current, {
      ...current, account_key: "b", backend_key: "claude", observed_at: "2026-12-11T09:00:00Z",
      windows: [window("w", 60, "2026-12-11T12:44:00Z")],
      failure: { outcome: "failed", reason: "the provider did not answer", detail: "timeout", failed_at: "2026-12-11T12:00:00Z" }
    });
    const [fresh, saved] = body.split("</section>");
    expect(fresh).not.toContain("Couldn’t refresh");
    expect(saved).toContain("Couldn’t refresh · figures from 3 h ago");
    expect(body).toMatch(/data-usage-card-reset[^>]*>44m<\/b>/);
    expect(body).toContain('aria-valuetext="60% left, resets in 44m"');
    expect(body).not.toContain("% left</b>");
  });

  it("shows a faint dash and speaks only the percent when the reading has no reset", () => {
    const body = draw(current);
    expect(body).toMatch(/<b[^>]*data-usage-card-reset[^>]*class="[^"]*is-none[^"]*">—<\/b>/);
    expect(body).toContain('aria-valuetext="100% left"');
  });
});
