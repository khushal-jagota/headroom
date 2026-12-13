<script lang="ts">
  import { onMount, tick } from "svelte";
  import type { DesktopUpdateView } from "../../../desktop/src/updates/contracts";
  import UpdateConfirm from "../components/UpdateConfirm.svelte";
  import UpdateCover from "../components/UpdateCover.svelte";
  import type { UpdateCoverView } from "../lib/updates/cover";
  import { updateWords } from "../lib/updates/logic/presentation";
  import { desktopBridge } from "./bridge";

  const bridge = desktopBridge();
  let confirmation: UpdateConfirm;
  let native = $state.raw<DesktopUpdateView>();
  let error = $state<string | null>(null);
  let cover = $derived.by((): UpdateCoverView | null => {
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
  });

  async function action(name: Parameters<typeof bridge.desktopUpdate>[0]): Promise<void> {
    try {
      native = await bridge.desktopUpdate(name);
      error = null;
      if (name === "open" && native.phase === "offer") {
        await tick();
        await confirmation.open(native.withServer ? native.status ?? undefined : undefined);
      }
    } catch (cause) {
      error = cause instanceof Error ? cause.message : "Panels could not open the update.";
      if (!native) native = { phase: "unavailable", status: null };
    }
  }

  onMount(() => {
    void action("open");
    const timer = window.setInterval(() => {
      if (native?.phase === "running" || native?.phase === "late") void action("status");
    }, 750);
    return () => window.clearInterval(timer);
  });
</script>

<UpdateConfirm bind:this={confirmation} mac={native?.phase === "offer" && native.mac === "available"}
  checkWarning={native?.phase === "offer" ? native.warning : null}
  onconfirm={() => void action("confirm")} oncancel={() => void action("dismiss")} />
<UpdateCover view={cover} {error} onretry={() => void action("retry")} oncontinue={() => void action("dismiss")} />
