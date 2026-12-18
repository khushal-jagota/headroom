import { clientFetch } from "../clientIdentity";
import { get, writable } from "svelte/store";
import { PlannerFetchError } from "../api";
import { queryClient } from "../queryClient";
import { UPDATE_STARTING_LIMIT_MS } from "./config";
import type { InstallUpdateBody, UpdateAttemptView, UpdateStatus } from "./contracts";

/** One owner press, mapped to its contract route. */
export type UpdateActionRequest = { action: "install" | "retry" }
  | { action: "retry_machine"; machine_id: string };

/** The server answer a press that starts an update was made against, until the answer moves.
 * Both card mounts read it, so the card shows Updating… at once. An attempt can be
 * recorded just after the action route answers, so the first read can still be the old answer. */
export const updateStarting = writable<string | null>(null);
export const updateAccepted = writable<UpdateAttemptView | null>(null);
/** When this device pressed, on its own clock. The take-over counts from here. */
export const updatePressedAt = writable<number | null>(null);

const answerKey = (status: UpdateStatus) => `${status.state}:${status.attempt?.attempt_id ?? ""}`;
let startingUntil = 0;

/** Clear the press once the server's answer is no longer the one it was made against. */
export function settleUpdateStarting(status: UpdateStatus | undefined, readAt = 0): void {
  const pressedAgainst = get(updateStarting);
  if (pressedAgainst !== null && status && (answerKey(status) !== pressedAgainst ||
      (readAt >= startingUntil && !pressInFlight && !get(updateAccepted)))) {
    updateStarting.set(null);
    updateAccepted.set(null);
    updatePressedAt.set(null);
  }
}

/** The route and body for an action, from the server answer the owner acted on. */
export function updateActionRoute(status: UpdateStatus, request: UpdateActionRequest): { path: string; body?: InstallUpdateBody } {
  if (request.action === "install") {
    if (!status.available) throw new Error("This update is no longer available.");
    return { path: "/api/updates/install", body: { app_sha: status.available.app_sha } };
  }
  if (request.action === "retry_machine") {
    const machine = status.machines.find(row => row.machine_id === request.machine_id);
    if (!machine?.can_retry || !machine.attempt_id) throw new Error("This machine update is no longer available to retry.");
    return { path: `/api/updates/attempts/${encodeURIComponent(machine.attempt_id)}/machines/${encodeURIComponent(machine.machine_id)}/retry` };
  }
  if (!status.attempt) throw new Error("This update changed. Refresh and try again.");
  return { path: `/api/updates/attempts/${encodeURIComponent(status.attempt.attempt_id)}/retry` };
}

let pressInFlight = false;

/** Post an owner update action and refresh the server's answer.
 *
 * Update controls name the running SHA they were shown, not the page's boot SHA, so
 * a page left behind by an earlier update can still act. The server refuses a press
 * made against a version that has since changed. A second press while one is in
 * flight is ignored.
 */
async function postUpdate(status: UpdateStatus, request: UpdateActionRequest): Promise<Response> {
  const { path, body } = updateActionRoute(status, request);
  let response: Response;
  try {
    response = await clientFetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Panels-App-SHA": status.app_sha },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
  } catch { throw new PlannerFetchError("network error", "network"); }
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    const message = typeof payload.detail === "string" ? payload.detail : payload.error?.message;
    throw new Error(typeof message === "string" ? message : `HTTP ${response.status}`);
  }
  return response;
}

export async function performUpdateAction(
  status: UpdateStatus, request: UpdateActionRequest | { action: "retry_machines" },
): Promise<void> {
  if (pressInFlight || get(updateStarting) !== null) return;
  const startsServer = request.action === "install" || request.action === "retry";
  const pressedAgainst = answerKey(status);
  pressInFlight = true;
  if (startsServer) {
    startingUntil = Date.now() + UPDATE_STARTING_LIMIT_MS;
    updatePressedAt.set(Date.now());
    updateStarting.set(pressedAgainst);
  }
  try {
    if (request.action === "retry_machines") {
      const failed = status.machines.filter(machine => machine.can_retry && machine.attempt_id &&
        (machine.state === "failed" || machine.state === "unavailable"));
      const results = await Promise.allSettled(failed.map(machine =>
        postUpdate(status, { action: "retry_machine", machine_id: machine.machine_id })));
      const refused = results.find(result => result.status === "rejected");
      if (refused) throw refused.reason;
      return;
    }
    const response = await postUpdate(status, request);
    if (startsServer) {
      const payload = await response.json().catch(() => null);
      if (payload?.attempt?.attempt_id && get(updateStarting) === pressedAgainst) {
        updateAccepted.set(payload.attempt);
      }
    }
  } catch (error) {
    if (startsServer && !(error instanceof PlannerFetchError)) { updateStarting.set(null); updatePressedAt.set(null); }
    throw error;
  } finally {
    pressInFlight = false;
    // The press is answered. The status read that follows it is not waited for.
    void queryClient.invalidateQueries({ queryKey: ["updates"] });
  }
}
