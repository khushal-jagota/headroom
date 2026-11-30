import { get, writable } from "svelte/store";
import type { UpdateStatus } from "./contracts";

/** Why the page holds writes: the server's reason, or this page opening newer screens. */
export type UpdatePauseReason = "update" | "move" | "screens";
export type UpdatePause = { blocked: boolean; reason: UpdatePauseReason | null };
export type UpdateRefusal = "update_in_progress" | "screens_outdated";
/** What the page does once the server admits its writes again. */
export type UpdateResume = "reload" | "recover" | null;

/**
 * The page's one write pause. The server's admission owns it. A refusal holds it until the next
 * status read, and the status polls while the page is paused.
 */
export function createUpdateWritePause() {
  const state = writable<UpdatePause>({ blocked: false, reason: null });
  // Publish only a change: the status read that observes the pause also polls from it.
  function set(blocked: boolean, reason: UpdatePauseReason | null): void {
    const current = get(state);
    if (current.blocked !== blocked || current.reason !== reason) state.set({ blocked, reason });
  }
  function observe(status: UpdateStatus | undefined, pageBehindServer: boolean, replacingScreens = false): UpdateResume {
    if (replacingScreens) {
      set(true, "screens");
      return null;
    }
    // A missing status keeps the pause. The status poll brings the next answer.
    if (!status) return null;
    if (status.writes_admitted === false) {
      set(true, status.write_pause_reason ?? "update");
      return null;
    }
    if (pageBehindServer) {
      set(true, "screens");
      return "reload";
    }
    set(false, null);
    return "recover";
  }
  function refuse(code: UpdateRefusal): void {
    set(true, code === "screens_outdated" ? "screens" : get(state).reason ?? "update");
  }
  function wait(signal?: AbortSignal | null): Promise<void> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (!get(state).blocked) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const abort = () => { unsubscribe(); reject(signal?.reason); };
      const unsubscribe = state.subscribe(value => {
        if (!value.blocked) {
          signal?.removeEventListener("abort", abort);
          unsubscribe();
          resolve();
        }
      });
      signal?.addEventListener("abort", abort, { once: true });
    });
  }
  return { state, observe, refuse, wait };
}

const sharedPause = createUpdateWritePause();
export const updatePause = sharedPause.state;
export const observeUpdateAdmission = sharedPause.observe;
export const waitForUpdateWrites = sharedPause.wait;
export const noteUpdateRefusal = sharedPause.refuse;

/** Only these two pre-handler responses prove that no write ran. */
export async function updateRefusal(response: Response): Promise<UpdateRefusal | null> {
  if (response.headers.get("X-Panels-Write-Admitted") !== "false" || response.status !== 409 && response.status !== 503) return null;
  const payload = await response.clone().json().catch(() => null);
  const code = payload?.error?.code;
  return response.status === 503 && code === "update_in_progress" || response.status === 409 && code === "screens_outdated" ? code : null;
}
