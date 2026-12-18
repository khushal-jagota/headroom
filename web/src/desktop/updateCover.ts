import type { DesktopUpdateView } from "../../../desktop/src/updates/contracts";
import type { UpdateCoverView } from "../lib/updates/cover";
import { updateWords } from "../lib/updates/logic/presentation";

/** The controller knows the step before the server supplies its copy. */
export function desktopUpdateCover(native: DesktopUpdateView | undefined, error: string | null): UpdateCoverView | null {
  const words = updateWords(native?.status ?? undefined);
  switch (native?.phase) {
    case undefined:
      return { phase: "updating", title: "Checking for updates…", lead: "" };
    case "running":
      return { phase: "updating", ...words.updating, detail: {
        server: "Updating the server", machines: "Waiting for machine updates", mac: "Preparing the Mac app restart",
      }[native.step] };
    case "late":
      return { phase: "late", ...words.late };
    case "check_issue":
      return {
        phase: native.status?.state === "updating" && !native.retry ? "settled" : "failed",
        title: "Check for Updates", lead: native.detail,
        retry: native.retry ? words.failed.retry : undefined, continue: words.failed.continue,
      };
    case "failed":
      return {
        phase: "failed", title: native.mac ? "The Mac app did not update" : words.failed.title,
        lead: native.restored ? words.failed.restored : "",
        detail: native.detail, retry: native.retry ? words.failed.retry : undefined, continue: words.failed.continue,
      };
    case "unavailable":
      return {
        phase: error ? "failed" : "settled", title: error ? words.failed.title : "No update available",
        lead: "", detail: error,
        continue: words.failed.continue,
      };
    default: return null;
  }
}
