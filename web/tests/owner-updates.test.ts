import { afterEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { performUpdateAction, settleUpdateStarting, updateAccepted, updateStarting, updateActionRoute } from "../src/lib/updates/api";
import { UPDATE_CONFIRMATION_MS, UPDATE_DONE_HOLD_MS } from "../src/lib/updates/config";
import { atUpdateDeadline } from "../src/lib/updates/deadline";
import { updateCard, updatePresentation, updateSuccess, type UpdatePresentationInput } from "../src/lib/updates/logic/presentation";
import { update_card } from "../../server/environments/updates/logic/card";
import type { UpdateStatus, MachineUpdateState } from "../src/lib/updates/contracts";
import { desktopUpdateCover } from "../src/desktop/updateCover";
import { startingUpdateProgress, updateCoverView, type UpdateSession } from "../src/lib/updates/cover";
import { noteServerTime } from "../src/lib/serverClock";

const attempt = { attempt_id: "a1", from_sha: "1".repeat(40), to_sha: "2".repeat(40),
  state: "failed" as const, completed_at: new Date(0).toISOString(), detail: null, deadline_at: null, interruption: null };
// The server builds the card from the rest of the status, so every fixture carries the server's card.
const withCard = (value: Omit<UpdateStatus, "card">): UpdateStatus => ({ ...value, card: update_card(value) });
const status: UpdateStatus = withCard({ state: "available", allowed_actions: ["update"], writes_admitted: true, write_pause_reason: null,
  client_versions: [], machines: [], available_machines: [], interruption: { stops_agents: false, agents: [], machine_ids: [] },
  available: { app_sha: "2".repeat(40) }, attempt: null, app_sha: "1".repeat(40), detail: null, deadline_at: null });
const machine = (name: string, state: MachineUpdateState["state"]): MachineUpdateState => ({
  machine_id: name, name, platform: "linux", present: state !== "waiting", build_id: "old", target_build_id: "new",
  changed: true, state, attempt_id: "old", request_id: name, detail: null, can_retry: state === "failed",
});
const base: UpdatePresentationInput = { status, connection: "connected", pageIsBehind: false, covered: false, success: null, now: 1000 };
const at = (state: UpdateStatus["state"], extra: Partial<UpdateStatus> = {}) => withCard({ ...status, state, ...extra });
const session: UpdateSession = { progress: null, observedAttempt: null, success: null, continued: null };
const cover = { status, connection: "connected", starting: false, accepted: null, pause: null, behind: false,
  session, now: 1000 } as const;

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  updateStarting.set(null);
  updateAccepted.set(null);
});

describe("the update cover and sidebar", () => {
  it("shows a single offer or retry in the sidebar and keeps ordinary reachability copy", () => {
    const failed = at("failed", { attempt, allowed_actions: ["retry"] });
    expect(updatePresentation({ ...base, status: undefined }).state).toBeNull();
    expect(updatePresentation({ ...base, status: at("not_checked") }).state).toBeNull();
    expect(updatePresentation({ ...base, pageIsBehind: true }).state).toBe("refresh_needed");
    expect(updatePresentation({ ...base, covered: true }).state).toBeNull();
    expect(updatePresentation({ ...base, connection: "unreachable" })).toEqual({ state: "unreachable" });
    expect(updateCard("offline", undefined).word).toBe("This device is offline");
    expect(updateCard("available", status)).toMatchObject({ word: "Update Panels", tone: "update", action: { does: "install" } });
    expect(updateCard("failed", failed)).toMatchObject({ word: "Update didn't install", tone: "plain", mark: "problem", action: { does: "retry" } });
    expect(updateCard("failed", withCard({ ...failed, allowed_actions: [] })).action).toBeUndefined();
    const { card: _card, ...older } = status;
    expect(updateCard("available", older)).toMatchObject({ word: "Refresh to the new version", action: { does: "refresh" } });
  });

  it("keeps a known restart covered after connection loss, an expired deadline, and screen replacement", () => {
    expect(desktopUpdateCover({ phase: "running", step: "machines", status: null, startedAt: 1, serverAnswers: true }, null))
      .toMatchObject({ phase: "updating", step: "machines", startedAt: 1 });
    // A relaunch waits for the server. A restart it saw begin says so while the server is away.
    const away = { phase: "running", step: "server", startedAt: 1, serverAnswers: false } as const;
    expect(desktopUpdateCover({ ...away, status: null }, null)?.step).toBe("waiting");
    const stopping = at("updating", { attempt: { ...attempt, state: "installing", step: "pausing" } });
    expect(desktopUpdateCover({ ...away, status: stopping }, null)?.step).toBe("restarting");
    expect(desktopUpdateCover({ ...away, status: stopping, serverAnswers: true }, null)?.step).toBe("pausing");
    // A machine failure after a good server update must not say that Panels could not go back.
    const serverDone = at("up_to_date", { attempt: { ...attempt, state: "done" } });
    const nativeFailed = { phase: "failed", detail: "x", restored: false, retry: true, mac: false } as const;
    expect(desktopUpdateCover({ ...nativeFailed, status: serverDone }, null)?.lead).toBe("");
    expect(desktopUpdateCover({ ...nativeFailed, status: at("failed", { attempt: { ...attempt, state: "failed" } }) }, null)?.lead).toBe("Panels couldn't go back.");
    const active = at("updating", { attempt: { ...attempt, state: "preparing" }, deadline_at: new Date(5000).toISOString() });
    expect(updateCoverView({ ...cover, starting: true })?.phase).toBe("updating");
    const lost = { ...cover, connection: "unreachable" as const };
    expect(updateCoverView({ ...lost, status: active, now: 4999 })?.phase).toBe("updating");
    const late = updateCoverView({ ...lost, status: active, now: 5000 });
    expect(late).toMatchObject({ phase: "late", lead: "Taking longer than usual.", step: "waiting" });
    // The time counts on this device's clock: from the press here, or from the server's start
    // corrected by the server's own time. A device a minute behind still counts from the start.
    const restarting = at("updating", { attempt: { ...attempt, state: "installing", step: "restarting", started_at: new Date(100_000).toISOString() } });
    expect(updateCoverView({ ...cover, status: restarting, pressedAt: 7 })?.startedAt).toBe(7);
    noteServerTime(160_000, "heartbeat", 100_000);
    expect(updateCoverView({ ...cover, status: restarting })?.startedAt).toBe(40_000);
    noteServerTime(100_000, "header", 100_000);
    expect(updateCoverView({ ...cover, status: restarting })?.startedAt).toBe(40_000);
    noteServerTime(100_000, "heartbeat", 100_000);
    expect(updateCoverView({ ...lost, status: active, pause: "move" })).toBeNull();
    expect(updateCoverView({ ...lost, status })).toBeNull();
    const recovered = at("up_to_date", { attempt: { ...attempt, state: "done" }, app_sha: attempt.to_sha });
    const handoff = { ...session, observedAttempt: attempt.attempt_id, progress: { deadlineAt: active.deadline_at, view: late! } };
    expect(updateCoverView({ ...lost, session: handoff, status: undefined, now: 5000 })).toEqual(late);
    expect(updateCoverView({ ...cover, session: handoff, status: undefined, now: 4999 })?.phase).toBe("updating");
    expect(updateCoverView({ ...cover, session: handoff, status: recovered, behind: true })?.phase).toBe("updating");
    // A server receipt alone cannot finish the handoff. Release the page for a machine retry.
    const desk = { ...machine("Desk", "updating"), attempt_id: attempt.attempt_id };
    const current = { ...desk, state: "current" as const, changed: false, build_id: "new" };
    const returned = (row: MachineUpdateState) => at("up_to_date", { ...recovered, machines: [
      { ...current, machine_id: "Office" }, row, machine("Older", "waiting"),
    ] });
    const pending: MachineUpdateState[] = [
      desk, { ...desk, state: "waiting", present: false }, { ...desk, state: "failed", can_retry: true },
      { ...desk, request_id: "retry" }, { ...current, build_id: "old" }, { ...current, build_id: null },
    ];
    for (const row of pending) {
      const status = returned(row);
      expect(updateCoverView({ ...cover, session: structuredClone(handoff), status })).toBeNull();
      expect(updateSuccess(status, null, attempt.attempt_id, 1000)?.currentAt).toBeNull();
    }
    const ready = returned(current);
    expect(updateCoverView({ ...cover, session: handoff, status: ready })?.phase).toBe("done");
    expect(updateCoverView({ ...cover, session: { ...handoff, observedAttempt: "previous" }, status: ready })).toBeNull();
    expect(updateCoverView({ ...cover, session: handoff, status: returned({ ...current, target_build_id: null }) })?.phase).toBe("done");
    // Back on the new version, the take-over says Updated, holds it, then hands back.
    const done = updateCoverView({ ...cover, session: handoff, status: recovered });
    expect(done).toMatchObject({ phase: "done", title: "Updated.", lead: "Opening Panels." });
    const holding = { ...handoff, progress: { ...handoff.progress, view: done!, doneAt: 1000 } };
    expect(updateCoverView({ ...cover, session: holding, status: recovered, now: 1000 + UPDATE_DONE_HOLD_MS - 1 })).toEqual(done);
    expect(updateCoverView({ ...cover, session: holding, status: recovered, now: 1000 + UPDATE_DONE_HOLD_MS })).toBeNull();
    // A page that starts after the hold has ended starts uncovered, or nothing would release it.
    expect(startingUpdateProgress(holding, 1000 + UPDATE_DONE_HOLD_MS - 1)?.view.phase).toBe("updating");
    expect(updateCoverView({ ...cover, session: holding, status: undefined })?.phase).toBe("updating");
    expect(updateCoverView({ ...cover, session: holding, status: returned(desk) })).toBeNull();
    const mac = { ...holding, progress: { ...holding.progress, view: { ...done!, desktopDone: true, detail: "Version 1.2" } } };
    expect(startingUpdateProgress(mac, 1000)).toBe(mac.progress);
    expect(updateCoverView({ ...cover, session: mac, status: undefined })).toBe(mac.progress.view);
    expect(startingUpdateProgress(holding, 1000 + UPDATE_DONE_HOLD_MS)).toBeNull();
  });

  it("uses the settled failure and suppresses it only for the continued attempt", () => {
    const failed = at("failed", { attempt: { ...attempt, detail: "Health check failed" }, allowed_actions: ["retry"] });
    expect(updateCoverView({ ...cover, status: failed })).toMatchObject({
      phase: "failed", lead: "Panels is back as it was.", detail: "Health check failed", retry: "Try again", continue: "Continue",
    });
    expect(updateCoverView({ ...cover, status: failed, session: { ...session, continued: attempt.attempt_id } })).toBeNull();
    const superseded = withCard({ ...failed, state: "available", allowed_actions: ["update"] });
    expect(updateCoverView({ ...cover, status: superseded, session: { ...session, observedAttempt: attempt.attempt_id } }))
      .toMatchObject({ phase: "failed", retry: undefined, continue: "Continue" });
    const unresolved = withCard({ ...failed, writes_admitted: false, attempt: { ...failed.attempt!, rollback_failed: true } });
    expect(updateCoverView({ ...cover, status: unresolved })).toMatchObject({ phase: "failed", lead: "Panels couldn't go back.", retry: undefined, continue: undefined });
  });

  it("starts the eight-second notice after the last machine becomes current, including across a reload", () => {
    const complete = at("up_to_date", { attempt: { ...attempt, state: "done" }, app_sha: attempt.to_sha });
    const working = at("up_to_date", { ...complete, machines: [{ ...machine("Desk", "waiting"), attempt_id: attempt.attempt_id }] });
    const pending = updateSuccess(working, null, null, 60_000);
    expect(pending?.currentAt).toBeNull();
    expect(updatePresentation({ ...base, status: working, success: pending, now: 60_000 }).state).toBeNull();
    const native = { attemptId: attempt.attempt_id, completedAt: 80_000 };
    expect(updateSuccess(complete, null, null, 81_000, false, native)?.currentAt).toBe(80_000);
    expect(updateSuccess(complete, null, null, 81_000, false, { ...native, completedAt: null })).toBeNull();
    const covered = updateSuccess(complete, null, attempt.attempt_id, 81_000, true, native);
    expect(covered?.currentAt).toBeNull();
    const revealed = updateSuccess(complete, covered, attempt.attempt_id, 95_000, false, native);
    expect(revealed?.currentAt).toBe(95_000);
    expect(updateSuccess(complete, structuredClone(revealed), null, 96_000, false, native)).toEqual(revealed);
    const matched = at("up_to_date", { ...complete, machines: [
      { ...working.machines[0], state: "current", changed: false, present: true, build_id: "new" },
      machine("Older", "updating"),
    ] });
    const current = updateSuccess(matched, structuredClone(pending), null, 61_000);
    const nextRead = updateSuccess(matched, structuredClone(current), null, 62_000);
    const expires = 61_000 + UPDATE_CONFIRMATION_MS;
    expect(updatePresentation({ ...base, status: matched, success: nextRead, now: expires - 1 }).state).toBe("done");
    expect(updatePresentation({ ...base, status: matched, success: nextRead, now: expires }).state).toBeNull();
    expect(updateCard("done", complete)).toMatchObject({ word: "Updated", version: undefined });
    expect(updateCard("done", complete, "0.0.4120").version).toBe("0.0.4120");
  });

  it("only gives failed machines a card and groups their names for the rail", () => {
    const failed = machine("Desk", "failed");
    const working = machine("Server", "updating");
    const unavailable = machine("Away", "waiting");
    const mixed = at("up_to_date", { machines: [working, unavailable, failed] });
    expect(updatePresentation({ ...base, status: mixed }).state).toBe("machine_failed");
    expect(updateCard("machine_failed", mixed)).toMatchObject({ word: "Desk didn't update", action: { does: "retry_machines" } });
    const multiple = at("up_to_date", { machines: [failed, machine("Office", "failed")] });
    expect(updateCard("machine_failed", multiple).word).toBe("2 machines didn't update");
    expect(updatePresentation({ ...base, status: at("up_to_date", { machines: [working, unavailable] }) }).state).toBeNull();
  });
});

describe("owner update actions", () => {
  it("maps each press to its contract route, naming the running version", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetch);
    const withAttempt = { ...status, attempt };
    await performUpdateAction(status, { action: "install" });
    settleUpdateStarting(withAttempt);
    await performUpdateAction(withAttempt, { action: "retry" });

    expect(fetch.mock.calls.map(([path, init]) => [path, init?.body ? JSON.parse(String(init.body)) : null])).toEqual([
      ["/api/updates/install", { app_sha: "2".repeat(40) }],
      ["/api/updates/attempts/a1/retry", null],
    ]);
    for (const [, init] of fetch.mock.calls) expect(init?.headers).toMatchObject({ "X-Panels-App-SHA": "1".repeat(40) });
  });

  it("retries a retained machine target rather than the latest server attempt, without a global restart", async () => {
    const retained = machine("desk/one", "failed");
    const second = { ...machine("office", "failed"), attempt_id: "other" };
    const current = { ...status, attempt: { ...attempt, attempt_id: "new" }, machines: [retained, second, machine("away", "waiting")] };
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ detail: "Desk already changed" }), { status: 409 }))
      .mockResolvedValueOnce(new Response("{}"));
    vi.stubGlobal("fetch", fetch);
    await expect(performUpdateAction(current, { action: "retry_machines" })).rejects.toThrow("Desk already changed");
    expect(fetch.mock.calls.map(([path]) => path)).toEqual([
      "/api/updates/attempts/old/machines/desk%2Fone/retry", "/api/updates/attempts/other/machines/office/retry",
    ]);
    expect(get(updateStarting)).toBeNull();
    expect(() => updateActionRoute({ ...current, machines: [{ ...retained, can_retry: false }] },
      { action: "retry_machine", machine_id: retained.machine_id })).toThrow("no longer available");
  });

  it("holds Updating… until the server's answer moves, and drops it on a refusal", async () => {
    let answer!: (response: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(resolve => { answer = resolve; })));
    const pressed = performUpdateAction(status, { action: "install" });
    expect(get(updateStarting)).not.toBeNull();
    // A second press while the first is in flight sends nothing.
    await performUpdateAction(status, { action: "install" });
    answer(new Response("{}"));
    await pressed;
    // The attempt can land just after the route answers. The old answer keeps the press.
    settleUpdateStarting(status);
    expect(get(updateStarting)).not.toBeNull();
    settleUpdateStarting(at("updating", { attempt }));
    expect(get(updateStarting)).toBeNull();

    const refused = performUpdateAction(status, { action: "install" });
    answer(new Response(JSON.stringify({ detail: "The selected release is no longer ready." }), { status: 409 }));
    await expect(refused).rejects.toThrow("The selected release is no longer ready.");
    expect(get(updateStarting)).toBeNull();
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2);
  });

  it("expires a deadline on time without browser timer overflow", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    vi.stubGlobal("window", globalThis);
    const expired = vi.fn();
    const cancel = atUpdateDeadline(30 * 86_400_000, expired);
    await vi.advanceTimersByTimeAsync(30 * 86_400_000 - 1);
    expect(expired).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);
    expect(expired).toHaveBeenCalledOnce();
    cancel();
  });
});
