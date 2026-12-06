/** Framework-boundary checks for the mechanical T3 Svelte translation. */
import { describe, expect, it, vi } from "vitest";
import { render } from "svelte/server";
import { UsageDay, USAGE_CONTRACT_VERSION, type UsageSummary, type UsageSummaryInput } from "../src/lib/usage/contracts";
import RecordedUsage from "../src/components/usage/RecordedUsage.svelte";
import UsageLedger from "../src/components/usage/UsageLedger.svelte";
import UsageRings from "../src/components/conversation/UsageRings.svelte";
import UsageHeader from "../src/components/usage/UsageHeader.svelte";
import UsageActions from "../src/components/usage/UsageActions.svelte";
import * as wire from "../src/lib/conversation/recordedUsageWire";
import { refreshUsage } from "../src/lib/usage/usage";
import { readUsageSummary } from "../src/lib/conversation/recordedUsageWire";
import { buildChartDays } from "../src/lib/usage/usageChartData";
import { usageSourceColor, usageSourceLabel, usageSourceOrder } from "../src/lib/usage/usageProviders";
import { DRIVERS } from "./support/drivers";
import { observedLine, readUsageAccounts, resetsIn, refreshUsageAccounts, type UsageAccount } from "../src/lib/usage/usageAccounts";

/** One account as the accounts read returns it. */
function account(backend_key: string, extra: Partial<UsageAccount> = {}): UsageAccount {
  return { account_key: `${backend_key}:owner`, backend_key, account_label: "owner@example.com", plan: null,
    observed_at: "2026-11-26T11:48:00Z", windows: [], checking: false, failure: null, ...extra };
}
const weekly = (used_percent: number, remaining_percent: number, id = "seven_day", label = "7 days") =>
  ({ id, kind: "seven_day" as const, label, used_percent, remaining_percent, resets_at: "2026-12-01T20:00:00Z", model_scope: null });

const input: UsageSummaryInput = {
  sinceDay: UsageDay.make("2026-10-28"), untilDay: UsageDay.make("2026-10-29"), timeZone: "UTC", resolution: "hour",
  sinceTime: "2026-10-28T12:37:00.000Z", untilTime: "2026-10-29T12:37:00.000Z",
};
function summary(): UsageSummary {
  return {
    contractVersion: USAGE_CONTRACT_VERSION, readAt: "2026-10-29T12:37:00.000Z", timeZone: "UTC", sinceDay: input.sinceDay, untilDay: input.untilDay,
    buckets: [{ day: input.sinceDay, hourStart: input.sinceTime, provider: "codex", model: "example-model",
      totals: { uncachedInputTokens: 100, cachedInputTokens: 200, cacheCreationTokens: 10, outputTokens: 50, reasoningTokens: 20 },
      costUsd: 7, cacheSavingsUsd: 2, costSource: "modelPriced", records: 2, unpricedRecords: 1, sessions: 1 }],
    sources: [{ fingerprint: { hostId: "test", provider: "codex", resolvedHomePath: "/test/codex", volumeId: "1:2" },
      status: "ok", scannedFiles: 1, skippedFiles: 0, malformedRecords: 0, distinctSessions: 1, message: null }],
    pricing: { status: "cached", source: "https://example.test/prices", fetchedAt: null, knownModels: 1 }, scanDurationMs: 12,
  };
}

describe("T3 Svelte presentation", () => {
  it("renders copied merge totals and zero-filled 24-hour columns through Svelte", () => {
    const body = render(RecordedUsage, { props: { summary: summary(), input, providers: ["codex"], metric: "tokens", drivers: DRIVERS } }).body;
    expect(body).toContain("360");
    expect(body).toContain("Across 1 sessions");
    expect(body.match(/data-usage-period=/g)).toHaveLength(24);
    expect(body.match(/data-usage-value="0"/g)).toHaveLength(23);
    expect(body).toContain("example-model");
    expect(body).toContain("1 files");
  });
  it("renders the T3 API-equivalent cost label and unpriced share", () => {
    const body = render(RecordedUsage, { props: { summary: summary(), input, providers: ["codex"], metric: "cost", drivers: DRIVERS } }).body;
    for (const text of ["Raw token cost", "$7.00*", "* if billed at full API rate", "Cache savings", "$2.00", "50.0%", "of records, excluded from cost"])
      expect(body).toContain(text);
  });
  it("filters source and bucket data together before the copied merge", () => {
    const body = render(RecordedUsage, { props: { summary: summary(), input, providers: [], metric: "tokens", drivers: DRIVERS } }).body;
    expect(body).toContain("No activity in this window.");
    expect(body).not.toContain("example-model");
    expect(body).toContain("Across 0 sessions");
  });
  // Distinct risk: the ledger is the whole Limits page. One account per entry, its windows in one
  // column, % left, the reset, the driver's accent, and the nearly-spent warning at 10% left.
  it("draws each account's windows as % left with its reset, plan and driver accent", () => {
    const now = Date.parse("2026-11-26T12:00:00Z");
    const body = render(UsageLedger, { props: { drivers: DRIVERS, now, accounts: [
      account("claude", { plan: "Max", windows: [weekly(89.6, 10), weekly(91, 9, "seven_day_fable", "7 days · Fable")] }),
    ] } }).body;
    for (const text of ["Claude", "owner@example.com", "Max", "10% left", "9% left", "resets 5d 8h", "7 days · Fable", "--account-color: #d97757"])
      expect(body).toContain(text);
    expect(body.match(/class="window[^"]*is-spent/g)).toHaveLength(1);
    expect(body).not.toContain("VPS 1");
  });
  // Distinct risk: each account's state comes from the server's run. A checked account empties its
  // bars and keeps its old numbers; a failed one keeps its figures and says how old they are.
  it("shows checking, a first reading, no figures, and a failed refresh with its figures' age", () => {
    const now = Date.parse("2026-11-26T12:00:00Z");
    const failure = { outcome: "failed" as const, reason: "the provider did not answer", detail: null, failed_at: "2026-11-26T11:59:00Z" };
    const body = render(UsageLedger, { props: { drivers: DRIVERS, now, accounts: [
      account("codex", { checking: true, windows: [weekly(46, 54)] }),
      account("claude", { checking: true, observed_at: null }),
      account("antigravity", { observed_at: "2026-11-26T09:00:00Z", windows: [weekly(50, 50)], failure }),
      account("hermes", { observed_at: null, failure: { ...failure, outcome: "unauthenticated", reason: "not signed in" } }),
    ] } }).body;
    expect(body.match(/data-usage-account-state="checking"/g)).toHaveLength(2);
    expect(body).toContain("data-usage-placeholder");
    expect(body.match(/class="fill/g)).toHaveLength(1);
    expect(body).toContain("54% left");
    expect(body).toContain("Couldn’t refresh · figures from 3 h ago");
    expect(body).toContain("Couldn’t refresh · not signed in");
    expect(body).toContain("No figures for this account yet.");
    const value = { observed_at: "2026-11-26T11:48:00Z", accounts: [], refresh: { running: true, accounts_checking: 2, accounts_in_run: 3 } };
    expect(observedLine(value, now)).toBe("Checking 2 of 3 accounts…");
    expect(resetsIn("2026-11-27T08:59:50Z", now)).toBe("21h");
    expect(resetsIn("2026-11-27T08:59:20Z", now)).toBe("20h 59m");
    expect(observedLine({ ...value, refresh: { running: false, accounts_checking: 0, accounts_in_run: 0 } }, now)).toBe("Observed 12 min ago");
  });
  // Distinct risk: the popover ring follows the same run. While its account is checked it shows
  // only the track, never an old arc, so it cannot read as a current figure.
  it("draws a popover ring's arc only once its account answers", () => {
    const windows = [{ kind: "seven_day" as const, used_percent: 46.4, remaining_percent: 54, resets_at: "2026-12-01T20:00:00Z", model_id: null, model_ids: [] }];
    const answered = render(UsageRings, { props: { windows, compact: true } }).body;
    const checking = render(UsageRings, { props: { windows, compact: true, checking: true } }).body;
    expect(answered.match(/<circle/g)).toHaveLength(2);
    expect(answered).toContain("week: 54% remaining");
    expect(checking.match(/<circle/g)).toHaveLength(1);
    expect(checking).toContain("week: checking");
  });
  it("offers no Config tab, and on Limits one Refresh button with no provider filter or period", () => {
    const actions = { providerKeys: ["codex"], selectedProviders: ["codex"], busy: true, drivers: DRIVERS, onProviders: () => {}, onRefresh: () => {} };
    const header = render(UsageHeader, { props: { tab: "limits", days: 1, onDays: () => {} } }).body;
    expect(header).toContain('href="#/settings/usage/tokens"');
    expect(header).not.toContain('href="#/settings/usage/config"');
    expect(header).not.toContain("24h");
    const limits = render(UsageActions, { props: { ...actions, tab: "limits" } }).body;
    expect(limits).not.toContain("All providers");
    expect(limits).toMatch(/<button[^>]*disabled[^>]*aria-busy="true"[^>]*><svg[^>]*spinning[^>]*>.*?<\/svg>(<!---->)?<span>Refresh<\/span>/s);
    expect(render(UsageHeader, { props: { tab: "tokens", days: 1, onDays: () => {} } }).body).toContain("24h");
    const tokens = render(UsageActions, { props: { ...actions, tab: "tokens" } }).body;
    for (const text of ["All providers", "<span>Refresh</span>"]) expect(tokens).toContain(text);
  });
});

describe("usage names and colours come from the drivers", () => {
  function twoSources(): UsageSummary {
    const base = summary();
    const bucket = (provider: string, model: string) => ({ ...base.buckets[0], provider, model });
    const source = (provider: string) => ({ ...base.sources[0], fingerprint: { ...base.sources[0].fingerprint, provider, resolvedHomePath: `/test/${provider}` } });
    return { ...base, buckets: [bucket("claude", "claude-model"), bucket("grok", "grok-model"), bucket("antigravity", "other-model")],
      sources: [source("claude"), source("grok"), source("antigravity")] };
  }
  it("labels and colours each source from the drivers, Grok as itself, and an unknown key as itself", () => {
    const body = render(RecordedUsage, { props: { summary: twoSources(), input, providers: ["claude", "grok", "antigravity"], metric: "tokens", drivers: DRIVERS } }).body;
    expect(body).toContain("Claude");
    expect(body).not.toContain("Claude Code");
    expect(body).toContain("background: #d97757");
    expect(body).toContain("Grok Build");
    expect(body).toMatch(/<i[^>]*style="background: #a1a1aa;"[^>]*><\/i>Grok Build<\/span>/);
    expect(body).toMatch(/<i[^>]*style="background: #a1a1aa;"[^>]*><\/i>Antigravity<\/span>/);
    expect(body).toMatch(/<i[^>]*style="background: #d97757;"[^>]*><\/i>Claude<\/span>/);
  });
  it("names a source in the provider filter by its driver label", () => {
    const body = render(UsageActions, { props: { tab: "tokens",
      providerKeys: ["codex", "claude", "grok"], selectedProviders: ["codex"], busy: false, drivers: DRIVERS, onProviders: () => {}, onRefresh: () => {} } }).body;
    for (const label of ["Codex", "Claude", "Grok Build"]) expect(body).toContain(label);
    expect(body).not.toContain("Claude Code");
  });
  it("stacks codex, claude, then grok, with a saved Hermes source on top, named and neutral", () => {
    const byProvider = new Map([["grok", { costUsd: 1, totalTokens: 1 }], ["claude", { costUsd: 1, totalTokens: 1 }],
      ["codex", { costUsd: 1, totalTokens: 1 }], ["hermes", { costUsd: 1, totalTokens: 1 }]]);
    const [day] = buildChartDays(["2026-10-28"], [{ day: "2026-10-28", costUsd: 4, totalTokens: 4, byProvider }], "tokens", usageSourceOrder(DRIVERS));
    expect(day.values.map(entry => entry.provider).filter(provider => byProvider.has(provider)))
      .toEqual(["codex", "claude", "grok", "hermes"]);
    expect([usageSourceLabel("hermes", DRIVERS), usageSourceColor("hermes", DRIVERS)]).toEqual(["Hermes", "#a1a1aa"]);
  });
});

describe("local usage HTTP boundary", () => {
  it("uses exact T3 window query fields, reads accounts, and posts the one refresh", async () => {
    const fetch = vi.fn().mockImplementation(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    await readUsageSummary(input);
    await readUsageAccounts();
    await refreshUsageAccounts();
    const url = new URL(fetch.mock.calls[0][0], "http://test.local");
    expect(url.pathname).toBe("/api/conversation/usage/summary");
    expect(Object.fromEntries(url.searchParams)).toEqual(input);
    expect(fetch.mock.calls.map(call => [call[0], call[1]?.method ?? "GET"]).slice(1)).toEqual([
      ["/api/conversation/usage/accounts", "GET"], ["/api/conversation/usage/refresh", "POST"]]);
  });
  it("still invalidates and rescans after a pricing refresh failure, in T3 order", async () => {
    const calls: string[] = [];
    vi.spyOn(wire, "refreshUsageRates").mockImplementation(async () => {
      calls.push("rates");
      throw new Error("pricing unavailable");
    });
    await refreshUsage(async () => { calls.push("summary"); });
    expect(calls).toEqual(["rates", "summary"]);
  });

});
